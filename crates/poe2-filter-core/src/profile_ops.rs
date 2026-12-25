//! 统一的方案命令执行层（桌面端、CLI、AI/MCP 工具共用）。
//! 所有对 `FilterProfile` 的规则增删改排、整选分类变更、基础规则修改、自定义音效、音效包应用与视图投影均经由此处。

use crate::engine::{self, Result};
use serde_json::{json, Value};

/// 执行单条 `ProfileOp` 并返回 `{ profile, details, snapshot? }`。
pub fn mutate(profile: &Value, op: Value, include_snapshot: bool) -> Result<Value> {
    engine::call(
        "profileMutate",
        json!({
            "profile": profile,
            "op": op,
            "includeSnapshot": include_snapshot,
        }),
    )
}

/// 批量执行多条 `ProfileOp` 并返回 `{ profile, details, snapshot? }`。
pub fn mutate_batch(profile: &Value, ops: Vec<Value>, include_snapshot: bool) -> Result<Value> {
    engine::call(
        "profileMutate",
        json!({
            "profile": profile,
            "ops": ops,
            "includeSnapshot": include_snapshot,
        }),
    )
}

/// 生成编辑器只读视图快照（每条规则的列表摘要、整选分类芯片、掉落条件校验、格式化行情单价）。
pub fn editor_snapshot(profile: &Value, market: Option<&Value>) -> Result<Value> {
    engine::call(
        "editorSnapshot",
        json!({
            "profile": profile,
            "market": market,
        }),
    )
}

/// 获取指定游戏版本的只读目录引导数据（供前端零静态 JSON 打包渲染）。
pub fn catalog_bootstrap(game_version: Option<&str>, league: Option<&str>) -> Result<Value> {
    engine::call(
        "catalogBootstrap",
        json!({
            "gameVersion": game_version,
            "league": league,
        }),
    )
}

/// 搜索物品目录并返回匹配物品 ID 列表。
pub fn picker_search(game_version: Option<&str>, league: Option<&str>, query: &str) -> Result<Value> {
    engine::call(
        "pickerSearch",
        json!({
            "gameVersion": game_version,
            "league": league,
            "query": query,
        }),
    )
}

/// 在独立物品选择器（跳过物品/自定义音效/规则目标草稿）上应用集合运算。
pub fn picker_mutate_target(
    game_version: Option<&str>,
    league: Option<&str>,
    target: &Value,
    action: &Value,
) -> Result<Value> {
    engine::call(
        "pickerMutateTarget",
        json!({
            "gameVersion": game_version,
            "league": league,
            "target": target,
            "action": action,
        }),
    )
}

/// 校验单条基础规则修改条件行语法。
pub fn validate_overlay_condition(line: &str) -> Result<Value> {
    engine::call("validateOverlayCondition", json!({ "line": line }))
}

/// 获取地图碑牌工具的只读词缀表与固定属性元数据。
pub fn regex_bootstrap(locale: Option<&str>) -> Result<Value> {
    engine::call("regexBootstrap", json!({ "locale": locale }))
}

/// 在地图碑牌工具上执行条件变更并同步计算仓库搜索正则与集市链接。
pub fn regex_mutate(payload: Value) -> Result<Value> {
    engine::call("regexMutate", payload)
}
