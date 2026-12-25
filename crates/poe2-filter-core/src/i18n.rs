//! Static trilingual localization (`zh-CN` / `zh-TW` / `en-US`) for the Rust desktop backend.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum UiLocale {
    #[default]
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "zh-TW")]
    ZhTw,
    #[serde(rename = "en-US")]
    EnUs,
}

impl UiLocale {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ZhCn => "zh-CN",
            Self::ZhTw => "zh-TW",
            Self::EnUs => "en-US",
        }
    }

    pub const fn catalog_locale(self) -> &'static str {
        match self {
            Self::ZhCn => "cn",
            Self::ZhTw => "tw",
            Self::EnUs => "us",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        let normalized = s.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "zh-tw" | "zh_tw" | "zh-hk" | "zh_hk" | "zh-hant" | "tw" => Self::ZhTw,
            "en" | "en-us" | "en_us" | "en-gb" | "us" => Self::EnUs,
            _ => Self::ZhCn,
        }
    }

    const fn to_u8(self) -> u8 {
        match self {
            Self::ZhCn => 0,
            Self::ZhTw => 1,
            Self::EnUs => 2,
        }
    }

    const fn from_u8(value: u8) -> Self {
        match value {
            1 => Self::ZhTw,
            2 => Self::EnUs,
            _ => Self::ZhCn,
        }
    }
}

static CURRENT_LOCALE: AtomicU8 = AtomicU8::new(0);

pub fn current_locale() -> UiLocale {
    UiLocale::from_u8(CURRENT_LOCALE.load(Ordering::Relaxed))
}

pub fn set_current_locale(locale: UiLocale) {
    CURRENT_LOCALE.store(locale.to_u8(), Ordering::Relaxed);
}

// ---- System tray & native dialogs ----

pub fn tray_open(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "打开过滤器编辑器",
        UiLocale::ZhTw => "開啟過濾器編輯器",
        UiLocale::EnUs => "Open Filter Editor",
    }
}

pub fn tray_exit(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "退出",
        UiLocale::ZhTw => "結束",
        UiLocale::EnUs => "Quit",
    }
}

pub fn dialog_pick_filter_dir(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "选择游戏过滤器目录",
        UiLocale::ZhTw => "選擇遊戲過濾器目錄",
        UiLocale::EnUs => "Select Game Filter Directory",
    }
}

pub fn dialog_pick_base_filter(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "选择基础过滤器",
        UiLocale::ZhTw => "選擇基礎過濾器",
        UiLocale::EnUs => "Select Base Filter",
    }
}

pub fn dialog_poe2_filter_ext(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "PoE2 过滤器",
        UiLocale::ZhTw => "PoE2 過濾器",
        UiLocale::EnUs => "PoE2 Filter",
    }
}

pub fn dialog_scheme_package_ext(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "方案包",
        UiLocale::ZhTw => "方案包",
        UiLocale::EnUs => "Scheme Package",
    }
}

pub fn dialog_pick_scheme_package(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "选择方案包",
        UiLocale::ZhTw => "選擇方案包",
        UiLocale::EnUs => "Select Scheme Package",
    }
}

pub fn dialog_sound_pack_ext(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn | UiLocale::ZhTw => "音效包",
        UiLocale::EnUs => "Sound Pack",
    }
}

pub fn dialog_pick_sound_pack(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "选择音效包",
        UiLocale::ZhTw => "選擇音效包",
        UiLocale::EnUs => "Select Sound Pack",
    }
}

pub fn dialog_all_files(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "所有文件",
        UiLocale::ZhTw => "所有檔案",
        UiLocale::EnUs => "All Files",
    }
}

pub fn dialog_startup_data_error(locale: UiLocale, reason: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("无法写入安装目录的数据。\n{reason}"),
        UiLocale::ZhTw => format!("無法寫入安裝目錄的資料。\n{reason}"),
        UiLocale::EnUs => format!("Unable to write data to the installation directory.\n{reason}"),
    }
}

pub fn dialog_startup_window_error(locale: UiLocale, dir: &str, reason: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("无法启动客户端。\n{dir}\n{reason}"),
        UiLocale::ZhTw => format!("無法啟動用戶端。\n{dir}\n{reason}"),
        UiLocale::EnUs => format!("Unable to start the application.\n{dir}\n{reason}"),
    }
}

// ---- Default names & filenames ----

pub fn duplicate_name(locale: UiLocale, base: &str, number: Option<u32>) -> String {
    match (locale, number) {
        (UiLocale::ZhCn | UiLocale::ZhTw, None) => format!("{base} 副本"),
        (UiLocale::ZhCn | UiLocale::ZhTw, Some(n)) => format!("{base} 副本 {n}"),
        (UiLocale::EnUs, None) => format!("{base} Copy"),
        (UiLocale::EnUs, Some(n)) => format!("{base} Copy {n}"),
    }
}

