//! Staged auto-update storage, minisign verification, and Windows startup installation.

use crate::{engine::Result, i18n};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::{OsStr, OsString},
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};
use tauri_plugin_updater::Update;

const UPDATES_DIR: &str = "updates";
const CLIENT_ID_FILE: &str = "client-id";
const MANIFEST_FILE: &str = "pending.json";
const EXE_FILE: &str = "pending-setup.exe";
const ZIP_FILE: &str = "pending-update.zip";
const MAX_STARTUP_ATTEMPTS: u32 = 2;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedUpdate {
    pub version: String,
    pub signature: String,
    pub sha256: String,
    pub file_name: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub attempts: u32,
}

fn updates_dir(root: &Path) -> PathBuf {
    root.join(UPDATES_DIR)
}

fn manifest_path(root: &Path) -> PathBuf {
    updates_dir(root).join(MANIFEST_FILE)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn is_zip(bytes: &[u8]) -> bool {
    bytes.starts_with(b"PK\x03\x04")
}

fn decode_base64_utf8(encoded: &str) -> Result<String> {
    let locale = i18n::current_locale();
    let raw = BASE64
        .decode(encoded.trim())
        .map_err(|error| i18n::err_update_base64(locale, &error.to_string()))?;
    String::from_utf8(raw).map_err(|error| i18n::err_update_utf8(locale, &error.to_string()))
}

pub fn verify_payload(bytes: &[u8], signature_b64: &str, pubkey_b64: &str) -> Result<()> {
    let locale = i18n::current_locale();
    let pubkey_text = decode_base64_utf8(pubkey_b64)?;
    let public_key = PublicKey::decode(&pubkey_text)
        .map_err(|error| i18n::err_update_pubkey(locale, &error.to_string()))?;
    let sig_text = decode_base64_utf8(signature_b64)?;
    let signature = Signature::decode(&sig_text)
        .map_err(|error| i18n::err_update_sig_decode(locale, &error.to_string()))?;
    public_key
        .verify(bytes, &signature, true)
        .map_err(|error| i18n::err_update_sig_verify(locale, &error.to_string()))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!(
        "tmp-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::write(&tmp, bytes).map_err(|e| format!("{}: {e}", tmp.display()))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("{}: {error}", path.display()));
    }
    Ok(())
}

pub fn clear_staged(root: &Path) {
    let dir = updates_dir(root);
    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
}

pub fn stage_update(root: &Path, offer: &Update, bytes: &[u8]) -> Result<StagedUpdate> {
    stage_payload(
        root,
        &offer.version,
        &offer.signature,
        offer.body.clone(),
        offer.date.map(|d| d.to_string()),
        bytes,
    )
}

fn stage_payload(
    root: &Path,
    version: &str,
    signature: &str,
    notes: Option<String>,
    published_at: Option<String>,
    bytes: &[u8],
) -> Result<StagedUpdate> {
    let dir = updates_dir(root);
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let file_name = if is_zip(bytes) { ZIP_FILE } else { EXE_FILE }.to_owned();
    let other = if file_name == ZIP_FILE {
        EXE_FILE
    } else {
        ZIP_FILE
    };
    let _ = fs::remove_file(dir.join(other));
    write_atomic(&dir.join(&file_name), bytes)?;
    let staged = StagedUpdate {
        version: version.to_owned(),
        signature: signature.to_owned(),
        sha256: sha256_hex(bytes),
        file_name,
        notes,
        published_at,
        attempts: 0,
    };
    let json = serde_json::to_vec_pretty(&staged).map_err(|e| e.to_string())?;
    write_atomic(&manifest_path(root), &json)?;
    Ok(staged)
}

fn is_newer_version(candidate: &str, current: &str) -> bool {
    match (Version::parse(candidate.trim()), Version::parse(current.trim())) {
        (Ok(next), Ok(now)) => next > now,
        _ => false,
    }
}

/// Loads and verifies a staged update package. Automatically cleans up obsolete or
/// corrupted/tampered files in `data/updates/`.
pub fn load_valid_staged(
    root: &Path,
    current_version: &str,
    pubkey_b64: &str,
) -> Option<(StagedUpdate, Vec<u8>)> {
    let manifest_file = manifest_path(root);
    if !manifest_file.exists() {
        return None;
    }
    let staged: StagedUpdate = match fs::read(&manifest_file)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
    {
        Some(staged) => staged,
        None => {
            clear_staged(root);
            return None;
        }
    };
    if !is_newer_version(&staged.version, current_version) {
        clear_staged(root);
        return None;
    }
    if staged.file_name != EXE_FILE && staged.file_name != ZIP_FILE {
        clear_staged(root);
        return None;
    }
    let payload_path = updates_dir(root).join(&staged.file_name);
    let bytes = match fs::read(&payload_path) {
        Ok(bytes) if !bytes.is_empty() => bytes,
        _ => {
            clear_staged(root);
            return None;
        }
    };
    if sha256_hex(&bytes) != staged.sha256 {
        clear_staged(root);
        return None;
    }
    if verify_payload(&bytes, &staged.signature, pubkey_b64).is_err() {
        clear_staged(root);
        return None;
    }
    Some((staged, bytes))
}

fn record_attempt(root: &Path, staged: &mut StagedUpdate) -> Result<()> {
    staged.attempts = staged.attempts.saturating_add(1);
    let json = serde_json::to_vec_pretty(staged).map_err(|e| e.to_string())?;
    write_atomic(&manifest_path(root), &json)
}

fn extract_installer_path(root: &Path, staged: &StagedUpdate, bytes: &[u8]) -> Result<PathBuf> {
    if staged.file_name == EXE_FILE && !is_zip(bytes) {
        return Ok(updates_dir(root).join(EXE_FILE));
    }
    let locale = i18n::current_locale();
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|error| i18n::err_update_unzip(locale, &error.to_string()))?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
        if entry.name().to_ascii_lowercase().ends_with(".exe") {
            let mut exe = Vec::new();
            entry.read_to_end(&mut exe).map_err(|e| e.to_string())?;
            let path = updates_dir(root).join(EXE_FILE);
            write_atomic(&path, &exe)?;
            return Ok(path);
        }
    }
    Err(i18n::err_update_no_exe(locale).into())
}

