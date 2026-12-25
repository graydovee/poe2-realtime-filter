mod import;
mod package;
mod sound_pack;

use crate::{
    base_filter::{self, BaseFilter, Baseline},
    engine::{self, Result},
    i18n::{self, UiLocale},
    market,
    share_code::{self, DecodedShare, Share},
};
use base64::Engine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::SystemTime,
};
use uuid::Uuid;

pub use import::{catalog_leagues, validate_replacement_league};
pub use package::PackageDecisions;
pub use sound_pack::ExportSoundPackInput;
pub use crate::common::{
    digest, display_directory, scheme_description, scheme_name, valid_audio, valid_windows_name,
    write_file, Server, AUDIO_MAX,
};
const AUDIO_TOTAL_MAX: usize = 32 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub directory: PathBuf,
    name: String,
    sha256: String,
    /// Capture time of the market snapshot the installed filter was generated with.
    #[serde(default)]
    pub market_captured_at: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SchemeStatusKind {
    Ok,
    Error,
    Stale,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scheme {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub profile: Value,
    pub auto_refresh: bool,
    pub installed: Option<Installed>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "statusKind")]
    pub status_kind: Option<SchemeStatusKind>,
    #[serde(default)]
    sounds: BTreeMap<String, String>,
}

impl Scheme {
    pub fn server(&self) -> Server {
        Server::from_profile(&self.profile)
    }

    pub fn league(&self) -> &str {
        self.profile["league"].as_str().unwrap_or("Standard")
    }

    pub fn set_status(&mut self, kind: Option<SchemeStatusKind>, status: impl Into<String>) {
        self.status = status.into();
        self.status_kind = if self.status.is_empty() { None } else { kind };
    }

    pub fn clear_status(&mut self) {
        self.status.clear();
        self.status_kind = None;
    }

    pub fn sound_names(&self) -> Vec<String> {
        self.sounds.keys().cloned().collect()
    }

    pub fn sound_hashes(&self) -> &BTreeMap<String, String> {
        &self.sounds
    }
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub interval_minutes: u32,
    pub paused: bool,
    #[serde(default)]
    pub filter_directory: Option<PathBuf>,
    #[serde(default = "default_true")]
    pub auto_update: bool,
    #[serde(default)]
    pub locale: UiLocale,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Library {
    pub settings: Settings,
    #[serde(default)]
    pub tencent_settings: RefreshSettings,
    #[serde(default)]
    pub server: Server,
    pub schemes: Vec<Scheme>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshSettings {
    pub interval_minutes: u32,
    pub paused: bool,
}

impl Default for RefreshSettings {
    fn default() -> Self {
        Self {
            interval_minutes: 120,
            paused: false,
        }
    }
}

impl Library {
    pub fn refresh(&self, server: Server) -> RefreshSettings {
        match server {
            Server::Tencent => self.tencent_settings,
            Server::International => RefreshSettings {
                interval_minutes: self.settings.interval_minutes,
                paused: self.settings.paused,
            },
        }
    }

    pub fn set_refresh(&mut self, server: Server, settings: RefreshSettings) {
        match server {
            Server::Tencent => self.tencent_settings = settings,
            Server::International => {
                self.settings.interval_minutes = settings.interval_minutes;
                self.settings.paused = settings.paused;
            }
        }
    }
}

impl Default for Library {
    fn default() -> Self {
        Self {
            settings: Settings {
                interval_minutes: RefreshSettings::default().interval_minutes,
                paused: false,
                filter_directory: None,
                auto_update: true,
                locale: UiLocale::default(),
            },
            tencent_settings: RefreshSettings::default(),
            server: Server::default(),
            schemes: vec![],
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundMeta {
    pub size: u64,
    pub missing: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub profile: Value,
    #[serde(default)]
    pub sounds: BTreeMap<String, String>,
    #[serde(default)]
    pub retain_sounds: Option<Vec<String>>,
    pub base_filter_changed: Option<bool>,
    /// 是否已确认隐藏 >= 1 D 高价值物品。传 `Some(false)` 时若命中高价值隐藏项则拦截写盘并返回待确认列表。
    #[serde(default)]
    pub confirm_high_value_hide: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub id: String,
    /// 方案已安装，游戏里的过滤器已按保存的内容重新生成。
    pub regenerated: bool,
    /// 方案已安装但没能重新生成时的说明，同时写进方案的状态。
    pub error: Option<String>,
    /// 命中了隐藏 >= 1 D 高价值物品且未确认，本次未落盘，前端需弹窗确认后重发。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub needs_confirm: bool,
    /// 触发高价值隐藏确认的物品名列表。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_high_value_items: Vec<String>,
}

struct CachedBaseline {
    base: BaseFilter,
    baseline: Baseline,
    imports: Vec<PathBuf>,
    stamps: Vec<(PathBuf, Option<SystemTime>, u64)>,
}

enum SoundSource {
    Stored { hash: String, size: u64 },
    Bytes(Vec<u8>),
}

pub struct Store {
    pub root: PathBuf,
    downloads: base_filter::SourceDownloads,
    pub default_game: PathBuf,
    baseline_cache: Mutex<Vec<CachedBaseline>>,
}

/// 读取并递归展开指定路径的基础过滤器（与桌面端 `Store` 共用同一份 `Import` 展开与相对音频路径改写逻辑）。
pub fn load_expanded_filter_file(path: &Path) -> Result<Baseline> {
    let base = BaseFilter::from_file(path)?;
    let mut baseline = base.load(path.parent().unwrap_or_else(|| Path::new(".")))?;
    let mut expanded = String::new();
    let mut imports = Vec::new();
    expand_filter(
        &baseline.path,
        &baseline.text,
        baseline.cache_root.as_deref(),
        &mut Vec::new(),
        &mut expanded,
        &mut imports,
    )?;
    baseline.text = expanded;
    Ok(baseline)
}

pub fn filter_zip(name: &str, filter: &str, sounds: BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    let name = scheme_name(name)?;
    let mut archive = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    archive
        .start_file(format!("{name}.filter"), options)
        .map_err(|e| e.to_string())?;
    archive
        .write_all(filter.as_bytes())
        .map_err(|e| e.to_string())?;
    for (name, bytes) in sounds {
        archive
            .start_file(name, options)
            .map_err(|e| e.to_string())?;
        archive.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    Ok(archive.finish().map_err(|e| e.to_string())?.into_inner())
}

/// Check permissions with the same kind of temporary file used for atomic writes.
pub fn writable_directory(path: &Path) -> Result<PathBuf> {
    let locale = i18n::current_locale();
    if !path.is_absolute() || !path.is_dir() {
        return Err(i18n::err_dir_not_abs(locale, &path.display().to_string()));
    }
    let path = fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
    tempfile::NamedTempFile::new_in(&path)
        .map_err(|e| i18n::err_dir_not_writable(locale, &path.display().to_string(), &e.to_string()))?;
    Ok(path)
}

fn audio_pattern() -> &'static Regex {
    static RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r##"^([ \t]*)(CustomAlertSound(?:Optional)?)[ \t]+(?:"([^"\r\n]*)"|([^\s"#]+))(.*)$"##,
        )
        .unwrap()
    });
    &RE
}

fn expand_filter(
    path: &Path,
    text: &str,
    cache_root: Option<&Path>,
    parents: &mut Vec<PathBuf>,
    expanded: &mut String,
    imports: &mut Vec<PathBuf>,
) -> Result<()> {
    static IMPORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r##"^Import[ \t]+"([^"\r\n]+)"(?:[ \t]+(Optional))?[ \t]*(?:#.*)?$"##).unwrap()
    });
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("无法读取过滤器「{}」：{error}", path.display()))?;
    if parents.len() >= 12 || parents.contains(&canonical) {
        return Err(format!(
            "过滤器依赖嵌套过深或循环引用「{}」",
            display_directory(&canonical)
        ));
    }
    let nested = !parents.is_empty();
    parents.push(canonical.clone());
    let directory = canonical.parent().ok_or("无法确定过滤器所在目录")?;
    for line in text.split_inclusive('\n') {
        if line.split_whitespace().next() == Some("Import") {
            let captures = IMPORT
                .captures(line.trim())
                .ok_or_else(|| format!("无法解析过滤器依赖「{}」", line.trim()))?;
            let reference = &captures[1];
            let imported = match directory.join(reference).canonicalize() {
                Ok(path) => path,
                Err(error) if error.kind() == ErrorKind::NotFound && captures.get(2).is_some() => {
                    continue
                }
                Err(error) => {
                    return Err(format!(
                        "无法读取「{}」引用的过滤器「{reference}」：{error}",
                        display_directory(path)
                    ))
                }
            };
            if cache_root.is_some_and(|root| !imported.starts_with(root)) {
                return Err(format!("过滤器依赖「{reference}」超出基础过滤器目录"));
            }
            imports.push(imported.clone());
            let content = base_filter::read_filter(&imported)?;
            expand_filter(&imported, &content, cache_root, parents, expanded, imports)?;
            if !expanded.ends_with('\n') {
                expanded.push('\n');
            }
        } else if nested {
            let trimmed = line.trim_end_matches(['\r', '\n']);
            let reference = audio_pattern()
                .captures(trimmed)
                .and_then(|captures| captures.get(3).or_else(|| captures.get(4)));
            if let Some(reference) = reference {
                let paths: Vec<_> = reference
                    .as_str()
                    .split(';')
                    .map(|name| {
                        let sound = Path::new(name);
                        let relative = directory.join(sound);
                        if !sound.is_absolute()
                            && base_filter::audio_name(sound)
                            && relative.is_file()
                        {
                            display_directory(&relative)
                        } else {
                            name.to_owned()
                        }
                    })
                    .collect();
                let paths = paths.join(";");
                if paths != reference.as_str() {
                    expanded.push_str(&line[..reference.start()]);
                    if !line[..reference.start()].ends_with('"') {
                        expanded.push('"');
                    }
                    expanded.push_str(&paths);
                    if !line[reference.end()..].starts_with('"') {
                        expanded.push('"');
                    }
                    expanded.push_str(&line[reference.end()..]);
                } else {
                    expanded.push_str(line);
                }
            } else {
                expanded.push_str(line);
            }
        } else {
            expanded.push_str(line);
        }
        if expanded.len() > 16 * 1024 * 1024 {
            return Err("基础过滤器及其依赖合计超过 16 MB".into());
        }
    }
    parents.pop();
    Ok(())
}

const BASE_SOUND_PREFIX: &str = "@poe2rf-baseline/";
const CUSTOM_SOUND_PREFIX: &str = "@poe2rf-custom/";

/// 方案里引用的自定义音效文件名，规则、基础规则修改和统一音效都算。
fn sound_names(profile: &Value) -> BTreeSet<String> {
    let rules_and_overlays = ["rules", "overlays"]
        .into_iter()
        .filter_map(|list| profile[list].as_array())
        .flatten()
        .filter_map(|rule| {
            let sound = &rule["effects"]["sound"];
            (sound["type"] == "custom")
                .then(|| sound["fileName"].as_str())
                .flatten()
                .map(str::to_owned)
        });
    let unified = profile["unifiedSounds"]["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| entry["muted"] != true)
        .filter_map(|entry| {
            let sound = &entry["sound"];
            (sound["type"] == "custom")
                .then(|| sound["fileName"].as_str())
                .flatten()
                .map(str::to_owned)
        });
    rules_and_overlays.chain(unified).collect()
}

fn paths_same(left: &str, right: &str) -> bool {
    left.to_lowercase() == right.to_lowercase()
}

fn decode_sounds(sounds: BTreeMap<String, String>) -> Result<BTreeMap<String, Vec<u8>>> {
    sounds
        .into_iter()
        .map(|(name, encoded)| {
            if encoded.len() > AUDIO_MAX * 4 / 3 + 4 {
                return Err(format!("音效无效或超过 8 MB: {name}"));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|_| "音效编码无效")?;
            Ok((name, bytes))
        })
        .collect()
}

impl Store {
    pub fn new(root: PathBuf, game: PathBuf) -> Self {
        Self {
            root,
            downloads: base_filter::SourceDownloads::default(),
            default_game: game,
            baseline_cache: Mutex::new(Vec::new()),
        }
    }

    /// 返回方案音效库中全部音频文件的轻量元数据（大小与是否缺失），供编辑器零二进制传输打开方案。
    pub fn sound_meta(&self, scheme: &Scheme) -> BTreeMap<String, SoundMeta> {
        scheme
            .sounds
            .iter()
            .map(|(name, hash)| {
                let path = self.root.join("sounds").join(hash);
                let meta = match fs::metadata(&path) {
                    Ok(m) if m.is_file() && m.len() > 0 && (m.len() as usize) <= AUDIO_MAX => {
                        SoundMeta {
                            size: m.len(),
                            missing: false,
                        }
                    }
                    _ => SoundMeta {
                        size: 0,
                        missing: true,
                    },
                };
                (name.clone(), meta)
            })
            .collect()
    }

    pub fn load(&self) -> Result<Library> {
        match fs::read(self.root.join("library.json")) {
            Ok(bytes) => {
                serde_json::from_slice(&bytes).map_err(|e| format!("本地方案无法读取: {e}"))
            }
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Library::default()),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn persist(&self, library: &Library) -> Result<()> {
        market::write_json(&self.root.join("library.json"), library)
    }

    pub fn add(
        &self,
        library: &mut Library,
        raw_name: &str,
        raw_description: &str,
        profile: Value,
        sounds: BTreeMap<String, String>,
    ) -> Result<String> {
        self.add_with_retained(library, raw_name, raw_description, profile, sounds, None)
    }

    pub fn add_with_retained(
        &self,
        library: &mut Library,
        raw_name: &str,
        raw_description: &str,
        profile: Value,
        sounds: BTreeMap<String, String>,
        retain: Option<&[String]>,
    ) -> Result<String> {
        let sounds = decode_sounds(sounds)?;
        let scheme = self.prepare_scheme_with_retained(
            library,
            Uuid::new_v4().to_string(),
            raw_name,
            raw_description,
            profile,
            sounds,
            retain,
        )?;
        let id = scheme.id.clone();
        library.schemes.push(scheme);
        self.persist(library)?;
        Ok(id)
    }

    /// Checks a new scheme against the library without adding it. `library` may already hold
    /// other schemes of the same batch that were not written yet.
    fn prepare_scheme(
        &self,
        library: &Library,
        id: String,
        raw_name: &str,
        raw_description: &str,
        profile: Value,
        sounds: BTreeMap<String, Vec<u8>>,
    ) -> Result<Scheme> {
        let retain: Vec<String> = sounds.keys().cloned().collect();
        self.prepare_scheme_with_retained(
            library,
            id,
            raw_name,
            raw_description,
            profile,
            sounds,
            if retain.is_empty() { None } else { Some(&retain) },
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn prepare_scheme_with_retained(
        &self,
        library: &Library,
        id: String,
        raw_name: &str,
        raw_description: &str,
        profile: Value,
        sounds: BTreeMap<String, Vec<u8>>,
        retain: Option<&[String]>,
    ) -> Result<Scheme> {
        let name = scheme_name(raw_name)?;
        let description = scheme_description(raw_description)?;
        let profile: Value = engine::call("validate", profile)?;
        let mut scheme = Scheme {
            id,
            name,
            description,
            profile,
            auto_refresh: true,
            installed: None,
            status: String::new(),
            status_kind: None,
            sounds: BTreeMap::new(),
        };
        self.check_unique(library, scheme.server(), &scheme.name, None)?;
        self.store_sound_bytes_with_retained(&mut scheme, sounds, retain)?;
        Ok(scheme)
    }

    pub fn duplicate(&self, library: &mut Library, id: &str) -> Result<String> {
        let locale = i18n::current_locale();
        let mut scheme = Self::get(library, id)?.clone();
        let base: String = scheme.name.chars().take(30).collect();
        let mut number = 1u32;
        loop {
            let candidate = i18n::duplicate_name(
                locale,
                &base,
                if number == 1 { None } else { Some(number) },
            );
            if self
                .check_unique(library, scheme.server(), &candidate, None)
                .is_ok()
            {
                scheme.name = candidate;
                break;
            }
            number += 1;
        }
        scheme.id = Uuid::new_v4().to_string();
        scheme.installed = None;
        scheme.clear_status();
        let id = scheme.id.clone();
        library.schemes.push(scheme);
        self.persist(library)?;
        Ok(id)
    }

    pub fn get<'a>(library: &'a Library, id: &str) -> Result<&'a Scheme> {
        library
            .schemes
            .iter()
            .find(|item| item.id == id)
            .ok_or_else(|| i18n::err_scheme_not_found(i18n::current_locale()).into())
    }

    pub fn get_mut<'a>(library: &'a mut Library, id: &str) -> Result<&'a mut Scheme> {
        library
            .schemes
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| i18n::err_scheme_not_found(i18n::current_locale()).into())
    }

    fn check_unique(
        &self,
        library: &Library,
        server: Server,
        name: &str,
        id: Option<&str>,
    ) -> Result<()> {
        if library.schemes.iter().any(|scheme| {
            scheme.server() == server
                && Some(scheme.id.as_str()) != id
                && paths_same(&scheme.name, name)
        }) {
            return Err(i18n::err_scheme_duplicate_name(i18n::current_locale()).into());
        }
        Ok(())
    }

fn has_active_hide(profile: &Value) -> bool {
    let rule_hides = profile["rules"]
        .as_array()
        .is_some_and(|rules| {
            rules
                .iter()
                .any(|rule| rule["enabled"] != false && rule["hidden"] == true)
        });
    if rule_hides {
        return true;
    }
    if profile["editsEnabled"] == false {
        return false;
    }
    profile["overlays"]
        .as_array()
        .is_some_and(|overlays| {
            overlays.iter().any(|overlay| {
                overlay["enabled"] != false
                    && (overlay["hidden"] == true || overlay.get("conditionLines").is_some())
            })
        })
}

