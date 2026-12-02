use crate::engine::Result;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

const REQUEST_TIMEOUT_SECS: u64 = 120;
const TEST_TIMEOUT_SECS: u64 = 25;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub context_window: Option<u64>,
    #[serde(default)]
    pub max_output_tokens: Option<u64>,
    #[serde(default)]
    pub input_types: Vec<String>,
    #[serde(default)]
    pub native_web_search: bool,
    #[serde(default)]
    pub mid_conversation_system: bool,
    #[serde(default)]
    pub reasoning_levels: Vec<String>,
    #[serde(default)]
    pub default_reasoning: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelToolCall {
    pub call_id: String,
    pub name: String,
    pub arguments_raw: String,
}

#[derive(Clone, Debug, Default)]
pub struct ModelTurnResult {
    pub text: String,
    pub reasoning: String,
    /// 可直接回传进下一轮 Responses API `input` 的 `reasoning` 项（满足 DeepSeek 思考模式多轮约束）。
    pub reasoning_items: Vec<Value>,
    /// 服务端内置工具（如 `web_search_call`）的输出项，可回传进后续 `input` 并在界面展示步骤轨迹。
    pub server_items: Vec<Value>,
    pub tool_calls: Vec<ModelToolCall>,
}

/// 服务端内置工具（如 `web_search_call`）在流式过程中的状态事件。
#[derive(Clone, Debug)]
pub struct ServerToolEvent {
    pub call_id: String,
    pub status: &'static str,
    pub item: Value,
}

/// 增量解析 OpenAI Responses API 的 SSE 字节流。
/// 兼容：空帧/keep-alive 跳过、分块 UTF-8 截断、思考流（`reasoning_text.delta`）、服务端内置检索事件（`web_search_call`）以及兼容网关漏发 `response.completed` 时的回退收尾。
#[derive(Default)]
pub struct SseParser {
    raw_buffer: Vec<u8>,
    current_event: String,
    data_lines: Vec<String>,
    text: String,
    reasoning: String,
    /// 按 output_index 或 item_id 跟踪流式中的工具调用。
    pending_calls: BTreeMap<String, (String, String, String)>,
    completed_calls: Vec<ModelToolCall>,
    completed_reasoning_items: Vec<Value>,
    completed_server_items: Vec<Value>,
    final_output: Option<Vec<Value>>,
    error: Option<String>,
}

