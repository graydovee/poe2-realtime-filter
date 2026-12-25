import { COPIED_RULE_SUFFIX_BY_LOCALE, pickLocale } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import type { FilterRule, RuleTarget } from "./types";

/** 可以单独复制、粘贴的匹配条件模块。 */
export type RuleModule = "item" | "price" | "drop";

/** 内置粘贴板里一个匹配条件模块的内容。 */
export type ModuleCopy = Partial<Pick<RuleTarget, "itemIds" | "categoryPaths" | "excludedItemIds" | "itemEnabled" | "range" | "priceEnabled" | "dropConditions">>;

const RULE_NAME_MAX_LENGTH = 100;

/** 去掉值为 undefined 的键，粘贴板里的内容和手工编辑得到的规则一个形状。 */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

/** 取出规则里一个匹配条件模块的内容，连同它的启用状态。 */
export function copyRuleModule(rule: FilterRule, module: RuleModule): ModuleCopy {
  const { itemIds, categoryPaths, excludedItemIds, itemEnabled, range, priceEnabled, dropConditions } = rule.target;
  if (module === "item") {
    return compact({
      itemIds: [...itemIds],
      categoryPaths: categoryPaths?.map((path) => [...path]),
      excludedItemIds: excludedItemIds ? [...excludedItemIds] : undefined,
      itemEnabled,
    });
  }
  if (module === "price") return compact({ range: structuredClone(range), priceEnabled });
  return compact({ dropConditions: structuredClone(dropConditions) });
}

/** 把复制来的一个匹配条件模块原样写回规则，其余模块不动。 */
export function pasteRuleModule(rule: FilterRule, module: RuleModule, copied: ModuleCopy): FilterRule {
  const patch = module === "item"
    ? {
        itemIds: [...(copied.itemIds ?? [])],
        categoryPaths: copied.categoryPaths?.map((path) => [...path]),
        excludedItemIds: copied.excludedItemIds ? [...copied.excludedItemIds] : undefined,
        itemEnabled: copied.itemEnabled,
      }
    : module === "price"
      ? { range: structuredClone(copied.range), priceEnabled: copied.priceEnabled }
      : { dropConditions: structuredClone(copied.dropConditions) };
  return { ...rule, target: compact({ ...rule.target, ...patch }) };
}

/**
 * 粘贴出来的规则的名字：方案里没有同名规则时沿用原名；重名时依次试「原名 副本」「原名 副本 2」……取第一个没被占用的，
 * 写法和复制方案一致。每个候选名字都不超过 `RULE_NAME_MAX_LENGTH` 个字符。
 */
export function copiedRuleName(name: string, taken: Iterable<string>, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  const copySuffix = pickLocale(COPIED_RULE_SUFFIX_BY_LOCALE, locale);
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? ` ${copySuffix}` : ` ${copySuffix} ${number}`;
    const candidate = (name.slice(0, RULE_NAME_MAX_LENGTH - suffix.length).trimEnd() + suffix).trim();
    if (!used.has(candidate)) return candidate;
  }
}
