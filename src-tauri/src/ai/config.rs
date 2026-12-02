use crate::{ai::web, engine::Result, store::write_file};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::ErrorKind,
    path::PathBuf,
};

pub const DEFAULT_BASE_URL: &str = "https://api.deepseek.com";
pub const DEFAULT_MODEL: &str = "deepseek-flash";
pub const DEFAULT_WEB_API_BASE_URL: &str = "https://api.deepseek.com";

const ALLOWED_INPUT_TYPES: [&str; 4] = ["text", "image", "video", "pdf"];

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCapabilities {
    #[serde(default)]
    pub structured_output: bool,
    #[serde(default)]
    pub native_web_search: bool,
    #[serde(default)]
    pub mid_conversation_system: bool,
}

fn default_input_types() -> Vec<String> {
    vec!["text".to_owned()]
}

/// 一条已配置的模型元数据：支持手动添加或从 `/models` 同步，能力与推理参数映射直接作用于请求。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfiguredModel {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub context_window: Option<u64>,
    #[serde(default)]
    pub max_output_tokens: Option<u64>,
    #[serde(default = "default_input_types")]
    pub input_types: Vec<String>,
    #[serde(default)]
    pub capabilities: ModelCapabilities,
    #[serde(default)]
    pub reasoning_levels: Vec<String>,
    #[serde(default)]
    pub reasoning_param_map: BTreeMap<String, Value>,
}

pub fn default_models() -> Vec<ConfiguredModel> {
    vec![
        ConfiguredModel {
            id: "deepseek-flash".into(),
            name: "DeepSeek-V4.1-Flash".into(),
            context_window: Some(1_048_576),
            max_output_tokens: Some(393_216),
            input_types: vec!["text".into(), "image".into()],
            capabilities: ModelCapabilities {
                structured_output: true,
                native_web_search: false,
                mid_conversation_system: true,
            },
            reasoning_levels: vec!["none".into(), "low".into(), "high".into(), "max".into()],
            reasoning_param_map: BTreeMap::new(),
        },
        ConfiguredModel {
            id: "deepseek-v4-pro".into(),
            name: "DeepSeek-V4-Pro".into(),
            context_window: Some(1_048_576),
            max_output_tokens: Some(393_216),
            input_types: vec!["text".into()],
            capabilities: ModelCapabilities {
                structured_output: true,
                native_web_search: true,
                mid_conversation_system: false,
            },
            reasoning_levels: vec!["none".into(), "low".into(), "high".into(), "max".into()],
            reasoning_param_map: BTreeMap::new(),
        },
    ]
}

fn sanitize_model(raw: ConfiguredModel) -> Result<ConfiguredModel> {
    let id = raw.id.trim().to_owned();
    if id.is_empty() || id.chars().count() > 160 || id.chars().any(char::is_control) {
        return Err("模型 ID 需要 1–160 个有效字符".into());
    }
    let name = raw.name.trim().to_owned();
    if name.chars().count() > 160 || name.chars().any(char::is_control) {
        return Err("模型展示名最多 160 个有效字符".into());
    }
    let mut inputs = vec!["text".to_owned()];
    for item in raw.input_types {
        let lower = item.trim().to_ascii_lowercase();
        if ALLOWED_INPUT_TYPES.contains(&lower.as_str()) && !inputs.contains(&lower) {
            inputs.push(lower);
        }
    }
    let mut levels = Vec::new();
    let mut seen_levels = BTreeSet::new();
    for level in raw.reasoning_levels {
        let trimmed = level.trim().to_owned();
        if trimmed.is_empty() || trimmed.chars().count() > 40 || trimmed.chars().any(char::is_control) {
            continue;
        }
        if seen_levels.insert(trimmed.clone()) {
            levels.push(trimmed);
        }
    }
    let mut param_map = BTreeMap::new();
    for (k, v) in raw.reasoning_param_map {
        let key = k.trim().to_owned();
        if !key.is_empty() && key.chars().count() <= 40 && !key.chars().any(char::is_control) {
            param_map.insert(key, v);
        }
    }
    Ok(ConfiguredModel {
        id,
        name,
        context_window: raw.context_window.filter(|&v| v > 0),
        max_output_tokens: raw.max_output_tokens.filter(|&v| v > 0),
        input_types: inputs,
        capabilities: raw.capabilities,
        reasoning_levels: levels,
        reasoning_param_map: param_map,
    })
}

