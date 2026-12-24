"use client";

import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

import type { AiDataChange, AiEvent } from "../../lib/ai";
import { ANNOUNCEMENTS, unreadAnnouncements } from "../../lib/announcements";
import { isDesktop, isTauri, mockEnabled, setDesktopLocale } from "../../lib/desktop";
import { DEFAULT_UI_LOCALE, isUiLocale } from "../../lib/i18n/locale";
import { i18n, syncDocumentLocale } from "../i18n";
import { useAppStore } from "./store";

/** 订阅后端事件并解包 Tauri Event 的 payload；浏览器预览没有 Tauri 运行时，不订阅。 */
function subscribe(event: string, handler: (payload: unknown) => void) {
  if (!isTauri()) return () => {};
  const listener = listen(event, (ev) => handler(ev.payload));
  return () => void listener.then((unlisten) => unlisten()).catch(() => {});
}

/** 演示模式（?mock=1）下改订 mock-bridge 发出的同名事件。 */
function subscribeMock(event: string, handler: (payload: unknown) => void) {
  if (!mockEnabled()) return () => {};
  let unlisten: (() => void) | undefined;
  let disposed = false;
  void import("../dev/mock-events").then(({ subscribeMockEvent }) => {
    if (disposed) return;
    unlisten = subscribeMockEvent(event, handler);
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/**
 * 把后端事件接到 store：
 * - 进入过滤器方案时读取它的方案数据；
 * - 进入编辑器后按服务器读取赛季列表、按赛季读取行情；
 * - 更换基础过滤器后重新读取它的特效样式；
 * - `local-refresh` 到达时刷新当前视图依赖的数据；
 * - `ai-event` 驱动 AI 助手的流式回复、工具状态和审批；`ai-data-changed` 让界面跟上工具的写操作。
 */
export function useAppBridge() {
  const view = useAppStore((state) => state.view);
  const base = useAppStore((state) => state.profile.baseFilter);
  const baseRevision = useAppStore((state) => state.baseRevision);
  const server = useAppStore((state) => state.profile.server) ?? "international";
  const libraryServer = useAppStore((state) => state.library?.server);
  const libraryLocale = useAppStore((state) => state.library?.locale ?? state.library?.settings.locale);
  const hasLibrary = useAppStore((state) => Boolean(state.library));
  const uiHydrated = useAppStore((state) => state.uiHydrated);
  const league = useAppStore((state) => state.profile.league);
  const localeSyncedRef = useRef(false);

  useEffect(() => {
    void Promise.resolve(useAppStore.persist.rehydrate()).then(() => {
      // 启动默认只打开检查器，AI 助手默认收起，按需通过顶栏按钮或 Ctrl+Shift+A 展开。
      const persistedLocale = useAppStore.getState().uiLocale;
      const locale = isUiLocale(persistedLocale) ? persistedLocale : DEFAULT_UI_LOCALE;
      useAppStore.setState({ inspectorOpen: true, aiOpen: false, uiHydrated: true, uiLocale: locale });
      void i18n.changeLanguage(locale);
      syncDocumentLocale(locale);
      // 恢复持久化状态后再检查未读公告，避免冷启动时读取本地记录前闪烁弹窗。
      const state = useAppStore.getState();
      if (unreadAnnouncements(ANNOUNCEMENTS, state.dismissedAnnouncementIds).length > 0) {
        state.openAnnouncements("startup");
      }
    });
  }, []);

  useEffect(() => {
    if (!uiHydrated || !hasLibrary || localeSyncedRef.current) return;
    localeSyncedRef.current = true;
    const current = useAppStore.getState().uiLocale;
    if (isUiLocale(libraryLocale)) {
      if (libraryLocale !== current) {
        useAppStore.setState({ uiLocale: libraryLocale });
        void i18n.changeLanguage(libraryLocale);
        syncDocumentLocale(libraryLocale);
      }
    } else {
      void setDesktopLocale(current);
    }
  }, [uiHydrated, hasLibrary, libraryLocale]);

  useEffect(() => {
    void useAppStore.getState().loadBaseInspection();
  }, [view, base, baseRevision]);

  useEffect(() => {
    if (!isDesktop() || view !== "manager") return;
    void useAppStore.getState().reloadLibrary();
    return subscribe("local-refresh", () => {
      const state = useAppStore.getState();
      void state.reloadLibrary();
      if (state.library?.server) void state.loadCatalog(state.library.server).catch(() => {});
      state.patchManager({ refreshTick: state.refreshTick + 1 });
    });
  }, [view]);

  useEffect(() => {
    if (!isDesktop() || view !== "manager" || !libraryServer) return;
    void useAppStore.getState().loadCatalog(libraryServer).catch(() => {});
  }, [view, libraryServer]);

  useEffect(() => {
    if (!isDesktop() || view !== "editor") return;
    const load = () => {
      void useAppStore.getState().loadCatalog(server).catch(() => {});
      void useAppStore.getState().loadMarket(server, league).catch(() => {});
    };
    load();
    return subscribe("local-refresh", load);
  }, [view, server, league]);

  // AI 助手的事件与界面所在视图无关，挂载后一直订阅。
  useEffect(() => {
    if (!isDesktop()) return;
    const state = useAppStore.getState();
    void state.loadAiConfig();
    void state.loadAiSessions();
    const viaMock = !isTauri();
    const onEvent = (payload: unknown) => useAppStore.getState().applyAiEvent(payload as AiEvent);
    const onChange = (payload: unknown) => useAppStore.getState().applyAiDataChange(payload as AiDataChange);
    const offEvents = viaMock ? subscribeMock("ai-event", onEvent) : subscribe("ai-event", onEvent);
    const offChanges = viaMock ? subscribeMock("ai-data-changed", onChange) : subscribe("ai-data-changed", onChange);
    return () => {
      offEvents();
      offChanges();
    };
  }, []);
}