impl SseParser {
    pub fn push_bytes(
        &mut self,
        bytes: &[u8],
        on_delta: &mut impl FnMut(&str),
        on_reasoning_delta: &mut impl FnMut(&str),
        on_server_tool: &mut impl FnMut(ServerToolEvent),
    ) -> Result<()> {
        self.raw_buffer.extend_from_slice(bytes);
        while let Some(newline) = self.raw_buffer.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = self.raw_buffer.drain(..=newline).collect();
            let trimmed = line_bytes
                .strip_suffix(b"\n")
                .unwrap_or(&line_bytes);
            let trimmed = trimmed.strip_suffix(b"\r").unwrap_or(trimmed);
            let line = String::from_utf8_lossy(trimmed);
            self.handle_line(&line, on_delta, on_reasoning_delta, on_server_tool)?;
        }
        Ok(())
    }

    pub fn finish(
        mut self,
        on_delta: &mut impl FnMut(&str),
        on_reasoning_delta: &mut impl FnMut(&str),
        on_server_tool: &mut impl FnMut(ServerToolEvent),
    ) -> Result<ModelTurnResult> {
        if !self.raw_buffer.is_empty() {
            let tail = std::mem::take(&mut self.raw_buffer);
            let trimmed = tail.strip_suffix(b"\r").unwrap_or(&tail);
            let line = String::from_utf8_lossy(trimmed);
            self.handle_line(&line, on_delta, on_reasoning_delta, on_server_tool)?;
        }
        self.flush_event(on_delta, on_reasoning_delta, on_server_tool)?;
        if let Some(error) = self.error {
            return Err(error);
        }
        if let Some(output) = self.final_output {
            return Ok(extract_from_output(&output, &self.text, &self.reasoning));
        }
        // 兼容未发送 `response.completed` 的第三方网关：用已收齐的项兜底。
        let mut tool_calls = self.completed_calls;
        if tool_calls.is_empty() && !self.pending_calls.is_empty() {
            for (_, (call_id, name, arguments_raw)) in self.pending_calls {
                if !call_id.is_empty() && !name.is_empty() {
                    tool_calls.push(ModelToolCall {
                        call_id,
                        name,
                        arguments_raw,
                    });
                }
            }
        }
        let mut reasoning_items = self.completed_reasoning_items;
        if reasoning_items.is_empty() && !self.reasoning.is_empty() {
            reasoning_items.push(json!({
                "type": "reasoning",
                "content": [{ "type": "reasoning_text", "text": self.reasoning }]
            }));
        }
        Ok(ModelTurnResult {
            text: self.text,
            reasoning: self.reasoning,
            reasoning_items,
            server_items: self.completed_server_items,
            tool_calls,
        })
    }

    fn handle_line(
        &mut self,
        line: &str,
        on_delta: &mut impl FnMut(&str),
        on_reasoning_delta: &mut impl FnMut(&str),
        on_server_tool: &mut impl FnMut(ServerToolEvent),
    ) -> Result<()> {
        if line.is_empty() {
            return self.flush_event(on_delta, on_reasoning_delta, on_server_tool);
        }
        if line.starts_with(':') {
            // SSE 注释/keep-alive，直接跳过。
            return Ok(());
        }
        if let Some(value) = line.strip_prefix("event:") {
            self.current_event = value.trim().to_owned();
        } else if let Some(value) = line.strip_prefix("data:") {
            self.data_lines.push(value.trim_start().to_owned());
        }
        Ok(())
    }

    fn flush_event(
        &mut self,
        on_delta: &mut impl FnMut(&str),
        on_reasoning_delta: &mut impl FnMut(&str),
        on_server_tool: &mut impl FnMut(ServerToolEvent),
    ) -> Result<()> {
        if self.data_lines.is_empty() {
            self.current_event.clear();
            return Ok(());
        }
        let payload = self.data_lines.join("\n");
        let event_name = std::mem::take(&mut self.current_event);
        self.data_lines.clear();

        let trimmed = payload.trim();
        if trimmed.is_empty() || trimmed == "[DONE]" {
            return Ok(());
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            // 某些代理会发送纯文本 keep-alive 帧，忽略而非中断流。
            return Ok(());
        };
        let kind = value["type"].as_str().unwrap_or(event_name.as_str());
        match kind {
            "response.output_text.delta" => {
                if let Some(delta) = value["delta"].as_str() {
                    if !delta.is_empty() {
                        self.text.push_str(delta);
                        on_delta(delta);
                    }
                }
            }
            "response.reasoning_text.delta" | "response.reasoning_summary_text.delta" => {
                if let Some(delta) = value["delta"].as_str() {
                    if !delta.is_empty() {
                        self.reasoning.push_str(delta);
                        on_reasoning_delta(delta);
                    }
                }
            }
            "response.web_search_call.in_progress" | "response.web_search_call.searching" => {
                let call_id = value["item_id"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| value["output_index"].as_u64().map(|i| format!("ws_{i}")))
                    .unwrap_or_else(|| "ws_0".to_owned());
                on_server_tool(ServerToolEvent {
                    call_id,
                    status: "running",
                    item: value.clone(),
                });
            }
            "response.web_search_call.completed" => {
                let call_id = value["item_id"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| value["output_index"].as_u64().map(|i| format!("ws_{i}")))
                    .unwrap_or_else(|| "ws_0".to_owned());
                on_server_tool(ServerToolEvent {
                    call_id,
                    status: "done",
                    item: value.clone(),
                });
            }
            "response.output_item.added" => {
                let item = &value["item"];
                if item["type"] == "function_call" {
                    let key = item_tracking_key(&value, item);
                    let call_id = item["call_id"].as_str().unwrap_or_default().to_owned();
                    let name = item["name"].as_str().unwrap_or_default().to_owned();
                    let args = item["arguments"].as_str().unwrap_or_default().to_owned();
                    self.pending_calls.insert(key, (call_id, name, args));
                } else if item["type"] == "web_search_call" {
                    let call_id = item_tracking_key(&value, item);
                    on_server_tool(ServerToolEvent {
                        call_id,
                        status: "running",
                        item: item.clone(),
                    });
                }
            }
            "response.function_call_arguments.delta" => {
                let key = value["item_id"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| value["output_index"].as_u64().map(|i| i.to_string()))
                    .unwrap_or_default();
                if let (Some(delta), Some(entry)) = (value["delta"].as_str(), self.pending_calls.get_mut(&key)) {
                    entry.2.push_str(delta);
                }
            }
            "response.output_item.done" => {
                let item = &value["item"];
                if item["type"] == "function_call" {
                    let key = item_tracking_key(&value, item);
                    self.pending_calls.remove(&key);
                    if let Some(call) = parse_function_call(item) {
                        self.completed_calls.push(call);
                    }
                } else if item["type"] == "reasoning" {
                    if let Some(clean) = sanitize_reasoning_item(item) {
                        self.completed_reasoning_items.push(clean);
                    }
                } else if item["type"] == "web_search_call" {
                    let call_id = item_tracking_key(&value, item);
                    self.completed_server_items.push(item.clone());
                    on_server_tool(ServerToolEvent {
                        call_id,
                        status: "done",
                        item: item.clone(),
                    });
                }
            }
            "response.completed" | "response.incomplete" => {
                if let Some(output) = value["response"]["output"].as_array() {
                    self.final_output = Some(output.clone());
                }
            }
            "response.failed" => {
                let message = value["response"]["error"]["message"]
                    .as_str()
                    .or_else(|| value["error"]["message"].as_str())
                    .unwrap_or("模型响应失败");
                self.error = Some(message.to_owned());
            }
            "error" => {
                let message = value["error"]["message"]
                    .as_str()
                    .or_else(|| value["message"].as_str())
                    .unwrap_or("模型接口返回错误");
                self.error = Some(message.to_owned());
            }
            _ => {}
        }
        Ok(())
    }
}

