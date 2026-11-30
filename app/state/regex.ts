import type { StateCreator } from "zustand";
import { toast } from "sonner";

import {
  addGroup, buildRegex, EMPTY_CONDITIONS, removeGroup, removeGroupMod, setActiveGroup, setConditionMode, setGroupModBounds, setGroupType, setModBounds,
  STASH_SEARCH_LIMIT, toggleExcluded, toggleGroupMod, toggleIncluded, type ModGroup, type RegexConditions, type RegexResult,
} from "../../lib/stash-regex";
import { regexLocale, type RegexItem } from "../../lib/stash-regex-data";
import { buildTradeQuery, tradeLeague, tradeSearchUrl, type TradeStatus } from "../../lib/trade-link";
import { explain, SERVER_LABELS, tradeLeagues as fetchTradeLeagues, openTradeMarket as openUrl } from "../../lib/desktop";
import type { GameServer } from "../../lib/types";
import type { AppState } from "./store";

export type RegexState = {
  /** 正则工具当前在做的物品。 */
  regexItem: RegexItem;
  /** 换界石、碑牌各自的条件，切换视图后保留。 */
  regexConditions: Record<RegexItem, RegexConditions>;
  /** 两个服各自的集市赛季表，读过一次后留在内存里。 */
  tradeLeagues: Partial<Record<GameServer, string[]>>;
  /** 两个服各自在集市里选的赛季；空串是没选过，用集市的最新赛季。 */
  tradeLeaguePick: Record<GameServer, string>;
  /** 打开集市时的交易方式。 */
  tradeStatus: TradeStatus;
};

export type RegexActions = {
  setRegexItem: (item: RegexItem) => void;
  patchRegex: (patch: Partial<RegexConditions>) => void;
  toggleRegexIncluded: (id: string) => void;
  toggleRegexExcluded: (id: string) => void;
  setRegexModBounds: (id: string, min?: number, max?: number) => void;
  setRegexMode: (mode: RegexConditions["mode"]) => void;
  addRegexGroup: () => void;
  removeRegexGroup: (id: string) => void;
  setRegexGroupType: (id: string, type: ModGroup["type"]) => void;
  setActiveRegexGroup: (id: string) => void;
  toggleRegexGroupMod: (id: string) => void;
  removeRegexGroupMod: (groupId: string, id: string) => void;
  setRegexGroupModBounds: (id: string, min?: number, max?: number) => void;
  resetRegex: () => void;
  /** 当前物品在当前服务器语言下的正则。 */
  regexResult: () => RegexResult;
  /** 把当前的正则复制到剪贴板；剪贴板不可用时提示手动复制。 */
  copyRegex: () => Promise<void>;
  /** 当前服务器的集市赛季表，读过一次后不再重读。 */
  loadTradeLeagues: () => Promise<string[]>;
  setTradeLeague: (league: string) => void;
  setTradeStatus: (status: TradeStatus) => void;
  /** 用当前的条件在系统默认的浏览器里打开集市；集市表达不了的条件在提示里列出。 */
  openTradeMarket: () => Promise<void>;
};

export type RegexSlice = RegexState & RegexActions;

const currentServer = (library: AppState["library"]): GameServer => library?.server ?? "international";

export const createRegexSlice: StateCreator<AppState, [], [], RegexSlice> = (set, get) => {
  // 改当前物品的条件。
  const change = (update: (conditions: RegexConditions) => RegexConditions) =>
    set((state) => ({ regexConditions: { ...state.regexConditions, [state.regexItem]: update(state.regexConditions[state.regexItem]) } }));
  return {
    regexItem: "waystone",
    regexConditions: { waystone: EMPTY_CONDITIONS, tablet: EMPTY_CONDITIONS },
    tradeLeagues: {},
    tradeLeaguePick: { international: "", tencent: "" },
    tradeStatus: "securable",

    setRegexItem: (regexItem) => set({ regexItem }),
    patchRegex: (patch) => change((conditions) => ({ ...conditions, ...patch })),
    toggleRegexIncluded: (id) => change((conditions) => toggleIncluded(conditions, id)),
    toggleRegexExcluded: (id) => change((conditions) => toggleExcluded(conditions, id)),
    setRegexModBounds: (id, min, max) => change((conditions) => setModBounds(conditions, id, min, max)),
    setRegexMode: (mode) => change((conditions) => setConditionMode(conditions, mode)),
    addRegexGroup: () => change(addGroup),
    removeRegexGroup: (id) => change((conditions) => removeGroup(conditions, id)),
    setRegexGroupType: (id, type) => change((conditions) => setGroupType(conditions, id, type)),
    setActiveRegexGroup: (id) => change((conditions) => setActiveGroup(conditions, id)),
    toggleRegexGroupMod: (id) => change((conditions) => toggleGroupMod(conditions, id)),
    removeRegexGroupMod: (groupId, id) => change((conditions) => removeGroupMod(conditions, groupId, id)),
    setRegexGroupModBounds: (id, min, max) => change((conditions) => setGroupModBounds(conditions, id, min, max)),
    resetRegex: () => change(() => EMPTY_CONDITIONS),

    regexResult: () => {
      const { regexItem, regexConditions, library } = get();
      return buildRegex(regexItem, regexLocale(library?.server), regexConditions[regexItem]);
    },
    copyRegex: async () => {
      const { text, tooLong } = get().regexResult();
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        toast.success(tooLong ? `正则已复制，超出游戏搜索框上限 ${STASH_SEARCH_LIMIT} 个字符` : "正则已复制");
      } catch {
        toast.error("复制失败，请在正则里手动选择复制");
      }
    },
    loadTradeLeagues: async () => {
      const server = currentServer(get().library);
      const cached = get().tradeLeagues[server];
      if (cached) return cached;
      const leagues = await fetchTradeLeagues(server);
      set((state) => ({ tradeLeagues: { ...state.tradeLeagues, [server]: leagues } }));
      return leagues;
    },
    setTradeLeague: (league) => set((state) => ({ tradeLeaguePick: { ...state.tradeLeaguePick, [currentServer(state.library)]: league } })),
    setTradeStatus: (tradeStatus) => set({ tradeStatus }),
    openTradeMarket: async () => {
      const { regexItem, regexConditions, library, tradeLeaguePick, tradeStatus, profile } = get();
      const server = currentServer(library);
      const { query, skipped } = buildTradeQuery(regexItem, server, regexConditions[regexItem], tradeStatus);
      try {
        // 集市的赛季表读不到时，国际服直接用选过的或编辑器里的赛季名（两边的名字一致）。
        const leagues = await get().loadTradeLeagues().catch((error: unknown) => {
          if (server !== "international") throw error;
          return null;
        });
        const league = leagues ? tradeLeague(leagues, tradeLeaguePick[server] || undefined) : tradeLeaguePick[server] || profile.league;
        await openUrl(tradeSearchUrl(server, league, query));
        const opened = `已在浏览器打开集市（${SERVER_LABELS[server]}，${league}）`;
        const names = skipped.map((condition) => condition.label[regexLocale(server)]);
        const notes: string[] = [];
        if (names.length) notes.push("未带上的条件：" + names.join("、"));
        if (!leagues) notes.push("集市的赛季表暂时读不到，按选过的赛季打开");
        if (notes.length) toast.info(`${opened}。${notes.join("；")}。`);
        else toast.success(opened + "。");
      } catch (error) {
        toast.error(`无法打开集市：${explain(error)}`);
      }
    },
  };
};
