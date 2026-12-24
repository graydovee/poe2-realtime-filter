import { TRADE_LINK_ERRORS, TRADE_STATUS_LABELS_BY_LOCALE, pickLocale } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, uiLocaleToCatalogLocale, type UiLocale } from "./i18n/locale";
import type { GameServer } from "./types";
import { REGEX_ITEMS, regexMod, type Localized, type RegexItem, type RegexMod } from "./stash-regex-data";
import { conditionGroups, modRange, type EnumSelection, type RegexConditions, type RegexRange } from "./stash-regex";

/**
 * 把地图碑牌工具里选好的条件变成集市的搜索链接。链接形如
 * `https://www.pathofexile.com/trade2/search/poe2/<赛季>?q=<请求体>`，集市页面读到 `q` 就按它搜索，
 * 登录状态用的是浏览器自己的。请求体就是平时 POST 给集市搜索接口的那一份。
 */

export const TRADE_HOSTS: Record<GameServer, string> = {
  international: "https://www.pathofexile.com",
  tencent: "https://poe.game.qq.com",
};

/** 集市的交易方式，和集市页面上的选项一一对应。 */
export type TradeStatus = "securable" | "available" | "onlineleague" | "online" | "any";
export const TRADE_STATUSES: Array<{ value: TradeStatus; label: string }> = [
  { value: "securable", label: "即时买断" },
  { value: "available", label: "即时买断或当面交易" },
  { value: "onlineleague", label: "当面交易（联赛内在线）" },
  { value: "online", label: "当面交易（在线）" },
  { value: "any", label: "不限" },
];

export function getTradeStatusLabel(status: TradeStatus, uiLocale: UiLocale = DEFAULT_UI_LOCALE): string {
  return pickLocale(TRADE_STATUS_LABELS_BY_LOCALE, uiLocale)[status] ?? status;
}

export function getTradeStatuses(uiLocale: UiLocale = DEFAULT_UI_LOCALE): Array<{ value: TradeStatus; label: string }> {
  return TRADE_STATUSES.map(({ value }) => ({ value, label: getTradeStatusLabel(value, uiLocale) }));
}

type NumberFilter = { min?: number; max?: number };
type FilterGroup = { filters: Record<string, NumberFilter | Record<string, unknown>> };
type StatFilter = { id: string; value?: NumberFilter };
type StatGroup = { type: "and" | "count" | "not"; value?: { min: number }; filters: StatFilter[] };

/** 集市搜索的请求体。 */
export type TradeQuery = {
  query: {
    status: { option: TradeStatus };
    /** 物品的基底名，碑牌选了单一类型时用它。 */
    type?: string;
    filters: {
      type_filters: FilterGroup;
      map_filters?: FilterGroup;
      misc_filters?: FilterGroup;
      trade_filters?: FilterGroup;
    };
    stats: StatGroup[];
  };
  sort: { price: "asc" };
  engine: "new";
};

/** 集市表达不了、没有带上的条件。`label` 是这个条件在地图碑牌工具里的名字。 */
export type SkippedCondition = { label: Localized };

export function getSkippedConditionLabel(condition: SkippedCondition, uiLocale: UiLocale = DEFAULT_UI_LOCALE): string {
  const catalogLocale = uiLocaleToCatalogLocale(uiLocale);
  return condition.label[catalogLocale] ?? condition.label.cn;
}

/** 数值门槛在集市「终局」筛选里的字段。 */
const THRESHOLD_FILTERS: Record<string, string> = {
  itemRarity: "map_iir",
  dropChance: "map_bonus",
  monsterEffectiveness: "map_magic_monsters",
  monsterRarity: "map_rare_monsters",
  packSize: "map_packsize",
};

/** 价格通货的缩写在集市里的名字。 */
const CURRENCY_OPTIONS: Record<string, string> = { ex: "exalted", div: "divine", ch: "chaos", al: "alch", re: "regal", va: "vaal" };

const hasBound = (range: RegexRange | undefined) => range?.some((value) => value !== undefined) ?? false;

/** 区间的两个端点落在集市的 min / max 上，没填的端点不限。 */
function rangeFilter(range: RegexRange | undefined): NumberFilter {
  if (!hasBound(range)) return {};
  return { ...(range?.[0] === undefined ? {} : { min: range[0] }), ...(range?.[1] === undefined ? {} : { max: range[1] }) };
}

/** 多选项在集市里只能筛一项：包括且只选了一项时返回这一项。 */
const singleOption = (selection: EnumSelection | undefined) =>
  selection?.mode === "include" && selection.selected.length === 1 ? selection.selected[0] : undefined;

/** 一条词缀限定的数值范围：没限或限的就是全程时为空，只要求这条词缀存在。 */
function valueFilter(mod: RegexMod, bounds: NumberFilter): NumberFilter {
  const full = modRange(mod);
  if (!full || (bounds.min === undefined && bounds.max === undefined)) return {};
  const clamp = (value: number | undefined, fallback: number) => Math.min(full[1], Math.max(full[0], value ?? fallback));
  const low = Math.min(clamp(bounds.min, full[0]), clamp(bounds.max, full[1]));
  const high = Math.max(clamp(bounds.min, full[0]), clamp(bounds.max, full[1]));
  return low === full[0] && high === full[1] ? {} : { min: low, max: high };
}

/** 一条词缀的 stat 筛选：一行两条词缀的是两条，带同一个数值范围。 */
function statFilters(mod: RegexMod, bounds: NumberFilter): StatFilter[] {
  const value = valueFilter(mod, bounds);
  return mod.trade.map((id) => ({ id, ...(Object.keys(value).length ? { value } : {}) }));
}

