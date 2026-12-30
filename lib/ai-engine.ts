import categoryTree from "../data/versions/1.0.0/item-categories.json";
import { buildCatalogTree, catalogItems, catalogNode, groupName, itemLabel, searchCatalog } from "./catalog";
import { CLASS_MATCH_BY_ID, FILTER_ITEMS_BY_ID, ITEM_CATALOG, PICKER_ITEMS, UNIQUE_ITEMS, defaultRulesFor, getCatalog, marketItemId } from "./data";
import { DEFAULT_PROFILE } from "./default-profile";
import { AI_ENGINE_TEXT as T } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, isUiLocale, uiLocaleToCatalogLocale, type UiLocale } from "./i18n/locale";
import { DROP_KEYS, rarityMask, selectedRarities, supportsDropField, supportsIdentified } from "./drop-conditions";
import { displayPrice, itemPrice, marketSource, toDivines, toExalted } from "./pricing";
import { normalizeRuleTargetSelection } from "./rule-target";
import { restoreConditions, type StoredConditions } from "./saved-conditions";
import { STASH_SEARCH_LIMIT, buildRegex } from "./stash-regex";
import { REGEX_ITEMS, STASH_REGEX_DATA, getRegexDomainLabel, getRegexItemLabel, regexLocale, type RegexItem, type RegexLocale } from "./stash-regex-data";
import { buildTradeQuery, getSkippedConditionLabel, tradeSearchUrl, type TradeStatus } from "./trade-link";
import type { DropConditions, FilterProfile, GameServer, ItemDefinition, Locale, MarketSnapshot } from "./types";

const PRICED_CATALOG: ItemDefinition[] = [...ITEM_CATALOG, ...UNIQUE_ITEMS];
const PRICED_BY_ID = new Map(PRICED_CATALOG.map((item) => [item.id, item]));
const PICKER_TREE = buildCatalogTree(PICKER_ITEMS);

type CategoryNode = { key: string; name: Record<Locale, string>; children?: CategoryNode[] };

