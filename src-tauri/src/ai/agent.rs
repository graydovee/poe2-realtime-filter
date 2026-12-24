use crate::{
    ai::{
        config::{AiConfig, ApprovalMode},
        mcp::{self, McpServer},
        prompts, responses,
        session::{
            build_responses_input, now_millis, title_from_prompt, AiMessage, AiSession,
            AiToolTrace, SessionStore, ToolTraceStatus,
        },
        tools::{self, DataChange, ToolEnv, ToolOutcome, ToolTier, UiContext},
        web,
    },
    engine::Result,
    i18n,
    Desktop,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;
use uuid::Uuid;

const TOOL_TIMEOUT_SECS: u64 = 30;

/// 实时发往前端（`ai-event`）的运行事件。
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentEvent {
    #[serde(rename_all = "camelCase")]
    RunStarted {
        run_id: String,
        session_id: String,
        message_id: String,
    },
    #[serde(rename_all = "camelCase")]
    TextDelta {
        run_id: String,
        session_id: String,
        message_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    ReasoningDelta {
        run_id: String,
        session_id: String,
        message_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolUpdated {
        run_id: String,
        session_id: String,
        message_id: String,
        trace: AiToolTrace,
    },
    #[serde(rename_all = "camelCase")]
    ApprovalRequired {
        run_id: String,
        session_id: String,
        message_id: String,
        call_id: String,
        name: String,
        title: String,
        detail: String,
        arguments: Value,
    },
    #[serde(rename_all = "camelCase")]
    RunFinished {
        run_id: String,
        session_id: String,
        session: AiSession,
    },
    #[serde(rename_all = "camelCase")]
    RunError {
        run_id: String,
        session_id: String,
        error: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        session: AiSession,
    },
}

/// 活跃的 Agent 运行句柄，供取消与审批操作使用。
pub struct ActiveRun {
    pub run_id: String,
    pub cancelled: Arc<AtomicBool>,
    pub approvals: Arc<Mutex<HashMap<String, oneshot::Sender<bool>>>>,
}

impl ActiveRun {
    pub fn new(run_id: String) -> Self {
        Self {
            run_id,
            cancelled: Arc::new(AtomicBool::new(false)),
            approvals: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        if let Ok(mut pending) = self.approvals.lock() {
            for (_, tx) in pending.drain() {
                let _ = tx.send(false);
            }
        }
    }

    pub fn resolve_approval(&self, call_id: &str, approved: bool) -> Result<()> {
        let sender = self
            .approvals
            .lock()
            .map_err(|e| e.to_string())?
            .remove(call_id)
            .ok_or_else(|| i18n::ai_err_approval_expired(i18n::current_locale()))?;
        let _ = sender.send(approved);
        Ok(())
    }
}

/// 重复调用与连续出错守卫：打破模型在同一工具或报错上的无效死循环。
#[derive(Default)]
pub struct RepeatGuard {
    last_signature: String,
    repeat_count: u8,
    consecutive_errors: u8,
}

impl RepeatGuard {
    pub fn record(&mut self, name: &str, args: &Value, is_error: bool) -> Option<&'static str> {
        let signature = format!("{name}:{}", serde_json::to_string(args).unwrap_or_default());
        if signature == self.last_signature {
            self.repeat_count = self.repeat_count.saturating_add(1);
        } else {
            self.last_signature = signature;
            self.repeat_count = 1;
        }
        if is_error {
            self.consecutive_errors = self.consecutive_errors.saturating_add(1);
        } else {
            self.consecutive_errors = 0;
        }
        if self.repeat_count >= 3 {
            Some("提示：已连续多次使用完全相同的参数调用同一工具，请直接基于现有结果调整策略或回复用户，不要重复调用。")
        } else if self.consecutive_errors >= 3 {
            Some("提示：工具已连续多次返回错误，请先核对参数或向用户说明阻塞原因，不要继续盲目重试。")
        } else {
            None
        }
    }

    /// 连续 6 次完全相同的调用或连续 6 次工具错误时，判定为无效死循环并主动中止。
    pub fn is_stuck(&self) -> bool {
        self.repeat_count >= 6 || self.consecutive_errors >= 6
    }
}

fn emit_event(app: &AppHandle, event: &AgentEvent) {
    let _ = app.emit("ai-event", event);
}

pub fn emit_data_changes(app: &AppHandle, changes: &[DataChange]) {
    let mut touched_library = false;
    for change in changes {
        if matches!(change, DataChange::Library { .. }) {
            touched_library = true;
        }
        let _ = app.emit("ai-data-changed", change);
    }
    if touched_library {
        let _ = app.emit("local-refresh", json!({ "source": "ai" }));
    }
}

/// 在后台执行一轮完整的 Agent Loop，默认通过本机 PoE2 Filter MCP 服务发现并调用工具。
pub fn spawn_turn(
    app: AppHandle,
    session_store: Arc<SessionStore>,
    mcp: Arc<McpServer>,
    active_slot: Arc<Mutex<Option<Arc<ActiveRun>>>>,
    config: AiConfig,
    mut session: AiSession,
    user_text: String,
    ui_context: Option<UiContext>,
) -> Result<(String, AiSession)> {
    let locale = i18n::current_locale();
    let api_key = config
        .api_key
        .clone()
        .filter(|k| !k.trim().is_empty())
        .ok_or_else(|| i18n::ai_err_no_api_key(locale))?;
    if config.model.trim().is_empty() {
        return Err(i18n::ai_err_no_model(locale).into());
    }
    let prompt_text = user_text.trim();
    if prompt_text.is_empty() {
        return Err(i18n::ai_err_empty_message(locale).into());
    }

    let run_id = Uuid::new_v4().to_string();
    let run = Arc::new(ActiveRun::new(run_id.clone()));
    {
        let mut slot = active_slot.lock().map_err(|e| e.to_string())?;
        if slot.is_some() {
            return Err(i18n::ai_err_busy(locale).into());
        }
        *slot = Some(run.clone());
    }

    let now = now_millis();
    if session.messages.is_empty() && i18n::is_default_chat_title(&session.title) {
        session.title = title_from_prompt(prompt_text);
    }
    session.messages.push(AiMessage {
        id: Uuid::new_v4().to_string(),
        role: "user".into(),
        text: prompt_text.to_owned(),
        reasoning: String::new(),
        tool_calls: vec![],
        created_at: now,
        error: None,
    });
    session.updated_at = now;
    if let Err(error) = session_store.save(&session) {
        if let Ok(mut slot) = active_slot.lock() {
            *slot = None;
        }
        return Err(error);
    }
    let snapshot_after_user = session.clone();

    // 后台任务用自己的 run_id 副本，返回给调用方的所有权不受影响。
    let task_run_id = run_id.clone();
    tauri::async_runtime::spawn(async move {
        let run_id = task_run_id;
        let assistant_id = Uuid::new_v4().to_string();
        emit_event(
            &app,
            &AgentEvent::RunStarted {
                run_id: run_id.clone(),
                session_id: session.id.clone(),
                message_id: assistant_id.clone(),
            },
        );

        let context_summary = ui_context.as_ref().map(UiContext::summarize);
        // 技能目录每轮重新读取，放入的新技能下一轮即可用。
        let skills_root = prompts::skills_root().unwrap_or_default();
        // 默认通过本机运行中的 PoE2 Filter MCP 获取工具列表；若尚未就绪则回退到同源工具定义。
        let mcp_url = mcp.endpoint_url();
        let base_tool_defs = match mcp_url.as_deref() {
            Some(url) => mcp::fetch_openai_tools(url)
                .await
                .unwrap_or_else(|_| tools::openai_tools()),
            None => tools::openai_tools(),
        };
        let web_api_key = config.effective_web_api_key();
        let mut use_native_search = config.web_search_enabled && config.active_native_web_search();
        let reasoning_param = config.resolve_reasoning_param();

        let build_turn_config = |native: bool| -> (String, Vec<Value>) {
            let mut defs = base_tool_defs.clone();
            let web_note = if !config.web_search_enabled {
                None
            } else if native {
                defs.push(json!({ "type": "web_search" }));
                if web_api_key.is_some() {
                    defs.push(web::web_fetch_tool_def());
                }
                Some(
                    "已开启联网搜索：当前模型支持内置网络检索，请优先直接使用内置 `web_search` 检索公开网页；如需读取指定网页完整 Markdown 正文可调用 `web_fetch`。本工具内的物品 ID、词缀 ID、方案规则与实时行情仍须以内置工具为准。",
                )
            } else {
                defs.push(web::web_search_tool_def());
                defs.push(web::web_fetch_tool_def());
                Some(
                    "已开启联网搜索：请使用 `web_search`（DeepSeek Search API）检索公开网页信息，并使用 `web_fetch`（DeepSeek Fetch API）读取指定网页正文。本工具内的物品 ID、词缀 ID、方案规则与实时行情仍须以内置工具为准。",
                )
            };
            (
                prompts::build_instructions_for_locale(
                    &skills_root,
                    locale,
                    context_summary.as_deref(),
                    web_note,
                ),
                defs,
            )
        };

        let (mut instructions, mut tool_defs) = build_turn_config(use_native_search);
        let mut input = build_responses_input(&session);

        let mut assistant = AiMessage {
            id: assistant_id.clone(),
            role: "assistant".into(),
            text: String::new(),
            reasoning: String::new(),
            tool_calls: Vec::new(),
            created_at: now_millis(),
            error: None,
        };
        let mut guard = RepeatGuard::default();
        let mut run_error: Option<String> = None;
        let mut run_error_code: Option<String> = None;

        for step in 0usize.. {
            if run.cancelled.load(Ordering::Relaxed) {
                run_error = Some(i18n::ai_stopped(locale).into());
                run_error_code = Some("stopped".into());
                break;
            }
            if step > 0 && !assistant.text.is_empty() && !assistant.text.ends_with('\n') {
                assistant.text.push_str("\n\n");
                emit_event(
                    &app,
                    &AgentEvent::TextDelta {
                        run_id: run_id.clone(),
                        session_id: session.id.clone(),
                        message_id: assistant_id.clone(),
                        delta: "\n\n".into(),
                    },
                );
            }
            if step > 0 && !assistant.reasoning.is_empty() && !assistant.reasoning.ends_with('\n') {
                assistant.reasoning.push_str("\n\n");
                emit_event(
                    &app,
                    &AgentEvent::ReasoningDelta {
                        run_id: run_id.clone(),
                        session_id: session.id.clone(),
                        message_id: assistant_id.clone(),
                        delta: "\n\n".into(),
                    },
                );
            }

            let step_result = loop {
                let app_for_delta = app.clone();
                let run_id_for_delta = run_id.clone();
                let session_id_for_delta = session.id.clone();
                let msg_id_for_delta = assistant_id.clone();
                let app_for_reason = app.clone();
                let run_id_for_reason = run_id.clone();
                let session_id_for_reason = session.id.clone();
                let msg_id_for_reason = assistant_id.clone();
                let app_for_server = app.clone();
                let run_id_for_server = run_id.clone();
                let session_id_for_server = session.id.clone();
                let msg_id_for_server = assistant_id.clone();
                let attempt = responses::call_responses(
                    &config.base_url,
                    &api_key,
                    &config.model,
                    reasoning_param.as_ref(),
                    &instructions,
                    &input,
                    &tool_defs,
                    &run.cancelled,
                    |delta| {
                        emit_event(
                            &app_for_delta,
                            &AgentEvent::TextDelta {
                                run_id: run_id_for_delta.clone(),
                                session_id: session_id_for_delta.clone(),
                                message_id: msg_id_for_delta.clone(),
                                delta: delta.to_owned(),
                            },
                        );
                    },
                    |delta| {
                        emit_event(
                            &app_for_reason,
                            &AgentEvent::ReasoningDelta {
                                run_id: run_id_for_reason.clone(),
                                session_id: session_id_for_reason.clone(),
                                message_id: msg_id_for_reason.clone(),
                                delta: delta.to_owned(),
                            },
                        );
                    },
                    |event| {
                        let status = if event.status == "done" {
                            ToolTraceStatus::Done
                        } else {
                            ToolTraceStatus::Running
                        };
                        let trace = server_search_trace(&event.call_id, &event.item, status);
                        emit_event(
                            &app_for_server,
                            &AgentEvent::ToolUpdated {
                                run_id: run_id_for_server.clone(),
                                session_id: session_id_for_server.clone(),
                                message_id: msg_id_for_server.clone(),
                                trace,
                            },
                        );
                    },
                )
                .await;
                // 若接口不支持内置 `web_search` 工具，自动回退到 DeepSeek Search / Fetch API 重试本步。
                if let Err(ref error) = attempt {
                    if use_native_search && responses::is_native_web_search_rejected(error) {
                        use_native_search = false;
                        let rebuilt = build_turn_config(false);
                        instructions = rebuilt.0;
                        tool_defs = rebuilt.1;
                        continue;
                    }
                }
                break attempt;
            };

            let turn = match step_result {
                Ok(turn) => turn,
                Err(error) => {
                    run_error = Some(error);
                    break;
                }
            };

            if !turn.reasoning.is_empty() {
                assistant.reasoning.push_str(&turn.reasoning);
            }
            // 将本轮模型的 reasoning 项原样回传进后续 input，满足 DeepSeek 等思考模型的多轮协议要求。
            for reasoning_item in turn.reasoning_items {
                input.push(reasoning_item);
            }
            // 记录并回传模型内置网络检索项（web_search_call）。
            for (idx, server_item) in turn.server_items.into_iter().enumerate() {
                let call_id = server_item["id"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("ws_{step}_{idx}"));
                let trace = server_search_trace(&call_id, &server_item, ToolTraceStatus::Done);
                assistant.tool_calls.push(trace.clone());
                emit_event(
                    &app,
                    &AgentEvent::ToolUpdated {
                        run_id: run_id.clone(),
                        session_id: session.id.clone(),
                        message_id: assistant_id.clone(),
                        trace,
                    },
                );
                input.push(server_item);
            }
            if !turn.text.is_empty() {
                assistant.text.push_str(&turn.text);
                input.push(json!({
                    "type": "message",
                    "role": "assistant",
                    "content": [{ "type": "output_text", "text": turn.text }]
                }));
            }

            if turn.tool_calls.is_empty() {
                break;
            }

            // 本步全部并行 function_call 必须连续放在 reasoning 之后、所有 function_call_output 之前，
            // 否则服务端会把后续的 function_call 拆成缺少 reasoning 的新助手轮次。
            for call in &turn.tool_calls {
                input.push(json!({
                    "type": "function_call",
                    "call_id": call.call_id,
                    "name": call.name,
                    "arguments": call.arguments_raw,
                }));
            }

            let mut step_outputs = Vec::with_capacity(turn.tool_calls.len());
            for call in turn.tool_calls {
                if run.cancelled.load(Ordering::Relaxed) {
                    run_error = Some(i18n::ai_stopped(locale).into());
                    run_error_code = Some("stopped".into());
                    break;
                }
                let parsed_args = serde_json::from_str::<Value>(&call.arguments_raw)
                    .unwrap_or_else(|_| json!({}));

                let is_web_tool = matches!(call.name.as_str(), "web_search" | "web_fetch");
                let (tier, title, detail) = if is_web_tool {
                    let title = if call.name == "web_search" {
                        i18n::ai_web_search_title(locale)
                    } else {
                        i18n::ai_web_fetch_title(locale)
                    }
                    .to_owned();
                    let detail = if call.name == "web_search" {
                        parsed_args["query"]
                            .as_str()
                            .map(|q| i18n::ai_detail_query(locale, q))
                            .unwrap_or_default()
                    } else {
                        parsed_args["url"]
                            .as_str()
                            .map(|u| format!("URL: {u}"))
                            .unwrap_or_default()
                    };
                    (Some(ToolTier::Read), title, detail)
                } else {
                    let desktop = app.state::<Desktop>();
                    let tier = tools::classify_tier(&call.name, &parsed_args, &desktop.store);
                    let (title, detail) =
                        tools::describe_action(&call.name, &parsed_args, &desktop.store);
                    (tier, title, detail)
                };

                let high_risk = tier == Some(ToolTier::High);
                let mut trace = AiToolTrace {
                    call_id: call.call_id.clone(),
                    name: call.name.clone(),
                    title: title.clone(),
                    detail: detail.clone(),
                    arguments: parsed_args.clone(),
                    output: None,
                    status: ToolTraceStatus::Pending,
                    high_risk,
                };
                let trace_index = assistant.tool_calls.len();
                assistant.tool_calls.push(trace.clone());

                let mut approved = true;
                if high_risk && config.approval_mode == ApprovalMode::Tiered {
                    trace.status = ToolTraceStatus::AwaitingApproval;
                    assistant.tool_calls[trace_index] = trace.clone();
                    emit_event(
                        &app,
                        &AgentEvent::ToolUpdated {
                            run_id: run_id.clone(),
                            session_id: session.id.clone(),
                            message_id: assistant_id.clone(),
                            trace: trace.clone(),
                        },
                    );
                    emit_event(
                        &app,
                        &AgentEvent::ApprovalRequired {
                            run_id: run_id.clone(),
                            session_id: session.id.clone(),
                            message_id: assistant_id.clone(),
                            call_id: call.call_id.clone(),
                            name: call.name.clone(),
                            title: title.clone(),
                            detail: detail.clone(),
                            arguments: parsed_args.clone(),
                        },
                    );
                    let (tx, rx) = oneshot::channel();
                    if let Ok(mut map) = run.approvals.lock() {
                        map.insert(call.call_id.clone(), tx);
                    }
                    // 缺席、取消或通道关闭一律按拒绝处理（fail-closed）。
                    approved = rx.await.unwrap_or(false) && !run.cancelled.load(Ordering::Relaxed);
                }

                let outcome = if !approved {
                    trace.status = ToolTraceStatus::Denied;
                    ToolOutcome {
                        output: json!({
                            "ok": false,
                            "denied": true,
                            "error": i18n::ai_denied_high_risk(locale),
                        }),
                        is_error: true,
                        changes: vec![],
                    }
                } else {
                    trace.status = ToolTraceStatus::Running;
                    assistant.tool_calls[trace_index] = trace.clone();
                    emit_event(
                        &app,
                        &AgentEvent::ToolUpdated {
                            run_id: run_id.clone(),
                            session_id: session.id.clone(),
                            message_id: assistant_id.clone(),
                            trace: trace.clone(),
                        },
                    );

                    if is_web_tool {
                        if !config.web_search_enabled {
                            ToolOutcome {
                                output: json!({ "ok": false, "error": "联网搜索功能未开启，请在 AI 设置中打开后再使用" }),
                                is_error: true,
                                changes: vec![],
                            }
                        } else if let Some(ref key) = web_api_key {
                            let res = if call.name == "web_search" {
                                let query = parsed_args["query"].as_str().unwrap_or_default();
                                let count = parsed_args["count"].as_u64();
                                let orig = parsed_args["ori_question"].as_str();
                                let need_content = parsed_args["need_content"].as_bool().unwrap_or(false);
                                web::search(&config.web_api_base_url, key, query, count, orig, need_content).await
                            } else {
                                let url = parsed_args["url"].as_str().unwrap_or_default();
                                web::fetch(&config.web_api_base_url, key, url).await
                            };
                            match res {
                                Ok(output) => ToolOutcome { output, is_error: false, changes: vec![] },
                                Err(error) => ToolOutcome {
                                    output: json!({ "ok": false, "error": error }),
                                    is_error: true,
                                    changes: vec![],
                                },
                            }
                        } else {
                            ToolOutcome {
                                output: json!({ "ok": false, "error": "已开启联网搜索，但未配置网络 API 密钥，请在 AI 设置中填写" }),
                                is_error: true,
                                changes: vec![],
                            }
                        }
                    } else if let Err(reason) = parsed_args["schemeId"]
                        .as_str()
                        .filter(|_| tier != Some(ToolTier::Read))
                        .map(|scheme_id| tools::check_dirty_ui(ui_context.as_ref(), scheme_id))
                        .transpose()
                    {
                        ToolOutcome {
                            output: json!({ "ok": false, "error": reason }),
                            is_error: true,
                            changes: vec![],
                        }
                    } else if let Some(url) = mcp_url.as_deref() {
                        let approved_nonce = high_risk.then(|| mcp.internal_nonce());
                        match mcp::call_tool(url, &call.name, &parsed_args, approved_nonce, TOOL_TIMEOUT_SECS).await {
                            Ok((output, is_error)) => ToolOutcome {
                                output,
                                is_error,
                                // MCP 服务内部执行完成后已自动发出界面同步事件。
                                changes: vec![],
                            },
                            Err(error) => ToolOutcome {
                                output: json!({ "ok": false, "error": error }),
                                is_error: true,
                                changes: vec![],
                            },
                        }
                    } else {
                        let app_exec = app.clone();
                        let name_exec = call.name.clone();
                        let args_exec = parsed_args.clone();
                        let ui_exec = ui_context.clone();
                        let worker = tauri::async_runtime::spawn_blocking(move || {
                            let desktop = app_exec.state::<Desktop>();
                            let refresh = |server, league| desktop.refresh_leagues(server, true, league);
                            let env = ToolEnv {
                                store: &desktop.store,
                                saved_conditions: &desktop.saved_conditions,
                                markets: &desktop.markets,
                                changes: &desktop.changes,
                                refresh_fn: Some(&refresh),
                                ui_context: ui_exec.as_ref(),
                            };
                            tools::execute_tool(&name_exec, &args_exec, &env)
                        });
                        match tokio::time::timeout(Duration::from_secs(TOOL_TIMEOUT_SECS), worker).await {
                            Ok(Ok(outcome)) => outcome,
                            Ok(Err(join_err)) => ToolOutcome {
                                output: json!({ "ok": false, "error": format!("工具执行线程异常：{join_err}") }),
                                is_error: true,
                                changes: vec![],
                            },
                            Err(_) => ToolOutcome {
                                output: json!({ "ok": false, "error": format!("工具执行超时（>{TOOL_TIMEOUT_SECS} 秒）") }),
                                is_error: true,
                                changes: vec![],
                            },
                        }
                    }
                };

                if !outcome.changes.is_empty() {
                    emit_data_changes(&app, &outcome.changes);
                }

                let mut tool_output = outcome.output;
                if let Some(reminder) = guard.record(&call.name, &parsed_args, outcome.is_error) {
                    if let Some(obj) = tool_output.as_object_mut() {
                        obj.insert("_guardReminder".into(), json!(reminder));
                    }
                }

                if trace.status != ToolTraceStatus::Denied {
                    trace.status = if outcome.is_error {
                        ToolTraceStatus::Error
                    } else {
                        ToolTraceStatus::Done
                    };
                }
                trace.output = Some(tool_output.clone());
                assistant.tool_calls[trace_index] = trace.clone();
                emit_event(
                    &app,
                    &AgentEvent::ToolUpdated {
                        run_id: run_id.clone(),
                        session_id: session.id.clone(),
                        message_id: assistant_id.clone(),
                        trace,
                    },
                );

                step_outputs.push(json!({
                    "type": "function_call_output",
                    "call_id": call.call_id,
                    "output": serde_json::to_string(&tool_output).unwrap_or_else(|_| "{}".into()),
                }));
            }
            input.extend(step_outputs);

            if run_error.is_some() {
                break;
            }
            if guard.is_stuck() {
                run_error = Some(i18n::ai_stuck_stopped(locale).into());
                break;
            }
        }

        assistant.error = run_error.clone();
        if !assistant.text.is_empty() || !assistant.tool_calls.is_empty() || assistant.error.is_some() {
            session.messages.push(assistant);
        }
        session.updated_at = now_millis();
        let _ = session_store.save(&session);

        if let Ok(mut slot) = active_slot.lock() {
            if slot.as_ref().is_some_and(|cur| cur.run_id == run_id) {
                *slot = None;
            }
        }

        match run_error {
            Some(error) => emit_event(
                &app,
                &AgentEvent::RunError {
                    run_id: run_id.clone(),
                    session_id: session.id.clone(),
                    error,
                    code: run_error_code,
                    session,
                },
            ),
            None => emit_event(
                &app,
                &AgentEvent::RunFinished {
                    run_id: run_id.clone(),
                    session_id: session.id.clone(),
                    session,
                },
            ),
        }
    });

    Ok((run_id, snapshot_after_user))
}

fn server_search_trace(call_id: &str, item: &Value, status: ToolTraceStatus) -> AiToolTrace {
    let action = item.get("action").cloned().unwrap_or_else(|| json!({}));
    let detail = action["queries"]
        .as_array()
        .map(|qs| {
            let joined = qs
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" / ");
            if joined.is_empty() { String::new() } else { format!("检索：{joined}") }
        })
        .or_else(|| action["url"].as_str().map(|u| format!("打开网页：{u}")))
        .unwrap_or_default();
    AiToolTrace {
        call_id: call_id.to_owned(),
        name: "web_search".into(),
        title: i18n::ai_native_search_title(i18n::current_locale()).into(),
        detail,
        arguments: action,
        output: (status == ToolTraceStatus::Done).then(|| item.clone()),
        status,
        high_risk: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeat_guard_triggers_on_repeated_calls_and_consecutive_errors() {
        let mut guard = RepeatGuard::default();
        assert!(guard.record("scheme_list", &json!({}), false).is_none());
        assert!(guard.record("scheme_list", &json!({}), false).is_none());
        assert!(guard.record("scheme_list", &json!({}), false).is_some());
        assert!(!guard.is_stuck());
        for _ in 0..3 {
            let _ = guard.record("scheme_list", &json!({}), false);
        }
        assert!(guard.is_stuck());

        let mut err_guard = RepeatGuard::default();
        assert!(err_guard.record("rule_add", &json!({"a": 1}), true).is_none());
        assert!(err_guard.record("rule_add", &json!({"a": 2}), true).is_none());
        assert!(err_guard.record("rule_add", &json!({"a": 3}), true).is_some());
    }

    #[test]
    fn active_run_cancel_denies_all_pending_approvals() {
        let run = ActiveRun::new("run-1".into());
        let (tx, mut rx) = oneshot::channel();
        run.approvals.lock().unwrap().insert("call-1".into(), tx);
        run.cancel();
        assert_eq!(rx.try_recv().unwrap(), false);
        assert!(run.resolve_approval("call-1", true).is_err());
    }

    #[test]
    fn run_error_serializes_optional_stopped_code() {
        let session = AiSession {
            id: "s1".into(),
            title: "New Chat".into(),
            created_at: 0,
            updated_at: 0,
            messages: vec![],
        };
        let stopped = serde_json::to_value(AgentEvent::RunError {
            run_id: "r1".into(),
            session_id: "s1".into(),
            error: i18n::ai_stopped(i18n::UiLocale::EnUs).into(),
            code: Some("stopped".into()),
            session: session.clone(),
        })
        .unwrap();
        assert_eq!(stopped["kind"], "run_error");
        assert_eq!(stopped["code"], "stopped");
        assert_eq!(stopped["error"], "Generation stopped");

        let other = serde_json::to_value(AgentEvent::RunError {
            run_id: "r2".into(),
            session_id: "s1".into(),
            error: "boom".into(),
            code: None,
            session,
        })
        .unwrap();
        assert!(other.get("code").is_none());
    }
}