fn item_tracking_key(event: &Value, item: &Value) -> String {
    item["id"]
        .as_str()
        .or_else(|| event["item_id"].as_str())
        .map(str::to_owned)
        .or_else(|| event["output_index"].as_u64().map(|i| i.to_string()))
        .unwrap_or_default()
}

fn parse_function_call(item: &Value) -> Option<ModelToolCall> {
    if item["type"] != "function_call" {
        return None;
    }
    let call_id = item["call_id"]
        .as_str()
        .or_else(|| item["id"].as_str())?
        .to_owned();
    let name = item["name"].as_str()?.to_owned();
    let arguments_raw = match &item["arguments"] {
        Value::String(text) => text.clone(),
        other if !other.is_null() => other.to_string(),
        _ => "{}".to_owned(),
    };
    Some(ModelToolCall {
        call_id,
        name,
        arguments_raw,
    })
}

/// 从 `reasoning` 输出项整理出可安全回传给 `input` 的结构（保留 DeepSeek `content` 或 OpenAI `summary`/`encrypted_content`）。
fn sanitize_reasoning_item(item: &Value) -> Option<Value> {
    if item["type"] != "reasoning" {
        return None;
    }
    let mut obj = serde_json::Map::new();
    obj.insert("type".into(), json!("reasoning"));
    let mut has_payload = false;
    if let Some(content) = item.get("content").and_then(Value::as_array) {
        if !content.is_empty() {
            obj.insert("content".into(), Value::Array(content.clone()));
            has_payload = true;
        }
    }
    if let Some(summary) = item.get("summary").and_then(Value::as_array) {
        if !summary.is_empty() {
            obj.insert("summary".into(), Value::Array(summary.clone()));
            has_payload = true;
        }
    }
    if let Some(enc) = item.get("encrypted_content").and_then(Value::as_str) {
        if !enc.is_empty() {
            obj.insert("encrypted_content".into(), json!(enc));
            has_payload = true;
        }
    }
    if !has_payload {
        return None;
    }
    if let Some(id) = item.get("id").and_then(Value::as_str) {
        if !id.is_empty() {
            obj.insert("id".into(), json!(id));
        }
    }
    Some(Value::Object(obj))
}