pub fn package_zip_name(
    locale: UiLocale,
    title: Option<&str>,
    single_scheme: Option<&str>,
) -> String {
    match locale {
        UiLocale::ZhCn | UiLocale::ZhTw => match (title, single_scheme) {
            (Some(title), _) => format!("{title} 方案包.zip"),
            (None, Some(only)) => format!("{only} 方案包.zip"),
            (None, None) => "方案包.zip".into(),
        },
        UiLocale::EnUs => match (title, single_scheme) {
            (Some(title), _) => format!("{title} Package.zip"),
            (None, Some(only)) => format!("{only} Package.zip"),
            (None, None) => "Scheme Package.zip".into(),
        },
    }
}

pub fn sound_pack_zip_name(
    locale: UiLocale,
    title: Option<&str>,
    scheme_name: Option<&str>,
) -> String {
    match locale {
        UiLocale::ZhCn | UiLocale::ZhTw => match (title, scheme_name) {
            (Some(title), _) => format!("{title}.zip"),
            (None, Some(scheme)) if !scheme.trim().is_empty() => format!("{scheme} 音效包.zip"),
            _ => "音效包.zip".into(),
        },
        UiLocale::EnUs => match (title, scheme_name) {
            (Some(title), _) => format!("{title}.zip"),
            (None, Some(scheme)) if !scheme.trim().is_empty() => format!("{scheme} Sound Pack.zip"),
            _ => "Sound Pack.zip".into(),
        },
    }
}

pub fn err_zip_is_sound_pack(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "这个压缩包是音效包，请在编辑器的「自定义音效 → 导入音效包」中导入",
        UiLocale::ZhTw => "這個壓縮包是音效包，請在編輯器的「自訂音效 → 匯入音效包」中匯入",
        UiLocale::EnUs => "This archive is a Sound Pack; import it from \"Custom Sounds → Import Sound Pack\" in the Editor",
    }
}

pub fn err_zip_is_scheme_package(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "这个压缩包是方案包，请在「过滤器方案 → 导入方案包」中导入",
        UiLocale::ZhTw => "這個壓縮包是方案包，請在「過濾器方案 → 匯入方案包」中匯入",
        UiLocale::EnUs => "This archive is a Scheme Package; import it from \"Filter Schemes → Import Package\"",
    }
}

pub fn untitled_scheme(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn | UiLocale::ZhTw => "未命名方案",
        UiLocale::EnUs => "Untitled Scheme",
    }
}

pub fn untitled_rule(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "未命名规则",
        UiLocale::ZhTw => "未命名規則",
        UiLocale::EnUs => "Untitled Rule",
    }
}

pub fn new_chat_title(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "新对话",
        UiLocale::ZhTw => "新對話",
        UiLocale::EnUs => "New Chat",
    }
}

pub fn is_default_chat_title(title: &str) -> bool {
    let trimmed = title.trim();
    trimmed.is_empty() || matches!(trimmed, "新对话" | "新對話" | "New Chat")
}

// ---- Base filter source labels & errors ----

pub fn source_local(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "本地文件",
        UiLocale::ZhTw => "本地檔案",
        UiLocale::EnUs => "Local File",
    }
}

pub fn source_online(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "国际服订阅",
        UiLocale::ZhTw => "國際服訂閱",
        UiLocale::EnUs => "Global Subscription",
    }
}

pub fn source_wegame(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "WeGame 订阅",
        UiLocale::ZhTw => "WeGame 訂閱",
        UiLocale::EnUs => "WeGame Subscription",
    }
}

pub fn source_imported(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "方案包导入的副本",
        UiLocale::ZhTw => "方案包匯入的副本",
        UiLocale::EnUs => "Imported from Package",
    }
}

pub fn download_cancelled(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "已取消下载",
        UiLocale::ZhTw => "已取消下載",
        UiLocale::EnUs => "Download cancelled",
    }
}

pub fn err_not_regular_file(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "路径不是普通文件",
        UiLocale::ZhTw => "路徑不是普通檔案",
        UiLocale::EnUs => "Path is not a regular file",
    }
}

pub fn err_file_too_large(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "文件超过大小限制",
        UiLocale::ZhTw => "檔案超過大小限制",
        UiLocale::EnUs => "File exceeds size limit",
    }
}

pub fn err_pick_filter_file(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "请选择 .filter 文件",
        UiLocale::ZhTw => "請選擇 .filter 檔案",
        UiLocale::EnUs => "Please select a .filter file",
    }
}

pub fn err_cannot_use_generated_as_base(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "不能将 PoE2 Realtime Filter 生成的文件用作基础过滤器",
        UiLocale::ZhTw => "不能將 PoE2 Realtime Filter 產生的檔案用作基礎過濾器",
        UiLocale::EnUs => "Cannot use a file generated by PoE2 Realtime Filter as a base filter",
    }
}

