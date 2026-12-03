use crate::{
    ai::{
        agent::emit_data_changes,
        config::{ApprovalMode, ConfigStore},
        prompts,
        tools::{self, ToolEnv, ToolOutcome, ToolTier},
    },
    engine::Result,
    Desktop,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
};
use uuid::Uuid;

pub const DEFAULT_MCP_PORT: u16 = 17432;
const MCP_PROTOCOL_VERSION: &str = "2025-03-26";
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const READ_TIMEOUT_SECS: u64 = 15;
const INTERNAL_APPROVED_HEADER: &str = "x-poe2-approved";

/// 供 MCP 处理器调用的工具执行抽象，内置 Agent 与外部客户端共用。
pub struct McpRuntime {
    /// 与执行方式统一的权限判定：自动执行模式下允许直接执行删除/安装类操作。
    pub is_full_permission: Arc<dyn Fn() -> bool + Send + Sync>,
    /// 进程内一次性随机数：仅内置 Agent 在用户点「批准并执行」后附带，外部客户端无法获取。
    pub internal_nonce: String,
    pub classify: Arc<dyn Fn(&str, &Value) -> Option<ToolTier> + Send + Sync>,
    pub execute: Arc<dyn Fn(&str, &Value) -> ToolOutcome + Send + Sync>,
    pub on_changes: Arc<dyn Fn(&[tools::DataChange]) + Send + Sync>,
}

struct RunningServer {
    port: u16,
    shutdown: Option<oneshot::Sender<()>>,
}

/// 客户端默认启动的本地 Streamable HTTP MCP 服务（仅监听 `127.0.0.1`），
/// 同时作为内置 AI 助手的默认工具源。
pub struct McpServer {
    state: Mutex<Option<RunningServer>>,
    internal_nonce: String,
}

impl Default for McpServer {
    fn default() -> Self {
        Self {
            state: Mutex::new(None),
            internal_nonce: format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()),
        }
    }
}

impl McpServer {
    pub fn endpoint_url(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|running| format!("http://127.0.0.1:{}/mcp", running.port)))
    }

    pub fn internal_nonce(&self) -> &str {
        &self.internal_nonce
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(mut running) = guard.take() {
                if let Some(tx) = running.shutdown.take() {
                    let _ = tx.send(());
                }
            }
        }
    }

    /// 随客户端启动默认拉起 PoE2 Filter MCP 服务：优先绑定 17432，被占用时回退到系统分配的本机端口。
    pub async fn start_for_app(
        &self,
        app: AppHandle,
        config: Arc<ConfigStore>,
        ui_context: Arc<Mutex<Option<tools::UiContext>>>,
    ) -> Result<SocketAddr> {
        let app_classify = app.clone();
        let app_execute = app.clone();
        let app_changes = app;
        let ui_for_exec = ui_context.clone();
        let ui_for_changes = ui_context;
        let runtime = Arc::new(McpRuntime {
            is_full_permission: Arc::new(move || {
                config
                    .load()
                    .map(|cfg| cfg.approval_mode == ApprovalMode::Full)
                    .unwrap_or(false)
            }),
            internal_nonce: self.internal_nonce.clone(),
            classify: Arc::new(move |name, args| {
                let desktop = app_classify.state::<Desktop>();
                tools::classify_tier(name, args, &desktop.store)
            }),
            execute: Arc::new(move |name, args| {
                let desktop = app_execute.state::<Desktop>();
                let refresh = |server, league| desktop.refresh_leagues(server, true, league);
                let snapshot_ui = ui_for_exec.lock().ok().and_then(|guard| guard.clone());
                let env = ToolEnv {
                    store: &desktop.store,
                    saved_conditions: &desktop.saved_conditions,
                    markets: &desktop.markets,
                    changes: &desktop.changes,
                    refresh_fn: Some(&refresh),
                    ui_context: snapshot_ui.as_ref(),
                };
                tools::execute_tool(name, args, &env)
            }),
            on_changes: Arc::new(move |changes| {
                // 若工具更新了编辑器草稿，同步更新缓存的草稿上下文，便于同一轮后续步骤继续读取最新草稿。
                if let Ok(mut guard) = ui_for_changes.lock() {
                    if let Some(ctx) = guard.as_mut() {
                        for change in changes {
                            if let tools::DataChange::EditorDraft { profile } = change {
                                ctx.draft_profile = Some(profile.clone());
                                ctx.active_scheme_dirty = true;
                            }
                        }
                    }
                }
                emit_data_changes(&app_changes, changes);
            }),
        });
        match self.start_with_runtime(DEFAULT_MCP_PORT, runtime.clone()).await {
            Ok(addr) => Ok(addr),
            Err(_) => self.start_with_runtime(0, runtime).await,
        }
    }

    pub async fn start_with_runtime(&self, port: u16, runtime: Arc<McpRuntime>) -> Result<SocketAddr> {
        self.stop();
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let listener = TcpListener::bind(addr)
            .await
            .map_err(|error| format!("无法在 127.0.0.1:{port} 启动 PoE2 Filter MCP 服务：{error}"))?;
        let bound = listener.local_addr().map_err(|e| e.to_string())?;
        let (tx, mut rx) = oneshot::channel();
        {
            let mut guard = self.state.lock().map_err(|e| e.to_string())?;
            *guard = Some(RunningServer {
                port: bound.port(),
                shutdown: Some(tx),
            });
        }
        let expected_port = bound.port();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { continue };
                        let rt = runtime.clone();
                        tokio::spawn(async move {
                            let _ = handle_connection(stream, expected_port, rt).await;
                        });
                    }
                }
            }
        });
        Ok(bound)
    }
}