fn extract_reasoning_text(item: &Value) -> String {
    let mut buf = String::new();
    for field in ["content", "summary"] {
        if let Some(parts) = item.get(field).and_then(Value::as_array) {
            for part in parts {
                if let Some(text) = part["text"].as_str() {
                    if !text.is_empty() {
                        if !buf.is_empty() {
                            buf.push('\n');
                        }
                        buf.push_str(text);
                    }
                }
            }
        }
    }
    buf
}

/// 从完整的 `response.output` 数组中提取助手正文、思考过程、内置检索项与工具调用。
pub fn extract_from_output(output: &[Value], streamed_text: &str, streamed_reasoning: &str) -> ModelTurnResult {
    let mut text = String::new();
    let mut reasoning = String::new();
    let mut reasoning_items = Vec::new();
    let mut server_items = Vec::new();
    let mut tool_calls = Vec::new();
    for item in output {
        match item["type"].as_str() {
            Some("reasoning") => {
                let piece = extract_reasoning_text(item);
                if !piece.is_empty() {
                    if !reasoning.is_empty() {
                        reasoning.push_str("\n\n");
                    }
                    reasoning.push_str(&piece);
                }
                if let Some(clean) = sanitize_reasoning_item(item) {
                    reasoning_items.push(clean);
                }
            }
            Some("web_search_call") => {
                server_items.push(item.clone());
            }
            Some("message") => {
                if let Some(parts) = item["content"].as_array() {
                    for part in parts {
                        if matches!(part["type"].as_str(), Some("output_text" | "text")) {
                            if let Some(chunk) = part["text"].as_str() {
                                text.push_str(chunk);
                            }
                        }
                    }
                }
            }
            Some("function_call") => {
                if let Some(call) = parse_function_call(item) {
                    tool_calls.push(call);
                }
            }
            _ => {}
        }
    }
    if text.is_empty() && !streamed_text.is_empty() {
        text = streamed_text.to_owned();
    }
    if reasoning.is_empty() && !streamed_reasoning.is_empty() {
        reasoning = streamed_reasoning.to_owned();
    }
    if reasoning_items.is_empty() && !reasoning.is_empty() {
        reasoning_items.push(json!({
            "type": "reasoning",
            "content": [{ "type": "reasoning_text", "text": reasoning }]
        }));
    }
    ModelTurnResult {
        text,
        reasoning,
        reasoning_items,
        server_items,
        tool_calls,
    }
}

/// 判断报错是否为接口不支持内置 `{ "type": "web_search" }` 工具，便于无感回退到独立网络 API。
pub fn is_native_web_search_rejected(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("web_search")
        && (lower.contains("unsupported")
            || lower.contains("invalid")
            || lower.contains("not supported")
            || lower.contains("unknown tool")
            || lower.contains("cannot be declared")
            || lower.contains("400"))
}

fn parse_error_body(status: reqwest::StatusCode, body: &str) -> String {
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
        401 => "API 密钥无效或已失效（401）",
        403 => "接口拒绝访问（403）",
        404 => "接口地址不支持 OpenAI Responses API 或模型不存在（404）",
        429 => "请求过于频繁或额度不足（429）",
        500..=599 => "上游模型服务暂时异常",
        _ => "模型接口请求失败",
    };
    match detail {
        Some(msg) => format!("{prefix}：{msg}"),
        None => format!("{prefix}（HTTP {}）", status.as_u16()),
    }
}