// ---- Scheme status strings ----

pub fn status_base_update_failed(locale: UiLocale, reason: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("基础过滤器更新失败，沿用当前版本 · {reason}"),
        UiLocale::ZhTw => format!("基礎過濾器更新失敗，沿用目前版本 · {reason}"),
        UiLocale::EnUs => format!("Base filter update failed; keeping current version · {reason}"),
    }
}

pub fn status_refresh_failed_kept(locale: UiLocale, reason: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("刷新失败，已保留过滤器 · {reason}"),
        UiLocale::ZhTw => format!("重新整理失敗，已保留過濾器 · {reason}"),
        UiLocale::EnUs => format!("Refresh failed; existing filter kept · {reason}"),
    }
}

pub fn status_save_regen_failed(locale: UiLocale, reason: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("已保存，重新生成失败，游戏继续使用上一次的过滤器 · {reason}"),
        UiLocale::ZhTw => format!("已儲存，重新產生失敗，遊戲繼續使用上一次的過濾器 · {reason}"),
        UiLocale::EnUs => {
            format!("Saved, but regeneration failed; game keeps previous filter · {reason}")
        }
    }
}

pub fn status_original_filter_missing(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "原过滤器已不存在，请重新安装",
        UiLocale::ZhTw => "原過濾器已不存在，請重新安裝",
        UiLocale::EnUs => "Original filter file no longer exists; please reinstall",
    }
}

pub fn status_base_updated(locale: UiLocale, version: &str, inner: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("基础过滤器已更新至 {version} · {inner}"),
        UiLocale::ZhTw => format!("基礎過濾器已更新至 {version} · {inner}"),
        UiLocale::EnUs => format!("Base filter updated to {version} · {inner}"),
    }
}

pub fn status_base_ready(locale: UiLocale, version: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("基础过滤器已就绪 · {version}"),
        UiLocale::ZhTw => format!("基礎過濾器已就緒 · {version}"),
        UiLocale::EnUs => format!("Base filter ready · {version}"),
    }
}

pub fn status_installed_without_market(locale: UiLocale, reason: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("已按普通规则安装（价格规则暂未生效）· {reason}"),
        UiLocale::ZhTw => format!("已按普通規則安裝（價格規則暫未生效）· {reason}"),
        UiLocale::EnUs => {
            format!("Installed with standard rules (price rules pending) · {reason}")
        }
    }
}

pub fn status_scheme_updated_regen(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "方案已更新，请重新生成",
        UiLocale::ZhTw => "方案已更新，請重新產生",
        UiLocale::EnUs => "Scheme updated; please regenerate",
    }
}

// ---- Updater errors ----

pub fn err_update_check(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("无法检查客户端更新 · {error}"),
        UiLocale::ZhTw => format!("無法檢查用戶端更新 · {error}"),
        UiLocale::EnUs => format!("Failed to check for updates · {error}"),
    }
}

pub fn err_update_none_to_download(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "没有可下载的更新",
        UiLocale::ZhTw => "沒有可下載的更新",
        UiLocale::EnUs => "No update available to download",
    }
}

pub fn err_update_download_or_sig(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("下载或签名校验失败 · {error}"),
        UiLocale::ZhTw => format!("下載或簽章驗證失敗 · {error}"),
        UiLocale::EnUs => format!("Download or signature verification failed · {error}"),
    }
}

pub fn err_update_none_to_install(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "没有待安装的版本",
        UiLocale::ZhTw => "沒有待安裝的版本",
        UiLocale::EnUs => "No update ready to install",
    }
}

pub fn err_update_download_first(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "请先下载并校验更新",
        UiLocale::ZhTw => "請先下載並驗證更新",
        UiLocale::EnUs => "Please download and verify the update first",
    }
}

pub fn err_update_launch_failed(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("无法启动安装程序 · {error}"),
        UiLocale::ZhTw => format!("無法啟動安裝程式 · {error}"),
        UiLocale::EnUs => format!("Failed to launch installer · {error}"),
    }
}

pub fn err_update_base64(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("Base64 解码失败：{error}"),
        UiLocale::ZhTw => format!("Base64 解碼失敗：{error}"),
        UiLocale::EnUs => format!("Base64 decode failed: {error}"),
    }
}

pub fn err_update_utf8(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("UTF-8 解码失败：{error}"),
        UiLocale::ZhTw => format!("UTF-8 解碼失敗：{error}"),
        UiLocale::EnUs => format!("UTF-8 decode failed: {error}"),
    }
}

pub fn err_update_pubkey(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("无效的更新公钥：{error}"),
        UiLocale::ZhTw => format!("無效的更新公鑰：{error}"),
        UiLocale::EnUs => format!("Invalid update public key: {error}"),
    }
}

pub fn err_update_sig_decode(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("无效的更新签名：{error}"),
        UiLocale::ZhTw => format!("無效的更新簽章：{error}"),
        UiLocale::EnUs => format!("Invalid update signature: {error}"),
    }
}

