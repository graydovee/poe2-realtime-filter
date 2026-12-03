use crate::engine::Result;
use serde_json::{json, Value};
use std::time::Duration;

const WEB_TIMEOUT_SECS: u64 = 25;
const FETCH_TIMEOUT_SECS: u64 = 30;
const MAX_FETCH_URL_LEN: usize = 8192;
const MAX_FETCH_CONTENT_CHARS: usize = 24_000;
const MAX_SEARCH_CONTENT_CHARS: usize = 4_000;

/// 判断当前模型与接口是否支持在 Responses API 中与函数工具并存的内置服务端 `web_search`。
/// - DeepSeek：`deepseek-v4-pro` 支持内置 `web_search`；`deepseek-flash` 会忽略该工具，走独立 Search/Fetch API。
/// - OpenAI：主流 Responses 模型（`gpt-4o`、`gpt-4.1`、`gpt-5`、`o3`、`o4-mini` 等）支持内置 `web_search`。
pub fn supports_native_web_search(base_url: &str, model: &str) -> bool {
    let host = reqwest::Url::parse(base_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    let lower = model.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if host.contains("deepseek.com") || lower.starts_with("deepseek") {
        if lower.contains("flash") {
            return false;
        }
        return lower.contains("v4-pro") || lower.contains("deepseek-pro");
    }
    if host.contains("openai.com")
        || lower.starts_with("gpt-5")
        || lower.starts_with("gpt-4.1")
        || lower.starts_with("gpt-4o")
        || lower.starts_with("o3")
        || lower.starts_with("o4-mini")
    {
        return !lower.contains("mini-realtime") && !lower.contains("audio");
    }
    false
}

/// 拼出 DeepSeek Search / Fetch API 端点，兼容用户填写带或不带 `/v1` 的地址。
pub fn tool_endpoint(base_url: &str, tool: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if let Some(root) = trimmed.strip_suffix("/v1") {
        format!("{root}/v1/tools/{tool}")
    } else {
        format!("{trimmed}/v1/tools/{tool}")
    }
}

/// 校验并规范化交给 Fetch API 的目标网页 URL：仅允许公网 HTTP/HTTPS，去除锚点，拒绝凭据、控制字符和本机回环地址。
pub fn validate_fetch_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_FETCH_URL_LEN || trimmed.chars().any(char::is_control) {
        return Err("网页地址无效或过长".into());
    }
    let mut parsed = reqwest::Url::parse(trimmed).map_err(|_| "网页地址不是合法的 URL")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 http:// 或 https:// 网页地址".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("网页地址不能包含用户名或密码".into());
    }
    let host = parsed.host_str().ok_or("网页地址缺少主机名")?.to_ascii_lowercase();
    if matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "0.0.0.0")
        || host.ends_with(".local")
        || host.starts_with("127.")
    {
        return Err("禁止抓取本机或局域网保留地址".into());
    }
    parsed.set_fragment(None);
    Ok(parsed.to_string())
}

pub(super) fn truncate_chars(text: &str, max: usize) -> (String, bool) {
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        (format!("{head}\n…（正文过长已截断）"), true)
    } else {
        (head, false)
    }
}

fn format_web_error(status: reqwest::StatusCode, body: &str) -> String {
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            v["error"]["message"]
                .as_str()
                .or_else(|| v["message"].as_str())
                .map(str::to_owned)
        })
        .filter(|s| !s.trim().is_empty());
    let prefix = match status.as_u16() {
        401 => "网络 API 密钥无效（401）",
        402 => "网络 API 账户余额不足（402）",
        403 => "目标网页或接口拒绝访问（403）",
        404 => "接口不支持或无法获取目标网页内容（404）",
        429 => "网络 API 请求频率超限（429）",
        500..=599 => "网络搜索服务暂时异常",
        _ => "网络搜索接口请求失败",
    };
    match detail {
        Some(msg) => format!("{prefix}：{msg}"),
        None => format!("{prefix}（HTTP {}）", status.as_u16()),
    }
}

/// 调用 DeepSeek Search API（`POST {base}/v1/tools/search`）。
pub async fn search(
    base_url: &str,
    api_key: &str,
    query: &str,
    count: Option<u64>,
    ori_question: Option<&str>,
    need_content: bool,
) -> Result<Value> {
    let q = query.trim();
    if q.is_empty() {
        return Err("搜索词不能为空".into());
    }
    let clipped_query: String = q.chars().take(128).collect();
    let count = count.unwrap_or(8).clamp(1, 20);
    let mut body = json!({
        "query": clipped_query,
        "count": count,
        "need_content": need_content,
    });
    if let Some(orig) = ori_question.map(str::trim).filter(|s| !s.is_empty()) {
        let clipped: String = orig.chars().take(128).collect();
        body["ori_question"] = json!(clipped);
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(WEB_TIMEOUT_SECS))
        .user_agent("PoE2 Realtime Filter")
        .build()
        .map_err(|e| format!("无法初始化网络客户端：{e}"))?;
    let endpoint = tool_endpoint(base_url, "search");
    let response = client
        .post(&endpoint)
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("调用网络搜索 API 失败：{e}"))?;

    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format_web_error(status, &text));
    }
    let parsed: Value = serde_json::from_str(&text).map_err(|e| format!("网络搜索结果解析失败：{e}"))?;
    let results = parsed["results"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|item| {
            let mut out = json!({
                "title": item["title"],
                "url": item["url"],
                "siteName": item["site_name"],
                "date": item["date"],
                "rerankScore": item["rerank_score"],
                "authority": item["authority"],
                "summary": item["summary"],
                "snippet": item["snippet"],
            });
            if need_content {
                if let Some(content) = item["content"].as_str().filter(|s| !s.is_empty()) {
                    let (clipped, truncated) = truncate_chars(content, MAX_SEARCH_CONTENT_CHARS);
                    out["content"] = json!(clipped);
                    if truncated {
                        out["contentTruncated"] = json!(true);
                    }
                }
            }
            out
        })
        .collect::<Vec<_>>();

    Ok(json!({
        "ok": true,
        "query": clipped_query,
        "count": results.len(),
        "results": results,
    }))
}

