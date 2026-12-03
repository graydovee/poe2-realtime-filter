//! 通用的 HTTP 请求工具：向公网地址发 GET / POST，按 `pick`、`contains`、`fields` 从响应里取出需要的那部分再交给模型。

use crate::{
    ai::web::{truncate_chars, validate_fetch_url},
    engine::Result,
};
use reqwest::{
    blocking::Client,
    header::{HeaderMap, HeaderName, HeaderValue},
    redirect::Policy,
    Method, StatusCode, Url,
};
use serde_json::{json, Map, Value};
use std::{
    io::Read,
    net::{IpAddr, Ipv4Addr, ToSocketAddrs},
    sync::OnceLock,
    time::Duration,
};

const REQUEST_TIMEOUT_SECS: u64 = 25;
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const DEFAULT_MAX_CHARS: usize = 6_000;
const MAX_MAX_CHARS: usize = 30_000;
const MAX_ERROR_CHARS: usize = 2_000;
const MAX_REDIRECTS: usize = 5;
const MAX_FIELDS: usize = 20;
const ALLOWED_HEADERS: [&str; 3] = ["accept", "content-type", "user-agent"];

/// 一次请求的完整参数：地址和请求头已校验。
#[derive(Clone, Debug)]
struct RequestSpec {
    url: Url,
    method: Method,
    headers: HeaderMap,
    body: Option<String>,
    pick: Option<Vec<String>>,
    contains: Option<String>,
    fields: Option<Vec<Vec<String>>>,
    max_chars: usize,
}

/// `http_request` 工具：校验参数、发请求，再按 `pick` / `contains` / `fields` 整理响应正文。
pub fn request(args: &Value) -> Result<Value> {
    let spec = parse_args(args)?;
    let (status, headers, url, body) = send(&spec)?;
    let retry_after = headers.get(reqwest::header::RETRY_AFTER).and_then(|value| value.to_str().ok()).map(str::to_owned);
    let content_type = headers.get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).map(str::to_owned);
    if !status.is_success() {
        let (data, _) = truncate_chars(body.trim(), MAX_ERROR_CHARS);
        return Ok(json!({
            "ok": false,
            "status": status.as_u16(),
            "error": describe_status(status),
            "data": data,
            "retryAfter": retry_after,
        }));
    }
    let (shaped, matches) = shape(&body, content_type.as_deref(), &spec)?;
    let (data, truncated) = truncate_chars(&shaped, spec.max_chars);
    Ok(json!({
        "ok": true,
        "status": status.as_u16(),
        "url": url,
        "contentType": content_type,
        "data": data,
        "matches": matches,
        "truncated": truncated,
    }))
}

fn describe_status(status: StatusCode) -> String {
    match status.as_u16() {
        400 => "请求内容有误（400）".into(),
        401 => "接口要求登录（401）".into(),
        403 => "目标拒绝访问（403）".into(),
        404 => "地址不存在（404）".into(),
        429 => "请求过于频繁（429）".into(),
        500..=599 => format!("目标服务暂时异常（HTTP {}）", status.as_u16()),
        _ => format!("请求失败（HTTP {}）", status.as_u16()),
    }
}