pub fn err_update_sig_verify(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("更新包签名校验失败：{error}"),
        UiLocale::ZhTw => format!("更新包簽章驗證失敗：{error}"),
        UiLocale::EnUs => format!("Update signature verification failed: {error}"),
    }
}

pub fn err_update_unzip(locale: UiLocale, error: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("无法解压更新包：{error}"),
        UiLocale::ZhTw => format!("無法解壓更新包：{error}"),
        UiLocale::EnUs => format!("Failed to extract update archive: {error}"),
    }
}

pub fn err_update_no_exe(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "更新压缩包中未找到安装程序",
        UiLocale::ZhTw => "更新壓縮包中未找到安裝程式",
        UiLocale::EnUs => "Installer executable not found in update archive",
    }
}

pub fn err_update_shell_exec(locale: UiLocale, code: isize) -> String {
    match locale {
        UiLocale::ZhCn => format!("无法启动安装程序（ShellExecuteW={code}）"),
        UiLocale::ZhTw => format!("無法啟動安裝程式（ShellExecuteW={code}）"),
        UiLocale::EnUs => format!("Failed to launch installer (ShellExecuteW={code})"),
    }
}

pub fn err_update_unsupported_platform(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "当前平台不支持 Windows NSIS 自动安装",
        UiLocale::ZhTw => "目前平台不支援 Windows NSIS 自動安裝",
        UiLocale::EnUs => "Windows NSIS auto-install is not supported on this platform",
    }
}

// ---- General backend / store / market / autostart / saved conditions errors ----

pub fn err_invalid_league(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "无效赛季",
        UiLocale::ZhTw => "無效賽季",
        UiLocale::EnUs => "Invalid league",
    }
}

pub fn err_no_league_yet(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "暂未获取到赛季",
        UiLocale::ZhTw => "暫未取得賽季",
        UiLocale::EnUs => "No league available yet",
    }
}

pub fn err_interval_range(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "刷新间隔应在 1–1440 分钟之间",
        UiLocale::ZhTw => "重新整理間隔應在 1–1440 分鐘之間",
        UiLocale::EnUs => "Refresh interval must be between 1 and 1440 minutes",
    }
}

pub fn err_trade_link_only(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "只能打开集市的链接",
        UiLocale::ZhTw => "只能開啟市集的連結",
        UiLocale::EnUs => "Only official trade site links can be opened",
    }
}

pub fn err_invalid_link(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "链接地址无效",
        UiLocale::ZhTw => "連結網址無效",
        UiLocale::EnUs => "Invalid URL",
    }
}

pub fn err_ai_link_only(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "只能打开集市和 PoE2 资料站的链接",
        UiLocale::ZhTw => "只能開啟市集和 PoE2 資料站的連結",
        UiLocale::EnUs => "Only trade site and PoE2 reference site links can be opened",
    }
}

pub fn err_pick_zip_filename(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "请选择 .zip 文件名",
        UiLocale::ZhTw => "請選擇 .zip 檔案名稱",
        UiLocale::EnUs => "Please choose a .zip filename",
    }
}

pub fn err_share_server_mismatch(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "分享码与目标服务器不一致",
        UiLocale::ZhTw => "分享碼與目標伺服器不一致",
        UiLocale::EnUs => "Share code does not match the target server",
    }
}

pub fn err_scheme_name_invalid(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "方案名需要 1–80 个字符，且能用作 Windows 文件名",
        UiLocale::ZhTw => "方案名稱需要 1–80 個字元，且能用作 Windows 檔案名稱",
        UiLocale::EnUs => "Scheme name must be 1–80 characters and a valid Windows filename",
    }
}

pub fn err_scheme_desc_invalid(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "描述最多 200 个字符，且不含控制字符",
        UiLocale::ZhTw => "描述最多 200 個字元，且不含控制字元",
        UiLocale::EnUs => "Description must be at most 200 characters with no control characters",
    }
}

pub fn err_scheme_not_found(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "方案不存在",
        UiLocale::ZhTw => "方案不存在",
        UiLocale::EnUs => "Scheme not found",
    }
}

pub fn err_scheme_duplicate_name(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "已有同名方案，请选择其他名称",
        UiLocale::ZhTw => "已有同名方案，請選擇其他名稱",
        UiLocale::EnUs => "A scheme with this name already exists; please choose another name",
    }
}

pub fn err_game_dir_conflict(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "游戏目录已有同名过滤器，请改用其他方案名",
        UiLocale::ZhTw => "遊戲目錄已有同名過濾器，請改用其他方案名稱",
        UiLocale::EnUs => "A filter with the same name already exists in the game directory",
    }
}

