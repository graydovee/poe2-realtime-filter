import data from "../data/stash-regex.json";
import type { GameServer } from "./types";

/** 地图碑牌工具支持的两类物品。 */
export type RegexItem = "waystone" | "tablet";

/** 正则用的语言：国际服是繁中 `tw`，腾讯服是简中 `cn`。 */
export type RegexLocale = "tw" | "cn";

/** 每种语言各一份的值。 */
export type Localized<T = string> = Record<RegexLocale, T>;

export type RegexMod = {
  id: string;
  affix: "prefix" | "suffix";
  /** 所属区域的键，对应 `domains` 里的一项。 */
  domain: string;
  /** 负面词缀（诅咒、地面效果）。 */
  negative: boolean;
  /** 显示文字，`#` 是数值的位置。 */
  text: Localized;
  /** 匹配这条词缀的短片段，可以带正则写法。 */
  fragment: Localized;
  /** 数值相对片段的位置：`before` 在前、`after` 在后、`none` 没有可用区间，或者是带 `##` 的模板。 */
  position: Localized;
  /** 档位区间 [下限, 上限]，按档位从低到高。 */
  tiers: Array<[number, number]>;
  /** 集市词缀库里对应的 stat id，两个服通用；集市没有这条词缀时是空数组。 */
  trade: string[];
};

/** 数值门槛：不低于某个数。模板形如 `品稀.*##%`。 */
export type RegexThreshold = { key: string; label: Localized; template: Localized };
/** 小整数的区间（阶级、次数）。模板里的 `##` 处填区间。 */
export type RegexSpan = { label: Localized; template: Localized; full: [number, number] };
/** 多选项（稀有度、碑牌类型）：每个选项在界面上有一个名字，写进正则的是一个片段。 */
export type RegexEnum = { label: Localized; options: string[]; labels: Localized<Record<string, string>>; values: Localized<Record<string, string>> };
/** 碑牌类型：集市里两个服各有一套基底名，按单一类型搜时用。 */
export type RegexTabletType = RegexEnum & { names: Record<GameServer, Record<string, string>> };
/** 开关（腐化）。 */
export type RegexFlag = { label: Localized; value: Localized };
/** 价格备注：金额范围和可选的通货。 */
export type RegexPrice = { full: [number, number]; currencies: Array<{ value: string; label: Localized }> };

export type WaystoneProps = {
  thresholds: RegexThreshold[];
  /** 阶级。区间跨十位时拆成个位段和十位段，每段各套一次模板。 */
  tier: RegexSpan;
  /** 复活次数。 */
  revives: RegexSpan;
  rarity: RegexEnum;
  corrupted: RegexFlag;
  price: RegexPrice;
};

export type TabletProps = {
  /** 剩余次数。区间跨十位时拆成个位段和十位段，各段合并后套一次模板。 */
  uses: RegexSpan;
  rarity: RegexEnum;
  type: RegexTabletType;
  price: RegexPrice;
};

type RegexItemData<P> = {
  domains: Array<{ key: string; label: string }>;
  props: P;
  mods: RegexMod[];
};

type StashRegexItems = { waystone: RegexItemData<WaystoneProps>; tablet: RegexItemData<TabletProps> };

export type StashRegexData = {
  /** 词缀表对应的游戏版本。 */
  version: string;
  captured: string;
  items: StashRegexItems;
};

export const STASH_REGEX_DATA = data as unknown as StashRegexData;

export const REGEX_ITEMS: StashRegexItems = STASH_REGEX_DATA.items;

export const REGEX_ITEM_LABELS: Record<RegexItem, string> = { waystone: "换界石", tablet: "碑牌" };

/** 服务器对应的语言。 */
export function regexLocale(server: GameServer | undefined): RegexLocale {
  return server === "tencent" ? "cn" : "tw";
}

const modIndexes = Object.fromEntries(
  (Object.entries(REGEX_ITEMS) as Array<[RegexItem, RegexItemData<WaystoneProps> | RegexItemData<TabletProps>]>).map(([item, table]) => [
    item,
    new Map(table.mods.map((mod) => [mod.id, mod])),
  ]),
) as Record<RegexItem, Map<string, RegexMod>>;

/** 按 id 取一件物品的词缀；数据更新后 id 不在了返回 undefined。 */
export function regexMod(item: RegexItem, id: string): RegexMod | undefined {
  return modIndexes[item].get(id);
}

/** 每种语言的界面说明：服务器名和文本的语言。 */
export const REGEX_LOCALE_LABELS: Record<RegexLocale, string> = { tw: "国际服 繁中", cn: "腾讯服 简中" };
