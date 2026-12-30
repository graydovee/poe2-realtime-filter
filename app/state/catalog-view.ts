/**
 * 前端只读目录视图与纯 UI 展示辅助函数。
 * 数据完全来自后端 `catalog_bootstrap` IPC，前端不打包任何 `data/versions/*` JSON 或领域计算模块。
 */
import type {
  CatalogBootstrapItem,
  CatalogBootstrapNode,
  CatalogBootstrapView,
  CurrencyUnitView,
} from "../../lib/desktop";
import type { UiLocale } from "../../lib/i18n/locale";
import type {
  DropField,
  FilterProfile,
  ItemRarity,
  Locale,
  MarketSnapshot,
  PriceCurrency,
  RuleEffects,
} from "../../lib/types";

export type IndexedCatalogView = CatalogBootstrapView & {
  itemsById: Map<string, CatalogBootstrapItem>;
  pickerItems: CatalogBootstrapItem[];
  labelsByPath: Map<string, Record<Locale, string>>;
  currencyUnitByUnit: Map<PriceCurrency, CurrencyUnitView>;
};

export type EditorRuleView = {
  summary: string;
  targetSummary: {
    categories: Array<{ path: string[]; key: string; excludedIds: string[]; excludedCount: number }>;
    extraItemIds: string[];
    totalCount: number;
  };
  resolvedItemIds: string[];
  supportedDropFields: DropField[];
  allowedRarities?: ItemRarity[];
  supportsIdentified?: boolean;
  supportsUnidentifiedTier?: boolean;
  dropIssue?: string;
  priceBoundsValid: boolean;
};

export type EditorSnapshot = {
  gameVersion: string;
  ruleViews: Record<string, EditorRuleView>;
  priceDisplayById: Record<string, string>;
  marketSourceLabel: string;
};

export function indexCatalogBootstrap(view: CatalogBootstrapView): IndexedCatalogView {
  const itemsById = new Map(view.items.map((item) => [item.id, item]));
  const pickerItems = view.pickerItemIds
    .map((id) => itemsById.get(id))
    .filter((item): item is CatalogBootstrapItem => Boolean(item));
  const labelsByPath = new Map<string, Record<Locale, string>>();
  const visit = (node: CatalogBootstrapNode) => {
    if (node.path.length) labelsByPath.set(node.path.join("/"), node.labels);
    for (const child of node.children) visit(child);
  };
  visit(view.categoryTree);
  const currencyUnitByUnit = new Map(view.currencyUnits.map((u) => [u.unit, u]));
  return { ...view, itemsById, pickerItems, labelsByPath, currencyUnitByUnit };
}

export function catalogItemLabel(item: CatalogBootstrapItem | undefined, locale: Locale, fallback = ""): string {
  if (!item) return fallback;
  if (locale === "tw") return item.nameTw || item.name;
  if (locale === "us") return item.nameUs || item.name;
  return item.nameCn || item.name;
}

export function catalogGroupLabel(view: IndexedCatalogView | null | undefined, path: readonly string[], locale: Locale): string {
  const found = view?.labelsByPath.get(path.join("/"));
  if (found) return found[locale] || path[path.length - 1] || "";
  return path[path.length - 1] ?? "";
}

export function findCatalogNode(root: CatalogBootstrapNode | undefined, path: readonly string[]): CatalogBootstrapNode | undefined {
  let node = root;
  for (const segment of path) {
    node = node?.children.find((child) => child.key === segment);
    if (!node) return undefined;
  }
  return node;
}

export function collectNodeItemIds(node: CatalogBootstrapNode | undefined): string[] {
  if (!node) return [];
  const ids: string[] = [...node.itemIds];
  for (const child of node.children) ids.push(...collectNodeItemIds(child));
  return ids;
}

export function filterCatalogTree(
  node: CatalogBootstrapNode,
  allowedIds: ReadonlySet<string>,
): CatalogBootstrapNode | undefined {
  const itemIds = node.itemIds.filter((id) => allowedIds.has(id));
  const children = node.children
    .map((child) => filterCatalogTree(child, allowedIds))
    .filter((child): child is CatalogBootstrapNode => Boolean(child));
  if (!node.path.length || itemIds.length || children.length) {
    return { ...node, itemIds, children };
  }
  return undefined;
}

export function filterBootstrapItems(
  items: readonly CatalogBootstrapItem[],
  query: string,
): CatalogBootstrapItem[] {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [...items];
  return items.filter((item) => {
    const hay = [
      item.id,
      item.name,
      item.nameCn,
      item.nameTw,
      item.nameUs,
      ...(item.searchNames ?? []),
    ]
      .join("\n")
      .toLocaleLowerCase();
    return tokens.every((token) => hay.includes(token));
  });
}

