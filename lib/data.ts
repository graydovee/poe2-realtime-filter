import catalog055 from "../data/versions/0.5.5/item-catalog.json";
import drop055 from "../data/versions/0.5.5/item-drop-metadata.json";
import categories055 from "../data/versions/0.5.5/item-categories.json";
import renames055 from "../data/versions/0.5.5/item-renames.json";
import catalog100 from "../data/versions/1.0.0/item-catalog.json";
import drop100 from "../data/versions/1.0.0/item-drop-metadata.json";
import categories100 from "../data/versions/1.0.0/item-categories.json";
import renames100 from "../data/versions/1.0.0/item-renames.json";
import rulesData from "../data/default-rules.json";
import { CLASS_ITEMS_BY_VERSION, ITEM_CLASS_NAMES_BY_VERSION, deriveCatalogView, projectShareCatalog, type CategoryTreeData, type ClassMatch, type DropMetadata } from "./catalog-view";
import { STRICTNESS_LABELS_BY_LOCALE, pickLocale } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import type { ItemRenamesFile } from "./item-renames";
import { buildCategoryPathIndex } from "./rule-target";
import type { FilterRule, ItemDefinition, Locale, MarketSnapshot, Strictness } from "./types";
import {
  CURRENT_GAME_VERSION,
  SUPPORTED_GAME_VERSIONS,
  VERSION_META,
  gameVersionByCatalogNumber,
  resolveGameVersion,
  type GameVersion,
} from "./versions";

export type { ClassMatch } from "./catalog-view";
export {
  CURRENT_GAME_VERSION,
  SUPPORTED_GAME_VERSIONS,
  isSupportedGameVersion,
  profileGameVersion,
  resolveGameVersion,
  type GameVersion,
} from "./versions";

export const STRICTNESS_LABELS: Record<Strictness, string> = {
  0: "宽松",
  1: "普通",
  2: "半严格",
  3: "严格",
  4: "非常严格",
  5: "超级严格",
  6: "终极严格",
};

export function getStrictnessLabel(strictness: Strictness, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  return pickLocale(STRICTNESS_LABELS_BY_LOCALE, locale)[strictness];
}

export const STYLE_LABELS = {
  default: "Classic",
  aura: "Aura",
  cobalt: "Cobalt",
  darkmode: "Dark Mode",
  mythic: "Mythic",
  vaal: "Vaal",
  zen: "Zen",
  customsounds: "Custom Sounds",
} as const;

export const LOCALE_LABELS: Record<Locale, string> = {
  cn: "简体中文",
  tw: "繁體中文",
  us: "English",
};

/** 四个价格档各自跟随的通货，按规则 ID 对应。 */
export const DEFAULT_EFFECT_ITEMS = {
  "default-exalted": "exalted-orb",
  "default-chaos": "chaos-orb",
  "default-annulment": "orb-of-annulment",
  "default-divine": "divine-orb",
} as const;

export function legacyEffectItemId(ruleId: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(DEFAULT_EFFECT_ITEMS, ruleId)
    ? DEFAULT_EFFECT_ITEMS[ruleId as keyof typeof DEFAULT_EFFECT_ITEMS]
    : undefined;
}

/** 价格档默认匹配的五个分类：通货、传奇、玩法、符文和精髓。 */
const PRICED_ROOTS = new Set(["currency", "uniques", "gameplay", "runes", "essences"]);

type RawCatalogFile = {
  catalogVersion: number;
  sourceVersion: string;
  items: ItemDefinition[];
  shareGroups: Parameters<typeof projectShareCatalog>[0];
  shareTree: Parameters<typeof projectShareCatalog>[2];
};

const RAW_BY_VERSION: Record<GameVersion, { catalog: RawCatalogFile; drop: DropMetadata; categories: CategoryTreeData; renames: ItemRenamesFile }> = {
  "0.5.5": { catalog: catalog055 as unknown as RawCatalogFile, drop: drop055 as unknown as DropMetadata, categories: categories055 as unknown as CategoryTreeData, renames: renames055 as ItemRenamesFile },
  "1.0.0": { catalog: catalog100 as unknown as RawCatalogFile, drop: drop100 as unknown as DropMetadata, categories: categories100 as unknown as CategoryTreeData, renames: renames100 as ItemRenamesFile },
};

