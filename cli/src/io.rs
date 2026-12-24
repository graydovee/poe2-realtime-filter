use poe2_filter_core::common::{self, Server};
use serde_json::{Map, Value};
use std::{
    collections::HashSet,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub struct CliError {
    pub code: &'static str,
    pub message: String,
    pub exit_code: i32,
}

impl CliError {
    pub fn usage(message: impl Into<String>) -> Self {
        Self {
            code: "usage",
            message: message.into(),
            exit_code: 2,
        }
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self {
            code: "validation",
            message: message.into(),
            exit_code: 1,
        }
    }

    pub fn parse(message: impl Into<String>) -> Self {
        Self {
            code: "parse",
            message: message.into(),
            exit_code: 1,
        }
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self {
            code: "io",
            message: message.into(),
            exit_code: 1,
        }
    }

    pub fn network(message: impl Into<String>) -> Self {
        Self {
            code: "network",
            message: message.into(),
            exit_code: 1,
        }
    }

    pub fn engine(message: impl Into<String>) -> Self {
        Self {
            code: "engine",
            message: message.into(),
            exit_code: 1,
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self {
            code: "not_found",
            message: message.into(),
            exit_code: 1,
        }
    }
}

pub type CliResult<T> = std::result::Result<T, CliError>;

pub fn emit_ok(body: Value, pretty: bool) {
    let mut map = Map::new();
    map.insert("ok".into(), Value::Bool(true));
    if let Value::Object(fields) = body {
        for (key, value) in fields {
            map.insert(key, value);
        }
    } else {
        map.insert("data".into(), body);
    }
    emit_json(&Value::Object(map), pretty);
}

pub fn emit_err(err: &CliError, pretty: bool) {
    let mut map = Map::new();
    map.insert("ok".into(), Value::Bool(false));
    map.insert("error".into(), Value::String(err.message.clone()));
    map.insert("code".into(), Value::String(err.code.into()));
    emit_json(&Value::Object(map), pretty);
}

pub fn emit_json(value: &Value, pretty: bool) {
    let serialized = if pretty {
        serde_json::to_string_pretty(value)
    } else {
        serde_json::to_string(value)
    };
    match serialized {
        Ok(text) => println!("{text}"),
        Err(error) => {
            println!(r#"{{"ok":false,"error":"JSON 序列化失败：{error}","code":"io"}}"#);
        }
    }
}

/// Reads a flexible input argument: `-` for stdin, `@<path>` for file, or literal string.
pub fn read_text_input(spec: &str) -> CliResult<String> {
    if spec == "-" {
        let mut buf = String::new();
        io::stdin()
            .read_to_string(&mut buf)
            .map_err(|e| CliError::io(format!("读取标准输入失败：{e}")))?;
        return Ok(strip_bom(&buf).to_owned());
    }
    if let Some(path) = spec.strip_prefix('@') {
        if path.is_empty() {
            return Err(CliError::usage("@ 后面缺少文件路径"));
        }
        return read_text_file(Path::new(path));
    }
    Ok(strip_bom(spec).to_owned())
}

pub fn read_text_file(path: &Path) -> CliResult<String> {
    let raw = fs::read_to_string(path)
        .map_err(|e| CliError::io(format!("无法读取文件「{}」：{e}", path.display())))?;
    Ok(strip_bom(&raw).to_owned())
}

pub fn read_json_input(spec: &str) -> CliResult<Value> {
    let text = read_text_input(spec)?;
    serde_json::from_str(&text).map_err(|e| CliError::parse(format!("JSON 解析失败：{e}")))
}

/// Reads a JSON file from disk, or from stdin when `path` is `-`.
pub fn read_json_path(spec: &str) -> CliResult<Value> {
    let text = if spec == "-" {
        read_text_input("-")?
    } else if let Some(path) = spec.strip_prefix('@') {
        read_text_file(Path::new(path))?
    } else {
        read_text_file(Path::new(spec))?
    };
    serde_json::from_str(&text).map_err(|e| CliError::parse(format!("JSON 解析失败：{e}")))
}

/// Extracts the inner `profile` object when the input is a Share or PackageScheme wrapper;
/// otherwise returns the object itself.
pub fn extract_profile(value: Value) -> CliResult<Value> {
    match value {
        Value::Object(mut obj) => {
            if obj.contains_key("profile") && !obj.contains_key("rules") {
                let profile = obj.remove("profile").unwrap_or(Value::Null);
                if profile.is_object() {
                    Ok(profile)
                } else {
                    Err(CliError::validation("profile 字段必须是 JSON 对象"))
                }
            } else {
                Ok(Value::Object(obj))
            }
        }
        _ => Err(CliError::validation("方案必须是 JSON 对象")),
    }
}

pub fn read_profile_arg(spec: &str) -> CliResult<Value> {
    extract_profile(read_json_path(spec)?)
}

/// Normalizes bare filenames like `out.zip` to `./out.zip` so `common::write_file` always has
/// a non-empty parent directory for `create_dir_all`.
pub fn ensure_parent_path(path: &Path) -> PathBuf {
    match path.parent() {
        Some(parent) if parent.as_os_str().is_empty() => Path::new(".").join(path),
        _ => path.to_path_buf(),
    }
}

pub fn write_atomic(path: &Path, bytes: &[u8], replace: bool) -> CliResult<()> {
    let target = ensure_parent_path(path);
    common::write_file(&target, bytes, replace).map_err(CliError::io)
}

pub fn write_json_file(path: &Path, value: &Value, pretty: bool) -> CliResult<()> {
    let mut text = if pretty {
        serde_json::to_string_pretty(value)
    } else {
        serde_json::to_string(value)
    }
    .map_err(|e| CliError::io(format!("JSON 序列化失败：{e}")))?;
    text.push('\n');
    write_atomic(path, text.as_bytes(), true)
}

pub fn write_text_file(path: &Path, text: &str) -> CliResult<()> {
    write_atomic(path, text.as_bytes(), true)
}

pub fn parse_server(raw: &str) -> CliResult<Server> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "international" => Ok(Server::International),
        "tencent" => Ok(Server::Tencent),
        other => Err(CliError::usage(format!(
            "不支持的服务器「{other}」，仅支持 international 或 tencent"
        ))),
    }
}

pub fn server_name(server: Server) -> &'static str {
    match server {
        Server::International => "international",
        Server::Tencent => "tencent",
    }
}

