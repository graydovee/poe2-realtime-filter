import type { StateCreator } from "zustand";
import { toast } from "sonner";

import {
  addGroup, buildRegex, EMPTY_CONDITIONS, removeGroup, removeGroupMod, setActiveGroup, setConditionMode, setGroupModBounds, setGroupType, setModBounds,
  STASH_SEARCH_LIMIT, toggleExcluded, toggleGroupMod, toggleIncluded, type ModGroup, type RegexConditions, type RegexResult,
} from "../../lib/stash-regex";
import { type RegexItem } from "../../lib/stash-regex-data";
import { restoreConditions, type SavedConditions } from "../../lib/saved-conditions";
import { buildTradeQuery, getSkippedConditionLabel, tradeLeague, tradeSearchUrl, type TradeStatus } from "../../lib/trade-link";
import {
  explain, openTradeMarket as openUrl, putSavedConditions as putSaved, removeSavedConditions as removeSaved, savedConditions as fetchSavedConditions,
  getServerLabel, tradeLeagues as fetchTradeLeagues,
} from "../../lib/desktop";
import type { GameServer } from "../../lib/types";
import { i18n } from "../i18n";
import { effectiveRegexLocale, type AppState } from "./store";

/** 常用条件的对话框：保存当前的条件、重命名、删除。 */
export type SavedDialog = { kind: "save" } | { kind: "rename"; id: string } | { kind: "remove"; id: string };

export type RegexState = {
  /** 地图碑牌工具当前在做的物品。 */
  regexItem: RegexItem;
  /** 换界石、碑牌各自的条件，切换视图后保留。 */
  regexConditions: Record<RegexItem, RegexConditions>;
  /** 两个服各自的集市赛季表，读过一次后留在内存里。 */
  tradeLeagues: Partial<Record<GameServer, string[]>>;
  /** 两个服各自在集市里选的赛季；空串是没选过，用集市的最新赛季。 */
  tradeLeaguePick: Record<GameServer, string>;
  /** 打开集市时的交易方式。 */
  tradeStatus: TradeStatus;
  /** 安装目录里保存的常用条件；还没读到时是 undefined。 */
  savedConditions: SavedConditions[] | undefined;
  savedDialog: SavedDialog | null;
  savedBusy: boolean;
  /** 常用条件没写成的原因，显示在对话框里。 */
  savedError: string;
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
  /** 读安装目录里保存的常用条件，读过一次后不再重读；返回是否读到。 */
  loadSavedConditions: () => Promise<boolean>;
  setSavedDialog: (dialog: SavedDialog | null) => void;
  /** 把当前物品的条件存成一条新的常用条件；`overwrite` 时替换同一物品下同名的那条。名字不合规时原因显示在对话框里。 */
  saveSavedConditions: (name: string, overwrite?: boolean) => Promise<void>;
  /** 复原一条常用条件：切到它的物品，换成它存的条件，正则跟着重新生成。 */
  applySavedConditions: (id: string) => void;
  renameSavedConditions: (id: string, name: string) => Promise<void>;
  /** 把一条常用条件换成当前物品的条件。 */
  updateSavedConditions: (id: string) => Promise<void>;
  removeSavedConditions: (id: string) => Promise<void>;
};

export type RegexSlice = RegexState & RegexActions;

const currentServer = (library: AppState["library"]): GameServer => library?.server ?? "international";