/** 价格备注的金额和通货：一种通货直接写；崇高、神圣两项是集市自己的「崇高或神圣」；其余多选按崇高等价计。 */
function priceFilter(price: NonNullable<RegexConditions["price"]>): Record<string, unknown> {
  const filter: Record<string, unknown> = rangeFilter([price.min, price.max]);
  const options = price.currencies.map((value) => CURRENCY_OPTIONS[value]).filter(Boolean);
  if (options.length === 1) filter.option = options[0];
  else if (options.length === 2 && options.includes("exalted") && options.includes("divine")) filter.option = "exalted_divine";
  return filter;
}

/**
 * 一件物品的条件变成集市的请求体。集市表达不了的条件不进请求体，列在 `skipped` 里：
 * 多选或排除的稀有度和碑牌类型、碑牌的剩余次数、集市词缀库里没有的词缀。
 * 词缀按组合落成集市的 stat 组：且是 and，或是至少命中一条的 count，非是 not。
 */
export function buildTradeQuery(
  item: RegexItem,
  server: GameServer,
  conditions: RegexConditions,
  status: TradeStatus = "securable",
  uiLocale: UiLocale = DEFAULT_UI_LOCALE,
): { query: TradeQuery; skipped: SkippedCondition[] } {
  const { props } = REGEX_ITEMS[item];
  const skipped: SkippedCondition[] = [];
  const typeFilters: FilterGroup["filters"] = { category: { option: item === "waystone" ? "map.waystone" : "map.tablet" } };
  const mapFilters: FilterGroup["filters"] = {};
  const miscFilters: FilterGroup["filters"] = {};
  let baseType: string | undefined;

  if (conditions.rarity) {
    const rarity = singleOption(conditions.rarity);
    if (rarity) typeFilters.rarity = { option: rarity };
    else skipped.push({ label: props.rarity.label });
  }
  if (item === "waystone") {
    const { thresholds } = props as typeof REGEX_ITEMS.waystone.props;
    for (const threshold of thresholds) {
      const value = conditions.thresholds[threshold.key];
      if (value !== undefined) mapFilters[THRESHOLD_FILTERS[threshold.key]] = { min: value };
    }
    const tier = rangeFilter(conditions.tier);
    if (Object.keys(tier).length) mapFilters.map_tier = tier;
    const revives = rangeFilter(conditions.revives);
    if (Object.keys(revives).length) mapFilters.map_revives = revives;
  } else {
    const tablet = props as typeof REGEX_ITEMS.tablet.props;
    if (hasBound(conditions.uses)) skipped.push({ label: tablet.uses.label });
    if (conditions.type) {
      const option = singleOption(conditions.type);
      if (option) baseType = tablet.type.names[server][option];
      else skipped.push({ label: tablet.type.label });
    }
  }
  if (conditions.corrupted) miscFilters.corrupted = { option: conditions.corrupted === "include" ? "true" : "false" };

  // 包含的词缀带各自限定的数值范围，排除的词缀只要求不存在；集市词缀库里没有的词缀带不上。
  const collect = (selections: RegexConditions["included"], withBounds: boolean): StatFilter[] => {
    const filters: StatFilter[] = [];
    for (const selection of selections) {
      const mod = regexMod(item, selection.id);
      if (!mod) throw new Error(TRADE_LINK_ERRORS.unknownMod(selection.id, uiLocale));
      if (mod.trade.length) filters.push(...statFilters(mod, withBounds ? selection : {}));
      else skipped.push({ label: mod.text });
    }
    return filters;
  };
  const stats: StatGroup[] = [];
  for (const { type, mods } of conditionGroups(conditions)) {
    const filters = collect(mods, type !== "not");
    if (!filters.length) continue;
    stats.push(type === "all" ? { type: "and", filters } : type === "any" ? { type: "count", value: { min: 1 }, filters } : { type: "not", filters });
  }

  const filters: TradeQuery["query"]["filters"] = { type_filters: { filters: typeFilters } };
  if (Object.keys(mapFilters).length) filters.map_filters = { filters: mapFilters };
  if (Object.keys(miscFilters).length) filters.misc_filters = { filters: miscFilters };
  const price = conditions.price ? priceFilter(conditions.price) : {};
  if (Object.keys(price).length) filters.trade_filters = { filters: { price } };

  // 同一个条件只列一次（一条词缀可以在几组里）。
  const unique = [...new Map(skipped.map((condition) => [condition.label.tw + "\n" + condition.label.cn + "\n" + (condition.label.us ?? ""), condition])).values()];
  return { query: { query: { status: { option: status }, ...(baseType ? { type: baseType } : {}), filters, stats }, sort: { price: "asc" }, engine: "new" }, skipped: unique };
}

/** 集市的搜索链接。 */
export function tradeSearchUrl(server: GameServer, league: string, query: TradeQuery): string {
  return TRADE_HOSTS[server] + "/trade2/search/poe2/" + encodeURIComponent(league) + "?q=" + encodeURIComponent(JSON.stringify(query));
}

/** 用哪个赛季搜：选了的赛季还在集市的赛季表里就用它，否则用表里的第一个，也就是最新赛季。 */
export function tradeLeague(leagues: string[], chosen: string | undefined, uiLocale: UiLocale = DEFAULT_UI_LOCALE): string {
  if (!leagues.length) throw new Error(TRADE_LINK_ERRORS.noLeagues(uiLocale));
  return chosen && leagues.includes(chosen) ? chosen : leagues[0];
}
