import { PRICE_UNIT_FALLBACKS_BY_LOCALE, PRICE_UNIT_LABELS_BY_LOCALE, PRICE_UNIT_NAMES_BY_LOCALE, PRICING_TEXT, pickLocale } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import type { Currency, MarketRates, MarketSnapshot, PriceCurrency, PricePoint } from "./types";

/** 剥离石没有汇率，只能按它自己的行情报价换算；它只作为规则价格区间的单位出现。 */
export const ANNULMENT_ITEM_ID = "orb-of-annulment";
export const CURRENCY_SYMBOLS: Record<Currency, string> = { divine: "D", chaos: "C", exalted: "E" };
/** 四种价格单位对应的纯中文名、目录条目 ID 与图标不可用时的简写。 */
export const PRICE_UNIT_NAMES: Record<PriceCurrency, string> = {
  exalted: "崇高石",
  chaos: "混沌石",
  annulment: "剥离石",
  divine: "神圣石",
};
export const PRICE_UNIT_ITEMS: Record<PriceCurrency, string> = {
  exalted: "exalted-orb",
  chaos: "chaos-orb",
  annulment: ANNULMENT_ITEM_ID,
  divine: "divine-orb",
};
export const PRICE_UNIT_FALLBACKS: Record<PriceCurrency, string> = {
  exalted: "E",
  chaos: "C",
  annulment: "剥",
  divine: "D",
};
/** 规则价格区间可选的单位及其显示名，顺序从低到高。 */
export const PRICE_UNITS: Array<{ value: PriceCurrency; label: string }> = [
  { value: "exalted", label: "E · 崇高石" },
  { value: "chaos", label: "C · 混沌石" },
  { value: "annulment", label: "剥离石" },
  { value: "divine", label: "D · 神圣石" },
];

export const getPriceUnitName = (unit: PriceCurrency, locale: UiLocale = DEFAULT_UI_LOCALE): string => pickLocale(PRICE_UNIT_NAMES_BY_LOCALE, locale)[unit];
export const getPriceUnitFallback = (unit: PriceCurrency, locale: UiLocale = DEFAULT_UI_LOCALE): string => pickLocale(PRICE_UNIT_FALLBACKS_BY_LOCALE, locale)[unit];
export const getPriceUnits = (locale: UiLocale = DEFAULT_UI_LOCALE): Array<{ value: PriceCurrency; label: string }> =>
  PRICE_UNITS.map(({ value }) => ({ value, label: pickLocale(PRICE_UNIT_LABELS_BY_LOCALE, locale)[value] }));

export function toDivines(point: PricePoint, rates?: MarketRates, prices?: MarketSnapshot["prices"]): number | undefined {
  if (!Number.isFinite(point.amount) || point.amount < 0) return undefined;
  if (point.currency === "annulment") {
    const price = prices?.[ANNULMENT_ITEM_ID];
    if (!price || !Number.isFinite(price.amount) || price.amount <= 0) return undefined;
    const value = toDivines({ amount: price.amount, currency: price.currency }, rates);
    return value === undefined ? undefined : point.amount * value;
  }
  if (point.currency === "divine") return point.amount;
  if (!rates) return undefined;
  const rate = point.currency === "chaos" ? rates.divineToChaos : rates.divineToExalted;
  return Number.isFinite(rate) && rate > 0 ? point.amount / rate : undefined;
}

// Convert before sorting or comparing: all price rules use Exalted Orb equivalents.
export function toExalted(point: PricePoint, rates?: MarketRates, prices?: MarketSnapshot["prices"]): number | undefined {
  if (!Number.isFinite(point.amount) || point.amount < 0) return undefined;
  if (point.currency === "annulment") {
    const price = prices?.[ANNULMENT_ITEM_ID];
    if (!price || !Number.isFinite(price.amount) || price.amount <= 0) return undefined;
    const value = toExalted({ amount: price.amount, currency: price.currency }, rates);
    return value === undefined ? undefined : point.amount * value;
  }
  if (point.currency === "exalted") return point.amount;
  if (!rates || !Number.isFinite(rates.divineToExalted) || rates.divineToExalted <= 0) return undefined;
  if (point.currency === "divine") return point.amount * rates.divineToExalted;
  if (!Number.isFinite(rates.divineToChaos) || rates.divineToChaos <= 0) return undefined;
  return point.amount * (rates.divineToExalted / rates.divineToChaos);
}

/** 行情报价里的一种通货及其数值。 */
export type CurrencyPoint = PricePoint & { currency: Currency };

export function displayPrice(divines: number, rates?: MarketRates): CurrencyPoint {
  if (divines >= 1 || !rates) return { amount: divines, currency: "divine" };
  if (divines >= 1 / rates.divineToChaos) return { amount: divines * rates.divineToChaos, currency: "chaos" };
  return { amount: divines * rates.divineToExalted, currency: "exalted" };
}

/** 三种计价通货在物品目录里的条目，通货的图标取自那里。 */
export const CURRENCY_ITEMS: Record<Currency, string> = { exalted: "exalted-orb", chaos: "chaos-orb", divine: "divine-orb" };

/**
 * 一件物品按行情折算后的单件价格，数值保留三位有效数字：不到 1 C 用崇高石计价，不到 1 D 用混沌石计价，1 D 起用神圣石计价。
 * 行情里没有这件物品的报价或没有汇率时返回 undefined。
 */
export function itemPrice(itemId: string, snapshot: MarketSnapshot): CurrencyPoint | undefined {
  const price = snapshot.prices[itemId];
  if (!price || !snapshot.rates) return undefined;
  const divines = toDivines({ amount: price.amount, currency: price.currency }, snapshot.rates);
  if (divines === undefined) return undefined;
  const point = displayPrice(divines, snapshot.rates);
  return { ...point, amount: Number(point.amount.toPrecision(3)) };
}

/** 行情来源的显示文字。传奇的报价来自国际服的赛季时写明赛季。 */
export function marketSource(snapshot: MarketSnapshot, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  return snapshot.uniqueLeague ? PRICING_TEXT.uniqueMarketSource(snapshot.source, snapshot.uniqueLeague, locale) : snapshot.source;
}

/** 区间端点里用到的锚点通货（没有汇率、需要行情报价才能换算的单位）。 */
export function anchorItemIds(point?: PricePoint): string[] {
  return point?.currency === "annulment" ? [ANNULMENT_ITEM_ID] : [];
}

/** 只写数值和单位，不做行情折算。 */
export function formatUnit(point: PricePoint, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  return point.currency === "annulment"
    ? point.amount + " " + getPriceUnitName("annulment", locale)
    : Number(point.amount.toPrecision(6)) + " " + CURRENCY_SYMBOLS[point.currency];
}

export function formatPrice(point: PricePoint, snapshot?: MarketSnapshot, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  if (point.currency !== "annulment") return formatUnit(point, locale);
  const value = snapshot ? toExalted(point, snapshot.rates, snapshot.prices) : undefined;
  return formatUnit(point, locale) + (value === undefined ? PRICING_TEXT.waitingForMarket(locale) : " ≈ " + formatPrice({ amount: value, currency: "exalted" }, undefined, locale));
}
