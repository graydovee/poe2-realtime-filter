use crate::engine::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

pub const AUDIO_MAX: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Server {
    #[default]
    International,
    Tencent,
}

impl Server {
    pub const ALL: [Self; 2] = [Self::International, Self::Tencent];

    pub fn from_profile(profile: &Value) -> Self {
        if profile["server"] == "tencent" {
            Self::Tencent
        } else {
            Self::International
        }
    }
}

pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn write_file(path: &Path, data: &[u8], replace: bool) -> Result<()> {
    let parent = path.parent().ok_or("无效文件路径")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    file.write_all(data)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    let result = if replace {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    };
    result
        .map(|_| ())
        .map_err(|e| format!("{}: {}", path.display(), e.error))
}

pub fn display_directory(path: &Path) -> String {
    let text = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(network) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{network}");
        }
        if let Some(local) = text.strip_prefix(r"\\?\") {
            if local.as_bytes().get(1) == Some(&b':') {
                return local.to_owned();
            }
        }
    }
    text.into_owned()
}

pub fn valid_windows_name(name: &str) -> bool {
    !name.is_empty()
        && !name.ends_with('.')
        && !name.ends_with(' ')
        && !name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !matches!(
            name.split('.')
                .next()
                .unwrap_or_default()
                .trim_end()
                .to_ascii_uppercase()
                .as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM0"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT0"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
                | "COM¹"
                | "COM²"
                | "COM³"
                | "LPT¹"
                | "LPT²"
                | "LPT³"
        )
}

pub fn scheme_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.encode_utf16().count() > 80 || !valid_windows_name(name) {
        return Err(crate::i18n::err_scheme_name_invalid(crate::i18n::current_locale()).into());
    }
    Ok(name.to_owned())
}

/// One line of free text: runs of whitespace, including line breaks, become single spaces.
pub fn scheme_description(raw: &str) -> Result<String> {
    let description = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if description.chars().count() > 200 || description.chars().any(char::is_control) {
        return Err(crate::i18n::err_scheme_desc_invalid(crate::i18n::current_locale()).into());
    }
    Ok(description)
}

pub fn valid_audio(name: &str) -> bool {
    valid_windows_name(name)
        && name.len() <= 150
        && name.rsplit_once('.').is_some_and(|(stem, ext)| {
            !stem.is_empty() && matches!(ext.to_ascii_lowercase().as_str(), "ogg" | "wav" | "mp3")
        })
}