export type CatalogBundle = {
  version: GameVersion;
  catalogVersion: number;
  sourceVersion: string;
  neversinkReferenceVersion: string;
  renamedItemClasses: Record<string, string>;
  renamedBaseTypes: Record<string, string>;
  itemClassNames: Readonly<Record<number, string>>;
  equipmentClasses: ReadonlySet<number>;
  itemCatalog: ItemDefinition[];
  filterItems: ItemDefinition[];
  filterItemsById: Map<string, ItemDefinition>;
  classMatches: ClassMatch[];
  classMatchById: Map<string, ClassMatch>;
  classOfItem: Map<string, ClassMatch>;
  classOnlyItems: ItemDefinition[];
  pickerItems: ItemDefinition[];
  pickerIdsByCategoryPath: ReadonlyMap<string, readonly string[]>;
  validCategoryPaths: ReadonlySet<string>;
  patchAddedItemIds: readonly string[];
  uniques: ItemDefinition[];
  legacyItemAliases: ReadonlyMap<string, string>;
  retiredItemIds: ReadonlySet<string>;
  defaultRules: FilterRule[];
  shareCatalog: () => ReturnType<typeof projectShareCatalog> & { version: number; gameVersion: GameVersion };
};

function buildBundle(version: GameVersion): CatalogBundle {
  const { catalog, drop, categories, renames } = RAW_BY_VERSION[version];
  const meta = VERSION_META[version];
  const view = deriveCatalogView(catalog.items as ItemDefinition[], drop, categories, CLASS_ITEMS_BY_VERSION[version], renames.baseTypes);
  const filterItemsById = new Map(view.filterItems.map((item) => [item.id, item]));
  const classMatchById = new Map(view.classMatches.map((match) => [match.item.id, match]));
  const classOfItem = new Map(view.classMatches.flatMap((match) => match.members.map((item) => [item.id, match] as const)));
  const retiredItemIds = new Set(
    Object.values(catalog.shareGroups)
      .flatMap((group) => Object.keys(group.slots))
      .filter((id) => !filterItemsById.has(id)),
  );
  const { pickerIdsByCategoryPath, validCategoryPaths } = buildCategoryPathIndex(view.pickerItems);
  const patchAddedItemIds: readonly string[] = version === "1.0.0"
    ? [
        "bloodbound-essence",
        "essence-of-the-sanguar",
        "bat-idol",
        "base:enriched-crimson-amulet",
        "base:enriched-bloodstone-amulet",
      ].filter((id) => filterItemsById.has(id))
    : [];
  const defaultPricedCategories = [...PRICED_ROOTS]
    .filter((root) => validCategoryPaths.has(root))
    .map((root) => [root]);
  const defaultRules: FilterRule[] = (rulesData as { rules: FilterRule[] }).rules.map((rule) => ({
    id: rule.id,
    name: rule.name,
    enabled: true,
    hidden: false,
    baselineEffectItemId: legacyEffectItemId(rule.id),
    target: {
      ...rule.target,
      itemIds: [],
      categoryPaths: defaultPricedCategories.map((path) => [...path]),
      itemEnabled: true,
    },
    effects: {},
  }));
  const catalogVersion: number = catalog.catalogVersion;
  return {
    version,
    catalogVersion,
    sourceVersion: catalog.sourceVersion,
    neversinkReferenceVersion: meta.neversinkReferenceVersion,
    renamedItemClasses: meta.renamedItemClasses,
    renamedBaseTypes: view.renamedBaseTypes,
    itemClassNames: ITEM_CLASS_NAMES_BY_VERSION[version],
    equipmentClasses: new Set<number>(categories.itemClasses.equipment),
    itemCatalog: view.itemCatalog,
    filterItems: view.filterItems,
    filterItemsById,
    classMatches: view.classMatches,
    classMatchById,
    classOfItem,
    classOnlyItems: view.classOnlyItems,
    pickerItems: view.pickerItems,
    pickerIdsByCategoryPath,
    validCategoryPaths,
    patchAddedItemIds,
    uniques: view.uniques,
    legacyItemAliases: view.legacyItemAliases,
    retiredItemIds,
    defaultRules,
    shareCatalog: () => ({
      ...projectShareCatalog(catalog.shareGroups, view, catalog.shareTree),
      version: catalogVersion,
      gameVersion: version,
    }),
  };
}

