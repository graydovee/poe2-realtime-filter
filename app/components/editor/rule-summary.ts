import { getCatalog } from "../../../lib/data";
import { summarizeDrop } from "../../../lib/drop-conditions";
import { formatUnit } from "../../../lib/pricing";
import { resolveRuleItemIds } from "../../../lib/rule-target";
import type { FilterRule } from "../../../lib/types";
import type { UiLocale } from "../../../lib/i18n/locale";
import { i18n } from "../../i18n";

/** 规则匹配条件的摘要，用于规则列表；文字跟随当前界面语言。 */
export function ruleSummary(rule: FilterRule, versionOrLeague?: string | null) {
  const locale = i18n.language as UiLocale;
  const { itemEnabled, priceEnabled, range } = rule.target;
  const itemCount = resolveRuleItemIds(rule.target, getCatalog(versionOrLeague)).length;
  const itemsOn = itemCount > 0 && itemEnabled !== false;
  const hasRange = Boolean(range?.min || range?.max);
  const priceOn = hasRange && priceEnabled !== false;
  const parts: string[] = [];
  if (itemsOn) parts.push(i18n.t("editor.ruleSummary.items", { count: itemCount }));
  if (priceOn && range) {
    const min = range.min ? `≥ ${formatUnit(range.min, locale)}` : "";
    const max = range.max ? `< ${formatUnit(range.max, locale)}` : "";
    parts.push([i18n.t("editor.ruleSummary.unitPrice"), min, max].filter(Boolean).join(" "));
  }
  // 物品条件和价格条件都关着、但保留着内容时写明状态。
  if (!itemsOn && !priceOn && (itemCount || hasRange)) parts.push(i18n.t("editor.ruleSummary.closed"));
  parts.push(...summarizeDrop(rule.target.dropConditions, locale));
  return parts.join(" · ") || i18n.t("editor.ruleSummary.choose");
}