fn sanitize_models(list: Vec<ConfiguredModel>) -> Result<Vec<ConfiguredModel>> {
    if list.len() > 200 {
        return Err("最多保存 200 个模型".into());
    }
    let mut out = Vec::with_capacity(list.len());
    let mut seen = BTreeSet::new();
    for item in list {
        let clean = sanitize_model(item)?;
        if !seen.insert(clean.id.clone()) {
            return Err(format!("模型列表存在重复 ID「{}」", clean.id));
        }
        out.push(clean);
    }
    Ok(out)
}

pub fn normalize_reasoning_effort(raw: &str) -> Result<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("default") {
        return Ok(None);
    }
    if trimmed.chars().count() > 40 || trimmed.chars().any(char::is_control) {
        return Err("思考等级格式无效".into());
    }
    Ok(Some(trimmed.to_owned()))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalMode {
    /// 默认：手动确认（查询、未安装方案编辑与正则操作自动执行；删除方案、安装/卸载过滤器或修改已安装方案前先确认）。
    #[default]
    Tiered,
    /// 自动执行：全部程序内白名单操作直接执行。
    Full,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredConfig {
    #[serde(default = "default_base_url")]
    base_url: String,
    #[serde(default = "default_model")]
    model: String,
    #[serde(default)]
    reasoning_effort: Option<String>,
    #[serde(default)]
    models: Vec<ConfiguredModel>,
    #[serde(default)]
    api_key_dpapi: Option<String>,
    #[serde(default)]
    approval_mode: ApprovalMode,
    #[serde(default)]
    web_search_enabled: bool,
    #[serde(default = "default_web_api_base_url")]
    web_api_base_url: String,
    #[serde(default)]
    web_api_key_dpapi: Option<String>,
}

fn default_base_url() -> String {
    DEFAULT_BASE_URL.to_owned()
}
fn default_model() -> String {
    DEFAULT_MODEL.to_owned()
}
fn default_web_api_base_url() -> String {
    DEFAULT_WEB_API_BASE_URL.to_owned()
}

impl Default for StoredConfig {
    fn default() -> Self {
        Self {
            base_url: default_base_url(),
            model: default_model(),
            reasoning_effort: None,
            models: default_models(),
            api_key_dpapi: None,
            approval_mode: ApprovalMode::Tiered,
            web_search_enabled: false,
            web_api_base_url: default_web_api_base_url(),
            web_api_key_dpapi: None,
        }
    }
}

/// 供后端运行时使用的完整配置（含解密后的密钥，不直接序列化到前端）。
#[derive(Clone, Debug)]
pub struct AiConfig {
    pub base_url: String,
    pub model: String,
    pub reasoning_effort: Option<String>,
    pub models: Vec<ConfiguredModel>,
    pub api_key: Option<String>,
    pub approval_mode: ApprovalMode,
    pub key_decrypt_error: bool,
    pub web_search_enabled: bool,
    pub web_api_base_url: String,
    pub web_api_key: Option<String>,
    pub web_key_decrypt_error: bool,
}

impl AiConfig {
    /// 解析联网 Search / Fetch API 实际使用的密钥：优先单独配置的网络 API 密钥；
    /// 未单独配置且网络 API 与模型接口同主机时，自动复用模型 API 密钥。
    pub fn effective_web_api_key(&self) -> Option<String> {
        if let Some(key) = self.web_api_key.as_ref().filter(|k| !k.trim().is_empty()) {
            return Some(key.clone());
        }
        let main_host = reqwest::Url::parse(&self.base_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));
        let web_host = reqwest::Url::parse(&self.web_api_base_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));
        if main_host.is_some() && main_host == web_host {
            return self.api_key.clone();
        }
        None
    }

    pub fn active_model(&self) -> Option<&ConfiguredModel> {
        self.models.iter().find(|entry| entry.id == self.model)
    }

    /// 优先使用已配置模型声明的「原生联网搜索」能力；模型不在配置列表时按接口和模型名兜底判断。
    pub fn active_native_web_search(&self) -> bool {
        if let Some(model) = self.active_model() {
            return model.capabilities.native_web_search;
        }
        web::supports_native_web_search(&self.base_url, &self.model)
    }

    /// 解析发往 Responses API 的 `reasoning` 字段：优先使用模型自定义的「推理参数映射」，未映射时默认发送 `{ "effort": "<等级>" }`。
    pub fn resolve_reasoning_param(&self) -> Option<Value> {
        let level = self.reasoning_effort.as_deref()?.trim();
        if level.is_empty() {
            return None;
        }
        if let Some(mapped) = self
            .active_model()
            .and_then(|model| model.reasoning_param_map.get(level))
        {
            if mapped.is_null() {
                return None;
            }
            return Some(mapped.clone());
        }
        Some(json!({ "effort": level }))
    }
}

