#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod autostart;
mod updater;

pub use poe2_filter_core::{
    base_filter, engine, i18n, market, profile_ops, rule_code, saved_conditions, scheme_package,
    share_code, sound_pack, store,
};

use ai::{AiManager, UiContext};
use base64::Engine as _;
use base_filter::{matching_download, BaseFilter, DownloadOffer};
use engine::Result;
use serde_json::{json, Value};
use std::{
    fs,
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{mpsc, Mutex},
    time::Duration,
};
use i18n::UiLocale;
use store::{
    display_directory, digest, writable_directory, write_file, Edit, PackageDecisions,
    RefreshSettings, Saved, SchemeStatusKind, Server, Store,
};
use saved_conditions::{SavedConditions, SavedInput};
use tauri::{tray::TrayIconBuilder, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

struct Desktop {
    client_id: String,
    store: Store,
    saved_conditions: saved_conditions::File,
    ai: AiManager,
    markets: BTreeMap<Server, market::Market>,
    changes: Mutex<()>,
    refresh: BTreeMap<Server, Mutex<()>>,
    schedule: BTreeMap<Server, mpsc::Sender<()>>,
    update: Mutex<UpdateStatus>,
}

const TRAY_ID: &str = "main-tray";
const UPDATE_CHECK_INTERVAL: Duration = Duration::from_secs(60 * 60);
const UPDATE_RECHECK_ON_OPEN_COOLDOWN: Duration = Duration::from_secs(15 * 60);

#[derive(Default)]
struct UpdateStatus {
    offer: Option<Update>,
    staged: Option<updater::StagedUpdate>,
    bytes: Option<Vec<u8>>,
    error: Option<String>,
    phase: &'static str,
    received_bytes: u64,
    total_bytes: Option<u64>,
    last_checked: Option<std::time::Instant>,
}

impl UpdateStatus {
    fn begin_check(&mut self) -> bool {
        if !matches!(self.phase, "idle" | "current" | "available" | "error") {
            return false;
        }
        self.phase = "checking";
        self.error = None;
        true
    }

    fn should_recheck_on_open(&self, now: std::time::Instant, cooldown: Duration) -> bool {
        if !matches!(self.phase, "idle" | "current" | "available" | "error") {
            return false;
        }
        self.last_checked
            .is_none_or(|last| now.saturating_duration_since(last) >= cooldown)
    }

    fn view(&self) -> Value {
        json!({
            "phase": self.phase,
            "currentVersion": self
                .offer
                .as_ref()
                .map(|u| u.current_version.as_str())
                .unwrap_or(env!("CARGO_PKG_VERSION")),
            "version": self
                .offer
                .as_ref()
                .map(|u| u.version.as_str())
                .or_else(|| self.staged.as_ref().map(|s| s.version.as_str())),
            "notes": self
                .offer
                .as_ref()
                .and_then(|u| u.body.as_deref())
                .or_else(|| self.staged.as_ref().and_then(|s| s.notes.as_deref())),
            "publishedAt": self
                .offer
                .as_ref()
                .and_then(|u| u.date.map(|d| d.to_string()))
                .or_else(|| self.staged.as_ref().and_then(|s| s.published_at.clone())),
            "staged": self.staged.is_some(),
            "error": self.error,
            "receivedBytes": self.received_bytes,
            "totalBytes": self.total_bytes,
        })
    }
}

impl Desktop {
    fn market(&self, server: Server) -> &market::Market {
        &self.markets[&server]
    }

    fn refresh_base_filters(&self, server: Server) -> Result<()> {
        let library = self.store.load()?;
        if library.refresh(server).paused {
            return Ok(());
        }
        let mut sources = BTreeMap::<String, BTreeSet<String>>::new();
        for scheme in library
            .schemes
            .iter()
            .filter(|scheme| scheme.server() == server)
        {
            if let Some(BaseFilter::Downloaded {
                source, version, ..
            }) = Store::downloaded_base(scheme)
            {
                sources.entry(source).or_default().insert(version);
            }
        }
        for (source, versions) in sources {
            // Check once per source, and release the network lock before editing the library.
            let outcome = self.store.source_download(&source, &versions, |_| {});
            if matches!(&outcome, Ok(filters) if filters.is_empty()) {
                continue;
            }
            let _guard = self.changes.lock().map_err(|error| error.to_string())?;
            let mut current = self.store.load()?;
            if current.refresh(server).paused {
                break;
            }
            let mut changed = false;
            for scheme in current
                .schemes
                .iter_mut()
                .filter(|scheme| scheme.server() == server)
            {
                let Some(BaseFilter::Downloaded {
                    source: selected,
                    version,
                    entry,
                    name,
                }) = Store::downloaded_base(scheme)
                else {
                    continue;
                };
                if selected != source || !versions.contains(&version) {
                    continue;
                }
                let result = match &outcome {
                    Ok(filters) => match matching_download(filters, &name, Some(&entry)) {
                        Some(BaseFilter::Downloaded {
                            version: ref latest,
                            ..
                        }) if *latest == version => continue,
                        Some(base) => {
                            let install = scheme.installed.is_some() && scheme.auto_refresh;
                            let snapshot = install
                                .then(|| self.market(server).snapshot(scheme.league()))
                                .flatten();
                            self.store
                                .set_downloaded_base(scheme, &base, install, snapshot)
                        }
                        None => Err(format!("新版中找不到「{name}」")),
                    },
                    Err(reason) => Err(reason.clone()),
                };
                if let Err(reason) = result {
                    let status = i18n::status_base_update_failed(i18n::current_locale(), &reason);
                    if scheme.status == status && scheme.status_kind == Some(SchemeStatusKind::Error) {
                        continue;
                    }
                    scheme.set_status(Some(SchemeStatusKind::Error), status);
                }
                changed = true;
            }
            if changed {
                self.store.persist(&current)?;
            }
        }
        Ok(())
    }

    fn refresh_leagues(
        &self,
        server: Server,
        manual: bool,
        extra_league: Option<String>,
    ) -> Result<()> {
        let _running = self.refresh[&server].lock().map_err(|e| e.to_string())?;
        let library = self.store.load()?;
        let settings = library.refresh(server);
        if settings.paused && !manual {
            return Ok(());
        }
        let market = self.market(server);
        let catalog = market.catalog(true);
        let mut leagues: BTreeSet<_> = library
            .schemes
            .iter()
            .filter(|s| {
                s.server() == server
                    && s.installed.is_some()
                    && s.auto_refresh
                    && extra_league
                        .as_deref()
                        .is_none_or(|league| s.league() == league)
            })
            .map(|s| s.league().to_owned())
            .collect();
        if let Some(league) = extra_league {
            leagues.insert(league);
        }
        if leagues.is_empty() {
            let data = catalog.as_ref().map_err(Clone::clone)?;
            leagues.insert(
                data["defaultLeague"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| i18n::err_no_league_yet(i18n::current_locale()))?
                    .to_owned(),
            );
        }
        let mut error = None;
        for league in leagues {
            let outcome = market.refresh(&league, settings.interval_minutes, &catalog);
            let _guard = self.changes.lock().map_err(|e| e.to_string())?;
            let mut current = self.store.load()?;
            let can_install = !current.refresh(server).paused || manual;
            let mut changed = false;
            for scheme in &mut current.schemes {
                if scheme.server() != server
                    || scheme.league() != league
                    || scheme.installed.is_none()
                    || !scheme.auto_refresh
                    || !can_install
                {
                    continue;
                }
                let previous_status = scheme.status.clone();
                let has_priced_install = scheme
                    .installed
                    .as_ref()
                    .and_then(|installed| installed.market_captured_at.as_ref())
                    .is_some();
                let install = match &outcome {
                    Ok(snapshot) => self.store.install(scheme, Some(snapshot.clone()), None),
                    Err(reason)
                        if has_priced_install
                            && engine::call::<bool>("requiresMarket", &scheme.profile)
                                .unwrap_or(true) =>
                    {
                        Err(reason.clone())
                    }
                    Err(_) => self.store.install(scheme, None, None),
                };
                changed |= install.is_ok();
                if let Err(reason) = install {
                    scheme.set_status(
                        Some(SchemeStatusKind::Error),
                        i18n::status_refresh_failed_kept(i18n::current_locale(), &reason),
                    );
                }
                changed |= scheme.status != previous_status;
            }
            if changed {
                self.store.persist(&current)?;
            }
            if let Err(reason) = outcome {
                error = Some(reason);
            }
        }
        match error {
            Some(reason) => Err(reason),
            None => Ok(()),
        }
    }
}

/// 物品图标只从这两个图床读取：PoE2 Wiki 的文件和 poe2db 的物品图片。
const ITEM_ICON_HOSTS: [&str; 2] = ["https://www.poe2wiki.net/images/", "https://cdn.poe2db.tw/image/"];
const ITEM_ICON_MAX_BYTES: usize = 2 * 1024 * 1024;

fn item_icon_mime(url: &str) -> &'static str {
    match url
        .split('?')
        .next()
        .unwrap_or_default()
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        _ => "image/png",
    }
}