pub fn err_safety_check_failed(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "规则未通过安全检查，请先查看预览报告",
        UiLocale::ZhTw => "規則未通過安全檢查，請先檢視預覽報告",
        UiLocale::EnUs => "Rules failed safety checks; please inspect the preview report first",
    }
}

pub fn err_external_modified(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "游戏目录中的过滤器已被外部修改，已保留该文件",
        UiLocale::ZhTw => "遊戲目錄中的過濾器已被外部修改，已保留該檔案",
        UiLocale::EnUs => "Filter file in the game directory was modified externally and kept",
    }
}

pub fn err_dir_not_abs(locale: UiLocale, path: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("请选择已存在的绝对目录: {path}"),
        UiLocale::ZhTw => format!("請選擇已存在的絕對目錄: {path}"),
        UiLocale::EnUs => format!("Please select an existing absolute directory: {path}"),
    }
}

pub fn err_dir_not_writable(locale: UiLocale, path: &str, err: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("目录不可写 {path}: {err}"),
        UiLocale::ZhTw => format!("目錄無法寫入 {path}: {err}"),
        UiLocale::EnUs => format!("Directory is not writable {path}: {err}"),
    }
}

pub fn err_saved_cond_duplicate(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "已经有同名的常用条件",
        UiLocale::ZhTw => "已經有同名的常用條件",
        UiLocale::EnUs => "A saved condition with this name already exists",
    }
}

pub fn err_saved_cond_name_len(locale: UiLocale, max: usize) -> String {
    match locale {
        UiLocale::ZhCn => format!("名字需要 1–{max} 个字符"),
        UiLocale::ZhTw => format!("名稱需要 1–{max} 個字元"),
        UiLocale::EnUs => format!("Name must be 1–{max} characters"),
    }
}

pub fn err_saved_cond_unknown_item(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "未知的物品",
        UiLocale::ZhTw => "未知的物品",
        UiLocale::EnUs => "Unknown item type",
    }
}

pub fn err_saved_cond_bad_format(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "条件格式不对",
        UiLocale::ZhTw => "條件格式不正確",
        UiLocale::EnUs => "Invalid conditions format",
    }
}

pub fn err_market_request_failed(locale: UiLocale, source: &str, err: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("{source} 请求失败 ({err})"),
        UiLocale::ZhTw => format!("{source} 請求失敗 ({err})"),
        UiLocale::EnUs => format!("{source} request failed ({err})"),
    }
}

pub fn market_trade_source(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "集市",
        UiLocale::ZhTw => "市集",
        UiLocale::EnUs => "Trade",
    }
}

pub fn err_market_no_cache(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "没有可复用的行情缓存",
        UiLocale::ZhTw => "沒有可重複使用的行情快取",
        UiLocale::EnUs => "No cached market data available",
    }
}

pub fn err_market_too_large(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "行情响应过大",
        UiLocale::ZhTw => "行情回應過大",
        UiLocale::EnUs => "Market response too large",
    }
}

pub fn err_market_bad_format(locale: UiLocale, err: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("行情格式无效 ({err})"),
        UiLocale::ZhTw => format!("行情格式無效 ({err})"),
        UiLocale::EnUs => format!("Invalid market response format ({err})"),
    }
}

pub fn err_trade_no_leagues(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "集市没有返回赛季",
        UiLocale::ZhTw => "市集沒有回傳賽季",
        UiLocale::EnUs => "Trade API returned no leagues",
    }
}

pub fn err_tencent_league_not_found(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "国服赛季列表中找不到所选赛季",
        UiLocale::ZhTw => "騰訊服賽季列表中找不到所選賽季",
        UiLocale::EnUs => "Selected league not found in Tencent league list",
    }
}

pub fn err_tencent_league_changed(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "国服当前赛季已变化，请重新选择赛季",
        UiLocale::ZhTw => "騰訊服目前賽季已變更，請重新選擇賽季",
        UiLocale::EnUs => "Current Tencent league has changed; please select a league again",
    }
}

pub fn err_autostart_failed(locale: UiLocale, action: &str, reason: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("{action}失败：{reason}"),
        UiLocale::ZhTw => format!("{action}失敗：{reason}"),
        UiLocale::EnUs => format!("{action} failed: {reason}"),
    }
}

pub fn err_autostart_not_written(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "启动项未能写入，请检查当前用户的启动项设置",
        UiLocale::ZhTw => "啟動項未能寫入，請檢查目前使用者的啟動項設定",
        UiLocale::EnUs => "Failed to write startup entry; please check user startup permissions",
    }
}

// ---- AI Assistant prompts, confirmations, and status/error messages ----

pub fn prompt_language_directive(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "1. 始终使用简体中文回复，界面概念严格沿用程序术语：",
        UiLocale::ZhTw => {
            "1. 始終使用繁體中文回覆，並使用《流亡黯道 2》官方繁體中文譯名與介面術語（方案、規則、基礎規則修改、常用條件、市集）："
        }
        UiLocale::EnUs => {
            "1. Always reply in English, using official Path of Exile 2 English terminology and app concepts (Scheme, Rule, Base Rule Override, Saved Condition, Trade Site):"
        }
    }
}