/// 返回给界面的脱敏配置视图，不含明文 API 密钥；附带当前运行中的内置 MCP 端点地址供只读展示与复制。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigView {
    pub base_url: String,
    pub model: String,
    pub reasoning_effort: String,
    pub models: Vec<ConfiguredModel>,
    pub has_api_key: bool,
    pub api_key_mask: String,
    pub key_decrypt_error: bool,
    pub approval_mode: ApprovalMode,
    pub mcp_url: Option<String>,
    pub web_search_enabled: bool,
    pub web_api_base_url: String,
    pub has_web_api_key: bool,
    pub web_api_key_mask: String,
    pub web_key_decrypt_error: bool,
}

/// 界面提交的配置更新。密钥字段缺省保持不变，传 `clear*Key: true` 清除。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigPatch {
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub models: Option<Vec<ConfiguredModel>>,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub approval_mode: Option<ApprovalMode>,
    pub web_search_enabled: Option<bool>,
    pub web_api_base_url: Option<String>,
    pub web_api_key: Option<String>,
    #[serde(default)]
    pub clear_web_api_key: bool,
}

pub struct ConfigStore {
    path: PathBuf,
}

impl ConfigStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn load(&self) -> Result<AiConfig> {
        let stored = self.read_stored()?;
        let mut key_decrypt_error = false;
        let api_key = match &stored.api_key_dpapi {
            Some(encoded) if !encoded.is_empty() => match unprotect_string(encoded) {
                Ok(secret) if !secret.is_empty() => Some(secret),
                _ => {
                    key_decrypt_error = true;
                    None
                }
            },
            _ => None,
        };
        let mut web_key_decrypt_error = false;
        let web_api_key = match &stored.web_api_key_dpapi {
            Some(encoded) if !encoded.is_empty() => match unprotect_string(encoded) {
                Ok(secret) if !secret.is_empty() => Some(secret),
                _ => {
                    web_key_decrypt_error = true;
                    None
                }
            },
            _ => None,
        };
        let models = if stored.models.is_empty() {
            default_models()
        } else {
            sanitize_models(stored.models).unwrap_or_else(|_| default_models())
        };
        Ok(AiConfig {
            base_url: normalize_base_url(&stored.base_url).unwrap_or_else(|_| default_base_url()),
            model: stored.model.trim().to_owned(),
            reasoning_effort: stored
                .reasoning_effort
                .as_deref()
                .and_then(|v| normalize_reasoning_effort(v).ok().flatten()),
            models,
            api_key,
            approval_mode: stored.approval_mode,
            key_decrypt_error,
            web_search_enabled: stored.web_search_enabled,
            web_api_base_url: normalize_base_url(&stored.web_api_base_url)
                .unwrap_or_else(|_| default_web_api_base_url()),
            web_api_key,
            web_key_decrypt_error,
        })
    }

    pub fn update(&self, patch: AiConfigPatch) -> Result<AiConfig> {
        let mut stored = self.read_stored()?;
        if let Some(url) = patch.base_url {
            stored.base_url = normalize_base_url(&url)?;
        }
        if let Some(model) = patch.model {
            let trimmed = model.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 160 || trimmed.chars().any(char::is_control) {
                return Err("模型名称需要 1–160 个有效字符".into());
            }
            stored.model = trimmed.to_owned();
        }
        if let Some(effort) = patch.reasoning_effort {
            stored.reasoning_effort = normalize_reasoning_effort(&effort)?;
        }
        if let Some(models) = patch.models {
            let clean = sanitize_models(models)?;
            if !clean.is_empty() && !clean.iter().any(|entry| entry.id == stored.model) {
                stored.model = clean[0].id.clone();
            }
            stored.models = clean;
        }
        if patch.clear_api_key {
            stored.api_key_dpapi = None;
        } else if let Some(key) = patch.api_key {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                if trimmed.len() > 2048 || trimmed.chars().any(char::is_control) {
                    return Err("API 密钥格式无效".into());
                }
                stored.api_key_dpapi = Some(protect_string(trimmed)?);
            }
        }
        if let Some(mode) = patch.approval_mode {
            stored.approval_mode = mode;
        }
        if let Some(enabled) = patch.web_search_enabled {
            stored.web_search_enabled = enabled;
        }
        if let Some(url) = patch.web_api_base_url {
            stored.web_api_base_url = normalize_base_url(&url)?;
        }
        if patch.clear_web_api_key {
            stored.web_api_key_dpapi = None;
        } else if let Some(key) = patch.web_api_key {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                if trimmed.len() > 2048 || trimmed.chars().any(char::is_control) {
                    return Err("网络 API 密钥格式无效".into());
                }
                stored.web_api_key_dpapi = Some(protect_string(trimmed)?);
            }
        }
        self.write_stored(&stored)?;
        self.load()
    }

    fn read_stored(&self) -> Result<StoredConfig> {
        match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("AI 配置无法读取: {e}")),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(StoredConfig::default()),
            Err(error) => Err(error.to_string()),
        }
    }

    fn write_stored(&self, stored: &StoredConfig) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(stored).map_err(|e| e.to_string())?;
        write_file(&self.path, &bytes, true)
    }
}