#[tauri::command]
async fn item_icon(app: tauri::AppHandle, url: String) -> Result<String> {
    on_worker(move || {
        if !ITEM_ICON_HOSTS.iter().any(|host| url.starts_with(host))
            || url.len() > 512
            || url.chars().any(char::is_control)
        {
            return Err("不允许的物品图标地址".to_owned());
        }

        let cache_root = app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?
            .join("item-icons");
        fs::create_dir_all(&cache_root).map_err(|error| error.to_string())?;
        let cache_path = cache_root.join(digest(url.as_bytes()));
        let bytes = match fs::read(&cache_path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let client = reqwest::blocking::Client::builder()
                    .timeout(Duration::from_secs(20))
                    .user_agent("PoE2 Realtime Filter")
                    .build()
                    .map_err(|error| error.to_string())?;
                let response = client
                    .get(&url)
                    .send()
                    .map_err(|error| error.to_string())?
                    .error_for_status()
                    .map_err(|error| error.to_string())?;
                let bytes = response.bytes().map_err(|error| error.to_string())?;
                if bytes.is_empty() || bytes.len() > ITEM_ICON_MAX_BYTES {
                    return Err("物品图标内容无效或过大".to_owned());
                }
                write_file(&cache_path, &bytes, true)?;
                bytes.to_vec()
            }
            Err(error) => return Err(error.to_string()),
        };

        if bytes.is_empty() || bytes.len() > ITEM_ICON_MAX_BYTES {
            let _ = fs::remove_file(&cache_path);
            return Err("本地物品图标缓存无效".to_owned());
        }

        Ok(format!(
            "data:{};base64,{}",
            item_icon_mime(&url),
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ))
    })
    .await
}

#[tauri::command]
fn library(state: State<'_, Desktop>) -> Result<Value> {
    let library = state.store.load()?;
    let effective = library
        .settings
        .filter_directory
        .as_deref()
        .unwrap_or(&state.store.default_game);
    let schemes: Vec<Value> = library
        .schemes
        .iter()
        .filter(|scheme| scheme.server() == library.server)
        .map(|scheme| {
            let mut value = serde_json::to_value(scheme).map_err(|e| e.to_string())?;
            if let Some(obj) = value.as_object_mut() {
                obj.insert("soundNames".into(), json!(scheme.sound_names()));
                obj.insert("soundMeta".into(), json!(state.store.sound_meta(scheme)));
            }
            Ok(value)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({
        "server": library.server,
        "settings": library.refresh(library.server),
        "schemes": schemes,
        "filterDirectory": display_directory(effective),
        "customDirectory": library.settings.filter_directory.is_some(),
        // Null when the startup entry cannot be read; the switch then stays unavailable.
        "autostart": autostart::enabled().ok(),
        "autoUpdate": library.settings.auto_update,
        "locale": library.settings.locale,
    }))
}

fn build_tray_menu(
    app: &tauri::AppHandle,
    locale: UiLocale,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let open = tauri::menu::MenuItem::with_id(app, "open", i18n::tray_open(locale), true, None::<&str>)?;
    let exit = tauri::menu::MenuItem::with_id(app, "exit", i18n::tray_exit(locale), true, None::<&str>)?;
    tauri::menu::Menu::with_items(app, &[&open, &exit])
}

#[tauri::command]
fn set_locale(app: tauri::AppHandle, locale: UiLocale) -> Result<()> {
    let state = app.state::<Desktop>();
    {
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        let mut library = state.store.load()?;
        library.settings.locale = locale;
        state.store.persist(&library)?;
    }
    i18n::set_current_locale(locale);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(&app, locale) {
            let _ = tray.set_menu(Some(menu));
        }
    }
    Ok(())
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<()> {
    autostart::set(enabled)
}

#[tauri::command]
fn set_auto_update(app: tauri::AppHandle, enabled: bool) -> Result<()> {
    let state = app.state::<Desktop>();
    {
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        let mut library = state.store.load()?;
        library.settings.auto_update = enabled;
        state.store.persist(&library)?;
    }
    if enabled {
        let should_download = state
            .update
            .lock()
            .map(|u| u.phase == "available")
            .unwrap_or(false);
        if should_download {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = update_download(handle).await;
            });
        }
    }
    Ok(())
}

#[tauri::command]
fn local_catalog(state: State<'_, Desktop>, server: Server) -> Result<Value> {
    state.market(server).catalog(false)
}

#[tauri::command]
fn select_server(state: State<'_, Desktop>, server: Server) -> Result<()> {
    let _guard = state.changes.lock().map_err(|e| e.to_string())?;
    let mut library = state.store.load()?;
    library.server = server;
    state.store.persist(&library)
}

#[tauri::command]
fn local_market(state: State<'_, Desktop>, server: Server, league: String) -> Option<Value> {
    state.market(server).snapshot(&league)
}

#[tauri::command]
async fn trade_leagues(app: tauri::AppHandle, server: Server) -> Result<Vec<String>> {
    on_worker(move || app.state::<Desktop>().market(server).trade_leagues()).await
}

/// 在系统默认的浏览器里打开集市的搜索链接。只放行两个服集市的站点。
#[tauri::command]
async fn open_trade_market(app: tauri::AppHandle, url: String) -> Result<()> {
    let host = reqwest::Url::parse(&url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned));
    if !matches!(host.as_deref(), Some("www.pathofexile.com") | Some("poe.game.qq.com")) {
        return Err(i18n::err_trade_link_only(i18n::current_locale()).into());
    }
    on_worker(move || app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string()))
        .await
}

/// 助手回复里允许点开的站点，与界面渲染链接时放行的名单一致。
const AI_LINK_HOSTS: [&str; 6] = [
    "www.pathofexile.com",
    "poe.game.qq.com",
    "poe2db.tw",
    "www.poe2wiki.net",
    "poe.ninja",
    "poecurrency.top",
];

/// 校验助手回复里的链接：只放行允许渲染成链接的站点，返回规范化后的地址。
fn checked_ai_link(url: &str) -> Result<String> {
    let locale = i18n::current_locale();
    let parsed = reqwest::Url::parse(url).map_err(|_| i18n::err_invalid_link(locale).to_owned())?;
    let allowed = matches!(parsed.scheme(), "http" | "https")
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed
            .host_str()
            .is_some_and(|host| AI_LINK_HOSTS.contains(&host.to_ascii_lowercase().as_str()));
    if !allowed {
        return Err(i18n::err_ai_link_only(locale).into());
    }
    Ok(parsed.to_string())
}

/// 在系统默认的浏览器里打开助手回复里的链接，登录状态用的是浏览器自己的。
#[tauri::command]
async fn open_ai_link(app: tauri::AppHandle, url: String) -> Result<()> {
    let url = checked_ai_link(&url)?;
    on_worker(move || app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())).await
}

#[cfg(test)]
mod ai_link_tests {
    use super::*;