/// 解析并校验工具参数：地址须为公网，请求头只接受 `Content-Type`、`Accept`、`User-Agent`。
fn parse_args(args: &Value) -> Result<RequestSpec> {
    let raw_url = args["url"].as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or("缺少网页地址 url")?;
    let url = Url::parse(&validate_fetch_url(raw_url)?).map_err(|_| "网页地址不是合法的 URL")?;
    ensure_public(&url)?;

    let method = match args.get("method") {
        None | Some(Value::Null) => Method::GET,
        Some(Value::String(text)) if text.eq_ignore_ascii_case("get") => Method::GET,
        Some(Value::String(text)) if text.eq_ignore_ascii_case("post") => Method::POST,
        Some(_) => return Err("method 只支持 GET 或 POST".into()),
    };

    let mut headers = HeaderMap::new();
    match args.get("headers") {
        None | Some(Value::Null) => {}
        Some(Value::Object(entries)) => {
            for (key, value) in entries {
                let name = key.trim().to_ascii_lowercase();
                if !ALLOWED_HEADERS.contains(&name.as_str()) {
                    return Err(format!("请求头只支持 Content-Type、Accept、User-Agent（收到 {key}）"));
                }
                let value = value.as_str().ok_or_else(|| format!("请求头 {key} 的值须是字符串"))?;
                let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| format!("请求头 {key} 的名称无效"))?;
                let value = HeaderValue::from_str(value).map_err(|_| format!("请求头 {key} 的值无效"))?;
                headers.insert(name, value);
            }
        }
        Some(_) => return Err("headers 须是键值对象".into()),
    }

    let body = match args.get("body") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => {
            if text.len() > MAX_BODY_BYTES {
                return Err(format!("请求体超过 {MAX_BODY_BYTES} 字节"));
            }
            Some(text.clone())
        }
        Some(_) => return Err("body 须是字符串".into()),
    };
    if body.is_some() && method == Method::GET {
        return Err("GET 请求不带请求体，需要发送请求体时用 POST".into());
    }

    let contains = match args.get("contains") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > 200 {
                return Err("contains 关键字超过 200 个字符".into());
            } else {
                Some(trimmed.to_owned())
            }
        }
        Some(_) => return Err("contains 须是字符串".into()),
    };

    let pick = match args.get("pick") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(split_path(text.trim()).ok_or("pick 路径不能为空")?),
        Some(_) => return Err("pick 须是点号分隔的字符串，如 result.0.entries".into()),
    };

    let fields = match args.get("fields") {
        None | Some(Value::Null) => None,
        Some(Value::Array(list)) => {
            if list.len() > MAX_FIELDS {
                return Err(format!("fields 最多 {MAX_FIELDS} 项"));
            }
            let mut paths = Vec::new();
            for item in list {
                let text = item.as_str().ok_or("fields 的每一项须是点号分隔的字符串")?;
                paths.push(split_path(text.trim()).ok_or("fields 的路径不能为空")?);
            }
            Some(paths)
        }
        Some(_) => return Err("fields 须是字符串数组".into()),
    };

    let max_chars = match args.get("maxChars").and_then(Value::as_u64) {
        Some(value) => value.clamp(500, MAX_MAX_CHARS as u64) as usize,
        None => DEFAULT_MAX_CHARS,
    };

    Ok(RequestSpec {
        url,
        method,
        headers,
        body,
        pick,
        contains,
        fields,
        max_chars,
    })
}

fn split_path(text: &str) -> Option<Vec<String>> {
    let parts: Vec<String> = text.split('.').map(|part| part.trim().to_owned()).filter(|part| !part.is_empty()).collect();
    (!parts.is_empty()).then_some(parts)
}

/// 地址的主机须是公网地址：回环、内网、链路本地地址一律拒绝，域名按解析结果判断。
fn ensure_public(url: &Url) -> Result<()> {
    let host = url.host_str().ok_or("网页地址缺少主机名")?;
    match host.parse::<IpAddr>() {
        Ok(address) if !is_public(&address) => Err("禁止请求本机或局域网地址".into()),
        Ok(_) => Ok(()),
        Err(_) => {
            let port = url.port_or_known_default().unwrap_or(80);
            let addresses: Vec<IpAddr> = (host, port)
                .to_socket_addrs()
                .map_err(|_| format!("无法解析主机名 {host}"))?
                .map(|address| address.ip())
                .collect();
            if addresses.is_empty() {
                return Err(format!("无法解析主机名 {host}"));
            }
            match addresses.iter().find(|address| !is_public(address)) {
                Some(address) => Err(format!("只能请求公网地址，{host} 解析到了本机或内网地址 {address}")),
                None => Ok(()),
            }
        }
    }
}

fn is_public(address: &IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => is_public_v4(*ip),
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(v4) => is_public_v4(v4),
            None => {
                let segments = ip.segments();
                !(ip.is_unspecified()
                    || ip.is_loopback()
                    || ip.is_multicast()
                    || segments[0] & 0xfe00 == 0xfc00
                    || segments[0] & 0xffc0 == 0xfe80)
            }
        },
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    !(ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || a == 0
        || a >= 240
        || (a == 169 && b == 254)
        || (a == 100 && (64..=127).contains(&b)))
}