impl AiConfig {
    pub fn view(&self, mcp_url: Option<String>) -> AiConfigView {
        AiConfigView {
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            reasoning_effort: self.reasoning_effort.clone().unwrap_or_default(),
            models: self.models.clone(),
            has_api_key: self.api_key.is_some(),
            api_key_mask: self.api_key.as_deref().map(mask_secret).unwrap_or_default(),
            key_decrypt_error: self.key_decrypt_error,
            approval_mode: self.approval_mode,
            mcp_url,
            web_search_enabled: self.web_search_enabled,
            web_api_base_url: self.web_api_base_url.clone(),
            has_web_api_key: self.web_api_key.is_some(),
            web_api_key_mask: self.web_api_key.as_deref().map(mask_secret).unwrap_or_default(),
            web_key_decrypt_error: self.web_key_decrypt_error,
        }
    }
}

/// 校验并规范化 API 地址：支持 HTTPS 或本机回环 HTTP（便于本地兼容代理）。
pub fn normalize_base_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.len() > 512 || trimmed.chars().any(char::is_control) {
        return Err("API 地址格式无效".into());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "API 地址不是合法的 URL")?;
    let host = parsed.host_str().ok_or("API 地址缺少主机名")?;
    match parsed.scheme() {
        "https" => {}
        "http" if matches!(host, "127.0.0.1" | "localhost" | "::1") => {}
        _ => return Err("API 地址仅支持 https:// 或本机 http://127.0.0.1 / localhost".into()),
    }
    Ok(trimmed.to_owned())
}

pub fn mask_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= 8 {
        return "••••••••".to_owned();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}••••{tail}")
}

fn protect_string(plain: &str) -> Result<String> {
    let encrypted = dpapi_protect(plain.as_bytes())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(encrypted))
}

fn unprotect_string(encoded: &str) -> Result<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "密钥编码无效")?;
    let plain = dpapi_unprotect(&bytes)?;
    String::from_utf8(plain).map_err(|_| "密钥解码失败".into())
}