    #[test]
    fn opens_only_the_sites_links_are_rendered_for() {
        let trade = "https://poe.game.qq.com/trade2/search/poe2/%E5%A5%A5?q={%22query%22:{}}";
        assert_eq!(checked_ai_link(trade).unwrap(), trade);
        assert_eq!(checked_ai_link("https://POE2DB.TW/cn/Headhunter").unwrap(), "https://poe2db.tw/cn/Headhunter");
        for rejected in [
            "javascript:alert(1)",
            "file:///C:/Windows",
            "https://evil.example/",
            "https://poe2db.tw.evil.example/",
            "https://user:pass@poe2db.tw/",
            "not a url",
        ] {
            assert!(checked_ai_link(rejected).is_err(), "{rejected} 应被拒绝");
        }
    }
}

/// 地图碑牌工具保存的常用条件，整张表。
#[tauri::command]
fn saved_conditions(state: State<'_, Desktop>) -> Result<Vec<SavedConditions>> {
    state.saved_conditions.load()
}

/// 新增或按 id 更新一条常用条件，返回整张表。
#[tauri::command]
fn saved_conditions_put(state: State<'_, Desktop>, entry: SavedInput) -> Result<Vec<SavedConditions>> {
    let _guard = state.changes.lock().map_err(|e| e.to_string())?;
    state.saved_conditions.put(entry)
}

#[tauri::command]
fn saved_conditions_remove(state: State<'_, Desktop>, id: String) -> Result<Vec<SavedConditions>> {
    let _guard = state.changes.lock().map_err(|e| e.to_string())?;
    state.saved_conditions.remove(&id)
}

async fn on_worker<T: Send + 'static>(
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn refresh_market(
    app: tauri::AppHandle,
    server: Server,
    league: Option<String>,
) -> Result<()> {
    if league.as_ref().is_some_and(|id| {
        id.trim().is_empty() || id.len() > 480 || id.chars().any(char::is_control)
    }) {
        return Err(i18n::err_invalid_league(i18n::current_locale()).into());
    }
    on_worker(move || {
        let outcome = app.state::<Desktop>().refresh_leagues(server, true, league);
        let _ = app.emit("local-refresh", outcome.as_ref().err());
        outcome
    })
    .await
}

#[tauri::command]
fn save_settings(
    state: State<'_, Desktop>,
    server: Server,
    interval_minutes: u32,
    paused: bool,
) -> Result<()> {
    if !(1..=1440).contains(&interval_minutes) {
        return Err(i18n::err_interval_range(i18n::current_locale()).into());
    }
    let _guard = state.changes.lock().map_err(|e| e.to_string())?;
    let mut library = state.store.load()?;
    library.set_refresh(
        server,
        RefreshSettings {
            interval_minutes,
            paused,
        },
    );
    state.store.persist(&library)?;
    let _ = state.schedule[&server].send(());
    Ok(())
}

#[tauri::command]
async fn pick_filter_directory(app: tauri::AppHandle, current: String) -> Result<Option<String>> {
    on_worker(move || {
        let mut dialog = app
            .dialog()
            .file()
            .set_title(i18n::dialog_pick_filter_dir(i18n::current_locale()));
        let path = PathBuf::from(current);
        if path.is_absolute() && path.is_dir() {
            dialog = dialog.set_directory(path);
        }
        dialog
            .blocking_pick_folder()
            .map(|picked| {
                picked
                    .into_path()
                    .map(|path| display_directory(&path))
                    .map_err(|e| e.to_string())
            })
            .transpose()
    })
    .await
}

#[tauri::command]
async fn save_filter_directory(app: tauri::AppHandle, directory: Option<String>) -> Result<()> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let directory = directory
            .as_deref()
            .map(|path| writable_directory(Path::new(path.trim())))
            .transpose()?;
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        let mut library = state.store.load()?;
        library.settings.filter_directory = directory;
        state.store.persist(&library)
    })
    .await
}

#[tauri::command]
async fn scan_base_filters(app: tauri::AppHandle) -> Result<Vec<base_filter::ScannedFilter>> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let library = state.store.load()?;
        // Copies stored from scheme packages are listed next to the game directory's filters.
        let listed = |base, registered_at| base_filter::ScannedFilter {
            base,
            registered_at: (registered_at > 0).then_some(registered_at),
        };
        let mut options: Vec<_> = base_filter::scan(&state.store.base_directory(&library))?
            .into_iter()
            .map(|base| listed(base, 0))
            .collect();
        options.extend(
            state
                .store
                .stored_filters()?
                .into_iter()
                .map(|(base, registered_at)| listed(base, registered_at)),
        );
        options.sort_by_cached_key(|option| option.base.name().to_lowercase());
        Ok(options)
    })
    .await
}

#[tauri::command]
async fn pick_base_filter(app: tauri::AppHandle) -> Result<Option<BaseFilter>> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let directory = state.store.base_directory(&state.store.load()?);
        let locale = i18n::current_locale();
        let mut dialog = app
            .dialog()
            .file()
            .set_title(i18n::dialog_pick_base_filter(locale))
            .add_filter(i18n::dialog_poe2_filter_ext(locale), &["filter"]);
        if directory.is_dir() {
            dialog = dialog.set_directory(directory);
        }
        dialog
            .blocking_pick_file()
            .map(|file| {
                let path = file.into_path().map_err(|error| error.to_string())?;
                BaseFilter::from_file(&path)
            })
            .transpose()
    })
    .await
}

/// Sends a source download's progress to the interface as `base-download` events.
fn download_reporter(
    app: &tauri::AppHandle,
    source: &str,
) -> impl Fn(base_filter::DownloadProgress) + Send + Sync + 'static {
    let app = app.clone();
    let source = source.to_owned();
    move |progress| {
        let _ = app.emit(
            "base-download",
            json!({ "source": source, "progress": progress }),
        );
    }
}

#[tauri::command]
async fn source_filters(
    app: tauri::AppHandle,
    source: String,
    cached_only: bool,
) -> Result<Vec<BaseFilter>> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        if cached_only {
            state.store.source_cache(&source)
        } else {
            let report = download_reporter(&app, &source);
            state
                .store
                .source_download(&source, &BTreeSet::new(), report)
        }
    })
    .await
}

#[tauri::command]
fn base_download_cancel(state: State<'_, Desktop>) {
    state.store.cancel_source_download();
}

#[tauri::command]
async fn base_download_offers(
    app: tauri::AppHandle,
    names: Vec<String>,
) -> Result<BTreeMap<String, Vec<DownloadOffer>>> {
    on_worker(move || app.state::<Desktop>().store.download_offers(&names)).await
}

#[tauri::command]
async fn scheme_download_base(app: tauri::AppHandle, id: String, source: String) -> Result<()> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let before = state.store.load()?;
        let scheme = Store::get(&before, &id)?;
        let hint = scheme.profile["baseFilterHint"]
            .as_str()
            .filter(|_| scheme.profile["baseFilter"].is_null())
            .ok_or("方案无需下载基础过滤器")?;
        let report = download_reporter(&app, &source);
        let filters = state
            .store
            .source_download(&source, &BTreeSet::new(), report)?;
        let base = matching_download(&filters, hint, None)
            .ok_or_else(|| format!("下载列表中未找到唯一的同名过滤器「{hint}」"))?;
        let _guard = state.changes.lock().map_err(|error| error.to_string())?;
        let mut current = state.store.load()?;
        let scheme = Store::get_mut(&mut current, &id)?;
        if !scheme.profile["baseFilter"].is_null()
            || scheme.profile["baseFilterHint"].as_str() != Some(hint)
        {
            return Err("方案的基础过滤器已更改".into());
        }
        state
            .store
            .set_downloaded_base(scheme, &base, false, None)?;
        state.store.persist(&current)
    })
    .await
}

#[tauri::command]
async fn base_styles(app: tauri::AppHandle, base: BaseFilter) -> Result<Value> {
    on_worker(move || app.state::<Desktop>().store.base_styles(base)).await
}

#[tauri::command]
async fn base_rules(app: tauri::AppHandle, base: BaseFilter, profile: Value) -> Result<Value> {
    on_worker(move || {
        let overlays = profile["overlays"].clone();
        app.state::<Desktop>().store.base_rules(base, &overlays)
    })
    .await
}

#[tauri::command]
async fn catalog_bootstrap(
    game_version: Option<String>,
    league: Option<String>,
) -> Result<Value> {
    on_worker(move || {
        profile_ops::catalog_bootstrap(game_version.as_deref(), league.as_deref())
    })
    .await
}

