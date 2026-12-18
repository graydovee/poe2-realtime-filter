import type { ItemDefinition, MarketSnapshot } from "../lib/types";

export const NINJA_TYPES: readonly string[];
export type MarketLookupHit = { item: ItemDefinition; rank: number };
export type MarketLookup = { resolve(rawName: unknown): MarketLookupHit | undefined };
export function buildMarketLookup(catalog: ItemDefinition[]): MarketLookup;
export function parseExchange(payload: unknown, catalog: ItemDefinition[], capturedAt: string, includeRates?: boolean): {
  prices: MarketSnapshot["prices"];
  rates?: MarketSnapshot["rates"];
};
