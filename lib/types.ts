export type GameServer = "international" | "tencent";
export type Locale = "cn" | "tw" | "us";
export type Strictness = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type FilterStyle = "default" | "aura" | "cobalt" | "darkmode" | "mythic" | "vaal" | "zen" | "customsounds";
/** 行情报价使用的通货单位。 */
export type Currency = "exalted" | "divine" | "chaos";
/** 规则价格区间可用的单位：三种报价通货，外加没有汇率、只能按行情报价换算的剥离石。 */
export type PriceCurrency = Currency | "annulment";

export type ItemCategory =
  | "currency"
  | "rune"
  | "soul-core"
  | "map"
  | "unique"
  | "base"
  | "essence"
  | "fragment"
  | "flask"
  | "gem";

export type ItemMatcher = {
  baseType?: string;
  class?: string;
  rarity?: ItemRarity;
  nonUnique?: boolean;
  /** 未切割宝石在游戏里只有一个基底，等级靠 GemLevel 条件区分；每个等级是一件独立物品。 */
  gemLevel?: number;
  /** 换界石的阶数：每个阶数是一件独立物品，写出 `Class == "Waystones"` 加 `WaystoneTier = N`。 */
  waystoneTier?: number;
};

export type ItemDefinition = {
  id: string;
  name: string;
  localeNames: Record<Locale, string>;
  category: ItemCategory;
  categoryPath: string[];
  baseType?: string;
  marketKey: string;
  /** 按最近到最早排序的历史行情名称（由改名演进日志派生，用于行情兼容回退）。 */
  marketAliases?: string[];
  known: boolean;
  priceable: boolean;
  ambiguous: boolean;
  matcher: ItemMatcher;
  stackable?: boolean;
  dropLevel?: number;
  iconUrl?: string;
  searchNames?: string[];
  marketItemId?: string;
  /** 传奇条目上基底的三语名称。条目自己的名字是传奇的名字。 */
  baseLocaleNames?: Record<Locale, string>;
  /** 传奇条目对应到该基底上的全部英文传奇名，行情按每件传奇查价后取同基底最高价。 */
  uniqueNames?: string[];
  /** 客户端表里的物品类别编号（BaseItemTypes 的 ItemClass）。整类匹配按它认出同一个类别的物品。 */
  itemClass?: number;
};

export type MarketPrice = {
  itemId: string;
  amount: number;
  currency: Currency;
  confidence: number;
  capturedAt: string;
  source: string;
};

export type MarketRates = {
  divineToChaos: number;
  divineToExalted: number;
  capturedAt: string;
  source: string;
};

export type LeagueOption = { id: string; label: string; hardcore: boolean; permanent: boolean };
export type LeagueCatalog = { leagues: LeagueOption[]; defaultLeague: string; capturedAt: string; expiresAt: string };

export type MarketSnapshot = {
  server?: GameServer;
  league: string;
  capturedAt: string;
  expiresAt: string;
  source: string;
  /** 传奇报价来自的国际服赛季：腾讯服参考国际服，永久服和赛季初用当前赛季的报价。 */
  uniqueLeague?: string;
  rates?: MarketRates;
  prices: Record<string, MarketPrice>;
};

export type PricePoint = {
  amount: number;
  currency: PriceCurrency;
};

export type PriceRange = {
  min?: PricePoint;
  max?: PricePoint;
};

export type BuiltinSound = { type: "builtin"; id: number; volume: number; positional?: boolean; fileName?: never };

export type PresetSound =
  | BuiltinSound
  | { type: "neversink"; fileName: string }
  | { type: "baseline"; fileName: string; volume?: number; optional?: boolean; fallback?: BuiltinSound }
  | { type: "custom"; fileName: string; volume?: number };

export type UnifiedSoundEntry = {
  id: string;
  enabled: boolean;
  itemIds: string[];
  /** 为 true 时静音该物品（输出 PlayAlertSound None、CustomAlertSound "None" 与 DisableDropSound True）；此时省略 sound。 */
  muted?: boolean;
  /** 掉落音效；muted 为 true 时省略。 */
  sound?: PresetSound;
};

export type UnifiedSoundSettings = {
  /** 统一音效总开关。关闭时保留条目但不参与生成。 */
  enabled: boolean;
  entries: UnifiedSoundEntry[];
};

export type ItemRarity = "Normal" | "Magic" | "Rare" | "Unique";
export type DropOperator = ">=" | ">" | "=" | "<" | "<=";
export type DropBound = { op: DropOperator; value: number };
export type DropNumber = { enabled: boolean; bounds: DropBound[] };
export type DropField = "stackSize" | "itemLevel" | "sockets" | "unidentifiedTier";
export type DropRarity = { enabled: boolean; value?: ItemRarity; values?: ItemRarity[] };
export type DropIdentified = { enabled: boolean; value: boolean };
export type DropConditions = Partial<Record<DropField, DropNumber>> & {
  rarity?: DropRarity;
  identified?: DropIdentified;
};

