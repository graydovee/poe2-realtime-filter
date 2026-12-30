import { getCatalog } from "./data";
import { DROP_CONDITION_ERRORS, DROP_FIELD_LABELS_BY_LOCALE, IDENTIFIED_FIELD_LABEL_BY_LOCALE, IDENTIFIED_LABELS_BY_LOCALE, RARITY_LABELS_BY_LOCALE, pickLocale } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import { resolveRuleItemIds } from "./rule-target";
import type { DropBound, DropConditions, DropField, DropNumber, DropRarity, FilterRule, ItemDefinition, ItemRarity } from "./types";

export const DROP_FIELDS = {
  stackSize: { label: "堆叠数量", command: "StackSize", minimum: 1 },
  itemLevel: { label: "物品等级", command: "ItemLevel", minimum: 1 },
  sockets: { label: "孔数", command: "Sockets", minimum: 0 },
  unidentifiedTier: { label: "未鉴定阶级", command: "UnidentifiedItemTier", minimum: 1 },
} satisfies Record<DropField, { label: string; command: string; minimum: number }>;

export const DROP_KEYS = Object.keys(DROP_FIELDS) as DropField[];
export const DROP_OPERATORS = [">=", ">", "=", "<", "<="] as const;
export const RARITIES: ItemRarity[] = ["Normal", "Magic", "Rare", "Unique"];
export const RARITY_LABELS = { Normal: "普通", Magic: "魔法", Rare: "稀有", Unique: "传奇" };

export const getDropFieldLabel = (field: DropField, locale: UiLocale = DEFAULT_UI_LOCALE): string =>
  pickLocale(DROP_FIELD_LABELS_BY_LOCALE, locale)[field];
export const getRarityLabel = (rarity: ItemRarity, locale: UiLocale = DEFAULT_UI_LOCALE): string =>
  pickLocale(RARITY_LABELS_BY_LOCALE, locale)[rarity];
