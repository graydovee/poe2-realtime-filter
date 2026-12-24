---
name: poe2-base-overlay
description: 检索并修改基础过滤器（如 NeverSink）里的原有规则（基础规则修改 / Overlay），切换总开关或排查失效修改。只要用户要求改基础过滤器自带的某条规则、隐藏/改色基础过滤器的金币/通货/装备块、恢复基础规则、或处理「已失效」修改时，应先读取本技能。
---

# 基础规则修改（Overlay）工作流

## 何时用基础规则修改 vs 自定义规则

- **自定义规则**（`rule_add` / `editor_draft_patch`）：按物品目录、行情价格或掉落条件新增规则，叠加在基础过滤器最前面。
- **基础规则修改**（`overlay_upsert` / `overlay_remove`）：直接微调基础过滤器原有某条块的显示/隐藏、匹配条件或外观，生成时在原位置替换，不改变基础过滤器整体分层。

## 标准步骤

1. 调用 `scheme_get(schemeId)` 确认方案已绑定 `baseFilter`，并查看 `editsEnabled` 总开关状态。
2. 调用 `base_rules_list(schemeId, query?, section?, modifiedOnly?)` 搜索目标基础规则，拿到它的 `blockKey` 和原始条件行。
3. 调用 `overlay_upsert(schemeId, blockKey, patch)` 写入改动：
   - `hidden`：`true` 隐藏 / `false` 显示；省略沿用原样。
   - `enabled`：启用或停用这条修改。
   - `conditionLines`：整组替换匹配条件（遵守 PoE2 过滤器语法，如 `StackSize >= 2000`、`AreaLevel >= 78`）。
   - `effects`：仅写要覆盖的字段；写 `beam: "None"` 可去掉原有光柱。
4. 如需还原单条基础规则，调用 `overlay_remove(schemeId, overlayId)`。
5. 如需关闭或打开全部基础规则修改，调用 `scheme_update_meta(schemeId, { editsEnabled })`。
6. 完成后调用 `scheme_preview(schemeId)` 确认生成与安全检查通过。

## 失效排查

更换基础过滤器或基础过滤器更新导致原规则条件改变时，对应修改会被标为失效且不生效。用 `base_rules_list(schemeId, { modifiedOnly: true })` 查看 `invalidOverlays`，按需删除失效条目或重新定位新的 `blockKey`。