#[tauri::command]
async fn editor_snapshot(profile: Value, market: Option<Value>) -> Result<Value> {
    on_worker(move || profile_ops::editor_snapshot(&profile, market.as_ref())).await
}

#[tauri::command]
async fn profile_mutate(
    profile: Value,
    op: Option<Value>,
    ops: Option<Vec<Value>>,
    include_snapshot: Option<bool>,
) -> Result<Value> {
    on_worker(move || {
        let snap = include_snapshot.unwrap_or(false);
        if let Some(batch) = ops {
            profile_ops::mutate_batch(&profile, batch, snap)
        } else if let Some(single) = op {
            profile_ops::mutate(&profile, single, snap)
        } else {
            Err("缺少变更命令 op 或 ops".into())
        }
    })
    .await
}

#[tauri::command]
async fn picker_search(
    game_version: Option<String>,
    league: Option<String>,
    query: String,
) -> Result<Value> {
    on_worker(move || {
        profile_ops::picker_search(game_version.as_deref(), league.as_deref(), &query)
    })
    .await
}

#[tauri::command]
async fn picker_mutate_target(
    game_version: Option<String>,
    league: Option<String>,
    target: Value,
    action: Value,
) -> Result<Value> {
    on_worker(move || {
        profile_ops::picker_mutate_target(
            game_version.as_deref(),
            league.as_deref(),
            &target,
            &action,
        )
    })
    .await
}

#[tauri::command]
async fn validate_overlay_condition(line: String) -> Result<Value> {
    on_worker(move || profile_ops::validate_overlay_condition(&line)).await
}

#[tauri::command]
async fn default_profile(
    server: Option<String>,
    league: Option<String>,
    game_version: Option<String>,
) -> Result<Value> {
    on_worker(move || {
        engine::call(
            "defaultProfile",
            json!({
                "server": server,
                "league": league,
                "gameVersion": game_version,
            }),
        )
    })
    .await
}

#[tauri::command]
async fn validate_profile(profile: Value) -> Result<Value> {
    on_worker(move || engine::call("validate", profile)).await
}

#[tauri::command]
async fn regex_bootstrap(locale: Option<String>) -> Result<Value> {
    on_worker(move || profile_ops::regex_bootstrap(locale.as_deref())).await
}

#[tauri::command]
async fn regex_mutate(payload: Value) -> Result<Value> {
    on_worker(move || profile_ops::regex_mutate(payload)).await
}

#[tauri::command]
async fn preview(app: tauri::AppHandle, profile: Value) -> Result<Value> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let snapshot = profile["league"].as_str().and_then(|league| {
            state
                .market(Server::from_profile(&profile))
                .snapshot(league)
        });
        state.store.preview(profile, snapshot)
    })
    .await
}

#[tauri::command]
async fn scheme_save(app: tauri::AppHandle, edit: Edit) -> Result<Saved> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        let mut library = state.store.load()?;
        // 已安装的方案保存后马上重新生成，用的是和「重新生成」相同的行情快照。
        let market = Store::get(&library, edit.id.as_deref().unwrap_or_default())
            .ok()
            .and_then(|scheme| state.market(scheme.server()).snapshot(scheme.league()));
        state.store.save(&mut library, edit, market)
    })
    .await
}

#[tauri::command]
fn scheme_copy(state: State<'_, Desktop>, id: String) -> Result<String> {
    let _guard = state.changes.lock().map_err(|e| e.to_string())?;
    state.store.duplicate(&mut state.store.load()?, &id)
}

#[tauri::command]
fn scheme_remove(state: State<'_, Desktop>, id: String, remove_file: bool) -> Result<()> {
    let _guard = state.changes.lock().map_err(|e| e.to_string())?;
    let mut library = state.store.load()?;
    Store::get(&library, &id)?;
    state.store.remove(&mut library, &id, remove_file)
}

#[tauri::command]
async fn scheme_update_info(
    app: tauri::AppHandle,
    id: String,
    name: String,
    description: String,
) -> Result<()> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        state
            .store
            .set_info(&mut state.store.load()?, &id, &name, &description)
    })
    .await
}

#[tauri::command]
async fn scheme_uninstall(app: tauri::AppHandle, id: String) -> Result<()> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        state.store.uninstall(&mut state.store.load()?, &id)
    })
    .await
}

#[tauri::command]
async fn scheme_share(app: tauri::AppHandle, id: String) -> Result<String> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        Store::share(Store::get(&state.store.load()?, &id)?)
    })
    .await
}

#[tauri::command]
async fn inspect_share(
    app: tauri::AppHandle,
    code: String,
    server: Server,
    name: Option<String>,
) -> Result<Value> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let library = state.store.load()?;
        state
            .store
            .inspect_share(&library, &code, server, name.as_deref(), |target| {
                state.market(target).catalog(false)
            })
    })
    .await
}

#[tauri::command]
async fn scheme_import(
    app: tauri::AppHandle,
    code: String,
    server: Server,
    league: Option<String>,
    name: Option<String>,
) -> Result<Value> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let mut decoded = share_code::decode(&code)?;
        let fields = decoded
            .share
            .profile
            .as_object_mut()
            .ok_or("无效的方案内容")?;
        if let Some(target) = fields.get("server") {
            if target != &json!(server) {
                return Err(i18n::err_share_server_mismatch(i18n::current_locale()).into());
            }
        }
        if let Some(league) = league {
            let catalog = state.market(server).catalog(false)?;
            let live_leagues = store::catalog_leagues(&catalog);
            store::validate_replacement_league(&league, &live_leagues)?;
            fields.insert("league".into(), json!(league));
        }
        fields.insert("server".into(), json!(server));
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        let mut library = state.store.load()?;
        let ignored = decoded.ignored;
        let id = state.store.import_decoded(&mut library, decoded, name)?;
        state.store.commit_imported_server(&mut library, server)?;
        let _ = state.schedule[&server].send(());
        let missing = state.store.missing(Store::get(&library, &id)?);
        Ok(json!({ "id": id, "missing": missing, "ignored": ignored }))
    })
    .await
}

#[tauri::command]
fn scheme_auto(state: State<'_, Desktop>, id: String, enabled: bool) -> Result<()> {
    let _guard = state.changes.lock().map_err(|e| e.to_string())?;
    let mut library = state.store.load()?;
    Store::get_mut(&mut library, &id)?.auto_refresh = enabled;
    state.store.persist(&library)
}

#[tauri::command]
async fn scheme_install(app: tauri::AppHandle, id: String) -> Result<()> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let _guard = state.changes.lock().map_err(|e| e.to_string())?;
        let mut library = state.store.load()?;
        let directory = library.settings.filter_directory.clone();
        let target = Store::get(&library, &id)?;
        state
            .store
            .check_install_target(&library, target, &target.name)?;
        let scheme = Store::get_mut(&mut library, &id)?;
        let snapshot = state.market(scheme.server()).snapshot(scheme.league());
        let result = state.store.install(scheme, snapshot, directory.as_deref());
        if let Err(reason) = &result {
            scheme.set_status(Some(SchemeStatusKind::Error), reason.to_owned());
        }
        state.store.persist(&library)?;
        result
    })
    .await
}

#[tauri::command]
fn local_sound(
    state: State<'_, Desktop>,
    id: Option<String>,
    name: String,
    base: Option<BaseFilter>,
) -> Result<String> {
    use base64::Engine;
    let library = state.store.load()?;
    let scheme = id
        .as_deref()
        .map(|id| Store::get(&library, id))
        .transpose()?;
    let data = if let Some(base) = base {
        state.store.preview_base_audio(base, &name)?
    } else {
        state.store.audio(scheme, &name)?
    };
    Ok(base64::engine::general_purpose::STANDARD.encode(data))
}

#[tauri::command]
async fn inspect_base_sounds(
    app: tauri::AppHandle,
    base: BaseFilter,
    league: Option<String>,
) -> Result<Value> {
    on_worker(move || {
        app.state::<Desktop>()
            .store
            .inspect_base_sounds(&base, league.as_deref())
    })
    .await
}

