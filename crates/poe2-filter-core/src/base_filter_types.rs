use crate::{common::valid_windows_name, engine::Result};
use serde::{Deserialize, Serialize};
use std::path::{Component, Path};

pub const MAX_FILTER: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SubscriptionSource {
    Online,
    WeGame,
}

impl SubscriptionSource {
    pub fn cache_directory(self) -> &'static str {
        match self {
            Self::Online => "OnlineFilters",
            Self::WeGame => "WeGameFilters",
        }
    }
}

/// Where a base filter came from. It rides along in scheme packages for matching and for
/// display; it never names a path on this machine.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum BaseOrigin {
    Local {},
    Subscribed { source: SubscriptionSource },
    Downloaded { source: String, version: String },
    Imported {},
}

pub fn audio_name(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "mp3" | "ogg" | "wav"))
}

/// Accepts filter text from a file or from a scheme package.
pub fn filter_text(bytes: &[u8], display: &str) -> Result<String> {
    let text = String::from_utf8(bytes.to_vec())
        .map_err(|_| format!("基础过滤器「{display}」不是 UTF-8 文本"))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    if text.lines().any(|line| {
        let line = line.trim().to_ascii_lowercase();
        line.starts_with("# poe2-filter generated overlay")
            || line.starts_with("# poe2-realtime-filter generated")
            || line.starts_with("# poe2 realtime filter generated")
            || line.starts_with("show # poe2-filter rule:")
            || line.starts_with("hide # poe2-filter rule:")
    }) {
        return Err(
            crate::i18n::err_cannot_use_generated_as_base(crate::i18n::current_locale()).into(),
        );
    }
    if !text.lines().any(|line| {
        matches!(
            line.split_whitespace().next(),
            Some("Show" | "Hide" | "Minimal" | "Import")
        )
    }) {
        return Err(format!("基础过滤器「{display}」没有可识别的规则"));
    }
    Ok(text.to_owned())
}

pub fn safe_relative(path: &Path) -> bool {
    let mut components = path.components().peekable();
    components.peek().is_some()
        && components.all(|component| match component {
            Component::Normal(name) => name.to_str().is_some_and(valid_windows_name),
            _ => false,
        })
}

pub fn valid_base_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
