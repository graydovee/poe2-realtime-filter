---
name: poe2-filter-scheme
description: 在 PoE2 Realtime Filter 中创建、查看、修改、排序过滤器方案、自定义规则与自定义音效，并完成预览安全检查与安装。只要用户提到隐藏/高亮某类物品、按价格（如低于 10E、高于 1D）过滤、为通货或特定物品设置/静音自定义音效、新增/修改/删除/排序规则、新建或调整过滤器方案、跳过某件物品、或检查过滤器安全性时，都应先读取本技能再执行工具。
---

# PoE2 过滤器方案与规则工作流

## 一、先判断操作目标：当前编辑器草稿 vs 已保存方案

开始任何修改前，先看「当前界面上下文」：

- **编辑器里打开着未保存的新方案（`schemeId` 为空）或存在未保存修改**：
  - 使用 `editor_draft_get` 读取当前草稿里的 `profile`（包括已有的 4 条默认价格档规则、赛季、服务器和基础过滤器）。
  - 使用 `editor_draft_patch` 直接修改当前编辑器草稿；修改会立即反映到左侧编辑器，用户核对后自行预览和保存。
- **操作已保存的方案（方案列表或已保存且无未保存修改的方案）**：
  - 使用 `scheme_list` / `scheme_get` 读取，使用 `scheme_create` / `rule_add` / `rule_update` / `rule_remove` / `rule_reorder` / `unified_sound_set` / `unified_sound_remove` / `skipped_items_set` 修改。
  - 修改完成后调用 `scheme_preview` 检查安全报告。

## 二、核心机制（避免踩坑）

1. **首条命中生效与 Continue（顺序决定一切）**：
   - 自定义规则按列表从上到下匹配，默认**第一条命中的规则生效**，后续规则不会再匹配同一件物品；如果规则设置了 `continue: true`，则会在生成块末尾写出 `Continue`，命中的物品继续向下匹配后续规则。
   - 因此「高价值高亮」必须排在「低价值隐藏」之前；更精细的规则排在更宽泛的规则之前。
2. **默认四档价格规则**：
   - 新方案默认自带 4 条规则，默认覆盖通货、传奇、玩法、符文、精髓五个分类（约 900+ 可计价物品）：
     - `default-exalted`：1 E ≤ 价格 < 1 C
     - `default-chaos`：1 C ≤ 价格 < 1 剥离石
     - `default-annulment`：1 剥离石 ≤ 价格 < 1 D
     - `default-divine`：价格 ≥ 1 D
   - 如果用户要「**隐藏价值低于 10E 的物品**」：
     - 先用 `market_query` 查看当前赛季汇率（例如 1C 等于多少 E、1D 等于多少 E），确认 10E 和现有档位的边界关系。
     - 查看现有规则：如果已有「崇高石价格档（1E ~ 1C）」，直接新增一条更低区间的隐藏规则（`max: { amount: 10, currency: "exalted" }`, `hidden: true`）并放在对应高亮档位**之前**，或者调整现有崇高石档的下限为 `10 E` 再加一条 `< 10 E` 隐藏规则，**避免前一条 1E~1C 显示规则把 1E~10E 的物品提前截走**。
     - 若要隐藏全部可计价分类里低于 10E 的物品：令 `target: { itemEnabled: false, itemIds: [], priceEnabled: true, range: { max: { amount: 10, currency: "exalted" } } }`（关闭物品条件只按价格筛选即可覆盖全部可计价目录），或复用现有价格档的 `itemIds`。
     - **严禁写出无上限的隐藏规则**（会误隐藏 ≥ 1 D 的高价值物品，被安全检查拦截）。
3. **匹配条件与按分类批量选物品**：
   - `itemEnabled` 与 `priceEnabled` 同时开启时取**交集**；两者都关闭时规则按停用处理。物品没有行情价格时，价格条件对该物品视为关闭（开启了物品条件则按物品与掉落条件命中，未开启物品条件则不命中）。
   - **选单件或少量物品**：先调用 `catalog_search` 获取真实 `itemId` 放进 `target.itemIds`（例如 `["gold"]`、`["divine-orb"]`），不凭空编造。
   - **选整个分类或子分类（如全部装备、胸甲、头盔、通货）**：直接写 `target.categoryPaths`（路径来自 `catalog_categories`，如 `["equipment"]`、`["equipment/body-armour", "equipment/helmets"]`），可选 `target.excludeCategoryPaths` 排除子分类。后端会自动按界面分类树展开为标准逐件 `itemIds`（生成过滤器时自动合并 `Class`），无需自己枚举数百个 ID。
   - **掉落条件（`target.dropConditions`）及兼容性**：
     - 启用任何掉落条件时必须同时勾选物品或分类（`itemEnabled: true` 且有 `itemIds` / `categoryPaths`）。
     - `itemLevel`（物品等级）：全部物品可用，格式 `{ "enabled": true, "bounds": [{ "op": ">=", "value": 81 }] }`。
     - `unidentifiedTier`（未鉴定阶级 / Tier）：适用于非传奇装备（不含珠宝、圣物），自动生成 `Rarity Rare` 与 `Identified False`。配合 `categoryPaths: ["equipment"]` 时，后端会自动过滤掉不支持未鉴定阶级的基底（珠宝/圣物）并在返回结果里报告 `expandedItemCount` 和 `skippedUnsupportedCount`。
     - `sockets`（孔数）：适用于带孔装备，自动过滤饰品/箭袋/珠宝/圣物。
     - `stackSize`（堆叠数量）：适用于可堆叠物品（金币、通货等）。
     - `rarity`（稀有度）：`{ "enabled": true, "value": "Normal" | "Magic" | "Rare" | "Unique" }`。
   - 价格区间是左闭右开：`min`（含）≤ 单件价格 < `max`（不含）；单位支持 `exalted`（E）、`chaos`（C）、`annulment`（剥离石）、`divine`（D）。

