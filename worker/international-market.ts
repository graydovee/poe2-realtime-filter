import type { ItemDefinition } from "../lib/types";
import { normalizeLeague } from "../lib/profile";
import { NINJA_TYPES, parseExchange } from "./market-adapter.mjs";
import { marketSnapshot, mergeMarketQuotes, mergeStashQuotes, stashQuotes, type MarketQuotes, type MarketUpdate, type QuoteResponse } from "./market-quotes";
import { UNIQUE_SOURCE } from "./unique-market";

type ExchangeResponse = QuoteResponse;

function exchangeQuotes(
  payloads: Record<string, ExchangeResponse>, catalog: ItemDefinition[], now: number, legacy = false,
): MarketQuotes {
  let result: MarketQuotes = { prices: {} };
  for (const type of NINJA_TYPES) {
    const response = payloads[type];
    if (legacy && !response) continue;
    const sourceTime = response?.quoteTime ? Date.parse(response.quoteTime) : NaN;
    const time = legacy && !Number.isFinite(sourceTime) ? 0 : sourceTime;
    if (!Number.isFinite(time) || time < 0 || time > now + 300000) {
      throw new Error(`poe.ninja ${type} 缺少有效的报价时间`);
    }
    const resultForType = parseExchange(response.body, catalog, new Date(time).toISOString(), type === "Currency");
    result = mergeMarketQuotes(result, resultForType);
  }
  return result;
}

export function internationalSnapshot(input: {
  league: string;
  payloads: Record<string, ExchangeResponse>;
  previous?: Record<string, ExchangeResponse>;
  previousQuotes?: MarketQuotes;
  /** poe.ninja 交易站的传奇挂牌，按类型；`stashLeague` 是它来自的赛季。 */
  stash?: Record<string, ExchangeResponse>;
  stashLeague?: string;
  lifetime: number;
}, catalog: ItemDefinition[], now = Date.now()): MarketUpdate {
  const cached = input.previousQuotes ?? exchangeQuotes(input.previous ?? {}, catalog, now, true);
  let quotes = mergeMarketQuotes(cached, exchangeQuotes(input.payloads, catalog, now));
  if (input.stash) quotes = mergeStashQuotes(quotes, stashQuotes(input.stash, catalog, now));
  if (!quotes.rates) throw new Error("poe.ninja 未返回完整的 D/C/E 汇率");
  const league = normalizeLeague(input.league);
  const snapshot = marketSnapshot({ ...input, league }, "international", "poe.ninja PoE2 exchange (Most Popular)", quotes, now);
  // 永久服和赛季初的交易站还没有传奇挂牌，传奇报价取自当前赛季。
  if (input.stashLeague && input.stashLeague !== league && Object.values(quotes.prices).some((price) => price.source === UNIQUE_SOURCE)) {
    snapshot.uniqueLeague = input.stashLeague;
  }
  return { snapshot, quotes };
}