#[tauri::command]
async fn export_sound_pack(
    app: tauri::AppHandle,
    input: store::ExportSoundPackInput,
) -> Result<bool> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let (pack_input, suggested_name) = state.store.plan_sound_pack(input)?;
        let locale = i18n::current_locale();
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name(suggested_name)
            .add_filter(i18n::dialog_sound_pack_ext(locale), &["zip"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file.into_path().map_err(|error| error.to_string())?;
        let (path, replace) = match path.extension() {
            Some(extension) if extension.eq_ignore_ascii_case("zip") => (path, true),
            None => (path.with_extension("zip"), false),
            _ => return Err(i18n::err_pick_zip_filename(locale).into()),
        };
        sound_pack::pack_sound_pack_file(&pack_input, &path, replace)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
async fn pick_sound_pack(app: tauri::AppHandle) -> Result<Option<Value>> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let locale = i18n::current_locale();
        let Some(file) = app
            .dialog()
            .file()
            .set_title(i18n::dialog_pick_sound_pack(locale))
            .add_filter(i18n::dialog_sound_pack_ext(locale), &["zip"])
            .add_filter(i18n::dialog_all_files(locale), &["*"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|error| error.to_string())?;
        let _guard = state.changes.lock().map_err(|error| error.to_string())?;
        let staged = state.store.stage_sound_pack(&path)?;
        Ok(Some(staged))
    })
    .await
}

#[tauri::command]
fn read_staged_sound(state: State<'_, Desktop>, sha256: String) -> Result<String> {
    state.store.read_staged_sound(&sha256)
}

#[tauri::command]
async fn rule_code_encode(
    app: tauri::AppHandle,
    rules: Vec<Value>,
    league: Option<String>,
    scheme_id: Option<String>,
) -> Result<String> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let mut sound_hashes = BTreeMap::new();
        let mut game_version: Option<String> = None;
        if let Ok(library) = state.store.load() {
            if let Some(id) = scheme_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if let Ok(scheme) = Store::get(&library, id) {
                    sound_hashes.extend(scheme.sound_hashes().clone());
                    game_version = scheme.profile["gameVersion"].as_str().map(str::to_owned);
                }
            }
        }
        rule_code::encode(
            &rules,
            league.as_deref(),
            game_version.as_deref(),
            &sound_hashes,
        )
    })
    .await
}

#[tauri::command]
async fn rule_code_inspect(
    app: tauri::AppHandle,
    code: String,
    league: Option<String>,
    scheme_id: Option<String>,
    known_sounds: Option<Vec<String>>,
) -> Result<Value> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let mut store_blob_hashes = BTreeSet::<String>::new();
        if let Ok(entries) = fs::read_dir(state.store.root.join("sounds")) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    if sound_pack::valid_sha256(name) && entry.path().is_file() {
                        store_blob_hashes.insert(name.to_ascii_lowercase());
                    }
                }
            }
        }

        let library = state.store.load().ok();
        let active_scheme = scheme_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|id| library.as_ref().and_then(|lib| Store::get(lib, id).ok()));
        let game_version = active_scheme
            .and_then(|s| s.profile["gameVersion"].as_str())
            .map(str::to_owned);

        let known: std::collections::HashSet<String> = match known_sounds {
            Some(list) => list
                .into_iter()
                .filter(|s| !s.trim().is_empty())
                .collect(),
            None => active_scheme
                .map(|s| s.sound_names().into_iter().collect())
                .unwrap_or_default(),
        };

        let mut store_named_sounds = BTreeMap::<String, String>::new();
        if let Some(lib) = &library {
            for scheme in &lib.schemes {
                for (name, hash) in scheme.sound_hashes() {
                    let lower_hash = hash.to_ascii_lowercase();
                    if store_blob_hashes.contains(&lower_hash) {
                        store_named_sounds
                            .entry(name.clone())
                            .or_insert(lower_hash);
                    }
                }
            }
        }
        if let Some(scheme) = active_scheme {
            for (name, hash) in scheme.sound_hashes() {
                let lower_hash = hash.to_ascii_lowercase();
                if store_blob_hashes.contains(&lower_hash) {
                    store_named_sounds.insert(name.clone(), lower_hash);
                }
            }
        }

        let inspection = rule_code::inspect(
            &code,
            league.as_deref(),
            game_version.as_deref(),
            &known,
            &store_named_sounds,
            &store_blob_hashes,
        )?;
        serde_json::to_value(inspection).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn scheme_download(app: tauri::AppHandle, id: String) -> Result<bool> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let library = state.store.load()?;
        let scheme = Store::get(&library, &id)?;
        let snapshot = state.market(scheme.server()).snapshot(scheme.league());
        let (text, sounds) = state.store.prepare_filter(scheme, snapshot)?;
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name(format!("{}.zip", scheme.name))
            .add_filter("ZIP", &["zip"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file.into_path().map_err(|e| e.to_string())?;
        let (path, replace) = match path.extension() {
            Some(extension) if extension.eq_ignore_ascii_case("zip") => (path, true),
            None => (path.with_extension("zip"), false),
            _ => return Err(i18n::err_pick_zip_filename(i18n::current_locale()).into()),
        };
        let bytes = store::filter_zip(&scheme.name, &text, sounds)?;
        store::write_file(&path, &bytes, replace)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
async fn scheme_export_package(
    app: tauri::AppHandle,
    ids: Vec<String>,
    title: Option<String>,
) -> Result<bool> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let planned = {
            let _guard = state.changes.lock().map_err(|error| error.to_string())?;
            let library = state.store.load()?;
            let schemes = ids
                .iter()
                .map(|id| Store::get(&library, id))
                .collect::<Result<Vec<_>>>()?;
            let mut registry = state.store.registry()?;
            let planned = state
                .store
                .plan_package(&mut registry, &schemes, title)?;
            // Identities stay registered, so a cancelled export reuses them next time.
            state.store.save_registry(&registry)?;
            planned
        };
        let locale = i18n::current_locale();
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name(planned.file_name())
            .add_filter(i18n::dialog_scheme_package_ext(locale), &["zip"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file.into_path().map_err(|error| error.to_string())?;
        let (path, replace) = match path.extension() {
            Some(extension) if extension.eq_ignore_ascii_case("zip") => (path, true),
            None => (path.with_extension("zip"), false),
            _ => return Err(i18n::err_pick_zip_filename(locale).into()),
        };
        state.store.write_package_file(planned, &path, replace)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
async fn pick_scheme_package(app: tauri::AppHandle) -> Result<Option<Value>> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let locale = i18n::current_locale();
        let Some(file) = app
            .dialog()
            .file()
            .set_title(i18n::dialog_pick_scheme_package(locale))
            .add_filter(i18n::dialog_scheme_package_ext(locale), &["zip"])
            .add_filter(i18n::dialog_all_files(locale), &["*"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|error| error.to_string())?;
        let package = state.store.open_package(&path)?;
        let server = package.server();
        let _guard = state.changes.lock().map_err(|error| error.to_string())?;
        let library = state.store.load()?;
        let registry = state.store.registry()?;
        let catalog = state.market(server).catalog(false)?;
        let plan = state.store.plan_import(
            &package,
            &library,
            &registry,
            &store::catalog_leagues(&catalog),
        )?;
        Ok(Some(json!({
            "path": display_directory(&path),
            "title": package.manifest.title,
            "current": library.server,
            "plan": plan,
            "catalog": catalog,
        })))
    })
    .await
}

#[tauri::command]
async fn scheme_import_package(
    app: tauri::AppHandle,
    path: String,
    decisions: PackageDecisions,
) -> Result<Value> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let mut package = state.store.open_package(Path::new(&path))?;
        let server = package.server();
        let _guard = state.changes.lock().map_err(|error| error.to_string())?;
        let mut library = state.store.load()?;
        let mut registry = state.store.registry()?;
        let catalog = state.market(server).catalog(false)?;
        let ids = state.store.import_package(
            &mut library,
            &mut registry,
            &mut package,
            &decisions,
            &store::catalog_leagues(&catalog),
        )?;
        // The table first: an updated scheme may point at a copy only it records.
        state.store.save_registry(&registry)?;
        state.store.commit_imported_server(&mut library, server)?;
        let _ = state.schedule[&server].send(());
        Ok(json!({ "ids": ids }))
    })
    .await
}