## 三、常用规则 JSON 模板

### 1. 隐藏低于 10E 的物品
```json
{
  "name": "隐藏低于 10E 物品",
  "enabled": true,
  "hidden": true,
  "target": {
    "itemEnabled": false,
    "itemIds": [],
    "priceEnabled": true,
    "range": {
      "max": { "amount": 10, "currency": "exalted" }
    }
  },
  "effects": {}
}
```

### 2. 装备只显示 81 级以上、未鉴定阶级 5 以上（其余隐藏）
需要**两条顺序排列的规则**（显示规则排在隐藏规则前面）：
```json
// 第 1 条：显示符合条件的装备
{
  "name": "装备 物等≥81 且 阶≥5",
  "enabled": true,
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

// 第 2 条：紧跟其后隐藏其余装备（注意排在传奇/高价价格档之后，或只隐藏非传奇装备基底）
{
  "name": "隐藏其余装备",
  "enabled": true,
  "hidden": true,
  "target": {
    "itemEnabled": true,
    "categoryPaths": ["equipment"],
    "priceEnabled": false
  },
  "effects": {}
}
```

### 外观与跟随基础特效说明
- **跟随基础特效**：设置 `"baselineEffectItemId"`（须为目录里带 `baseType` 的具体物品 ID，如 `"divine-orb"`、`"exalted-orb"`、`"chaos-orb"`、`"orb-of-annulment"`），并留空 `"effects": {}`。注意：仅在方案绑定了基础过滤器时才会沿用其样式；若当前是「仅自定义规则」方案，请在回复中提醒用户选择基础过滤器或改为固定特效。
- **固定特效**：不写 `baselineEffectItemId`，在 `effects` 中设置：
  - `beam`：`"Red"` / `"Yellow Temp"`（颜色：`Red|Orange|Yellow|Green|Blue|Cyan|Purple|Pink|White|Brown|Grey`）
  - `icon`：`"0 Red Star"`（尺寸 `0`大/`1`中/`2`小 + 颜色 + 形状 `Circle|Diamond|Hexagon|Square|Star|Triangle|Cross|Moon|Raindrop|Kite|Pentagon|UpsideDownHouse`）
  - `font`：`{ "fontSize": 45, "textColor": "255 0 0 255", "borderColor": "255 0 0 255", "backgroundColor": "255 255 255 255" }`
  - `sound`：`{ "type": "builtin", "id": 6, "volume": 300 }`（`id` 1–16，`volume` 0–300）或自定义音效 `{ "type": "custom", "fileName": "divine.mp3", "volume": 240 }`（`fileName` 必须存在于当前方案的 `soundNames` 音效库中）

### 3. 自定义音效（`unifiedSounds`）
- **生效规则**：自定义音效覆盖全部自定义规则与基础过滤器音效；未设置自定义音效的物品跟随原有规则。若某件物品最终命中隐藏规则（`Hide`），生成的过滤器会自动静音，不会空响。
- **操作方式**：
  - 当前编辑器草稿：用 `editor_draft_patch` 的 `upsertUnifiedSound`（支持 `itemIds`、`categoryPaths`、`muted: true` 或 `sound`）、`removeUnifiedSound`、`clearUnifiedSounds`、`unifiedSoundsEnabled`。
  - 已保存方案：用 `unified_sound_set` 设置物品自定义音效或总开关，用 `unified_sound_remove` 按条目或物品移除。设置自定义音频文件前先核对 `scheme_get` 或 `editor_draft_get` 返回的 `soundNames`。

## 四、收尾检查

1. 修改已保存方案后调用 `scheme_preview(schemeId)`，检查 `safetyReport.passed === true` 与 `baselineIssues` 为空；若 `hiddenHighValueItems` 非空，明确告知用户哪些高价值物品将被隐藏并请其确认。
2. 修改编辑器草稿后说明改动了哪些规则、规则所在优先级位置，并提醒用户点击「预览」和「保存方案」。
3. 仅在用户明确要求装进游戏时调用 `scheme_install`。
