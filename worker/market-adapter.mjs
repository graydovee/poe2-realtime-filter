export const NINJA_TYPES = ["Currency", "Fragments", "Abyss", "UncutGems", "LineageSupportGems", "Essences", "SoulCores", "Idols", "Runes", "Ritual", "Expedition", "Delirium", "Breach", "Verisium"];

const QUOTE_CURRENCIES = new Set(["divine", "chaos", "exalted"]);
const isPositiveRate = (value) => Number.isFinite(value) && value > 0;

/**
 * 构建行情名称查询表：
 * - rank = 0 为物品当前正式 marketKey；
 * - rank = 1, 2, ... 为按最近到最早排列的历史名称（marketAliases）。
 * 更小的 rank 永远胜出；同 rank 下多件不同物品冲突时标记为歧义（null）并忽略。
 */
export function buildMarketLookup(catalog) {
  const index = new Map();
  const register = (rawKey, item, rank) => {
    const key = String(rawKey || "").trim().toLowerCase();
    if (!key) return;
    const prev = index.get(key);
    if (!prev || rank < prev.rank) {
      index.set(key, { item, rank });
    } else if (rank === prev.rank && prev.item && prev.item.id !== item.id) {
      index.set(key, { item: null, rank });
    }
  };
  for (const item of catalog) {
    if (!item.priceable || item.ambiguous) continue;
    register(item.marketKey, item, 0);
    const aliases = item.marketAliases ?? [];
    for (let i = 0; i < aliases.length; i += 1) register(aliases[i], item, i + 1);
  }
  return {
    resolve(rawName) {
      const key = String(rawName || "").trim().toLowerCase();
      if (!key) return undefined;
      const hit = index.get(key);
      return hit?.item ? hit : undefined;
    },
  };
}

export function parseExchange(payload, catalog, capturedAt, includeRates = true) {
  if (payload?.core?.primary !== "divine" || !Array.isArray(payload.items) || !Array.isArray(payload.lines)) {
    throw new Error("Unsupported poe.ninja exchange schema or primary currency");
  }
  const itemById = new Map([...payload.items, ...(payload.core.items || [])].map((item) => [item.id, item]));
  const lookup = buildMarketLookup(catalog);
  const bestRank = new Map();
  const prices = {};
  for (const line of payload.lines) {
    const metadata = itemById.get(line.id);
    const hit = lookup.resolve(metadata?.name);
    if (!hit) continue;
    const { maxVolumeCurrency, maxVolumeRate, primaryValue } = line;
    // Most Popular reports item units per one quote currency. Store the price per item.
    const popularAmount = isPositiveRate(maxVolumeRate) ? 1 / maxVolumeRate : undefined;
    const usePopular = QUOTE_CURRENCIES.has(maxVolumeCurrency) && isPositiveRate(popularAmount);
    const amount = usePopular ? popularAmount : primaryValue;
    if (!isPositiveRate(amount)) continue;
    const prevRank = bestRank.get(hit.item.id);
    if (prevRank !== undefined && hit.rank > prevRank) continue;
    bestRank.set(hit.item.id, hit.rank);
    const currency = usePopular ? maxVolumeCurrency : "divine";
    prices[hit.item.id] = { itemId: hit.item.id, amount, currency, confidence: 0.9, capturedAt, source: "poe.ninja" };
  }
  const raw = payload.core.rates;
  let rates;
  if (includeRates && isPositiveRate(raw?.chaos) && isPositiveRate(raw?.exalted)) {
    rates = { divineToChaos: raw.chaos, divineToExalted: raw.exalted, capturedAt, source: "poe.ninja PoE2 exchange" };
    // Use the same conversion basis for the denominations and threshold anchors.
    for (const [name, amount] of [["Divine Orb", 1], ["Chaos Orb", 1 / raw.chaos], ["Exalted Orb", 1 / raw.exalted]]) {
      const hit = lookup.resolve(name);
      if (hit) prices[hit.item.id] = { itemId: hit.item.id, amount, currency: "divine", confidence: 0.9, capturedAt, source: "poe.ninja" };
    }
  }
  return { prices, rates };
}