function clampLimit(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

function resolveLocale(value: unknown): Locale {
  return value === "tw" || value === "us" ? value : "cn";
}

function resolveServer(value: unknown): GameServer {
  return value === "tencent" ? "tencent" : "international";
}

function resolveRegexItem(value: unknown, uiLocale: UiLocale = DEFAULT_UI_LOCALE): RegexItem {
  if (value === "waystone" || value === "tablet") return value;
  throw new Error(T.unknownRegexItem(uiLocale));
}

function resolveUiLocale(value: unknown): UiLocale {
  return isUiLocale(value) ? value : DEFAULT_UI_LOCALE;
}

function isRegexLocale(value: unknown): value is RegexLocale {
  return value === "cn" || value === "tw" || value === "us";
}

/** 正则语言：显式 `locale` > 界面语言 `uiLocale` > 服务器默认（兼容只传 `server` 的旧调用）。 */
function resolveRegexLocale(input: { locale?: unknown; uiLocale?: unknown; server?: unknown }): RegexLocale {
  if (isRegexLocale(input.locale)) return input.locale;
  if (isUiLocale(input.uiLocale)) return uiLocaleToCatalogLocale(input.uiLocale);
  return regexLocale(resolveServer(input.server));
}

/** 按关键字或分类路径搜索物品目录，返回可用于规则与跳过物品的标准 itemId。 */
export function catalogSearch(input: {
  query?: string;
  category?: string;
  priceableOnly?: boolean;
  limit?: number;
  locale?: Locale;
} = {}) {
  const locale = resolveLocale(input.locale);
  const limit = clampLimit(input.limit, 25, 100);
  const category = (input.category ?? "").trim().toLowerCase();
  let list = searchCatalog(PICKER_ITEMS, input.query ?? "");
  if (category) {
    list = list.filter((item) => {
      const joined = item.categoryPath.join("/").toLowerCase();
      return joined === category || joined.startsWith(category + "/") || item.category.toLowerCase() === category;
    });
  }
  if (input.priceableOnly) list = list.filter((item) => item.priceable);
  return {
    total: list.length,
    truncated: list.length > limit,
    items: list.slice(0, limit).map((item) => ({
      id: item.id,
      name: itemLabel(item, locale),
      englishName: item.name,
      baseType: item.baseType,
      category: item.category,
      categoryPath: item.categoryPath.join("/"),
      categoryLabel: groupName(item.categoryPath, locale),
      priceable: item.priceable,
      stackable: Boolean(item.stackable),
      dropLevel: item.dropLevel,
      isClassMatch: CLASS_MATCH_BY_ID.has(item.id),
    })),
  };
}

/** 列出物品分类树的一二级路径，便于按分类浏览和筛选。 */
export function catalogCategories(input: { locale?: Locale } = {}) {
  const locale = resolveLocale(input.locale);
  const counts = new Map<string, number>();
  for (const item of PICKER_ITEMS) {
    for (let depth = 1; depth <= item.categoryPath.length; depth += 1) {
      const key = item.categoryPath.slice(0, depth).join("/");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const roots = (categoryTree as { roots: CategoryNode[] }).roots;
  return {
    categories: roots.map((root) => ({
      path: root.key,
      name: root.name[locale],
      count: counts.get(root.key) ?? 0,
      children: (root.children ?? []).map((child) => {
        const path = `${root.key}/${child.key}`;
        return {
          path,
          name: child.name[locale],
          count: counts.get(path) ?? 0,
        };
      }),
    })),
  };
}

/** 查询当前行情快照中的汇率与物品单件价格。 */
export function marketQuery(input: {
  snapshot?: MarketSnapshot | null;
  query?: string;
  itemIds?: string[];
  limit?: number;
  locale?: Locale;
  uiLocale?: UiLocale;
}) {
  const locale = resolveLocale(input.locale);
  const uiLocale = resolveUiLocale(input.uiLocale);
  const limit = clampLimit(input.limit, 25, 100);
  const snapshot = input.snapshot;
  if (!snapshot) {
    return {
      available: false,
      message: T.noLocalMarketSnapshot(uiLocale),
      items: [],
    };
  }
  const hasIds = Array.isArray(input.itemIds) && input.itemIds.length > 0;
  let candidates: ItemDefinition[];
  if (hasIds) {
    const seen = new Set<string>();
    candidates = [];
    for (const rawId of input.itemIds ?? []) {
      const item = PRICED_BY_ID.get(rawId) ?? FILTER_ITEMS_BY_ID.get(rawId);
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        candidates.push(item);
      }
    }
  } else {
    candidates = searchCatalog(PRICED_CATALOG, input.query ?? "");
  }

  const rows = candidates
    .map((item) => {
      const priceKey = marketItemId(item);
      const quote = snapshot.prices[priceKey];
      const shown = itemPrice(priceKey, snapshot);
      const exalted = quote ? toExalted({ amount: quote.amount, currency: quote.currency }, snapshot.rates, snapshot.prices) : undefined;
      const divines = quote ? toDivines({ amount: quote.amount, currency: quote.currency }, snapshot.rates, snapshot.prices) : undefined;
      return {
        id: item.id,
        name: itemLabel(item, locale),
        englishName: item.name,
        hasPrice: Boolean(quote),
        display: shown ?? (divines !== undefined ? displayPrice(divines, snapshot.rates) : undefined),
        exalted: exalted !== undefined ? Number(exalted.toPrecision(4)) : undefined,
        divines: divines !== undefined ? Number(divines.toPrecision(4)) : undefined,
      };
    })
    .filter((row) => hasIds || row.hasPrice)
    .sort((left, right) => (right.exalted ?? -1) - (left.exalted ?? -1));

  return {
    available: true,
    server: snapshot.server ?? "international",
    league: snapshot.league,
    capturedAt: snapshot.capturedAt,
    expiresAt: snapshot.expiresAt,
    source: marketSource(snapshot),
    rates: snapshot.rates,
    total: rows.length,
    truncated: rows.length > limit,
    items: rows.slice(0, limit),
  };
}

/** 列出换界石或碑牌的固定属性说明和匹配词缀，供组装正则条件使用。 */
export function regexListMods(input: {
  item: RegexItem;
  query?: string;
  domain?: string;
  affix?: "prefix" | "suffix";
  negative?: boolean;
  limit?: number;
  server?: GameServer;
  locale?: RegexLocale;
  uiLocale?: UiLocale;
}) {
  const uiLocale = resolveUiLocale(input.uiLocale);
  const item = resolveRegexItem(input.item, uiLocale);
  const locale = resolveRegexLocale(input);
  const limit = clampLimit(input.limit, 40, 120);
  const table = REGEX_ITEMS[item];
  const query = (input.query ?? "").trim().toLowerCase();
  const domain = (input.domain ?? "").trim().toLowerCase();

  let mods = table.mods;
  if (domain) mods = mods.filter((mod) => mod.domain.toLowerCase() === domain);
  if (input.affix === "prefix" || input.affix === "suffix") mods = mods.filter((mod) => mod.affix === input.affix);
  if (typeof input.negative === "boolean") mods = mods.filter((mod) => mod.negative === input.negative);
  if (query) {
    mods = mods.filter(
      (mod) =>
        mod.id.toLowerCase().includes(query) ||
        (["cn", "tw", "us"] as const).some(
          (key) => (mod.text[key] ?? "").toLowerCase().includes(query) || (mod.fragment[key] ?? "").toLowerCase().includes(query),
        ),
    );
  }

  const props =
    item === "waystone"
      ? {
          thresholds: REGEX_ITEMS.waystone.props.thresholds.map((entry) => ({ key: entry.key, label: entry.label[locale] })),
          tier: REGEX_ITEMS.waystone.props.tier.full,
          revives: REGEX_ITEMS.waystone.props.revives.full,
          rarity: REGEX_ITEMS.waystone.props.rarity.options.map((value) => ({ value, label: REGEX_ITEMS.waystone.props.rarity.labels[locale][value] })),
          corrupted: true,
          priceCurrencies: REGEX_ITEMS.waystone.props.price.currencies.map((entry) => ({ value: entry.value, label: entry.label[locale] })),
        }
      : {
          uses: REGEX_ITEMS.tablet.props.uses.full,
          rarity: REGEX_ITEMS.tablet.props.rarity.options.map((value) => ({ value, label: REGEX_ITEMS.tablet.props.rarity.labels[locale][value] })),
          type: REGEX_ITEMS.tablet.props.type.options.map((value) => ({ value, label: REGEX_ITEMS.tablet.props.type.labels[locale][value] })),
          priceCurrencies: REGEX_ITEMS.tablet.props.price.currencies.map((entry) => ({ value: entry.value, label: entry.label[locale] })),
        };

  return {
    item,
    label: getRegexItemLabel(item, uiLocale),
    version: STASH_REGEX_DATA.version,
    locale,
    domains: table.domains.map((entry) => ({ key: entry.key, label: getRegexDomainLabel(entry, locale) })),
    props,
    total: mods.length,
    truncated: mods.length > limit,
    mods: mods.slice(0, limit).map((mod) => ({
      id: mod.id,
      affix: mod.affix,
      domain: mod.domain,
      negative: mod.negative,
      text: mod.text[locale],
      textCn: mod.text.cn,
      textTw: mod.text.tw,
      textUs: mod.text.us,
      tiers: mod.tiers,
      hasTrade: mod.trade.length > 0,
    })),
  };
}

/** 校验条件、生成仓库搜索正则，并可选生成集市搜索链接与无法表达的条件说明。 */
export function regexBuild(input: {
  item: RegexItem;
  server?: GameServer;
  conditions?: StoredConditions;
  status?: TradeStatus;
  league?: string;
  locale?: RegexLocale;
  uiLocale?: UiLocale;
}) {
  const uiLocale = resolveUiLocale(input.uiLocale);
  const item = resolveRegexItem(input.item, uiLocale);
  const server = resolveServer(input.server);
  const locale = resolveRegexLocale(input);
  const { conditions, dropped } = restoreConditions(item, input.conditions ?? {});
  const regex = buildRegex(item, locale, conditions);
  const status: TradeStatus =
    input.status === "available" || input.status === "onlineleague" || input.status === "online" || input.status === "any"
      ? input.status
      : "securable";
  const trade = buildTradeQuery(item, server, conditions, status, uiLocale);
  const league = input.league?.trim();
  const url = league ? tradeSearchUrl(server, league, trade.query) : undefined;
  return {
    item,
    server,
    locale,
    conditions,
    dropped,
    regex: { ...regex, limit: STASH_SEARCH_LIMIT },
    trade: {
      url,
      skipped: trade.skipped.map((entry) => entry.label[locale] ?? getSkippedConditionLabel(entry, uiLocale)),
    },
  };
}

/** 根据换界石或碑牌条件生成官方集市搜索链接、查询 JSON 与无法表达的条件说明。 */
export function tradeLink(input: {
  item: RegexItem;
  server?: GameServer;
  conditions?: StoredConditions;
  status?: TradeStatus;
  league?: string;
}) {
  const item = resolveRegexItem(input.item);
  const server = resolveServer(input.server);
  const locale = regexLocale(server);
  const { conditions, dropped } = restoreConditions(item, input.conditions ?? {});
  const status: TradeStatus =
    input.status === "available" || input.status === "onlineleague" || input.status === "online" || input.status === "any"
      ? input.status
      : "securable";
  const trade = buildTradeQuery(item, server, conditions, status);
  const league = input.league?.trim() || undefined;
  const url = league ? tradeSearchUrl(server, league, trade.query) : undefined;
  return {
    item,
    server,
    locale,
    league,
    status,
    dropped,
    query: trade.query,
    url,
    skipped: trade.skipped.map((entry) => entry.label[locale]),
  };
}

/** 生成一份新的默认过滤器方案配置。 */
export function defaultProfile(input: {
  server?: GameServer;
  league?: string;
  gameVersion?: string;
  useDefaultRules?: boolean;
  locale?: Locale;
  uiLocale?: UiLocale;
} = {}): FilterProfile {
  const server = resolveServer(input.server);
  const uiLocale = resolveUiLocale(input.uiLocale);
  const catalogLocale: Locale = isRegexLocale(input.locale) ? input.locale : isUiLocale(input.uiLocale) ? uiLocaleToCatalogLocale(input.uiLocale) : regexLocale(server);
  const league = input.league?.trim() || "Standard";
  const base = JSON.parse(JSON.stringify(DEFAULT_PROFILE)) as FilterProfile;
  const gameVersion = input.gameVersion?.trim() || getCatalog(league).version;
  return {
    ...base,
    server,
    gameVersion,
    league,
    originalLeague: league,
    locale: catalogLocale,
    rules: input.useDefaultRules === false ? [] : defaultRulesFor(gameVersion, isUiLocale(input.uiLocale) ? uiLocale : undefined),
  };
}

function itemsForCategoryPath(rawPath: string, league?: string): ItemDefinition[] | undefined {
  const segments = rawPath
    .trim()
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!segments.length) return undefined;
  const tree = league ? buildCatalogTree(getCatalog(league).pickerItems) : PICKER_TREE;
  const node = catalogNode(tree, segments);
  return node ? catalogItems(node) : undefined;
}

function compatibleWithDrop(item: ItemDefinition, drop: DropConditions | undefined, equipmentClasses?: ReadonlySet<number>): boolean {
  if (!drop || typeof drop !== "object") return true;
  if (drop.rarity?.enabled) {
    if (rarityMask(item, selectedRarities(drop.rarity)) === 0) return false;
  }
  if (drop.identified?.enabled) {
    if (!supportsIdentified(item, equipmentClasses)) return false;
  }
  for (const field of DROP_KEYS) {
    if (drop[field]?.enabled && !supportsDropField(item, field, equipmentClasses)) return false;
  }
  return true;
}

/** 把分类路径（如 `equipment`、`equipment/body-armour`）按界面分类树展开成标准 itemId 列表。 */
export function expandCategoryPaths(input: {
  categoryPaths?: string[];
  excludeCategoryPaths?: string[];
  dropConditions?: DropConditions;
  league?: string;
  locale?: Locale;
  uiLocale?: UiLocale;
}) {
  const catalog = getCatalog(input.league);
  const uiLocale = resolveUiLocale(input.uiLocale);
  const itemLocale = resolveLocale(input.locale ?? uiLocaleToCatalogLocale(uiLocale));
  const excluded = new Set<string>();
  for (const rawPath of input.excludeCategoryPaths ?? []) {
    const items = itemsForCategoryPath(rawPath, input.league);
    if (!items) throw new Error(T.excludedCategoryNotFound(rawPath, uiLocale));
    for (const item of items) excluded.add(item.id);
  }
  const collected = new Map<string, ItemDefinition>();
  for (const rawPath of input.categoryPaths ?? []) {
    const items = itemsForCategoryPath(rawPath, input.league);
    if (!items) throw new Error(T.categoryNotFound(rawPath, uiLocale));
    for (const item of items) {
      if (!excluded.has(item.id)) collected.set(item.id, item);
    }
  }
  const itemIds: string[] = [];
  const skippedUnsupported: string[] = [];
  for (const item of collected.values()) {
    if (compatibleWithDrop(item, input.dropConditions, catalog.equipmentClasses)) {
      itemIds.push(item.id);
    } else {
      skippedUnsupported.push(itemLabel(item, itemLocale));
    }
  }
  return {
    itemIds,
    expandedCount: itemIds.length,
    skippedUnsupportedCount: skippedUnsupported.length,
    skippedSample: skippedUnsupported.slice(0, 6),
  };
}

/**
 * 展开一条规则中的 `target.categoryPaths`（同时兼容把合法分类路径误填入 `target.itemIds` 的情况），
 * 并在启用掉落条件时自动过滤不兼容的基底（例如未鉴定阶级排除珠宝和圣物），输出标准的 FilterRule 对象。
 */
export function expandRuleCategories(input: { rule: Record<string, unknown>; league?: string; locale?: Locale; uiLocale?: UiLocale }) {
  const catalog = getCatalog(input.league);
  const rule = JSON.parse(JSON.stringify(input.rule ?? {})) as Record<string, unknown>;
  const target = rule.target;
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    return { rule, expandedCount: 0, skippedUnsupportedCount: 0, skippedSample: [] as string[] };
  }
  const targetObj = target as Record<string, unknown>;
  const rawCategoryPaths = Array.isArray(targetObj.categoryPaths) ? targetObj.categoryPaths : [];
  const explicitStringPaths = rawCategoryPaths.filter((p): p is string => typeof p === "string" && Boolean(p.trim()));
  const explicitStructuredPaths = rawCategoryPaths
    .filter((p): p is string[] => Array.isArray(p) && p.length > 0 && p.every((s) => typeof s === "string" && Boolean(s.trim())))
    .map((p) => p.join("/"));
  const excludePaths = Array.isArray(targetObj.excludeCategoryPaths)
    ? targetObj.excludeCategoryPaths.filter((p): p is string => typeof p === "string" && Boolean(p.trim()))
    : [];
  const rawItemIds = Array.isArray(targetObj.itemIds)
    ? targetObj.itemIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
    : [];
  const rawExcludedItemIds = Array.isArray(targetObj.excludedItemIds)
    ? targetObj.excludedItemIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
    : [];

  const keptIds: string[] = [];
  const inferredPaths: string[] = [];
  for (const entry of rawItemIds) {
    if (catalog.filterItemsById.has(entry)) {
      keptIds.push(entry);
    } else if (itemsForCategoryPath(entry, input.league)) {
      inferredPaths.push(entry);
    } else {
      keptIds.push(entry);
    }
  }

  const allPaths = [...explicitStringPaths, ...explicitStructuredPaths, ...inferredPaths];
  delete targetObj.categoryPaths;
  delete targetObj.excludeCategoryPaths;

  if (!allPaths.length && !excludePaths.length) {
    if (!Array.isArray(targetObj.itemIds)) targetObj.itemIds = [];
    return { rule, expandedCount: 0, skippedUnsupportedCount: 0, skippedSample: [] as string[] };
  }

  const drop = targetObj.dropConditions as DropConditions | undefined;
  const expanded = expandCategoryPaths({
    categoryPaths: allPaths,
    excludeCategoryPaths: excludePaths,
    dropConditions: drop,
    league: input.league,
    locale: input.locale,
    uiLocale: input.uiLocale,
  });
  const excludedSet = new Set(rawExcludedItemIds);
  const merged = [...new Set([...keptIds, ...expanded.itemIds])].filter((id) => !excludedSet.has(id));
  if (merged.length > 2000) {
    throw new Error(T.expandedCategoryTooMany(merged.length, resolveUiLocale(input.uiLocale)));
  }
  const normalized = normalizeRuleTargetSelection(
    {
      itemIds: merged,
      ...(targetObj.itemEnabled === false ? { itemEnabled: false } : {}),
    },
    catalog,
    { collapseFullCategories: true },
  );
  targetObj.itemIds = normalized.itemIds;
  if (normalized.categoryPaths?.length) targetObj.categoryPaths = normalized.categoryPaths;
  if (normalized.excludedItemIds?.length) targetObj.excludedItemIds = normalized.excludedItemIds;
  else delete targetObj.excludedItemIds;
  if (targetObj.itemEnabled === undefined && merged.length > 0) {
    targetObj.itemEnabled = true;
  }
  return {
    rule,
    expandedCount: expanded.expandedCount,
    skippedUnsupportedCount: expanded.skippedUnsupportedCount,
    skippedSample: expanded.skippedSample,
  };
}