pub fn ai_stopped(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "已停止生成",
        UiLocale::ZhTw => "已停止生成",
        UiLocale::EnUs => "Generation stopped",
    }
}

pub fn ai_denied_high_risk(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "用户拒绝了此高风险操作",
        UiLocale::ZhTw => "使用者拒絕了此高風險操作",
        UiLocale::EnUs => "User rejected this high-risk action",
    }
}

pub fn ai_stuck_stopped(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "工具调用已连续多次重复或出错，已自动停止，请调整指令后重试",
        UiLocale::ZhTw => "工具呼叫已連續多次重複或出錯，已自動停止，請調整指令後重試",
        UiLocale::EnUs => {
            "Tool calls repeated or failed too many times; stopped automatically. Please adjust your prompt and retry."
        }
    }
}

pub fn ai_err_no_api_key(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "请先在 AI 设置中配置 OpenAI Responses API 密钥",
        UiLocale::ZhTw => "請先在 AI 設定中設定 OpenAI Responses API 金鑰",
        UiLocale::EnUs => "Please configure the OpenAI Responses API key in AI Settings first",
    }
}

pub fn ai_err_no_model(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "请先在 AI 设置中填写模型名称",
        UiLocale::ZhTw => "請先在 AI 設定中填寫模型名稱",
        UiLocale::EnUs => "Please specify a model name in AI Settings first",
    }
}

pub fn ai_err_empty_message(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "请输入消息内容",
        UiLocale::ZhTw => "請輸入訊息內容",
        UiLocale::EnUs => "Please enter a message",
    }
}

pub fn ai_err_busy(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "AI 助手正在处理上一条消息，请等待完成或先停止",
        UiLocale::ZhTw => "AI 助手正在處理上一則訊息，請等待完成或先停止",
        UiLocale::EnUs => "AI assistant is still processing the previous message; wait or stop it first",
    }
}

pub fn ai_err_approval_expired(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "该审批请求已失效或已处理",
        UiLocale::ZhTw => "該審批請求已失效或已處理",
        UiLocale::EnUs => "This approval request has expired or was already handled",
    }
}

pub fn ai_web_search_title(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "网络搜索",
        UiLocale::ZhTw => "網路搜尋",
        UiLocale::EnUs => "Web Search",
    }
}

pub fn ai_web_fetch_title(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "读取网页",
        UiLocale::ZhTw => "讀取網頁",
        UiLocale::EnUs => "Fetch Web Page",
    }
}

pub fn ai_native_search_title(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::ZhCn => "模型内置网络检索",
        UiLocale::ZhTw => "模型內建網路檢索",
        UiLocale::EnUs => "Model Built-in Web Search",
    }
}

