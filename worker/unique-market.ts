import type { Currency, ItemDefinition, MarketSnapshot } from "../lib/types";

/** poe.ninja 交易站里传奇所在的类型。 */
export const NINJA_STASH_TYPES = [
  "UniqueWeapons", "UniqueArmours", "UniqueAccessories", "UniqueFlasks", "UniqueCharms", "UniqueJewels", "UniqueSanctumRelics", "UniqueTablets",
];
export const UNIQUE_SOURCE = "poe.ninja PoE2 uniques";
/** 一个类型的交易站挂牌：报价，以及这个类型的响应里出现过的传奇条目。 */
export type StashQuotes = { prices: MarketSnapshot["prices"]; covered: string[] };

// 再少的挂牌只差一个离谱的挂单就会把价格带偏。
const MIN_UNIQUE_LISTINGS = 5;
const QUOTE_CURRENCIES = new Set<string>(["divine", "chaos", "exalted"]);
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

type Line = { name?: unknown; baseType?: unknown; primaryValue?: unknown; listingCount?: unknown; corrupted?: unknown };
const listings = (line: Line) => Number(line.listingCount);

/**
 * poe.ninja 交易站的传奇挂牌，按基底汇总报价（同基底多件传奇取最高价）。返回报价和响应里出现过的传奇基底条目：
 * 停在最低挂单价、挂牌太少或者只剩腐化行的传奇没有报价，调用方据此清掉它原来的报价。
 */
export function parseStash(payload: unknown, catalog: ItemDefinition[], capturedAt: string): StashQuotes {
  const prices: MarketSnapshot["prices"] = {};
  const covered = new Set<string>();
  const { core, lines } = (payload ?? {}) as { core?: { primary?: unknown; rates?: { exalted?: unknown } }; lines?: unknown };
  if (!Array.isArray(lines) || typeof core?.primary !== "string" || !QUOTE_CURRENCIES.has(core.primary)) return { prices, covered: [] };
  const primary = core.primary as Currency;
  type VariantEntry = { item: ItemDefinition; variantName: string; variantKey: string };
  const byKey = new Map<string, VariantEntry>();
  const byName = new Map<string, VariantEntry[]>();
  for (const item of catalog) {
    if (!item.priceable || item.ambiguous || item.category !== "unique" || !item.matcher.baseType) continue;
    const names = item.uniqueNames?.length ? item.uniqueNames : [item.name];
    for (const variantName of names) {
      const variantKey = `${variantName} ${item.matcher.baseType}`.toLowerCase();
      const entry: VariantEntry = { item, variantName, variantKey };
      byKey.set(variantKey, entry);
      const lowerName = variantName.toLowerCase();
      byName.set(lowerName, [...(byName.get(lowerName) ?? []), entry]);
    }
  }
  // 谁都能挂的最低价是 1 枚崇高石，停在那里说明不了传奇的价值。
  const exalted = primary === "divine" ? core.rates?.exalted : 1;
  const floor = positive(exalted) ? 1.01 / exalted : 0;
  const quote = (item: ItemDefinition, line: Line): MarketSnapshot["prices"][string] =>
    ({ itemId: item.id, amount: line.primaryValue as number, currency: primary, confidence: 0.9, capturedAt, source: UNIQUE_SOURCE });
  const variantLines = new Map<string, Line>();
  const rowsByName = new Map<string, Line[]>();
  const onItsOwnBase = new Set<string>();
  for (const line of lines as Line[]) {
    const name = String(line.name).toLowerCase();
    const exact = byKey.get(`${line.name} ${line.baseType}`.toLowerCase());
    // 响应里出现过的传奇基底都在覆盖范围内：没有有效报价时，它原来的报价也一并清掉。
    for (const entry of exact ? [exact] : byName.get(name) ?? []) covered.add(entry.item.id);
    if (exact) onItsOwnBase.add(exact.variantKey);
    if (line.corrupted || !(listings(line) >= MIN_UNIQUE_LISTINGS) || !(Number(line.primaryValue) > floor)) continue;
    if (exact) {
      if (!variantLines.has(exact.variantKey)) variantLines.set(exact.variantKey, line);
    } else {
      rowsByName.set(name, [...(rowsByName.get(name) ?? []), line]);
    }
  }
  // poe.ninja 把一件传奇记在别的基底下、它自己的基底一行都没有时，取同名行里挂牌最多的一行。
  for (const entry of byKey.values()) {
    if (onItsOwnBase.has(entry.variantKey)) continue;
    const rows = rowsByName.get(entry.variantName.toLowerCase());
    if (!rows?.length) continue;
    variantLines.set(entry.variantKey, rows.reduce((best, row) => listings(row) > listings(best) ? row : best));
  }
  // 同一基底上有几件传奇时，过滤器只能按基底匹配，取这几件里的最高报价。
  for (const [variantKey, line] of variantLines) {
    const item = byKey.get(variantKey)!.item;
    const current = prices[item.id];
    if (!current || (line.primaryValue as number) > current.amount) {
      prices[item.id] = quote(item, line);
    }
  }
  return { prices, covered: [...covered] };
}