pub fn parse_locale(raw: &str) -> CliResult<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "cn" => Ok("cn"),
        "tw" => Ok("tw"),
        "us" => Ok("us"),
        other => Err(CliError::usage(format!(
            "不支持的语言「{other}」，仅支持 cn、tw 或 us"
        ))),
    }
}

pub fn parse_regex_item(raw: &str) -> CliResult<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "waystone" => Ok("waystone"),
        "tablet" => Ok("tablet"),
        other => Err(CliError::usage(format!(
            "未知的正则物品类型「{other}」，仅支持 waystone 或 tablet"
        ))),
    }
}

pub fn parse_trade_status(raw: &str) -> CliResult<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "securable" => Ok("securable"),
        "available" => Ok("available"),
        "onlineleague" => Ok("onlineleague"),
        "online" => Ok("online"),
        "any" => Ok("any"),
        other => Err(CliError::usage(format!(
            "不支持的交易方式「{other}」，仅支持 securable、available、onlineleague、online 或 any"
        ))),
    }
}

/// Parses a string list passed as JSON array (`["a","b"]`, `@file`, `-`) or comma-separated text.
pub fn parse_string_list(spec: &str) -> CliResult<Vec<String>> {
    let text = read_text_input(spec)?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if trimmed.starts_with('[') {
        let value: Value = serde_json::from_str(trimmed)
            .map_err(|e| CliError::parse(format!("列表 JSON 解析失败：{e}")))?;
        let arr = value
            .as_array()
            .ok_or_else(|| CliError::validation("列表必须是字符串数组"))?;
        return arr
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| CliError::validation("列表元素必须是字符串"))
            })
            .collect();
    }
    Ok(trimmed
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect())
}

pub fn block_key_from_value(conditions: &Value) -> String {
    conditions
        .as_array()
        .map(|lines| {
            lines
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("\n")
                .to_lowercase()
        })
        .unwrap_or_default()
}

pub fn collect_taken_ids(profile: &Value) -> HashSet<String> {
    let mut ids = HashSet::new();
    for field in ["rules", "overlays"] {
        if let Some(list) = profile.get(field).and_then(Value::as_array) {
            for entry in list {
                if let Some(id) = entry.get("id").and_then(Value::as_str) {
                    if !id.is_empty() {
                        ids.insert(id.to_owned());
                    }
                }
            }
        }
    }
    ids
}

/// Generates an unambiguous 8-character base62 rule or overlay ID distinct from `used`.
pub fn new_rule_id(used: &HashSet<String>) -> CliResult<String> {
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
        if id.len() == 8 && !used.contains(&id) {
            return Ok(id);
        }
    }
    Err(CliError::validation("无法生成不重复的规则 ID"))
}

/// Resolves the market cache directory: uses `explicit` when provided, otherwise creates an
/// ephemeral temporary directory whose guard keeps it alive until the command finishes.
pub fn resolve_cache_dir(explicit: Option<&Path>) -> CliResult<(PathBuf, Option<tempfile::TempDir>)> {
    if let Some(dir) = explicit {
        fs::create_dir_all(dir)
            .map_err(|e| CliError::io(format!("无法创建缓存目录「{}」：{e}", dir.display())))?;
        return Ok((dir.to_path_buf(), None));
    }
    let temp = tempfile::tempdir()
        .map_err(|e| CliError::io(format!("无法创建临时缓存目录：{e}")))?;
    let path = temp.path().to_path_buf();
    Ok((path, Some(temp)))
}

fn strip_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}