fn escape_nsis_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_owned();
    }
    if !arg.chars().any(|c| c.is_whitespace() || c == '"') {
        return arg.to_owned();
    }
    let escaped = arg.replace('"', "\\\"");
    format!("\"{escaped}\"")
}

fn build_nsis_parameters(current_args: &[String]) -> OsString {
    let mut parts: Vec<String> = vec!["/P".into(), "/UPDATE".into(), "/R".into()];
    if !current_args.is_empty() {
        parts.push("/ARGS".into());
        parts.extend(current_args.iter().map(|arg| escape_nsis_arg(arg)));
    }
    OsString::from(parts.join(" "))
}

#[cfg(windows)]
fn shell_execute_installer(installer_path: &Path, params: &OsStr) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::{
        w,
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOW},
    };

    let file: Vec<u16> = installer_path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let parameters: Vec<u16> = params.encode_wide().chain(std::iter::once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            w!("open"),
            file.as_ptr(),
            parameters.as_ptr(),
            std::ptr::null(),
            SW_SHOW,
        )
    };
    if result as isize <= 32 {
        return Err(i18n::err_update_shell_exec(
            i18n::current_locale(),
            result as isize,
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn shell_execute_installer(_installer_path: &Path, _params: &OsStr) -> Result<()> {
    Err(i18n::err_update_unsupported_platform(i18n::current_locale()).into())
}

/// Launches a verified staged installer with `/P /UPDATE /R` so NSIS updates in-place
/// and relaunches the new client.
pub fn launch_staged_installer(
    root: &Path,
    staged: &StagedUpdate,
    bytes: &[u8],
    current_args: &[String],
) -> Result<()> {
    let installer_path = extract_installer_path(root, staged, bytes)?;
    let params = build_nsis_parameters(current_args);
    shell_execute_installer(&installer_path, &params)
}

/// Checks for a verified staged update at startup. Returns `true` when the installer
/// was launched and the caller should immediately exit (`std::process::exit(0)`).
pub fn apply_staged_on_startup(
    root: &Path,
    current_version: &str,
    pubkey_b64: &str,
    auto_update: bool,
    current_args: &[String],
) -> bool {
    apply_staged_with_launcher(
        root,
        current_version,
        pubkey_b64,
        auto_update,
        current_args,
        |installer_path, params| shell_execute_installer(installer_path, params),
    )
}

fn apply_staged_with_launcher<F>(
    root: &Path,
    current_version: &str,
    pubkey_b64: &str,
    auto_update: bool,
    current_args: &[String],
    launcher: F,
) -> bool
where
    F: FnOnce(&Path, &OsStr) -> Result<()>,
{
    let Some((mut staged, bytes)) = load_valid_staged(root, current_version, pubkey_b64) else {
        return false;
    };
    if !auto_update || staged.attempts >= MAX_STARTUP_ATTEMPTS {
        return false;
    }
    if record_attempt(root, &mut staged).is_err() {
        return false;
    }
    let Ok(installer_path) = extract_installer_path(root, &staged, &bytes) else {
        return false;
    };
    let params = build_nsis_parameters(current_args);
    launcher(&installer_path, &params).is_ok()
}

pub fn updater_pubkey(config: &tauri::Config) -> Option<&str> {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|value| value.get("pubkey"))
        .and_then(serde_json::Value::as_str)
}

/// 读取或生成当前安装目录的持久化客户端 UUID（存放在 `data/client-id`）。
pub fn load_or_create_client_id(root: &Path) -> Result<String> {
    let path = root.join(CLIENT_ID_FILE);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(parsed) = uuid::Uuid::parse_str(raw.trim()) {
            return Ok(parsed.hyphenated().to_string());
        }
    }
    let generated = uuid::Uuid::new_v4().hyphenated().to_string();
    write_atomic(&path, generated.as_bytes())?;
    Ok(generated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const TEST_PUBKEY: &str =
        "untrusted comment: minisign public key E7620F1842B4E81F\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n";
    const TEST_VALID_SIG: &str = "untrusted comment: signature from minisign secret key\n\
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\n\
trusted comment: timestamp:1556193335\tfile:test\n\
y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==";

    fn valid_minisign_fixture() -> (String, String, Vec<u8>) {
        (
            BASE64.encode(TEST_PUBKEY),
            BASE64.encode(TEST_VALID_SIG),
            b"test".to_vec(),
        )
    }

    #[test]
    fn build_nsis_parameters_includes_passive_update_restart_and_args() {
        assert_eq!(build_nsis_parameters(&[]), OsString::from("/P /UPDATE /R"));
        assert_eq!(
            build_nsis_parameters(&["--tray".into(), "a b".into()]),
            OsString::from("/P /UPDATE /R /ARGS --tray \"a b\"")
        );
    }

    #[test]
    fn staged_update_verifies_applies_on_startup_respects_toggle_and_attempt_cap() {
        let temp = tempfile::tempdir().unwrap();
        let (pubkey_b64, sig_b64, payload) = valid_minisign_fixture();
        stage_payload(
            temp.path(),
            "0.7.3",
            &sig_b64,
            Some("修复分享码导入".into()),
            Some("2026-12-16".into()),
            &payload,
        )
        .unwrap();

        // Valid staged update loads cleanly.
        let (staged, bytes) = load_valid_staged(temp.path(), "0.7.2", &pubkey_b64).unwrap();
        assert_eq!(staged.version, "0.7.3");
        assert_eq!(staged.attempts, 0);
        assert_eq!(bytes, payload);

        // When auto_update is false, startup skips launching but keeps the valid staged file.
        let launched = RefCell::new(Vec::<(PathBuf, OsString)>::new());
        let applied = apply_staged_with_launcher(
            temp.path(),
            "0.7.2",
            &pubkey_b64,
            false,
            &["--tray".into()],
            |path, params| {
                launched.borrow_mut().push((path.to_path_buf(), params.to_os_string()));
                Ok(())
            },
        );
        assert!(!applied);
        assert!(launched.borrow().is_empty());
        assert!(load_valid_staged(temp.path(), "0.7.2", &pubkey_b64).is_some());

        // When auto_update is true, startup launches with /P /UPDATE /R /ARGS --tray and increments attempts.
        for expected_attempt in 1..=MAX_STARTUP_ATTEMPTS {
            let applied = apply_staged_with_launcher(
                temp.path(),
                "0.7.2",
                &pubkey_b64,
                true,
                &["--tray".into()],
                |path, params| {
                    launched.borrow_mut().push((path.to_path_buf(), params.to_os_string()));
                    Ok(())
                },
            );
            assert!(applied);
            let (after, _) = load_valid_staged(temp.path(), "0.7.2", &pubkey_b64).unwrap();
            assert_eq!(after.attempts, expected_attempt);
        }
        assert_eq!(launched.borrow().len(), MAX_STARTUP_ATTEMPTS as usize);
        assert_eq!(
            launched.borrow()[0].1,
            OsString::from("/P /UPDATE /R /ARGS --tray")
        );

        // After MAX_STARTUP_ATTEMPTS, startup refuses to auto-launch again (prevents restart loops).
        let applied_again = apply_staged_with_launcher(
            temp.path(),
            "0.7.2",
            &pubkey_b64,
            true,
            &[],
            |_, _| Ok(()),
        );
        assert!(!applied_again);
    }

    #[test]
    fn obsolete_or_tampered_staged_update_is_cleaned_up() {
        let temp = tempfile::tempdir().unwrap();
        let (pubkey_b64, sig_b64, payload) = valid_minisign_fixture();

        // Already upgraded to 0.7.3 -> cleaned up immediately on startup.
        stage_payload(temp.path(), "0.7.3", &sig_b64, None, None, &payload).unwrap();
        assert!(updates_dir(temp.path()).exists());
        assert!(load_valid_staged(temp.path(), "0.7.3", &pubkey_b64).is_none());
        assert!(!updates_dir(temp.path()).exists());

        // Tampered payload bytes -> rejected by sha256/signature and cleaned up.
        stage_payload(temp.path(), "0.7.3", &sig_b64, None, None, &payload).unwrap();
        fs::write(updates_dir(temp.path()).join(EXE_FILE), b"tampered").unwrap();
        assert!(load_valid_staged(temp.path(), "0.7.2", &pubkey_b64).is_none());
        assert!(!updates_dir(temp.path()).exists());

        // Valid sha256 on tampered bytes but bad minisign signature -> rejected and cleaned up.
        stage_payload(temp.path(), "0.7.3", &sig_b64, None, None, b"tampered").unwrap();
        assert!(load_valid_staged(temp.path(), "0.7.2", &pubkey_b64).is_none());
        assert!(!updates_dir(temp.path()).exists());
    }

    #[test]
    fn client_id_is_persisted_and_recovers_from_invalid_content() {
        let temp = tempfile::tempdir().unwrap();
        let first = load_or_create_client_id(temp.path()).unwrap();
        assert!(uuid::Uuid::parse_str(&first).is_ok());

        // 再次读取返回相同的持久化 UUID
        let second = load_or_create_client_id(temp.path()).unwrap();
        assert_eq!(first, second);

        // 文件内容损坏时自动重新生成合法 UUID
        fs::write(temp.path().join(CLIENT_ID_FILE), b"not-a-uuid").unwrap();
        let recovered = load_or_create_client_id(temp.path()).unwrap();
        assert!(uuid::Uuid::parse_str(&recovered).is_ok());
        assert_ne!(first, recovered);
        assert_eq!(recovered, load_or_create_client_id(temp.path()).unwrap());
    }
}