/// 调用 DeepSeek Fetch API（`POST {base}/v1/tools/fetch`）抓取单个网页的 Markdown 正文。
pub async fn fetch(base_url: &str, api_key: &str, url: &str) -> Result<Value> {
    let valid_url = validate_fetch_url(url)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
        .user_agent("PoE2 Realtime Filter")
        .build()
        .map_err(|e| format!("无法初始化网络客户端：{e}"))?;
    let endpoint = tool_endpoint(base_url, "fetch");
    let response = client
        .post(&endpoint)
        .bearer_auth(api_key)
        .json(&json!({ "url": valid_url }))
        .send()
        .await
        .map_err(|e| format!("调用网页抓取 API 失败：{e}"))?;

    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format_web_error(status, &text));
    }
    let parsed: Value = serde_json::from_str(&text).map_err(|e| format!("网页抓取结果解析失败：{e}"))?;
    let raw_content = parsed["content"].as_str().unwrap_or_default();
    let (content, truncated) = truncate_chars(raw_content, MAX_FETCH_CONTENT_CHARS);
    Ok(json!({
        "ok": true,
        "url": valid_url,
        "title": parsed["title"].as_str().unwrap_or_default(),
        "content": content,
        "truncated": truncated,
    }))
}

/// 测试独立网络搜索 API 是否可用（执行一次最小 Search 请求）。
pub async fn test_connection(base_url: &str, api_key: &str) -> Result<String> {
    let result = search(base_url, api_key, "Path of Exile 2", Some(1), None, false).await?;
    let count = result["count"].as_u64().unwrap_or(0);
    Ok(format!("联网搜索 API 连接正常（返回 {count} 条示例结果）"))
}

pub fn web_search_tool_def() -> Value {
    json!({
        "type": "function",
        "name": "web_search",
        "description": "通过网络搜索 API 检索《流放之路 2》最新补丁、玩法攻略、BD 机制、装备/词缀资料等公开网页信息。仅返回外部参考信息；查询本工具内的物品 ID、词缀 ID 和实时行情仍应优先使用内置目录与行情工具。",
        "parameters": {
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "搜索关键词（1–128 字符，支持 site: / lang:zh,en 等语法）" },
                "count": { "type": "integer", "minimum": 1, "maximum": 20, "description": "返回结果条数，默认 8" },
                "ori_question": { "type": "string", "description": "可选，用户的原始问题，有助于结果重排" },
                "need_content": { "type": "boolean", "description": "是否随结果一并返回网页正文，默认 false（需要全文时建议改用 web_fetch）" }
            },
            "required": ["query"],
            "additionalProperties": false
        },
        "strict": false,
    })
}

pub fn web_fetch_tool_def() -> Value {
    json!({
        "type": "function",
        "name": "web_fetch",
        "description": "通过 DeepSeek Fetch API 读取指定公网网页的 Markdown 正文内容，适合深入阅读搜索结果中的攻略、补丁说明或百科页面。",
        "parameters": {
            "type": "object",
            "properties": {
                "url": { "type": "string", "description": "要读取的公网 http:// 或 https:// 网页地址" }
            },
            "required": ["url"],
            "additionalProperties": false
        },
        "strict": false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_endpoints_without_duplicate_v1() {
        assert_eq!(
            tool_endpoint("https://api.deepseek.com", "search"),
            "https://api.deepseek.com/v1/tools/search"
        );
        assert_eq!(
            tool_endpoint("https://api.deepseek.com/v1/", "fetch"),
            "https://api.deepseek.com/v1/tools/fetch"
        );
    }

    #[test]
    fn detects_native_web_search_support_accurately() {
        assert!(supports_native_web_search("https://api.deepseek.com", "deepseek-v4-pro"));
        assert!(!supports_native_web_search("https://api.deepseek.com", "deepseek-flash"));
        assert!(supports_native_web_search("https://api.openai.com/v1", "gpt-5.4"));
        assert!(supports_native_web_search("https://api.openai.com/v1", "gpt-4.1"));
        assert!(!supports_native_web_search("http://127.0.0.1:11434/v1", "qwen3-32b"));
    }

    #[test]
    fn validates_fetch_urls_and_blocks_loopback() {
        assert_eq!(
            validate_fetch_url("https://Poe2db.tw/cn/Fireball#1").unwrap(),
            "https://poe2db.tw/cn/Fireball"
        );
        assert!(validate_fetch_url("https://www.poe2wiki.net/wiki/Waystone").is_ok());
        assert!(validate_fetch_url("http://127.0.0.1:17432/mcp").is_err());
        assert!(validate_fetch_url("http://localhost/secret").is_err());
        assert!(validate_fetch_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_fetch_url("https://user:pass@example.com").is_err());
    }
}
