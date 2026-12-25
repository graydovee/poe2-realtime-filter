//! `POE2R1<base62>` Rule Code (`规则码`) encoder, free-text multi-token extractor, and inspector.

use crate::{
    engine::{self, Result},
    i18n::{current_locale, UiLocale},
    share_code::{
        new_rule_id,
        v2::positional::{
            items::{catalog_by_version, catalog_for_context, Catalog},
            wire::{put_uint, Reader},
        },
        v3::codec::{
            decode_builtin_sound, decode_frame, decode_rule_v3, encode_builtin_sound, encode_frame,
            encode_rule_v3, read_str, write_str, DecodedItemSets, ItemSetTableBuilder,
            SoundTableBuilder, MAX_RULES, MAX_SELECTED,
        },
        MAX_JSON,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub const PREFIX: &str = "POE2R1";

const BUNDLE_HAS_SOUND_TABLE: u8 = 1 << 0;
const BUNDLE_HAS_SOUND_META: u8 = 1 << 1;
const BUNDLE_HAS_EXT_TLV: u8 = 1 << 2;

const SOUND_META_HAS_FALLBACK: u8 = 1 << 0;
const SOUND_META_HAS_SHA256_PREFIX4: u8 = 1 << 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinSoundFallback {
    #[serde(rename = "type")]
    pub kind: String,
    pub id: u32,
    pub volume: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub positional: Option<bool>,
}

impl BuiltinSoundFallback {
    pub fn default_alert() -> Self {
        Self {
            kind: "builtin".into(),
            id: 6,
            volume: Value::from(300u64),
            positional: None,
        }
    }

    fn from_value(value: Value) -> Result<Self> {
        let obj = value.as_object().ok_or_else(err_invalid_rule_code)?;
        let id = obj
            .get("id")
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(err_invalid_rule_code)?;
        let volume = obj
            .get("volume")
            .cloned()
            .unwrap_or_else(|| Value::from(300u64));
        let positional = match obj.get("positional") {
            None => None,
            Some(&Value::Bool(b)) => Some(b),
            Some(_) => return Err(err_invalid_rule_code()),
        };
        Ok(Self {
            kind: "builtin".into(),
            id,
            volume,
            positional,
        })
    }

    fn to_map(&self) -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("type".into(), Value::String("builtin".into()));
        m.insert("id".into(), Value::from(self.id));
        m.insert("volume".into(), self.volume.clone());
        if let Some(pos) = self.positional {
            m.insert("positional".into(), Value::Bool(pos));
        }
        m
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchedStoreSound {
    pub file_name: String,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingRuleSound {
    pub file_name: String,
    pub fallback: BuiltinSoundFallback,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedRuleItem {
    pub rule: Value,
    pub matched_sound_in_store: Option<MatchedStoreSound>,
    pub missing_sound: Option<MissingRuleSound>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleCodeInspection {
    pub catalog_version: u32,
    pub game_version: String,
    pub ignored: usize,
    pub items: Vec<InspectedRuleItem>,
}

#[derive(Clone, Default)]
struct WireSoundMeta {
    fallback: Option<BuiltinSoundFallback>,
    sha256_prefix4: Option<[u8; 4]>,
}

/// Extracts all `POE2R1[0-9A-Za-z]+` tokens matching `(?:^|[^0-9A-Za-z])(POE2R1[0-9A-Za-z]+)`.
pub fn extract_tokens(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        if !bytes[i].is_ascii_alphanumeric() {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_alphanumeric() {
            i += 1;
        }
        let run = &text[start..i];
        if run.starts_with(PREFIX) && run.len() > PREFIX.len() {
            tokens.push(run);
        }
    }
    tokens
}

/// Encodes 1..=100 rules into a pure `POE2R1<base62>` rule code.
///
/// `sound_hashes` maps custom audio filenames (e.g. from `Scheme.sounds`) to their 64-char hex
/// SHA-256 so the receiving client can auto-match blobs already present in `<data_root>/sounds/`.
pub fn encode(
    rules: &[Value],
    league: Option<&str>,
    game_version: Option<&str>,
    sound_hashes: &BTreeMap<String, String>,
) -> Result<String> {
    if rules.is_empty() {
        return Err(err_empty_rules());
    }
    if rules.len() > MAX_RULES {
        return Err(err_too_many_rules());
    }

    let catalog = catalog_for_context(game_version, league)?;
    let validated_rules = validate_rules_against_catalog(rules, catalog, league)?;

    let mut item_sets = ItemSetTableBuilder::new();
    let mut rule_set_indices = Vec::with_capacity(validated_rules.len());
    let mut sounds = SoundTableBuilder::default();
    let mut custom_files = HashSet::new();

    for rule in &validated_rules {
        let r_obj = rule.as_object().ok_or_else(err_invalid_rule_code)?;
        let target = r_obj
            .get("target")
            .and_then(Value::as_object)
            .ok_or_else(err_invalid_rule_code)?;
        let set_idx = item_sets.register_value(target.get("itemIds"), MAX_SELECTED, catalog)?;
        rule_set_indices.push(set_idx);
        if !r_obj.contains_key("baselineEffectItemId") {
            let eff = r_obj.get("effects");
            sounds.register_effects(eff)?;
            if let Some(snd) = eff.and_then(|e| e.get("sound")).and_then(Value::as_object) {
                if snd.get("type").and_then(Value::as_str) == Some("custom") {
                    if let Some(fn_str) = snd.get("fileName").and_then(Value::as_str) {
                        custom_files.insert(fn_str.to_owned());
                    }
                }
            }
        }
    }

    let has_sound_table = !sounds.names.is_empty();
    let has_sound_meta = !custom_files.is_empty();
    let mut bundle_flags = 0u8;
    if has_sound_table {
        bundle_flags |= BUNDLE_HAS_SOUND_TABLE;
    }
    if has_sound_meta {
        bundle_flags |= BUNDLE_HAS_SOUND_META;
    }

    let mut body = Vec::with_capacity(128);
    body.push(bundle_flags);

    if has_sound_table {
        put_uint(&mut body, sounds.names.len());
        for name in &sounds.names {
            write_str(&mut body, name);
            if has_sound_meta {
                if custom_files.contains(name) {
                    let fb = BuiltinSoundFallback::default_alert();
                    let prefix4 = sound_hashes.get(name).and_then(|h| parse_hex_prefix4(h));
                    let mut mflags = SOUND_META_HAS_FALLBACK;
                    if prefix4.is_some() {
                        mflags |= SOUND_META_HAS_SHA256_PREFIX4;
                    }
                    body.push(mflags);
                    encode_builtin_sound(&mut body, &fb.to_map())?;
                    if let Some(p4) = prefix4 {
                        body.extend_from_slice(&p4);
                    }
                } else {
                    body.push(0);
                }
            }
        }
    }

    item_sets.write(&mut body, catalog)?;
    put_uint(&mut body, validated_rules.len());
    for (rule, &set_idx) in validated_rules.iter().zip(rule_set_indices.iter()) {
        let mut cleaned = rule.as_object().ok_or_else(err_invalid_rule_code)?.clone();
        cleaned.remove("id");
        cleaned.remove("followBaseline");
        if cleaned.get("continue") == Some(&Value::Bool(false)) {
            cleaned.remove("continue");
        }
        if cleaned.contains_key("baselineEffectItemId") {
            cleaned.remove("effects");
            cleaned.remove("effectPresetId");
        }
        encode_rule_v3(&mut body, &cleaned, set_idx, &sounds, catalog)?;
    }

    if body.len() > MAX_JSON {
        return Err(err_rules_too_large());
    }
    encode_frame(PREFIX, &body, catalog.version, true)
}

/// Decodes one or more `POE2R1` tokens from free text without target-scheme or store context.
pub fn decode(code: &str) -> Result<RuleCodeInspection> {
    inspect(
        code,
        None,
        None,
        &HashSet::new(),
        &BTreeMap::new(),
        &BTreeSet::new(),
    )
}

/// Extracts and inspects all `POE2R1<base62>` tokens in `code`, validating against the target
/// scheme's catalog (when `league` or `game_version` is given), assigning fresh 8-char Base62
/// rule IDs, and matching custom audio against `known_sounds` and `<data_root>/sounds/` blobs.
pub fn inspect(
    code: &str,
    league: Option<&str>,
    game_version: Option<&str>,
    known_sounds: &HashSet<String>,
    store_named_sounds: &BTreeMap<String, String>,
    store_blob_hashes: &BTreeSet<String>,
) -> Result<RuleCodeInspection> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return Err(err_no_rule_code_found());
    }

    let tokens = extract_tokens(trimmed);
    if tokens.is_empty() {
        if trimmed.contains("POE2F1") || trimmed.contains("POE2F2") || trimmed.contains("POE2F3") {
            return Err(err_is_scheme_share_code());
        }
        if trimmed.contains("POE2R") {
            return Err(err_unsupported_or_invalid_rule_code());
        }
        return Err(err_no_rule_code_found());
    }

    let target_catalog = if game_version.is_some() || league.is_some() {
        Some(catalog_for_context(game_version, league)?)
    } else {
        None
    };

    let mut resolved_catalog: Option<&'static Catalog> = target_catalog;
    let mut all_raw_rules: Vec<Value> = Vec::new();
    let mut sound_meta_by_name: HashMap<String, WireSoundMeta> = HashMap::new();
    let mut total_ignored = 0usize;

    for token in tokens {
        let payload = token
            .strip_prefix(PREFIX)
            .filter(|p| !p.is_empty())
            .ok_or_else(err_invalid_rule_code)?;
        let frame = decode_frame(payload, true)?;
        let token_catalog = catalog_by_version(Some(frame.catalog_version))?;

        if let Some(expected) = resolved_catalog {
            if token_catalog.version != expected.version {
                return Err(err_catalog_mismatch(
                    token_catalog.version,
                    &token_catalog.game_version,
                    expected.version,
                    &expected.game_version,
                ));
            }
        } else {
            resolved_catalog = Some(token_catalog);
        }

        let (mut rules, meta, body_ignored) = unpack_rule_bundle(&frame.body, token_catalog)?;
        if all_raw_rules.len() + rules.len() > MAX_RULES {
            return Err(err_too_many_rules());
        }
        total_ignored += frame.header_ignored + body_ignored;
        all_raw_rules.append(&mut rules);
        for (name, m) in meta {
            sound_meta_by_name.entry(name).or_insert(m);
        }
    }

    let catalog = resolved_catalog.ok_or_else(err_no_rule_code_found)?;
    let mut used_ids = HashSet::with_capacity(all_raw_rules.len());
    for rule in &mut all_raw_rules {
        let obj = rule.as_object_mut().ok_or_else(err_invalid_rule_code)?;
        obj.insert("id".into(), Value::String(new_rule_id(&mut used_ids)?));
    }

    let validated_rules = validate_rules_against_catalog(&all_raw_rules, catalog, league)?;

    let mut items = Vec::with_capacity(validated_rules.len());
    for rule in validated_rules {
        let custom_file = extract_custom_sound_filename(&rule);
        let (matched_sound_in_store, missing_sound) = match custom_file {
            None => (None, None),
            Some(file_name) if known_sounds.contains(&file_name) => (None, None),
            Some(file_name) => {
                let meta = sound_meta_by_name.get(&file_name);
                if let Some(sha256) = resolve_store_sound_hash(
                    &file_name,
                    meta.and_then(|m| m.sha256_prefix4),
                    store_named_sounds,
                    store_blob_hashes,
                ) {
                    (
                        Some(MatchedStoreSound { file_name, sha256 }),
                        None,
                    )
                } else {
                    let fallback = meta
                        .and_then(|m| m.fallback.clone())
                        .unwrap_or_else(BuiltinSoundFallback::default_alert);
                    (
                        None,
                        Some(MissingRuleSound {
                            file_name,
                            fallback,
                        }),
                    )
                }
            }
        };
        items.push(InspectedRuleItem {
            rule,
            matched_sound_in_store,
            missing_sound,
        });
    }

    Ok(RuleCodeInspection {
        catalog_version: catalog.version,
        game_version: catalog.game_version.clone(),
        ignored: total_ignored,
        items,
    })
}

fn unpack_rule_bundle(
    bytes: &[u8],
    catalog: &Catalog,
) -> Result<(Vec<Value>, HashMap<String, WireSoundMeta>, usize)> {
    if bytes.len() > MAX_JSON {
        return Err(err_invalid_rule_code());
    }
    let mut rd = Reader(bytes);
    let bflags = rd.take(1).map_err(|_| err_invalid_rule_code())?[0];
    if bflags >> 3 != 0 {
        return Err(err_newer_client_rule());
    }

    let has_sound_table = (bflags & BUNDLE_HAS_SOUND_TABLE) != 0;
    let has_sound_meta = (bflags & BUNDLE_HAS_SOUND_META) != 0;
    let has_ext_tlv = (bflags & BUNDLE_HAS_EXT_TLV) != 0;

    let mut sound_names = Vec::new();
    let mut sound_meta = HashMap::new();
    if has_sound_table {
        let count = rd.uint().map_err(|_| err_invalid_rule_code())?;
        if count == 0 || count > MAX_RULES {
            return Err(err_invalid_rule_code());
        }
        sound_names.reserve(count);
        for _ in 0..count {
            let name = read_str(&mut rd).map_err(|_| err_invalid_rule_code())?;
            if has_sound_meta {
                let mflags = rd.take(1).map_err(|_| err_invalid_rule_code())?[0];
                if mflags >> 2 != 0 {
                    return Err(err_newer_client_rule());
                }
                let fallback = if mflags & SOUND_META_HAS_FALLBACK != 0 {
                    let val = decode_builtin_sound(&mut rd).map_err(|_| err_invalid_rule_code())?;
                    Some(BuiltinSoundFallback::from_value(val)?)
                } else {
                    None
                };
                let sha256_prefix4 = if mflags & SOUND_META_HAS_SHA256_PREFIX4 != 0 {
                    let p = rd.take(4).map_err(|_| err_invalid_rule_code())?;
                    Some([p[0], p[1], p[2], p[3]])
                } else {
                    None
                };
                sound_meta.insert(
                    name.clone(),
                    WireSoundMeta {
                        fallback,
                        sha256_prefix4,
                    },
                );
            }
            sound_names.push(name);
        }
    } else if has_sound_meta {
        return Err(err_invalid_rule_code());
    }

    let mut item_sets = DecodedItemSets::read(&mut rd, catalog, MAX_RULES + 1, MAX_SELECTED)?;
    let rule_count = rd.uint().map_err(|_| err_invalid_rule_code())?;
    if rule_count == 0 || rule_count > MAX_RULES {
        return Err(err_invalid_rule_code());
    }
    let mut rules = Vec::with_capacity(rule_count);
    for _ in 0..rule_count {
        rules.push(decode_rule_v3(
            &mut rd,
            &mut item_sets,
            &sound_names,
            catalog,
            true,
        )?);
    }

    let mut ignored = 0usize;
    if has_ext_tlv {
        let tlv_count = rd.uint().map_err(|_| err_invalid_rule_code())?;
        if tlv_count > 64 {
            return Err(err_invalid_rule_code());
        }
        for _ in 0..tlv_count {
            let _tag = rd.uint().map_err(|_| err_invalid_rule_code())?;
            let _payload = rd.segment().map_err(|_| err_invalid_rule_code())?;
            ignored += 1;
        }
    }
    rd.finish().map_err(|_| err_invalid_rule_code())?;
    Ok((rules, sound_meta, ignored))
}

fn validate_rules_against_catalog(
    rules: &[Value],
    catalog: &Catalog,
    league: Option<&str>,
) -> Result<Vec<Value>> {
    let mut used = HashSet::with_capacity(rules.len());
    let mut prepared = Vec::with_capacity(rules.len());
    for rule in rules {
        let mut obj = rule
            .as_object()
            .ok_or_else(err_invalid_rule_code)?
            .clone();
        let valid_existing = obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| {
                !id.is_empty()
                    && id.len() <= 100
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            })
            .map(str::to_owned);
        let id = match valid_existing {
            Some(existing) if used.insert(existing.clone()) => existing,
            _ => new_rule_id(&mut used)?,
        };
        obj.insert("id".into(), Value::String(id));
        prepared.push(Value::Object(obj));
    }

    let effective_league = league
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
        .unwrap_or("Standard");

    let wrapper = json!({
        "schemaVersion": 3,
        "server": "international",
        "gameVersion": catalog.game_version,
        "league": effective_league,
        "originalLeague": effective_league,
        "strictness": 2,
        "style": "default",
        "locale": "cn",
        "rules": prepared,
        "skippedItemIds": [],
        "overlays": [],
        "editsEnabled": true,
    });

    let validated: Value = engine::call("validate", wrapper)?;
    validated
        .get("rules")
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(err_invalid_rule_code)
}

fn extract_custom_sound_filename(rule: &Value) -> Option<String> {
    let obj = rule.as_object()?;
    if obj.contains_key("baselineEffectItemId") {
        return None;
    }
    let sound = obj.get("effects")?.get("sound")?.as_object()?;
    if sound.get("type")?.as_str()? == "custom" {
        Some(sound.get("fileName")?.as_str()?.to_owned())
    } else {
        None
    }
}

fn resolve_store_sound_hash(
    file_name: &str,
    prefix4: Option<[u8; 4]>,
    store_named_sounds: &BTreeMap<String, String>,
    store_blob_hashes: &BTreeSet<String>,
) -> Option<String> {
    if let Some(p4) = prefix4 {
        let prefix_hex = format!("{:02x}{:02x}{:02x}{:02x}", p4[0], p4[1], p4[2], p4[3]);
        if let Some(named_hash) = store_named_sounds.get(file_name) {
            if named_hash.len() == 64
                && named_hash.starts_with(&prefix_hex)
                && store_blob_hashes.contains(named_hash)
            {
                return Some(named_hash.clone());
            }
        }
        let mut matching = store_blob_hashes
            .iter()
            .filter(|h| h.len() == 64 && h.starts_with(&prefix_hex));
        if let (Some(only), None) = (matching.next(), matching.next()) {
            return Some(only.clone());
        }
    }
    if let Some(named_hash) = store_named_sounds.get(file_name) {
        if named_hash.len() == 64 && store_blob_hashes.contains(named_hash) {
            return Some(named_hash.clone());
        }
    }
    None
}

fn parse_hex_prefix4(hex: &str) -> Option<[u8; 4]> {
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 4];
    for (i, slot) in out.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

// ---- Trilingual Localized Error Messages ----

fn err_empty_rules() -> String {
    match current_locale() {
        UiLocale::ZhCn => "请至少选择一条规则".into(),
        UiLocale::ZhTw => "請至少選擇一條規則".into(),
        UiLocale::EnUs => "Select at least one rule to export".into(),
    }
}

fn err_too_many_rules() -> String {
    match current_locale() {
        UiLocale::ZhCn => format!("单次最多导出或导入 {MAX_RULES} 条规则"),
        UiLocale::ZhTw => format!("單次最多匯出或匯入 {MAX_RULES} 條規則"),
        UiLocale::EnUs => format!("At most {MAX_RULES} rules can be exported or imported at once"),
    }
}

fn err_rules_too_large() -> String {
    match current_locale() {
        UiLocale::ZhCn => "规则内容过大，无法生成规则码".into(),
        UiLocale::ZhTw => "規則內容過大，無法產生規則碼".into(),
        UiLocale::EnUs => "Rules are too large to generate a rule code".into(),
    }
}

fn err_no_rule_code_found() -> String {
    match current_locale() {
        UiLocale::ZhCn => "未识别到有效的规则码（POE2R1）".into(),
        UiLocale::ZhTw => "未識別到有效的規則碼（POE2R1）".into(),
        UiLocale::EnUs => "No valid rule code (POE2R1) found".into(),
    }
}

fn err_is_scheme_share_code() -> String {
    match current_locale() {
        UiLocale::ZhCn => "这是完整方案分享码（POE2F），请在「过滤器方案 → 导入分享码」中导入".into(),
        UiLocale::ZhTw => "這是完整方案分享碼（POE2F），請在「過濾器方案 → 匯入分享碼」中匯入".into(),
        UiLocale::EnUs => {
            "This is a full scheme share code (POE2F); import it via Filter Schemes → Import Share Code".into()
        }
    }
}

fn err_unsupported_or_invalid_rule_code() -> String {
    match current_locale() {
        UiLocale::ZhCn => "不支持的规则码版本或格式无效".into(),
        UiLocale::ZhTw => "不支援的規則碼版本或格式無效".into(),
        UiLocale::EnUs => "Unsupported or invalid rule code".into(),
    }
}

fn err_invalid_rule_code() -> String {
    match current_locale() {
        UiLocale::ZhCn => "规则码内容无效或已损坏".into(),
        UiLocale::ZhTw => "規則碼內容無效或已損壞".into(),
        UiLocale::EnUs => "Rule code payload is invalid or corrupted".into(),
    }
}

fn err_newer_client_rule() -> String {
    match current_locale() {
        UiLocale::ZhCn => "规则码来自更新版本的客户端，请升级客户端".into(),
        UiLocale::ZhTw => "規則碼來自較新版本的用戶端，請升級用戶端".into(),
        UiLocale::EnUs => {
            "Rule code was created by a newer client; please update the application".into()
        }
    }
}

fn err_catalog_mismatch(
    code_cat: u32,
    code_ver: &str,
    target_cat: u32,
    target_ver: &str,
) -> String {
    match current_locale() {
        UiLocale::ZhCn => format!(
            "规则码来自第 {code_cat} 版物品目录（{code_ver}），当前方案使用第 {target_cat} 版（{target_ver}），无法跨版本导入"
        ),
        UiLocale::ZhTw => format!(
            "規則碼來自第 {code_cat} 版物品目錄（{code_ver}），目前方案使用第 {target_cat} 版（{target_ver}），無法跨版本匯入"
        ),
        UiLocale::EnUs => format!(
            "Rule code uses item catalog v{code_cat} ({code_ver}), while the current scheme uses v{target_cat} ({target_ver})"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_and_multi_rule_encode_extract_and_custom_sound_matching() {
        let hash = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
        let mut exporter_sounds = BTreeMap::new();
        exporter_sounds.insert("divine_drop.mp3".into(), hash.into());

        let rule_custom = json!({
            "id": "orig-1",
            "name": "神圣石定制提示",
            "enabled": true,
            "hidden": false,
            "continue": true,
            "target": {
                "itemIds": ["divine-orb", "mirror-of-kalandra"],
                "priceEnabled": false
            },
            "effects": {
                "beam": "Red",
                "icon": "0 Red Star",
                "font": {
                    "fontSize": 45,
                    "textColor": "255 0 0 255",
                    "borderColor": "255 0 0 255",
                    "backgroundColor": "255 255 255 255"
                },
                "sound": {
                    "type": "custom",
                    "fileName": "divine_drop.mp3"
                }
            }
        });
        let rule_base_follow = json!({
            "id": "orig-2",
            "name": "崇高石价格档",
            "enabled": true,
            "hidden": false,
            "baselineEffectItemId": "exalted-orb",
            "target": {
                "itemIds": ["exalted-orb", "chaos-orb"],
                "range": {
                    "min": { "amount": 1, "currency": "exalted" },
                    "max": { "amount": 1, "currency": "chaos" }
                }
            },
            "effects": {}
        });

        let code1 = encode(
            std::slice::from_ref(&rule_custom),
            Some("Conquerors of Wraeclast"),
            None,
            &exporter_sounds,
        )
        .unwrap();
        assert!(code1.starts_with("POE2R1"));
        assert!(code1.bytes().all(|b| b.is_ascii_alphanumeric()), "{code1}");

        let code2 = encode(
            std::slice::from_ref(&rule_base_follow),
            Some("Conquerors of Wraeclast"),
            None,
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(code2.starts_with("POE2R1"));

        // Case 1: Paste free text containing BOTH codes, with empty store -> missingSound populated!
        let pasted = format!("分享两条规则：【神圣】{code1} 以及价格档 {code2} 拿走！");
        assert_eq!(extract_tokens(&pasted), vec![code1.as_str(), code2.as_str()]);

        let inspected_missing = inspect(
            &pasted,
            Some("Conquerors of Wraeclast"),
            None,
            &HashSet::new(),
            &BTreeMap::new(),
            &BTreeSet::new(),
        )
        .unwrap();
        assert_eq!(inspected_missing.catalog_version, 2);
        assert_eq!(inspected_missing.items.len(), 2);
        assert_ne!(inspected_missing.items[0].rule["id"], json!("orig-1"));
        assert_eq!(inspected_missing.items[0].rule["continue"], json!(true));
        assert!(inspected_missing.items[0].matched_sound_in_store.is_none());
        let miss = inspected_missing.items[0].missing_sound.as_ref().unwrap();
        assert_eq!(miss.file_name, "divine_drop.mp3");
        assert_eq!(miss.fallback.id, 6);
        assert!(inspected_missing.items[1].missing_sound.is_none());

        // Case 2: Blob exists in local `<data_root>/sounds/<hash>` -> matchedSoundInStore populated!
        let mut blobs = BTreeSet::new();
        blobs.insert(hash.to_owned());
        let inspected_matched = inspect(
            &code1,
            Some("Conquerors of Wraeclast"),
            None,
            &HashSet::new(),
            &BTreeMap::new(),
            &blobs,
        )
        .unwrap();
        assert!(inspected_matched.items[0].missing_sound.is_none());
        assert_eq!(
            inspected_matched.items[0].matched_sound_in_store,
            Some(MatchedStoreSound {
                file_name: "divine_drop.mp3".into(),
                sha256: hash.into(),
            })
        );

        // Case 3: Filename already in draft knownSounds -> both matched & missing are None!
        let mut known = HashSet::new();
        known.insert("divine_drop.mp3".into());
        let inspected_known = inspect(
            &code1,
            Some("Conquerors of Wraeclast"),
            None,
            &known,
            &BTreeMap::new(),
            &blobs,
        )
        .unwrap();
        assert!(inspected_known.items[0].matched_sound_in_store.is_none());
        assert!(inspected_known.items[0].missing_sound.is_none());
    }

    #[test]
    fn detects_cross_prefix_scheme_share_code_and_catalog_version_mismatch() {
        let err = decode("POE2F3abc123").unwrap_err();
        assert!(err.contains("POE2F") && err.contains("分享码"), "{err}");

        let rule = json!({
            "name": "旧版规则",
            "enabled": true,
            "hidden": false,
            "target": { "itemIds": ["divine-orb"] },
            "effects": { "beam": "Red" }
        });
        let v1_code = encode(&[rule], None, Some("0.5.5"), &BTreeMap::new()).unwrap();
        let mismatch = inspect(
            &v1_code,
            None,
            Some("1.0.0"),
            &HashSet::new(),
            &BTreeMap::new(),
            &BTreeSet::new(),
        )
        .unwrap_err();
        assert!(mismatch.contains("0.5.5") && mismatch.contains("1.0.0"), "{mismatch}");
    }
}
