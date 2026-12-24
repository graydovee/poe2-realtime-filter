use crate::i18n;
use rquickjs::{Context, Function, Object, Runtime};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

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
}

thread_local! {
    static ENGINE: std::cell::RefCell<Option<Engine>> = const { std::cell::RefCell::new(None) };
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
    ENGINE.with(|engine| {
        let mut engine = engine.borrow_mut();
        if engine.is_none() {
            *engine = Some(Engine::new().map_err(|error| error.to_string())?);
        }
        let json = engine.as_ref().unwrap().context.with(|ctx| {
            let module: Object<'_> = ctx
                .globals()
                .get("desktopEngine")
                .map_err(|error| error.to_string())?;
            let dispatch: Function<'_> =
                module.get("dispatch").map_err(|error| error.to_string())?;
            dispatch
                .call::<_, String>((method, payload.as_str()))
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
        })?;
        serde_json::from_str(&json).map_err(|error| error.to_string())
    })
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