fn client() -> Result<&'static Client> {
    static CLIENT: OnceLock<Option<Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            Client::builder()
                .user_agent(concat!("poe2-realtime-filter/", env!("CARGO_PKG_VERSION")))
                .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
                .redirect(Policy::custom(|attempt| {
                    if attempt.previous().len() >= MAX_REDIRECTS {
                        return attempt.error("重定向次数过多");
                    }
                    match ensure_public(attempt.url()) {
                        Ok(()) => attempt.follow(),
                        Err(message) => attempt.error(message),
                    }
                }))
                .build()
                .ok()
        })
        .as_ref()
        .ok_or_else(|| "无法初始化网络客户端".to_owned())
}

/// 发出请求，返回状态码、响应头、最终地址和正文（按上限读取）。
fn send(spec: &RequestSpec) -> Result<(StatusCode, HeaderMap, String, String)> {
    let mut headers = spec.headers.clone();
    if spec.body.is_some() && !headers.contains_key(reqwest::header::CONTENT_TYPE) {
        headers.insert(reqwest::header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    let mut request = client()?.request(spec.method.clone(), spec.url.clone()).headers(headers);
    if let Some(body) = &spec.body {
        request = request.body(body.clone());
    }
    let response = request.send().map_err(|error| format!("请求失败：{}", describe_error(&error)))?;
    let status = response.status();
    let headers = response.headers().clone();
    let url = response.url().to_string();
    let mut bytes = Vec::new();
    response
        .take(MAX_RESPONSE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("读取响应失败：{error}"))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        bytes.truncate(MAX_RESPONSE_BYTES);
    }
    let body = String::from_utf8_lossy(&bytes).into_owned();
    Ok((status, headers, url, body))
}

/// reqwest 的错误文本不带重定向策略给出的原因，沿来源链把它们拼在一起。
fn describe_error(error: &reqwest::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        text.push_str("：");
        text.push_str(&inner.to_string());
        source = inner.source();
    }
    text.chars().take(400).collect()
}

/// 按顺序应用 `pick`、`contains`、`fields`，返回整理后的正文和命中的条数。
fn shape(body: &str, content_type: Option<&str>, spec: &RequestSpec) -> Result<(String, Option<usize>)> {
    let json_body = serde_json::from_str::<Value>(body).ok();
    match json_body {
        Some(mut value) => {
            if let Some(path) = &spec.pick {
                value = pick_deep(&value, path).ok_or_else(|| missing_path(&value, path))?;
            }
            let mut matches = None;
            if let Some(needle) = &spec.contains {
                let lower = needle.to_lowercase();
                value = grep(&value, &lower).unwrap_or_else(|| empty_like(&value));
            }
            if let Some(fields) = &spec.fields {
                value = project(&value, fields);
            }
            if let Value::Array(items) = &value {
                matches = Some(items.len());
            }
            Ok((serde_json::to_string(&value).map_err(|error| error.to_string())?, matches))
        }
        None => {
            let (lines, matches) = match &spec.contains {
                Some(needle) => {
                    let lower = needle.to_lowercase();
                    let lines: Vec<&str> = body.lines().filter(|line| line.to_lowercase().contains(&lower)).collect();
                    let count = lines.len();
                    (lines.join("\n"), Some(count))
                }
                None => (body.trim().to_owned(), None),
            };
            let _ = content_type;
            Ok((lines, matches))
        }
    }
}

/// 点号路径取值：对象按键、数组按下标；下标不是数字时对数组的每个元素继续取。
fn pick_deep(value: &Value, path: &[String]) -> Option<Value> {
    let Some((head, rest)) = path.split_first() else {
        return Some(value.clone());
    };
    match value {
        Value::Object(map) => pick_deep(map.get(head)?, rest),
        Value::Array(items) => match head.parse::<usize>() {
            Ok(index) => pick_deep(items.get(index)?, rest),
            Err(_) => Some(Value::Array(items.iter().filter_map(|item| pick_deep(item, path)).collect())),
        },
        _ => None,
    }
}

