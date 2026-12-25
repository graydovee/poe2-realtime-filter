use crate::i18n;
use rquickjs::{Context, Function, Object, Runtime};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use std::sync::{mpsc, OnceLock};

pub type Result<T> = std::result::Result<T, String>;

const UI_LOCALE_METHODS: &[&str] = &[
    "catalog",
    "validate",
    "requiresMarket",
    "generate",
    "baseStyles",
    "baseRules",
    "catalogSearch",
    "catalogCategories",
    "expandCategoryPaths",
    "expandRuleCategories",
    "marketQuery",
    "regexListMods",
    "regexBuild",
    "defaultProfile",
    "catalogBootstrap",
    "editorSnapshot",
    "profileMutate",
    "pickerSearch",
    "pickerMutateTarget",
    "validateOverlayCondition",
    "regexBootstrap",
    "regexMutate",
];

struct Engine {
    context: Context,
    _runtime: Runtime,
}

impl Engine {
    fn new() -> rquickjs::Result<Self> {
        let runtime = Runtime::new()?;
        runtime.set_memory_limit(128 * 1024 * 1024);
        let context = Context::full(&runtime)?;
        context.with(|ctx| ctx.eval::<(), _>(include_str!(env!("POE2RF_ENGINE_JS"))))?;
        Ok(Self {
            context,
            _runtime: runtime,
        })
    }

    fn dispatch(&self, method: &str, payload: &str) -> Result<String> {
        self.context.with(|ctx| {
            let module: Object<'_> = ctx
                .globals()
                .get("desktopEngine")
                .map_err(|error| error.to_string())?;
            let dispatch: Function<'_> =
                module.get("dispatch").map_err(|error| error.to_string())?;
            dispatch
                .call::<_, String>((method, payload))
                .map_err(|error| {
                    if error.is_exception() {
                        let exception = ctx.catch();
                        if let Some(object) = exception.as_object() {
                            if let Ok(message) = object.get::<_, String>("message") {
                                return message;
                            }
                        }
                    }
                    error.to_string()
                })
        })
    }
}

enum EngineJob {
    Prewarm,
    Call {
        method: String,
        payload: String,
        reply: mpsc::SyncSender<Result<String>>,
    },
}

fn actor_sender() -> &'static mpsc::Sender<EngineJob> {
    static ACTOR: OnceLock<mpsc::Sender<EngineJob>> = OnceLock::new();
    ACTOR.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<EngineJob>();
        std::thread::Builder::new()
            .name("poe2rf-engine".into())
            .stack_size(8 * 1024 * 1024)
            .spawn(move || {
                let mut engine: Option<Engine> = None;
                for job in rx {
                    match job {
                        EngineJob::Prewarm => {
                            if engine.is_none() {
                                engine = Engine::new().ok();
                            }
                        }
                        EngineJob::Call {
                            method,
                            payload,
                            reply,
                        } => {
                            if engine.is_none() {
                                match Engine::new() {
                                    Ok(created) => engine = Some(created),
                                    Err(error) => {
                                        let _ = reply.send(Err(error.to_string()));
                                        continue;
                                    }
                                }
                            }
                            let result = engine.as_ref().unwrap().dispatch(&method, &payload);
                            if result
                                .as_ref()
                                .is_err_and(|msg| msg.contains("out of memory"))
                            {
                                engine = None;
                            }
                            let _ = reply.send(result);
                        }
                    }
                }
            })
            .expect("failed to spawn poe2rf-engine thread");
        tx
    })
}

/// 在后台预热常驻单线程 QuickJS 引擎实例，避免首次保存或预览承受 VM 冷启动延迟。
pub fn prewarm() {
    let _ = actor_sender().send(EngineJob::Prewarm);
}

fn serialize_payload(method: &str, payload: impl Serialize) -> Result<String> {
    if UI_LOCALE_METHODS.contains(&method) {
        let mut value = serde_json::to_value(&payload).map_err(|error| error.to_string())?;
        if let Some(map) = value.as_object_mut() {
            map.entry("uiLocale".to_owned())
                .or_insert_with(|| Value::String(i18n::current_locale().as_str().to_owned()));
        }
        return serde_json::to_string(&value).map_err(|error| error.to_string());
    }
    serde_json::to_string(&payload).map_err(|error| error.to_string())
}

pub fn call<T: DeserializeOwned>(method: &str, payload: impl Serialize) -> Result<T> {
    let payload = serialize_payload(method, payload)?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    actor_sender()
        .send(EngineJob::Call {
            method: method.to_owned(),
            payload,
            reply: reply_tx,
        })
        .map_err(|_| "引擎工作线程已停止".to_owned())?;
    let json = reply_rx
        .recv()
        .map_err(|_| "引擎工作线程未返回结果".to_owned())??;
    serde_json::from_str(&json).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serialize_payload_injects_ui_locale_only_for_localized_methods() {
        let gen: Value =
            serde_json::from_str(&serialize_payload("generate", json!({ "profile": {} })).unwrap())
                .unwrap();
        assert_eq!(gen["uiLocale"], i18n::current_locale().as_str());

        let custom: Value = serde_json::from_str(
            &serialize_payload("catalogSearch", json!({ "query": "orb", "uiLocale": "en-US" }))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(custom["uiLocale"], "en-US");

        let val: Value =
            serde_json::from_str(&serialize_payload("validate", json!({ "league": "Standard" })).unwrap())
                .unwrap();
        assert_eq!(val["uiLocale"], i18n::current_locale().as_str());

        let version: Value = serde_json::from_str(
            &serialize_payload("resolveGameVersion", json!({ "league": "Standard" })).unwrap(),
        )
        .unwrap();
        assert!(version.get("uiLocale").is_none());
    }
}