pub fn ai_tool_title(locale: UiLocale, name: &str, fallback: &str) -> String {
    match locale {
        UiLocale::ZhCn => fallback.to_owned(),
        UiLocale::ZhTw => match name {
            "skill_read" => "讀取操作技能",
            "app_status" => "讀取套用狀態",
            "catalog_categories" => "列出物品分類",
            "catalog_search" => "搜尋物品目錄",
            "market_catalog" => "讀取賽季目錄",
            "market_query" => "查詢市場行情",
            "market_refresh" => "重新整理市場行情",
            "scheme_list" => "列出過濾器方案",
            "scheme_get" => "讀取方案詳情",
            "scheme_base_filters" => "列出基礎過濾器",
            "scheme_preview" => "預覽過濾器與安全檢查",
            "scheme_create" => "新建過濾器方案",
            "scheme_update" => "修改方案設定",
            "scheme_install" => "安裝方案到遊戲目錄",
            "scheme_uninstall" => "解除安裝遊戲過濾器",
            "scheme_remove" => "刪除過濾器方案",
            "rule_add" => "新增過濾規則",
            "rule_update" => "修改過濾規則",
            "rule_remove" => "刪除過濾規則",
            "rule_reorder" => "調整規則順序",
            "overlay_list" => "檢視基礎規則修改",
            "overlay_upsert" => "新增或更新基礎規則修改",
            "overlay_remove" => "移除基礎規則修改",
            "unified_sound_set" => "設定自訂音效",
            "unified_sound_remove" => "移除自訂音效",
            "editor_draft_get" => "讀取編輯器草稿",
            "editor_draft_patch" => "修改編輯器草稿",
            "regex_list_mods" => "列出詞綴清單",
            "regex_build" => "產生倉庫正則",
            "regex_apply" => "填入倉庫正則條件",
            "regex_saved_list" => "列出常用條件",
            "regex_saved_save" => "儲存常用條件",
            "regex_saved_remove" => "刪除常用條件",
            "http_request" => "查詢公開介面",
            _ => fallback,
        }
        .to_owned(),
        UiLocale::EnUs => match name {
            "skill_read" => "Read Skill Guide",
            "app_status" => "Read App Status",
            "catalog_categories" => "List Item Categories",
            "catalog_search" => "Search Item Catalog",
            "market_catalog" => "Read League Catalog",
            "market_query" => "Query Market Prices",
            "market_refresh" => "Refresh Market Prices",
            "scheme_list" => "List Filter Schemes",
            "scheme_get" => "Get Scheme Details",
            "scheme_base_filters" => "List Base Filters",
            "scheme_preview" => "Preview Filter & Safety Check",
            "scheme_create" => "Create Filter Scheme",
            "scheme_update" => "Update Scheme Settings",
            "scheme_install" => "Install Scheme to Game",
            "scheme_uninstall" => "Uninstall Game Filter",
            "scheme_remove" => "Delete Filter Scheme",
            "rule_add" => "Add Filter Rule",
            "rule_update" => "Update Filter Rule",
            "rule_remove" => "Delete Filter Rule",
            "rule_reorder" => "Reorder Rules",
            "overlay_list" => "List Base Rule Overrides",
            "overlay_upsert" => "Upsert Base Rule Override",
            "overlay_remove" => "Remove Base Rule Override",
            "unified_sound_set" => "Configure Custom Sounds",
            "unified_sound_remove" => "Remove Custom Sounds",
            "editor_draft_get" => "Read Editor Draft",
            "editor_draft_patch" => "Patch Editor Draft",
            "regex_list_mods" => "List Stash Regex Mods",
            "regex_build" => "Build Stash Regex",
            "regex_apply" => "Apply Stash Regex Conditions",
            "regex_saved_list" => "List Saved Conditions",
            "regex_saved_save" => "Save Condition Preset",
            "regex_saved_remove" => "Delete Saved Condition",
            "http_request" => "HTTP Request",
            _ => fallback,
        }
        .to_owned(),
    }
}

pub fn ai_detail_install(locale: UiLocale, scheme_label: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("将生成并写入 .filter 到游戏过滤器目录：{scheme_label}"),
        UiLocale::ZhTw => format!("將產生並寫入 .filter 到遊戲過濾器目錄：{scheme_label}"),
        UiLocale::EnUs => format!("Generate and write .filter to the game folder: {scheme_label}"),
    }
}

pub fn ai_detail_uninstall(locale: UiLocale, scheme_label: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("将从游戏过滤器目录移除已安装的 .filter 文件：{scheme_label}"),
        UiLocale::ZhTw => format!("將從遊戲過濾器目錄移除已安裝的 .filter 檔案：{scheme_label}"),
        UiLocale::EnUs => format!("Remove installed .filter from the game folder: {scheme_label}"),
    }
}

pub fn ai_detail_remove(locale: UiLocale, scheme_label: &str, remove_file: bool) -> String {
    match (locale, remove_file) {
        (UiLocale::ZhCn, true) => {
            format!("将永久删除{scheme_label}，并同时删除游戏目录中的过滤器文件")
        }
        (UiLocale::ZhCn, false) => format!("将永久删除{scheme_label}（保留游戏目录中的文件）"),
        (UiLocale::ZhTw, true) => {
            format!("將永久刪除{scheme_label}，並同時刪除遊戲目錄中的過濾器檔案")
        }
        (UiLocale::ZhTw, false) => format!("將永久刪除{scheme_label}（保留遊戲目錄中的檔案）"),
        (UiLocale::EnUs, true) => {
            format!("Permanently delete {scheme_label} and remove its .filter file from the game folder")
        }
        (UiLocale::EnUs, false) => {
            format!("Permanently delete {scheme_label} (keeping the file in the game folder)")
        }
    }
}

pub fn ai_detail_rule_add(locale: UiLocale, scheme_label: &str, rule_name: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("在 {scheme_label} 新增规则「{rule_name}」"),
        UiLocale::ZhTw => format!("在 {scheme_label} 新增規則「{rule_name}」"),
        UiLocale::EnUs => format!("Add rule \"{rule_name}\" to {scheme_label}"),
    }
}

pub fn ai_detail_rule_update(locale: UiLocale, scheme_label: &str, rule_id: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("在 {scheme_label} 修改规则 {rule_id}"),
        UiLocale::ZhTw => format!("在 {scheme_label} 修改規則 {rule_id}"),
        UiLocale::EnUs => format!("Update rule {rule_id} in {scheme_label}"),
    }
}

pub fn ai_detail_rule_remove(locale: UiLocale, scheme_label: &str, rule_id: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("在 {scheme_label} 删除规则 {rule_id}"),
        UiLocale::ZhTw => format!("在 {scheme_label} 刪除規則 {rule_id}"),
        UiLocale::EnUs => format!("Delete rule {rule_id} from {scheme_label}"),
    }
}

