import { useMemo, useSyncExternalStore } from "react";
import type { StateCreator } from "zustand";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { ANNOUNCEMENTS, activeAnnouncements, nextDismissedIds, unreadAnnouncements } from "../../lib/announcements";
import { setDesktopLocale } from "../../lib/desktop";
import { DEFAULT_UI_LOCALE, uiLocaleToCatalogLocale, type UiLocale } from "../../lib/i18n/locale";
import type { Locale, MarketSnapshot } from "../../lib/types";
import { i18n, syncDocumentLocale } from "../i18n";
import { createAiSlice, type AiSlice } from "./ai";
import { FALLBACK_MARKET_SNAPSHOT } from "./catalog-view";
import { createEditorSlice, type EditorSlice } from "./editor";
import { createManagerSlice, type ManagerSlice } from "./manager";
import { createRegexSlice, type RegexSlice } from "./regex";
import type { View } from "./types";

type UiSlice = {
  view: View;
  setView: (view: View) => void;
  /** 检查器停靠在右侧时的展开状态，会记住。 */
  inspectorOpen: boolean;
  /** 检查器停靠时的宽度（像素）。 */
  inspectorWidth: number;
  /** 窗口较窄时检查器改为侧滑层；只在用户主动唤出时打开，不记忆。 */
  inspectorPeek: boolean;
  /** AI 助手停靠在右侧时的展开状态，会记住。 */
  aiOpen: boolean;
  /** AI 助手停靠时的宽度（像素）。 */
  aiWidth: number;
  /** 窗口较窄时 AI 助手改为侧滑层；只在用户主动唤出时打开，不记忆。 */
  aiPeek: boolean;
  setInspectorOpen: (open: boolean) => void;
  setInspectorPeek: (open: boolean) => void;
  toggleInspector: () => void;
  setInspectorWidth: (width: number) => void;
  setAiOpen: (open: boolean) => void;
  setAiPeek: (open: boolean) => void;
  setAiWidth: (width: number) => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  /** 规则列表里是否列出基础过滤器的规则，会记住。 */
  showBaseRules: boolean;
  setShowBaseRules: (open: boolean) => void;
  /** 持久化 UI 状态是否已完成本地恢复（不持久化）。 */
  uiHydrated: boolean;
  /** 界面语言（持久化到本地并同步到桌面端设置）。 */
  uiLocale: UiLocale;
  setUiLocale: (locale: UiLocale) => void;
  /** 地图碑牌工具的正则语言覆盖；为 null 时按当前服务器默认（腾讯服简中、国际服繁中）。 */
  regexLocaleOverride: Locale | null;
  setRegexLocaleOverride: (locale: Locale | null) => void;
  /** 已选择「忽略当前版本」的客户端版本号，会记住；发布更新版本时会自动重新提示。 */
  ignoredUpdateVersion: string | null;
  setIgnoredUpdateVersion: (version: string | null) => void;
  /** 已勾选「下次不再提示」的公告 ID 列表，会记住。 */
  dismissedAnnouncementIds: string[];
  /** 启动公告弹窗的开关、展示范围与当前条目 ID。 */
  announcementOpen: boolean;
  announcementMode: "startup" | "all";
  activeAnnouncementId: string | null;
  openAnnouncements: (mode?: "startup" | "all", id?: string) => void;
  closeAnnouncements: () => void;
  setActiveAnnouncementId: (id: string | null) => void;
  setAnnouncementDismissed: (id: string, dismissed: boolean) => void;
};

/** 窗口不窄于这个宽度时，右侧面板停靠在右侧；否则从侧边滑出。 */
export const INSPECTOR_DOCK_QUERY = "(min-width: 1180px)";
/** 窗口不窄于这个宽度时，检查器与 AI 助手可以同时停靠在右侧；更窄时两者互斥。 */
export const DUAL_RIGHT_DOCK_QUERY = "(min-width: 1440px)";