fn hidden_high_value_from_generated(generated: &Value) -> Vec<String> {
    generated["safetyReport"]["hiddenHighValueItems"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn file_stamp(path: &Path) -> Option<(PathBuf, Option<SystemTime>, u64)> {
    let meta = fs::metadata(path).ok()?;
    Some((path.to_path_buf(), meta.modified().ok(), meta.len()))
}

    /// 保存方案。已安装的方案接着按保存的内容重新生成，游戏里的过滤器同步更新；
    /// 没能重新生成时方案照样保存，原因写进状态，游戏继续用上一次的过滤器。
    pub fn save(&self, library: &mut Library, edit: Edit, market: Option<Value>) -> Result<Saved> {
        let need_confirm = edit.confirm_high_value_hide == Some(false);
        let Some(id) = edit.id else {
            let mut profile = edit.profile;
            if need_confirm {
                let validated: Value = engine::call("validate", profile.clone())?;
                if Self::has_active_hide(&validated) {
                    if let Ok(baseline) = self.baseline(&validated) {
                        if let Ok(generated) =
                            self.generate_prevalidated(&validated, baseline.as_ref(), market)
                        {
                            let hidden = Self::hidden_high_value_from_generated(&generated);
                            if !hidden.is_empty() {
                                return Ok(Saved {
                                    id: String::new(),
                                    regenerated: false,
                                    error: None,
                                    needs_confirm: true,
                                    hidden_high_value_items: hidden,
                                });
                            }
                        }
                    }
                }
                profile = validated;
            }
            return self
                .add_with_retained(
                    library,
                    &edit.name,
                    &edit.description,
                    profile,
                    edit.sounds,
                    edit.retain_sounds.as_deref(),
                )
                .map(|id| Saved {
                    id,
                    regenerated: false,
                    error: None,
                    needs_confirm: false,
                    hidden_high_value_items: Vec::new(),
                });
        };
        let description = scheme_description(&edit.description)?;
        let (server, is_installed, current_base, current_hint) = {
            let scheme = Self::get(library, &id)?;
            (
                scheme.server(),
                scheme.installed.is_some(),
                scheme.profile.get("baseFilter").cloned(),
                scheme.profile.get("baseFilterHint").cloned(),
            )
        };
        let mut profile = edit.profile;
        if let Some(fields) = profile.as_object_mut() {
            fields.insert("server".into(), json!(server));
        }
        if edit.base_filter_changed == Some(false) {
            if let Some(draft) = profile.as_object_mut() {
                // A tray update may have replaced the base while the draft was open.
                match current_base {
                    Some(value) => {
                        draft.insert("baseFilter".into(), value);
                    }
                    None => {
                        draft.remove("baseFilter");
                    }
                }
                match current_hint {
                    Some(value) => {
                        draft.insert("baseFilterHint".into(), value);
                    }
                    None => {
                        draft.remove("baseFilterHint");
                    }
                }
            }
        }
        let profile: Value = engine::call("validate", profile)?;

        let precomputed = if is_installed || (need_confirm && Self::has_active_hide(&profile)) {
            let baseline_res = self.baseline(&profile);
            let generated_res = match &baseline_res {
                Ok(baseline) => {
                    self.generate_prevalidated(&profile, baseline.as_ref(), market.clone())
                }
                Err(error) => Err(error.clone()),
            };
            if need_confirm {
                if let Ok(ref generated) = generated_res {
                    let hidden = Self::hidden_high_value_from_generated(generated);
                    if !hidden.is_empty() {
                        return Ok(Saved {
                            id,
                            regenerated: false,
                            error: None,
                            needs_confirm: true,
                            hidden_high_value_items: hidden,
                        });
                    }
                }
            }
            Some((baseline_res, generated_res))
        } else {
            None
        };

        let scheme = Self::get_mut(library, &id)?;
        if scheme.profile["baseFilter"] != profile["baseFilter"]
            || scheme.profile["baseFilterHint"] != profile["baseFilterHint"]
        {
            scheme.clear_status();
        }
        scheme.profile = profile;
        scheme.description = description;
        self.store_sounds_with_retained(scheme, edit.sounds, edit.retain_sounds.as_deref())?;
        if !is_installed {
            self.persist(library)?;
            return Ok(Saved {
                id,
                regenerated: false,
                error: None,
                needs_confirm: false,
                hidden_high_value_items: Vec::new(),
            });
        }
        let (baseline_res, generated_res) = precomputed.expect("precomputed for installed scheme");
        let (regenerated, error) = match self.install_from_generated(
            &mut *scheme,
            baseline_res,
            generated_res,
            market.as_ref(),
            None,
        ) {
            Ok(()) => (true, None),
            Err(reason) => {
                let msg = i18n::status_save_regen_failed(i18n::current_locale(), &reason);
                scheme.set_status(Some(SchemeStatusKind::Error), msg);
                (false, Some(scheme.status.clone()))
            }
        };
        self.persist(library)?;
        Ok(Saved {
            id,
            regenerated,
            error,
            needs_confirm: false,
            hidden_high_value_items: Vec::new(),
        })
    }

    /// Sets the name and the description. A changed name moves the installed filter too.
    pub fn set_info(
        &self,
        library: &mut Library,
        id: &str,
        raw_name: &str,
        raw_description: &str,
    ) -> Result<()> {
        let name = scheme_name(raw_name)?;
        let description = scheme_description(raw_description)?;
        let scheme = Self::get(library, id)?;
        self.check_unique(library, scheme.server(), &name, Some(id))?;
        if scheme.installed.is_some() {
            self.check_install_target(library, scheme, &name)?;
        }
        let scheme = Self::get_mut(library, id)?;
        if name == scheme.name && description == scheme.description {
            return Ok(());
        }
        let old = scheme.clone();
        let mut renamed = None;
        if name != scheme.name {
            if let Some(installed) = &mut scheme.installed {
                if Self::read_owned(installed)?.is_some() {
                    let next = format!("{name}.filter");
                    let from = Self::filter_path(&installed.directory, &installed.name)?;
                    let to = Self::filter_path(&installed.directory, &next)?;
                    if !paths_same(&installed.name, &next) && to.exists() {
                        return Err(i18n::err_game_dir_conflict(i18n::current_locale()).into());
                    }
                    move_file(&from, &to)?;
                    renamed = Some((from, to));
                    installed.name = next;
                } else {
                    scheme.installed = None;
                    scheme.set_status(
                        Some(SchemeStatusKind::Stale),
                        i18n::status_original_filter_missing(i18n::current_locale()),
                    );
                }
            }
        }
        scheme.name = name;
        scheme.description = description;
        if let Err(error) = self.persist(library) {
            *Self::get_mut(library, id)? = old;
            if let Some((from, to)) = renamed {
                move_file(&to, &from)
                    .map_err(|rollback| format!("{error}，恢复原文件名失败: {rollback}"))?;
            }
            return Err(error);
        }
        Ok(())
    }

    fn remove_installed(installed: Option<&Installed>) -> Result<Option<(PathBuf, Vec<u8>)>> {
        let Some(installed) = installed else {
            return Ok(None);
        };
        let Some(bytes) = Self::read_owned(installed)? else {
            return Ok(None);
        };
        let path = Self::filter_path(&installed.directory, &installed.name)?;
        fs::remove_file(&path).map_err(|error| format!("{}: {error}", path.display()))?;
        Ok(Some((path, bytes)))
    }

    fn persist_removal(
        &self,
        library: &Library,
        removed: Option<(PathBuf, Vec<u8>)>,
    ) -> Result<()> {
        if let Err(error) = self.persist(library) {
            if let Some((path, bytes)) = removed {
                write_file(&path, &bytes, false)
                    .map_err(|rollback| format!("{error}，恢复过滤器失败: {rollback}"))?;
            }
            return Err(error);
        }
        Ok(())
    }

    pub fn uninstall(&self, library: &mut Library, id: &str) -> Result<()> {
        let scheme = Self::get_mut(library, id)?;
        let removed = Self::remove_installed(scheme.installed.as_ref())?;
        scheme.installed = None;
        scheme.clear_status();
        self.persist_removal(library, removed)
    }

    pub fn remove(&self, library: &mut Library, id: &str, remove_file: bool) -> Result<()> {
        let scheme = Self::get(library, id)?;
        let removed = if remove_file {
            Self::remove_installed(scheme.installed.as_ref())?
        } else {
            None
        };
        library.schemes.retain(|scheme| scheme.id != id);
        self.persist_removal(library, removed)
    }

    pub fn share(scheme: &Scheme) -> Result<String> {
        share_code::encode(&Self::share_payload(scheme)?)
    }

    fn share_payload(scheme: &Scheme) -> Result<Share> {
        let mut profile = scheme.profile.clone();
        if let Some(fields) = profile.as_object_mut() {
            if let Some(base) = fields.remove("baseFilter") {
                if let Some(name) = base["name"].as_str() {
                    fields.insert("baseFilterHint".into(), json!(name));
                }
            }
        }
        profile["server"] = json!(scheme.server());
        // Read the copy through the same validation the receiving side uses.
        let profile: Value = engine::call("validate", profile)?;
        Ok(Share {
            name: scheme.name.clone(),
            description: scheme.description.clone(),
            profile,
        })
    }

    pub fn import(
        &self,
        library: &mut Library,
        code: &str,
        name_override: Option<String>,
    ) -> Result<String> {
        let share = share_code::decode(code)?;
        self.import_decoded(library, share, name_override)
    }

    pub fn import_decoded(
        &self,
        library: &mut Library,
        decoded: DecodedShare,
        name_override: Option<String>,
    ) -> Result<String> {
        let mut share = decoded.into_import()?;
        // A share code may describe a baseline but never authorize reading a local path.
        if let Some(fields) = share.profile.as_object_mut() {
            fields.remove("baseFilter");
        }
        self.bind_hint(library, &mut share.profile);
        self.add(
            library,
            name_override.as_deref().unwrap_or(&share.name),
            &share.description,
            share.profile,
            BTreeMap::new(),
        )
    }

    pub fn missing(&self, scheme: &Scheme) -> Vec<String> {
        sound_names(&scheme.profile)
            .into_iter()
            .filter(|name| self.audio(Some(scheme), name).is_err())
            .collect()
    }

    #[allow(dead_code)]
    fn store_sounds(&self, scheme: &mut Scheme, sounds: BTreeMap<String, String>) -> Result<()> {
        self.store_sound_bytes(scheme, decode_sounds(sounds)?)
    }

    fn store_sounds_with_retained(
        &self,
        scheme: &mut Scheme,
        sounds: BTreeMap<String, String>,
        retain: Option<&[String]>,
    ) -> Result<()> {
        self.store_sound_bytes_with_retained(scheme, decode_sounds(sounds)?, retain)
    }

    fn store_sound_bytes(
        &self,
        scheme: &mut Scheme,
        sounds: BTreeMap<String, Vec<u8>>,
    ) -> Result<()> {
        self.store_sound_bytes_with_retained(scheme, sounds, None)
    }

    fn store_sound_bytes_with_retained(
        &self,
        scheme: &mut Scheme,
        sounds: BTreeMap<String, Vec<u8>>,
        retain: Option<&[String]>,
    ) -> Result<()> {
        let mut names = sound_names(&scheme.profile);
        if let Some(retained) = retain {
            for name in retained {
                if !valid_audio(name) {
                    return Err(format!("音效无效或超过 8 MB: {name}"));
                }
                names.insert(name.clone());
            }
            for name in sounds.keys() {
                if !valid_audio(name) {
                    return Err(format!("音效无效或超过 8 MB: {name}"));
                }
                names.insert(name.clone());
            }
        }
        scheme.sounds.retain(|name, _| names.contains(name));
        let mut total = 0;
        for (name, bytes) in sounds {
            if !valid_audio(&name) || !names.contains(&name) {
                return Err(format!("音效无效或超过 8 MB: {name}"));
            }
            total += bytes.len();
            if bytes.is_empty() || bytes.len() > AUDIO_MAX || total > AUDIO_TOTAL_MAX {
                return Err("单个音效最多 8 MB，合计最多 32 MB".into());
            }
            let hash = digest(&bytes);
            let path = self.root.join("sounds").join(&hash);
            if !path.exists() {
                write_file(&path, &bytes, false)?;
            }
            scheme.sounds.insert(name, hash);
        }
        let mut stored_total = 0usize;
        for hash in scheme.sounds.values() {
            if let Ok(meta) = fs::metadata(self.root.join("sounds").join(hash)) {
                stored_total = stored_total.saturating_add(meta.len() as usize);
                if stored_total > AUDIO_TOTAL_MAX {
                    return Err("单个音效最多 8 MB，合计最多 32 MB".into());
                }
            }
        }
        Ok(())
    }

    pub fn audio(&self, scheme: Option<&Scheme>, name: &str) -> Result<Vec<u8>> {
        if !valid_audio(name) {
            return Err("无效音效文件名".into());
        }
        let hash = scheme
            .and_then(|item| item.sounds.get(name))
            .ok_or_else(|| format!("缺少自定义音效「{name}」"))?;
        if hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("无效音效记录".into());
        }
        let bytes = base_filter::read_limited(&self.root.join("sounds").join(hash), AUDIO_MAX)
            .map_err(|error| format!("无法读取自定义音效「{name}」：{error}"))?;
        if bytes.is_empty() || digest(&bytes) != *hash {
            return Err(format!("自定义音效「{name}」校验失败"));
        }
        Ok(bytes)
    }

    pub fn base_directory(&self, library: &Library) -> PathBuf {
        library
            .settings
            .filter_directory
            .clone()
            .unwrap_or_else(|| self.default_game.clone())
    }

    pub fn source_cache(&self, source: &str) -> Result<Vec<BaseFilter>> {
        base_filter::cached_source(&self.root, source)
    }

    pub fn registry(&self) -> Result<base_filter::Registry> {
        base_filter::Registry::load(&self.root)
    }

    /// Copies stored from scheme packages with their registration time, for the picker.
    pub fn stored_filters(&self) -> Result<Vec<(BaseFilter, u64)>> {
        Ok(self
            .registry()?
            .stored(&self.root)
            .into_iter()
            .map(|(base, registered_at)| (base.clone(), registered_at))
            .collect())
    }

    pub fn save_registry(&self, registry: &base_filter::Registry) -> Result<()> {
        registry.save(&self.root)
    }

    /// Downloads a source's latest release, reporting its progress. A download reports
    /// `DOWNLOAD_CANCELLED` when it was stopped.
    pub fn source_download(
        &self,
        source: &str,
        versions: &BTreeSet<String>,
        report: impl Fn(base_filter::DownloadProgress) + Send + Sync + 'static,
    ) -> Result<Vec<BaseFilter>> {
        self.downloads
            .download(&self.root, source, versions, report)
    }

    pub fn cancel_source_download(&self) {
        self.downloads.cancel_download();
    }

    pub fn download_offers(
        &self,
        names: &[String],
    ) -> Result<BTreeMap<String, Vec<base_filter::DownloadOffer>>> {
        self.downloads.offers(&self.root, names)
    }

    pub fn downloaded_base(scheme: &Scheme) -> Option<BaseFilter> {
        let base = serde_json::from_value(scheme.profile["baseFilter"].clone()).ok()?;
        matches!(base, BaseFilter::Downloaded { .. }).then_some(base)
    }

    pub fn set_downloaded_base(
        &self,
        scheme: &mut Scheme,
        base: &BaseFilter,
        install: bool,
        market: Option<Value>,
    ) -> Result<()> {
        let BaseFilter::Downloaded { version, .. } = base else {
            return Err("下载的基础过滤器来源无效".into());
        };
        let mut updated = scheme.clone();
        let profile = updated.profile.as_object_mut().ok_or("方案格式无效")?;
        profile.insert("baseFilter".into(), json!(base));
        profile.remove("baseFilterHint");
        if install {
            self.install(&mut updated, market, None)?;
        } else {
            let baseline = self.load_baseline(base)?;
            self.prepare_sounds(&baseline.text, &baseline.text, Some(&baseline), Some(&updated))?;
        }
        let locale = i18n::current_locale();
        if install {
            let inner = updated.status.clone();
            let kind = updated.status_kind.or(Some(SchemeStatusKind::Ok));
            updated.set_status(kind, i18n::status_base_updated(locale, version, &inner));
        } else {
            updated.set_status(
                Some(SchemeStatusKind::Ok),
                i18n::status_base_ready(locale, version),
            );
        }
        *scheme = updated;
        Ok(())
    }

    fn baseline(&self, profile: &Value) -> Result<Option<Baseline>> {
        if profile["baseFilter"].is_null() {
            if let Some(name) = profile["baseFilterHint"].as_str() {
                return Err(format!(
                    "未能匹配基础过滤器「{name}」，请在编辑器里选择或清除基础过滤器"
                ));
            }
            return Ok(None);
        }
        let base: BaseFilter = serde_json::from_value(profile["baseFilter"].clone())
            .map_err(|_| "基础过滤器来源无效，请重新选择")?;
        self.load_baseline(&base).map(Some)
    }

    fn load_baseline(&self, base: &BaseFilter) -> Result<Baseline> {
        self.load_baseline_parts(base).map(|(baseline, _)| baseline)
    }

    /// The expanded baseline, plus every file it imports in reading order (mtime-validated LRU cache).
    fn load_baseline_parts(&self, base: &BaseFilter) -> Result<(Baseline, Vec<PathBuf>)> {
        if let Ok(mut cache) = self.baseline_cache.lock() {
            if let Some(pos) = cache.iter().position(|entry| entry.base == *base) {
                let valid = !cache[pos].stamps.is_empty()
                    && cache[pos]
                        .stamps
                        .iter()
                        .all(|(path, mtime, len)| Self::file_stamp(path).is_some_and(|s| s.1 == *mtime && s.2 == *len));
                if valid {
                    let hit = cache.remove(pos);
                    let result = (hit.baseline.clone(), hit.imports.clone());
                    cache.push(hit);
                    return Ok(result);
                }
                cache.remove(pos);
            }
        }
        let mut baseline = base.load(&self.root)?;
        let mut expanded = String::new();
        let mut imports = Vec::new();
        expand_filter(
            &baseline.path,
            &baseline.text,
            baseline.cache_root.as_deref(),
            &mut Vec::new(),
            &mut expanded,
            &mut imports,
        )?;
        baseline.text = expanded;
        let mut stamps = Vec::with_capacity(imports.len() + 1);
        if let Some(stamp) = Self::file_stamp(&baseline.path) {
            stamps.push(stamp);
        }
        for path in &imports {
            if let Some(stamp) = Self::file_stamp(path) {
                stamps.push(stamp);
            }
        }
        if let Ok(mut cache) = self.baseline_cache.lock() {
            if cache.len() >= 4 {
                cache.remove(0);
            }
            cache.push(CachedBaseline {
                base: base.clone(),
                baseline: baseline.clone(),
                imports: imports.clone(),
                stamps,
            });
        }
        Ok((baseline, imports))
    }

    // Imported rules can refer to absolute paths after expansion. Persist relative
    // names in presets and only resolve names which the current base actually uses.
    fn base_sound_references(baseline: &Baseline) -> BTreeMap<String, Option<String>> {
        let parent = baseline
            .path
            .parent()
            .and_then(|path| path.canonicalize().ok());
        let directory = parent.as_deref().map(display_directory);
        let mut references = BTreeMap::new();
        for line in baseline.text.lines() {
            let Some(captures) = audio_pattern().captures(line) else {
                continue;
            };
            let sounds = captures
                .get(3)
                .or_else(|| captures.get(4))
                .unwrap()
                .as_str();
            for raw in sounds.split(';') {
                let path = Path::new(raw);
                if !base_filter::audio_name(path) {
                    continue;
                }
                let relative = if path.is_absolute() {
                    directory
                        .as_ref()
                        .and_then(|dir| path.strip_prefix(dir).ok())
                } else {
                    Some(path)
                };
                let portable = relative
                    .filter(|path| {
                        path.components()
                            .all(|part| matches!(part, std::path::Component::Normal(_)))
                    })
                    .or_else(|| path.file_name().map(Path::new));
                let Some(name) = portable.and_then(Path::to_str) else {
                    continue;
                };
                let name = name.replace('\\', "/");
                references
                    .entry(name)
                    .and_modify(|source: &mut Option<String>| {
                        if source.as_deref() != Some(raw) {
                            *source = None;
                        }
                    })
                    .or_insert_with(|| Some(raw.to_owned()));
            }
        }
        references
    }

    fn resolve_base_sound<'a>(
        references: &'a BTreeMap<String, Option<String>>,
        name: &str,
    ) -> Result<&'a str> {
        match references.get(name) {
            Some(Some(source)) => Ok(source),
            Some(None) => Err(format!("基础过滤器中有多个同名音效「{name}」")),
            None => Err(format!("当前基础过滤器缺少音效「{name}」")),
        }
    }

    /// 基础过滤器里的音效文件：可移植的名字 → 过滤器里写的引用。
    fn baseline_audio(baseline: &Baseline) -> BTreeMap<String, String> {
        Self::base_sound_references(baseline)
            .into_iter()
            .filter_map(|(name, raw)| Some((raw?, name)))
            .collect()
    }

    pub fn base_styles(&self, base: BaseFilter) -> Result<Value> {
        let baseline = self.load_baseline(&base)?;
        let audio = Self::baseline_audio(&baseline);
        engine::call(
            "baseStyles",
            json!({ "text": baseline.text, "audio": audio }),
        )
    }

    /// 基础过滤器里的每一条规则，连同方案里每处修改在它上面的状态。
    pub fn base_rules(&self, base: BaseFilter, overlays: &Value) -> Result<Value> {
        let baseline = self.load_baseline(&base)?;
        let audio = Self::baseline_audio(&baseline);
        engine::call(
            "baseRules",
            json!({ "text": baseline.text, "audio": audio, "baseName": base.name(), "overlays": overlays }),
        )
    }

    pub fn base_audio(&self, baseline: &Baseline, name: &str, game: &Path) -> Result<Vec<u8>> {
        let reference = Path::new(name);
        if !base_filter::audio_name(reference) || name.starts_with("@poe2rf-custom/") {
            return Err(format!("基础过滤器引用了无效音效「{name}」"));
        }
        let parent = baseline.path.parent().ok_or("无法确定基础过滤器目录")?;
        let mut candidates = vec![parent.join(reference)];
        if !reference.is_absolute() {
            if let Some(root) = &baseline.game_root {
                candidates.push(root.join(reference));
            } else if baseline.cache_root.is_none() {
                candidates.push(game.join(reference));
            }
        }
        for path in candidates {
            let absolute = match path.canonicalize() {
                Ok(path) => path,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(error) => return Err(format!("无法读取基础过滤器音效「{name}」：{error}")),
            };
            if baseline
                .cache_root
                .as_ref()
                .is_some_and(|root| !absolute.starts_with(root))
            {
                return Err(format!("音效「{name}」超出基础过滤器目录"));
            }
            let bytes = base_filter::read_limited(&absolute, AUDIO_MAX)
                .map_err(|error| format!("无法读取基础过滤器音效「{name}」：{error}"))?;
            if bytes.is_empty() {
                return Err(format!("基础过滤器音效「{name}」为空"));
            }
            return Ok(bytes);
        }
        Err(format!(
            "缺少基础过滤器「{}」引用的音效「{name}」",
            baseline.name
        ))
    }

    pub fn preview_base_audio(&self, base: BaseFilter, name: &str) -> Result<Vec<u8>> {
        let baseline = self.load_baseline(&base)?;
        let references;
        let name = if let Some(name) = name.strip_prefix(BASE_SOUND_PREFIX) {
            references = Self::base_sound_references(&baseline);
            Self::resolve_base_sound(&references, name)?
        } else {
            name
        };
        self.base_audio(&baseline, name, &self.base_directory(&self.load()?))
    }

    fn generate(
        &self,
        profile: &Value,
        baseline: Option<&Baseline>,
        market: Option<Value>,
    ) -> Result<Value> {
        self.generate_inner(profile, baseline, market, false)
    }

    fn generate_prevalidated(
        &self,
        profile: &Value,
        baseline: Option<&Baseline>,
        market: Option<Value>,
    ) -> Result<Value> {
        self.generate_inner(profile, baseline, market, true)
    }

    fn generate_inner(
        &self,
        profile: &Value,
        baseline: Option<&Baseline>,
        market: Option<Value>,
        prevalidated: bool,
    ) -> Result<Value> {
        engine::call(
            "generate",
            json!({
                "profile": profile,
                "baseline": baseline.map(|base| &base.text),
                "baselineName": baseline.map(|base| &base.name),
                "market": market,
                "prevalidated": prevalidated,
            }),
        )
    }

    pub fn preview(&self, profile: Value, market: Option<Value>) -> Result<Value> {
        let baseline = self.baseline(&profile)?;
        let mut result = self.generate(&profile, baseline.as_ref(), market)?;
        let text = result["filterFile"].as_str().ok_or("过滤器正文缺失")?;
        let base_text = result["baseText"].as_str().ok_or("过滤器正文缺失")?;
        let (text, _) = self.prepare_sounds(text, base_text, baseline.as_ref(), None)?;
        result["filterFile"] = json!(text);
        Ok(result)
    }

    /// 把生成结果里的音效指令换成按内容散列命名的文件。`base_text` 是结果末尾的基础过滤器正文，
    /// 规则和修改的自定义音效、引用的基础过滤器音效都带着客户端自己的前缀，按前缀分辨它们。
    /// 对于方案音效库中已按 SHA-256 存盘的自定义音频，直接复用哈希与元数据，无需重复整块读盘与重算哈希。
    fn prepare_sounds_sources(
        &self,
        text: &str,
        base_text: &str,
        baseline: Option<&Baseline>,
        scheme: Option<&Scheme>,
    ) -> Result<(String, BTreeMap<String, SoundSource>)> {
        let custom_rules = text
            .strip_suffix(base_text)
            .ok_or("生成结果缺少基础过滤器正文")?;
        let game = match scheme.and_then(|scheme| scheme.installed.as_ref()) {
            Some(installed) => installed.directory.clone(),
            None => self.base_directory(&self.load()?),
        };
        let mut names = BTreeMap::<(&str, bool, bool, bool), Option<String>>::new();
        let mut references = None;
        let mut assets = BTreeMap::<String, SoundSource>::new();
        let mut total = 0usize;
        let mut output = String::with_capacity(text.len());
        for part in [custom_rules, base_text] {
            for line in part.split_inclusive('\n') {
                let trimmed = line.trim_end_matches(['\r', '\n']);
                let end = &line[trimmed.len()..];
                let command = trimmed.split_whitespace().next();
                if !matches!(
                    command,
                    Some("CustomAlertSound" | "CustomAlertSoundOptional")
                ) {
                    output.push_str(line);
                    continue;
                }
                let captures = audio_pattern()
                    .captures(trimmed)
                    .ok_or_else(|| format!("无法读取基础过滤器音效指令「{trimmed}」"))?;
                let name = captures
                    .get(3)
                    .or_else(|| captures.get(4))
                    .unwrap()
                    .as_str();
                if name.eq_ignore_ascii_case("None") {
                    output.push_str(line);
                    continue;
                }
                let optional = &captures[2] == "CustomAlertSoundOptional";
                let mut targets = Vec::new();
                for name in name.split(';') {
                    let custom = name.starts_with(CUSTOM_SOUND_PREFIX);
                    let name = if custom {
                        &name[CUSTOM_SOUND_PREFIX.len()..]
                    } else {
                        name
                    };
                    let key = (name, custom, optional, name.starts_with(BASE_SOUND_PREFIX));
                    if !names.contains_key(&key) {
                        let target = if custom && scheme.is_none() {
                            Some(name.to_owned()) // Draft uploads are checked when saving and installing.
                        } else if custom {
                            let extension = Path::new(name)
                                .extension()
                                .ok_or("无效音效文件名")?
                                .to_string_lossy()
                                .to_ascii_lowercase();
                            let stored = (|| -> Result<(String, u64)> {
                                if !valid_audio(name) {
                                    return Err("无效音效文件名".into());
                                }
                                let hash = scheme
                                    .and_then(|item| item.sounds.get(name))
                                    .ok_or_else(|| format!("缺少自定义音效「{name}」"))?;
                                if hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit())
                                {
                                    return Err("无效音效记录".into());
                                }
                                let meta = fs::metadata(self.root.join("sounds").join(hash))
                                    .map_err(|error| {
                                        format!("无法读取自定义音效「{name}」：{error}")
                                    })?;
                                if !meta.is_file() || meta.len() == 0 || meta.len() as usize > AUDIO_MAX {
                                    return Err(format!("自定义音效「{name}」校验失败"));
                                }
                                Ok((hash.clone(), meta.len()))
                            })();
                            match stored {
                                Ok((hash, size)) => {
                                    let target = format!("poe2rf-{hash}.{extension}");
                                    if !assets.contains_key(&target) {
                                        total = total.saturating_add(size as usize);
                                        if total > AUDIO_TOTAL_MAX {
                                            return Err("过滤器所需音效合计超过 32 MB".into());
                                        }
                                        assets.insert(
                                            target.clone(),
                                            SoundSource::Stored { hash, size },
                                        );
                                    }
                                    Some(target)
                                }
                                Err(_) if optional => None,
                                Err(error) => return Err(error),
                            }
                        } else {
                            match baseline
                                .ok_or_else(|| {
                                    let file =
                                        name.strip_prefix(BASE_SOUND_PREFIX).unwrap_or(name);
                                    format!(
                                        "请选择基础过滤器，或在规则中替换基础过滤器音效「{file}」"
                                    )
                                })
                                .and_then(|base| {
                                    let reference = if let Some(portable) =
                                        name.strip_prefix(BASE_SOUND_PREFIX)
                                    {
                                        let map = references.get_or_insert_with(|| {
                                            Self::base_sound_references(base)
                                        });
                                        Self::resolve_base_sound(map, portable)?
                                    } else {
                                        name
                                    };
                                    self.base_audio(base, reference, &game).map_err(|error| {
                                        if reference != name {
                                            format!(
                                                "无法打包音效「{}」：{error}",
                                                name.trim_start_matches(BASE_SOUND_PREFIX)
                                            )
                                        } else {
                                            error
                                        }
                                    })
                                }) {
                                Ok(bytes) => {
                                    let extension = Path::new(name)
                                        .extension()
                                        .ok_or("无效音效文件名")?
                                        .to_string_lossy()
                                        .to_ascii_lowercase();
                                    let target = format!("poe2rf-{}.{extension}", digest(&bytes));
                                    if !assets.contains_key(&target) {
                                        total += bytes.len();
                                        if total > AUDIO_TOTAL_MAX {
                                            return Err("过滤器所需音效合计超过 32 MB".into());
                                        }
                                        assets.insert(target.clone(), SoundSource::Bytes(bytes));
                                    }
                                    Some(target)
                                }
                                Err(_) if optional => None,
                                Err(error) => return Err(error),
                            }
                        };
                        names.insert(key, target);
                    }
                    if let Some(target) = &names[&key] {
                        targets.push(target.clone());
                    }
                }
                if !targets.is_empty() {
                    output.push_str(&format!(
                        "{}{} \"{}\"{}{}",
                        &captures[1],
                        &captures[2],
                        targets.join(";"),
                        &captures[5],
                        end
                    ));
                }
            }
        }
        Ok((output, assets))
    }

    fn prepare_sounds(
        &self,
        text: &str,
        base_text: &str,
        baseline: Option<&Baseline>,
        scheme: Option<&Scheme>,
    ) -> Result<(String, BTreeMap<String, Vec<u8>>)> {
        let (output, sources) = self.prepare_sounds_sources(text, base_text, baseline, scheme)?;
        let mut assets = BTreeMap::new();
        for (target, source) in sources {
            let bytes = match source {
                SoundSource::Bytes(bytes) => bytes,
                SoundSource::Stored { hash, .. } => {
                    let bytes = base_filter::read_limited(&self.root.join("sounds").join(&hash), AUDIO_MAX)
                        .map_err(|error| format!("无法读取自定义音效：{error}"))?;
                    if bytes.is_empty() || digest(&bytes) != hash {
                        return Err("自定义音效校验失败".into());
                    }
                    bytes
                }
            };
            assets.insert(target, bytes);
        }
        Ok((output, assets))
    }

    pub fn prepare_filter(
        &self,
        scheme: &Scheme,
        market: Option<Value>,
    ) -> Result<(String, BTreeMap<String, Vec<u8>>)> {
        let baseline = self.baseline(&scheme.profile)?;
        let result = self.generate(&scheme.profile, baseline.as_ref(), market)?;
        let (filter, sources, _) =
            self.extract_prepared_from_generated(scheme, baseline.as_ref(), &result)?;
        let mut assets = BTreeMap::new();
        for (target, source) in sources {
            let bytes = match source {
                SoundSource::Bytes(bytes) => bytes,
                SoundSource::Stored { hash, .. } => {
                    let bytes = base_filter::read_limited(&self.root.join("sounds").join(&hash), AUDIO_MAX)
                        .map_err(|error| format!("无法读取自定义音效：{error}"))?;
                    if bytes.is_empty() || digest(&bytes) != hash {
                        return Err("自定义音效校验失败".into());
                    }
                    bytes
                }
            };
            assets.insert(target, bytes);
        }
        Ok((filter, assets))
    }

    fn extract_prepared_from_generated(
        &self,
        scheme: &Scheme,
        baseline: Option<&Baseline>,
        result: &Value,
    ) -> Result<(String, BTreeMap<String, SoundSource>, Option<String>)> {
        // 基础过滤器用了游戏已经改名的类别时，游戏会拒绝加载整份过滤器。把原因直接告诉用户。
        let baseline_issues: Vec<&str> = result["safetyReport"]["baselineIssues"]
            .as_array()
            .map(|issues| issues.iter().filter_map(|issue| issue.as_str()).collect())
            .unwrap_or_default();
        if let Some(reason) = baseline_issues.first() {
            return Err((*reason).into());
        }
        if result["safetyReport"]["passed"] != true {
            return Err(i18n::err_safety_check_failed(i18n::current_locale()).into());
        }
        let market_issue = result["marketIssue"].as_str().map(str::to_owned);
        let text = result["filterFile"].as_str().ok_or("过滤器正文缺失")?;
        let base_text = result["baseText"].as_str().ok_or("过滤器正文缺失")?;
        let (filter, assets) =
            self.prepare_sounds_sources(text, base_text, baseline, Some(scheme))?;
        Ok((filter, assets, market_issue))
    }

    fn filter_path(directory: &Path, name: &str) -> Result<PathBuf> {
        if !directory.is_absolute() || !valid_windows_name(name) || !name.ends_with(".filter") {
            return Err("无效过滤器路径".into());
        }
        Ok(directory.join(name))
    }

    fn read_owned(installed: &Installed) -> Result<Option<Vec<u8>>> {
        let path = Self::filter_path(&installed.directory, &installed.name)?;
        match fs::symlink_metadata(&path) {
            Ok(metadata) if !metadata.is_file() => {
                return Err(format!(
                    "过滤器路径不是常规文件，已保留: {}",
                    path.display()
                ));
            }
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("{}: {e}", path.display())),
            Ok(_) => {}
        }
        match fs::read(&path) {
            Ok(bytes) if digest(&bytes) == installed.sha256 => Ok(Some(bytes)),
            Ok(_) => Err(i18n::err_external_modified(i18n::current_locale()).into()),
            Err(e) => Err(format!("{}: {e}", path.display())),
        }
    }

    pub fn check_install_target(
        &self,
        library: &Library,
        scheme: &Scheme,
        name: &str,
    ) -> Result<()> {
        let directory = scheme
            .installed
            .as_ref()
            .map(|item| item.directory.clone())
            .unwrap_or_else(|| self.base_directory(library));
        let normalize = |path: &Path| path.canonicalize().unwrap_or_else(|_| path.to_owned());
        let directory = normalize(&directory);
        let filename = format!("{name}.filter");
        if library
            .schemes
            .iter()
            .filter(|other| other.id != scheme.id)
            .any(|other| {
                other.installed.as_ref().is_some_and(|installed| {
                    paths_same(&installed.name, &filename)
                        && paths_same(
                            &display_directory(&normalize(&installed.directory)),
                            &display_directory(&directory),
                        )
                })
            })
        {
            return Err("游戏目录已有同名过滤器，请改用其他方案名".into());
        }
        Ok(())
    }

    pub fn install(
        &self,
        scheme: &mut Scheme,
        market: Option<Value>,
        custom_directory: Option<&Path>,
    ) -> Result<()> {
        let baseline_res = self.baseline(&scheme.profile);
        let generated_res = match &baseline_res {
            Ok(baseline) => self.generate(&scheme.profile, baseline.as_ref(), market.clone()),
            Err(error) => Err(error.clone()),
        };
        self.install_from_generated(scheme, baseline_res, generated_res, market.as_ref(), custom_directory)
    }

    fn install_from_generated(
        &self,
        scheme: &mut Scheme,
        baseline_res: Result<Option<Baseline>>,
        generated_res: Result<Value>,
        market: Option<&Value>,
        custom_directory: Option<&Path>,
    ) -> Result<()> {
        let captured_at = market
            .and_then(|market| market["capturedAt"].as_str())
            .map(str::to_owned);
        let baseline = baseline_res?;
        let result = generated_res?;
        let (filter, assets, market_issue) =
            self.extract_prepared_from_generated(scheme, baseline.as_ref(), &result)?;
        let directory = if let Some(installed) = &scheme.installed {
            installed.directory.clone()
        } else {
            let target = custom_directory.unwrap_or(&self.default_game);
            if custom_directory.is_none() {
                fs::create_dir_all(target).map_err(|e| format!("{}: {e}", target.display()))?;
            }
            writable_directory(target)?
        };
        if !directory.is_dir() {
            return Err(format!("过滤器目录不存在: {}", directory.display()));
        }
        let name = format!("{}.filter", scheme.name);
        let output = Self::filter_path(&directory, &name)?;
        let previous = match &scheme.installed {
            Some(installed) => Self::read_owned(installed)?,
            None => None,
        };
        if previous.is_none() && output.exists() {
            return Err(i18n::err_game_dir_conflict(i18n::current_locale()).into());
        }
        for (name, source) in assets {
            let path = directory.join(name);
            match source {
                SoundSource::Stored { hash, size } => {
                    if let Ok(meta) = fs::metadata(&path) {
                        if meta.is_file() && meta.len() == size {
                            continue;
                        }
                    }
                    let bytes =
                        base_filter::read_limited(&self.root.join("sounds").join(&hash), AUDIO_MAX)
                            .map_err(|error| format!("无法读取自定义音效：{error}"))?;
                    if bytes.is_empty() || digest(&bytes) != hash {
                        return Err("自定义音效校验失败".into());
                    }
                    match fs::read(&path) {
                        Ok(existing) if existing == bytes => {}
                        Ok(_) => return Err(format!("游戏目录音效文件冲突: {}", path.display())),
                        Err(e) if e.kind() == ErrorKind::NotFound => {
                            write_file(&path, &bytes, false)?
                        }
                        Err(e) => return Err(e.to_string()),
                    }
                }
                SoundSource::Bytes(bytes) => match fs::read(&path) {
                    Ok(existing) if existing == bytes => {}
                    Ok(_) => return Err(format!("游戏目录音效文件冲突: {}", path.display())),
                    Err(e) if e.kind() == ErrorKind::NotFound => {
                        write_file(&path, &bytes, false)?
                    }
                    Err(e) => return Err(e.to_string()),
                },
            }
        }
        let unchanged = previous.as_deref() == Some(filter.as_bytes());
        if !unchanged {
            write_file(&output, filter.as_bytes(), previous.is_some())?;
        }
        let market_captured_at = if market_issue.is_some() {
            None
        } else {
            captured_at.or_else(|| {
                scheme
                    .installed
                    .as_ref()
                    .and_then(|installed| installed.market_captured_at.clone())
            })
        };
        scheme.installed = Some(Installed {
            directory,
            name,
            sha256: digest(filter.as_bytes()),
            market_captured_at,
        });
        match market_issue {
            Some(reason) => scheme.set_status(
                Some(SchemeStatusKind::Stale),
                i18n::status_installed_without_market(i18n::current_locale(), &reason),
            ),
            None => scheme.clear_status(),
        }
        Ok(())
    }
}

