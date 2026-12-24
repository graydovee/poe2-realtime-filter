use crate::{engine::Result, i18n, store::write_file};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_HISTORICAL_TOOL_OUTPUT_CHARS: usize = 4000;
const RECENT_FULL_MESSAGES: usize = 6;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolTraceStatus {
    Pending,
    AwaitingApproval,
    Running,
    Done,
    Denied,
    Error,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolTrace {
    pub call_id: String,
    pub name: String,
    pub title: String,
    #[serde(default)]
    pub detail: String,
    pub arguments: Value,
    #[serde(default)]
    pub output: Option<Value>,
    pub status: ToolTraceStatus,
    #[serde(default)]
    pub high_risk: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMessage {
    pub id: String,
    pub role: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub reasoning: String,
    #[serde(default)]
    pub tool_calls: Vec<AiToolTrace>,
    pub created_at: u64,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSession {
    pub id: String,
    pub title: String,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub messages: Vec<AiMessage>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionSummary {
    pub id: String,
    pub title: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub message_count: usize,
}

pub struct SessionStore {
    dir: PathBuf,
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn title_from_prompt(prompt: &str) -> String {
    let compact: String = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = compact.chars();
    let head: String = chars.by_ref().take(36).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else if head.is_empty() {
        i18n::new_chat_title(i18n::current_locale()).to_owned()
    } else {
        head
    }
}

impl SessionStore {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn path_for(&self, id: &str) -> Result<PathBuf> {
        if !valid_session_id(id) {
            return Err("无效会话标识".into());
        }
        Ok(self.dir.join(format!("{id}.json")))
    }

    pub fn create(&self, title: Option<&str>) -> Result<AiSession> {
        let now = now_millis();
        let session = AiSession {
            id: Uuid::new_v4().to_string(),
            title: title
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| i18n::new_chat_title(i18n::current_locale()).to_owned()),
            created_at: now,
            updated_at: now,
            messages: Vec::new(),
        };
        self.save(&session)?;
        Ok(session)
    }

    pub fn load(&self, id: &str) -> Result<AiSession> {
        let path = self.path_for(id)?;
        let bytes = fs::read(&path).map_err(|error| {
            if error.kind() == ErrorKind::NotFound {
                "对话不存在".to_owned()
            } else {
                format!("无法读取对话: {error}")
            }
        })?;
        serde_json::from_slice(&bytes).map_err(|error| format!("对话内容无法解析: {error}"))
    }

    pub fn save(&self, session: &AiSession) -> Result<()> {
        let path = self.path_for(&session.id)?;
        let bytes = serde_json::to_vec_pretty(session).map_err(|e| e.to_string())?;
        write_file(&path, &bytes, true)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        let path = self.path_for(id)?;
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }

    /// 列出所有可读的历史会话，按最后更新时间倒序排列；单个损坏文件跳过不影响其余会话。
    pub fn list(&self) -> Result<Vec<AiSessionSummary>> {
        let entries = match fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.to_string()),
        };
        let mut sessions = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(session) = Self::read_file(&path) {
                sessions.push(AiSessionSummary {
                    id: session.id,
                    title: session.title,
                    created_at: session.created_at,
                    updated_at: session.updated_at,
                    message_count: session.messages.len(),
                });
            }
        }
        sessions.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then_with(|| left.id.cmp(&right.id))
        });
        Ok(sessions)
    }

    fn read_file(path: &Path) -> Result<AiSession> {
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    }
}

fn truncate_text(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…（历史输出已截断）")
    } else {
        head
    }
}