/// 调用 OpenAI Responses API（`POST {base_url}/responses`），支持流式 SSE（正文、思考过程与内置网络检索）和非流式 JSON 兼容回退。
pub async fn call_responses(
    base_url: &str,
    api_key: &str,
    model: &str,
    reasoning_param: Option<&Value>,
    instructions: &str,
    input: &[Value],
    tools: &[Value],
    cancelled: &AtomicBool,
    mut on_delta: impl FnMut(&str),
    mut on_reasoning_delta: impl FnMut(&str),
    mut on_server_tool: impl FnMut(ServerToolEvent),
) -> Result<ModelTurnResult> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .user_agent("PoE2 Realtime Filter")
        .build()
        .map_err(|e| format!("无法初始化网络客户端：{e}"))?;
    let endpoint = format!("{}/responses", base_url.trim_end_matches('/'));
    let mut body = json!({
        "model": model,
        "instructions": instructions,
        "input": input,
        "tools": tools,
        "stream": true,
        "store": false,
    });
    if let Some(reasoning) = reasoning_param.filter(|v| !v.is_null()) {
        body["reasoning"] = reasoning.clone();
    }
    let mut response = client
        .post(&endpoint)
        .bearer_auth(api_key)
        .header("Accept", "text/event-stream, application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("无法连接模型接口：{e}"))?;

    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(parse_error_body(status, &text));
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();

    if content_type.contains("application/json") {
        let text = response.text().await.map_err(|e| format!("读取模型响应失败：{e}"))?;
        let parsed: Value = serde_json::from_str(&text).map_err(|e| format!("解析模型响应失败：{e}"))?;
        if let Some(message) = parsed["error"]["message"].as_str() {
            return Err(format!("模型接口返回错误：{message}"));
        }
        let output = parsed["output"]
            .as_array()
            .ok_or("模型响应缺少 output 字段，请确认接口支持 OpenAI Responses 格式")?;
        let result = extract_from_output(output, "", "");
        if !result.reasoning.is_empty() {
            on_reasoning_delta(&result.reasoning);
        }
        if !result.text.is_empty() {
            on_delta(&result.text);
        }
        return Ok(result);
    }

    let mut parser = SseParser::default();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("读取模型流式响应中断：{e}"))?
    {
        if cancelled.load(Ordering::Relaxed) {
            return Err("已停止生成".into());
        }
        parser.push_bytes(&chunk, &mut on_delta, &mut on_reasoning_delta, &mut on_server_tool)?;
    }
    parser.finish(&mut on_delta, &mut on_reasoning_delta, &mut on_server_tool)
}

/// 发送一次最小请求以验证 API 地址、密钥与模型是否支持 OpenAI Responses API。
pub async fn test_connection(base_url: &str, api_key: &str, model: &str) -> Result<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(TEST_TIMEOUT_SECS))
        .user_agent("PoE2 Realtime Filter")
        .build()
        .map_err(|e| format!("无法初始化网络客户端：{e}"))?;
    let endpoint = format!("{}/responses", base_url.trim_end_matches('/'));
    let body = json!({
        "model": model,
        "input": "Reply with OK.",
        "max_output_tokens": 16,
        "stream": false,
        "store": false,
    });
    let response = client
        .post(&endpoint)
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("无法连接接口：{e}"))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }
    let parsed: Value = serde_json::from_str(&text).map_err(|e| format!("接口返回的不是有效 JSON：{e}"))?;
    let used_model = parsed["model"].as_str().unwrap_or(model);
    if parsed["output"].as_array().is_some() || parsed["output_text"].is_string() {
        Ok(format!("连接正常（模型：{used_model}）"))
    } else {
        Err("接口未返回 OpenAI Responses 格式的 output 字段".into())
    }
}