const createUiSlice: StateCreator<AppState, [], [], UiSlice> = (set, get) => ({
  view: "manager",
  setView: (view) => set({ view }),
  inspectorOpen: true,
  inspectorWidth: 320,
  inspectorPeek: false,
  aiOpen: false,
  aiWidth: 340,
  aiPeek: false,
  setInspectorOpen: (inspectorOpen) =>
    set((state) => ({
      inspectorOpen,
      // 只有一个停靠位或使用侧滑层时，展开检查器即收起 AI 助手。
      aiOpen: inspectorOpen && !dualRightDockNow() ? false : state.aiOpen,
      aiPeek: inspectorOpen && !dockedNow() ? false : state.aiPeek,
    })),
  setInspectorPeek: (inspectorPeek) =>
    set((state) => ({
      inspectorPeek,
      aiPeek: inspectorPeek ? false : state.aiPeek,
      aiOpen: inspectorPeek && !dualRightDockNow() ? false : state.aiOpen,
    })),
  toggleInspector: () => get().setInspectorOpen(!get().inspectorOpen),
  setInspectorWidth: (inspectorWidth) => set({ inspectorWidth }),
  setAiOpen: (aiOpen) =>
    set((state) => ({
      aiOpen,
      // 只有一个停靠位或使用侧滑层时，展开 AI 助手即收起检查器。
      inspectorOpen: aiOpen && !dualRightDockNow() ? false : state.inspectorOpen,
      inspectorPeek: aiOpen && !dockedNow() ? false : state.inspectorPeek,
    })),
  setAiPeek: (aiPeek) =>
    set((state) => ({
      aiPeek,
      inspectorPeek: aiPeek ? false : state.inspectorPeek,
      inspectorOpen: aiPeek && !dualRightDockNow() ? false : state.inspectorOpen,
    })),
  setAiWidth: (aiWidth) => set({ aiWidth }),
  paletteOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  showBaseRules: false,
  setShowBaseRules: (showBaseRules) => set({ showBaseRules }),
  uiHydrated: false,
  uiLocale: DEFAULT_UI_LOCALE,
  setUiLocale: (uiLocale) => {
    set({ uiLocale });
    void i18n.changeLanguage(uiLocale);
    syncDocumentLocale(uiLocale);
    void setDesktopLocale(uiLocale);
  },
  regexLocaleOverride: null,
  setRegexLocaleOverride: (regexLocaleOverride) => set({ regexLocaleOverride }),
  ignoredUpdateVersion: null,
  setIgnoredUpdateVersion: (ignoredUpdateVersion) => set({ ignoredUpdateVersion }),
  dismissedAnnouncementIds: [],
  announcementOpen: false,
  announcementMode: "startup",
  activeAnnouncementId: null,
  openAnnouncements: (mode = "all", id) => {
    const state = get();
    const list =
      mode === "startup"
        ? unreadAnnouncements(ANNOUNCEMENTS, state.dismissedAnnouncementIds)
        : activeAnnouncements(ANNOUNCEMENTS);
    if (!list.length) return;
    const picked = id && list.some((entry) => entry.id === id) ? id : list[0].id;
    set({ announcementOpen: true, announcementMode: mode, activeAnnouncementId: picked });
  },
  closeAnnouncements: () => set({ announcementOpen: false }),
  setActiveAnnouncementId: (activeAnnouncementId) => set({ activeAnnouncementId }),
  setAnnouncementDismissed: (id, dismissed) =>
    set((state) => ({
      dismissedAnnouncementIds: nextDismissedIds(state.dismissedAnnouncementIds, id, dismissed),
    })),
});

export type AppState = UiSlice & EditorSlice & ManagerSlice & RegexSlice & AiSlice;

export const useAppStore = create<AppState>()(
  persist(
    (...a) => ({
      ...createUiSlice(...a),
      ...createManagerSlice(...a),
      ...createEditorSlice(...a),
      ...createRegexSlice(...a),
      ...createAiSlice(...a),
    }),
    {
      name: "poe2-filter.ui",
      storage: createJSONStorage(() => localStorage),
      // 首屏服务端渲染与本地恢复可能不一致，挂载后再恢复；每次冷启动按屏幕宽度决定右侧两栏默认展开态，仅记忆拖过的宽度。
      skipHydration: true,
      partialize: (state) => ({
        inspectorWidth: state.inspectorWidth,
        aiWidth: state.aiWidth,
        showBaseRules: state.showBaseRules,
        uiLocale: state.uiLocale,
        regexLocaleOverride: state.regexLocaleOverride,
        ignoredUpdateVersion: state.ignoredUpdateVersion,
        dismissedAnnouncementIds: state.dismissedAnnouncementIds,
        tradeLeaguePick: state.tradeLeaguePick,
        tradeStatus: state.tradeStatus,
      }),
    },
  ),
);

