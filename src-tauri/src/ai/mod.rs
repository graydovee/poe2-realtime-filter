pub mod agent;
pub mod config;
pub mod http;
pub mod mcp;
pub mod prompts;
pub mod responses;
pub mod session;
pub mod tools;
pub mod web;

pub use config::{AiConfigPatch, AiConfigView};
pub use responses::ModelOption;
pub use session::{AiSession, AiSessionSummary};
pub use tools::UiContext;

use crate::engine::Result;
use agent::ActiveRun;
use config::ConfigStore;
use mcp::McpServer;
use session::SessionStore;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::AppHandle;

#[derive(Clone)]
pub struct AiManager {
    config: Arc<ConfigStore>,
    sessions: Arc<SessionStore>,
    mcp: Arc<McpServer>,
    latest_ui_context: Arc<Mutex<Option<UiContext>>>,
    active_run: Arc<Mutex<Option<Arc<ActiveRun>>>>,
}

impl AiManager {
    pub fn new(root: PathBuf) -> Self {
        Self {
            config: Arc::new(ConfigStore::new(root.join("ai-config.json"))),
            sessions: Arc::new(SessionStore::new(root.join("ai-sessions"))),
            mcp: Arc::new(McpServer::default()),
            latest_ui_context: Arc::new(Mutex::new(None)),
            active_run: Arc::new(Mutex::new(None)),
        }
    }

    pub fn config_view(&self) -> Result<AiConfigView> {
        Ok(self.config.load()?.view(self.mcp.endpoint_url()))
    }

    /// 随客户端启动默认拉起 PoE2 Filter 本地 MCP 服务。
    pub async fn start_mcp(&self, app: AppHandle) -> Result<()> {
        self.mcp
            .start_for_app(app, self.config.clone(), self.latest_ui_context.clone())
            .await
            .map(|_| ())
    }

    pub fn save_config(&self, patch: AiConfigPatch) -> Result<AiConfigView> {
        Ok(self.config.update(patch)?.view(self.mcp.endpoint_url()))
    }

    pub async fn list_models(
        &self,
        base_url: Option<String>,
        api_key: Option<String>,
    ) -> Result<Vec<ModelOption>> {
        let saved = self.config.load()?;
        let url = match base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => config::normalize_base_url(raw)?,
            None => saved.base_url,
        };
        let key = api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(saved.api_key)
            .ok_or("请先填写 API 密钥")?;
        responses::list_models(&url, &key).await
    }

    pub async fn test_connection(
        &self,
        base_url: Option<String>,
        api_key: Option<String>,
        model: Option<String>,
    ) -> Result<String> {
        let saved = self.config.load()?;
        let url = match base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => config::normalize_base_url(raw)?,
            None => saved.base_url,
        };
        let key = api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(saved.api_key)
            .ok_or("请先填写 API 密钥")?;
        let chosen_model = model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or(saved.model);
        if chosen_model.is_empty() {
            return Err("请先填写模型名称".into());
        }
        responses::test_connection(&url, &key, &chosen_model).await
    }

    pub async fn test_web_search(
        &self,
        web_api_base_url: Option<String>,
        web_api_key: Option<String>,
        fallback_base_url: Option<String>,
        fallback_api_key: Option<String>,
    ) -> Result<String> {
        let saved = self.config.load()?;
        let url = match web_api_base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => config::normalize_base_url(raw)?,
            None => saved.web_api_base_url.clone(),
        };
        let main_url = fallback_base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|raw| config::normalize_base_url(raw).ok())
            .unwrap_or_else(|| saved.base_url.clone());
        let same_host = reqwest::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
            == reqwest::Url::parse(&main_url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));
        let key = web_api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(saved.web_api_key)
            .or_else(|| {
                if !same_host {
                    return None;
                }
                fallback_api_key
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .or(saved.api_key)
            })
            .ok_or("请先填写网络 API 密钥（或使用与模型接口同域的密钥）")?;
        web::test_connection(&url, &key).await
    }

    pub fn list_sessions(&self) -> Result<Vec<AiSessionSummary>> {
        self.sessions.list()
    }

    pub fn get_session(&self, id: &str) -> Result<AiSession> {
        self.sessions.load(id)
    }

    pub fn create_session(&self, title: Option<&str>) -> Result<AiSession> {
        self.sessions.create(title)
    }

    pub fn delete_session(&self, id: &str) -> Result<()> {
        self.sessions.delete(id)
    }

    pub fn send_message(
        &self,
        app: AppHandle,
        session_id: Option<String>,
        text: String,
        ui_context: Option<UiContext>,
    ) -> Result<(String, AiSession)> {
        if let Ok(mut slot) = self.latest_ui_context.lock() {
            *slot = ui_context.clone();
        }
        let cfg = self.config.load()?;
        let session = match session_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => self.sessions.load(id)?,
            None => self.sessions.create(None)?,
        };
        agent::spawn_turn(
            app,
            self.sessions.clone(),
            self.mcp.clone(),
            self.active_run.clone(),
            cfg,
            session,
            text,
            ui_context,
        )
    }

    pub fn approve_tool(&self, run_id: &str, call_id: &str, approved: bool) -> Result<()> {
        let active = self
            .active_run
            .lock()
            .map_err(|e| e.to_string())?
            .clone()
            .ok_or("当前没有等待审批的任务")?;
        if active.run_id != run_id {
            return Err("审批请求与当前任务不匹配".into());
        }
        active.resolve_approval(call_id, approved)
    }

    pub fn cancel_run(&self, run_id: Option<&str>) -> Result<()> {
        let active = self
            .active_run
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if let Some(run) = active {
            if run_id.is_none_or(|id| id == run.run_id) {
                run.cancel();
            }
        }
        Ok(())
    }
}