export const createRegexSlice: StateCreator<AppState, [], [], RegexSlice> = (set, get) => {
  // 改当前物品的条件。
  const change = (update: (conditions: RegexConditions) => RegexConditions) =>
    set((state) => ({ regexConditions: { ...state.regexConditions, [state.regexItem]: update(state.regexConditions[state.regexItem]) } }));
  // 常用条件写盘：统一的忙碌态；没写成时原因记下来给对话框显示，没有开着对话框就提示。
  const writeSaved = async (verb: "overwrite" | "save" | "update" | "delete", write: () => Promise<SavedConditions[]>) => {
    set({ savedBusy: true });
    try {
      const list = await write();
      set({ savedConditions: list });
      return list;
    } catch (error) {
      const message = explain(error);
      set({ savedError: message });
      if (!get().savedDialog) toast.error(i18n.t("regex.toast.savedFailed", { verb: i18n.t(`regex.verbs.${verb}`), error: message }));
      return undefined;
    } finally {
      set({ savedBusy: false });
    }
  };
  const savedById = (id: string) => get().savedConditions?.find((entry) => entry.id === id);
  return {
    regexItem: "waystone",
    regexConditions: { waystone: EMPTY_CONDITIONS, tablet: EMPTY_CONDITIONS },
    tradeLeagues: {},
    tradeLeaguePick: { international: "", tencent: "" },
    tradeStatus: "securable",
    savedConditions: undefined,
    savedDialog: null,
    savedBusy: false,
    savedError: "",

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
      return buildRegex(regexItem, effectiveRegexLocale(get()), regexConditions[regexItem]);
    },
    copyRegex: async () => {
      const { text, tooLong } = get().regexResult();
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        toast.success(tooLong ? i18n.t("regex.toast.copiedTooLong", { limit: STASH_SEARCH_LIMIT }) : i18n.t("regex.toast.copied"));
      } catch {
        toast.error(i18n.t("regex.toast.copyFailed"));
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
      const { query, skipped } = buildTradeQuery(regexItem, server, regexConditions[regexItem], tradeStatus, get().uiLocale);
      try {
        // 集市的赛季表读不到时，国际服直接用选过的或编辑器里的赛季名（两边的名字一致）。
        const leagues = await get().loadTradeLeagues().catch((error: unknown) => {
          if (server !== "international") throw error;
          return null;
        });
        const league = leagues ? tradeLeague(leagues, tradeLeaguePick[server] || undefined) : tradeLeaguePick[server] || profile.league;
        await openUrl(tradeSearchUrl(server, league, query));
        const uiLocale = get().uiLocale;
        const opened = i18n.t("regex.toast.tradeOpened", { server: getServerLabel(server, uiLocale), league });
        const names = skipped.map((condition) => getSkippedConditionLabel(condition, uiLocale));
        const notes: string[] = [];
        if (names.length) notes.push(i18n.t("regex.toast.tradeSkipped", { names: names.join(i18n.t("regex.toast.listJoiner")) }));
        if (!leagues) notes.push(i18n.t("regex.toast.tradeLeaguesFallback"));
        if (notes.length) toast.info(i18n.t("regex.toast.tradeOpenedWithNotes", { opened, notes: notes.join(i18n.t("regex.toast.noteJoiner")) }));
        else toast.success(i18n.t("regex.toast.tradeOpenedSimple", { opened }));
      } catch (error) {
        toast.error(i18n.t("regex.toast.tradeOpenFailed", { error: explain(error) }));
      }
    },

    loadSavedConditions: async () => {
      if (get().savedConditions) return true;
      try {
        set({ savedConditions: await fetchSavedConditions() });
        return true;
      } catch {
        return false;
      }
    },
    setSavedDialog: (savedDialog) => set({ savedDialog, savedError: "" }),
    saveSavedConditions: async (name, overwrite) => {
      const { regexItem, regexConditions } = get();
      const trimmed = name.trim();
      const sameName = get().savedConditions?.find((entry) => entry.item === regexItem && entry.name === trimmed);
      const list = await writeSaved(overwrite ? "overwrite" : "save", () =>
        putSaved({ id: overwrite ? sameName?.id : undefined, name: trimmed, item: regexItem, conditions: regexConditions[regexItem] }));
      if (!list) return;
      set({ savedDialog: null, savedError: "" });
      toast.success(i18n.t(overwrite ? "regex.toast.savedOverwritten" : "regex.toast.savedCreated", { name: trimmed }));
    },
    applySavedConditions: (id) => {
      const saved = savedById(id);
      if (!saved) return;
      const { conditions, dropped } = restoreConditions(saved.item, saved.conditions);
      set((state) => ({ regexItem: saved.item, regexConditions: { ...state.regexConditions, [saved.item]: conditions } }));
      toast.success(dropped ? i18n.t("regex.toast.appliedDropped", { name: saved.name, count: dropped }) : i18n.t("regex.toast.applied", { name: saved.name }));
    },
    renameSavedConditions: async (id, name) => {
      const saved = savedById(id);
      if (!saved) return;
      const list = await writeSaved("save", () => putSaved({ id, name, item: saved.item, conditions: saved.conditions }));
      if (!list) return;
      set({ savedDialog: null, savedError: "" });
      toast.success(i18n.t("regex.toast.renamed"));
    },
    updateSavedConditions: async (id) => {
      const { regexItem, regexConditions } = get();
      const saved = savedById(id);
      if (!saved || saved.item !== regexItem) return;
      const list = await writeSaved("update", () => putSaved({ id, name: saved.name, item: saved.item, conditions: regexConditions[regexItem] }));
      if (list) toast.success(i18n.t("regex.toast.updated", { name: saved.name }));
    },
    removeSavedConditions: async (id) => {
      const saved = savedById(id);
      const list = await writeSaved("delete", () => removeSaved(id));
      if (!list) return;
      set({ savedDialog: null, savedError: "" });
      toast.success(i18n.t("regex.toast.removed", { name: saved?.name ?? "" }));
    },
  };
};
