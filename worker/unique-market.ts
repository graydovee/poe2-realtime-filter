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
 * poe.ninja 交易站的传奇挂牌，每件传奇一条报价。返回报价和响应里出现过的传奇条目：
 * 停在最低挂单价、挂牌太少或者只剩腐化行的传奇没有报价，调用方据此清掉它原来的报价。
 */
export function parseStash(payload: unknown, catalog: ItemDefinition[], capturedAt: string): StashQuotes {
  const prices: MarketSnapshot["prices"] = {};
  const covered = new Set<string>();
  const { core, lines } = (payload ?? {}) as { core?: { primary?: unknown; rates?: { exalted?: unknown } }; lines?: unknown };
  if (!Array.isArray(lines) || typeof core?.primary !== "string" || !QUOTE_CURRENCIES.has(core.primary)) return { prices, covered: [] };
  const primary = core.primary as Currency;
  const byKey = new Map(catalog.filter((item) => item.priceable && !item.ambiguous && item.category === "unique")
    .map((item) => [item.marketKey.toLowerCase(), item] as const));
  // 谁都能挂的最低价是 1 枚崇高石，停在那里说明不了传奇的价值。
  const exalted = primary === "divine" ? core.rates?.exalted : 1;
  const floor = positive(exalted) ? 1.01 / exalted : 0;
  const quote = (item: ItemDefinition, line: Line): MarketSnapshot["prices"][string] =>
    ({ itemId: item.id, amount: line.primaryValue as number, currency: primary, confidence: 0.9, capturedAt, source: UNIQUE_SOURCE });
  const byName = new Map<string, ItemDefinition[]>();
  for (const item of byKey.values()) byName.set(item.name.toLowerCase(), [...(byName.get(item.name.toLowerCase()) ?? []), item]);
  const rowsByName = new Map<string, Line[]>();
  const onItsOwnBase = new Set<string>();
  for (const line of lines as Line[]) {
    const name = String(line.name).toLowerCase();
    const item = byKey.get(`${line.name} ${line.baseType}`.toLowerCase());
    // 响应里出现过的传奇都在覆盖范围内：没有报价的，它原来的报价也一并清掉。
    for (const entry of item ? [item] : byName.get(name) ?? []) covered.add(entry.id);
    if (item) onItsOwnBase.add(item.id);
    if (line.corrupted || !(listings(line) >= MIN_UNIQUE_LISTINGS) || !(Number(line.primaryValue) > floor)) continue;
    if (item) {
      if (!prices[item.id]) prices[item.id] = quote(item, line);
    } else {
      rowsByName.set(name, [...(rowsByName.get(name) ?? []), line]);
    }
  }
  // poe.ninja 把一件传奇记在别的基底下、它自己的基底一行都没有时，取同名行里挂牌最多的一行。
  for (const item of byKey.values()) {
    if (onItsOwnBase.has(item.id)) continue;
    const rows = rowsByName.get(item.name.toLowerCase());
    if (!rows?.length) continue;
    prices[item.id] = quote(item, rows.reduce((best, row) => listings(row) > listings(best) ? row : best));
  }
  return { prices, covered: [...covered] };
}