const subscribeMedia = (query: string) => (onChange: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

const subscribeDocked = subscribeMedia(INSPECTOR_DOCK_QUERY);
const subscribeDual = subscribeMedia(DUAL_RIGHT_DOCK_QUERY);

/** 窗口足够宽时，检查器停靠在右侧；否则从侧边滑出。 */
export function useDockedInspector(): boolean {
  return useSyncExternalStore(subscribeDocked, () => window.matchMedia(INSPECTOR_DOCK_QUERY).matches, () => true);
}

/** 窗口足够宽时，检查器与 AI 助手可以同时停靠在右侧。 */
export function useDualRightDock(): boolean {
  return useSyncExternalStore(subscribeDual, () => window.matchMedia(DUAL_RIGHT_DOCK_QUERY).matches, () => false);
}

const dockedNow = () => typeof window !== "undefined" && window.matchMedia(INSPECTOR_DOCK_QUERY).matches;
const dualRightDockNow = () => typeof window !== "undefined" && window.matchMedia(DUAL_RIGHT_DOCK_QUERY).matches;

/** 检查器在当前窗口形态下是否显示。 */
export function inspectorShownForViewport() {
  const state = useAppStore.getState();
  return dockedNow() ? state.inspectorOpen : state.inspectorPeek;
}

/** 按当前窗口形态切换检查器：停靠时切换展开状态，侧滑时切换唤出状态。 */
export function toggleInspectorForViewport() {
  const state = useAppStore.getState();
  if (dockedNow()) state.setInspectorOpen(!state.inspectorOpen);
  else state.setInspectorPeek(!state.inspectorPeek);
}

/** 选中方案后让检查器可见：停靠时展开，窄窗口时唤出侧滑层。 */
export function revealInspector() {
  if (!inspectorShownForViewport()) toggleInspectorForViewport();
}

/** AI 助手在当前窗口形态下是否显示（1180–1439px 若两栏同时记录为开，优先保留检查器，AI 助手自动让位）。 */
export function aiShownForViewport() {
  const state = useAppStore.getState();
  if (!dockedNow()) return state.aiPeek;
  return state.aiOpen && (dualRightDockNow() || !state.inspectorOpen);
}

/** 按当前窗口形态切换 AI 助手：停靠时切换展开状态，侧滑时切换唤出状态。 */
export function toggleAiForViewport() {
  const state = useAppStore.getState();
  if (dockedNow()) state.setAiOpen(!aiShownForViewport());
  else state.setAiPeek(!state.aiPeek);
}

/** 展开 AI 助手，并确保它在当前窗口形态下可见。 */
export function openAiAssistant() {
  if (!aiShownForViewport()) toggleAiForViewport();
}

/** 地图碑牌工具实际生效的正则语言：有手动覆盖时用覆盖值，否则跟随界面语言。 */
export function effectiveRegexLocale(state: Pick<AppState, "regexLocaleOverride" | "uiLocale">): Locale {
  return state.regexLocaleOverride ?? uiLocaleToCatalogLocale(state.uiLocale);
}

/** 与当前服务器、赛季匹配且未过期的行情；否则是带当前赛季名的回退数据。 */
export function useEditorMarket(): { matching: boolean; selected: MarketSnapshot } {
  const league = useAppStore((state) => state.profile.league);
  const server = useAppStore((state) => state.profile.server) ?? "international";
  const market = useAppStore((state) => state.market);
  return useMemo(() => {
    const matching = (market.server ?? "international") === server && market.league === league;
    const selected =
      matching && Date.parse(market.expiresAt) >= Date.now() ? market : { ...FALLBACK_MARKET_SNAPSHOT, league };
    return { matching, selected };
  }, [league, server, market]);
}
