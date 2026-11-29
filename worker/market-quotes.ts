import type { GameServer, ItemDefinition, MarketSnapshot } from "../lib/types";
import { parseStash, type StashQuotes } from "./unique-market";

export type MarketQuotes = Pick<MarketSnapshot, "prices" | "rates">;
export type MarketUpdate = { snapshot: MarketSnapshot; quotes: MarketQuotes };
export type QuoteResponse = { body: unknown; quoteTime?: string | null };

export function mergeMarketQuotes(cached: MarketQuotes, incoming: MarketQuotes): MarketQuotes {
  const prices = { ...cached.prices };
  for (const [id, quote] of Object.entries(incoming.prices)) {
    const previous = prices[id];
    if (!previous || quote.capturedAt > previous.capturedAt) prices[id] = quote;
  }
  const rates = incoming.rates && (!cached.rates || incoming.rates.capturedAt > cached.rates.capturedAt)
    ? incoming.rates : cached.rates;
  return { prices, rates };
}

/** 交易站的传奇挂牌按类型解析。没有可用报价时间的类型跳过，只缺这一个类型。 */
export function stashQuotes(stash: Record<string, QuoteResponse>, catalog: ItemDefinition[], now: number): StashQuotes[] {
  return Object.entries(stash).flatMap(([type, response]) => {
    const time = Date.parse(response?.quoteTime ?? "");
    if (!Number.isFinite(time) || time < 0 || time > now + 300000) return [];
    return [parseStash(response.body, catalog, new Date(time).toISOString())];
  });
}

/**
 * 并入交易站的传奇挂牌。每个类型先清掉它这次列出的传奇原来的报价，再写进这次的：
 * 掉到最低挂单价、挂牌太少或者只剩腐化行的传奇没有报价，不会一直带着旧价。
 */
export function mergeStashQuotes(cached: MarketQuotes, parsed: StashQuotes[]): MarketQuotes {
  const prices = { ...cached.prices };
  for (const { prices: incoming, covered } of parsed) {
    for (const id of covered) delete prices[id];
    Object.assign(prices, incoming);
  }
  return { prices, rates: cached.rates };
}

export function marketSnapshot(
  input: { league: string; lifetime: number },
  server: GameServer,
  source: string,
  quotes: MarketQuotes,
  now: number,
): MarketSnapshot {
  let capturedAt = quotes.rates?.capturedAt ?? "1970-01-01T00:00:00.000Z";
  for (const price of Object.values(quotes.prices)) {
    if (price.capturedAt > capturedAt) capturedAt = price.capturedAt;
  }
  return {
    ...quotes, server, league: input.league, source, capturedAt,
    // Cache usability is separate from the times reported for individual quotes.
    expiresAt: new Date(now + input.lifetime).toISOString(),
  };
}