#[tauri::command]
fn update_status(state: State<'_, Desktop>) -> Result<Value> {
    Ok(state.update.lock().map_err(|e| e.to_string())?.view())
}

// ---- AI 助手与内置 MCP 服务 ----

#[tauri::command]
fn ai_config_get(state: State<'_, Desktop>) -> Result<ai::AiConfigView> {
    state.ai.config_view()
}

#[tauri::command]
fn ai_config_save(
    state: State<'_, Desktop>,
    patch: ai::AiConfigPatch,
) -> Result<ai::AiConfigView> {
    state.ai.save_config(patch)
}

#[tauri::command]
async fn ai_list_models(
    app: tauri::AppHandle,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<ai::ModelOption>> {
    app.state::<Desktop>()
        .ai
        .list_models(base_url, api_key)
        .await
}

#[tauri::command]
async fn ai_test_connection(
    app: tauri::AppHandle,
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
) -> Result<String> {
    app.state::<Desktop>()
        .ai
        .test_connection(base_url, api_key, model)
        .await
}

#[tauri::command]
async fn ai_test_web_search(
    app: tauri::AppHandle,
    web_api_base_url: Option<String>,
    web_api_key: Option<String>,
    fallback_base_url: Option<String>,
    fallback_api_key: Option<String>,
) -> Result<String> {
    app.state::<Desktop>()
        .ai
        .test_web_search(web_api_base_url, web_api_key, fallback_base_url, fallback_api_key)
        .await
}

#[tauri::command]
fn ai_sessions_list(state: State<'_, Desktop>) -> Result<Vec<ai::AiSessionSummary>> {
    state.ai.list_sessions()
}

#[tauri::command]
fn ai_session_get(state: State<'_, Desktop>, id: String) -> Result<ai::AiSession> {
    state.ai.get_session(&id)
}

#[tauri::command]
fn ai_session_create(state: State<'_, Desktop>, title: Option<String>) -> Result<ai::AiSession> {
    state.ai.create_session(title.as_deref())
}

#[tauri::command]
fn ai_session_delete(state: State<'_, Desktop>, id: String) -> Result<()> {
    state.ai.delete_session(&id)
}

#[tauri::command]
fn ai_send_message(
    app: tauri::AppHandle,
    session_id: Option<String>,
    text: String,
    ui_context: Option<UiContext>,
) -> Result<Value> {
    let (run_id, session) = app
        .state::<Desktop>()
        .ai
        .send_message(app.clone(), session_id, text, ui_context)?;
    Ok(json!({ "runId": run_id, "session": session }))
}

#[tauri::command]
fn ai_approve_tool(state: State<'_, Desktop>, run_id: String, call_id: String, approved: bool) -> Result<()> {
    state.ai.approve_tool(&run_id, &call_id, approved)
}

#[tauri::command]
fn ai_cancel_run(state: State<'_, Desktop>, run_id: Option<String>) -> Result<()> {
    state.ai.cancel_run(run_id.as_deref())
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Value> {
    let state = app.state::<Desktop>();
    {
        let mut update = state.update.lock().map_err(|e| e.to_string())?;
        if !update.begin_check() {
            return Ok(update.view());
        }
        let _ = app.emit("app-update", update.view());
    }

    let result = match app
        .updater_builder()
        .header("X-Client-Id", &state.client_id)
        .and_then(|builder| builder.header("X-App-Version", env!("CARGO_PKG_VERSION")))
        .and_then(|builder| builder.build())
    {
        Ok(updater) => updater.check().await,
        Err(error) => Err(error),
    };
    let auto_update = state
        .store
        .load()
        .map(|library| library.settings.auto_update)
        .unwrap_or(true);
    let existing_staged = match &result {
        Ok(Some(offer)) => updater::updater_pubkey(app.config()).and_then(|pubkey| {
            updater::load_valid_staged(&state.store.root, env!("CARGO_PKG_VERSION"), pubkey)
                .filter(|(staged, _)| staged.version == offer.version)
        }),
        _ => None,
    };
    let (status, trigger_auto_download) = {
        let mut update = state.update.lock().map_err(|e| e.to_string())?;
        update.last_checked = Some(std::time::Instant::now());
        match result {
            Ok(Some(offer)) => {
                if let Some((staged, bytes)) = existing_staged {
                    update.staged = Some(staged);
                    update.bytes = Some(bytes);
                    update.phase = "ready";
                } else {
                    update.phase = "available";
                }
                update.offer = Some(offer);
            }
            Ok(None) => {
                update.phase = "current";
                update.offer = None;
            }
            Err(error) => {
                update.phase = if update.offer.is_some() {
                    "available"
                } else {
                    "error"
                };
                update.error = Some(i18n::err_update_check(
                    i18n::current_locale(),
                    &error.to_string(),
                ));
            }
        }
        let trigger = auto_update && update.phase == "available";
        (update.view(), trigger)
    };
    let _ = app.emit("app-update", &status);
    if trigger_auto_download {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = update_download(handle).await;
        });
    }
    Ok(status)
}

#[tauri::command]
async fn update_download(app: tauri::AppHandle) -> Result<Value> {
    let state = app.state::<Desktop>();
    let offer = {
        let locale = i18n::current_locale();
        let mut update = state.update.lock().map_err(|e| e.to_string())?;
        if update.phase != "available" {
            return Err(i18n::err_update_none_to_download(locale).into());
        }
        let offer = update
            .offer
            .clone()
            .ok_or_else(|| i18n::err_update_none_to_download(locale))?;
        update.phase = "downloading";
        update.error = None;
        update.received_bytes = 0;
        update.total_bytes = None;
        let _ = app.emit("app-update", update.view());
        offer
    };
    let mut last_emit = None;
    let result = offer
        .download(
            |chunk, total| {
                if let Ok(mut update) = state.update.lock() {
                    update.received_bytes = update.received_bytes.saturating_add(chunk as u64);
                    update.total_bytes = total;
                    let now = std::time::Instant::now();
                    if last_emit
                        .is_none_or(|last| now.duration_since(last) >= Duration::from_millis(120))
                    {
                        last_emit = Some(now);
                        let _ = app.emit("app-update", update.view());
                    }
                }
            },
            || {
                if let Ok(mut update) = state.update.lock() {
                    update.phase = "verifying";
                    let _ = app.emit("app-update", update.view());
                }
            },
        )
        .await;
    let staged_result = match &result {
        Ok(bytes) => Some(updater::stage_update(&state.store.root, &offer, bytes)),
        Err(_) => None,
    };
    let mut update = state.update.lock().map_err(|e| e.to_string())?;
    update.last_checked = Some(std::time::Instant::now());
    match result {
        Ok(bytes) => {
            if let Some(Ok(staged)) = staged_result {
                update.staged = Some(staged);
            }
            update.bytes = Some(bytes);
            update.phase = "ready";
        }
        Err(error) => {
            update.error = Some(i18n::err_update_download_or_sig(
                i18n::current_locale(),
                &error.to_string(),
            ));
            update.phase = "available";
        }
    }
    let _ = app.emit("app-update", update.view());
    Ok(update.view())
}

#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> Result<Value> {
    on_worker(move || {
        let state = app.state::<Desktop>();
        let locale = i18n::current_locale();
        let (offer, staged, bytes) = {
            let mut update = state.update.lock().map_err(|e| e.to_string())?;
            if update.offer.is_none() && update.staged.is_none() {
                return Err(i18n::err_update_none_to_install(locale).into());
            }
            let bytes = update
                .bytes
                .take()
                .ok_or_else(|| i18n::err_update_download_first(locale))?;
            let offer = update.offer.clone();
            let staged = update.staged.clone();
            update.phase = "installing";
            let _ = app.emit("app-update", update.view());
            (offer, staged, bytes)
        };
        let install_result = if let Some(offer) = offer {
            offer.install(&bytes).map_err(|e| e.to_string())
        } else if let Some(staged) = staged {
            let args: Vec<String> = std::env::args().skip(1).collect();
            updater::launch_staged_installer(&state.store.root, &staged, &bytes, &args)
                .map(|()| std::process::exit(0))
        } else {
            Err(i18n::err_update_none_to_install(locale).into())
        };
        let mut update = state.update.lock().map_err(|e| e.to_string())?;
        if let Err(error) = install_result {
            update.bytes = Some(bytes);
            update.phase = "ready";
            update.error = Some(i18n::err_update_launch_failed(locale, &error));
        }
        Ok(update.view())
    })
    .await
}

