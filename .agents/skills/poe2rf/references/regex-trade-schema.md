# 换界石 / 碑牌正则与集市链接条件结构

正则文本语言由 `server` 决定：腾讯服为简体中文（`cn`），国际服为繁体中文（`tw`）。游戏仓库搜索框上限为 **250 字符**。

## 1. 固定条件字段

### 换界石（`item: "waystone"`）
- `thresholds`（不低于门槛）：`itemRarity`、`dropChance`、`monsterEffectiveness`、`monsterRarity`、`packSize`
- `roundToTen`：`true` 时门槛向下取整到十位（显著缩短正则）
- `tier`：`[min, max]`（阶级，留空端传 `null`，例如 `[15, null]`）
- `revives`：`[min, max]`（复活次数）
- `rarity`：`{ "selected": ["normal"|"magic"|"rare"], "mode": "include"|"exclude" }`
- `corrupted`：`"include" | "exclude"`
- `price`：`{ "min"?: number, "max"?: number, "currencies": ["ex"|"div"|"ch"|"al"|"re"|"va"] }`

### 碑牌（`item: "tablet"`）
- `uses`：`[min, max]`（剩余次数）
- `rarity`：`{ "selected": [...], "mode": "include"|"exclude" }`
- `type`：`{ "selected": [...], "mode": "include"|"exclude" }`（合法值从 `poe2rf regex mods --item tablet` 的 `props.type` 读取）
- `price`：同上

## 2. 词缀条件模式

词缀 `id` 必须来自 `poe2rf regex mods`，不可猜测。

### 简单模式（默认，`mode: "simple"`）
```json
{
  "mode": "simple",
  "match": "all",
  "roundToTen": true,
  "tier": [15, null],
  "thresholds": { "itemRarity": 80 },
  "included": [
    { "id": "<mod-id>", "min": 20 }
  ],
  "excluded": [
    { "id": "<negative-mod-id>" }
  ]
}
```
- `match`：`"all"`（包含词缀全部满足）或 `"any"`（任一满足）；`excluded` 始终全部生效。

### 高级模式（`mode: "advanced"`）
```json
{
  "mode": "advanced",
  "tier": [15, null],
  "groups": [
    { "id": "g1", "type": "all", "mods": [{ "id": "<mod-a>" }] },
    { "id": "g2", "type": "any", "mods": [{ "id": "<mod-b>" }, { "id": "<mod-c>" }] },
    { "id": "g3", "type": "not", "mods": [{ "id": "<bad-mod>" }] }
  ]
}
```
- `groups` 之间全部满足，`type` 支持 `"all"` / `"any"` / `"not"`，与官方集市词缀组一一对应。

## 3. 集市链接 `skipped` 说明

`poe2rf trade link` 会同时返回 `query`（完整官方 trade2 请求体 JSON）、`url` 与 `skipped`（集市无法表达的条件列表）。以下条件无法直接映射进官方集市查询，需在回复中提示用户：
- 多选或排除模式的 `rarity`
- 多选或排除模式的碑牌 `type`
- 碑牌 `uses`（剩余次数）
- `hasTrade: false`（缺少官方 `explicit.stat_*` ID）的词缀