/** 同时启用的物品、单件价格和掉落条件取交集。 */
export type RuleTarget = {
  /** 散选物品 ID（不含已被 categoryPaths 覆盖的物品）。 */
  itemIds: string[];
  /** 整选的分类路径（最简规范集合，例如 [["currency"], ["essences"]]）。 */
  categoryPaths?: string[][];
  /** 从整选分类中排除的个别物品 ID（仅保留位于 categoryPaths 内的项）。 */
  excludedItemIds?: string[];
  /** 关闭时忽略物品选择条件（保留已选内容）。 */
  itemEnabled?: boolean;
  range?: PriceRange;
  /** 关闭时忽略 range（保留区间内容）。 */
  priceEnabled?: boolean;
  dropConditions?: DropConditions;
};

export type RuleFont = {
  fontSize?: number;
  textColor?: string;
  borderColor?: string;
  backgroundColor?: string;
};

/** 只写已填写的动作；留空的项交给基础过滤器。 */
export type RuleEffects = {
  beam?: string;
  icon?: string;
  font?: RuleFont;
  sound?: PresetSound;
};

export type FilterRule = {
  id: string;
  name: string;
  enabled: boolean;
  hidden: boolean;
  /** 为 true 时在生成块末尾写出 Continue，命中的物品继续向下匹配后续规则。 */
  continue?: boolean;
  /** 以该目录物品在当前基础过滤器中的样式为准；不要求它出现在规则目标中。 */
  baselineEffectItemId?: string;
  /** 为 true 时在读取阶段转成 `baselineEffectItemId`；为 false 时规则保留自己的样式。 */
  followBaseline?: boolean;
  /** 固定特效预设的回显 ID；生成器只读 effects。 */
  effectPresetId?: string;
  target: RuleTarget;
  effects: RuleEffects;
};

/**
 * 对一条基础规则的修改：只写改过的项，生成时原地替换那条规则的对应部分。
 * 修改记着建立时的基础过滤器名和那条规则原有的条件行，靠它们在当前基础过滤器里找到对应的规则。
 */
export type BaseOverlay = {
  id: string;
  baseName: string;
  /** 那条基础规则规范化后的原有条件行。匹配只看它，改过的条件不影响这条修改对应哪条规则。 */
  conditions: string[];
  /** 改过的条件行，整组替换原有的条件。 */
  conditionLines?: string[];
  /** 设了就把这条规则改成显示（false）或隐藏（true）。 */
  hidden?: boolean;
  enabled: boolean;
  effects: RuleEffects;
};

/** 基础过滤器的来源。`imported` 是方案包带进来、存在安装目录里的副本，按基础过滤器表里的 ID 引用。 */
export type BaseFilter =
  | { kind: "local"; path: string; name: string }
  | { kind: "subscribed"; source: "online" | "wegame"; directory: string; entry: string; name: string }
  | { kind: "downloaded"; source: string; version: string; entry: string; name: string }
  | { kind: "imported"; id: string; entry: string; name: string };

export type FilterProfile = {
  server?: GameServer;
  /** 方案所属的游戏大版本（如 "0.5.5"、"1.0.0"），作为目录与生成规则的唯一版本键。 */
  gameVersion?: string;
  baseFilter?: BaseFilter;
  baseFilterHint?: string;
  schemaVersion: 2 | 3;
  league: string;
  originalLeague?: string;
  strictness: Strictness;
  style: FilterStyle;
  locale: Locale;
  rules: FilterRule[];
  skippedItemIds: string[];
  /** 对基础规则的修改。 */
  overlays: BaseOverlay[];
  /** 基础规则修改的总开关。关闭时全部修改不生效，编辑器里基础规则只读。 */
  editsEnabled: boolean;
  /** 统一音效配置。启用时覆盖对应显示物品的掉落音效，被隐藏物品保持静音。 */
  unifiedSounds?: UnifiedSoundSettings;
};

/** 一套完整特效：光柱 + 地图图标 + 字体 + 音效。 */
export type EffectPreset = {
  id: string;
  /** 已确认在当前基础过滤器中使用这套样式的目录物品。 */
  sourceItemIds?: string[];
  beam?: string;
  icon?: string;
  font?: RuleFont;
  sound?: PresetSound;
};

export type SafetyReport = {
  sourceVersion: string;
  baselineFile: string;
  catalogSize: number;
  coveredItems: number;
  unknownItems: number;
  unpricedItems: number;
  ambiguousItems: number;
  hiddenHighValueItems: string[];
  exclusionViolations: string[];
  /** 基础过滤器里让游戏拒绝加载的问题（例如用了已改名的物品类别），带着最终文本里的行号。 */
  baselineIssues: string[];
  warnings: string[];
  coveredRules: Array<{ ruleId: string; ruleName: string }>;
  passed: boolean;
};

export type GeneratedBundle = {
  filterFile: string;
  /** 末尾的基础过滤器正文，已经应用了生效的修改。没有基础过滤器时是空串。 */
  baseText: string;
  baselineFile: string;
  fileName: string;
  soundFiles: string[];
  appliedRules: Array<{ ruleId: string; ruleName: string; itemCount: number }>;
  safetyReport: SafetyReport;
};