/// 解析 `/models` 返回的 JSON 列表（兼容 OpenAI / DeepSeek 的 `{ data: [...] }` 及纯数组格式）。
pub fn parse_models_response(parsed: &Value, base_url: &str) -> Result<Vec<ModelOption>> {
    let entries = parsed["data"]
        .as_array()
        .or_else(|| parsed.as_array())
        .ok_or("接口未返回可用的模型列表")?;
    let mut seen = BTreeSet::new();
    let mut models = Vec::new();
    for entry in entries {
        let Some(id) = entry["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        if !seen.insert(id.to_owned()) {
            continue;
        }
        let name = entry["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_owned();
        let context_window = entry["context_window"].as_u64();
        let max_output_tokens = entry["max_output_tokens"].as_u64();
        let mut input_types = vec!["text".to_owned()];
        if let Some(modalities) = entry["input_modalities"].as_array() {
            for modality in modalities.iter().filter_map(Value::as_str) {
                let lower = modality.trim().to_ascii_lowercase();
                if matches!(lower.as_str(), "image" | "video" | "pdf") && !input_types.contains(&lower) {
                    input_types.push(lower);
                }
            }
        }
        let reasoning_levels = entry["effort"]["supported_levels"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let default_reasoning = entry["effort"]["default_level"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let native_web_search = crate::ai::web::supports_native_web_search(base_url, id);
        let mid_conversation_system =
            entry["api_capabilities"]["anthropic_messages"]["system_prompt_update"].as_str() == Some("in-history");
        models.push(ModelOption {
            id: id.to_owned(),
            name,
            context_window,
            max_output_tokens,
            input_types,
            native_web_search,
            mid_conversation_system,
            reasoning_levels,
            default_reasoning,
        });
    }
    if models.is_empty() {
        return Err("接口返回的模型列表为空".into());
    }
    Ok(models)
}

/// 从 `GET {base_url}/models` 拉取可用模型列表。
pub async fn list_models(base_url: &str, api_key: &str) -> Result<Vec<ModelOption>> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(TEST_TIMEOUT_SECS))
        .user_agent("PoE2 Realtime Filter")
        .build()
        .map_err(|e| format!("无法初始化网络客户端：{e}"))?;
    let endpoint = format!("{}/models", base_url.trim_end_matches('/'));
    let response = client
        .get(&endpoint)
        .bearer_auth(api_key)
        .send()
        .await
        .map_err(|e| format!("无法获取模型列表：{e}"))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }
    let parsed: Value = serde_json::from_str(&text).map_err(|e| format!("模型列表 JSON 解析失败：{e}"))?;
    parse_models_response(&parsed, base_url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_split_sse_text_reasoning_tool_calls_and_keepalives() {
        let stream = concat!(
            ": keep-alive\n\n",
            "data: ping\n\n",
            "event: response.reasoning_text.delta\n",
            "data: {\"type\":\"response.reasoning_text.delta\",\"delta\":\"先查\"}\n\n",
            "event: response.reasoning_text.delta\n",
            "data: {\"type\":\"response.reasoning_text.delta\",\"delta\":\"目录\"}\n\n",
            "event: response.output_text.delta\n",
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"正在查询\"}\n\n",
            "event: response.output_text.delta\n",
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"目录…\"}\n\n",
            "event: response.output_item.added\n",
            "data: {\"type\":\"response.output_item.added\",\"output_index\":1,\"item\":{\"id\":\"fc_1\",\"type\":\"function_call\",\"call_id\":\"call_abc\",\"name\":\"catalog_search\",\"arguments\":\"\"}}\n\n",
            "event: response.function_call_arguments.delta\n",
            "data: {\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc_1\",\"delta\":\"{\\\"query\\\":\\\"神圣石\\\"}\"}\n\n",
            "event: response.output_item.done\n",
            "data: {\"type\":\"response.output_item.done\",\"output_index\":1,\"item\":{\"id\":\"fc_1\",\"type\":\"function_call\",\"call_id\":\"call_abc\",\"name\":\"catalog_search\",\"arguments\":\"{\\\"query\\\":\\\"神圣石\\\"}\"}}\n\n",
            "event: response.completed\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"type\":\"reasoning\",\"id\":\"rs_1\",\"status\":\"completed\",\"content\":[{\"type\":\"reasoning_text\",\"text\":\"先查目录\"}]},{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"正在查询目录…\"}]},{\"type\":\"function_call\",\"call_id\":\"call_abc\",\"name\":\"catalog_search\",\"arguments\":\"{\\\"query\\\":\\\"神圣石\\\"}\"}]}}\n\n"
        );
        let mut parser = SseParser::default();
        let mut streamed = String::new();
        let mut streamed_reasoning = String::new();
        // 故意按 17 字节小块切分以验证边界拼接。
        for chunk in stream.as_bytes().chunks(17) {
            parser
                .push_bytes(chunk, &mut |d| streamed.push_str(d), &mut |r| streamed_reasoning.push_str(r), &mut |_| {})
                .unwrap();
        }
        let result = parser
            .finish(&mut |d| streamed.push_str(d), &mut |r| streamed_reasoning.push_str(r), &mut |_| {})
            .unwrap();
        assert_eq!(streamed, "正在查询目录…");
        assert_eq!(streamed_reasoning, "先查目录");
        assert_eq!(result.text, "正在查询目录…");
        assert_eq!(result.reasoning, "先查目录");
        assert_eq!(result.reasoning_items.len(), 1);
        assert_eq!(result.reasoning_items[0]["type"], "reasoning");
        assert_eq!(result.reasoning_items[0]["content"][0]["text"], "先查目录");
        assert_eq!(result.tool_calls.len(), 1);
        assert_eq!(result.tool_calls[0].call_id, "call_abc");
        assert_eq!(result.tool_calls[0].name, "catalog_search");
    }

    #[test]
    fn falls_back_gracefully_when_gateway_omits_response_completed() {
        let stream = concat!(
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已完成\"}\n\n",
            "data: {\"type\":\"response.output_item.done\",\"output_index\":1,\"item\":{\"id\":\"fc_2\",\"type\":\"function_call\",\"call_id\":\"call_2\",\"name\":\"scheme_list\",\"arguments\":\"{}\"}}\n\n",
            "data: [DONE]\n\n"
        );
        let mut parser = SseParser::default();
        let mut streamed = String::new();
        parser.push_bytes(stream.as_bytes(), &mut |d| streamed.push_str(d), &mut |_| {}, &mut |_| {}).unwrap();
        let result = parser.finish(&mut |d| streamed.push_str(d), &mut |_| {}, &mut |_| {}).unwrap();
        assert_eq!(result.text, "已完成");
        assert_eq!(result.tool_calls.len(), 1);
        assert_eq!(result.tool_calls[0].name, "scheme_list");
    }

    #[test]
    fn surfaces_response_failed_errors() {
        let stream = "data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"message\":\"context_length_exceeded\"}}}\n\n";
        let mut parser = SseParser::default();
        parser.push_bytes(stream.as_bytes(), &mut |_| {}, &mut |_| {}, &mut |_| {}).unwrap();
        let err = parser.finish(&mut |_| {}, &mut |_| {}, &mut |_| {}).unwrap_err();
        assert!(err.contains("context_length_exceeded"));
    }

    #[test]
    fn parses_server_web_search_call_events_and_items() {
        let stream = concat!(
            "data: {\"type\":\"response.web_search_call.searching\",\"item_id\":\"ws_1\"}\n\n",
            "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"ws_1\",\"type\":\"web_search_call\",\"status\":\"completed\",\"action\":{\"type\":\"search\",\"queries\":[\"poe2 0.5 patch notes\"]}}}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"id\":\"ws_1\",\"type\":\"web_search_call\",\"status\":\"completed\",\"action\":{\"type\":\"search\",\"queries\":[\"poe2 0.5 patch notes\"]}},{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"已查到补丁说明。\"}]}]}}\n\n"
        );
        let mut parser = SseParser::default();
        let mut server_events = Vec::new();
        parser
            .push_bytes(stream.as_bytes(), &mut |_| {}, &mut |_| {}, &mut |ev| server_events.push(ev))
            .unwrap();
        let result = parser.finish(&mut |_| {}, &mut |_| {}, &mut |ev| server_events.push(ev)).unwrap();
        assert_eq!(server_events.len(), 2);
        assert_eq!(result.server_items.len(), 1);
        assert_eq!(result.server_items[0]["type"], "web_search_call");
        assert_eq!(result.text, "已查到补丁说明。");
    }

    #[test]
    fn parses_deepseek_and_openai_models_list() {
        let body = json!({
            "object": "list",
            "data": [
                {
                    "id": "deepseek-flash",
                    "name": "DeepSeek-V4.1-Flash",
                    "effort": { "supported_levels": ["low", "high", "max"], "default_level": "high" }
                },
                { "id": "deepseek-v4-pro", "name": "DeepSeek-V4-Pro" },
                { "id": "deepseek-flash", "name": "duplicate" }
            ]
        });
        let models = parse_models_response(&body, "https://api.deepseek.com").unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "deepseek-flash");
        assert_eq!(models[0].name, "DeepSeek-V4.1-Flash");
        assert_eq!(models[0].reasoning_levels, vec!["low", "high", "max"]);
        assert_eq!(models[0].default_reasoning.as_deref(), Some("high"));
        assert!(!models[0].native_web_search);
        assert_eq!(models[1].id, "deepseek-v4-pro");
        assert!(models[1].native_web_search);
    }
}