fn open_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let should_recheck = app
        .try_state::<Desktop>()
        .and_then(|state| state.update.lock().ok().map(|u| u.should_recheck_on_open(std::time::Instant::now(), UPDATE_RECHECK_ON_OPEN_COOLDOWN)))
        .unwrap_or(false);
    if should_recheck {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = check_update(handle).await;
        });
    }
}

fn setup(app: &mut tauri::App) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let executable = std::env::current_exe()?;
    let root = executable
        .parent()
        .ok_or("无法确定客户端安装目录")?
        .join("data");
    let prepare_data_directory = || -> Result<()> {
        std::fs::create_dir_all(&root).map_err(|e| format!("{}: {e}", root.display()))?;
        writable_directory(&root)?;
        Ok(())
    };
    if let Err(reason) = prepare_data_directory() {
        app.dialog()
            .message(i18n::dialog_startup_data_error(i18n::current_locale(), &reason))
            .title("PoE2 Realtime Filter")
            .kind(tauri_plugin_dialog::MessageDialogKind::Error)
            .show(move |_| handle.exit(1));
        return Ok(());
    }
    let game = app
        .path()
        .document_dir()?
        .join("My Games")
        .join("Path of Exile 2");
    let store = Store::new(root.clone(), game);
    let initial_locale = store
        .load()
        .map(|library| library.settings.locale)
        .unwrap_or_default();
    i18n::set_current_locale(initial_locale);
    let initial_update = if let Some(pubkey) = updater::updater_pubkey(app.config()) {
        let auto_update = store
            .load()
            .map(|library| library.settings.auto_update)
            .unwrap_or(true);
        let args: Vec<String> = std::env::args().skip(1).collect();
        if updater::apply_staged_on_startup(
            &root,
            env!("CARGO_PKG_VERSION"),
            pubkey,
            auto_update,
            &args,
        ) {
            std::process::exit(0);
        }
        if let Some((staged, bytes)) =
            updater::load_valid_staged(&root, env!("CARGO_PKG_VERSION"), pubkey)
        {
            UpdateStatus {
                staged: Some(staged),
                bytes: Some(bytes),
                phase: "ready",
                ..Default::default()
            }
        } else {
            UpdateStatus {
                phase: "idle",
                ..Default::default()
            }
        }
    } else {
        UpdateStatus {
            phase: "idle",
            ..Default::default()
        }
    };
    let mut schedule = BTreeMap::new();
    let mut signals = Vec::new();
    for server in Server::ALL {
        let (sender, receiver) = mpsc::channel();
        schedule.insert(server, sender);
        signals.push((server, receiver));
    }
    let client_id = updater::load_or_create_client_id(&root)
        .map_err(std::io::Error::other)?;
    app.manage(Desktop {
        client_id,
        store,
        saved_conditions: saved_conditions::File::new(root.join("saved-conditions.json")),
        ai: AiManager::new(root.clone()),
        markets: BTreeMap::from([
            (
                Server::International,
                market::Market::new(root.join("market"), Server::International)
                    .map_err(std::io::Error::other)?,
            ),
            (
                Server::Tencent,
                market::Market::new(root.join("market-tencent"), Server::Tencent)
                    .map_err(std::io::Error::other)?,
            ),
        ]),
        changes: Mutex::new(()),
        refresh: Server::ALL
            .into_iter()
            .map(|server| (server, Mutex::new(())))
            .collect(),
        schedule,
        update: Mutex::new(initial_update),
    });
    let window = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or("主窗口配置不存在")?;
    // Launched by the startup entry: stay in the tray until the window is opened.
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, window)?
        .visible(!autostart::requested())
        .data_directory(root.join("webview"));
    // 屏幕逻辑宽度足够放下双右侧栏（检查器 + AI 助手）时，从首帧起直接以 1520×920 居中建窗，避免闪烁和首屏竞态。
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor().max(1.0);
        let work_w = f64::from(monitor.size().width) / scale;
        let work_h = f64::from(monitor.size().height) / scale;
        if work_w >= 1480.0 {
            let target_w = 1520.0_f64.min(work_w - 32.0);
            let target_h = 920.0_f64.min((work_h - 80.0).max(600.0));
            builder = builder.inner_size(target_w, target_h).center();
        }
    }
    let webview = builder.build();
    if let Err(reason) = webview {
        app.dialog()
            .message(i18n::dialog_startup_window_error(
                initial_locale,
                &root.display().to_string(),
                &reason.to_string(),
            ))
            .title("PoE2 Realtime Filter")
            .kind(tauri_plugin_dialog::MessageDialogKind::Error)
            .show(move |_| handle.exit(1));
        return Ok(());
    }
    let tray_menu = build_tray_menu(app.handle(), initial_locale)?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("PoE2 Realtime Filter")
        .menu(&tray_menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => open_main(app),
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(event, tauri::tray::TrayIconEvent::DoubleClick { .. }) {
                open_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    for (server, signal) in signals {
        let handle = handle.clone();
        std::thread::spawn(move || loop {
            let state = handle.state::<Desktop>();
            let refresh = state.refresh_leagues(server, false, None);
            let base_refresh = state.refresh_base_filters(server);
            let outcome = refresh.and(base_refresh);
            let _ = handle.emit(
                "local-refresh",
                json!({ "server": server, "error": outcome.err() }),
            );
            let minutes = state
                .store
                .load()
                .map(|library| library.refresh(server).interval_minutes)
                .unwrap_or(120)
                .clamp(1, 1440);
            if matches!(
                signal.recv_timeout(Duration::from_secs(u64::from(minutes) * 60)),
                Err(mpsc::RecvTimeoutError::Disconnected)
            ) {
                break;
            }
        });
    }
    let update_app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let _ = check_update(update_app.clone()).await;
            tokio::time::sleep(UPDATE_CHECK_INTERVAL).await;
        }
    });
    // 启动后台预热常驻单线程 QuickJS 引擎，避免首次保存或预览承受冷启动延迟。
    engine::prewarm();
    // 默认随客户端启动 PoE2 Filter 本地 MCP 服务（127.0.0.1），同时供内置 AI 助手调用。
    let mcp_app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let _ = mcp_app.state::<Desktop>().ai.start_mcp(mcp_app.clone()).await;
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            open_main(app)
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(setup)
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            item_icon,
            library,
            local_catalog,
            select_server,
            local_market,
            trade_leagues,
            open_trade_market,
            open_ai_link,
            saved_conditions,
            saved_conditions_put,
            saved_conditions_remove,
            ai_config_get,
            ai_config_save,
            ai_list_models,
            ai_test_connection,
            ai_test_web_search,
            ai_sessions_list,
            ai_session_get,
            ai_session_create,
            ai_session_delete,
            ai_send_message,
            ai_approve_tool,
            ai_cancel_run,
            refresh_market,
            save_settings,
            set_autostart,
            set_auto_update,
            set_locale,
            pick_filter_directory,
            save_filter_directory,
            scan_base_filters,
            pick_base_filter,
            source_filters,
            base_download_cancel,
            base_download_offers,
            scheme_download_base,
            base_styles,
            base_rules,
            catalog_bootstrap,
            editor_snapshot,
            profile_mutate,
            picker_search,
            picker_mutate_target,
            validate_overlay_condition,
            default_profile,
            validate_profile,
            regex_bootstrap,
            regex_mutate,
            preview,
            scheme_save,
            scheme_copy,
            scheme_remove,
            scheme_update_info,
            scheme_uninstall,
            scheme_share,
            inspect_share,
            scheme_import,
            scheme_auto,
            scheme_install,
            local_sound,
            inspect_base_sounds,
            export_sound_pack,
            pick_sound_pack,
            read_staged_sound,
            rule_code_encode,
            rule_code_inspect,
            scheme_download,
            scheme_export_package,
            pick_scheme_package,
            scheme_import_package,
            update_status,
            check_update,
            update_download,
            update_install
        ])
        .run(tauri::generate_context!())
        .expect("PoE2 Realtime Filter startup failed");
}