/// 内置 Agent 通过本机直连（绕过系统代理）调用 PoE2 Filter MCP 获取工具列表并转为 OpenAI Responses 格式。
pub async fn fetch_openai_tools(endpoint_url: &str) -> Result<Vec<Value>> {
    let client = loopback_client(10)?;
    let response = client
        .post(endpoint_url)
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }))
        .send()
        .await
        .map_err(|e| format!("无法连接内置 MCP 服务：{e}"))?;
    let status = response.status();
    let payload: Value = response
        .json()
        .await
        .map_err(|e| format!("解析内置 MCP 工具列表失败：{e}"))?;
    if !status.is_success() {
        return Err(format!("内置 MCP 返回异常（HTTP {}）", status.as_u16()));
    }
    if let Some(msg) = payload["error"]["message"].as_str() {
        return Err(format!("获取内置 MCP 工具列表失败：{msg}"));
    }
    let tools = payload["result"]["tools"]
        .as_array()
        .ok_or("内置 MCP 工具列表格式无效")?;
    Ok(tools
        .iter()
        .filter_map(|tool| {
            let name = tool["name"].as_str()?;
            Some(json!({
                "type": "function",
                "name": name,
                "description": tool["description"].as_str().unwrap_or_default(),
                "parameters": tool["inputSchema"].clone(),
                "strict": false,
            }))
        })
        .collect())
}

/// 内置 Agent 通过本机直连向 PoE2 Filter MCP 发起一次 `tools/call`。
pub async fn call_tool(
    endpoint_url: &str,
    name: &str,
    arguments: &Value,
    approved_nonce: Option<&str>,
    timeout_secs: u64,
) -> Result<(Value, bool)> {
    let client = loopback_client(timeout_secs)?;
    let mut request = client.post(endpoint_url).json(&json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": name,
            "arguments": arguments,
        }
    }));
    if let Some(nonce) = approved_nonce {
        request = request.header(INTERNAL_APPROVED_HEADER, nonce);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("调用内置 MCP 工具失败：{e}"))?;
    let status = response.status();
    let payload: Value = response
        .json()
        .await
        .map_err(|e| format!("解析内置 MCP 工具结果失败：{e}"))?;
    if !status.is_success() {
        let msg = payload["error"].as_str().unwrap_or("MCP 请求失败");
        return Err(format!("{msg}（HTTP {}）", status.as_u16()));
    }
    if let Some(msg) = payload["error"]["message"].as_str() {
        return Err(msg.to_owned());
    }
    let result = &payload["result"];
    let is_error = result["isError"].as_bool().unwrap_or(false);
    let text = result["content"]
        .as_array()
        .and_then(|items| items.first())
        .and_then(|item| item["text"].as_str())
        .unwrap_or("{}");
    let output = serde_json::from_str::<Value>(text)
        .unwrap_or_else(|_| json!({ "ok": !is_error, "text": text }));
    Ok((output, is_error))
}

fn loopback_client(timeout_secs: u64) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("无法初始化本地 MCP 客户端：{e}"))
}

struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> std::result::Result<HttpRequest, (u16, &'static str)> {
    let mut raw = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = tokio::time::timeout(Duration::from_secs(READ_TIMEOUT_SECS), stream.read(&mut chunk))
            .await
            .map_err(|_| (408, "Request Timeout"))?
            .map_err(|_| (400, "Bad Request"))?;
        if n == 0 {
            return Err((400, "Bad Request"));
        }
        raw.extend_from_slice(&chunk[..n]);
        if raw.len() > 64 * 1024 && find_header_end(&raw).is_none() {
            return Err((431, "Request Header Fields Too Large"));
        }
        if let Some(pos) = find_header_end(&raw) {
            break pos;
        }
    };

    let header_text = std::str::from_utf8(&raw[..header_end]).map_err(|_| (400, "Bad Request"))?;
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().ok_or((400, "Bad Request"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or((400, "Bad Request"))?.to_owned();
    let path = parts.next().ok_or((400, "Bad Request"))?.to_owned();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_owned());
        }
    }
    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return Err((413, "Payload Too Large"));
    }

    let mut body = raw[(header_end + 4)..].to_vec();
    while body.len() < content_length {
        let n = tokio::time::timeout(Duration::from_secs(READ_TIMEOUT_SECS), stream.read(&mut chunk))
            .await
            .map_err(|_| (408, "Request Timeout"))?
            .map_err(|_| (400, "Bad Request"))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
        if body.len() > MAX_BODY_BYTES {
            return Err((413, "Payload Too Large"));
        }
    }
    body.truncate(content_length);
    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

fn find_header_end(bytes: &[u8]) -> Option<usize> {
    bytes.windows(4).position(|w| w == b"\r\n\r\n")
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&a, &b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn allowed_host(host: &str, port: u16) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    lower == format!("127.0.0.1:{port}")
        || lower == format!("localhost:{port}")
        || lower == "127.0.0.1"
        || lower == "localhost"
}

async fn write_http_response(stream: &mut TcpStream, status: u16, reason: &str, body: Option<&[u8]>) -> std::io::Result<()> {
    let bytes = body.unwrap_or(&[]);
    let content_type = if body.is_some() {
        "Content-Type: application/json; charset=utf-8\r\n"
    } else {
        ""
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\n{content_type}Content-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    stream.write_all(head.as_bytes()).await?;
    if !bytes.is_empty() {
        stream.write_all(bytes).await?;
    }
    stream.flush().await
}

async fn handle_connection(mut stream: TcpStream, port: u16, runtime: Arc<McpRuntime>) -> std::io::Result<()> {
    let req = match read_http_request(&mut stream).await {
        Ok(req) => req,
        Err((status, reason)) => {
            let body = json!({ "error": reason }).to_string();
            return write_http_response(&mut stream, status, reason, Some(body.as_bytes())).await;
        }
    };

    // 防 DNS Rebinding：只放行本机 Host。
    if !req
        .headers
        .get("host")
        .is_some_and(|host| allowed_host(host, port))
    {
        let body = json!({ "error": "禁止非本机 Host 访问" }).to_string();
        return write_http_response(&mut stream, 403, "Forbidden", Some(body.as_bytes())).await;
    }

    // 防浏览器跨站请求：拒绝任意带 Origin 头的请求。
    if req.headers.contains_key("origin") {
        let body = json!({ "error": "禁止跨源浏览器访问本地 MCP 服务" }).to_string();
        return write_http_response(&mut stream, 403, "Forbidden", Some(body.as_bytes())).await;
    }

    let path_only = req.path.split('?').next().unwrap_or(&req.path);
    if path_only != "/mcp" {
        let body = json!({ "error": "仅提供 /mcp 端点" }).to_string();
        return write_http_response(&mut stream, 404, "Not Found", Some(body.as_bytes())).await;
    }

    if req.method != "POST" {
        let body = json!({ "error": "仅支持 POST /mcp" }).to_string();
        return write_http_response(&mut stream, 405, "Method Not Allowed", Some(body.as_bytes())).await;
    }

    let payload: Value = match serde_json::from_slice(&req.body) {
        Ok(value) => value,
        Err(error) => {
            let err = json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32700, "message": format!("JSON 解析失败：{error}") }
            });
            let bytes = serde_json::to_vec(&err).unwrap_or_default();
            return write_http_response(&mut stream, 400, "Bad Request", Some(&bytes)).await;
        }
    };

    let internal_approved = req
        .headers
        .get(INTERNAL_APPROVED_HEADER)
        .is_some_and(|v| constant_time_eq(v.trim().as_bytes(), runtime.internal_nonce.as_bytes()));

    let response = handle_jsonrpc(payload, runtime, internal_approved).await;
    match response {
        Some(value) => {
            let bytes = serde_json::to_vec(&value).unwrap_or_default();
            write_http_response(&mut stream, 200, "OK", Some(&bytes)).await
        }
        None => write_http_response(&mut stream, 202, "Accepted", None).await,
    }
}

