---
name: poe2-stash-regex
description: 为《流放之路 2》的换界石（引路石）和碑牌（石板）组装仓库搜索正则、优化 250 字符上限、直接填入地图碑牌工具界面、保存常用条件以及把选好的条件带到集市搜索。只要用户提到洗图正则、换界石/引路石/碑牌/石板词缀筛选、避开负面词缀或常用条件保存时，应先读取本技能。
---

# 仓库搜索正则与常用条件工作流

## 一、物品与固定条件结构

正则语言自动跟随本工具当前服务器：腾讯服为简体中文（`cn`），国际服为繁体中文（`tw`）。

- **`item: "waystone"`（换界石 / 引路石）**：
  - `thresholds`（数值门槛，不低于）：`itemRarity`、`dropChance`、`monsterEffectiveness`、`monsterRarity`、`packSize`
  - `roundToTen`: `true` 时门槛向下取整到十位，可明显缩短正则
  - `tier`: `[min, max]`（阶级，留空端传 `null`）
  - `revives`: `[min, max]`（复活次数）
  - `rarity`: `{ selected: ["normal"|"magic"|"rare"], mode: "include"|"exclude" }`
  - `corrupted`: `"include" | "exclude"`
  - `price`: `{ min?, max?, currencies: ["ex"|"div"|"ch"|"al"|"re"|"va"] }`
- **`item: "tablet"`（碑牌 / 石板）**：
  - `uses`: `[min, max]`（剩余次数）
  - `rarity`: `{ selected: [...], mode: "include"|"exclude" }`
  - `type`: `{ selected: [...], mode: "include"|"exclude" }`（可用值先从 `regex_list_mods` 的 `props.type` 读取）
  - `price`: 同上

## 二、词缀条件模式

- **简单模式（`mode: "simple"`）**：
  - `match`: `"all"`（包含词缀全部满足）或 `"any"`（任一满足）
  - `included`: `[{ id, min?, max? }]`
  - `excluded`: `[{ id }]`（排除词缀始终全部生效）
- **高级模式（`mode: "advanced"`）**：
  - `groups`: `[{ id: "g1", type: "all"|"any"|"not", mods: [{ id, min?, max? }] }]`，组与组之间全部满足，与官方集市词缀组一一对应。

## 三、标准执行步骤

1. **先查词缀表**：调用 `regex_list_mods(item, query?, domain?, affix?, negative?)` 取得真实词缀 `id`、中文显示名与档位区间 `tiers`，严禁猜测词缀 ID。
2. **生成并检查长度**：调用 `regex_build(item, conditions)` 检查返回的 `regex.text`、`regex.length` 和 `regex.tooLong`（游戏仓库搜索框上限 **250 字符**）。
3. **超长时主动压缩**：
   - 将 `roundToTen` 设为 `true`；
   - 去掉非必需的词缀数值 `min`/`max`（纯词缀片段短很多）；
   - 精简次要排除词缀，或拆分为两条常用条件。
4. **同步到界面与保存**：
   - 用户要立即使用时，调用 `regex_apply(item, conditions)` 直接填入本工具的地图碑牌工具界面；
   - 用户要保存复用的条件时，调用 `regex_saved_save(item, name, conditions)`（若返回 `conflict: true`，先向用户确认是否覆盖后再传 `overwrite: true`）。
5. **结果汇报**：回复时列出最终正则代码块、`字数 / 250` 状态；带了 `league` 生成集市链接时，明确列出 `trade.skipped` 里集市表达不了的条件。

查某件装备、宝石或珠宝在集市上的在售挂单，用 `poe2-trade-search` 技能。
