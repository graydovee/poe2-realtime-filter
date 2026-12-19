import { summarizeDrop } from "../../../lib/drop-conditions";
import { formatUnit } from "../../../lib/pricing";
import type { FilterRule } from "../../../lib/types";

/** 规则匹配条件的中文摘要，用于规则列表。 */
export function ruleSummary(rule: FilterRule) {
  const { itemIds, itemEnabled, priceEnabled, range } = rule.target;
  const itemsOn = itemIds.length > 0 && itemEnabled !== false;
  const hasRange = Boolean(range?.min || range?.max);
  const priceOn = hasRange && priceEnabled !== false;
  const parts: string[] = [];
  if (itemsOn) parts.push(`${itemIds.length} 项物品`);
  if (priceOn && range) {
    const min = range.min ? `≥ ${formatUnit(range.min)}` : "";
    const max = range.max ? `< ${formatUnit(range.max)}` : "";
    parts.push(["单件价格", min, max].filter(Boolean).join(" "));
  }
  // 物品条件和价格条件都关着、但保留着内容时写明状态。
  if (!itemsOn && !priceOn && (itemIds.length || hasRange)) parts.push("条件已关闭");
  parts.push(...summarizeDrop(rule.target.dropConditions));
  return parts.join(" · ") || "选择匹配条件";
}
