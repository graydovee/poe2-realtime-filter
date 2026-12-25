use crate::{
    ai::{http, prompts},
    base_filter::{self, BaseFilter},
    engine::{self, Result},
    i18n, market, saved_conditions,
    store::{display_directory, Edit, Scheme, SchemeStatusKind, Server, Store},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolTier {
    Read,
    Write,
    High,
}

#[derive(Clone, Debug)]
pub struct ToolSpec {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub base_tier: ToolTier,
    pub parameters: Value,
}

/// 前端发送消息时附带的界面上下文，用于让 AI 理解当前页面、直接读写未保存草稿并避免覆盖手动修改。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiContext {
    pub view: Option<String>,
    pub active_scheme_id: Option<String>,
    pub active_scheme_name: Option<String>,
    #[serde(default)]
    pub active_scheme_dirty: bool,
    pub active_rule_id: Option<String>,
    #[serde(default)]
    pub draft_profile: Option<Value>,
    pub regex_item: Option<String>,
    pub regex_conditions: Option<Value>,
}

impl UiContext {
    pub fn summarize(&self) -> String {
        let mut lines = Vec::new();
        if let Some(view) = &self.view {
            let label = match view.as_str() {
                "manager" => "过滤器方案",
                "editor" => "编辑器",
                "regex" => "地图碑牌工具",
                other => other,
            };
            lines.push(format!("- 当前视图：{label}"));
        }
        if let Some(id) = &self.active_scheme_id {
            let name = self
                .active_scheme_name
                .as_deref()
                .unwrap_or_else(|| i18n::untitled_scheme(i18n::current_locale()));
            let dirty = if self.active_scheme_dirty {
                "（编辑器中有未保存的手动修改，请用 editor_draft_get / editor_draft_patch 编辑当前草稿）"
            } else {
                ""
            };
            lines.push(format!("- 当前选中方案：{name}（id: `{id}`）{dirty}"));
        } else if self.view.as_deref() == Some("editor") {
            let name = self
                .active_scheme_name
                .as_deref()
                .unwrap_or_else(|| i18n::untitled_scheme(i18n::current_locale()));
            let rule_count = self
                .draft_profile
                .as_ref()
                .and_then(|p| p["rules"].as_array())
                .map(Vec::len)
                .unwrap_or(0);
            lines.push(format!(
                "- 当前正在编辑未保存的新方案：{name}（当前有 {rule_count} 条规则；请直接用 editor_draft_get 查看并用 editor_draft_patch 修改当前草稿）"
            ));
        }
        if let Some(rule_id) = &self.active_rule_id {
            lines.push(format!("- 当前选中规则 ID：`{rule_id}`"));
        }
        if let Some(item) = &self.regex_item {
            let label = if item == "tablet" { "碑牌" } else { "换界石" };
            lines.push(format!("- 地图碑牌工具当前物品：{label}（`{item}`）"));
        }
        if let Some(cond) = &self.regex_conditions {
            if let Ok(compact) = serde_json::to_string(cond) {
                if compact.len() <= 1500 {
                    lines.push(format!("- 地图碑牌工具当前条件：`{compact}`"));
                }
            }
        }
        lines.join("\n")
    }
}

/// 工具写操作完成后发往前端的同步事件，驱动界面实时刷新。
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum DataChange {
    #[serde(rename_all = "camelCase")]
    Library { scheme_id: Option<String> },
    #[serde(rename_all = "camelCase")]
    EditorDraft { profile: Value },
    SavedConditions,
    #[serde(rename_all = "camelCase")]
    RegexApply { item: String, conditions: Value },
}

pub struct ToolOutcome {
    pub output: Value,
    pub is_error: bool,
    pub changes: Vec<DataChange>,
}

pub struct ToolEnv<'a> {
    pub store: &'a Store,
    pub saved_conditions: &'a saved_conditions::File,
    pub markets: &'a BTreeMap<Server, market::Market>,
    pub changes: &'a Mutex<()>,
    pub refresh_fn: Option<&'a (dyn Fn(Server, Option<String>) -> Result<()> + Sync)>,
    pub ui_context: Option<&'a UiContext>,
}