export const FALLBACK_MARKET_SNAPSHOT: MarketSnapshot = {
  league: "Standard",
  capturedAt: "1970-01-01T00:00:00.000Z",
  expiresAt: "1970-01-01T00:00:00.000Z",
  source: "No market data",
  prices: {},
};

export const EMPTY_EDITOR_PROFILE: FilterProfile = {
  schemaVersion: 2,
  server: "international",
  gameVersion: "1.0.0",
  strictness: 2,
  style: "default",
  locale: "cn",
  league: "Standard",
  originalLeague: "Standard",
  rules: [],
  skippedItemIds: [],
  overlays: [],
  editsEnabled: true,
};

export const DEFAULT_EFFECT_ITEM_IDS: Record<string, string> = {
  "default-exalted": "exalted-orb",
  "default-chaos": "chaos-orb",
  "default-annulment": "orb-of-annulment",
  "default-divine": "divine-orb",
};

export const legacyEffectItemId = (ruleId: string): string | undefined => DEFAULT_EFFECT_ITEM_IDS[ruleId];

export const profileVersionKey = (profile: Pick<FilterProfile, "gameVersion" | "league">): string =>
  profile.gameVersion?.trim() || profile.league?.trim() || "1.0.0";

export const overlayBlockKey = (conditions: readonly string[]): string => conditions.join("\n").toLowerCase();

export const MAX_OVERLAY_CONDITIONS = 40;

export function mergeOverlayEffects(base: RuleEffects, edit?: RuleEffects): RuleEffects {
  if (!edit) return base;
  return {
    ...base,
    ...edit,
    font: base.font || edit.font ? { ...base.font, ...edit.font } : undefined,
  };
}

export const PRICE_UNIT_LIST: readonly PriceCurrency[] = ["exalted", "chaos", "annulment", "divine"];

export const DROP_FIELD_META = {
  stackSize: { command: "StackSize", minimum: 1 },
  itemLevel: { command: "ItemLevel", minimum: 1 },
  sockets: { command: "Sockets", minimum: 0 },
  unidentifiedTier: { command: "UnidentifiedItemTier", minimum: 1 },
} as const;

export const DROP_FIELD_KEYS: readonly DropField[] = ["stackSize", "itemLevel", "sockets", "unidentifiedTier"];
export const DROP_OPERATORS = [">=", ">", "=", "<", "<="] as const;
export const ITEM_RARITIES: readonly ItemRarity[] = ["Normal", "Magic", "Rare", "Unique"];

const DROP_FIELD_LABELS: Record<UiLocale, Record<DropField, string>> = {
  "zh-CN": { stackSize: "堆叠数量", itemLevel: "物品等级", sockets: "孔数", unidentifiedTier: "未鉴定阶级" },
  "zh-TW": { stackSize: "堆疊數量", itemLevel: "物品等級", sockets: "插槽數", unidentifiedTier: "未鑑定階級" },
  "en-US": { stackSize: "Stack Size", itemLevel: "Item Level", sockets: "Sockets", unidentifiedTier: "Unidentified Tier" },
};

const RARITY_LABELS: Record<UiLocale, Record<ItemRarity, string>> = {
  "zh-CN": { Normal: "普通", Magic: "魔法", Rare: "稀有", Unique: "传奇" },
  "zh-TW": { Normal: "普通", Magic: "魔法", Rare: "稀有", Unique: "傳奇" },
  "en-US": { Normal: "Normal", Magic: "Magic", Rare: "Rare", Unique: "Unique" },
};

export const dropFieldLabel = (field: DropField, locale: UiLocale): string =>
  DROP_FIELD_LABELS[locale]?.[field] ?? DROP_FIELD_LABELS["zh-CN"][field];

export const itemRarityLabel = (rarity: ItemRarity, locale: UiLocale): string =>
  RARITY_LABELS[locale]?.[rarity] ?? RARITY_LABELS["zh-CN"][rarity];

const PRICE_UNIT_NAMES: Record<UiLocale, Record<PriceCurrency, string>> = {
  "zh-CN": { exalted: "崇高石", chaos: "混沌石", annulment: "剥离石", divine: "神圣石" },
  "zh-TW": { exalted: "崇高石", chaos: "混沌石", annulment: "剝離石", divine: "神聖石" },
  "en-US": { exalted: "Exalted Orb", chaos: "Chaos Orb", annulment: "Orb of Annulment", divine: "Divine Orb" },
};

const PRICE_UNIT_FALLBACKS: Record<PriceCurrency, string> = {
  exalted: "E",
  chaos: "C",
  annulment: "A",
  divine: "D",
};

export const priceUnitName = (unit: PriceCurrency, locale: UiLocale): string =>
  PRICE_UNIT_NAMES[locale]?.[unit] ?? PRICE_UNIT_NAMES["zh-CN"][unit];

export const priceUnitFallback = (unit: PriceCurrency): string => PRICE_UNIT_FALLBACKS[unit];