export const getIdentifiedLabel = (identified: boolean, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
  const labels = pickLocale(IDENTIFIED_LABELS_BY_LOCALE, locale);
  return identified ? labels.identified : labels.unidentified;
};
export const getIdentifiedFieldLabel = (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
  pickLocale(IDENTIFIED_FIELD_LABEL_BY_LOCALE, locale);

export function effectiveIdentified(drop?: DropConditions): boolean | undefined {
  if (drop?.identified?.enabled) return drop.identified.value;
  if (drop?.unidentifiedTier?.enabled) return false;
  return undefined;
}

/** 规范读取稀有度条件（兼容旧单值 `value` 与多选 `values`，按 Normal < Magic < Rare < Unique 排序去重）。 */
export function selectedRarities(rarity?: DropRarity): ItemRarity[] {
  if (!rarity) return [];
  const raw = Array.isArray(rarity.values) ? rarity.values : rarity.value !== undefined ? [rarity.value] : [];
  const set = new Set<ItemRarity>();
  for (const entry of raw) {
    if (RARITIES.includes(entry)) set.add(entry);
  }
  return RARITIES.filter((entry) => set.has(entry));
}

export function rarityMask(item: ItemDefinition, rarities?: readonly ItemRarity[]): number {
  const [lo, hi] = rarityInterval(item);
  let itemMask = 0;
  for (let i = lo; i <= hi; i += 1) itemMask |= 1 << i;
  if (!rarities?.length) return itemMask;
  let filterMask = 0;
  for (const r of rarities) {
    const idx = RARITIES.indexOf(r);
    if (idx >= 0) filterMask |= 1 << idx;
  }
  return itemMask & filterMask;
}

export type Interval = [min: number, max: number];

export function dropInterval(field: DropField, bounds: DropBound[]): Interval {
  let min: number = DROP_FIELDS[field].minimum;
  let max = Infinity;
  for (const { op, value } of bounds) {
    if (op === "=" || op === ">=" || op === ">") min = Math.max(min, value + Number(op === ">"));
    if (op === "=" || op === "<=" || op === "<") max = Math.min(max, value - Number(op === "<"));
  }
  return [min, max];
}

export function rarityInterval(item: ItemDefinition, rarity?: ItemRarity): Interval {
  const fixed = item.matcher.rarity ? RARITIES.indexOf(item.matcher.rarity) : undefined;
  const low = fixed ?? 0;
  const high = fixed ?? (item.matcher.nonUnique ? 2 : 3);
  if (!rarity) return [low, high];
  const value = RARITIES.indexOf(rarity);
  return [Math.max(low, value), Math.min(high, value)];
}

/** 装备的客户端类别编号里，这几类没有孔：饰品、箭袋、珠宝和圣物。 */
const NO_SOCKETS = new Set([4, 5, 20, 21, 42, 86]);
const IDENTIFIABLE_IDS = new Set(["djinn-barya", "inscribed-ultimatum", "class-expedition-logbook"]);

export function supportsIdentified(
  item: ItemDefinition,
  equipmentClasses: ReadonlySet<number> = getCatalog().equipmentClasses,
): boolean {
  if (item.stackable) return false;
  if (item.category === "unique" || item.category === "map") return true;
  if (item.itemClass !== undefined && equipmentClasses.has(item.itemClass)) return true;
  if (IDENTIFIABLE_IDS.has(item.id)) return true;
  if (item.categoryPath[0] === "endgame" && item.categoryPath[1] === "tablets") return true;
  return false;
}

export function supportsDropField(
  item: ItemDefinition,
  field: DropField,
  equipmentClasses: ReadonlySet<number> = getCatalog().equipmentClasses,
): boolean {
  const isEquipment = item.itemClass !== undefined && equipmentClasses.has(item.itemClass);
  switch (field) {
    case "stackSize": return Boolean(item.stackable);
    case "sockets": return isEquipment && !NO_SOCKETS.has(item.itemClass!);
    case "unidentifiedTier": return isEquipment && item.itemClass !== 42 && item.itemClass !== 86 && item.matcher.rarity !== "Unique";
    case "itemLevel": return true;
  }
}

export function dropConditionsIssue(rule: FilterRule, versionOrLeague?: string | null, locale: UiLocale = DEFAULT_UI_LOCALE): string | undefined {
  const drop = rule.target.dropConditions;
  if (drop === undefined) return;
  if (!drop || typeof drop !== "object" || Array.isArray(drop)) return DROP_CONDITION_ERRORS.invalidFormat(locale);
  const catalog = getCatalog(versionOrLeague);
  const items = resolveRuleItemIds(rule.target, catalog).map((id) => catalog.filterItemsById.get(id)).filter((item): item is ItemDefinition => Boolean(item));
  const active = Object.entries(drop).some(([, entry]) => entry?.enabled === true);
  if (active && (rule.target.itemEnabled === false || !items.length)) return DROP_CONDITION_ERRORS.selectItemsOrCategory(locale);
  for (const [key, entry] of Object.entries(drop)) {
    if (!entry || typeof entry !== "object" || typeof entry.enabled !== "boolean") return DROP_CONDITION_ERRORS.invalidFormat(locale);
    if (key === "rarity") {
      const rarityEntry = drop.rarity!;
      const rawList = rarityEntry.values !== undefined
        ? rarityEntry.values
        : rarityEntry.value !== undefined
          ? [rarityEntry.value]
          : [];
      if (!Array.isArray(rawList) || rawList.some((value) => !RARITIES.includes(value))) {
        return DROP_CONDITION_ERRORS.invalidRarity(locale);
      }
      const rarities = selectedRarities(rarityEntry);
      if (entry.enabled) {
        if (!rarities.length) return DROP_CONDITION_ERRORS.invalidRarity(locale);
        const conflict = items.find((item) => rarityMask(item, rarities) === 0);
        if (conflict) return DROP_CONDITION_ERRORS.rarityMismatch(conflict.name, locale);
      }
      continue;
    }
    if (key === "identified") {
      if (typeof drop.identified?.value !== "boolean") return DROP_CONDITION_ERRORS.invalidFormat(locale);
      if (entry.enabled) {
        const unsupported = items.filter((item) => !supportsIdentified(item, catalog.equipmentClasses));
        if (unsupported.length) {
          return DROP_CONDITION_ERRORS.unsupportedItems(
            getIdentifiedFieldLabel(locale),
            unsupported.slice(0, 3).map((item) => item.name),
            unsupported.length,
            locale,
          );
        }
        if (drop.rarity?.enabled && selectedRarities(drop.rarity).includes("Normal")) {
          return DROP_CONDITION_ERRORS.identifiedRequiresNonNormal(locale);
        }
      }
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(DROP_FIELDS, key)) return DROP_CONDITION_ERRORS.unknownCondition(locale);
    const field = key as DropField;
    const label = getDropFieldLabel(field, locale);
    const bounds = (entry as DropNumber).bounds;
    if (!Array.isArray(bounds) || bounds.length > 2 || (entry.enabled && !bounds.length) || bounds.some((bound) => !bound || !DROP_OPERATORS.includes(bound.op) || !Number.isInteger(bound.value) || bound.value < 0 || bound.value > 2147483647)) return DROP_CONDITION_ERRORS.invalidBounds(label, locale);
    if (entry.enabled) {
      const [lo, hi] = dropInterval(field, bounds);
      if (lo > hi) return DROP_CONDITION_ERRORS.emptyRange(label, locale);
      const unsupported = items.filter((item) => !supportsDropField(item, field, catalog.equipmentClasses));
      if (unsupported.length) return DROP_CONDITION_ERRORS.unsupportedItems(label, unsupported.slice(0, 3).map((item) => item.name), unsupported.length, locale);
      if (field === "unidentifiedTier") {
        if (drop.rarity?.enabled && selectedRarities(drop.rarity).some((value) => value !== "Magic" && value !== "Rare")) {
          return DROP_CONDITION_ERRORS.unidentifiedTierRequiresRare(locale);
        }
        if (drop.identified?.enabled && drop.identified.value === true) {
          return DROP_CONDITION_ERRORS.unidentifiedTierRequiresUnidentified(locale);
        }
      }
    }
  }
}

export function dropLines(conditions?: DropConditions): string[] {
  if (!conditions) return [];
  const lines = DROP_KEYS.flatMap((field) => conditions[field]?.enabled
    ? conditions[field]!.bounds.map(({ op, value }) => `\t${DROP_FIELDS[field].command} ${op} ${value}`) : []);
  if (conditions.rarity?.enabled) {
    const rarities = selectedRarities(conditions.rarity);
    if (rarities.length) lines.push(`\tRarity ${rarities.join(" ")}`);
  }
  if (conditions.identified?.enabled) {
    lines.push(`\tIdentified ${conditions.identified.value ? "True" : "False"}`);
  } else if (conditions.unidentifiedTier?.enabled) {
    lines.push("\tIdentified False");
  }
  return lines;
}

export function summarizeDrop(conditions?: DropConditions, locale: UiLocale = DEFAULT_UI_LOCALE): string[] {
  if (!conditions) return [];
  const labels = DROP_KEYS.flatMap((field) => conditions[field]?.enabled
    ? [`${getDropFieldLabel(field, locale)} ${conditions[field]!.bounds.map(({ op, value }) => `${op} ${value}`).join(" / ")}`] : []);
  if (conditions.rarity?.enabled) {
    const rarities = selectedRarities(conditions.rarity);
    if (rarities.length) labels.push(rarities.map((value) => getRarityLabel(value, locale)).join(" / "));
  }
  if (conditions.identified?.enabled && !(conditions.identified.value === false && conditions.unidentifiedTier?.enabled)) {
    labels.push(getIdentifiedLabel(conditions.identified.value, locale));
  }
  return labels;
}
