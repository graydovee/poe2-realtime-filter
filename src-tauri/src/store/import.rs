//! Shared import primitives for both share codes and scheme packages:
//! version-aware league validation, scheme name conflict resolution, base filter hint binding
//! (including downloaded caches), and post-import server activation.

use super::*;
use crate::base_filter::{self, BaseFilter, Registry};

static CURRENT_VERSION: LazyLock<Result<String>> = LazyLock::new(|| {
    engine::call("currentGameVersion", ())
        .map_err(|error| format!("无法读取当前游戏版本：{error}"))
});

pub fn current_game_version() -> Result<&'static str> {
    CURRENT_VERSION.as_deref().map_err(Clone::clone)
}

pub fn catalog_leagues(catalog: &Value) -> Vec<String> {
    catalog["leagues"]
        .as_array()
        .map(|leagues| {
            leagues
                .iter()
                .filter_map(|league| league["id"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// Whether a validated profile needs the user to pick a replacement league on the target server.
/// Schemes belonging to historical game versions (e.g. `0.5.5` when current is `1.0.0`) remain
/// isolated on their own version and never trigger migration to the current version's leagues.
pub fn needs_league_choice(profile: &Value, live_leagues: &[String]) -> Result<bool> {
    if live_leagues.is_empty() {
        return Ok(false);
    }
    let league = profile["league"].as_str().unwrap_or_default();
    if league.is_empty() {
        return Ok(false);
    }
    let version = profile["gameVersion"].as_str().unwrap_or_default();
    let current = current_game_version()?;
    if !version.is_empty() && version != current {
        return Ok(false);
    }
    Ok(!live_leagues.iter().any(|known| known == league))
}

pub fn validate_replacement_league(league: &str, live_leagues: &[String]) -> Result<()> {
    if !live_leagues.iter().any(|known| known == league) {
        return Err("请选择目标服务器上的赛季".into());
    }
    Ok(())
}

impl Store {
    /// Checks whether `name` is free on `server` (accounting for `taken` names reserved earlier
    /// in the same import batch). Returns `(name_to_use, had_conflict)`.
    pub(crate) fn suggest_scheme_name(
        &self,
        library: &Library,
        server: Server,
        name: &str,
        taken: &BTreeSet<String>,
    ) -> (String, bool) {
        let free = !taken.contains(&name.to_lowercase())
            && self.check_unique(library, server, name, None).is_ok();
        if free {
            (name.to_owned(), false)
        } else {
            (self.free_scheme_name(library, server, name, taken), true)
        }
    }

    /// Generates the first free copy name around `name` (e.g. `原名 副本`, `原名 副本 2`).
    pub(crate) fn free_scheme_name(
        &self,
        library: &Library,
        server: Server,
        name: &str,
        taken: &BTreeSet<String>,
    ) -> String {
        let locale = i18n::current_locale();
        let base: String = name.chars().take(30).collect();
        let free = |candidate: &str| {
            !taken.contains(&candidate.to_lowercase())
                && self.check_unique(library, server, candidate, None).is_ok()
        };
        (1u32..)
            .map(|number| {
                i18n::duplicate_name(locale, &base, if number == 1 { None } else { Some(number) })
            })
            .find(|candidate| free(candidate))
            .unwrap_or_else(|| i18n::duplicate_name(locale, &base, None))
    }

    /// Resolves a shared base filter name to a local filter:
    /// 1. Downloaded cache (`all_cached`, newest version first)
    /// 2. Game directory and subscriptions (`scan`, unambiguous match)
    /// 3. Imported copies (`registry.imported`, unambiguous match)
    pub(crate) fn resolve_hint(&self, library: &Library, hint: &str) -> Option<BaseFilter> {
        let cached = base_filter::all_cached(&self.root);
        if let Some(base) = base_filter::matching_download(&cached, hint, None) {
            return Some(base);
        }
        let name = hint.to_lowercase();
        let mut matching = base_filter::scan(&self.base_directory(library))
            .unwrap_or_default()
            .into_iter()
            .filter(|base| base.name().to_lowercase() == name);
        if let (Some(base), None) = (matching.next(), matching.next()) {
            return Some(base);
        }
        let mut stored: Vec<_> = Registry::load(&self.root)
            .unwrap_or_default()
            .imported(&self.root)
            .into_iter()
            .filter(|base| base.name().to_lowercase() == name)
            .collect();
        (stored.len() == 1).then(|| stored.remove(0))
    }

    /// Binds a `baseFilterHint` on a profile to a matching local filter when available.
    pub(crate) fn bind_hint(&self, library: &Library, profile: &mut Value) {
        let Some(hint) = profile["baseFilterHint"].as_str().map(str::to_owned) else {
            return;
        };
        if let Some(base) = self.resolve_hint(library, &hint) {
            profile["baseFilter"] = json!(base);
            if let Some(fields) = profile.as_object_mut() {
                fields.remove("baseFilterHint");
            }
        }
    }

    /// Switches the active server to `server` when needed and persists `library`.
    pub fn commit_imported_server(&self, library: &mut Library, server: Server) -> Result<()> {
        if library.server != server {
            library.server = server;
        }
        self.persist(library)
    }

    /// Inspects a share code without modifying disk state, validating the decoded profile
    /// and checking target server, league replacement, and scheme name conflicts.
    pub fn inspect_share(
        &self,
        library: &Library,
        code: &str,
        default_server: Server,
        name: Option<&str>,
        catalog_for: impl FnOnce(Server) -> Result<Value>,
    ) -> Result<Value> {
        let mut share = share_code::decode(code)?.into_import()?;
        let has_server = share.profile.get("server").is_some();
        let target = share
            .profile
            .get("server")
            .map(|value| serde_json::from_value::<Server>(value.clone()))
            .transpose()
            .map_err(|_| "分享码的游戏服务器无效")?
            .unwrap_or(default_server);
        if let Some(fields) = share.profile.as_object_mut() {
            fields.remove("baseFilter");
            fields.insert("server".into(), json!(target));
        }
        let validated: Value = engine::call("validate", share.profile)?;
        let catalog = catalog_for(target)?;
        let live_leagues = catalog_leagues(&catalog);
        let league = validated["league"].as_str().unwrap_or_default();
        let needs_league = needs_league_choice(&validated, &live_leagues)?
            || (!has_server
                && !live_leagues.is_empty()
                && !live_leagues.iter().any(|known| known == league));
        let desired = name
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(&share.name);
        let (suggested, has_conflict) =
            self.suggest_scheme_name(library, target, desired, &BTreeSet::new());
        Ok(json!({
            "server": target,
            "name": share.name,
            "description": share.description,
            "league": league,
            "gameVersion": validated["gameVersion"],
            "hasServer": has_server,
            "needsLeague": needs_league,
            "conflict": has_conflict.then_some(suggested),
            "catalog": catalog,
        }))
    }
}
