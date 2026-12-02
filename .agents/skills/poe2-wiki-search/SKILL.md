---
name: poe2-wiki-search
description: 查询《流放之路 2》（Path of Exile 2 / PoE2）游戏数据知识库，直接从 poe2db.tw 获取技能宝石、辅助宝石、精魂宝石、传奇装备属性、装备词缀、升华与天赋、任务奖励、换界石、游戏机制和版本改动说明。只要用户询问任何 PoE2 技能数值、装备属性、词缀机制、升华效果、版本补丁或提及 poe2db / 百科资料，一律先读取本技能并实时查证后再回答。
---

# PoE2 百科查询（poe2db.tw）

直接通过 `web_fetch` 与 `web_search` 从 `poe2db.tw` 实时查证《流放之路 2》游戏数值与机制，确保回答基于站点当前数据。

## 前提条件

- 本技能需要「AI 设置」中已开启**联网搜索**（当前轮次可使用 `web_fetch` 或 `web_search`）。
- 若当前工具列表中未提供 `web_fetch` 和 `web_search`，直接告知用户先在「AI 设置」中开启「联网搜索」后再查，切勿凭记忆估算技能伤害、词缀数值或机制细节。

## 查询步骤

### 1. 确定页面的英文 Slug

`poe2db.tw` 各语言页面共用同一个英文 Slug，格式为：

```text
https://poe2db.tw/{lang}/{英文Slug}
```

- `lang` 取值：`cn`（简体中文，默认）、`tw`（繁体中文，国际服术语）、`us`（英文原版，核对原文与版本记录）。
- Slug 区分大小写、空格替换为下划线 `_`，逗号等特殊字符做 URL 编码（例如 `Atziri%2C_the_Red_Queen`）。

按以下顺序获取准确的英文 Slug：

1. **本工具目录内的物品优先用 `catalog_search`**：查询传奇、装备基底、通货、符文、精髓、未切割宝石等时，先调用 `catalog_search` 查中文名拿到标准英文名（如「猎首」→ `Headhunter`），直接拼出 `https://poe2db.tw/cn/Headhunter`。
2. **技能、词缀、升华、任务与机制用 `web_search`**：检索 `site:poe2db.tw/cn <中文名>` 或 `site:poe2db.tw <英文名>`，从命中的条目页 URL 提取 Slug（去掉 `#...` 锚点，选择正式条目页而非 `markdown_diff` 对比页）。
3. **带等阶后缀的名称**（如 `火焰穿透 I/II`、`Lightning Arrow`）：以 `web_search` 返回的实际 Slug 为准。

### 2. 用 `web_fetch` 读取 `poe2db.tw` 正文

- 优先调用 `web_fetch` 读取 `https://poe2db.tw/cn/{英文Slug}`。
- 当需要核对英文原词条、属性标签、版本变更表或中文页信息不完整时，再读取 `https://poe2db.tw/us/{英文Slug}`；用户问国际服繁体译名时读取 `https://poe2db.tw/tw/{英文Slug}`。
- 若遇到 404，先用 `web_search`（`site:poe2db.tw <关键词>`）确认真实 Slug 后再抓取。
- 仅具备 `web_search` 时，限定 `site:poe2db.tw` 检索摘要并如实说明未抓取完整正文。

### 3. 机制、词缀分支与版本说明

- **版本改动查询**（如「0.5 补丁改了什么」）：直接读取 `https://poe2db.tw/cn/Version_{x.y.z}`（或 `/us/Version_{x.y.z}`）提取变更记录；条目正文反映的是站点当前线上版本。
- **按部位/槽位分枝的效果**：同一词缀或宝石在不同武器、护甲或槽位有不同效果时，先确认用户实际使用的装备部位或场景，只引用对应分支。
- **深入追踪**：条目只给出机制名或关键词而未展开定义时，继续抓取该机制对应的 `poe2db.tw` 页面；若页面前段偏怪物/内部字段，继续阅读正文中玩家视角小节（如 `Player` 相关段落）。

## 常用 `poe2db.tw` 页面路径

| 内容 | 路径（将 `{lang}` 换为 `cn` / `tw` / `us`） |
| --- | --- |
| 传奇总表 | `/{lang}/Unique_item` |
| 技能宝石 | `/{lang}/Skill_Gems` |
| 辅助宝石 | `/{lang}/Support_Gems` |
| 精魂宝石 | `/{lang}/Spirit_Gems` |
| 族裔辅助（Lineage） | `/{lang}/Lineage_Supports` |
| 词缀总览 | `/{lang}/Modifiers` |
| 亵渎词缀 | `/{lang}/Desecrated_Modifiers` |
| 关键词 / 机制术语 | `/{lang}/Keywords` |
| 升华职业 | `/{lang}/Ascendancy_class` |
| 天赋（被动） | `/{lang}/Passive_skill` |
| 换界石（引路石） | `/{lang}/Waystones` |
| 工艺 / 液态情感 / 催化剂 | `/{lang}/Crafting`、`/{lang}/Liquid_Emotions`、`/{lang}/Catalysts` |
| 任务 / 舆图 / 终局 | `/{lang}/Quest`、`/{lang}/Atlas`、`/{lang}/EndGame` |
| 版本补丁页 | `/{lang}/Version_{x.y.z}` |

## 回答规范

- 直接引用 `poe2db.tw` 页面中的原始数值和等级表，保持区间与单位准确，不凭空推算。
- 给出中英文名称对照（如 `猎首 / Headhunter`；查了繁体页可一并列出），专有名词以页面为准。
- 附上来源链接，例如 `[猎首 (poe2db)](https://poe2db.tw/cn/Headhunter)`，方便用户点击查看原文。
- 若用户随后要求把查到的传奇、基底或通货加入过滤器，再按 `poe2-filter-scheme` 技能使用 `catalog_search` 获取本工具物品 ID 执行修改。