/// 将持久化的多轮历史转换为 OpenAI Responses API 的 `input` 数组。
/// 历史已完成轮次保留干净的 user / assistant 文本对话（若含工具调用则保留成组顺序），跳过无正文的失败轮次以免污染上下文。
pub fn build_responses_input(session: &AiSession) -> Vec<Value> {
    let mut items = Vec::new();
    let total = session.messages.len();
    for (index, message) in session.messages.iter().enumerate() {
        let is_old = total.saturating_sub(index) > RECENT_FULL_MESSAGES;
        if message.role == "user" {
            if !message.text.trim().is_empty() {
                items.push(json!({
                    "type": "message",
                    "role": "user",
                    "content": [{ "type": "input_text", "text": message.text }]
                }));
            }
            continue;
        }
        if message.role == "assistant" {
            // 跳过失败且没有正文的残留消息，避免未闭合工具轨迹影响下一轮。
            if message.error.is_some() && message.text.trim().is_empty() {
                continue;
            }
            let mut summary = message.text.clone();
            let done_tools: Vec<_> = message
                .tool_calls
                .iter()
                .filter(|t| t.status == ToolTraceStatus::Done)
                .map(|t| t.title.as_str())
                .collect();
            if !done_tools.is_empty() {
                let tag = format!("[本轮已真实执行工具：{}]", done_tools.join("、"));
                if summary.trim().is_empty() {
                    summary = tag;
                } else {
                    summary.push_str("\n\n");
                    summary.push_str(&tag);
                }
            }
            if !summary.trim().is_empty() {
                let text = if is_old {
                    truncate_text(&summary, MAX_HISTORICAL_TOOL_OUTPUT_CHARS)
                } else {
                    summary
                };
                items.push(json!({
                    "type": "message",
                    "role": "assistant",
                    "content": [{ "type": "output_text", "text": text }]
                }));
            }
        }
    }
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_lists_loads_deletes_and_isolates_corrupt_files() {
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path().to_path_buf());
        assert!(store.list().unwrap().is_empty());

        let mut first = store.create(Some("第一个会话")).unwrap();
        first.updated_at = 1000;
        store.save(&first).unwrap();

        let mut second = store.create(Some("第二个会话")).unwrap();
        second.updated_at = 2000;
        second.messages.push(AiMessage {
            id: "m1".into(),
            role: "user".into(),
            text: "查看当前方案".into(),
            reasoning: String::new(),
            tool_calls: vec![],
            created_at: 2000,
            error: None,
        });
        store.save(&second).unwrap();

        // 写入损坏文件不影响正常会话列出。
        fs::write(dir.path().join("broken.json"), b"{bad json").unwrap();

        let list = store.list().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, second.id);
        assert_eq!(list[0].message_count, 1);
        assert_eq!(list[1].id, first.id);

        assert!(store.load("../escape").is_err());
        store.delete(&first.id).unwrap();
        assert_eq!(store.list().unwrap().len(), 1);
    }

    #[test]
    fn builds_responses_input_with_tool_traces() {
        let session = AiSession {
            id: "s1".into(),
            title: "测试".into(),
            created_at: 1,
            updated_at: 2,
            messages: vec![
                AiMessage {
                    id: "u1".into(),
                    role: "user".into(),
                    text: "列出方案".into(),
                    reasoning: String::new(),
                    tool_calls: vec![],
                    created_at: 1,
                    error: None,
                },
                AiMessage {
                    id: "a1".into(),
                    role: "assistant".into(),
                    text: "目前有 1 个方案。".into(),
                    reasoning: "先查方案列表".into(),
                    tool_calls: vec![AiToolTrace {
                        call_id: "call_1".into(),
                        name: "scheme_list".into(),
                        title: "列出过滤器方案".into(),
                        detail: String::new(),
                        arguments: json!({}),
                        output: Some(json!({ "ok": true, "schemes": [] })),
                        status: ToolTraceStatus::Done,
                        high_risk: false,
                    }],
                    created_at: 2,
                    error: None,
                },
            ],
        };
        let input = build_responses_input(&session);
        assert_eq!(input.len(), 2);
        assert_eq!(input[0]["role"], "user");
        assert_eq!(input[1]["role"], "assistant");
        assert!(input[1]["content"][0]["text"].as_str().unwrap().contains("目前有 1 个方案。"));
        assert!(input[1]["content"][0]["text"].as_str().unwrap().contains("列出过滤器方案"));
    }
}