pub fn ai_detail_scheme_create(locale: UiLocale, name: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("新建方案「{name}」"),
        UiLocale::ZhTw => format!("新建方案「{name}」"),
        UiLocale::EnUs => format!("Create scheme \"{name}\""),
    }
}

pub fn ai_detail_regex_apply(locale: UiLocale, is_tablet: bool) -> String {
    match (locale, is_tablet) {
        (UiLocale::ZhCn, true) => "填入碑牌正则条件".into(),
        (UiLocale::ZhCn, false) => "填入换界石正则条件".into(),
        (UiLocale::ZhTw, true) => "填入碑牌正則條件".into(),
        (UiLocale::ZhTw, false) => "填入換界石正則條件".into(),
        (UiLocale::EnUs, true) => "Apply Tablet regex conditions".into(),
        (UiLocale::EnUs, false) => "Apply Waystone regex conditions".into(),
    }
}

pub fn ai_detail_saved_save(locale: UiLocale, name: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("保存常用条件「{name}」"),
        UiLocale::ZhTw => format!("儲存常用條件「{name}」"),
        UiLocale::EnUs => format!("Save condition preset \"{name}\""),
    }
}

pub fn ai_detail_query(locale: UiLocale, query: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("关键词：{query}"),
        UiLocale::ZhTw => format!("關鍵字：{query}"),
        UiLocale::EnUs => format!("Query: {query}"),
    }
}

pub fn ai_detail_name(locale: UiLocale, name: &str) -> String {
    match locale {
        UiLocale::ZhCn => format!("名称：{name}"),
        UiLocale::ZhTw => format!("名稱：{name}"),
        UiLocale::EnUs => format!("Name: {name}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ui_locale_serde_and_helpers() {
        assert_eq!(UiLocale::default(), UiLocale::ZhCn);
        for (locale, wire, catalog) in [
            (UiLocale::ZhCn, "\"zh-CN\"", "cn"),
            (UiLocale::ZhTw, "\"zh-TW\"", "tw"),
            (UiLocale::EnUs, "\"en-US\"", "us"),
        ] {
            assert_eq!(serde_json::to_string(&locale).unwrap(), wire);
            assert_eq!(serde_json::from_str::<UiLocale>(wire).unwrap(), locale);
            assert_eq!(locale.catalog_locale(), catalog);
        }
        assert_eq!(UiLocale::from_str_lossy("zh-TW"), UiLocale::ZhTw);
        assert_eq!(UiLocale::from_str_lossy("en"), UiLocale::EnUs);
        assert_eq!(UiLocale::from_str_lossy("en-US"), UiLocale::EnUs);
        assert_eq!(UiLocale::from_str_lossy("unknown"), UiLocale::ZhCn);
    }

    #[test]
    fn trilingual_outputs_cover_all_locales() {
        assert_eq!(tray_open(UiLocale::ZhCn), "打开过滤器编辑器");
        assert_eq!(tray_open(UiLocale::ZhTw), "開啟過濾器編輯器");
        assert_eq!(tray_open(UiLocale::EnUs), "Open Filter Editor");
        assert_eq!(tray_exit(UiLocale::ZhCn), "退出");
        assert_eq!(tray_exit(UiLocale::ZhTw), "結束");
        assert_eq!(tray_exit(UiLocale::EnUs), "Quit");

        assert_eq!(duplicate_name(UiLocale::ZhCn, "My", None), "My 副本");
        assert_eq!(duplicate_name(UiLocale::ZhCn, "My", Some(2)), "My 副本 2");
        assert_eq!(duplicate_name(UiLocale::EnUs, "My", None), "My Copy");
        assert_eq!(duplicate_name(UiLocale::EnUs, "My", Some(2)), "My Copy 2");

        assert_eq!(source_online(UiLocale::ZhCn), "国际服订阅");
        assert_eq!(source_online(UiLocale::ZhTw), "國際服訂閱");
        assert_eq!(source_online(UiLocale::EnUs), "Global Subscription");

        assert_eq!(download_cancelled(UiLocale::ZhCn), "已取消下载");
        assert_eq!(download_cancelled(UiLocale::ZhTw), "已取消下載");
        assert_eq!(download_cancelled(UiLocale::EnUs), "Download cancelled");

        assert!(err_update_shell_exec(UiLocale::EnUs, 5).contains("5"));
        assert!(err_autostart_failed(UiLocale::EnUs, "write", "denied").contains("denied"));
        assert!(!err_autostart_not_written(UiLocale::EnUs).is_empty());

        assert!(is_default_chat_title("新对话"));
        assert!(is_default_chat_title("新對話"));
        assert!(is_default_chat_title("New Chat"));
        assert!(is_default_chat_title("  "));
        assert!(!is_default_chat_title("Custom Chat"));
    }
}