/// 全部允许 AI 调用的程序内白名单工具定义，内置 Agent 与外部 MCP 共用此表。
pub fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "skill_read",
            title: "读取技能",
            description: "按名称读取技能的完整操作指南，可用技能见系统提示词里的技能索引。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "技能名称" }
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "http_request",
            title: "请求网页接口",
            description: "向公网的 http:// 或 https:// 地址发 GET 或 POST 请求并返回响应正文，用来读取公开接口的 JSON 或调用搜索类接口。请求头可用 Content-Type、Accept、User-Agent；POST 带请求体时默认按 application/json 发送。响应先用 pick 按点号路径取字段（如 result、result.0.entries），再用 contains 只留含关键字的分支（JSON 留匹配的条目，文本留匹配的行），pick 到数组时用 fields 逐元素只留指定字段（如 item.name、listing.price），最后截断到 maxChars 个字符。大接口配合 contains 或 fields 只取需要的部分。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "公网 http:// 或 https:// 地址" },
                    "method": { "type": "string", "enum": ["GET", "POST"], "description": "请求方法，默认 GET" },
                    "headers": { "type": "object", "description": "请求头，只接受 Content-Type、Accept、User-Agent", "additionalProperties": { "type": "string" } },
                    "body": { "type": "string", "description": "POST 的请求体文本" },
                    "pick": { "type": "string", "description": "点号路径，取响应 JSON 的某个字段，如 result、result.0.entries" },
                    "contains": { "type": "string", "description": "关键字：JSON 只留含它的条目，文本只留含它的行" },
                    "fields": { "type": "array", "items": { "type": "string" }, "description": "pick 到数组时，逐元素只留这些点号路径的字段" },
                    "maxChars": { "type": "integer", "description": "返回正文的字符上限，默认 6000，最大 30000" }
                },
                "required": ["url"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "editor_draft_get",
            title: "读取编辑器草稿",
            description: "读取当前编辑器中打开的方案草稿（含未保存的新方案或修改中的规则列表、赛季与基础过滤器）。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "editor_draft_patch",
            title: "更新编辑器草稿",
            description: "直接修改当前编辑器中的方案草稿（支持新增/更新/删除/重排规则，或更新跳过物品与方案设置），校验通过后立即实时同步到左侧编辑器。规则 target 支持传 categoryPaths（如 [\"equipment\"] 或 [\"equipment/body-armour\"]）由后端自动按分类展开为标准 itemIds，并自动过滤与 dropConditions 不兼容的基底。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "addRule": {
                        "type": "object",
                        "description": "新增一条自定义规则：{ rule: { name, enabled?, hidden?, continue?, baselineEffectItemId?, target: { itemEnabled?, itemIds?, categoryPaths?, excludeCategoryPaths?, priceEnabled?, range?, dropConditions? }, effects? }, index?: number }"
                    },
                    "updateRule": {
                        "type": "object",
                        "description": "修改一条规则：{ ruleId: string, patch: object }（patch.target 同样支持 categoryPaths 自动展开）"
                    },
                    "removeRuleId": { "type": "string", "description": "删除指定 ruleId 的规则" },
                    "reorderRuleIds": { "type": "array", "items": { "type": "string" }, "description": "按完整顺序重排规则" },
                    "skippedItemIds": { "type": "array", "items": { "type": "string" } },
                    "league": { "type": "string" },
                    "strictness": { "type": "integer", "minimum": 0, "maximum": 6 },
                    "style": { "type": "string", "enum": ["default", "aura", "cobalt", "darkmode", "mythic", "vaal", "zen", "customsounds"] },
                    "locale": { "type": "string", "enum": ["cn", "tw", "us"] },
                    "editsEnabled": { "type": "boolean" },
                    "unifiedSoundsEnabled": { "type": "boolean", "description": "自定义音效总开关" },
                    "upsertUnifiedSound": {
                        "type": "object",
                        "description": "新增或更新一条自定义音效（覆盖全部自定义规则与基础过滤器音效）：{ id?, enabled?, itemIds?, categoryPaths?, excludeCategoryPaths?, muted?, sound? }"
                    },
                    "removeUnifiedSound": {
                        "type": "object",
                        "description": "移除自定义音效配置：{ entryId?, itemIds?, categoryPaths? }"
                    },
                    "removeUnifiedSoundId": { "type": "string", "description": "按条目 ID 删除一条自定义音效" },
                    "clearUnifiedSounds": { "type": "boolean", "description": "清空全部自定义音效条目" }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "app_status",
            title: "读取程序状态",
            description: "读取当前服务器、过滤器目录设置、当前服务器的方案数量与已安装概览。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "catalog_categories",
            title: "列出物品分类",
            description: "列出物品目录的一级与二级分类路径及物品数量，便于按分类检索物品。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "locale": { "type": "string", "enum": ["cn", "tw", "us"] }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "catalog_search",
            title: "搜索物品目录",
            description: "按中英文名称关键字或分类路径搜索物品目录，返回标准 itemId。编写规则或跳过物品前必须用此工具确认 itemId。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "搜索关键字（中文或英文）" },
                    "category": { "type": "string", "description": "分类路径前缀，例如 currency、uniques、gameplay" },
                    "priceableOnly": { "type": "boolean", "description": "仅返回可按行情计价的物品" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 },
                    "locale": { "type": "string", "enum": ["cn", "tw", "us"] }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "market_leagues",
            title: "读取赛季列表",
            description: "读取指定或当前服务器的可用赛季列表与默认赛季。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "server": { "type": "string", "enum": ["international", "tencent"] }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "market_query",
            title: "查询行情报价",
            description: "查询本地行情快照中的神圣/崇高/混沌汇率及指定物品单件价格。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "server": { "type": "string", "enum": ["international", "tencent"] },
                    "league": { "type": "string", "description": "赛季 ID；省略则使用当前服务器默认赛季" },
                    "query": { "type": "string", "description": "按物品名搜索报价" },
                    "itemIds": { "type": "array", "items": { "type": "string" }, "description": "按标准 itemId 查询报价" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "market_refresh",
            title: "刷新公开行情",
            description: "从官方公开行情源刷新指定或当前服务器的赛季行情快照。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "server": { "type": "string", "enum": ["international", "tencent"] },
                    "league": { "type": "string", "description": "指定赛季 ID；省略则刷新已安装自动刷新方案及默认赛季" }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_list",
            title: "列出过滤器方案",
            description: "列出当前或指定服务器的全部过滤器方案摘要（id、名称、赛季、基础过滤器、规则数、安装状态）。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "server": { "type": "string", "enum": ["international", "tencent"] }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_get",
            title: "读取方案详情",
            description: "读取指定过滤器方案的完整配置、规则列表、跳过物品与基础规则修改。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_create",
            title: "新建过滤器方案",
            description: "在当前或指定服务器创建新方案，可选自带四个标准价格档或空白规则。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "方案名（1-80 字符，可用作 Windows 文件名）" },
                    "description": { "type": "string", "description": "方案描述（最多 200 字符）" },
                    "league": { "type": "string", "description": "赛季 ID；省略时取默认赛季" },
                    "server": { "type": "string", "enum": ["international", "tencent"] },
                    "useDefaultRules": { "type": "boolean", "description": "是否预置四个价格档规则，默认 true" }
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_duplicate",
            title: "复制过滤器方案",
            description: "复制一个已有方案，生成新的未安装副本。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_update_meta",
            title: "修改方案设置",
            description: "修改方案的名称、描述、赛季、严格度、风格、语言或基础规则修改总开关。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "league": { "type": "string" },
                    "strictness": { "type": "integer", "minimum": 0, "maximum": 6 },
                    "style": { "type": "string", "enum": ["default", "aura", "cobalt", "darkmode", "mythic", "vaal", "zen", "customsounds"] },
                    "locale": { "type": "string", "enum": ["cn", "tw", "us"] },
                    "editsEnabled": { "type": "boolean" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_base_filters",
            title: "查看可用基础过滤器",
            description: "列出游戏目录、方案包导入和已缓存下载源中的可用基础过滤器；传入 schemeId 时同时返回该方案基础过滤器的特效预设摘要。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_set_base_filter",
            title: "设置基础过滤器",
            description: "为方案绑定一个来自 scheme_base_filters 列表的基础过滤器，或传 null 清除基础过滤器切换为纯自定义规则。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "baseFilter": { "description": "scheme_base_filters 返回的 base 对象，或 null 表示清除" }
                },
                "required": ["schemeId", "baseFilter"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "rule_add",
            title: "新增自定义规则",
            description: "向方案新增一条自定义规则，可指定插入位置 index（0 为最高优先级）。规则 target 支持 categoryPaths（如 [\"equipment\"]）由后端自动展开为标准 itemIds 并过滤与 dropConditions 不兼容的基底。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "index": { "type": "integer", "minimum": 0, "description": "插入索引，省略则追加到末尾" },
                    "rule": { "type": "object", "description": "FilterRule 对象（target 可传 itemIds 与/或 categoryPaths、excludeCategoryPaths、dropConditions、range）" }
                },
                "required": ["schemeId", "rule"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "rule_update",
            title: "修改自定义规则",
            description: "按 ruleId 更新一条自定义规则的字段（name、enabled、hidden、continue、baselineEffectItemId、target、effects）。target 同样支持 categoryPaths 自动展开。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "ruleId": { "type": "string" },
                    "patch": { "type": "object", "description": "要合并更新的字段；传 baselineEffectItemId: null 可取消跟随基础特效" }
                },
                "required": ["schemeId", "ruleId", "patch"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "rule_remove",
            title: "删除自定义规则",
            description: "从方案中删除指定 ruleId 的自定义规则。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "ruleId": { "type": "string" }
                },
                "required": ["schemeId", "ruleId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "rule_reorder",
            title: "调整规则顺序",
            description: "按给定 ruleIds 完整顺序重排方案内的自定义规则（靠前优先匹配）。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "ruleIds": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["schemeId", "ruleIds"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "skipped_items_set",
            title: "更新跳过物品",
            description: "添加、移除或替换方案的跳过物品 itemId 名单，也支持按分类路径（addCategories / removeCategories / replaceCategories）批量增删。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "add": { "type": "array", "items": { "type": "string" } },
                    "remove": { "type": "array", "items": { "type": "string" } },
                    "replace": { "type": "array", "items": { "type": "string" } },
                    "addCategories": { "type": "array", "items": { "type": "string" } },
                    "removeCategories": { "type": "array", "items": { "type": "string" } },
                    "replaceCategories": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "base_rules_list",
            title: "检索基础规则",
            description: "检索方案基础过滤器里的原有规则及当前修改状态，返回 blockKey 与条件行。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "query": { "type": "string" },
                    "section": { "type": "string" },
                    "modifiedOnly": { "type": "boolean" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "overlay_upsert",
            title: "编辑基础规则修改",
            description: "按 base_rules_list 返回的 blockKey 创建或更新一条基础规则修改（Overlay）。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "blockKey": { "type": "string" },
                    "hidden": { "type": "boolean" },
                    "enabled": { "type": "boolean" },
                    "conditionLines": { "type": "array", "items": { "type": "string" } },
                    "effects": { "type": "object" }
                },
                "required": ["schemeId", "blockKey"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "overlay_remove",
            title: "还原基础规则",
            description: "移除一条基础规则修改，使其恢复基础过滤器原样。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "overlayId": { "type": "string" }
                },
                "required": ["schemeId", "overlayId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "unified_sound_set",
            title: "设置自定义音效",
            description: "为方案设置物品自定义音效（覆盖全部自定义规则与基础过滤器音效，未设置物品跟随规则；最终命中隐藏规则时自动静音），或切换自定义音效总开关。支持传 itemIds 或 categoryPaths，自定义音频文件 fileName 需存在于方案 soundNames 中。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "unifiedSoundsEnabled": { "type": "boolean", "description": "自定义音效总开关" },
                    "entry": {
                        "type": "object",
                        "description": "自定义音效条目：{ id?, enabled?, itemIds?, categoryPaths?, excludeCategoryPaths?, muted?, sound?: { type: 'builtin', id: 1..16, volume: 0..300, positional? } | { type: 'custom', fileName, volume?: 0..300 } }"
                    }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "unified_sound_remove",
            title: "移除自定义音效",
            description: "从方案移除指定条目 ID、物品 ID / 分类路径或全部自定义音效配置。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "entryId": { "type": "string" },
                    "itemIds": { "type": "array", "items": { "type": "string" } },
                    "categoryPaths": { "type": "array", "items": { "type": "string" } },
                    "clearAll": { "type": "boolean" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_preview",
            title: "生成预览与安全检查",
            description: "对方案运行过滤器生成与安全检查，返回 safetyReport、命中规则统计和可选生成片段。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "includeFilterExcerpt": { "type": "boolean", "description": "是否附带前 120 行自定义规则正文" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_install",
            title: "安装到游戏",
            description: "将方案生成并写入游戏过滤器目录（已安装方案会重新生成覆盖）。必须先通过安全检查。",
            base_tier: ToolTier::High,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_uninstall",
            title: "卸载游戏过滤器",
            description: "从游戏过滤器目录移除已安装的 .filter 文件并保留方案。",
            base_tier: ToolTier::High,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "scheme_remove",
            title: "删除方案",
            description: "删除方案记录，可选是否同时删除游戏目录中的对应 .filter 文件（默认保留）。",
            base_tier: ToolTier::High,
            parameters: json!({
                "type": "object",
                "properties": {
                    "schemeId": { "type": "string" },
                    "removeFile": { "type": "boolean", "description": "是否同时移除游戏目录里的 .filter，默认 false" }
                },
                "required": ["schemeId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "regex_list_mods",
            title: "查询正则词缀表",
            description: "查询换界石（waystone）或碑牌（tablet）的固定属性定义与词缀表。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "item": { "type": "string", "enum": ["waystone", "tablet"] },
                    "query": { "type": "string" },
                    "domain": { "type": "string" },
                    "affix": { "type": "string", "enum": ["prefix", "suffix"] },
                    "negative": { "type": "boolean" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 120 },
                    "server": { "type": "string", "enum": ["international", "tencent"] }
                },
                "required": ["item"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "regex_build",
            title: "生成仓库搜索正则",
            description: "根据给定条件生成换界石或碑牌的仓库搜索正则、字数统计、是否超过 250 字符限制及集市跳过条件。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "item": { "type": "string", "enum": ["waystone", "tablet"] },
                    "conditions": { "type": "object" },
                    "server": { "type": "string", "enum": ["international", "tencent"] },
                    "league": { "type": "string", "description": "可选，传入后返回对应的集市搜索链接" },
                    "status": { "type": "string", "enum": ["securable", "available", "onlineleague", "online", "any"] }
                },
                "required": ["item", "conditions"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "regex_apply",
            title: "填入地图碑牌工具",
            description: "校验并生成正则，同时直接将这组条件填入本工具的地图碑牌工具界面。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "item": { "type": "string", "enum": ["waystone", "tablet"] },
                    "conditions": { "type": "object" },
                    "server": { "type": "string", "enum": ["international", "tencent"] }
                },
                "required": ["item", "conditions"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "regex_saved_list",
            title: "列出常用条件",
            description: "列出地图碑牌工具已保存的常用条件，可按物品过滤。",
            base_tier: ToolTier::Read,
            parameters: json!({
                "type": "object",
                "properties": {
                    "item": { "type": "string", "enum": ["waystone", "tablet"] }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "regex_saved_save",
            title: "保存常用条件",
            description: "将一组条件保存为地图碑牌工具的常用条件；同物品重名时需显式传 overwrite: true 才覆盖。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "item": { "type": "string", "enum": ["waystone", "tablet"] },
                    "name": { "type": "string" },
                    "conditions": { "type": "object" },
                    "overwrite": { "type": "boolean" }
                },
                "required": ["item", "name", "conditions"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "regex_saved_remove",
            title: "删除常用条件",
            description: "按 id 删除一条已保存的常用条件。",
            base_tier: ToolTier::Write,
            parameters: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" }
                },
                "required": ["id"],
                "additionalProperties": false
            }),
        },
    ]
}

pub fn find_spec(name: &str) -> Option<ToolSpec> {
    tool_specs().into_iter().find(|spec| spec.name == name)
}

/// 转换为 OpenAI Responses API 的 `tools` 数组。
pub fn openai_tools() -> Vec<Value> {
    tool_specs()
        .into_iter()
        .map(|spec| {
            json!({
                "type": "function",
                "name": spec.name,
                "description": spec.description,
                "parameters": spec.parameters,
                "strict": false,
            })
        })
        .collect()
}

/// 转换为 MCP `tools/list` 的 `tools` 数组。
pub fn mcp_tools() -> Vec<Value> {
    tool_specs()
        .into_iter()
        .map(|spec| {
            json!({
                "name": spec.name,
                "description": spec.description,
                "inputSchema": spec.parameters,
            })
        })
        .collect()
}

fn is_installed_scheme_write(name: &str) -> bool {
    matches!(
        name,
        "scheme_update_meta"
            | "scheme_set_base_filter"
            | "rule_add"
            | "rule_update"
            | "rule_remove"
            | "rule_reorder"
            | "skipped_items_set"
            | "overlay_upsert"
            | "overlay_remove"
            | "unified_sound_set"
            | "unified_sound_remove"
    )
}

/// 计算一次具体工具调用的权限级别：
/// 修改已安装方案会立即重新生成游戏目录里的 `.filter`，因此自动升级为 High。
pub fn classify_tier(name: &str, args: &Value, store: &Store) -> Option<ToolTier> {
    let spec = find_spec(name)?;
    if spec.base_tier == ToolTier::High {
        return Some(ToolTier::High);
    }
    if is_installed_scheme_write(name) {
        if let Some(scheme_id) = args["schemeId"].as_str() {
            if let Ok(library) = store.load() {
                if Store::get(&library, scheme_id)
                    .is_ok_and(|scheme| scheme.installed.is_some())
                {
                    return Some(ToolTier::High);
                }
            }
        }
    }
    Some(spec.base_tier)
}

/// 为工具轨迹与手动确认卡片生成清晰的标题和影响说明。
pub fn describe_action(name: &str, args: &Value, store: &Store) -> (String, String) {
    let locale = i18n::current_locale();
    let fallback_title = find_spec(name).map(|s| s.title).unwrap_or(name);
    let title = i18n::ai_tool_title(locale, name, fallback_title);
    let scheme_label = |id: &str| -> String {
        store
            .load()
            .ok()
            .and_then(|lib| Store::get(&lib, id).ok().map(|s| (s.name.clone(), s.installed.is_some())))
            .map(|(n, inst)| match (locale, inst) {
                (i18n::UiLocale::ZhCn, true) => {
                    format!("方案「{n}」（已安装，保存后将同步更新游戏目录中的过滤器）")
                }
                (i18n::UiLocale::ZhCn, false) => format!("方案「{n}」"),
                (i18n::UiLocale::ZhTw, true) => {
                    format!("方案「{n}」（已安裝，儲存後將同步更新遊戲目錄中的過濾器）")
                }
                (i18n::UiLocale::ZhTw, false) => format!("方案「{n}」"),
                (i18n::UiLocale::EnUs, true) => {
                    format!("Scheme \"{n}\" (installed; saving will regenerate the game filter)")
                }
                (i18n::UiLocale::EnUs, false) => format!("Scheme \"{n}\""),
            })
            .unwrap_or_else(|| match locale {
                i18n::UiLocale::EnUs => format!("Scheme {id}"),
                _ => format!("方案 {id}"),
            })
    };
    let detail = match name {
        "scheme_install" => i18n::ai_detail_install(
            locale,
            &args["schemeId"].as_str().map(scheme_label).unwrap_or_default(),
        ),
        "scheme_uninstall" => i18n::ai_detail_uninstall(
            locale,
            &args["schemeId"].as_str().map(scheme_label).unwrap_or_default(),
        ),
        "scheme_remove" => i18n::ai_detail_remove(
            locale,
            &args["schemeId"].as_str().map(scheme_label).unwrap_or_default(),
            args["removeFile"].as_bool().unwrap_or(false),
        ),
        "rule_add" => i18n::ai_detail_rule_add(
            locale,
            &args["schemeId"].as_str().map(scheme_label).unwrap_or_default(),
            args["rule"]["name"]
                .as_str()
                .unwrap_or_else(|| i18n::untitled_rule(locale)),
        ),
        "rule_update" => i18n::ai_detail_rule_update(
            locale,
            &args["schemeId"].as_str().map(scheme_label).unwrap_or_default(),
            args["ruleId"].as_str().unwrap_or_default(),
        ),
        "rule_remove" => i18n::ai_detail_rule_remove(
            locale,
            &args["schemeId"].as_str().map(scheme_label).unwrap_or_default(),
            args["ruleId"].as_str().unwrap_or_default(),
        ),
        "scheme_create" => {
            i18n::ai_detail_scheme_create(locale, args["name"].as_str().unwrap_or_default())
        }
        "regex_apply" => i18n::ai_detail_regex_apply(locale, args["item"] == "tablet"),
        "regex_saved_save" => {
            i18n::ai_detail_saved_save(locale, args["name"].as_str().unwrap_or_default())
        }
        _ if args["schemeId"].is_string() => {
            scheme_label(args["schemeId"].as_str().unwrap_or_default())
        }
        _ if args["query"].is_string() => {
            i18n::ai_detail_query(locale, args["query"].as_str().unwrap_or_default())
        }
        _ if args["name"].is_string() => {
            i18n::ai_detail_name(locale, args["name"].as_str().unwrap_or_default())
        }
        _ => String::new(),
    };
    (title, detail)
}

/// 执行单个工具调用，所有错误均收敛为结构化 `{ ok: false, error }`，绝不抛出未捕获异常。
pub fn execute_tool(name: &str, args: &Value, env: &ToolEnv<'_>) -> ToolOutcome {
    if find_spec(name).is_none() {
        return ToolOutcome {
            output: json!({ "ok": false, "error": format!("不允许调用未注册的工具：{name}") }),
            is_error: true,
            changes: vec![],
        };
    }
    match dispatch(name, args, env) {
        Ok((output, changes)) => ToolOutcome {
            output,
            is_error: false,
            changes,
        },
        Err(error) => ToolOutcome {
            output: json!({ "ok": false, "error": error }),
            is_error: true,
            changes: vec![],
        },
    }
}

fn parse_server(value: Option<&Value>, fallback: Server) -> Result<Server> {
    match value {
        None | Some(Value::Null) => Ok(fallback),
        Some(v) => match v.as_str() {
            Some("international") => Ok(Server::International),
            Some("tencent") => Ok(Server::Tencent),
            _ => Err("未知的服务器，仅支持 international 或 tencent".into()),
        },
    }
}

fn require_str<'a>(args: &'a Value, field: &str) -> Result<&'a str> {
    args[field]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少必填参数：{field}"))
}

/// 检查目标方案是否在编辑器中存在未保存的手动修改，避免覆盖草稿。
pub fn check_dirty_ui(ui_context: Option<&UiContext>, scheme_id: &str) -> Result<()> {
    if let Some(ctx) = ui_context {
        if ctx.active_scheme_dirty && ctx.active_scheme_id.as_deref() == Some(scheme_id) {
            let name = ctx.active_scheme_name.as_deref().unwrap_or(scheme_id);
            return Err(format!(
                "方案「{name}」在编辑器中存在未保存的手动修改，请先在界面中保存或放弃草稿，再由 AI 修改该方案。"
            ));
        }
    }
    Ok(())
}

fn check_dirty_draft(env: &ToolEnv<'_>, scheme_id: &str) -> Result<()> {
    check_dirty_ui(env.ui_context, scheme_id)
}

/// 生成与 `lib/rule-id.ts` 同口径的 8 位无偏随机字母数字规则 ID。
fn new_rule_id(taken: &BTreeSet<String>) -> Result<String> {
    const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    const UNBIASED: u8 = 248;
    for _ in 0..100 {
        let mut id = String::with_capacity(8);
        while id.len() < 8 {
            for &byte in Uuid::new_v4().as_bytes() {
                if byte < UNBIASED && id.len() < 8 {
                    id.push(ALPHABET[(byte % 62) as usize] as char);
                }
            }
        }
        if !taken.contains(&id) {
            return Ok(id);
        }
    }
    Err("无法分配不重复的规则 ID".into())
}

fn taken_ids(profile: &Value) -> BTreeSet<String> {
    let mut ids: BTreeSet<String> = ["rules", "overlays"]
        .into_iter()
        .filter_map(|key| profile[key].as_array())
        .flatten()
        .filter_map(|entry| entry["id"].as_str().map(str::to_owned))
        .collect();
    if let Some(entries) = profile["unifiedSounds"]["entries"].as_array() {
        for entry in entries {
            if let Some(id) = entry["id"].as_str() {
                ids.insert(id.to_owned());
            }
        }
    }
    ids
}

fn ensure_unified_sounds_obj(profile: &mut Value) -> Result<&mut serde_json::Map<String, Value>> {
    let root = profile.as_object_mut().ok_or("方案格式无效")?;
    let val = root
        .entry("unifiedSounds")
        .or_insert_with(|| json!({ "enabled": true, "entries": [] }));
    if !val.is_object() {
        *val = json!({ "enabled": true, "entries": [] });
    }
    let obj = val.as_object_mut().ok_or("自定义音效格式无效")?;
    obj.entry("enabled").or_insert(json!(true));
    if !obj.get("entries").is_some_and(Value::is_array) {
        obj.insert("entries".into(), json!([]));
    }
    Ok(obj)
}

fn upsert_unified_sound_in_profile(profile: &mut Value, raw_entry: &Value) -> Result<(String, usize)> {
    let obj = raw_entry.as_object().ok_or("entry 必须是 JSON 对象")?;
    let league = profile["league"].as_str().map(str::to_owned);
    let mut item_ids = Vec::<String>::new();
    let mut seen = BTreeSet::<String>::new();
    if let Some(arr) = obj.get("itemIds").and_then(Value::as_array) {
        for v in arr {
            let s = v
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("itemIds 必须全部是非空字符串")?;
            if seen.insert(s.to_owned()) {
                item_ids.push(s.to_owned());
            }
        }
    }
    let mut expanded_count = 0usize;
    if let Some(cats) = obj.get("categoryPaths").and_then(Value::as_array) {
        if !cats.is_empty() {
            let exclude = obj
                .get("excludeCategoryPaths")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let expanded: Value = engine::call(
                "expandCategoryPaths",
                json!({
                    "categoryPaths": cats,
                    "excludeCategoryPaths": exclude,
                    "league": league,
                }),
            )?;
            expanded_count = expanded["expandedCount"].as_u64().unwrap_or(0) as usize;
            if let Some(arr) = expanded["itemIds"].as_array() {
                for v in arr.iter().filter_map(Value::as_str) {
                    if seen.insert(v.to_owned()) {
                        item_ids.push(v.to_owned());
                    }
                }
            }
        }
    }
    if item_ids.is_empty() {
        return Err("自定义音效条目必须提供至少一个 itemIds 或 categoryPaths".into());
    }
    let used = taken_ids(profile);
    let explicit_id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let muted = obj.get("muted").and_then(Value::as_bool).unwrap_or(false);
    let sound = obj.get("sound").cloned();
    if !muted && sound.as_ref().is_none_or(Value::is_null) {
        return Err("自定义音效条目未静音时必须提供 sound 对象".into());
    }

    let unified = ensure_unified_sounds_obj(profile)?;
    let entries = unified
        .get_mut("entries")
        .and_then(Value::as_array_mut)
        .ok_or("自定义音效列表无效")?;
    let target_id = if let Some(ref eid) = explicit_id {
        if entries.iter().any(|e| e["id"].as_str() == Some(eid.as_str())) {
            eid.clone()
        } else if used.contains(eid) {
            return Err(format!("ID「{eid}」已被方案内其他规则占用"));
        } else {
            eid.clone()
        }
    } else {
        new_rule_id(&used)?
    };

    let mut updated_in_place = false;
    let mut next_entries = Vec::with_capacity(entries.len() + 1);
    for existing in entries.drain(..) {
        if existing["id"].as_str() == Some(target_id.as_str()) {
            let mut built = serde_json::Map::new();
            built.insert("id".into(), json!(target_id));
            built.insert("enabled".into(), json!(enabled));
            built.insert("itemIds".into(), json!(item_ids));
            if muted {
                built.insert("muted".into(), json!(true));
            } else if let Some(ref snd) = sound {
                built.insert("sound".into(), snd.clone());
            }
            next_entries.push(Value::Object(built));
            updated_in_place = true;
            continue;
        }
        let kept: Vec<Value> = existing["itemIds"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter(|v| v.as_str().is_some_and(|s| !seen.contains(s)))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        if kept.is_empty() {
            continue;
        }
        let mut cloned = existing;
        if let Some(m) = cloned.as_object_mut() {
            m.insert("itemIds".into(), Value::Array(kept));
        }
        next_entries.push(cloned);
    }

    if !updated_in_place {
        let mut built = serde_json::Map::new();
        built.insert("id".into(), json!(target_id));
        built.insert("enabled".into(), json!(enabled));
        built.insert("itemIds".into(), json!(item_ids));
        if muted {
            built.insert("muted".into(), json!(true));
        } else if let Some(snd) = sound {
            built.insert("sound".into(), snd);
        }
        next_entries.push(Value::Object(built));
    }

    *entries = next_entries;
    Ok((target_id, expanded_count))
}

fn remove_unified_sound_in_profile(profile: &mut Value, spec: &Value) -> Result<usize> {
    let league = profile["league"].as_str().map(str::to_owned);
    if spec.get("clearAll").and_then(Value::as_bool) == Some(true) {
        let unified = ensure_unified_sounds_obj(profile)?;
        let entries = unified
            .get_mut("entries")
            .and_then(Value::as_array_mut)
            .ok_or("自定义音效列表无效")?;
        let removed = entries.len();
        entries.clear();
        return Ok(removed);
    }
    let entry_id = spec
        .get("entryId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut remove_items = BTreeSet::<String>::new();
    if let Some(arr) = spec.get("itemIds").and_then(Value::as_array) {
        for s in arr.iter().filter_map(Value::as_str) {
            remove_items.insert(s.to_owned());
        }
    }
    if let Some(cats) = spec.get("categoryPaths").and_then(Value::as_array) {
        if !cats.is_empty() {
            let expanded: Value = engine::call(
                "expandCategoryPaths",
                json!({ "categoryPaths": cats, "league": league }),
            )?;
            if let Some(arr) = expanded["itemIds"].as_array() {
                for s in arr.iter().filter_map(Value::as_str) {
                    remove_items.insert(s.to_owned());
                }
            }
        }
    }
    if entry_id.is_none() && remove_items.is_empty() {
        return Err("请至少指定 entryId、itemIds、categoryPaths 或 clearAll".into());
    }
    let unified = ensure_unified_sounds_obj(profile)?;
    let entries = unified
        .get_mut("entries")
        .and_then(Value::as_array_mut)
        .ok_or("自定义音效列表无效")?;
    let before = entries.len();
    if let Some(eid) = entry_id {
        let prev = entries.len();
        entries.retain(|e| e["id"].as_str() != Some(eid));
        if entries.len() == prev {
            return Err(format!("未找到自定义音效条目 {eid}"));
        }
    }
    if !remove_items.is_empty() {
        let mut next = Vec::with_capacity(entries.len());
        for mut entry in entries.drain(..) {
            let kept: Vec<Value> = entry["itemIds"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|v| v.as_str().is_some_and(|s| !remove_items.contains(s)))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            if kept.is_empty() {
                continue;
            }
            if let Some(m) = entry.as_object_mut() {
                m.insert("itemIds".into(), Value::Array(kept));
            }
            next.push(entry);
        }
        *entries = next;
    }
    Ok(before.saturating_sub(entries.len()))
}

fn summarize_scheme(scheme: &Scheme) -> Value {
    let rules = scheme.profile["rules"].as_array().map(Vec::len).unwrap_or(0);
    let enabled_rules = scheme.profile["rules"]
        .as_array()
        .map(|list| list.iter().filter(|r| r["enabled"] == true).count())
        .unwrap_or(0);
    let overlays = scheme.profile["overlays"].as_array().map(Vec::len).unwrap_or(0);
    let unified_sounds = scheme.profile["unifiedSounds"]["entries"]
        .as_array()
        .map(Vec::len)
        .unwrap_or(0);
    let unified_enabled = scheme.profile["unifiedSounds"]["enabled"]
        .as_bool()
        .unwrap_or(true);
    json!({
        "id": scheme.id,
        "name": scheme.name,
        "description": scheme.description,
        "server": scheme.server(),
        "league": scheme.league(),
        "baseFilter": scheme.profile["baseFilter"]["name"],
        "baseFilterHint": scheme.profile["baseFilterHint"],
        "ruleCount": rules,
        "enabledRuleCount": enabled_rules,
        "overlayCount": overlays,
        "unifiedSoundsEnabled": unified_enabled,
        "unifiedSoundCount": unified_sounds,
        "soundCount": scheme.sound_hashes().len(),
        "editsEnabled": scheme.profile["editsEnabled"],
        "installed": scheme.installed.is_some(),
        "marketCapturedAt": scheme.installed.as_ref().and_then(|i| i.market_captured_at.as_ref()),
        "autoRefresh": scheme.auto_refresh,
        "status": scheme.status,
    })
}

fn available_base_filters(env: &ToolEnv<'_>, library: &crate::store::Library) -> Vec<BaseFilter> {
    let mut bases = base_filter::scan(&env.store.base_directory(library)).unwrap_or_default();
    if let Ok(stored) = env.store.stored_filters() {
        bases.extend(stored.into_iter().map(|(base, _)| base));
    }
    if let Ok(cached) = env.store.source_cache("neversink") {
        bases.extend(cached);
    }
    bases
}

fn mutate_scheme_profile(
    env: &ToolEnv<'_>,
    scheme_id: &str,
    mutate: impl FnOnce(&mut Scheme) -> Result<Value>,
) -> Result<(Value, Vec<DataChange>)> {
    check_dirty_draft(env, scheme_id)?;
    let _guard = env.changes.lock().map_err(|e| e.to_string())?;
    let mut library = env.store.load()?;
    let mut working = Store::get(&library, scheme_id)?.clone();
    let extra = mutate(&mut working)?;
    let market = env
        .markets
        .get(&working.server())
        .and_then(|m| m.snapshot(working.league()));
    let retained = working.sound_names();
    let saved = env.store.save(
        &mut library,
        Edit {
            id: Some(working.id.clone()),
            name: working.name.clone(),
            description: working.description.clone(),
            profile: working.profile,
            sounds: BTreeMap::new(),
            retain_sounds: Some(retained),
            base_filter_changed: Some(true),
        },
        market,
    )?;
    let updated = Store::get(&library, &saved.id)?;
    Ok((
        json!({
            "ok": true,
            "scheme": summarize_scheme(updated),
            "regenerated": saved.regenerated,
            "regenerateError": saved.error,
            "result": extra,
        }),
        vec![DataChange::Library {
            scheme_id: Some(saved.id),
        }],
    ))
}

fn dispatch(name: &str, args: &Value, env: &ToolEnv<'_>) -> Result<(Value, Vec<DataChange>)> {
    match name {
        "skill_read" => {
            let skill_name = require_str(args, "name")?;
            let root = prompts::skills_root()?;
            let skill = prompts::read_skill(&root, skill_name)
                .ok_or_else(|| format!("技能目录里没有「{skill_name}」"))?;
            Ok((
                json!({
                    "ok": true,
                    "name": skill.name,
                    "description": skill.description,
                    "content": skill.body,
                }),
                vec![],
            ))
        }
        "http_request" => Ok((http::request(args)?, vec![])),
        "editor_draft_get" => {
            let ctx = env.ui_context.ok_or("当前没有打开编辑器草稿")?;
            let draft = ctx
                .draft_profile
                .as_ref()
                .ok_or("当前不在编辑器视图中，无法读取编辑器草稿")?;
            let sound_names = ctx
                .active_scheme_id
                .as_deref()
                .and_then(|id| {
                    env.store
                        .load()
                        .ok()
                        .and_then(|lib| Store::get(&lib, id).ok().map(Scheme::sound_names))
                })
                .unwrap_or_default();
            Ok((
                json!({
                    "ok": true,
                    "schemeId": ctx.active_scheme_id,
                    "schemeName": ctx.active_scheme_name.as_deref().unwrap_or("未命名方案"),
                    "dirty": ctx.active_scheme_dirty,
                    "soundNames": sound_names,
                    "profile": draft,
                }),
                vec![],
            ))
        }
        "editor_draft_patch" => {
            let ctx = env.ui_context.ok_or("当前没有打开编辑器草稿")?;
            let mut profile = ctx
                .draft_profile
                .clone()
                .ok_or("当前不在编辑器视图中，无法修改编辑器草稿")?;
            let mut details = serde_json::Map::new();
            if let Some(add) = args.get("addRule").and_then(Value::as_object) {
                let raw_rule = add
                    .get("rule")
                    .and_then(Value::as_object)
                    .unwrap_or(add)
                    .clone();
                let league = profile["league"].as_str().map(str::to_string);
                let expanded: Value = engine::call(
                    "expandRuleCategories",
                    json!({ "rule": Value::Object(raw_rule), "league": league }),
                )?;
                let mut rule = expanded["rule"]
                    .as_object()
                    .ok_or("rule 必须是 JSON 对象")?
                    .clone();
                let used = taken_ids(&profile);
                let assigned = match rule.get("id").and_then(Value::as_str) {
                    Some(existing) if !existing.is_empty() && !used.contains(existing) => existing.to_owned(),
                    _ => new_rule_id(&used)?,
                };
                rule.insert("id".into(), json!(assigned));
                rule.entry("enabled").or_insert(json!(true));
                rule.entry("hidden").or_insert(json!(false));
                rule.entry("effects").or_insert(json!({}));
                let rules = profile["rules"].as_array_mut().ok_or("草稿规则列表无效")?;
                let pos = add
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|i| (i as usize).min(rules.len()))
                    .unwrap_or(rules.len());
                rules.insert(pos, Value::Object(rule));
                details.insert("addedRuleId".into(), json!(assigned));
                details.insert("index".into(), json!(pos));
                if expanded["expandedCount"].as_u64().unwrap_or(0) > 0 {
                    details.insert("expandedItemCount".into(), expanded["expandedCount"].clone());
                    details.insert("skippedUnsupportedCount".into(), expanded["skippedUnsupportedCount"].clone());
                    details.insert("skippedSample".into(), expanded["skippedSample"].clone());
                }
            }
            if let Some(update) = args.get("updateRule").and_then(Value::as_object) {
                let rule_id = update
                    .get("ruleId")
                    .and_then(Value::as_str)
                    .ok_or("updateRule 缺少 ruleId")?;
                let patch = update
                    .get("patch")
                    .and_then(Value::as_object)
                    .ok_or("updateRule 缺少 patch 对象")?;
                let league = profile["league"].as_str().map(str::to_string);
                let rules = profile["rules"].as_array_mut().ok_or("草稿规则列表无效")?;
                let entry_val = rules
                    .iter_mut()
                    .find(|r| r["id"].as_str() == Some(rule_id))
                    .ok_or_else(|| format!("草稿中未找到规则 {rule_id}"))?;
                {
                    let entry = entry_val.as_object_mut().ok_or("规则格式无效")?;
                    for (key, value) in patch {
                        if key == "id" {
                            continue;
                        }
                        if value.is_null() {
                            entry.remove(key);
                        } else {
                            entry.insert(key.clone(), value.clone());
                        }
                    }
                }
                let expanded: Value = engine::call("expandRuleCategories", json!({ "rule": entry_val.clone(), "league": league }))?;
                *entry_val = expanded["rule"].clone();
                details.insert("updatedRuleId".into(), json!(rule_id));
                if expanded["expandedCount"].as_u64().unwrap_or(0) > 0 {
                    details.insert("expandedItemCount".into(), expanded["expandedCount"].clone());
                    details.insert("skippedUnsupportedCount".into(), expanded["skippedUnsupportedCount"].clone());
                }
            }
            if let Some(remove_id) = args.get("removeRuleId").and_then(Value::as_str) {
                let rules = profile["rules"].as_array_mut().ok_or("草稿规则列表无效")?;
                let before = rules.len();
                rules.retain(|r| r["id"].as_str() != Some(remove_id));
                if rules.len() == before {
                    return Err(format!("草稿中未找到规则 {remove_id}"));
                }
                details.insert("removedRuleId".into(), json!(remove_id));
            }
            if let Some(order_arr) = args.get("reorderRuleIds").and_then(Value::as_array) {
                let order: Vec<String> = order_arr
                    .iter()
                    .map(|v| v.as_str().map(str::to_owned).ok_or("reorderRuleIds 必须全部是字符串"))
                    .collect::<std::result::Result<_, _>>()
                    .map_err(str::to_owned)?;
                let rules = profile["rules"].as_array_mut().ok_or("草稿规则列表无效")?;
                if order.len() != rules.len() {
                    return Err("reorderRuleIds 数量必须与草稿当前规则数量完全一致".into());
                }
                let mut by_id = BTreeMap::new();
                for rule in rules.drain(..) {
                    let key = rule["id"].as_str().unwrap_or_default().to_owned();
                    by_id.insert(key, rule);
                }
                for key in &order {
                    let rule = by_id
                        .remove(key)
                        .ok_or_else(|| format!("reorderRuleIds 包含无效或重复的规则 ID：{key}"))?;
                    rules.push(rule);
                }
                details.insert("reordered".into(), json!(order));
            }
            if let Some(fields) = profile.as_object_mut() {
                if let Some(v) = args.get("skippedItemIds").and_then(Value::as_array) {
                    fields.insert("skippedItemIds".into(), Value::Array(v.clone()));
                }
                if let Some(v) = args.get("league").and_then(Value::as_str) {
                    fields.insert("league".into(), json!(v));
                }
                if let Some(v) = args.get("strictness").and_then(Value::as_u64) {
                    fields.insert("strictness".into(), json!(v));
                }
                if let Some(v) = args.get("style").and_then(Value::as_str) {
                    fields.insert("style".into(), json!(v));
                }
                if let Some(v) = args.get("locale").and_then(Value::as_str) {
                    fields.insert("locale".into(), json!(v));
                }
                if let Some(v) = args.get("editsEnabled").and_then(Value::as_bool) {
                    fields.insert("editsEnabled".into(), json!(v));
                }
            }
            if args.get("clearUnifiedSounds").and_then(Value::as_bool) == Some(true) {
                let removed = remove_unified_sound_in_profile(&mut profile, &json!({ "clearAll": true }))?;
                details.insert("clearedUnifiedSounds".into(), json!(removed));
            }
            if let Some(rem_id) = args.get("removeUnifiedSoundId").and_then(Value::as_str) {
                remove_unified_sound_in_profile(&mut profile, &json!({ "entryId": rem_id }))?;
                details.insert("removedUnifiedSoundId".into(), json!(rem_id));
            }
            if let Some(rem_spec) = args.get("removeUnifiedSound").filter(|v| v.is_object()) {
                let removed = remove_unified_sound_in_profile(&mut profile, rem_spec)?;
                details.insert("removedUnifiedSoundEntries".into(), json!(removed));
            }
            if let Some(upsert) = args.get("upsertUnifiedSound").filter(|v| v.is_object()) {
                let (entry_id, exp_count) = upsert_unified_sound_in_profile(&mut profile, upsert)?;
                details.insert("unifiedSoundId".into(), json!(entry_id));
                if exp_count > 0 {
                    details.insert("unifiedSoundExpandedCount".into(), json!(exp_count));
                }
            }
            if let Some(enabled) = args.get("unifiedSoundsEnabled").and_then(Value::as_bool) {
                let unified = ensure_unified_sounds_obj(&mut profile)?;
                unified.insert("enabled".into(), json!(enabled));
                details.insert("unifiedSoundsEnabled".into(), json!(enabled));
            }
            let validated: Value = engine::call("validate", profile)?;
            let rule_count = validated["rules"].as_array().map(Vec::len).unwrap_or(0);
            Ok((
                json!({
                    "ok": true,
                    "ruleCount": rule_count,
                    "details": details,
                    "message": "已实时更新编辑器草稿，用户可在左侧预览并保存方案。"
                }),
                vec![DataChange::EditorDraft { profile: validated }],
            ))
        }
        "app_status" => {
            let library = env.store.load()?;
            let server_schemes: Vec<_> = library
                .schemes
                .iter()
                .filter(|s| s.server() == library.server)
                .collect();
            let installed_count = server_schemes.iter().filter(|s| s.installed.is_some()).count();
            let default_league = env
                .markets
                .get(&library.server)
                .and_then(|m| m.catalog(false).ok())
                .and_then(|c| c["defaultLeague"].as_str().map(str::to_owned));
            Ok((
                json!({
                    "ok": true,
                    "server": library.server,
                    "defaultLeague": default_league,
                    "schemeCount": server_schemes.len(),
                    "installedCount": installed_count,
                    "customFilterDirectory": library.settings.filter_directory.is_some(),
                    "filterDirectory": display_directory(&env.store.base_directory(&library)),
                    "refreshSettings": library.refresh(library.server),
                }),
                vec![],
            ))
        }
        "catalog_categories" => {
            let out: Value = engine::call("catalogCategories", args)?;
            Ok((json!({ "ok": true, "data": out }), vec![]))
        }
        "catalog_search" => {
            let out: Value = engine::call("catalogSearch", args)?;
            Ok((json!({ "ok": true, "data": out }), vec![]))
        }
        "market_leagues" => {
            let library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let market = env.markets.get(&server).ok_or("未找到该服务器行情源")?;
            let catalog = market.catalog(false)?;
            Ok((json!({ "ok": true, "server": server, "catalog": catalog }), vec![]))
        }
        "market_query" => {
            let library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let market = env.markets.get(&server).ok_or("未找到该服务器行情源")?;
            let league = match args["league"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                Some(id) => id.to_owned(),
                None => market
                    .catalog(false)
                    .ok()
                    .and_then(|c| c["defaultLeague"].as_str().map(str::to_owned))
                    .unwrap_or_else(|| "Standard".to_owned()),
            };
            let snapshot = market.snapshot(&league);
            let mut payload = args.clone();
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("snapshot".into(), snapshot.unwrap_or(Value::Null));
            }
            let out: Value = engine::call("marketQuery", payload)?;
            Ok((json!({ "ok": true, "server": server, "league": league, "data": out }), vec![]))
        }
        "market_refresh" => {
            let library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let league = args["league"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let refresh = env.refresh_fn.ok_or("当前环境不支持联网刷新行情")?;
            refresh(server, league.clone())?;
            Ok((
                json!({ "ok": true, "server": server, "league": league, "message": "行情已刷新" }),
                vec![DataChange::Library { scheme_id: None }],
            ))
        }
        "scheme_list" => {
            let library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let schemes: Vec<_> = library
                .schemes
                .iter()
                .filter(|s| s.server() == server)
                .map(summarize_scheme)
                .collect();
            Ok((json!({ "ok": true, "server": server, "schemes": schemes }), vec![]))
        }
        "scheme_get" => {
            let id = require_str(args, "schemeId")?;
            let library = env.store.load()?;
            let scheme = Store::get(&library, id)?;
            Ok((
                json!({
                    "ok": true,
                    "scheme": {
                        "id": scheme.id,
                        "name": scheme.name,
                        "description": scheme.description,
                        "server": scheme.server(),
                        "autoRefresh": scheme.auto_refresh,
                        "installed": scheme.installed,
                        "status": scheme.status,
                        "soundNames": scheme.sound_names(),
                        "profile": scheme.profile,
                    }
                }),
                vec![],
            ))
        }
        "scheme_create" => {
            let name = require_str(args, "name")?;
            let description = args["description"].as_str().unwrap_or_default();
            let use_default_rules = args["useDefaultRules"].as_bool().unwrap_or(true);
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let mut library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let league = match args["league"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                Some(l) => l.to_owned(),
                None => env
                    .markets
                    .get(&server)
                    .and_then(|m| m.catalog(false).ok())
                    .and_then(|c| c["defaultLeague"].as_str().map(str::to_owned))
                    .unwrap_or_else(|| "Standard".to_owned()),
            };
            let profile: Value = engine::call(
                "defaultProfile",
                json!({ "server": server, "league": league, "useDefaultRules": use_default_rules }),
            )?;
            let id = env
                .store
                .add(&mut library, name, description, profile, BTreeMap::new())?;
            let created = Store::get(&library, &id)?;
            Ok((
                json!({ "ok": true, "scheme": summarize_scheme(created) }),
                vec![DataChange::Library { scheme_id: Some(id) }],
            ))
        }
        "scheme_duplicate" => {
            let id = require_str(args, "schemeId")?;
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let mut library = env.store.load()?;
            let new_id = env.store.duplicate(&mut library, id)?;
            let copied = Store::get(&library, &new_id)?;
            Ok((
                json!({ "ok": true, "scheme": summarize_scheme(copied) }),
                vec![DataChange::Library {
                    scheme_id: Some(new_id),
                }],
            ))
        }
        "scheme_update_meta" => {
            let id = require_str(args, "schemeId")?;
            check_dirty_draft(env, id)?;
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let mut library = env.store.load()?;
            let current = Store::get(&library, id)?;
            let next_name = args["name"].as_str().unwrap_or(&current.name).to_owned();
            let next_desc = args["description"]
                .as_str()
                .unwrap_or(&current.description)
                .to_owned();
            if next_name != current.name || next_desc != current.description {
                env.store.set_info(&mut library, id, &next_name, &next_desc)?;
            }
            let has_profile_patch = ["league", "strictness", "style", "locale", "editsEnabled"]
                .iter()
                .any(|k| args.get(*k).is_some_and(|v| !v.is_null()));
            let mut regenerated = false;
            let mut regenerate_error = None;
            if has_profile_patch {
                let mut scheme = Store::get(&library, id)?.clone();
                let fields = scheme.profile.as_object_mut().ok_or("方案格式无效")?;
                if let Some(v) = args["league"].as_str() {
                    fields.insert("league".into(), json!(v));
                }
                if let Some(v) = args["strictness"].as_u64() {
                    fields.insert("strictness".into(), json!(v));
                }
                if let Some(v) = args["style"].as_str() {
                    fields.insert("style".into(), json!(v));
                }
                if let Some(v) = args["locale"].as_str() {
                    fields.insert("locale".into(), json!(v));
                }
                if let Some(v) = args["editsEnabled"].as_bool() {
                    fields.insert("editsEnabled".into(), json!(v));
                }
                let market = env
                    .markets
                    .get(&scheme.server())
                    .and_then(|m| m.snapshot(scheme.league()));
                let retained = scheme.sound_names();
                let saved = env.store.save(
                    &mut library,
                    Edit {
                        id: Some(id.to_owned()),
                        name: scheme.name,
                        description: scheme.description,
                        profile: scheme.profile,
                        sounds: BTreeMap::new(),
                        retain_sounds: Some(retained),
                        base_filter_changed: Some(false),
                    },
                    market,
                )?;
                regenerated = saved.regenerated;
                regenerate_error = saved.error;
            }
            let updated = Store::get(&library, id)?;
            Ok((
                json!({
                    "ok": true,
                    "scheme": summarize_scheme(updated),
                    "regenerated": regenerated,
                    "regenerateError": regenerate_error,
                }),
                vec![DataChange::Library {
                    scheme_id: Some(id.to_owned()),
                }],
            ))
        }
        "scheme_base_filters" => {
            let library = env.store.load()?;
            let bases = available_base_filters(env, &library);
            let mut presets = Value::Null;
            if let Some(id) = args["schemeId"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                let scheme = Store::get(&library, id)?;
                if !scheme.profile["baseFilter"].is_null() {
                    if let Ok(base) = serde_json::from_value::<BaseFilter>(scheme.profile["baseFilter"].clone()) {
                        if let Ok(inspection) = env.store.base_styles(base) {
                            let list = inspection["presets"]
                                .as_array()
                                .map(|items| items.iter().take(40).cloned().collect::<Vec<_>>())
                                .unwrap_or_default();
                            presets = json!(list);
                        }
                    }
                }
            }
            Ok((
                json!({ "ok": true, "available": bases, "schemePresets": presets }),
                vec![],
            ))
        }
        "scheme_set_base_filter" => {
            let id = require_str(args, "schemeId")?;
            let raw_base = args.get("baseFilter").ok_or("缺少参数 baseFilter")?;
            let resolved: Option<BaseFilter> = if raw_base.is_null() {
                None
            } else {
                let candidate: BaseFilter =
                    serde_json::from_value(raw_base.clone()).map_err(|_| "基础过滤器格式无效")?;
                let library = env.store.load()?;
                let allowed = available_base_filters(env, &library);
                let matched = allowed
                    .into_iter()
                    .find(|entry| serde_json::to_value(entry).ok() == serde_json::to_value(&candidate).ok())
                    .ok_or("只能选用 scheme_base_filters 列出的本机可用基础过滤器，不允许指定任意文件路径")?;
                Some(matched)
            };
            mutate_scheme_profile(env, id, |scheme| {
                let fields = scheme.profile.as_object_mut().ok_or("方案格式无效")?;
                match &resolved {
                    Some(base) => {
                        fields.insert("baseFilter".into(), json!(base));
                        fields.remove("baseFilterHint");
                    }
                    None => {
                        fields.remove("baseFilter");
                        fields.remove("baseFilterHint");
                    }
                }
                Ok(json!({ "baseFilter": resolved }))
            })
        }
        "rule_add" => {
            let id = require_str(args, "schemeId")?;
            let raw_rule = args["rule"]
                .as_object()
                .ok_or("rule 必须是 JSON 对象")?
                .clone();
            let index = args["index"].as_u64().map(|v| v as usize);
            mutate_scheme_profile(env, id, |scheme| {
                let league = scheme.profile["league"].as_str().map(str::to_string);
                let expanded: Value = engine::call(
                    "expandRuleCategories",
                    json!({ "rule": Value::Object(raw_rule.clone()), "league": league }),
                )?;
                let mut rule = expanded["rule"]
                    .as_object()
                    .ok_or("rule 必须是 JSON 对象")?
                    .clone();
                let used = taken_ids(&scheme.profile);
                let assigned = match rule.get("id").and_then(Value::as_str) {
                    Some(existing) if !existing.is_empty() && !used.contains(existing) => existing.to_owned(),
                    _ => new_rule_id(&used)?,
                };
                rule.insert("id".into(), json!(assigned));
                rule.entry("enabled").or_insert(json!(true));
                rule.entry("hidden").or_insert(json!(false));
                rule.entry("effects").or_insert(json!({}));
                let rules = scheme.profile["rules"]
                    .as_array_mut()
                    .ok_or("方案规则列表无效")?;
                let pos = index.map(|i| i.min(rules.len())).unwrap_or(rules.len());
                rules.insert(pos, Value::Object(rule));
                Ok(json!({
                    "ruleId": assigned,
                    "index": pos,
                    "expandedItemCount": expanded["expandedCount"],
                    "skippedUnsupportedCount": expanded["skippedUnsupportedCount"],
                    "skippedSample": expanded["skippedSample"],
                }))
            })
        }
        "rule_update" => {
            let id = require_str(args, "schemeId")?;
            let rule_id = require_str(args, "ruleId")?;
            let patch = args["patch"]
                .as_object()
                .ok_or("patch 必须是 JSON 对象")?;
            mutate_scheme_profile(env, id, |scheme| {
                let league = scheme.profile["league"].as_str().map(str::to_string);
                let rules = scheme.profile["rules"]
                    .as_array_mut()
                    .ok_or("方案规则列表无效")?;
                let entry_val = rules
                    .iter_mut()
                    .find(|r| r["id"].as_str() == Some(rule_id))
                    .ok_or_else(|| format!("未找到规则 {rule_id}"))?;
                {
                    let entry = entry_val.as_object_mut().ok_or("规则格式无效")?;
                    for (key, value) in patch {
                        if key == "id" {
                            continue;
                        }
                        if value.is_null() {
                            entry.remove(key);
                        } else {
                            entry.insert(key.clone(), value.clone());
                        }
                    }
                }
                let expanded: Value = engine::call("expandRuleCategories", json!({ "rule": entry_val.clone(), "league": league }))?;
                *entry_val = expanded["rule"].clone();
                Ok(json!({
                    "ruleId": rule_id,
                    "expandedItemCount": expanded["expandedCount"],
                    "skippedUnsupportedCount": expanded["skippedUnsupportedCount"],
                }))
            })
        }
        "rule_remove" => {
            let id = require_str(args, "schemeId")?;
            let rule_id = require_str(args, "ruleId")?;
            mutate_scheme_profile(env, id, |scheme| {
                let rules = scheme.profile["rules"]
                    .as_array_mut()
                    .ok_or("方案规则列表无效")?;
                let before = rules.len();
                rules.retain(|r| r["id"].as_str() != Some(rule_id));
                if rules.len() == before {
                    return Err(format!("未找到规则 {rule_id}"));
                }
                Ok(json!({ "removedRuleId": rule_id }))
            })
        }
        "rule_reorder" => {
            let id = require_str(args, "schemeId")?;
            let order: Vec<String> = args["ruleIds"]
                .as_array()
                .ok_or("ruleIds 必须是字符串数组")?
                .iter()
                .map(|v| v.as_str().map(str::to_owned).ok_or("ruleIds 必须全部是字符串"))
                .collect::<std::result::Result<_, _>>()
                .map_err(str::to_owned)?;
            mutate_scheme_profile(env, id, |scheme| {
                let rules = scheme.profile["rules"]
                    .as_array_mut()
                    .ok_or("方案规则列表无效")?;
                if order.len() != rules.len() {
                    return Err("ruleIds 数量必须与方案当前规则数量完全一致".into());
                }
                let mut by_id = BTreeMap::new();
                for rule in rules.drain(..) {
                    let key = rule["id"].as_str().unwrap_or_default().to_owned();
                    by_id.insert(key, rule);
                }
                for key in &order {
                    let rule = by_id
                        .remove(key)
                        .ok_or_else(|| format!("ruleIds 包含无效或重复的规则 ID：{key}"))?;
                    rules.push(rule);
                }
                Ok(json!({ "ruleIds": order }))
            })
        }
        "skipped_items_set" => {
            let id = require_str(args, "schemeId")?;
            let expand_cats = |field: &str| -> Result<Vec<String>> {
                let Some(arr) = args.get(field).and_then(Value::as_array) else {
                    return Ok(vec![]);
                };
                if arr.is_empty() {
                    return Ok(vec![]);
                }
                let out: Value = engine::call("expandCategoryPaths", json!({ "categoryPaths": arr }))?;
                Ok(out["itemIds"]
                    .as_array()
                    .map(|list| list.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                    .unwrap_or_default())
            };
            let replace_cats = expand_cats("replaceCategories")?;
            let add_cats = expand_cats("addCategories")?;
            let remove_cats = expand_cats("removeCategories")?;
            let has_replace_cats = args.get("replaceCategories").and_then(Value::as_array).is_some();
            mutate_scheme_profile(env, id, |scheme| {
                let mut current: BTreeSet<String> = if let Some(replace) = args["replace"].as_array() {
                    replace
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .chain(replace_cats.into_iter())
                        .collect()
                } else if has_replace_cats {
                    replace_cats.into_iter().collect()
                } else {
                    scheme.profile["skippedItemIds"]
                        .as_array()
                        .map(|list| {
                            list.iter()
                                .filter_map(|v| v.as_str().map(str::to_owned))
                                .collect()
                        })
                        .unwrap_or_default()
                };
                if let Some(add) = args["add"].as_array() {
                    for item in add.iter().filter_map(Value::as_str) {
                        current.insert(item.to_owned());
                    }
                }
                for item in add_cats {
                    current.insert(item);
                }
                if let Some(remove) = args["remove"].as_array() {
                    for item in remove.iter().filter_map(Value::as_str) {
                        current.remove(item);
                    }
                }
                for item in remove_cats {
                    current.remove(&item);
                }
                let list: Vec<String> = current.into_iter().collect();
                let count = list.len();
                scheme.profile["skippedItemIds"] = json!(list);
                Ok(json!({ "skippedCount": count }))
            })
        }
        "base_rules_list" => {
            let id = require_str(args, "schemeId")?;
            let library = env.store.load()?;
            let scheme = Store::get(&library, id)?;
            if scheme.profile["baseFilter"].is_null() {
                return Err("该方案未选择基础过滤器".into());
            }
            let base: BaseFilter = serde_json::from_value(scheme.profile["baseFilter"].clone())
                .map_err(|_| "基础过滤器来源无效")?;
            let data = env.store.base_rules(base, &scheme.profile["overlays"])?;
            let query = args["query"].as_str().unwrap_or_default().trim().to_lowercase();
            let section = args["section"].as_str().unwrap_or_default().trim().to_lowercase();
            let modified_only = args["modifiedOnly"].as_bool().unwrap_or(false);
            let limit = args["limit"].as_u64().unwrap_or(30).clamp(1, 100) as usize;
            let rules = data["rules"].as_array().cloned().unwrap_or_default();
            let filtered: Vec<Value> = rules
                .into_iter()
                .filter(|rule| {
                    if modified_only && rule["overlay"].is_null() {
                        return false;
                    }
                    if !section.is_empty()
                        && !rule["section"]
                            .as_str()
                            .unwrap_or_default()
                            .to_lowercase()
                            .contains(&section)
                    {
                        return false;
                    }
                    if !query.is_empty() {
                        let hay = format!(
                            "{} {} {}",
                            rule["summary"].as_str().unwrap_or_default(),
                            rule["section"].as_str().unwrap_or_default(),
                            rule["blockKey"].as_str().unwrap_or_default()
                        )
                        .to_lowercase();
                        if !hay.contains(&query) {
                            return false;
                        }
                    }
                    true
                })
                .collect();
            let total = filtered.len();
            Ok((
                json!({
                    "ok": true,
                    "total": total,
                    "truncated": total > limit,
                    "rules": filtered.into_iter().take(limit).collect::<Vec<_>>(),
                    "invalidOverlays": data["invalid"],
                }),
                vec![],
            ))
        }
        "overlay_upsert" => {
            let id = require_str(args, "schemeId")?;
            let block_key = require_str(args, "blockKey")?;
            let library = env.store.load()?;
            let scheme = Store::get(&library, id)?;
            if scheme.profile["baseFilter"].is_null() {
                return Err("该方案未选择基础过滤器".into());
            }
            let base: BaseFilter = serde_json::from_value(scheme.profile["baseFilter"].clone())
                .map_err(|_| "基础过滤器来源无效")?;
            let base_name = base.name().to_owned();
            let inspected = env.store.base_rules(base, &scheme.profile["overlays"])?;
            let target_rule = inspected["rules"]
                .as_array()
                .and_then(|list| list.iter().find(|r| r["blockKey"].as_str() == Some(block_key)))
                .ok_or_else(|| format!("基础过滤器中未找到 blockKey 为「{block_key}」的规则"))?
                .clone();
            let conditions = target_rule["conditions"].clone();
            mutate_scheme_profile(env, id, |working| {
                let used = taken_ids(&working.profile);
                let overlays = working.profile["overlays"]
                    .as_array_mut()
                    .ok_or("方案基础规则修改列表无效")?;
                let existing = overlays.iter_mut().find(|entry| {
                    entry["baseName"].as_str() == Some(&base_name)
                        && entry["conditions"]
                            .as_array()
                            .map(|lines| {
                                lines
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .collect::<Vec<_>>()
                                    .join("\n")
                                    .to_lowercase()
                            })
                            .as_deref()
                            == Some(block_key)
                });
                let overlay_id = if let Some(entry) = existing {
                    let obj = entry.as_object_mut().ok_or("修改项格式无效")?;
                    if let Some(v) = args.get("hidden").and_then(Value::as_bool) {
                        obj.insert("hidden".into(), json!(v));
                    }
                    if let Some(v) = args.get("enabled").and_then(Value::as_bool) {
                        obj.insert("enabled".into(), json!(v));
                    }
                    if let Some(v) = args.get("conditionLines").and_then(Value::as_array) {
                        obj.insert("conditionLines".into(), Value::Array(v.clone()));
                    }
                    if let Some(v) = args.get("effects").and_then(Value::as_object) {
                        obj.insert("effects".into(), Value::Object(v.clone()));
                    }
                    obj["id"].as_str().unwrap_or_default().to_owned()
                } else {
                    let overlay_id = new_rule_id(&used)?;
                    let mut entry = serde_json::Map::new();
                    entry.insert("id".into(), json!(overlay_id));
                    entry.insert("baseName".into(), json!(base_name));
                    entry.insert("conditions".into(), conditions);
                    entry.insert("enabled".into(), json!(args["enabled"].as_bool().unwrap_or(true)));
                    if let Some(v) = args.get("hidden").and_then(Value::as_bool) {
                        entry.insert("hidden".into(), json!(v));
                    }
                    if let Some(v) = args.get("conditionLines").and_then(Value::as_array) {
                        entry.insert("conditionLines".into(), Value::Array(v.clone()));
                    }
                    entry.insert(
                        "effects".into(),
                        args.get("effects")
                            .filter(|v| v.is_object())
                            .cloned()
                            .unwrap_or_else(|| json!({})),
                    );
                    overlays.push(Value::Object(entry));
                    overlay_id
                };
                Ok(json!({ "overlayId": overlay_id }))
            })
        }
        "overlay_remove" => {
            let id = require_str(args, "schemeId")?;
            let overlay_id = require_str(args, "overlayId")?;
            mutate_scheme_profile(env, id, |scheme| {
                let overlays = scheme.profile["overlays"]
                    .as_array_mut()
                    .ok_or("方案基础规则修改列表无效")?;
                let before = overlays.len();
                overlays.retain(|entry| entry["id"].as_str() != Some(overlay_id));
                if overlays.len() == before {
                    return Err(format!("未找到基础规则修改 {overlay_id}"));
                }
                Ok(json!({ "removedOverlayId": overlay_id }))
            })
        }
        "unified_sound_set" => {
            let id = require_str(args, "schemeId")?;
            let has_entry = args.get("entry").is_some_and(Value::is_object);
            let has_enabled = args.get("unifiedSoundsEnabled").is_some_and(Value::is_boolean);
            if !has_entry && !has_enabled {
                return Err("请至少提供 entry 或 unifiedSoundsEnabled".into());
            }
            mutate_scheme_profile(env, id, |scheme| {
                let mut res = serde_json::Map::new();
                if let Some(raw_entry) = args.get("entry").filter(|v| v.is_object()) {
                    if raw_entry["muted"] != true && raw_entry["sound"]["type"] == "custom" {
                        if let Some(fname) = raw_entry["sound"]["fileName"].as_str() {
                            if !scheme.sound_hashes().contains_key(fname) {
                                return Err(format!(
                                    "方案音效库中不存在自定义音效「{fname}」，请先在编辑器中导入该音频或改用内置音效"
                                ));
                            }
                        }
                    }
                    let (entry_id, exp) =
                        upsert_unified_sound_in_profile(&mut scheme.profile, raw_entry)?;
                    res.insert("entryId".into(), json!(entry_id));
                    if exp > 0 {
                        res.insert("expandedItemCount".into(), json!(exp));
                    }
                }
                if let Some(flag) = args.get("unifiedSoundsEnabled").and_then(Value::as_bool) {
                    let unified = ensure_unified_sounds_obj(&mut scheme.profile)?;
                    unified.insert("enabled".into(), json!(flag));
                    res.insert("unifiedSoundsEnabled".into(), json!(flag));
                }
                let validated: Value = engine::call("validate", scheme.profile.clone())?;
                scheme.profile = validated;
                Ok(Value::Object(res))
            })
        }
        "unified_sound_remove" => {
            let id = require_str(args, "schemeId")?;
            mutate_scheme_profile(env, id, |scheme| {
                let removed = remove_unified_sound_in_profile(&mut scheme.profile, args)?;
                let validated: Value = engine::call("validate", scheme.profile.clone())?;
                scheme.profile = validated;
                Ok(json!({ "removedEntries": removed }))
            })
        }
        "scheme_preview" => {
            let id = require_str(args, "schemeId")?;
            let include_excerpt = args["includeFilterExcerpt"].as_bool().unwrap_or(false);
            let library = env.store.load()?;
            let scheme = Store::get(&library, id)?;
            let market = env
                .markets
                .get(&scheme.server())
                .and_then(|m| m.snapshot(scheme.league()));
            let result = env.store.preview(scheme.profile.clone(), market)?;
            let excerpt = if include_excerpt {
                result["filterFile"].as_str().map(|text| {
                    text.lines().take(120).collect::<Vec<_>>().join("\n")
                })
            } else {
                None
            };
            Ok((
                json!({
                    "ok": true,
                    "schemeId": scheme.id,
                    "schemeName": scheme.name,
                    "safetyReport": result["safetyReport"],
                    "appliedRules": result["appliedRules"],
                    "marketIssue": result["marketIssue"],
                    "filterExcerpt": excerpt,
                }),
                vec![],
            ))
        }
        "scheme_install" => {
            let id = require_str(args, "schemeId")?;
            check_dirty_draft(env, id)?;
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let mut library = env.store.load()?;
            let directory = library.settings.filter_directory.clone();
            let target = Store::get(&library, id)?;
            env.store
                .check_install_target(&library, target, &target.name)?;
            let scheme = Store::get_mut(&mut library, id)?;
            let snapshot = env
                .markets
                .get(&scheme.server())
                .and_then(|m| m.snapshot(scheme.league()));
            let outcome = env.store.install(scheme, snapshot, directory.as_deref());
            if let Err(reason) = &outcome {
                scheme.set_status(Some(SchemeStatusKind::Error), reason.to_owned());
            }
            env.store.persist(&library)?;
            outcome?;
            let updated = Store::get(&library, id)?;
            Ok((
                json!({ "ok": true, "scheme": summarize_scheme(updated) }),
                vec![DataChange::Library {
                    scheme_id: Some(id.to_owned()),
                }],
            ))
        }
        "scheme_uninstall" => {
            let id = require_str(args, "schemeId")?;
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let mut library = env.store.load()?;
            env.store.uninstall(&mut library, id)?;
            let updated = Store::get(&library, id)?;
            Ok((
                json!({ "ok": true, "scheme": summarize_scheme(updated) }),
                vec![DataChange::Library {
                    scheme_id: Some(id.to_owned()),
                }],
            ))
        }
        "scheme_remove" => {
            let id = require_str(args, "schemeId")?;
            let remove_file = args["removeFile"].as_bool().unwrap_or(false);
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let mut library = env.store.load()?;
            let name = Store::get(&library, id)?.name.clone();
            env.store.remove(&mut library, id, remove_file)?;
            Ok((
                json!({ "ok": true, "removedId": id, "removedName": name, "removedFile": remove_file }),
                vec![DataChange::Library { scheme_id: None }],
            ))
        }
        "regex_list_mods" => {
            let library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let mut payload = args.clone();
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("server".into(), json!(server));
            }
            let out: Value = engine::call("regexListMods", payload)?;
            Ok((json!({ "ok": true, "data": out }), vec![]))
        }
        "regex_build" => {
            let library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let mut payload = args.clone();
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("server".into(), json!(server));
            }
            let out: Value = engine::call("regexBuild", payload)?;
            Ok((json!({ "ok": true, "data": out }), vec![]))
        }
        "regex_apply" => {
            let library = env.store.load()?;
            let server = parse_server(args.get("server"), library.server)?;
            let mut payload = args.clone();
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("server".into(), json!(server));
            }
            let out: Value = engine::call("regexBuild", payload)?;
            let item = out["item"].as_str().unwrap_or("waystone").to_owned();
            let conditions = out["conditions"].clone();
            Ok((
                json!({ "ok": true, "applied": true, "data": out }),
                vec![DataChange::RegexApply { item, conditions }],
            ))
        }
        "regex_saved_list" => {
            let list = env.saved_conditions.load()?;
            let filter_item = args["item"].as_str();
            let filtered: Vec<_> = list
                .into_iter()
                .filter(|entry| filter_item.is_none_or(|item| entry.item == item))
                .collect();
            Ok((json!({ "ok": true, "items": filtered }), vec![]))
        }
        "regex_saved_save" => {
            let item = require_str(args, "item")?;
            let name = require_str(args, "name")?;
            let overwrite = args["overwrite"].as_bool().unwrap_or(false);
            let normalized: Value = engine::call(
                "regexBuild",
                json!({ "item": item, "conditions": args["conditions"] }),
            )?;
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let current = env.saved_conditions.load()?;
            let existing = current
                .iter()
                .find(|entry| entry.item == item && entry.name == name);
            if let Some(found) = existing {
                if !overwrite {
                    return Ok((
                        json!({
                            "ok": false,
                            "conflict": true,
                            "existingId": found.id,
                            "error": format!("已经有同名的常用条件「{name}」，如需覆盖请确认后传入 overwrite: true"),
                        }),
                        vec![],
                    ));
                }
            }
            let list = env.saved_conditions.put(saved_conditions::SavedInput {
                id: existing.map(|entry| entry.id.clone()),
                name: name.to_owned(),
                item: item.to_owned(),
                conditions: normalized["conditions"].clone(),
            })?;
            Ok((
                json!({
                    "ok": true,
                    "overwritten": existing.is_some(),
                    "items": list,
                }),
                vec![DataChange::SavedConditions],
            ))
        }
        "regex_saved_remove" => {
            let id = require_str(args, "id")?;
            let _guard = env.changes.lock().map_err(|e| e.to_string())?;
            let list = env.saved_conditions.remove(id)?;
            Ok((
                json!({ "ok": true, "items": list }),
                vec![DataChange::SavedConditions],
            ))
        }
        _ => Err(format!("未知工具：{name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_env(dir: &tempfile::TempDir) -> (Store, saved_conditions::File, BTreeMap<Server, market::Market>, Mutex<()>) {
        let root = dir.path().join("data");
        let game = dir.path().join("game");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&game).unwrap();
        let store = Store::new(root.clone(), game);
        let saved = saved_conditions::File::new(root.join("saved-conditions.json"));
        let markets = BTreeMap::from([
            (Server::International, market::Market::new(root.join("market"), Server::International).unwrap()),
            (Server::Tencent, market::Market::new(root.join("market-tencent"), Server::Tencent).unwrap()),
        ]);
        (store, saved, markets, Mutex::new(()))
    }

    #[test]
    fn rejects_unregistered_tools_and_arbitrary_local_base_paths() {
        let dir = tempfile::tempdir().unwrap();
        let (store, saved, markets, changes) = test_env(&dir);
        let env = ToolEnv {
            store: &store,
            saved_conditions: &saved,
            markets: &markets,
            changes: &changes,
            refresh_fn: None,
            ui_context: None,
        };
        let bad = execute_tool("bash", &json!({ "cmd": "whoami" }), &env);
        assert!(bad.is_error);
        assert!(bad.output["error"].as_str().unwrap().contains("不允许"));

        let created = execute_tool(
            "scheme_create",
            &json!({ "name": "测试方案", "useDefaultRules": false }),
            &env,
        );
        assert!(!created.is_error, "{:?}", created.output);
        let scheme_id = created.output["scheme"]["id"].as_str().unwrap().to_owned();

        // 尝试绑定任意路径应被拒绝。
        let evil_base = execute_tool(
            "scheme_set_base_filter",
            &json!({
                "schemeId": scheme_id,
                "baseFilter": { "kind": "local", "path": "C:\\Windows\\win.ini", "name": "win.ini" }
            }),
            &env,
        );
        assert!(evil_base.is_error);
    }

    #[test]
    fn end_to_end_scheme_rules_preview_dirty_guard_and_regex_saved() {
        let dir = tempfile::tempdir().unwrap();
        let (store, saved, markets, changes) = test_env(&dir);
        let env = ToolEnv {
            store: &store,
            saved_conditions: &saved,
            markets: &markets,
            changes: &changes,
            refresh_fn: None,
            ui_context: None,
        };

        // 1. 新建方案并添加规则
        let created = execute_tool(
            "scheme_create",
            &json!({ "name": "AI 演示方案", "useDefaultRules": false }),
            &env,
        );
        assert!(!created.is_error);
        let scheme_id = created.output["scheme"]["id"].as_str().unwrap().to_owned();

        // 未安装方案修改属于 Write 级
        assert_eq!(
            classify_tier("rule_add", &json!({ "schemeId": scheme_id }), &store),
            Some(ToolTier::Write)
        );
        // 删除/安装属于 High 级
        assert_eq!(
            classify_tier("scheme_remove", &json!({ "schemeId": scheme_id }), &store),
            Some(ToolTier::High)
        );

        let added = execute_tool(
            "rule_add",
            &json!({
                "schemeId": scheme_id,
                "rule": {
                    "name": "高亮神圣石",
                    "target": { "itemEnabled": true, "itemIds": ["divine-orb"], "priceEnabled": false },
                    "effects": { "beam": "Red", "icon": "0 Red Star", "font": { "fontSize": 45 } }
                }
            }),
            &env,
        );
        assert!(!added.is_error, "{:?}", added.output);
        let rule_id = added.output["result"]["ruleId"].as_str().unwrap().to_owned();

        // 2. 编辑器草稿未保存时阻止覆写
        let dirty_ctx = UiContext {
            active_scheme_id: Some(scheme_id.clone()),
            active_scheme_name: Some("AI 演示方案".into()),
            active_scheme_dirty: true,
            ..Default::default()
        };
        let dirty_env = ToolEnv {
            ui_context: Some(&dirty_ctx),
            ..env
        };
        let blocked = execute_tool(
            "rule_update",
            &json!({ "schemeId": scheme_id, "ruleId": rule_id, "patch": { "name": "新名字" } }),
            &dirty_env,
        );
        assert!(blocked.is_error);
        assert!(blocked.output["error"].as_str().unwrap().contains("未保存"));

        // 3. 预览与安全检查
        let preview = execute_tool(
            "scheme_preview",
            &json!({ "schemeId": scheme_id, "includeFilterExcerpt": true }),
            &env,
        );
        assert!(!preview.is_error, "{:?}", preview.output);
        assert_eq!(preview.output["safetyReport"]["passed"], true);

        // 4. 正则常用条件保存与重名冲突保护
        let saved_first = execute_tool(
            "regex_saved_save",
            &json!({ "item": "waystone", "name": "高阶图", "conditions": { "tier": [15, 16] } }),
            &env,
        );
        assert!(!saved_first.is_error);
        let conflict = execute_tool(
            "regex_saved_save",
            &json!({ "item": "waystone", "name": "高阶图", "conditions": { "tier": [14, 16] } }),
            &env,
        );
        assert_eq!(conflict.output["conflict"], true);
        let overwrite = execute_tool(
            "regex_saved_save",
            &json!({ "item": "waystone", "name": "高阶图", "conditions": { "tier": [14, 16] }, "overwrite": true }),
            &env,
        );
        assert_eq!(overwrite.output["overwritten"], true);

        // 5. 编辑器草稿按分类路径展开并兼容掉落条件（含装备未鉴定阶级与误填分类进 itemIds 的容错）
        let default_profile: Value = engine::call("defaultProfile", json!({ "server": "tencent", "league": "0.5.5" })).unwrap();
        let draft_ctx = UiContext {
            view: Some("editor".into()),
            active_scheme_name: Some("未命名方案".into()),
            draft_profile: Some(default_profile),
            ..Default::default()
        };
        let draft_env = ToolEnv {
            ui_context: Some(&draft_ctx),
            ..env
        };
        let eq_show = execute_tool(
            "editor_draft_patch",
            &json!({
                "addRule": {
                    "index": 0,
                    "rule": {
                        "name": "装备 81级 5阶以上",
                        "hidden": false,
                        "baselineEffectItemId": "exalted-orb",
                        "target": {
                            "itemEnabled": true,
                            "categoryPaths": ["equipment"],
                            "priceEnabled": false,
                            "dropConditions": {
                                "itemLevel": { "enabled": true, "bounds": [{ "op": ">=", "value": 81 }] },
                                "unidentifiedTier": { "enabled": true, "bounds": [{ "op": ">=", "value": 5 }] }
                            }
                        },
                        "effects": {}
                    }
                }
            }),
            &draft_env,
        );
        assert!(!eq_show.is_error, "{:?}", eq_show.output);
        assert!(eq_show.output["details"]["expandedItemCount"].as_u64().unwrap() > 500);

        let eq_hide = execute_tool(
            "editor_draft_patch",
            &json!({
                "addRule": {
                    "rule": {
                        "name": "隐藏胸甲",
                        "hidden": true,
                        "target": {
                            "itemEnabled": true,
                            "itemIds": ["equipment/body-armour"],
                            "priceEnabled": false
                        },
                        "effects": {}
                    }
                }
            }),
            &draft_env,
        );
        assert!(!eq_hide.is_error, "{:?}", eq_hide.output);

        // 6. 统一音效工具与编辑器草稿统一音效修改
        let set_sound = execute_tool(
            "unified_sound_set",
            &json!({
                "schemeId": scheme_id,
                "entry": {
                    "itemIds": ["divine-orb", "exalted-orb"],
                    "sound": { "type": "builtin", "id": 6, "volume": 280 }
                }
            }),
            &env,
        );
        assert!(!set_sound.is_error, "{:?}", set_sound.output);
        let us_id = set_sound.output["result"]["entryId"].as_str().unwrap().to_owned();
        assert_eq!(set_sound.output["scheme"]["unifiedSoundCount"], 1);

        // 对其中一个物品重新设置静音会自动从上一条统一音效移出该物品
        let mute_exalt = execute_tool(
            "unified_sound_set",
            &json!({
                "schemeId": scheme_id,
                "entry": {
                    "itemIds": ["exalted-orb"],
                    "muted": true
                }
            }),
            &env,
        );
        assert!(!mute_exalt.is_error, "{:?}", mute_exalt.output);
        assert_eq!(mute_exalt.output["scheme"]["unifiedSoundCount"], 2);

        let remove_divine = execute_tool(
            "unified_sound_remove",
            &json!({
                "schemeId": scheme_id,
                "entryId": us_id
            }),
            &env,
        );
        assert!(!remove_divine.is_error, "{:?}", remove_divine.output);
        assert_eq!(remove_divine.output["scheme"]["unifiedSoundCount"], 1);

        let draft_sound = execute_tool(
            "editor_draft_patch",
            &json!({
                "upsertUnifiedSound": {
                    "itemIds": ["chaos-orb"],
                    "sound": { "type": "builtin", "id": 2, "volume": 250 }
                }
            }),
            &draft_env,
        );
        assert!(!draft_sound.is_error, "{:?}", draft_sound.output);
        assert!(draft_sound.output["details"]["unifiedSoundId"].is_string());
    }
}