const BUNDLES = new Map<GameVersion, CatalogBundle>();

function bundleFor(version: GameVersion): CatalogBundle {
  let bundle = BUNDLES.get(version);
  if (!bundle) {
    bundle = buildBundle(version);
    BUNDLES.set(version, bundle);
  }
  return bundle;
}

/** 按版本号或市场赛季别名取得对应游戏大版本的独立目录包（按版本懒加载）。 */
export function getCatalog(versionOrLeague?: string | null): CatalogBundle {
  return bundleFor(resolveGameVersion(versionOrLeague));
}

/** 按分享码协议头里的 catalogVersion 取得对应目录包。 */
export function getCatalogByVersionNumber(catalogVersion: number): CatalogBundle | undefined {
  const version = gameVersionByCatalogNumber(catalogVersion);
  return version ? bundleFor(version) : undefined;
}

/** 所有已注册游戏版本的分享码目录表，供 Rust 分享码编解码器一次性加载。 */
export function allShareCatalogs() {
  return SUPPORTED_GAME_VERSIONS.map((version) => bundleFor(version).shareCatalog());
}

type RawDefaultRule = FilterRule & { localeNames?: Partial<Record<UiLocale, string>> };

const DEFAULT_RULE_LOCALE_NAMES = new Map<string, Partial<Record<UiLocale, string>>>(
  (rulesData as { rules: RawDefaultRule[] }).rules
    .filter((rule) => rule.localeNames)
    .map((rule) => [rule.id, rule.localeNames!]),
);

export function defaultRulesFor(versionOrLeague?: string | null, uiLocale: UiLocale = DEFAULT_UI_LOCALE): FilterRule[] {
  const rules: FilterRule[] = JSON.parse(JSON.stringify(getCatalog(versionOrLeague).defaultRules));
  if (uiLocale === DEFAULT_UI_LOCALE) return rules;
  return rules.map((rule) => {
    const localized = DEFAULT_RULE_LOCALE_NAMES.get(rule.id)?.[uiLocale];
    return localized ? { ...rule, name: localized } : rule;
  });
}

const CURRENT = bundleFor(CURRENT_GAME_VERSION);
export const ITEM_CATALOG = CURRENT.itemCatalog;
export const FILTER_ITEMS = CURRENT.filterItems;
export const CLASS_MATCHES = CURRENT.classMatches;
export const CLASS_ONLY_ITEMS = CURRENT.classOnlyItems;
export const PICKER_ITEMS = CURRENT.pickerItems;
export const FILTER_ITEMS_BY_ID = CURRENT.filterItemsById;
export const marketItemId = (item: ItemDefinition) => item.marketItemId ?? item.id;
export const CLASS_MATCH_BY_ID = CURRENT.classMatchById;
export const CLASS_OF_ITEM = CURRENT.classOfItem;
export const UNIQUE_ITEMS: ItemDefinition[] = CURRENT.uniques;
export const LEGACY_ITEM_ALIASES: ReadonlyMap<string, string> = CURRENT.legacyItemAliases;
export const CATALOG_VERSION: number = CURRENT.catalogVersion;
export const shareCatalog = (versionOrLeague?: string | null) => getCatalog(versionOrLeague).shareCatalog();
export const RETIRED_ITEM_IDS: ReadonlySet<string> = CURRENT.retiredItemIds;
export const DEFAULT_RULES: FilterRule[] = CURRENT.defaultRules;

export const FALLBACK_SNAPSHOT: MarketSnapshot = {
  league: "Standard",
  capturedAt: "1970-01-01T00:00:00.000Z",
  expiresAt: "1970-01-01T00:00:00.000Z",
  source: "No market data",
  prices: {},
};
