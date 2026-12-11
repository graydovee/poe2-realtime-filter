import data055 from "../data/versions/0.5.5/stash-regex.json";
import data100 from "../data/versions/1.0.0/stash-regex.json";
import type { GameServer } from "./types";
import { CURRENT_GAME_VERSION, resolveGameVersion, type GameVersion } from "./versions";

/** 地图碑牌工具支持的两类物品。 */
export type RegexItem = "waystone" | "tablet";

/** 正则用的语言：国际服是繁中 `tw`，腾讯服是简中 `cn`。 */
export type RegexLocale = "tw" | "cn";

/** 每种语言各一份的值。 */
export type Localized<T = string> = Record<RegexLocale, T>;

export type RegexMod = {
  id: string;
  affix: "prefix" | "suffix";
  domain: string;
  negative: boolean;
  text: Localized;
  fragment: Localized;
  position: Localized;
  tiers: Array<[number, number]>;
  trade: string[];
};

export type RegexThreshold = { key: string; label: Localized; template: Localized };
export type RegexSpan = { label: Localized; template: Localized; full: [number, number] };
export type RegexEnum = { label: Localized; options: string[]; labels: Localized<Record<string, string>>; values: Localized<Record<string, string>> };
export type RegexTabletType = RegexEnum & { names: Record<GameServer, Record<string, string>> };
export type RegexFlag = { label: Localized; value: Localized };
export type RegexPrice = { full: [number, number]; currencies: Array<{ value: string; label: Localized }> };

export type WaystoneProps = {
  thresholds: RegexThreshold[];
  tier: RegexSpan;
  revives: RegexSpan;
  rarity: RegexEnum;
  corrupted: RegexFlag;
  price: RegexPrice;
};

export type TabletProps = {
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
  version: string;
  captured: string;
  items: StashRegexItems;
};

const DATA_BY_VERSION: Record<GameVersion, StashRegexData> = {
  "0.5.5": data055 as unknown as StashRegexData,
  "1.0.0": data100 as unknown as StashRegexData,
};

export function getStashRegexData(versionOrLeague?: string | null): StashRegexData {
  return DATA_BY_VERSION[resolveGameVersion(versionOrLeague)];
}

export const STASH_REGEX_DATA = DATA_BY_VERSION[CURRENT_GAME_VERSION];
export const REGEX_ITEMS: StashRegexItems = STASH_REGEX_DATA.items;
export const REGEX_ITEM_LABELS: Record<RegexItem, string> = { waystone: "换界石", tablet: "碑牌" };

export function regexLocale(server: GameServer | undefined): RegexLocale {
  return server === "tencent" ? "cn" : "tw";
}

const buildIndex = (items: StashRegexItems) =>
  Object.fromEntries(
    (Object.entries(items) as Array<[RegexItem, RegexItemData<WaystoneProps> | RegexItemData<TabletProps>]>).map(([item, table]) => [
      item,
      new Map(table.mods.map((mod) => [mod.id, mod])),
    ]),
  ) as Record<RegexItem, Map<string, RegexMod>>;

const MOD_INDEXES_BY_VERSION: Record<GameVersion, Record<RegexItem, Map<string, RegexMod>>> = {
  "0.5.5": buildIndex(DATA_BY_VERSION["0.5.5"].items),
  "1.0.0": buildIndex(DATA_BY_VERSION["1.0.0"].items),
};

export function regexMod(item: RegexItem, id: string, versionOrLeague?: string | null): RegexMod | undefined {
  return MOD_INDEXES_BY_VERSION[resolveGameVersion(versionOrLeague)][item].get(id);
}

export const REGEX_LOCALE_LABELS: Record<RegexLocale, string> = { tw: "国际服 繁中", cn: "腾讯服 简中" };