/// 路径不存在时指出断在哪一层，并列出那一层可用的键。
fn missing_path(value: &Value, path: &[String]) -> String {
    let mut current = value;
    let mut walked = Vec::new();
    for segment in path {
        let next = match current {
            Value::Object(map) => map.get(segment),
            Value::Array(items) => segment.parse::<usize>().ok().and_then(|index| items.get(index)),
            _ => None,
        };
        match next {
            Some(found) => {
                walked.push(segment.clone());
                current = found;
            }
            None => {
                let available = match current {
                    Value::Object(map) => map.keys().cloned().collect::<Vec<_>>().join("、"),
                    Value::Array(items) => format!("数组，共 {} 项，下标从 0 开始", items.len()),
                    _ => "标量，没有下一层".to_owned(),
                };
                return format!("pick 路径「{}」在「{}」这一层没有「{}」；这一层可用：{available}", path.join("."), walked.join("."), segment);
            }
        }
    }
    format!("pick 路径「{}」不存在", path.join("."))
}

/// 只保留含关键字的分支：数组留得出内容的元素；对象里有命中时保留全部标量字段，容器字段只留命中的部分。
fn grep(value: &Value, needle: &str) -> Option<Value> {
    match value {
        Value::String(text) => text.to_lowercase().contains(needle).then(|| value.clone()),
        Value::Array(items) => {
            let kept: Vec<Value> = items.iter().filter_map(|item| grep(item, needle)).collect();
            (!kept.is_empty()).then(|| Value::Array(kept))
        }
        Value::Object(map) => {
            let mut kept = Map::new();
            for (key, item) in map {
                if key.to_lowercase().contains(needle) {
                    kept.insert(key.clone(), item.clone());
                } else if let Some(found) = match item {
                    Value::Array(_) | Value::Object(_) => grep(item, needle),
                    _ => grep(item, needle).filter(|_| item.is_string()),
                } {
                    kept.insert(key.clone(), found);
                }
            }
            if kept.is_empty() {
                return None;
            }
            // 标量字段说明的是这条记录本身，命中后原样保留。
            for (key, item) in map {
                if item.is_string() || item.is_number() || item.is_boolean() || item.is_null() {
                    kept.insert(key.clone(), item.clone());
                }
            }
            Some(Value::Object(kept))
        }
        _ => None,
    }
}

fn empty_like(value: &Value) -> Value {
    match value {
        Value::Array(_) | Value::Object(_) => Value::Array(Vec::new()),
        _ => Value::String(String::new()),
    }
}