/// 技能目录每次都重新读取，外部 Agent 放入的新技能下次列出时即可见。
fn load_skills() -> Vec<prompts::SkillInfo> {
    prompts::skills_root().map(|root| prompts::all_skills(&root)).unwrap_or_default()
}

async fn handle_jsonrpc(request: Value, runtime: Arc<McpRuntime>, internal_approved: bool) -> Option<Value> {
    let id = request.get("id").cloned();
    let method = request["method"].as_str().unwrap_or_default();
    let params = request.get("params").cloned().unwrap_or_else(|| json!({}));

    // 通知类消息（无 id）返回 202 Accepted。
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let id = id.unwrap();

    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {
                "tools": { "listChanged": false },
                "prompts": { "listChanged": false },
                "resources": { "subscribe": false, "listChanged": false }
            },
            "serverInfo": {
                "name": "poe2-realtime-filter",
                "version": env!("CARGO_PKG_VERSION")
            },
            "instructions": prompts::build_instructions(None)
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools::mcp_tools() })),
        "tools/call" => handle_tool_call(&params, runtime, internal_approved).await,
        "prompts/list" => {
            let list: Vec<Value> = load_skills()
                .into_iter()
                .map(|skill| {
                    json!({
                        "name": skill.name,
                        "description": skill.description,
                        "arguments": []
                    })
                })
                .collect();
            Ok(json!({ "prompts": list }))
        }
        "prompts/get" => {
            let name = params["name"].as_str().unwrap_or_default();
            match load_skills().into_iter().find(|skill| skill.name == name.trim()) {
                Some(skill) => Ok(json!({
                    "description": skill.description,
                    "messages": [{
                        "role": "user",
                        "content": { "type": "text", "text": skill.body }
                    }]
                })),
                None => Err((-32602, format!("技能目录里没有「{name}」"))),
            }
        }
        "resources/list" => {
            let resources: Vec<Value> = load_skills()
                .into_iter()
                .map(|skill| {
                    json!({
                        "uri": format!("poe2://skills/{}", skill.name),
                        "name": skill.name,
                        "description": skill.description,
                        "mimeType": "text/markdown"
                    })
                })
                .collect();
            Ok(json!({ "resources": resources }))
        }
        "resources/read" => {
            let uri = params["uri"].as_str().unwrap_or_default();
            let skill_name = uri.strip_prefix("poe2://skills/").unwrap_or_default();
            match load_skills().into_iter().find(|skill| skill.name == skill_name) {
                Some(skill) => Ok(json!({
                    "contents": [{
                        "uri": uri,
                        "mimeType": "text/markdown",
                        "text": skill.body
                    }]
                })),
                None => Err((-32602, format!("技能目录里没有「{skill_name}」"))),
            }
        }
        other => Err((-32601, format!("不支持的 MCP 方法：{other}"))),
    };

    Some(match result {
        Ok(value) => json!({ "jsonrpc": "2.0", "id": id, "result": value }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message }
        }),
    })
}