#[cfg(windows)]
fn move_file(from: &Path, to: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let from = wide(from);
    let to = wide(to);
    // A same-directory move without REPLACE_EXISTING never overwrites another filter.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(format!(
            "无法更改过滤器文件名: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_file(from: &Path, to: &Path) -> Result<()> {
    fs::hard_link(from, to).map_err(|error| error.to_string())?;
    if let Err(error) = fs::remove_file(from) {
        let _ = fs::remove_file(to);
        return Err(error.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(store: &Store) -> Value {
        let source = store.root.join("fixture.filter");
        fs::create_dir_all(&store.root).unwrap();
        fs::write(&source, "Show\n\tSetFontSize 31\n").unwrap();
        let base = BaseFilter::from_file(&source).unwrap();
        json!({"schemaVersion":2,"locale":"cn","league":"Standard","baseFilter":base,"rules":[],"skippedItemIds":[]})
    }

    fn fixture(temp: &Path) -> Store {
        Store::new(temp.join("local"), temp.join("game"))
    }

    #[test]
    fn library_defaults_and_cross_server_file_ownership() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library: Library = serde_json::from_value(json!({
            "settings":{"intervalMinutes":37,"paused":true,"filterDirectory":null},
            "schemes":[]
        }))
        .unwrap();
        assert_eq!(library.server, Server::International);
        assert_eq!(library.refresh(Server::International).interval_minutes, 37);
        assert_eq!(library.refresh(Server::Tencent).interval_minutes, 120);
        assert!(!library.refresh(Server::Tencent).paused);
        let static_profile =
            json!({"schemaVersion":2,"league":"Standard","rules":[],"skippedItemIds":[]});
        let international = store
            .add(
                &mut library,
                "Shared",
                "",
                static_profile.clone(),
                BTreeMap::new(),
            )
            .unwrap();
        let mut tencent = static_profile;
        tencent["server"] = json!("tencent");
        tencent["league"] = json!("0.5.5");
        let same_name = store
            .add(&mut library, "Shared", "", tencent.clone(), BTreeMap::new())
            .unwrap();
        assert!(store
            .add(&mut library, "Shared", "", tencent, BTreeMap::new())
            .is_err());
        assert_eq!(
            Store::get(&library, &international).unwrap().server(),
            Server::International
        );
        assert_eq!(
            Store::get(&library, &same_name).unwrap().server(),
            Server::Tencent
        );
        store
            .install(
                Store::get_mut(&mut library, &international).unwrap(),
                None,
                None,
            )
            .unwrap();
        let path = store.default_game.join("Shared.filter");
        let bytes = fs::read(&path).unwrap();
        let other = Store::get(&library, &same_name).unwrap();
        assert!(store
            .check_install_target(&library, other, &other.name)
            .is_err());
        assert!(store
            .install(
                Store::get_mut(&mut library, &same_name).unwrap(),
                None,
                None
            )
            .is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        store
            .set_info(&mut library, &same_name, "Tencent", "")
            .unwrap();
        store
            .install(
                Store::get_mut(&mut library, &same_name).unwrap(),
                None,
                None,
            )
            .unwrap();
        assert!(store
            .set_info(&mut library, &same_name, "Shared", "")
            .is_err());
        store.uninstall(&mut library, &same_name).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(Store::get(&library, &international)
            .unwrap()
            .status
            .is_empty());
    }

    #[test]
    fn offline_install_restart_rename_delete_and_share() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let id = store
            .add(
                &mut library,
                "终极打宝",
                "自动更新物价",
                profile(&store),
                BTreeMap::new(),
            )
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        store.install(scheme, None, None).unwrap();
        let installed = store.default_game.join("终极打宝.filter");
        assert!(installed.is_file());
        let modified = fs::metadata(&installed).unwrap().modified().unwrap();
        store.install(scheme, None, None).unwrap();
        assert_eq!(
            fs::metadata(&installed).unwrap().modified().unwrap(),
            modified
        );
        // Each generation records the capture time of the prices it used.
        let captured = |scheme: &Scheme| {
            scheme
                .installed
                .as_ref()
                .and_then(|installed| installed.market_captured_at.clone())
        };
        assert_eq!(captured(scheme), None);
        let market = json!({
            "server": "international", "league": "Standard", "source": "fixture",
            "capturedAt": "2026-03-01T00:00:00Z", "expiresAt": "2099-01-01T00:00:00Z",
            "rates": {"divineToExalted": 100, "divineToChaos": 10}, "prices": {}
        });
        store.install(scheme, Some(market), None).unwrap();
        assert_eq!(captured(scheme).as_deref(), Some("2026-03-01T00:00:00Z"));
        // A refresh that could not fetch prices keeps the time of the filter it left in place.
        store.install(scheme, None, None).unwrap();
        assert_eq!(captured(scheme).as_deref(), Some("2026-03-01T00:00:00Z"));
        let code = Store::share(scheme).unwrap();
        store.persist(&library).unwrap();
        let mut library = fixture(temp.path()).load().unwrap();
        assert_eq!(Store::get(&library, &id).unwrap().name, "终极打宝");
        let copy = store
            .import(&mut library, &code, Some("离线副本".into()))
            .unwrap();
        assert_ne!(id, copy);
        assert_eq!(
            Store::get(&library, &copy).unwrap().description,
            "自动更新物价"
        );
        let mut expected = Store::get(&library, &id).unwrap().profile.clone();
        expected.as_object_mut().unwrap().remove("baseFilter");
        expected["baseFilterHint"] = json!("fixture.filter");
        expected["server"] = json!("international");
        assert_eq!(Store::get(&library, &copy).unwrap().profile, expected);
        let library_path = store.root.join("library.json");
        let saved = fs::read(&library_path).unwrap();
        let count = library.schemes.len();
        assert!(code.starts_with("POE2F3"));
        let mut broken = code.clone();
        let replacement = if broken.ends_with('0') { '1' } else { '0' };
        broken.pop();
        broken.push(replacement);
        assert!(store.import(&mut library, &broken, None).is_err());
        assert_eq!(library.schemes.len(), count);
        assert_eq!(fs::read(&library_path).unwrap(), saved);
        assert!(store.import(&mut library, "POE2F3.AAAAA", None).is_err());
        assert!(store.import(&mut library, "POE2F1.$$$", None).is_err());
        let renamed = store.default_game.join("新名字.filter");
        fs::write(&renamed, "User filter").unwrap();
        assert!(store.set_info(&mut library, &id, "新名字", "").is_err());
        assert!(installed.is_file());
        assert_eq!(fs::read_to_string(&renamed).unwrap(), "User filter");
        fs::remove_file(&renamed).unwrap();
        store.set_info(&mut library, &id, "新名字", "").unwrap();
        assert!(!installed.exists());
        assert!(renamed.exists());
        store.remove(&mut library, &id, false).unwrap();
        assert!(renamed.exists());
        Store::get_mut(&mut library, &copy).unwrap().profile["baseFilter"] =
            profile(&store)["baseFilter"].clone();
        store
            .install(Store::get_mut(&mut library, &copy).unwrap(), None, None)
            .unwrap();
        store.remove(&mut library, &copy, true).unwrap();
        assert!(!store.default_game.join("离线副本.filter").exists());
    }

    fn sort_selection_sets(profile: &mut Value) {
        let sort = |value: &mut Value| {
            let items = value.as_array_mut().unwrap();
            items.sort_by(|left, right| left.as_str().cmp(&right.as_str()));
            items.dedup();
        };
        sort(&mut profile["skippedItemIds"]);
        for rule in profile["rules"].as_array_mut().unwrap() {
            sort(&mut rule["target"]["itemIds"]);
        }
    }

    fn assert_regenerated_profile(expected: &Value, actual: &Value) {
        let mut expected = expected.clone();
        let mut actual = actual.clone();
        let prior = expected["rules"].as_array_mut().unwrap();
        let imported = actual["rules"].as_array_mut().unwrap();
        assert_eq!(prior.len(), imported.len());
        let mut used = BTreeSet::new();
        for (before, after) in prior.iter_mut().zip(imported) {
            let fields = after.as_object_mut().unwrap();
            let id = fields.remove("id").unwrap();
            let id = id.as_str().unwrap();
            assert!(id.len() == 8 && id.bytes().all(|byte| byte.is_ascii_alphanumeric()));
            assert!(used.insert(id.to_owned()));
            let prior = before.as_object_mut().unwrap();
            assert_ne!(prior.remove("id").unwrap(), id);
            // `followBaseline` does not survive sharing.
            prior.remove("followBaseline");
        }
        sort_selection_sets(&mut expected);
        sort_selection_sets(&mut actual);
        assert_eq!(actual, expected);
    }

    #[test]
    fn sharing_regenerates_rule_ids_and_normalizes_retired_fields() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut draft = profile(&store);
        draft.as_object_mut().unwrap().remove("baseFilter");
        draft["rules"] = json!([{
            "id": "default-exalted", "name": "崇高石价格档", "enabled": true, "hidden": false,
            "followBaseline": true,
            "target": {"itemIds": ["divine-orb", "chaos-orb", "divine-orb"],
                "range": {"min": {"amount": 1, "currency": "exalted"}}},
            "effects": {}
        }, {
            "id": "rule-0f3a1c2d-3e4f-4a5b-8c6d-0e1f2a3b4c5d", "name": "规则", "enabled": true, "hidden": false,
            "target": {"itemIds": ["chaos-orb"]}, "effects": {}
        }]);
        let id = store
            .add(&mut library, "方案", "", draft, BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        let mut expected = scheme.profile.clone();
        expected["server"] = json!("international");
        // A stored profile may still carry retired fields.
        scheme.profile["rules"][0]["autoRange"] = json!(true);
        scheme.profile["rules"][0]["target"]["range"]["min"]["referenceItemId"] =
            json!("exalted-orb");
        let code = Store::share(scheme).unwrap();
        assert!(code.starts_with("POE2F3"));
        let shared = share_code::decode(&code).unwrap().share;
        assert!(shared.profile["rules"].as_array().unwrap().iter().all(|rule| rule.get("id").is_none()));
        assert_eq!(shared.profile["rules"][0]["baselineEffectItemId"], "exalted-orb");
        assert!(shared.profile["rules"][0].get("effects").is_none());
        // Export has no effect on the stored scheme or its local IDs.
        assert_eq!(
            scheme.profile["rules"][0]["target"]["itemIds"],
            json!(["divine-orb", "chaos-orb"])
        );
        assert_eq!(
            scheme.profile["rules"][1]["id"],
            "rule-0f3a1c2d-3e4f-4a5b-8c6d-0e1f2a3b4c5d"
        );
        assert_eq!(scheme.profile["rules"][0]["autoRange"], true);
        let receiving = tempfile::tempdir().unwrap();
        let receiving_store = fixture(receiving.path());
        let mut elsewhere = receiving_store.load().unwrap();
        let copy = receiving_store.import(&mut elsewhere, &code, None).unwrap();
        let second = receiving_store.import(&mut elsewhere, &code, Some("再次导入".into())).unwrap();
        let first_profile = &Store::get(&elsewhere, &copy).unwrap().profile;
        let second_profile = &Store::get(&elsewhere, &second).unwrap().profile;
        assert_regenerated_profile(&expected, first_profile);
        assert_regenerated_profile(&expected, second_profile);
        for (first, second) in first_profile["rules"].as_array().unwrap().iter()
            .zip(second_profile["rules"].as_array().unwrap()) {
            assert_ne!(first["id"], second["id"]);
        }
    }

    #[test]
    #[ignore = "set POE2_SHARE_TEST_LIBRARY to the installed library.json"]
    fn installed_share_roundtrip_and_size() {
        let path = PathBuf::from(
            std::env::var_os("POE2_SHARE_TEST_LIBRARY")
                .expect("set POE2_SHARE_TEST_LIBRARY to the installed library.json"),
        );
        let source = fs::read(&path).unwrap();
        let library: Library = serde_json::from_slice(&source).unwrap();
        let scheme = library
            .schemes
            .iter()
            .find(|scheme| scheme.name == "终极打宝-自动更新物价")
            .expect("installed acceptance scheme not found");
        let payload = Store::share_payload(scheme).unwrap();
        let rules = payload.profile["rules"].as_array().unwrap();
        assert_eq!(rules.len(), 6);
        let anchors = ["exalted-orb", "chaos-orb", "orb-of-annulment", "divine-orb"];
        for (rule, anchor) in rules[..4].iter().zip(anchors) {
            assert_eq!(rule["baselineEffectItemId"], anchor);
            assert_eq!(rule["effects"], json!({}));
        }
        for (index, rule) in rules.iter().enumerate().skip(4) {
            assert!(rule.get("baselineEffectItemId").is_none());
            assert_eq!(rule["effects"], scheme.profile["rules"][index]["effects"]);
        }
        let (metadata, lists) = share_code::measure_body_sections(&payload).unwrap();
        println!("uncompressed binary metadata: {metadata} B, item lists: {lists} B");
        assert!(lists < 88, "sample item lists should benefit from whole category paths");
        for (candidate, chars, duration) in
            share_code::measure_compression_candidates(&payload).unwrap()
        {
            println!(
                "{candidate:>20}  {chars:>5} chars  {:>8.3} ms",
                duration.as_secs_f64() * 1000.0
            );
        }
        let started = std::time::Instant::now();
        let code = Store::share(scheme).unwrap();
        println!(
            "Store::share: {} chars, {:.3} ms",
            code.len(),
            started.elapsed().as_secs_f64() * 1000.0
        );
        assert!(
            code.len() < 1000,
            "installed acceptance scheme: {} chars",
            code.len()
        );

        // Import into an isolated store so the real library and its filter directory are read-only.
        let temp = tempfile::tempdir().unwrap();
        let receiver = fixture(temp.path());
        let mut received = receiver.load().unwrap();
        let id = receiver.import(&mut received, &code, None).unwrap();
        let imported = Store::get(&received, &id).unwrap();
        assert_eq!(imported.name, payload.name);
        assert_regenerated_profile(&payload.profile, &imported.profile);
        assert_eq!(fs::read(&path).unwrap(), source);
    }

    #[test]
    fn import_matches_only_unique_names_inside_the_game_directory() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let game = temp.path().join("custom-game");
        let online = game.join("OnlineFilters");
        let wegame = game.join("WeGameFilters").join("author");
        fs::create_dir_all(&online).unwrap();
        fs::create_dir_all(&wegame).unwrap();
        fs::write(game.join("Reference.FILTER"), "Show\n\tSetFontSize 32\n").unwrap();
        fs::write(
            online.join("ABC123"),
            "\u{feff}#Online Item Filter\r\n#name:Subscribed Example\r\nShow\r\n",
        )
        .unwrap();
        fs::write(online.join("bad-cache"), "#name:Looks Valid\nShow\n").unwrap();
        fs::write(
            wegame.join("作者.filter"),
            "Show\n\tCustomAlertSound \"WeGameFilters/author/notice.ogg\" 250\n",
        )
        .unwrap();
        fs::write(wegame.join("notice.ogg"), b"test asset").unwrap();
        fs::write(
            wegame.join("Reference.filter"),
            "# poe2-filter generated overlay\nShow\n",
        )
        .unwrap();
        let mut library = store.load().unwrap();
        library.settings.filter_directory = Some(game.clone());
        let share = |name: &str, hint: Option<&str>| {
            let mut profile = json!({
                "schemaVersion": 2, "league": "Standard", "locale": "cn",
                "rules": [], "skippedItemIds": [],
                "baseFilter": {"kind":"local", "path": "DO NOT USE", "name":"spoofed"}
            });
            if let Some(hint) = hint {
                profile["baseFilterHint"] = json!(hint);
            }
            let bytes = serde_json::to_vec(&Share {
                name: name.into(),
                description: String::new(),
                profile,
            }).unwrap();
            // A code may carry a local path. Import must ignore it.
            format!("POE2F1.{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
        };
        for (name, hint, kind, source) in [
            ("本地", "reference.filter", "local", Value::Null),
            (
                "国际服",
                "SUBSCRIBED EXAMPLE",
                "subscribed",
                json!("online"),
            ),
            ("WeGame", "作者.filter", "subscribed", json!("wegame")),
        ] {
            let id = store
                .import(&mut library, &share(name, Some(hint)), None)
                .unwrap();
            let scheme = Store::get(&library, &id).unwrap();
            assert_eq!(scheme.profile["baseFilter"]["kind"], kind);
            assert_eq!(scheme.profile["baseFilter"]["source"], source);
            assert!(scheme.profile["baseFilterHint"].is_null());
            let (_, sounds) = store.prepare_filter(scheme, None).unwrap();
            assert_eq!(sounds.len(), usize::from(name == "WeGame"));
            let shared = share_code::decode(&Store::share(scheme).unwrap()).unwrap().share;
            assert!(shared.profile["baseFilter"].is_null());
            assert_eq!(
                shared.profile["baseFilterHint"],
                scheme.profile["baseFilter"]["name"]
            );
        }
        fs::write(wegame.join("reference.filter"), "Show\n").unwrap();
        for (name, hint) in [
            ("重名", "reference.filter"),
            ("坏缓存", "Looks Valid"),
            ("缺失", "unavailable.filter"),
            ("路径", "../Reference.FILTER"),
        ] {
            let id = store
                .import(&mut library, &share(name, Some(hint)), None)
                .unwrap();
            let scheme = Store::get(&library, &id).unwrap();
            assert!(scheme.profile["baseFilter"].is_null());
            assert_eq!(scheme.profile["baseFilterHint"], hint);
            assert!(store
                .preview(scheme.profile.clone(), None)
                .unwrap_err()
                .contains(hint));
        }
        let id = store
            .import(&mut library, &share("独立", None), None)
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        assert!(scheme.profile["baseFilter"].is_null());
        assert!(store
            .prepare_filter(scheme, None)
            .unwrap()
            .0
            .ends_with("\nShow\n"));
    }

    #[test]
    fn downloaded_base_upgrade_keeps_installed_version_until_resources_validate() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let entry = "Strict.filter";
        let source = "neversink";
        let base = |version: &str| BaseFilter::Downloaded {
            source: source.into(),
            version: version.into(),
            entry: entry.into(),
            name: entry.into(),
        };
        let cache = store.root.join("base-filters").join(source);
        for (version, text) in [
            ("0.1.0", "Show\n SetFontSize 33\n"),
            (
                "0.2.0",
                "Show\n SetFontSize 42\n CustomAlertSound \"ping.ogg\" 250\n",
            ),
        ] {
            fs::create_dir_all(cache.join(version)).unwrap();
            fs::write(cache.join(version).join(entry), text).unwrap();
        }
        let mut library = store.load().unwrap();
        let mut initial = profile(&store);
        initial["baseFilter"] = json!(base("0.1.0"));
        let id = store
            .add(&mut library, "下载版", "", initial.clone(), BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        store.install(scheme, None, None).unwrap();
        let installed = store.default_game.join("下载版.filter");
        let previous = fs::read(&installed).unwrap();
        assert!(store
            .set_downloaded_base(scheme, &base("0.2.0"), true, None)
            .unwrap_err()
            .contains("ping.ogg"));
        assert_eq!(fs::read(&installed).unwrap(), previous);
        assert_eq!(scheme.profile["baseFilter"]["version"], "0.1.0");

        fs::write(cache.join("0.2.0").join("ping.ogg"), b"fake audio").unwrap();
        store
            .set_downloaded_base(scheme, &base("0.2.0"), true, None)
            .unwrap();
        assert_eq!(scheme.profile["baseFilter"]["version"], "0.2.0");
        let text = fs::read_to_string(&installed).unwrap();
        assert!(text.contains("SetFontSize 42"));
        assert!(text.contains("CustomAlertSound \"poe2rf-"));
        // A stale draft keeps the library's base and regenerates with it.
        let saved = store
            .save(
                &mut library,
                Edit {
                    id: Some(id.clone()),
                    name: "下载版".into(),
                    description: String::new(),
                    profile: initial,
                    sounds: BTreeMap::new(),
                    retain_sounds: None,
                    base_filter_changed: Some(false),
                    confirm_high_value_hide: None,
                },
                None,
            )
            .unwrap();
        assert!(saved.regenerated);
        assert_eq!(
            Store::get(&library, &id).unwrap().profile["baseFilter"]["version"],
            "0.2.0"
        );
        assert_eq!(fs::read_to_string(&installed).unwrap(), text);
    }

    #[test]
    fn stack_ranges_share_and_generate_identical_filter_across_file_operations() {
        use std::io::Read;

        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut draft = profile(&store);
        draft.as_object_mut().unwrap().remove("baseFilter");
        draft["rules"] = json!([
            {"id": "small", "name": "小堆叠", "enabled": true, "hidden": true,
             "target": {"itemIds": ["gold", "exalted-orb"], "dropConditions": {
                 "stackSize": {"enabled": true, "bounds": [{"op": "<", "value": 5}]}
             }}, "effects": {}},
            {"id": "large", "name": "大堆叠", "enabled": true, "hidden": false,
             "target": {"itemIds": ["gold", "exalted-orb"], "dropConditions": {
                 "stackSize": {"enabled": true, "bounds": [{"op": ">=", "value": 5}]}
             }}, "effects": {"beam": "Yellow"}},
            {"id": "priced", "name": "混沌石数量与价格", "enabled": true, "hidden": false,
             "target": {"itemIds": ["chaos-orb"], "range": {
                 "min": {"amount": 6, "currency": "exalted"}
             }, "dropConditions": {
                 "stackSize": {"enabled": true, "bounds": [{"op": ">=", "value": 12}]}
             }}, "effects": {}}
        ]);
        let mut market = json!({
            "server": "international", "league": "Standard", "source": "fixture",
            "capturedAt": "2026-03-01T00:00:00Z", "expiresAt": "2099-01-01T00:00:00Z",
            "rates": {"divineToExalted": 100, "divineToChaos": 10},
            "prices": {"chaos-orb": {"amount": 8, "currency": "exalted"}}
        });
        let preview = store.preview(draft.clone(), Some(market.clone())).unwrap();
        let id = store
            .add(&mut library, "堆叠方案", "", draft, BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        assert_eq!(scheme.profile["schemaVersion"], 3);
        let (text, assets) = store.prepare_filter(scheme, Some(market.clone())).unwrap();
        assert_eq!(preview["filterFile"], text);
        assert!(text.contains("BaseType == \"Exalted Orb\"\n\tStackSize >= 5"));
        assert!(text.contains("BaseType == \"Chaos Orb\"\n\tStackSize >= 12"));
        let zip = filter_zip(&scheme.name, &text, assets).unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip)).unwrap();
        let mut zipped = String::new();
        archive
            .by_name("堆叠方案.filter")
            .unwrap()
            .read_to_string(&mut zipped)
            .unwrap();
        assert_eq!(zipped, text);
        let code = Store::share(scheme).unwrap();
        let mut expected = scheme.profile.clone();
        let mut shared = share_code::decode(&code).unwrap().share.profile;
        for rule in expected["rules"].as_array_mut().unwrap() {
            rule.as_object_mut().unwrap().remove("id");
        }
        sort_selection_sets(&mut expected);
        sort_selection_sets(&mut shared);
        assert_eq!(shared["rules"], expected["rules"]);
        store.install(scheme, Some(market.clone()), None).unwrap();
        let installed = store.default_game.join("堆叠方案.filter");
        assert_eq!(fs::read_to_string(&installed).unwrap(), text);
        let written = fs::metadata(&installed).unwrap().modified().unwrap();
        let captured = |scheme: &Scheme| {
            scheme
                .installed
                .as_ref()
                .and_then(|installed| installed.market_captured_at.clone())
        };
        assert_eq!(captured(scheme).as_deref(), Some("2026-03-01T00:00:00Z"));
        market["capturedAt"] = json!("2026-03-01T02:00:00Z");
        store.install(scheme, Some(market.clone()), None).unwrap();
        assert_eq!(fs::read_to_string(&installed).unwrap(), text);
        assert_eq!(
            fs::metadata(&installed).unwrap().modified().unwrap(),
            written
        );
        // A generation that leaves the file unchanged still records its prices.
        assert_eq!(captured(scheme).as_deref(), Some("2026-03-01T02:00:00Z"));
        // 缺少行情时允许降级安装（跳过价格规则，保留其余普通规则与基础过滤器），并在状态中提示。
        store.install(scheme, None, None).unwrap();
        assert!(scheme.status.contains("等待当前服务器和赛季的有效行情"));
        assert_eq!(captured(scheme), None);
        let fallback_text = fs::read_to_string(&installed).unwrap();
        scheme.profile["rules"][0]["target"]["itemIds"] = json!(["base:omen-crest-shield"]);
        assert!(store.install(scheme, Some(market), None).is_err());
        assert_eq!(fs::read_to_string(&installed).unwrap(), fallback_text);
        let import_dir = tempfile::tempdir().unwrap();
        let receiving_store = fixture(import_dir.path());
        let mut receiving_library = receiving_store.load().unwrap();
        let imported = receiving_store
            .import(&mut receiving_library, &code, None)
            .unwrap();
        assert_eq!(
            Store::get(&receiving_library, &imported).unwrap().profile["schemaVersion"],
            3
        );
    }

    #[test]
    fn standalone_install_refresh_and_zip_apply_rules_and_check_assets() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut draft = profile(&store);
        draft.as_object_mut().unwrap().remove("baseFilter");
        draft["rules"] = json!([{
            "id": "standalone", "name": "显示", "enabled": true, "hidden": false,
            "target": {"itemIds": ["divine-orb"]},
            "effects": {"font": {"fontSize": 38}, "sound": {"type": "custom", "fileName": "ping.ogg"}}
        }]);
        draft["skippedItemIds"] = json!(["divine-orb"]);
        let preview = store.preview(draft.clone(), None).unwrap();
        assert!(preview["filterFile"]
            .as_str()
            .unwrap()
            .contains("SetFontSize 38"));
        assert!(preview["filterFile"]
            .as_str()
            .unwrap()
            .ends_with("\nShow\n"));
        assert_eq!(preview["baselineFile"], "");
        let sounds = BTreeMap::from([(
            "ping.ogg".into(),
            base64::engine::general_purpose::STANDARD.encode(b"fixture audio"),
        )]);
        let id = store
            .add(&mut library, "独立方案", "", draft, sounds)
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        let (text, assets) = store.prepare_filter(scheme, None).unwrap();
        assert!(text.contains("SetFontSize 38"));
        assert_eq!(assets.len(), 1);
        let bundle = filter_zip(&scheme.name, &text, assets).unwrap();
        assert_eq!(
            zip::ZipArchive::new(std::io::Cursor::new(bundle))
                .unwrap()
                .len(),
            2
        );
        store.install(scheme, None, None).unwrap();
        let installed = store.default_game.join("独立方案.filter");
        assert_eq!(fs::read_to_string(&installed).unwrap(), text);
        scheme.profile["rules"][0]["effects"]["font"]["fontSize"] = json!(40);
        store.install(scheme, None, None).unwrap();
        let refreshed = fs::read_to_string(&installed).unwrap();
        assert!(refreshed.contains("SetFontSize 40"));
        scheme.profile["rules"][0]["effects"]["sound"]["type"] = json!("neversink");
        assert!(store
            .install(scheme, None, None)
            .unwrap_err()
            .contains("替换基础过滤器音效「ping.ogg」"));
        assert_eq!(fs::read_to_string(&installed).unwrap(), refreshed);
        assert_eq!(scheme.profile["skippedItemIds"], json!(["divine-orb"]));
        scheme.profile["baseFilter"] = profile(&store)["baseFilter"].clone();
        let (with_base, _) = store.prepare_filter(scheme, None).unwrap();
        assert!(!with_base.contains("SetFontSize 40"));
        assert!(with_base.contains("SetFontSize 31"));
    }

    #[test]
    fn whole_categories_generate_class_blocks_in_the_desktop_engine() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut draft = profile(&store);
        draft.as_object_mut().unwrap().remove("baseFilter");
        let catalog: Value =
            serde_json::from_str(include_str!("../../../data/versions/1.0.0/item-catalog.json")).unwrap();
        // 预兆分在四个玩法的叶子下，加上「其他 › 不存在」里的腐化预兆，合起来正好是 Omen 这一个类别。
        let omens = [
            json!(["gameplay", "ritual", "equipment-omens"]),
            json!(["gameplay", "ritual", "map-omens"]),
            json!(["gameplay", "abyss", "omens"]),
            json!(["gameplay", "expedition", "omens"]),
        ];
        let mut items: Vec<Value> = catalog["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| {
                omens.contains(&item["categoryPath"])
                    || item["id"] == json!("omen-of-corruption")
            })
            .map(|item| item["id"].clone())
            .collect();
        assert_eq!(items.len(), 42);
        // 换界石 16 阶全选，和预兆一样合并成一条整类块。
        let tiers: Vec<Value> = catalog["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["matcher"]["waystoneTier"].is_u64())
            .map(|item| item["id"].clone())
            .collect();
        assert_eq!(tiers.len(), 16);
        items.extend(tiers);
        draft["rules"] = json!([{
            "id": "whole", "name": "整类", "enabled": true, "hidden": false,
            "target": {"itemIds": items},
            "effects": {"beam": "Blue"}
        }]);
        let preview = store.preview(draft.clone(), None).unwrap();
        let filter = preview["filterFile"].as_str().unwrap();
        assert!(filter.contains("Class == \"Omen\"\n\tPlayEffect Blue"), "{filter}");
        assert!(
            filter.contains("Class == \"Waystones\"\n\tPlayEffect Blue"),
            "{filter}"
        );
        assert!(!filter.contains("BaseType == \"Omen of"), "{filter}");
        let id = store
            .add(&mut library, "整类方案", "", draft, BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        let (text, _) = store.prepare_filter(scheme, None).unwrap();
        assert!(text.contains("Class == \"Omen\""));
        assert!(text.contains("Class == \"Waystones\""));
    }

    #[test]
    fn waystone_tiers_generate_tier_conditions_in_the_desktop_engine() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut draft = profile(&store);
        draft.as_object_mut().unwrap().remove("baseFilter");
        draft["rules"] = json!([{
            "id": "tier", "name": "高阶换界石", "enabled": true, "hidden": false,
            "target": {"itemIds": ["waystone-tier-16", "waystone-tier-15"]},
            "effects": {"beam": "Blue"}
        }]);
        let preview = store.preview(draft, None).unwrap();
        let filter = preview["filterFile"].as_str().unwrap();
        assert!(
            filter.contains("Class == \"Waystones\"\n\tWaystoneTier = 16\n\tPlayEffect Blue"),
            "{filter}"
        );
        assert!(
            filter.contains("Class == \"Waystones\"\n\tWaystoneTier = 15\n\tPlayEffect Blue"),
            "{filter}"
        );
        assert!(!filter.contains("WaystoneTier = 14"), "{filter}");
    }

    #[test]
    fn stale_base_filter_with_renamed_class_is_reported_and_not_installed() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        // 游戏在 2025 年 12 月把 Socketable 改名成了 Augment，此前的 NeverSink 仍用原名，
        // 游戏会因此拒绝加载整份过滤器。
        let source = store.root.join("stale.filter");
        fs::create_dir_all(&store.root).unwrap();
        fs::write(
            &source,
            "# VERSION:  0.8.3\n\nShow\n\tClass == \"Socketable\"\n\tSetFontSize 40\n",
        )
        .unwrap();
        let base = BaseFilter::from_file(&source).unwrap();
        let mut draft = profile(&store);
        draft["baseFilter"] = json!(base);
        draft["rules"] = json!([{
            "id": "orb", "name": "崇高石", "enabled": true, "hidden": false,
            "target": {"itemIds": ["divine-orb"]},
            "effects": {"beam": "Blue"}
        }]);
        let preview = store.preview(draft.clone(), None).unwrap();
        let issues = preview["safetyReport"]["baselineIssues"]
            .as_array()
            .unwrap();
        assert_eq!(issues.len(), 1, "{preview}");
        let issue = issues[0].as_str().unwrap();
        assert!(issue.contains("Socketable") && issue.contains("Augment"), "{issue}");
        assert_eq!(preview["safetyReport"]["passed"], json!(false));
        // 报出的行号就是最终文本里那条条件所在的行，和游戏报错里的行号是同一个数。
        let text = preview["filterFile"].as_str().unwrap();
        let line: usize = issue
            .split('第')
            .nth(1)
            .and_then(|rest| rest.split('行').next())
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(
            text.lines().nth(line - 1).unwrap().contains("Socketable"),
            "{issue}"
        );
        let id = store
            .add(&mut library, "过期基础过滤器", "", draft, BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        let error = store.prepare_filter(scheme, None).unwrap_err();
        assert!(error.contains("Socketable") && error.contains("Augment"), "{error}");
    }

    #[test]
    fn directory_changes_only_affect_new_installs_and_uninstall_keeps_scheme() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let id = store
            .add(&mut library, "原目录", "", profile(&store), BTreeMap::new())
            .unwrap();
        let original = store.default_game.join("原目录.filter");
        store
            .install(Store::get_mut(&mut library, &id).unwrap(), None, None)
            .unwrap();
        let installed_bytes = fs::read(&original).unwrap();
        let new_directory = temp.path().join("其他文件夹");
        assert!(writable_directory(&new_directory).is_err());
        assert!(writable_directory(&original).is_err());
        fs::create_dir(&new_directory).unwrap();
        library.settings.filter_directory = Some(writable_directory(&new_directory).unwrap());
        store.persist(&library).unwrap();
        let mut library = fixture(temp.path()).load().unwrap();
        let new_location = library.settings.filter_directory.clone().unwrap();
        store
            .install(
                Store::get_mut(&mut library, &id).unwrap(),
                None,
                Some(&new_location),
            )
            .unwrap();
        assert!(original.is_file());
        assert!(!new_directory.join("原目录.filter").exists());

        // A stale draft never renames the game file. Its content is the installed one,
        // so regenerating leaves the file as it is. The description is stored as one line.
        let edit = Edit {
            base_filter_changed: None,
            id: Some(id.clone()),
            name: "草稿原名称".into(),
            description: "  开荒期的\n方案  ".into(),
            profile: profile(&store),
            sounds: BTreeMap::new(),
            retain_sounds: None,
            confirm_high_value_hide: None,
        };
        let saved = store.save(&mut library, edit, None).unwrap();
        assert!(saved.regenerated);
        let saved_scheme = Store::get(&library, &id).unwrap();
        assert_eq!(saved_scheme.name, "原目录");
        assert_eq!(saved_scheme.description, "开荒期的 方案");
        assert_eq!(fs::read(&original).unwrap(), installed_bytes);

        fs::write(&original, b"edited outside the app").unwrap();
        assert!(store
            .set_info(&mut library, &id, "不能改名", "")
            .unwrap_err()
            .contains("外部修改"));
        assert!(store
            .uninstall(&mut library, &id)
            .unwrap_err()
            .contains("外部修改"));
        assert_eq!(fs::read(&original).unwrap(), b"edited outside the app");
        assert!(Store::get(&library, &id).unwrap().installed.is_some());
        fs::write(&original, installed_bytes).unwrap();
        store.set_info(&mut library, &id, "新名称", "").unwrap();
        let renamed = store.default_game.join("新名称.filter");
        assert!(renamed.is_file());
        assert!(!original.exists());
        store.uninstall(&mut library, &id).unwrap();
        assert!(!renamed.exists());
        assert!(Store::get(&library, &id).unwrap().installed.is_none());
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        store.install(scheme, None, Some(&new_location)).unwrap();
        let relocated = new_directory.join("新名称.filter");
        assert!(relocated.is_file());
        fs::remove_file(&relocated).unwrap();
        store.uninstall(&mut library, &id).unwrap();
        let reloaded = store.load().unwrap();
        assert!(Store::get(&reloaded, &id).unwrap().installed.is_none());
        assert_eq!(reloaded.settings.filter_directory, Some(new_location));
    }

    #[test]
    fn scheme_info_sets_the_name_and_the_description_together() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let id = store
            .add(
                &mut library,
                "原名",
                "  原描述 ",
                profile(&store),
                BTreeMap::new(),
            )
            .unwrap();
        assert_eq!(Store::get(&library, &id).unwrap().description, "原描述");
        store
            .install(Store::get_mut(&mut library, &id).unwrap(), None, None)
            .unwrap();
        let installed = store.default_game.join("原名.filter");
        let modified = fs::metadata(&installed).unwrap().modified().unwrap();
        let info = |library: &Library| {
            let scheme = Store::get(library, &id).unwrap();
            (scheme.name.clone(), scheme.description.clone())
        };

        // A new description alone leaves the game directory alone.
        store
            .set_info(&mut library, &id, "原名", "新描述\n第二行")
            .unwrap();
        assert_eq!(info(&library), ("原名".into(), "新描述 第二行".into()));
        assert_eq!(
            fs::metadata(&installed).unwrap().modified().unwrap(),
            modified
        );

        // Unchanged values write nothing.
        let before = fs::read(store.root.join("library.json")).unwrap();
        store
            .set_info(&mut library, &id, " 原名 ", " 新描述 第二行 ")
            .unwrap();
        assert_eq!(fs::read(store.root.join("library.json")).unwrap(), before);

        // A new name moves the installed filter, and the description follows.
        store
            .set_info(&mut library, &id, "新名", "更新的描述")
            .unwrap();
        assert_eq!(info(&library), ("新名".into(), "更新的描述".into()));
        assert!(!installed.exists());
        assert!(store.default_game.join("新名.filter").is_file());

        // An invalid name or description changes nothing.
        let long = "长".repeat(201);
        let before = fs::read(store.root.join("library.json")).unwrap();
        for (name, description) in [
            ("bad/name", "描述"),
            ("新名", long.as_str()),
            ("新名", "a\u{0}b"),
        ] {
            assert!(store
                .set_info(&mut library, &id, name, description)
                .is_err());
        }
        assert_eq!(info(&library), ("新名".into(), "更新的描述".into()));
        assert_eq!(fs::read(store.root.join("library.json")).unwrap(), before);
        assert!(store.default_game.join("新名.filter").is_file());
    }

    #[test]
    fn saving_an_installed_scheme_regenerates_the_game_filter() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let show = |size: u8| {
            json!({
                "id": "divine", "name": "崇高石", "enabled": true, "hidden": false,
                "target": {"itemIds": ["divine-orb"]},
                "effects": {"font": {"fontSize": size}}
            })
        };
        let price = json!({
            "id": "price", "name": "价格", "enabled": true, "hidden": false,
            "target": {"itemIds": [], "range": {"min": {"amount": 1, "currency": "exalted"}}},
            "effects": {}
        });
        let draft = |rules: Value| {
            let mut profile = profile(&store);
            profile["rules"] = rules;
            profile
        };
        let id = store
            .add(
                &mut library,
                "打宝",
                "",
                draft(json!([show(30)])),
                BTreeMap::new(),
            )
            .unwrap();
        let edit = |profile: Value| Edit {
            base_filter_changed: None,
            id: Some(id.clone()),
            name: "打宝".into(),
            description: String::new(),
            profile,
            sounds: BTreeMap::new(),
            retain_sounds: None,
            confirm_high_value_hide: None,
        };
        let captured_at = |library: &Library| {
            Store::get(library, &id)
                .unwrap()
                .installed
                .as_ref()
                .and_then(|installed| installed.market_captured_at.clone())
        };
        store
            .install(Store::get_mut(&mut library, &id).unwrap(), None, None)
            .unwrap();
        let installed = store.default_game.join("打宝.filter");
        assert!(fs::read_to_string(&installed)
            .unwrap()
            .contains("SetFontSize 30"));
        let market = json!({
            "server": "international", "league": "Standard", "source": "fixture",
            "capturedAt": "2026-03-01T00:00:00Z", "expiresAt": "2099-01-01T00:00:00Z",
            "rates": {"divineToExalted": 100, "divineToChaos": 10}, "prices": {}
        });

        // New effects go straight into the game directory, with the time of the prices used.
        let saved = store
            .save(&mut library, edit(draft(json!([show(40)]))), Some(market))
            .unwrap();
        assert_eq!(saved.id, id);
        assert!(saved.regenerated);
        assert!(saved.error.is_none());
        let text = fs::read_to_string(&installed).unwrap();
        assert!(text.contains("SetFontSize 40") && !text.contains("SetFontSize 30"));
        assert!(Store::get(&library, &id).unwrap().status.is_empty());
        assert_eq!(
            captured_at(&library).as_deref(),
            Some("2026-03-01T00:00:00Z")
        );

        // 缺少行情时带价格规则的方案仍可降级重新生成，并在状态中提示。
        let saved = store
            .save(&mut library, edit(draft(json!([price, show(40)]))), None)
            .unwrap();
        assert!(saved.regenerated);
        assert!(saved.error.is_none());
        let degraded = fs::read_to_string(&installed).unwrap();
        assert!(degraded.contains("SetFontSize 40") && !degraded.contains("rule: price /"));
        assert!(Store::get(&library, &id).unwrap().status.contains("等待"));

        // Rules the game directory cannot take (e.g. missing custom sound) are saved all the same:
        // the filter stays and the reason is on record, in memory and on disk.
        let missing_sound = json!({
            "id": "missing-sound", "name": "缺音效", "enabled": true, "hidden": false,
            "target": {"itemIds": ["divine-orb"]},
            "effects": {"sound": {"type": "custom", "fileName": "missing.ogg"}}
        });
        let saved = store
            .save(&mut library, edit(draft(json!([missing_sound]))), None)
            .unwrap();
        assert!(!saved.regenerated);
        let reason = saved.error.unwrap();
        assert!(reason.contains("缺少自定义音效"), "{reason}");
        let scheme = Store::get(&library, &id).unwrap();
        assert_eq!(scheme.status, reason);
        assert_eq!(scheme.profile["rules"][0]["id"], "missing-sound");
        assert_eq!(fs::read(&installed).unwrap(), degraded.as_bytes());
        let reloaded = fixture(temp.path()).load().unwrap();
        let scheme = Store::get(&reloaded, &id).unwrap();
        assert_eq!(scheme.status, reason);
        assert_eq!(scheme.profile["rules"][0]["id"], "missing-sound");

        // The next rules that generate clear the record.
        let saved = store
            .save(&mut library, edit(draft(json!([show(45)]))), None)
            .unwrap();
        assert!(saved.regenerated);
        assert!(Store::get(&library, &id).unwrap().status.is_empty());
        assert!(fs::read_to_string(&installed)
            .unwrap()
            .contains("SetFontSize 45"));

        // An uninstalled scheme and a new one only save.
        store.uninstall(&mut library, &id).unwrap();
        let saved = store
            .save(&mut library, edit(draft(json!([show(42)]))), None)
            .unwrap();
        assert!(!saved.regenerated);
        assert!(saved.error.is_none());
        assert!(!installed.exists());
        let fresh = Edit {
            base_filter_changed: None,
            id: None,
            name: "新方案".into(),
            description: String::new(),
            profile: draft(json!([show(42)])),
            sounds: BTreeMap::new(),
            retain_sounds: None,
            confirm_high_value_hide: None,
        };
        let saved = store.save(&mut library, fresh, None).unwrap();
        assert_ne!(saved.id, id);
        assert!(!saved.regenerated);
        assert!(saved.error.is_none());
        assert!(Store::get(&library, &saved.id).unwrap().installed.is_none());
    }

    #[test]
    fn libraries_written_before_descriptions_and_market_times_load() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let id = store
            .add(
                &mut library,
                "已有方案",
                "",
                profile(&store),
                BTreeMap::new(),
            )
            .unwrap();
        store
            .install(Store::get_mut(&mut library, &id).unwrap(), None, None)
            .unwrap();
        store.persist(&library).unwrap();
        let path = store.root.join("library.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let record = &mut value["schemes"][0];
        record.as_object_mut().unwrap().remove("description");
        record["installed"]
            .as_object_mut()
            .unwrap()
            .remove("marketCapturedAt");
        fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();

        let library = store.load().unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        assert_eq!(scheme.description, "");
        assert!(scheme
            .installed
            .as_ref()
            .unwrap()
            .market_captured_at
            .is_none());
    }

    #[test]
    fn a_share_code_carries_the_description_and_import_validates_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let long = "长".repeat(201);
        assert!(store
            .add(
                &mut library,
                "过长",
                &long,
                profile(&store),
                BTreeMap::new()
            )
            .is_err());

        let id = store
            .add(
                &mut library,
                "分享",
                "  开荒到终局，\n自动跟随物价  ",
                profile(&store),
                BTreeMap::new(),
            )
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        let code = Store::share(scheme).unwrap();
        assert_eq!(
            share_code::decode(&code).unwrap().share.description,
            "开荒到终局， 自动跟随物价"
        );
        let copy = store
            .import(&mut library, &code, Some("副本".into()))
            .unwrap();
        let imported = Store::get(&library, &copy).unwrap();
        assert_eq!(imported.name, "副本");
        assert_eq!(imported.description, "开荒到终局， 自动跟随物价");

        let mut share = share_code::decode(&code).unwrap().share;
        share.description = long;
        let count = library.schemes.len();
        assert!(store
            .import(&mut library, &share_code::encode(&share).unwrap(), None)
            .is_err());
        assert_eq!(library.schemes.len(), count);
    }

    #[test]
    fn downloadable_zip_contains_the_filter_and_its_custom_audio() {
        use std::io::Read;

        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut input = profile(&store);
        input["rules"] = json!([{"id":"sound","name":"音效","enabled":true,"hidden":false,"target":{"itemIds":["divine-orb"]},"effects":{"sound":{"type":"custom","fileName":"trade.ogg"}}}]);
        let contents = b"archive fixture";
        let uploaded = BTreeMap::from([(
            "trade.ogg".into(),
            base64::engine::general_purpose::STANDARD.encode(contents),
        )]);
        let id = store
            .add(&mut library, "安装包", "", input, uploaded)
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        let (text, sounds) = store.prepare_filter(scheme, None).unwrap();
        let asset_name = format!("poe2rf-{}.ogg", digest(contents));
        assert!(text.contains(&asset_name));
        let zip = filter_zip(&scheme.name, &text, sounds).unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip)).unwrap();
        let mut output = String::new();
        archive
            .by_name("安装包.filter")
            .unwrap()
            .read_to_string(&mut output)
            .unwrap();
        assert_eq!(output, text);
        let mut output = Vec::new();
        archive
            .by_name(&asset_name)
            .unwrap()
            .read_to_end(&mut output)
            .unwrap();
        assert_eq!(output, contents);
        assert!(!store.default_game.exists());
    }

    #[test]
    fn offline_price_rules_and_missing_audio_preserve_filter() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let id = store
            .add(&mut library, "基本", "", profile(&store), BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        store.install(scheme, None, None).unwrap();
        let path = store.default_game.join("基本.filter");
        // 缺少行情时跳过价格规则，其余普通规则与基础过滤器正常安装并在状态中提示。
        scheme.profile["rules"] = json!([
            {"id":"price","name":"价格","enabled":true,"hidden":false,"target":{"itemIds":[],"range":{"min":{"amount":1,"currency":"exalted"}}},"effects":{}},
            {"id":"normal","name":"普通","enabled":true,"hidden":false,"target":{"itemIds":["divine-orb"]},"effects":{"beam":"Red"}}
        ]);
        store.install(scheme, None, None).unwrap();
        let fallback_text = fs::read_to_string(&path).unwrap();
        assert!(fallback_text.contains("rule: normal / Divine Orb"));
        assert!(!fallback_text.contains("rule: price /"));
        assert!(scheme.status.contains("等待当前服务器和赛季的有效行情"));
        let expected = fs::read(&path).unwrap();
        scheme.profile["rules"] = json!([{"id":"sound","name":"音效","enabled":true,"hidden":false,"target":{"itemIds":["divine-orb"]},"effects":{"sound":{"type":"custom","fileName":"trade.ogg"}}}]);
        let uploaded = BTreeMap::from([(
            "trade.ogg".into(),
            base64::engine::general_purpose::STANDARD.encode(b"fake audio for test"),
        )]);
        store.store_sounds(scheme, uploaded).unwrap();
        let code = Store::share(scheme).unwrap();
        let id_copy = store
            .import(&mut library, &code, Some("导入".into()))
            .unwrap();
        let copy = Store::get_mut(&mut library, &id_copy).unwrap();
        assert_eq!(store.missing(copy), vec!["trade.ogg"]);
        assert!(store
            .install(copy, None, None)
            .unwrap_err()
            .contains("未能匹配基础过滤器"));
        copy.profile["baseFilter"] = profile(&store)["baseFilter"].clone();
        assert!(store
            .install(copy, None, None)
            .unwrap_err()
            .contains("缺少自定义音效"));
        assert_eq!(fs::read(&path).unwrap(), expected);
    }

    #[test]
    fn live_baseline_refresh_bundles_audio_and_preserves_files_on_dependency_errors() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let input = profile(&store);
        let source = store.root.join("fixture.filter");
        let music = store.root.join("a b.ogg");
        let rule = "Show\n\tCustomAlertSound \"a b.ogg\" 200\n\tCustomAlertSoundOptional missing.wav 100\n";
        fs::write(&source, rule).unwrap();
        fs::write(&music, b"filter sound").unwrap();
        let id = store
            .add(&mut library, "本地依赖测试", "", input, BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        store.install(scheme, None, None).unwrap();
        let installed = store.default_game.join("本地依赖测试.filter");
        let original = fs::read_to_string(&installed).unwrap();
        assert!(original.contains(&format!("poe2rf-{}.ogg", digest(b"filter sound"))));
        assert!(!original.contains("missing.wav"));
        assert!(base_filter::scan(&store.default_game).unwrap().is_empty());
        assert!(BaseFilter::from_file(&installed)
            .unwrap_err()
            .contains("不能将"));
        fs::write(&source, format!("{rule}\tSetFontSize 40\n")).unwrap();
        store.install(scheme, None, None).unwrap();
        let refreshed = fs::read_to_string(&installed).unwrap();
        assert!(refreshed.contains("SetFontSize 40"));
        fs::remove_file(music).unwrap();
        assert!(store
            .prepare_filter(scheme, None)
            .unwrap_err()
            .contains("a b.ogg"));
        assert!(store
            .install(scheme, None, None)
            .unwrap_err()
            .contains("a b.ogg"));
        assert_eq!(fs::read_to_string(&installed).unwrap(), refreshed);
        fs::remove_file(source).unwrap();
        assert!(store
            .install(scheme, None, None)
            .unwrap_err()
            .contains("重新选择"));
        assert_eq!(fs::read_to_string(&installed).unwrap(), refreshed);
    }

    #[test]
    fn custom_sound_names_come_from_rules_edits_and_unified_sounds() {
        let profile = json!({
            "rules": [
                {"effects": {"sound": {"type": "custom", "fileName": "a.ogg"}}},
                {"effects": {"sound": {"type": "builtin", "id": 1, "volume": 100}}}
            ],
            "overlays": [{"effects": {"sound": {"type": "custom", "fileName": "b.ogg"}}}],
            "unifiedSounds": {
                "enabled": true,
                "entries": [
                    {"id": "u1", "enabled": true, "itemIds": ["divine-orb"], "sound": {"type": "custom", "fileName": "c.mp3", "volume": 240}},
                    {"id": "u2", "enabled": true, "itemIds": ["scroll-of-wisdom"], "muted": true, "sound": {"type": "custom", "fileName": "ignored.mp3"}}
                ]
            }
        });
        assert_eq!(
            sound_names(&profile),
            BTreeSet::from([
                "a.ogg".to_string(),
                "b.ogg".to_string(),
                "c.mp3".to_string()
            ])
        );
    }

    #[test]
    fn retains_unassigned_sound_library_and_exports_stages_sound_pack() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();

        let base_path = store.root.join("sounds_base.filter");
        fs::create_dir_all(&store.root).unwrap();
        fs::write(
            &base_path,
            "Show\n\tClass == \"Stackable Currency\"\n\tBaseType == \"Exalted Orb\"\n\tCustomAlertSound \"exalt_base.mp3\" 220\n",
        )
        .unwrap();
        fs::write(store.root.join("exalt_base.mp3"), b"base exalt audio").unwrap();
        let base = BaseFilter::from_file(&base_path).unwrap();

        let inspected = store.inspect_base_sounds(&base, Some("Standard")).unwrap();
        assert_eq!(inspected["files"].as_array().unwrap().len(), 1);
        assert_eq!(inspected["files"][0]["fileName"], "exalt_base.mp3");
        assert_eq!(inspected["currencyMappings"][0]["itemIds"], json!(["exalted-orb"]));
        assert_eq!(inspected["currencyMappings"][0]["volume"], 220);

        let mut draft = profile(&store);
        draft["baseFilter"] = json!(base.clone());
        draft["unifiedSounds"] = json!({
            "enabled": true,
            "entries": [{
                "id": "u-div",
                "enabled": true,
                "itemIds": ["divine-orb"],
                "sound": { "type": "custom", "fileName": "divine.mp3", "volume": 260 }
            }]
        });
        let sounds = BTreeMap::from([
            (
                "divine.mp3".into(),
                base64::engine::general_purpose::STANDARD.encode(b"divine audio"),
            ),
            (
                "spare.ogg".into(),
                base64::engine::general_purpose::STANDARD.encode(b"spare library audio"),
            ),
        ]);
        let saved = store
            .save(
                &mut library,
                Edit {
                    id: None,
                    name: "音效库方案".into(),
                    description: String::new(),
                    profile: draft.clone(),
                    sounds,
                    retain_sounds: Some(vec!["divine.mp3".into(), "spare.ogg".into()]),
                    base_filter_changed: None,
                    confirm_high_value_hide: None,
                },
                None,
            )
            .unwrap();
        let scheme = Store::get(&library, &saved.id).unwrap();
        assert_eq!(
            scheme.sound_names(),
            vec!["divine.mp3".to_string(), "spare.ogg".to_string()]
        );

        let (pack_input, suggested) = store
            .plan_sound_pack(ExportSoundPackInput {
                scheme_id: Some(saved.id.clone()),
                scheme_name: "音效库方案".into(),
                title: Some("通货音效合集".into()),
                base: Some(base),
                league: Some("Standard".into()),
                include_scheme_sounds: true,
                include_base_sounds: true,
                include_base_mappings: true,
                unified_sounds: None,
                draft_sounds: None,
                scheme_sound_names: None,
            })
            .unwrap();
        assert_eq!(suggested, "通货音效合集.zip");
        assert_eq!(pack_input.files.len(), 3);
        assert_eq!(pack_input.entries.len(), 2);

        let pack_path = temp.path().join("pack.zip");
        crate::sound_pack::pack_sound_pack_file(&pack_input, &pack_path, false)
            .unwrap();

        let recv_dir = tempfile::tempdir().unwrap();
        let recv_store = fixture(recv_dir.path());
        let staged = recv_store.stage_sound_pack(&pack_path).unwrap();
        assert_eq!(staged["title"], "通货音效合集");
        assert_eq!(staged["files"].as_array().unwrap().len(), 3);
        let first_sha = staged["files"][0]["sha256"].as_str().unwrap();
        let b64 = recv_store.read_staged_sound(first_sha).unwrap();
        assert!(!b64.is_empty());
    }

    /// 一份带两种音效引用的基础过滤器，和一处改了显示、字号、音效的修改。
    fn edited(store: &Store) -> (Value, BaseFilter) {
        let source = store.root.join("fixture.filter");
        fs::create_dir_all(&store.root).unwrap();
        fs::write(
            &source,
            "Show # gold\n\tBaseType == \"Gold\"\n\tSetFontSize 30\n\tCustomAlertSound \"a b.ogg\" 200\n\nHide\n\tBaseType == \"Chaos Orb\"\n\tCustomAlertSound \"c d.ogg\"\n",
        )
        .unwrap();
        fs::write(store.root.join("a b.ogg"), b"filter sound").unwrap();
        fs::write(store.root.join("c d.ogg"), b"hidden sound").unwrap();
        let base = BaseFilter::from_file(&source).unwrap();
        let mut input = json!({"schemaVersion":2,"locale":"cn","league":"Standard","baseFilter":base,"rules":[],"skippedItemIds":[]});
        input["overlays"] = json!([
            {
                "id": "edit-gold", "baseName": input["baseFilter"]["name"], "conditions": ["BaseType == \"Gold\""],
                "hidden": true, "enabled": true,
                "effects": {"font": {"fontSize": 40}, "sound": {"type": "custom", "fileName": "trade.ogg"}}
            },
            {"id": "edit-stale", "baseName": input["baseFilter"]["name"], "conditions": ["BaseType == \"Regal Orb\""], "enabled": true, "effects": {}}
        ]);
        let base = serde_json::from_value(input["baseFilter"].clone()).unwrap();
        (input, base)
    }

    #[test]
    fn edits_are_written_into_base_rules_with_their_sounds() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let (input, _) = edited(&store);
        let contents = b"edit sound";
        let uploaded = BTreeMap::from([(
            "trade.ogg".into(),
            base64::engine::general_purpose::STANDARD.encode(contents),
        )]);
        let id = store
            .add(&mut library, "修改基础规则", "", input, uploaded)
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        let rules = store
            .base_rules(
                serde_json::from_value(scheme.profile["baseFilter"].clone()).unwrap(),
                &scheme.profile["overlays"],
            )
            .unwrap();
        assert_eq!(rules["rules"].as_array().unwrap().len(), 2);
        assert_eq!(rules["rules"][0]["hidden"], false);
        assert_eq!(rules["overlays"]["edit-gold"], json!({ "state": "ok", "blocks": [0] }));
        assert_eq!(rules["overlays"]["edit-stale"]["state"], "invalid");
        assert!(rules["overlays"]["edit-stale"]["reason"]
            .as_str()
            .unwrap()
            .contains("找不到条件相同的规则"));

        let preview = store.preview(scheme.profile.clone(), None).unwrap();
        let preview = preview["filterFile"].as_str().unwrap();
        assert!(preview.contains("Hide # gold\n\tBaseType == \"Gold\"\n\tSetFontSize 40\n\tCustomAlertSound \"trade.ogg\" 300\n"));
        // 失效的修改不改原文；基础过滤器自己的音效照常处理。
        assert!(preview.contains("\n\nHide\n\tBaseType == \"Chaos Orb\"\n\tCustomAlertSound \"poe2rf-"));
        assert!(!preview.contains("a b.ogg"));

        store.install(Store::get_mut(&mut library, &id).unwrap(), None, None).unwrap();
        let installed = fs::read_to_string(store.default_game.join("修改基础规则.filter")).unwrap();
        assert!(installed.contains(&format!("CustomAlertSound \"poe2rf-{}.ogg\" 300", digest(contents))));
        assert!(installed.contains(&format!("CustomAlertSound \"poe2rf-{}.ogg\"", digest(b"hidden sound"))));
        assert!(!installed.contains("trade.ogg"));
    }

    #[test]
    fn base_rules_without_edits_are_unchanged() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let (mut input, base) = edited(&store);
        input["overlays"] = json!([]);
        let id = store
            .add(&mut library, "原样", "", input.clone(), BTreeMap::new())
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        let preview = store.preview(scheme.profile.clone(), None).unwrap();
        let text = preview["filterFile"].as_str().unwrap();
        let original = fs::read_to_string(store.root.join("fixture.filter")).unwrap();
        assert!(text.ends_with(&original.replace("a b.ogg", &format!("poe2rf-{}.ogg", digest(b"filter sound"))).replace("c d.ogg", &format!("poe2rf-{}.ogg", digest(b"hidden sound")))));
        let rules = store.base_rules(base.clone(), &json!([])).unwrap();
        assert!(rules["overlays"].as_object().unwrap().is_empty());
        assert_eq!(rules["rules"][1]["hidden"], true);
    }

    #[test]
    fn edits_travel_with_share_codes_and_get_new_ids_on_import() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let (input, _) = edited(&store);
        let id = store
            .add(&mut library, "分享修改", "", input, BTreeMap::new())
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        let code = Store::share(scheme).unwrap();
        // 这台机器的游戏目录里没有这个名字的基础过滤器，导入后留下名称提示。
        let imported = store
            .import(&mut library, &code, Some("导入的修改".into()))
            .unwrap();
        let copy = Store::get(&library, &imported).unwrap();
        let edits = copy.profile["overlays"].as_array().unwrap();
        assert_eq!(edits.len(), 2);
        assert_ne!(edits[0]["id"], "edit-gold");
        assert_eq!(edits[0]["id"].as_str().unwrap().len(), 8);
        assert_eq!(edits[0]["conditions"], json!(["BaseType == \"Gold\""]));
        assert_eq!(edits[0]["effects"]["sound"]["fileName"], "trade.ogg");
        assert_eq!(copy.profile["baseFilter"], Value::Null);
        assert_eq!(copy.profile["baseFilterHint"], "fixture.filter");
        assert_eq!(store.missing(copy), vec!["trade.ogg"]);
    }

    #[test]
    fn a_switched_off_scheme_leaves_its_base_rules_alone() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let (mut input, _) = edited(&store);
        input["editsEnabled"] = json!(false);
        let id = store
            .add(&mut library, "关闭修改", "", input, BTreeMap::new())
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        let preview = store.preview(scheme.profile.clone(), None).unwrap();
        let text = preview["filterFile"].as_str().unwrap();
        assert!(text.contains("Show # gold\n\tBaseType == \"Gold\"\n\tSetFontSize 30\n"));
        assert!(text.contains("# Base rule edits: 0 applied, 2 disabled"));
        // The switch leaves each edit's own state alone.
        assert_eq!(scheme.profile["overlays"][0]["enabled"], json!(true));
        let code = Store::share(scheme).unwrap();
        let imported = store
            .import(&mut library, &code, Some("导入的关闭".into()))
            .unwrap();
        let copy = Store::get(&library, &imported).unwrap();
        assert_eq!(copy.profile["editsEnabled"], json!(false));
        assert_eq!(copy.profile["overlays"].as_array().unwrap().len(), 2);
        assert_eq!(copy.profile["overlays"][0]["enabled"], json!(true));
    }

    #[test]
    fn price_tier_install_requires_anchors_but_allows_missing_item_quotes() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut rules: Value =
            serde_json::from_str(include_str!("../../../data/default-rules.json")).unwrap();
        for rule in rules["rules"].as_array_mut().unwrap() {
            rule["target"]["itemIds"] = json!([
                "exalted-orb",
                "chaos-orb",
                "orb-of-annulment",
                "divine-orb",
                "gnawed-jawbone"
            ]);
            rule["followBaseline"] = json!(true);
            rule["effects"] = json!({});
        }
        let input = json!({"schemaVersion":2, "league":"Standard", "rules":rules["rules"], "skippedItemIds":[]});
        let mut prices = serde_json::Map::new();
        for (id, amount) in [
            ("exalted-orb", 1),
            ("chaos-orb", 10),
            ("orb-of-annulment", 100),
            ("divine-orb", 1000),
        ] {
            prices.insert(
                id.into(),
                json!({"itemId":id, "amount":amount, "currency":"exalted"}),
            );
        }
        let mut market = json!({"league":"Standard", "capturedAt":"2026-01-01T00:00:00Z", "expiresAt":"2099-01-01T00:00:00Z", "rates":{"divineToExalted":1000,"divineToChaos":100}, "prices":prices});
        let id = store
            .add(&mut library, "Price tier QA", "", input, BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        store.install(scheme, Some(market.clone()), None).unwrap();
        let file = store.default_game.join("Price tier QA.filter");
        let before = fs::read_to_string(&file).unwrap();
        assert_eq!(before.matches("Show # poe2-filter rule:").count(), 4);
        assert!(!before.contains("Gnawed Jawbone"));
        // 单件物品缺报价时不被带价格条件的规则命中，交由基础过滤器兜底；混沌石按汇率仍能作为区间边界换算。
        let mut no_chaos = market.clone();
        no_chaos["prices"].as_object_mut().unwrap().remove("chaos-orb");
        store.install(scheme, Some(no_chaos), None).unwrap();
        let after = fs::read_to_string(&file).unwrap();
        assert_eq!(after.matches("Show # poe2-filter rule:").count(), 3);
        assert!(!after.contains("rule: default-exalted / Chaos Orb"));
        assert!(!after.contains("rule: default-chaos / Chaos Orb"));
        // 剥离石没有报价时，跳过依赖剥离石的价格规则，其余规则和基础过滤器照常安装并在状态中提示缺少锚点。
        market["prices"]
            .as_object_mut()
            .unwrap()
            .remove("orb-of-annulment");
        store.install(scheme, Some(market), None).unwrap();
        let degraded = fs::read_to_string(&file).unwrap();
        assert!(degraded.contains("rule: default-divine / Divine Orb"));
        assert!(degraded.contains("rule: default-exalted / Exalted Orb"));
        assert!(!degraded.contains("rule: default-annulment /"));
        assert!(scheme.status.contains("锚点"));
    }

    #[test]
    fn tencent_uniques_take_international_reference_prices() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut rules: Value =
            serde_json::from_str(include_str!("../../../data/default-rules.json")).unwrap();
        for rule in rules["rules"].as_array_mut().unwrap() {
            rule["target"]["itemIds"] = json!([
                "exalted-orb",
                "chaos-orb",
                "orb-of-annulment",
                "divine-orb",
                "unique:silk-robe",
                "unique:runic-fork"
            ]);
            rule["followBaseline"] = json!(true);
            rule["effects"] = json!({});
        }
        let input = json!({"schemaVersion":2, "server":"tencent", "league":"0.5.5", "rules":rules["rules"], "skippedItemIds":[]});
        let id = store
            .add(&mut library, "腾讯服传奇", "", input, BTreeMap::new())
            .unwrap();
        let scheme = Store::get(&library, &id).unwrap();
        // 国服的通货按崇高石计价；传奇的参考价来自国际服的交易站，按神圣石计价。
        let mut prices = serde_json::Map::new();
        for (item, amount, currency) in [
            ("exalted-orb", 1, "exalted"),
            ("chaos-orb", 10, "exalted"),
            ("orb-of-annulment", 100, "exalted"),
            ("divine-orb", 1000, "exalted"),
            ("unique:silk-robe", 3485, "divine"),
            ("unique:runic-fork", 2, "divine"),
        ] {
            prices.insert(
                item.into(),
                json!({"itemId":item, "amount":amount, "currency":currency, "capturedAt":"2099-01-01T00:00:00Z"}),
            );
        }
        let market = json!({
            "server":"tencent", "league":"0.5.5", "source":"poecurrency.top PoE2", "uniqueLeague":"Forbidden Rites",
            "capturedAt":"2099-01-01T00:00:00Z", "expiresAt":"2099-01-01T00:00:00Z",
            "rates":{"divineToExalted":1000, "divineToChaos":100}, "prices":prices,
        });
        let reference = "传奇报价来自 poe.ninja Forbidden Rites";
        let preview = store.preview(scheme.profile.clone(), Some(market.clone())).unwrap();
        let text = preview["filterFile"].as_str().unwrap();
        assert!(text.contains("Show # poe2-filter rule: default-divine / Cloak of Flame / Temporalis\n\tBaseType == \"Silk Robe\"\n\tRarity Unique\n"));
        assert!(text.contains("rule: default-divine / Runeseeker's Call\n\tBaseType == \"Runic Fork\"\n\tRarity Unique\n"));
        assert!(text.contains("/ Divine Orb"));
        assert!(text.contains(reference));
        assert_eq!(preview["market"]["uniqueLeague"], json!("Forbidden Rites"));

        // 国服的行情只用 24 小时内的报价：过期的传奇参考价被丢弃后不再有报价，不再命中价格档（交由基础过滤器兜底）。
        let mut stale = market;
        stale["prices"]["unique:silk-robe"]["capturedAt"] = json!("2020-01-01T00:00:00Z");
        let text = store.preview(scheme.profile.clone(), Some(stale)).unwrap()["filterFile"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(!text.contains("Cloak of Flame"));
        assert!(text.contains("/ Runeseeker's Call") && text.contains("/ Divine Orb"));
    }

    #[test]
    fn imported_effect_reference_follows_the_current_baseline_and_audio() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        fs::create_dir_all(&store.default_game).unwrap();
        let baselines = [
            ("First.filter", 31, "tone.ogg", b"first audio".as_slice()),
            ("Second.filter", 44, "new.ogg", b"second audio".as_slice()),
        ];
        for (name, size, sound, bytes) in baselines {
            fs::write(store.default_game.join(sound), bytes).unwrap();
            fs::write(
                store.default_game.join(name),
                format!("Show\n BaseType == \"Divine Orb\"\n SetFontSize 36\nShow\n BaseType == \"Exalted Orb\"\n SetFontSize {size}\n CustomAlertSound \"{sound}\" 80\nShow\n"),
            ).unwrap();
        }
        let mut library = store.load().unwrap();
        let mut draft = profile(&store);
        draft["baseFilter"] = json!(BaseFilter::from_file(&store.default_game.join("First.filter")).unwrap());
        draft["rules"] = json!([{
            "id":"arbitrary-rule", "name":"Borrow Exalted style", "enabled":true, "hidden":false,
            "baselineEffectItemId":"exalted-orb", "effects":{}, "target":{"itemIds":["chaos-orb"]}
        }]);
        let original = store
            .add(&mut library, "Effect source", "", draft, BTreeMap::new())
            .unwrap();
        let code = Store::share(Store::get(&library, &original).unwrap()).unwrap();
        let wire = share_code::decode(&code).unwrap().share;
        let rule = &wire.profile["rules"][0];
        assert_eq!(rule["baselineEffectItemId"], "exalted-orb");
        assert!(rule.get("effects").is_none());
        assert!(rule.get("id").is_none());
        let imported = store.import(&mut library, &code, Some("Imported source".into())).unwrap();
        assert_eq!(Store::get(&library, &imported).unwrap().profile["baseFilter"]["name"], "First.filter");

        for (name, size, _, bytes) in baselines {
            let base = BaseFilter::from_file(&store.default_game.join(name)).unwrap();
            let inspection = store.base_styles(base.clone()).unwrap();
            assert_eq!(inspection["styles"]["exalted-orb"]["effects"]["font"]["fontSize"], size);
            Store::get_mut(&mut library, &imported).unwrap().profile["baseFilter"] = json!(base);
            store.persist(&library).unwrap();
            library = store.load().unwrap();
            let scheme = Store::get(&library, &imported).unwrap();
            let (filter, _) = store.prepare_filter(scheme, None).unwrap();
            let overlay = filter.split("\n\n").find(|block| block.contains("# poe2-filter rule:")).unwrap();
            assert!(overlay.contains("BaseType == \"Chaos Orb\""), "{overlay}");
            assert!(overlay.contains(&format!("SetFontSize {size}")), "{overlay}");
            assert!(overlay.contains(&format!("poe2rf-{}.ogg", digest(bytes))), "{overlay}");
        }
    }

    #[test]
    fn applied_base_preset_shares_portable_audio_and_preserves_installed_files() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut input = profile(&store);
        let source = store.root.join("fixture.filter");
        let nested = store.root.join("sub");
        fs::create_dir(&nested).unwrap();
        fs::write(&source, "Import \"sub/child.filter\"\nShow\n").unwrap();
        fs::write(nested.join("child.filter"), "Show\n BaseType == \"Exalted Orb\"\n SetFontSize 43\n PlayAlertSoundPositional 2 50\n CustomAlertSoundOptional \"tone.ogg;second.ogg\" 85\nShow\n BaseType == \"Chaos Orb\"\n CustomAlertSound \"required.ogg\" 60\n").unwrap();
        fs::write(nested.join("tone.ogg"), b"nested audio").unwrap();
        fs::write(nested.join("second.ogg"), b"second audio").unwrap();
        fs::write(nested.join("required.ogg"), b"required audio").unwrap();
        let base: BaseFilter = serde_json::from_value(input["baseFilter"].clone()).unwrap();
        let inspection = store.base_styles(base.clone()).unwrap();
        let effects = inspection["styles"]["exalted-orb"]["effects"].clone();
        assert_eq!(effects["sound"]["fileName"], "sub/tone.ogg;sub/second.ogg");
        assert_eq!(effects["sound"]["fallback"]["positional"], true);
        assert!(inspection["presets"]
            .as_array()
            .unwrap()
            .iter()
            .any(|preset| preset["sound"] == effects["sound"]));
        assert_eq!(
            store
                .preview_base_audio(base, "@poe2rf-baseline/sub/tone.ogg")
                .unwrap(),
            b"nested audio"
        );
        input["rules"] = json!([{
            "id":"default-exalted", "name":"Applied preset", "enabled": true,
            "hidden":false, "followBaseline":false, "effects": effects,
            "target": {"itemIds":["exalted-orb"]}
        }]);
        let id = store
            .add(
                &mut library,
                "Preset QA",
                "",
                input.clone(),
                BTreeMap::new(),
            )
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        let share = share_code::decode(&Store::share(scheme).unwrap()).unwrap().share;
        assert!(share.profile["baseFilter"].is_null());
        assert_eq!(share.profile["rules"][0]["effects"], effects);
        assert_eq!(share.profile["baseFilterHint"], input["baseFilter"]["name"]);
        let preview = store.preview(input, None).unwrap();
        let (text, resources) = store.prepare_filter(scheme, None).unwrap();
        assert_eq!(preview["filterFile"], text);
        assert_eq!(resources.len(), 3);
        let archive = filter_zip(&scheme.name, &text, resources).unwrap();
        assert_eq!(
            zip::ZipArchive::new(std::io::Cursor::new(archive))
                .unwrap()
                .len(),
            4
        );
        assert!(text.contains("PlayAlertSoundPositional 2 50"));
        assert!(text.contains(&format!(
            "CustomAlertSoundOptional \"poe2rf-{}.ogg;poe2rf-{}.ogg\" 85",
            digest(b"nested audio"),
            digest(b"second audio")
        )));
        store.install(scheme, None, None).unwrap();
        let installed = store.default_game.join("Preset QA.filter");
        assert_eq!(fs::read_to_string(&installed).unwrap(), text);
        fs::remove_file(nested.join("required.ogg")).unwrap();
        assert!(store
            .install(scheme, None, None)
            .unwrap_err()
            .contains("required.ogg"));
        assert_eq!(fs::read_to_string(installed).unwrap(), text);
    }

    #[test]
    fn expands_local_filter_imports_in_order_with_relative_sounds() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let input = profile(&store);
        let source = store.root.join("fixture.filter");
        let nested = store.root.join("sub");
        fs::create_dir(&nested).unwrap();
        fs::write(
            &source,
            "Import \"sub/child.filter\"\nImport \"missing.filter\" Optional\nShow\n",
        )
        .unwrap();
        fs::write(nested.join("child.filter"), "Show\n BaseType == \"Exalted Orb\"\n SetFontSize 44\n CustomAlertSound \"sound.ogg\" 200").unwrap();
        fs::write(nested.join("sound.ogg"), b"nested audio").unwrap();
        let output = store.preview(input.clone(), None).unwrap();
        assert!(output["filterFile"]
            .as_str()
            .unwrap()
            .contains(&format!("poe2rf-{}.ogg", digest(b"nested audio"))));
        assert!(!output["filterFile"].as_str().unwrap().contains("Import "));
        let base = serde_json::from_value(input["baseFilter"].clone()).unwrap();
        assert_eq!(
            store.base_styles(base).unwrap()["styles"]["exalted-orb"]["effects"]["font"]
                ["fontSize"],
            44
        );
        fs::write(
            nested.join("child.filter"),
            "Import \"../fixture.filter\"\n",
        )
        .unwrap();
        assert!(store.preview(input, None).unwrap_err().contains("循环引用"));
    }

    #[test]
    fn inspect_share_validates_poe2f2_rules_overlays_and_conflicts() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let mut input = profile(&store);
        input["overlays"] = json!([{
            "id": "edit-1",
            "baseName": "fixture.filter",
            "conditions": ["Class == \"Currency\""],
            "enabled": true,
            "effects": { "beam": "Red" }
        }]);
        let id = store
            .add(&mut library, "共享方案", "测试描述", input, BTreeMap::new())
            .unwrap();
        let code = Store::share(Store::get(&library, &id).unwrap()).unwrap();
        let mock_catalog = |_: Server| {
            Ok(json!({
                "defaultLeague": "Standard",
                "leagues": [{ "id": "Standard" }, { "id": "1.0.0" }]
            }))
        };
        let inspected = store
            .inspect_share(&library, &code, Server::International, None, mock_catalog)
            .unwrap();
        assert_eq!(inspected["server"], "international");
        assert_eq!(inspected["name"], "共享方案");
        assert_eq!(inspected["description"], "测试描述");
        assert_eq!(inspected["hasServer"], true);
        assert_eq!(inspected["needsLeague"], false);
        assert_eq!(inspected["conflict"], "共享方案 副本");

        // Verify inspecting and importing a real POE2F2 share code with catalog v2 (1.0.0).
        let reported = "POE2F2.CAgCEAIYAiACZTZHbKI0AJDjwI3VeAUeuJPTH_fzxa-trc-LBjzC3YCnXRqZpj9ooDuY11zytSUxgy_kASiJKctbvfhRSXr4EDVFIQnJEMzMZkQ5SSaxywUIRfKcYG3Otv7Iqn6TRq29ACUt4Q_hS035XfUNPSsoRGAC07760nxevvlhHRF3RYe-nY_DvMCQw3-OsqTyLX5hAFKCMnJH9TlHkOuvGUkhwGbqALVRu8QDNh5EmUgwBlFREOYdxcjaQTteSdBnQbBERB54gGeOei18YM4NLif1XxtNECzxM2rXLGWGOcaYCZgIydAeD-1c7UyxMhoWBYEZammmzz_aiZiZIWeivt_a-ShFYCBDn_XV7sSYX3Fq-ywvsESwZ9Potx-2o5M66JfkIhSxSMUMMBB8EYpCUSxKJnMxQzaO8DabDQ";
        let details = store
            .inspect_share(&library, reported, Server::International, None, mock_catalog)
            .unwrap();
        assert_eq!(details["gameVersion"], "1.0.0");
        assert_eq!(details["conflict"], Value::Null);
        let imported_id = store.import(&mut library, reported, None).unwrap();
        assert!(!Store::get(&library, &imported_id).unwrap().profile["rules"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn persists_settings_locale_and_serializes_status_kind() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        assert_eq!(library.settings.locale, UiLocale::ZhCn);

        library.settings.locale = UiLocale::EnUs;
        store.persist(&library).unwrap();
        let reloaded = store.load().unwrap();
        assert_eq!(reloaded.settings.locale, UiLocale::EnUs);

        let id = store
            .add(&mut library, "StatusCheck", "", profile(&store), BTreeMap::new())
            .unwrap();
        let scheme = Store::get_mut(&mut library, &id).unwrap();
        assert_eq!(scheme.status_kind, None);
        scheme.set_status(Some(SchemeStatusKind::Error), "failed");
        let serialized = serde_json::to_value(&*scheme).unwrap();
        assert_eq!(serialized["statusKind"], "error");
        scheme.set_status(Some(SchemeStatusKind::Stale), "stale");
        assert_eq!(serde_json::to_value(&*scheme).unwrap()["statusKind"], "stale");
        scheme.clear_status();
        assert!(serde_json::to_value(&*scheme).unwrap().get("statusKind").is_none());
    }

    #[test]
    fn save_gates_high_value_hide_without_persisting_and_confirms_in_single_pass() {
        let temp = tempfile::tempdir().unwrap();
        let store = fixture(temp.path());
        let mut library = store.load().unwrap();
        let base_profile = profile(&store);
        let id = store
            .add(&mut library, "高价值门禁", "", base_profile.clone(), BTreeMap::new())
            .unwrap();
        store
            .install(Store::get_mut(&mut library, &id).unwrap(), None, None)
            .unwrap();
        store.persist(&library).unwrap();

        let mut hiding = base_profile;
        hiding["rules"] = json!([{
            "id": "hide-divine",
            "name": "隐藏神圣石",
            "enabled": true,
            "hidden": true,
            "target": { "itemIds": ["divine-orb"], "itemEnabled": true },
            "effects": {}
        }]);
        let market = json!({
            "server": "international",
            "league": "Standard",
            "source": "test",
            "capturedAt": "2099-01-01T00:00:00Z",
            "expiresAt": "2099-01-01T00:00:00Z",
            "rates": { "divineToExalted": 100, "divineToChaos": 50 },
            "prices": {
                "divine-orb": { "itemId": "divine-orb", "amount": 1, "currency": "divine", "capturedAt": "2099-01-01T00:00:00Z" }
            }
        });

        let blocked = store
            .save(
                &mut library,
                Edit {
                    id: Some(id.clone()),
                    name: "高价值门禁".into(),
                    description: "不应写入".into(),
                    profile: hiding.clone(),
                    sounds: BTreeMap::new(),
                    retain_sounds: None,
                    base_filter_changed: Some(false),
                    confirm_high_value_hide: Some(false),
                },
                Some(market.clone()),
            )
            .unwrap();
        assert!(blocked.needs_confirm);
        assert!(blocked.hidden_high_value_items.iter().any(|n| n == "Divine Orb"));
        assert!(!blocked.regenerated);
        // 拦截时不能落盘修改 library.json
        assert_eq!(Store::get(&store.load().unwrap(), &id).unwrap().description, "");

        let confirmed = store
            .save(
                &mut library,
                Edit {
                    id: Some(id.clone()),
                    name: "高价值门禁".into(),
                    description: "已确认隐藏".into(),
                    profile: hiding,
                    sounds: BTreeMap::new(),
                    retain_sounds: None,
                    base_filter_changed: Some(false),
                    confirm_high_value_hide: Some(true),
                },
                Some(market),
            )
            .unwrap();
        assert!(!confirmed.needs_confirm);
        assert!(confirmed.regenerated);
        assert!(confirmed.error.is_none());
        assert_eq!(Store::get(&store.load().unwrap(), &id).unwrap().description, "已确认隐藏");
    }

    #[test]
    #[ignore = "set POE2_SHARE_TEST_LIBRARY to the installed library.json to measure real save latency"]
    fn installed_save_latency_benchmark() {
        let Ok(lib_path) = std::env::var("POE2_SHARE_TEST_LIBRARY") else {
            return;
        };
        let lib_path = PathBuf::from(lib_path);
        let src_root = lib_path.parent().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let game_dir = temp.path().join("game");
        fs::create_dir_all(&game_dir).unwrap();
        let store = Store::new(src_root.to_path_buf(), game_dir.clone());
        let mut library = store.load().unwrap();
        let scheme = library
            .schemes
            .iter_mut()
            .find(|s| s.installed.is_some())
            .expect("need an installed scheme");
        let id = scheme.id.clone();
        let name = scheme.name.clone();
        let desc = scheme.description.clone();
        let profile = scheme.profile.clone();
        let retained = scheme.sound_names();
        let league = scheme.league().to_owned();
        let server = scheme.server();
        let market_dir = if server == Server::Tencent {
            src_root.join("market-tencent")
        } else {
            src_root.join("market")
        };
        let market = crate::market::Market::new(market_dir, server)
            .unwrap()
            .snapshot(&league);

        // 复制一份到临时目录执行真实落盘测量，不触碰用户原目录。
        let bench_root = temp.path().join("data");
        fs::create_dir_all(bench_root.join("sounds")).unwrap();
        if let Ok(entries) = fs::read_dir(src_root.join("sounds")) {
            for entry in entries.flatten() {
                let _ = fs::copy(entry.path(), bench_root.join("sounds").join(entry.file_name()));
            }
        }
        let bench_store = Store::new(bench_root.clone(), game_dir.clone());
        let mut bench_lib = library.clone();
        let target_scheme = Store::get_mut(&mut bench_lib, &id).unwrap();
        // 保持指向真实已下载的基础过滤器目录，仅将写入目标指向临时 game_dir。
        if let Some(ref mut inst) = target_scheme.installed {
            inst.directory = game_dir.clone();
        }
        // 使用源目录加载 base-filters 缓存，通过符号/复制或直接读取：这里改用 src_root 做只读基准更直接，
        // 为避免写回 src_root/library.json，先单独测各阶段耗时：
        let t_prewarm = std::time::Instant::now();
        let _: Value = engine::call("currentGameVersion", json!({})).unwrap();
        println!("prewarm (Engine::new + 1.0.0 catalog): {:?}", t_prewarm.elapsed());

        let mut current_profile = profile;
        for round in 1..=4 {
            let label = if round <= 2 { "unfolded" } else { "folded" };
            let input_profile = current_profile.clone();
            let t0 = std::time::Instant::now();
            let validated: Value = engine::call("validate", input_profile).unwrap();
            let t_val = t0.elapsed();

            let t1 = std::time::Instant::now();
            let baseline = store.baseline(&validated).unwrap();
            let t_base = t1.elapsed();

            let t2 = std::time::Instant::now();
            let generated = store
                .generate_prevalidated(&validated, baseline.as_ref(), market.clone())
                .unwrap();
            let t_gen = t2.elapsed();

            let t3 = std::time::Instant::now();
            let (filter, sources, _) = store
                .extract_prepared_from_generated(Store::get(&library, &id).unwrap(), baseline.as_ref(), &generated)
                .unwrap();
            let t_snd = t3.elapsed();

            let t4 = std::time::Instant::now();
            let out_filter = game_dir.join(format!("{name}.filter"));
            write_file(&out_filter, filter.as_bytes(), out_filter.exists()).unwrap();
            bench_store.persist(&bench_lib).unwrap();
            let t_io = t4.elapsed();

            println!(
                "round {round} ({label}): total={:?} (validate={:?}, baseline={:?}, generate={:?}, prepare_sounds={:?} [{} assets], disk_io={:?}) | retained_sounds={}",
                t0.elapsed(),
                t_val,
                t_base,
                t_gen,
                t_snd,
                sources.len(),
                t_io,
                retained.len()
            );
            if round == 2 {
                current_profile = validated;
            }
            let _ = (&desc, &id);
        }
    }
}