#[cfg(windows)]
fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).map_err(|_| "密钥过长")?,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(format!("加密密钥失败：{}", std::io::Error::last_os_error()));
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let result = slice.to_vec();
    unsafe {
        LocalFree(output.pbData as _);
    }
    Ok(result)
}

#[cfg(windows)]
fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).map_err(|_| "密文过长")?,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err("无法解密本地保存的密钥（可能来自其他 Windows 账户或文件损坏）".into());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let result = slice.to_vec();
    unsafe {
        LocalFree(output.pbData as _);
    }
    Ok(result)
}

#[cfg(not(windows))]
fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>> {
    Ok(data.to_vec())
}

#[cfg(not(windows))]
fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>> {
    Ok(data.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpapi_roundtrip_and_tamper_rejection() {
        let secret = "sk-proj-test-secret-1234567890";
        let protected = protect_string(secret).unwrap();
        assert!(!protected.contains(secret));
        assert_eq!(unprotect_string(&protected).unwrap(), secret);
        assert!(unprotect_string("not-valid-base64!!!").is_err());
    }

    #[test]
    fn validates_base_urls_strictly() {
        assert_eq!(
            normalize_base_url("https://api.deepseek.com/").unwrap(),
            "https://api.deepseek.com"
        );
        assert_eq!(
            normalize_base_url("http://127.0.0.1:8080/v1").unwrap(),
            "http://127.0.0.1:8080/v1"
        );
        assert!(normalize_base_url("http://example.com/v1").is_err());
        assert!(normalize_base_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn config_store_defaults_to_deepseek_and_encrypts_key() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::new(dir.path().join("ai-config.json"));
        let initial = store.load().unwrap();
        assert_eq!(initial.base_url, "https://api.deepseek.com");
        assert_eq!(initial.model, "deepseek-flash");
        assert_eq!(initial.approval_mode, ApprovalMode::Tiered);

        let updated = store
            .update(AiConfigPatch {
                base_url: Some("https://api.deepseek.com/".into()),
                model: Some("deepseek-v4-pro".into()),
                api_key: Some("sk-test-1234567890abcd".into()),
                approval_mode: Some(ApprovalMode::Full),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(updated.base_url, "https://api.deepseek.com");
        assert_eq!(updated.model, "deepseek-v4-pro");
        assert_eq!(updated.api_key.as_deref(), Some("sk-test-1234567890abcd"));
        assert_eq!(updated.approval_mode, ApprovalMode::Full);

        // 磁盘文件不得包含明文密钥。
        let raw = fs::read_to_string(dir.path().join("ai-config.json")).unwrap();
        assert!(!raw.contains("sk-test-1234567890abcd"));

        let view = updated.view(Some("http://127.0.0.1:17432/mcp".into()));
        assert!(view.has_api_key);
        assert_eq!(view.api_key_mask, "sk-t••••abcd");
        assert_eq!(view.mcp_url.as_deref(), Some("http://127.0.0.1:17432/mcp"));
        assert_eq!(view.models.len(), 2);

        // 自定义模型能力与推理参数映射
        let mut map = BTreeMap::new();
        map.insert("deep".into(), json!({ "effort": "max", "budget_tokens": 16000 }));
        let custom = store
            .update(AiConfigPatch {
                model: Some("my-custom-model".into()),
                reasoning_effort: Some("deep".into()),
                models: Some(vec![ConfiguredModel {
                    id: "my-custom-model".into(),
                    name: "自定义推理模型".into(),
                    context_window: Some(200_000),
                    max_output_tokens: Some(32_000),
                    input_types: vec!["image".into(), "pdf".into()],
                    capabilities: ModelCapabilities {
                        structured_output: true,
                        native_web_search: true,
                        mid_conversation_system: false,
                    },
                    reasoning_levels: vec!["low".into(), "deep".into()],
                    reasoning_param_map: map,
                }]),
                ..Default::default()
            })
            .unwrap();
        assert!(custom.active_native_web_search());
        assert_eq!(
            custom.resolve_reasoning_param(),
            Some(json!({ "effort": "max", "budget_tokens": 16000 }))
        );
        // 输入类型自动补齐并锁定 text
        assert_eq!(custom.models[0].input_types[0], "text");
    }
}