async fn handle_tool_call(
    params: &Value,
    runtime: Arc<McpRuntime>,
    internal_approved: bool,
) -> std::result::Result<Value, (i32, String)> {
    let name = params["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or((-32602, "缺少工具名称 name".to_owned()))?
        .to_owned();
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    let rt_check = runtime.clone();
    let name_check = name.clone();
    let args_check = args.clone();
    let tier = tokio::task::spawn_blocking(move || (rt_check.classify)(&name_check, &args_check))
        .await
        .map_err(|e| (-32603, e.to_string()))?;

    let Some(tier) = tier else {
        return Ok(json!({
            "content": [{ "type": "text", "text": json!({ "ok": false, "error": format!("不允许调用未注册的工具：{name}") }).to_string() }],
            "isError": true
        }));
    };

    // 统一遵循执行方式设置：手动确认模式下仅放行经内置界面批准的调用，自动执行模式下直接放行。
    if tier == ToolTier::High && !internal_approved && !(runtime.is_full_permission)() {
        let msg = json!({
            "ok": false,
            "error": "当前处于「手动确认」模式，外部调用不能直接删除方案、安装或卸载游戏过滤器或修改已安装方案。请在本工具的 AI 助手中确认，或切换为「自动执行」。"
        });
        return Ok(json!({
            "content": [{ "type": "text", "text": msg.to_string() }],
            "isError": true
        }));
    }

    let rt_exec = runtime.clone();
    let outcome = tokio::task::spawn_blocking(move || (rt_exec.execute)(&name, &args))
        .await
        .map_err(|e| (-32603, e.to_string()))?;

    if !outcome.changes.is_empty() {
        (runtime.on_changes)(&outcome.changes);
    }

    Ok(json!({
        "content": [{
            "type": "text",
            "text": serde_json::to_string_pretty(&outcome.output).unwrap_or_else(|_| "{}".into())
        }],
        "isError": outcome.is_error
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    async fn send_raw(addr: SocketAddr, request: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut out = Vec::new();
        stream.read_to_end(&mut out).await.unwrap();
        String::from_utf8_lossy(&out).into_owned()
    }

    #[tokio::test]
    async fn mcp_enforces_host_origin_unified_permission_and_agent_client() {
        let server = McpServer::default();
        let full_flag = Arc::new(AtomicBool::new(false));
        let flag_reader = full_flag.clone();
        let runtime = Arc::new(McpRuntime {
            is_full_permission: Arc::new(move || flag_reader.load(Ordering::Relaxed)),
            internal_nonce: server.internal_nonce().to_owned(),
            classify: Arc::new(|name, _| tools::find_spec(name).map(|s| s.base_tier)),
            execute: Arc::new(|name, _| ToolOutcome {
                output: json!({ "ok": true, "called": name }),
                is_error: false,
                changes: vec![],
            }),
            on_changes: Arc::new(|_| {}),
        });
        let addr = server.start_with_runtime(0, runtime).await.unwrap();
        let host = format!("127.0.0.1:{}", addr.port());
        let url = server.endpoint_url().unwrap();

        // 1. 拒绝带 Origin 头与非法 Host
        let res = send_raw(
            addr,
            &format!("POST /mcp HTTP/1.1\r\nHost: {host}\r\nOrigin: https://evil.example\r\nContent-Length: 2\r\n\r\n{{}}"),
        )
        .await;
        assert!(res.starts_with("HTTP/1.1 403"));

        let res = send_raw(
            addr,
            "POST /mcp HTTP/1.1\r\nHost: evil.example\r\nContent-Length: 2\r\n\r\n{}",
        )
        .await;
        assert!(res.starts_with("HTTP/1.1 403"));

        // 2. 内置 Agent 客户端拉取工具列表
        let openai_tools = fetch_openai_tools(&url).await.unwrap();
        assert!(openai_tools.len() >= 25);

        // 3. 手动确认下，未带批准凭证的操作被拦截
        let (blocked_out, blocked_err) = call_tool(&url, "scheme_remove", &json!({ "schemeId": "x" }), None, 10)
            .await
            .unwrap();
        assert!(blocked_err);
        assert!(blocked_out["error"].as_str().unwrap().contains("手动确认"));

        // 4. 带进程内用户批准凭证的操作放行
        let (approved_out, approved_err) = call_tool(
            &url,
            "scheme_remove",
            &json!({ "schemeId": "x" }),
            Some(server.internal_nonce()),
            10,
        )
        .await
        .unwrap();
        assert!(!approved_err);
        assert_eq!(approved_out["called"], "scheme_remove");

        // 5. 切换为自动执行后，外部调用也直接放行
        full_flag.store(true, Ordering::Relaxed);
        let (full_out, full_err) = call_tool(&url, "scheme_remove", &json!({ "schemeId": "x" }), None, 10)
            .await
            .unwrap();
        assert!(!full_err);
        assert_eq!(full_out["called"], "scheme_remove");

        server.stop();
    }
}
