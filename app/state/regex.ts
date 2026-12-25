import type { StateCreator } from "zustand";
import { toast } from "sonner";

import {
  explain,
  fetchRegexBootstrap,
  getServerLabel,
  mutateRegexRemote,
  openTradeMarket as openUrl,
  putSavedConditions as putSaved,
  removeSavedConditions as removeSaved,
  savedConditions as fetchSavedConditions,
  tradeLeagues as fetchTradeLeagues,
} from "../../lib/desktop";
import type { GameServer } from "../../lib/types";
import { i18n } from "../i18n";
import {
  EMPTY_REGEX_CONDITIONS,
  EMPTY_REGEX_RESULT,
  STASH_SEARCH_LIMIT,
  pickTradeLeague,
  type ModGroup,
  type RegexBootstrapData,
  type RegexConditions,
  type RegexItem,
  type RegexMutateResponse,
  type RegexResult,
  type SavedConditions,
  type TradeStatus,
} from "./regex-types";
import { effectiveRegexLocale, type AppState } from "./store";

/** 常用条件的对话框：保存当前的条件、重命名、删除。 */
export type SavedDialog = { kind: "save" } | { kind: "rename"; id: string } | { kind: "remove"; id: string };

let regexEvalSeq = 0;

export type RegexState = {
  /** 地图碑牌工具当前在做的物品。 */
  regexItem: RegexItem;
  /** 换界石、碑牌各自的条件，切换视图后保留。 */
  regexConditions: Record<RegexItem, RegexConditions>;
  /** 后端下发的地图碑牌只读词缀表与固定属性元数据。 */
  regexBootstrap: RegexBootstrapData | null;
  /** 后端最新计算出的正则与条件非空状态。 */
  regexResults: Record<RegexItem, RegexResult & { hasConditions: boolean }>;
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
  loadRegexBootstrap: () => Promise<void>;
  refreshRegexResult: () => Promise<void>;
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
  const dispatchOp = async (
    op: Record<string, unknown>,
    targetItem?: RegexItem,
  ): Promise<RegexMutateResponse | undefined> => {
    const state = get();
    const item = targetItem ?? state.regexItem;
    const seq = ++regexEvalSeq;
    try {
      const response = (await mutateRegexRemote({
        item,
        server: currentServer(state.library),
        locale: effectiveRegexLocale(state),
        conditions: state.regexConditions[item],
        op,
        status: state.tradeStatus,
      })) as RegexMutateResponse;
      if (seq !== regexEvalSeq) return response;
      set((prev) => ({
        regexItem: item,
        regexConditions: { ...prev.regexConditions, [item]: response.conditions },
        regexResults: {
          ...prev.regexResults,
          [item]: {
            text: response.regex.text,
            length: response.regex.length,
            tooLong: response.regex.tooLong,
            hasConditions: response.hasConditions,
          },
        },
      }));
      return response;
    } catch {
      return undefined;
    }
  };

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
    regexConditions: { waystone: EMPTY_REGEX_CONDITIONS, tablet: EMPTY_REGEX_CONDITIONS },
    regexBootstrap: null,
    regexResults: { waystone: EMPTY_REGEX_RESULT, tablet: EMPTY_REGEX_RESULT },
    tradeLeagues: {},
    tradeLeaguePick: { international: "", tencent: "" },
    tradeStatus: "securable",
    savedConditions: undefined,
    savedDialog: null,
    savedBusy: false,
    savedError: "",

    loadRegexBootstrap: async () => {
      const locale = effectiveRegexLocale(get());
      try {
        const data = (await fetchRegexBootstrap(locale)) as RegexBootstrapData;
        set({ regexBootstrap: data });
      } catch {
        // 离线或尚未初始化时保持空态，下次进入重试。
      }
    },
    refreshRegexResult: async () => {
      await dispatchOp({ kind: "evaluate" });
    },
    setRegexItem: (regexItem) => {
      set({ regexItem });
      void dispatchOp({ kind: "evaluate" }, regexItem);
    },
    patchRegex: (patch) => {
      void dispatchOp({ kind: "patch", patch });
    },
    toggleRegexIncluded: (id) => {
      void dispatchOp({ kind: "toggleIncluded", id });
    },
    toggleRegexExcluded: (id) => {
      void dispatchOp({ kind: "toggleExcluded", id });
    },
    setRegexModBounds: (id, min, max) => {
      void dispatchOp({ kind: "setModBounds", id, min, max });
    },
    setRegexMode: (mode) => {
      void dispatchOp({ kind: "setMode", mode });
    },
    addRegexGroup: () => {
      void dispatchOp({ kind: "addGroup" });
    },
    removeRegexGroup: (id) => {
      void dispatchOp({ kind: "removeGroup", id });
    },
    setRegexGroupType: (id, groupType) => {
      void dispatchOp({ kind: "setGroupType", id, groupType });
    },
    setActiveRegexGroup: (id) => {
      void dispatchOp({ kind: "setActiveGroup", id });
    },
    toggleRegexGroupMod: (id) => {
      void dispatchOp({ kind: "toggleGroupMod", id });
    },
    removeRegexGroupMod: (groupId, id) => {
      void dispatchOp({ kind: "removeGroupMod", groupId, id });
    },
    setRegexGroupModBounds: (id, min, max) => {
      void dispatchOp({ kind: "setGroupModBounds", id, min, max });
    },
    resetRegex: () => {
      void dispatchOp({ kind: "reset" });
    },

    regexResult: () => {
      const { regexItem, regexResults } = get();
      return regexResults[regexItem] ?? EMPTY_REGEX_RESULT;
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
      const state = get();
      const { regexItem, regexConditions, library, tradeLeaguePick, tradeStatus, profile } = state;
      const server = currentServer(library);
      try {
        const leagues = await get().loadTradeLeagues().catch((error: unknown) => {
          if (server !== "international") throw error;
          return null;
        });
        const league = leagues ? pickTradeLeague(leagues, tradeLeaguePick[server] || undefined) : tradeLeaguePick[server] || profile.league;
        const response = (await mutateRegexRemote({
          item: regexItem,
          server,
          locale: effectiveRegexLocale(state),
          conditions: regexConditions[regexItem],
          op: { kind: "evaluate" },
          status: tradeStatus,
          league,
        })) as RegexMutateResponse;
        if (!response.trade.url) throw new Error(i18n.t("regex.toast.tradeOpenFailed", { error: "empty url" }));
        await openUrl(response.trade.url);
        const uiLocale = get().uiLocale;
        const opened = i18n.t("regex.toast.tradeOpened", { server: getServerLabel(server, uiLocale), league });
        const notes: string[] = [];
        if (response.trade.skipped.length) {
          notes.push(i18n.t("regex.toast.tradeSkipped", { names: response.trade.skipped.join(i18n.t("regex.toast.listJoiner")) }));
        }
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
      void dispatchOp({ kind: "restore", stored: saved.conditions }, saved.item).then((response) => {
        if (!response) return;
        const dropped = response.dropped;
        toast.success(dropped ? i18n.t("regex.toast.appliedDropped", { name: saved.name, count: dropped }) : i18n.t("regex.toast.applied", { name: saved.name }));
      });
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
