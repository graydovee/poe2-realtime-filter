//! Dispatch portable filter schemes by share-code prefix (`POE2F1`, `POE2F2`, `POE2F3`).

pub(crate) mod compression;
mod v1;
pub(crate) mod v2;
pub(crate) mod v3;

use crate::{
    engine::Result,
    i18n::{current_locale, UiLocale},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    io::{self, Write},
};
use uuid::Uuid;

// Byte limit for the uncompressed body and its expanded JSON representation.
pub(crate) const MAX_JSON: usize = 1024 * 1024;
pub(crate) const MAX_PAYLOAD: usize = MAX_JSON + 4096;
const MAX_HEADER: usize = 128;
const INVALID_HEADER: &str = "分享码协议头无效";
const UNSUPPORTED_VERSION: &str = "不支持的分享码版本";
const INFLATED_TOO_LARGE: &str = "分享码解压后过大";
pub(crate) const SHARE_TOO_LARGE: &str = "方案过大，无法生成分享码";

trait ShareDecoder {
    fn prefix(&self) -> &'static str;
    fn decode(&self, payload: Option<&str>) -> Result<DecodedShare>;
}

trait ShareEncoder: ShareDecoder {
    fn encode(&self, share: &Share) -> Result<String>;
}

const DOT_DECODERS: &[&dyn ShareDecoder] = &[&v1::Codec, &v2::Codec];
const EXPORT_CODEC: &dyn ShareEncoder = &v3::Codec;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Share {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub profile: Value,
}

#[derive(Debug)]
pub struct DecodedShare {
    pub share: Share,
    needs_rule_ids: bool,
    /// Records of the code that carry fields this client does not know. Their known fields
    /// were read; the rest was left out.
    pub ignored: usize,
}

impl DecodedShare {
    /// Materializes rule, overlay, and unified-sound entry IDs in memory for validation and import.
    pub fn into_import(mut self) -> Result<Share> {
        if self.needs_rule_ids {
            let mut used = HashSet::new();
            {
                let rules = self
                    .share
                    .profile
                    .get_mut("rules")
                    .and_then(Value::as_array_mut)
                    .ok_or("分享码缺少规则列表")?;
                for rule in rules {
                    let fields = rule.as_object_mut().ok_or("分享码中的规则无效")?;
                    fields.insert("id".into(), Value::String(new_rule_id(&mut used)?));
                }
            }
            let edits = self
                .share
                .profile
                .get_mut("overlays")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten();
            for edit in edits {
                let fields = edit.as_object_mut().ok_or("分享码中的修改无效")?;
                fields.insert("id".into(), Value::String(new_rule_id(&mut used)?));
            }
            if let Some(unified_entries) = self
                .share
                .profile
                .get_mut("unifiedSounds")
                .and_then(Value::as_object_mut)
                .and_then(|us| us.get_mut("entries"))
                .and_then(Value::as_array_mut)
            {
                for entry in unified_entries {
                    let fields = entry
                        .as_object_mut()
                        .ok_or("分享码中的统一音效条目无效")?;
                    fields.insert("id".into(), Value::String(new_rule_id(&mut used)?));
                }
            }
            check_json_size(&self.share, INFLATED_TOO_LARGE)?;
        }
        Ok(self.share)
    }
}

pub fn encode(share: &Share) -> Result<String> {
    EXPORT_CODEC.encode(share)
}

pub fn detect_format(code: &str) -> Option<&'static str> {
    let trimmed = code.trim();
    if trimmed.starts_with(v3::PREFIX) && trimmed.len() > v3::PREFIX.len() {
        return Some(v3::PREFIX);
    }
    match trimmed.split_once('.') {
        Some(("POE2F1", _)) => Some("POE2F1"),
        Some(("POE2F2", _)) => Some("POE2F2"),
        _ => None,
    }
}

pub fn decode(code: &str) -> Result<DecodedShare> {
    let code = code.trim();
    if code.starts_with("POE2R1") || (!code.starts_with("POE2F") && code.contains("POE2R1")) {
        return Err(err_is_rule_code());
    }
    if let Some(payload) = code.strip_prefix(v3::PREFIX) {
        return v3::Codec.decode((!payload.is_empty()).then_some(payload));
    }
    let (prefix, payload) = match code.split_once('.') {
        Some((prefix, payload)) => (prefix, Some(payload)),
        None => (code, None),
    };
    let decoder = DOT_DECODERS
        .iter()
        .find(|decoder| decoder.prefix() == prefix)
        .ok_or_else(err_unsupported_version)?;
    decoder.decode(payload)
}

pub(crate) fn new_rule_id(used: &mut HashSet<String>) -> Result<String> {
    // Match the editor's unambiguous, uniformly sampled eight-character alphabet.
    const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    for _ in 0..100 {
        let random = Uuid::new_v4();
        let id: String = random
            .as_bytes()
            .iter()
            .copied()
            .enumerate()
            .filter(|&(index, byte)| index != 6 && index != 8 && byte < 248)
            .take(8)
            .map(|(_, byte)| char::from(ALPHABET[usize::from(byte) % ALPHABET.len()]))
            .collect();
        if id.len() == 8 && used.insert(id.clone()) {
            return Ok(id);
        }
    }
    Err("无法生成不重复的规则 ID".into())
}

fn decode_base64(encoded: &str, max: usize) -> Result<Vec<u8>> {
    if encoded.len() > (max * 4).div_ceil(3) {
        return Err("分享码过大".into());
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| "分享码不是有效的 Base64URL")?;
    if decoded.len() > max {
        return Err("分享码过大".into());
    }
    Ok(decoded)
}

pub(crate) fn check_json_size(share: &Share, error: &str) -> Result<()> {
    struct Budget(usize);

    impl Write for Budget {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 = self
                .0
                .checked_sub(bytes.len())
                .ok_or_else(|| io::Error::other("share JSON exceeds size limit"))?;
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    serde_json::to_writer(Budget(MAX_JSON), share).map_err(|_| error.into())
}

pub(crate) fn validate_server(value: &Value) -> Result<()> {
    match value.as_str() {
        Some("international" | "tencent") => Ok(()),
        _ => Err("分享码的游戏服务器无效".into()),
    }
}

fn err_unsupported_version() -> String {
    match current_locale() {
        UiLocale::ZhCn => UNSUPPORTED_VERSION.into(),
        UiLocale::ZhTw => "不支援的分享碼版本".into(),
        UiLocale::EnUs => "Unsupported share code version".into(),
    }
}

fn err_is_rule_code() -> String {
    match current_locale() {
        UiLocale::ZhCn => "这是规则码（POE2R1），请在编辑器「自定义规则 → 导入规则码」中导入".into(),
        UiLocale::ZhTw => "這是規則碼（POE2R1），請在編輯器「自訂規則 → 匯入規則碼」中匯入".into(),
        UiLocale::EnUs => {
            "This is a rule code (POE2R1); import it via Custom Rules → Import Rule Code in the Editor".into()
        }
    }
}

#[cfg(any(test, feature = "test-helpers"))]
pub use v2::{measure_body_sections, measure_compression_candidates};