#[cfg(all(test, windows, debug_assertions))]
mod updater_tests {
    use super::*;
    use std::{
        cell::Cell,
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };

    #[test]
    fn update_recheck_on_open_respects_cooldown_and_active_phases() {
        let now = std::time::Instant::now();
        let cooldown = Duration::from_secs(900);
        let mut status = UpdateStatus {
            phase: "idle",
            ..Default::default()
        };
        assert!(status.should_recheck_on_open(now, cooldown));
        assert_eq!(status.view()["currentVersion"], json!(env!("CARGO_PKG_VERSION")));
        status.last_checked = Some(now);
        assert!(!status.should_recheck_on_open(now + Duration::from_secs(899), cooldown));
        assert!(status.should_recheck_on_open(now + cooldown, cooldown));
        for phase in ["checking", "downloading", "verifying", "ready", "installing"] {
            status.phase = phase;
            assert!(!status.should_recheck_on_open(now + cooldown, cooldown));
        }
    }

    #[test]
    fn update_check_can_retry_and_preserves_updates_in_progress() {
        let mut status = UpdateStatus {
            phase: "idle",
            ..Default::default()
        };
        assert!(status.begin_check());
        assert_eq!(status.phase, "checking");
        assert!(!status.begin_check());
        for phase in ["current", "error", "available"] {
            status.phase = phase;
            status.error = Some("failed".into());
            assert!(status.begin_check());
            assert!(status.error.is_none());
        }
        status.bytes = Some(vec![1]);
        for phase in ["downloading", "verifying", "ready", "installing"] {
            status.phase = phase;
            assert!(!status.begin_check());
            assert_eq!(status.phase, phase);
            assert_eq!(status.bytes.as_deref(), Some([1].as_slice()));
        }
    }

    #[test]
    fn updater_download_reports_progress_and_rejects_invalid_signature() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let fixture_url = format!("{address}/fixture");
        let manifest = json!({
            "version": "9.9.9",
            "url": fixture_url,
            "signature": "aW52YWxpZCBzaWduYXR1cmU="
        })
        .to_string();
        let server = std::thread::spawn(move || {
            let mut requests = [
                (manifest.len(), manifest.as_bytes()),
                (262_144, &[42; 65_536]),
            ]
            .into_iter()
            .enumerate();
            for (index, (length, body)) in &mut requests {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let headers = BufReader::new(&stream)
                    .lines()
                    .map_while(std::result::Result::ok)
                    .take_while(|line| !line.is_empty())
                    .count();
                assert!(headers > 0);
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
                )
                .unwrap();
                for _ in 0..if index == 0 { 1 } else { 4 } {
                    stream.write_all(body).unwrap();
                }
            }
        });
        let app = tauri::Builder::<tauri::Wry>::default()
            .any_thread()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(tauri::generate_context!())
            .unwrap();
        tauri::async_runtime::block_on(async {
            let offer = app
                .updater_builder()
                .endpoints(vec![format!("{address}/latest.json").parse().unwrap()])
                .unwrap()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap()
                .check()
                .await
                .unwrap()
                .unwrap();
            let received = Cell::new(0);
            let chunks = Cell::new(0);
            let complete = Cell::new(false);
            let result = offer
                .download(
                    |chunk, length| {
                        assert_eq!(length, Some(262_144));
                        received.set(received.get() + chunk);
                        chunks.set(chunks.get() + 1);
                    },
                    || complete.set(true),
                )
                .await;
            assert!(chunks.get() > 1);
            assert_eq!(received.get(), 262_144);
            assert!(complete.get());
            assert!(
                matches!(result, Err(tauri_plugin_updater::Error::Minisign(_))),
                "{:?}",
                result.err()
            );
        });
        server.join().unwrap();
    }

    #[test]
    fn updater_download_follows_302_redirect_to_presigned_url() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let download_url = format!("{address}/download/test.exe");
        let presigned_path = "/oss/test.exe?Expires=1700000900&OSSAccessKeyId=test&Signature=sig%3D";
        let presigned_url = format!("{address}{presigned_path}");
        let manifest = json!({
            "version": "9.9.9",
            "url": download_url,
            "signature": "aW52YWxpZCBzaWduYXR1cmU="
        })
        .to_string();
        let server = std::thread::spawn(move || {
            for step in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let request_line = BufReader::new(&stream)
                    .lines()
                    .map_while(std::result::Result::ok)
                    .take_while(|line| !line.is_empty())
                    .next()
                    .unwrap_or_default();
                match step {
                    0 => {
                        assert!(request_line.starts_with("GET /latest.json "), "{request_line}");
                        write!(
                            stream,
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            manifest.len()
                        )
                        .unwrap();
                        stream.write_all(manifest.as_bytes()).unwrap();
                    }
                    1 => {
                        assert!(request_line.starts_with("GET /download/test.exe "), "{request_line}");
                        write!(
                            stream,
                            "HTTP/1.1 302 Found\r\nLocation: {presigned_url}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        )
                        .unwrap();
                    }
                    _ => {
                        assert!(
                            request_line.starts_with(&format!("GET {presigned_path} ")),
                            "{request_line}"
                        );
                        let body = [42u8; 65_536];
                        write!(
                            stream,
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .unwrap();
                        stream.write_all(&body).unwrap();
                    }
                }
            }
        });
        let app = tauri::Builder::<tauri::Wry>::default()
            .any_thread()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(tauri::generate_context!())
            .unwrap();
        tauri::async_runtime::block_on(async {
            let offer = app
                .updater_builder()
                .endpoints(vec![format!("{address}/latest.json").parse().unwrap()])
                .unwrap()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap()
                .check()
                .await
                .unwrap()
                .unwrap();
            let received = Cell::new(0);
            let result = offer
                .download(
                    |chunk, _| received.set(received.get() + chunk),
                    || {},
                )
                .await;
            assert_eq!(received.get(), 65_536);
            assert!(
                matches!(result, Err(tauri_plugin_updater::Error::Minisign(_))),
                "{:?}",
                result.err()
            );
        });
        server.join().unwrap();
    }

    #[test]
    fn updater_check_sends_client_id_and_app_version_headers() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let expected_id = uuid::Uuid::new_v4().hyphenated().to_string();
        let expected_id_server = expected_id.clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let headers: Vec<String> = BufReader::new(&stream)
                .lines()
                .map_while(|line| line.ok())
                .take_while(|line| !line.is_empty())
                .collect();
            let lower: Vec<String> = headers.iter().map(|h| h.to_ascii_lowercase()).collect();
            assert!(
                lower.iter().any(|h| h == &format!("x-client-id: {expected_id_server}")),
                "missing x-client-id header: {headers:?}"
            );
            assert!(
                lower
                    .iter()
                    .any(|h| h == &format!("x-app-version: {}", env!("CARGO_PKG_VERSION").to_ascii_lowercase())),
                "missing x-app-version header: {headers:?}"
            );
            let manifest = json!({
                "version": env!("CARGO_PKG_VERSION"),
                "platforms": {}
            })
            .to_string();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                manifest.len(),
                manifest
            )
            .unwrap();
        });
        let app = tauri::Builder::<tauri::Wry>::default()
            .any_thread()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(tauri::generate_context!())
            .unwrap();
        tauri::async_runtime::block_on(async {
            let offer = app
                .updater_builder()
                .endpoints(vec![format!("{address}/latest.json").parse().unwrap()])
                .unwrap()
                .header("X-Client-Id", &expected_id)
                .unwrap()
                .header("X-App-Version", env!("CARGO_PKG_VERSION"))
                .unwrap()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap()
                .check()
                .await
                .unwrap();
            assert!(offer.is_none());
        });
        server.join().unwrap();
    }
}
