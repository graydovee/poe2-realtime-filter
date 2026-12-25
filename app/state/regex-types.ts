/**
 * 地图碑牌工具的前端纯类型定义与界面展示辅助函数（不含任何正则构建或集市查询计算逻辑）。
 */
import type { SavedConditions } from "../../lib/saved-conditions";
import type { EnumSelection, ModGroup, ModSelection, RegexConditions, RegexRange, RegexResult } from "../../lib/stash-regex";
import type {
  RegexEnum,
  RegexItem,
  RegexLocale,
  RegexMod,
  RegexThreshold,
  TabletProps,
  WaystoneProps,
} from "../../lib/stash-regex-data";
import type { TradeStatus } from "../../lib/trade-link";

export type {
  EnumSelection,
  ModGroup,
  ModSelection,
  RegexConditions,
  RegexEnum,
  RegexItem,
  RegexLocale,
  RegexMod,
  RegexRange,
  RegexResult,
  RegexThreshold,
  SavedConditions,
  TabletProps,
  TradeStatus,
  WaystoneProps,
};

export const STASH_SEARCH_LIMIT = 250;
export const SAVED_NAME_MAX = 40;
export const REGEX_ITEM_KEYS: readonly RegexItem[] = ["waystone", "tablet"];

export const EMPTY_REGEX_CONDITIONS: RegexConditions = {
  thresholds: {},
  roundToTen: false,
  mode: "simple",
  included: [],
  excluded: [],
  match: "all",
  groups: [],
  activeGroup: "",
};

export const EMPTY_REGEX_RESULT: RegexResult & { hasConditions: boolean } = {
  text: "",
  blocks: [],
  length: 0,
  tooLong: false,
  hasConditions: false,
};

export type RegexBootstrapMod = RegexMod & {
  range?: [number, number];
};

export type RegexBootstrapItem<P> = {
  domains: Array<{ key: string; label: string }>;
  props: P;
  mods: RegexBootstrapMod[];
};

export type RegexBootstrapData = {
  version: string;
  limit: number;
  emptyConditions: RegexConditions;
  items: {
    waystone: RegexBootstrapItem<WaystoneProps>;
    tablet: RegexBootstrapItem<TabletProps>;
  };
};

export type RegexMutateResponse = {
  conditions: RegexConditions;
  hasConditions: boolean;
  dropped: number;
  regex: RegexResult & { limit?: number };
  trade: {
    url?: string;
    skipped: string[];
  };
};

/** 前端纯展示用：格式化词缀数值上下限标签。 */
export function formatSelectionBounds(selection: ModSelection): string {
  const { min, max } = selection;
  if (min === undefined && max === undefined) return "";
  if (min !== undefined && max !== undefined) return min === max ? `=${min}` : `${min}~${max}`;
  return min !== undefined ? `≥${min}` : `≤${max}`;
}

/** 从赛季列表中挑选当前生效的赛季（已选且仍在列表中则保留，否则取列表首项）。 */
export function pickTradeLeague(leagues: readonly string[], picked?: string): string {
  if (picked && leagues.includes(picked)) return picked;
  return leagues[0] ?? "";
}