/// `fields`：数组逐元素应用，其余按点号路径取值，以路径为键平铺；取不到的路径不出现。
fn project(value: &Value, fields: &[Vec<String>]) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(|item| project(item, fields)).collect()),
        _ => Value::Object(
            fields
                .iter()
                .filter_map(|path| pick_deep(value, path).map(|found| (path.join("."), found)))
                .collect(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{BufRead, BufReader, Write}, net::TcpListener, thread};

    fn parse(args: Value) -> Result<RequestSpec> {
        parse_args(&args)
    }

    #[test]
    fn accepts_only_public_targets_and_listed_headers() {
        let ok = parse(json!({
            "url": "https://8.8.8.8/api", "method": "post", "headers": { "Accept": "application/json", "User-Agent": "probe/1.0" },
            "body": "{\"a\":1}", "contains": "火", "pick": "result.0.entries", "fields": ["item.name", "listing.price"], "maxChars": 999999
        }))
        .unwrap();
        assert_eq!(ok.method, Method::POST);
        assert_eq!(ok.headers["user-agent"], "probe/1.0");
        assert_eq!(ok.pick.as_deref(), Some(&["result".to_string(), "0".into(), "entries".into()][..]));
        assert_eq!(ok.max_chars, MAX_MAX_CHARS);

        for url in ["http://127.0.0.1/", "http://localhost/x", "http://192.168.1.2/", "http://10.0.0.1/", "http://172.16.0.1/", "http://169.254.1.1/", "http://100.64.0.1/", "http://[::1]/", "http://[fe80::1]/", "http://[fd00::1]/", "ftp://8.8.8.8/x", "https://user:pass@8.8.8.8/"] {
            assert!(parse(json!({ "url": url })).is_err(), "{url} 应被拒绝");
        }
        assert!(parse(json!({ "url": "https://8.8.8.8/", "headers": { "Cookie": "a=b" } })).unwrap_err().contains("请求头只支持"));
        assert!(parse(json!({ "url": "https://8.8.8.8/", "body": "x" })).unwrap_err().contains("GET"));
        assert!(parse(json!({ "url": "https://8.8.8.8/", "method": "DELETE" })).is_err());
        assert!(parse(json!({ "url": "https://8.8.8.8/", "pick": ".." })).is_err());
        assert!(parse(json!({})).unwrap_err().contains("缺少网页地址"));
        assert!(!parse(json!({ "url": "https://8.8.8.8/", "method": "POST", "body": "x" })).unwrap().headers.contains_key("content-type"));
    }

    #[test]
    fn recognizes_public_addresses() {
        for public in ["8.8.8.8", "1.1.1.1", "2606:4700::1111"] {
            assert!(is_public(&public.parse::<IpAddr>().unwrap()), "{public} 应是公网地址");
        }
        for private in ["0.0.0.0", "0.1.2.3", "127.0.0.1", "10.1.2.3", "172.16.1.1", "192.168.0.1", "169.254.0.1", "100.64.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255", "::", "::1", "fe80::1", "fd12::1", "ff02::1", "::ffff:192.168.0.1"] {
            assert!(!is_public(&private.parse::<IpAddr>().unwrap()), "{private} 应被拒绝");
        }
        assert!(is_public(&"::ffff:8.8.8.8".parse::<IpAddr>().unwrap()));
    }

    #[test]
    fn shapes_json_with_pick_contains_and_fields() {
        let stats = json!({ "result": [
            { "id": "explicit", "entries": [
                { "id": "explicit.stat_1|2", "text": "配置 奇术发生器", "type": "explicit" },
                { "id": "explicit.stat_3", "text": "# 生命上限", "type": "explicit" } ] },
            { "id": "implicit", "entries": [] } ] });
        let spec = |pick: Option<&str>, contains: Option<&str>, fields: Option<Value>| RequestSpec {
            url: Url::parse("https://8.8.8.8/").unwrap(),
            method: Method::GET,
            headers: HeaderMap::new(),
            body: None,
            pick: pick.map(|path| split_path(path).unwrap()),
            contains: contains.map(str::to_owned),
            fields: fields.map(|list| list.as_array().unwrap().iter().map(|item| split_path(item.as_str().unwrap()).unwrap()).collect()),
            max_chars: DEFAULT_MAX_CHARS,
        };
        let body = serde_json::to_string(&stats).unwrap();

        let (data, matches) = shape(&body, None, &spec(Some("result.0.entries.1.text"), None, None)).unwrap();
        assert_eq!(data, "\"# 生命上限\"");
        assert_eq!(matches, None);

        let (data, matches) = shape(&body, None, &spec(None, Some("奇术发生器"), None)).unwrap();
        assert_eq!(data, r#"{"result":[{"entries":[{"id":"explicit.stat_1|2","text":"配置 奇术发生器","type":"explicit"}],"id":"explicit"}]}"#);
        assert_eq!(matches, None);

        let (data, matches) = shape(&body, None, &spec(Some("result.0.entries"), Some("奇术"), None)).unwrap();
        assert_eq!(data, r#"[{"id":"explicit.stat_1|2","text":"配置 奇术发生器","type":"explicit"}]"#);
        assert_eq!(matches, Some(1));

        let (data, matches) = shape(&body, None, &spec(Some("result.0.entries"), Some("不存在的词"), None)).unwrap();
        assert_eq!((data.as_str(), matches), ("[]", Some(0)));

        let listings = json!({ "result": [
            { "id": "a", "item": { "name": "Megalomaniac", "notableProperties": [{ "name": "Cremation" }, { "name": "Immolation" }] }, "listing": { "price": { "amount": 3, "currency": "divine" }, "account": { "name": "x#1" } } },
            { "id": "b", "item": { "name": "" }, "listing": { "price": null } } ] });
        let (data, matches) = shape(&serde_json::to_string(&listings).unwrap(), None, &spec(Some("result"), None, Some(json!(["item.name", "item.notableProperties.name", "listing.price.amount", "listing.account.name"])))).unwrap();
        assert_eq!(data, r#"[{"item.name":"Megalomaniac","item.notableProperties.name":["Cremation","Immolation"],"listing.account.name":"x#1","listing.price.amount":3},{"item.name":""}]"#);
        assert_eq!(matches, Some(2));

        let error = shape(&body, None, &spec(Some("result.0.entrie"), None, None)).unwrap_err();
        assert!(error.contains("在「result.0」这一层没有「entrie」") && error.contains("entries"), "{error}");

        let (data, matches) = shape("alpha\nBeta 1\ngamma\n", None, &spec(None, Some("beta"), None)).unwrap();
        assert_eq!((data.as_str(), matches), ("Beta 1", Some(1)));
        let (data, _) = shape("  plain text  ", None, &spec(None, None, None)).unwrap();
        assert_eq!(data, "plain text");
    }

    /// 起一个按顺序返回预设响应的本机服务，记录收到的原始请求。
    fn serve(responses: Vec<(u16, Vec<(&'static str, String)>, String)>) -> (u16, thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let mut captured = Vec::new();
            for (status, headers, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut head = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    head.push_str(&line);
                    if line == "\r\n" {
                        break;
                    }
                }
                let length = head.lines().find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:").map(|value| value.trim().parse::<usize>().unwrap())).unwrap_or(0);
                let mut request_body = vec![0u8; length];
                reader.read_exact(&mut request_body).unwrap();
                head.push_str(&String::from_utf8_lossy(&request_body));
                captured.push(head);
                let reason = match status { 200 => "OK", 302 => "Found", 429 => "Too Many Requests", _ => "Error" };
                let mut response = format!("HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
                for (name, value) in &headers {
                    response.push_str(&format!("{name}: {value}\r\n"));
                }
                response.push_str("\r\n");
                response.push_str(&body);
                stream.write_all(response.as_bytes()).unwrap();
            }
            captured
        });
        (port, handle)
    }

    fn local_spec(port: u16, method: Method, body: Option<String>) -> RequestSpec {
        RequestSpec {
            url: Url::parse(&format!("http://127.0.0.1:{port}/api")).unwrap(),
            method,
            headers: HeaderMap::new(),
            body,
            pick: None,
            contains: None,
            fields: None,
            max_chars: DEFAULT_MAX_CHARS,
        }
    }

    #[test]
    fn sends_post_with_json_body_and_returns_the_response() {
        let (port, handle) = serve(vec![(200, vec![("Content-Type", "application/json".into())], r#"{"ok":true,"total":3}"#.into())]);
        let body = r#"{"query":{"name":"x"}}"#;
        let mut spec = local_spec(port, Method::POST, Some(body.into()));
        spec.headers.insert("accept", HeaderValue::from_static("application/json"));
        let (status, _, url, text) = send(&spec).unwrap();
        assert_eq!((status.as_u16(), text.as_str()), (200, r#"{"ok":true,"total":3}"#));
        assert!(url.ends_with("/api"));
        let captured = handle.join().unwrap();
        let head = &captured[0];
        assert!(head.starts_with("POST /api HTTP/1.1\r\n"), "{head}");
        for expected in ["content-type: application/json", "accept: application/json", "user-agent: poe2-realtime-filter/", &format!("content-length: {}", body.len())] {
            assert!(head.to_ascii_lowercase().contains(expected), "{head} 缺少 {expected}");
        }
        assert!(head.ends_with(body));
    }

    #[test]
    fn reports_non_success_status_with_retry_after_and_body() {
        let (port, handle) = serve(vec![(429, vec![("Retry-After", "7".into())], r#"{"error":{"message":"slow down"}}"#.into())]);
        let spec = local_spec(port, Method::GET, None);
        let (status, headers, _, body) = send(&spec).unwrap();
        handle.join().unwrap();
        assert_eq!(status.as_u16(), 429);
        assert_eq!(headers["retry-after"], "7");
        assert!(body.contains("slow down"));
        assert_eq!(describe_status(status), "请求过于频繁（429）");
    }

    #[test]
    fn stops_redirects_that_leave_the_public_internet() {
        let (port, handle) = serve(vec![(302, vec![("Location", "http://localhost/other".into())], String::new())]);
        let spec = local_spec(port, Method::GET, None);
        let error = send(&spec).unwrap_err();
        handle.join().unwrap();
        assert!(error.contains("只能请求公网地址") && error.contains("localhost"), "{error}");
    }
}
