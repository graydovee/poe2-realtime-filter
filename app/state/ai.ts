import type { StateCreator } from "zustand";
import { toast } from "sonner";

import type { AiConfigView, AiDataChange, AiEvent, AiModelOption, AiSession, AiSessionSummary, AiToolTrace, AiUiContext } from "../../lib/ai";
import {
  aiApproveTool as approveTool, aiCancelRun as cancelRun, aiConfigGet as fetchConfig, aiConfigSave as patchConfig,
  aiListModels as fetchModels, aiSessionCreate as createSession, aiSessionDelete as deleteSession, aiSessionGet as getSession,
  aiSessionsList as listSessions, aiSendMessage as sendMessage, aiTestConnection as testConnection, aiTestWebSearch as testWebSearch, explain,
} from "../../lib/desktop";
import { normalizeProfile } from "../../lib/profile";
import { i18n } from "../i18n";
import type { AppState } from "./store";

export type AiState = {
  /** 后端的脱敏配置；还没读到时是 undefined。 */
  aiConfig: AiConfigView | undefined;
  aiSessions: AiSessionSummary[] | undefined;
  /** 当前打开的对话；为空时下一条消息自动新建对话。 */
  aiSession: AiSession | null;
  /** 正在运行的轮次 id；没有运行时为 null。 */
  aiRunId: string | null;
  /** 本轮运行开始的时间戳（毫秒），用于实时展示耗时。 */
  aiRunStartedAt: number | null;
  /** 正在流式输出的助手消息 id，和 `aiSession.messages` 里的占位消息对应。 */
  aiStreamingMessageId: string | null;
  aiStreamingText: string;
  aiStreamingReasoning: string;
  /** 运行中各工具调用的最新状态，按 callId。 */
  aiTraces: Record<string, AiToolTrace>;
  /** 等待用户批准的高风险调用；一次只有一个。 */
  aiApproval: { runId: string; callId: string; name: string; title: string; detail: string; arguments: Record<string, unknown> } | null;
  aiBusy: boolean;
  aiError: string;
  aiSettingsOpen: boolean;
  aiConfigSaving: boolean;
  aiModels: AiModelOption[];
  aiModelsLoading: boolean;
  aiModelsError: string;
  aiConnectionTesting: boolean;
  aiConnectionResult: string | null;
  aiWebTesting: boolean;
  aiWebTestResult: string | null;
  /** 输入框草稿，切换对话时保留。 */
  aiDraft: string;
};

export type AiActions = {
  loadAiConfig: () => Promise<void>;
  loadAiModels: (baseUrl?: string, apiKey?: string) => Promise<AiModelOption[] | null>;
  loadAiSessions: () => Promise<void>;
  selectAiSession: (id: string | null) => void;
  newAiSession: () => Promise<void>;
  removeAiSession: (id: string) => Promise<void>;
  saveAiConfig: (patch: Parameters<typeof patchConfig>[0]) => Promise<boolean>;
  testAiConnection: (baseUrl?: string, apiKey?: string, model?: string) => Promise<string | null>;
  testAiWebSearch: (webApiBaseUrl?: string, webApiKey?: string, fallbackBaseUrl?: string, fallbackApiKey?: string) => Promise<string | null>;
  setAiDraft: (text: string) => void;
  setAiSettingsOpen: (open: boolean) => void;
  /** 发送一条消息，附带当前界面上下文，启动一轮运行。 */
  sendAiMessage: (text: string) => Promise<void>;
  /** 处理后端推送的 `ai-event`。 */
  applyAiEvent: (event: AiEvent) => void;
  /** 处理工具写操作完成后的 `ai-data-changed`。 */
  applyAiDataChange: (change: AiDataChange) => void;
  approveAiTool: (approved: boolean) => Promise<void>;
  stopAiRun: () => Promise<void>;
  /** 把 `aiSessions` 里对应的条目标题和时间更新。 */
  syncAiSessionSummary: (session: AiSession) => void;
};

export type AiSlice = AiState & AiActions;

/** 收集当前界面上下文：让助手知道用户在看什么，并保护编辑器里未保存的草稿。 */
export function collectUiContext(state: AppState): AiUiContext {
  const context: AiUiContext = { view: state.view };
  if (state.view === "editor") {
    context.activeSchemeId = state.schemeId ?? undefined;
    context.activeSchemeName = state.schemeName || undefined;
    context.activeSchemeDirty = state.dirty;
    context.activeRuleId = state.activeRuleId ?? undefined;
    context.draftProfile = state.profile;
  } else if (state.view === "manager" && state.selectedSchemeId) {
    const scheme = state.library?.schemes.find((entry) => entry.id === state.selectedSchemeId);
    context.activeSchemeId = state.selectedSchemeId;
    context.activeSchemeName = scheme?.name;
    context.activeSchemeDirty = false;
  }
  if (state.view === "regex") {
    context.regexItem = state.regexItem;
    context.regexConditions = state.regexConditions[state.regexItem];
  }
  return context;
}

export const createAiSlice: StateCreator<AppState, [], [], AiSlice> = (set, get) => {
  const syncSummary = (session: AiSession) => {
    set((state) => {
      const summary: AiSessionSummary = { id: session.id, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt, messageCount: session.messages.length };
      const rest = (state.aiSessions ?? []).filter((entry) => entry.id !== session.id);
      return { aiSessions: [summary, ...rest] };
    });
  };
  return {
    aiConfig: undefined,
    aiSessions: undefined,
    aiSession: null,
    aiRunId: null,
    aiRunStartedAt: null,
    aiStreamingMessageId: null,
    aiStreamingText: "",
    aiStreamingReasoning: "",
    aiTraces: {},
    aiApproval: null,
    aiBusy: false,
    aiError: "",
    aiSettingsOpen: false,
    aiConfigSaving: false,
    aiModels: [],
    aiModelsLoading: false,
    aiModelsError: "",
    aiConnectionTesting: false,
    aiConnectionResult: null,
    aiWebTesting: false,
    aiWebTestResult: null,
    aiDraft: "",

    loadAiConfig: async () => {
      try {
        set({ aiConfig: await fetchConfig() });
      } catch (error) {
        set({ aiError: explain(error) });
      }
    },
    loadAiModels: async (baseUrl, apiKey) => {
      set({ aiModelsLoading: true, aiModelsError: "" });
      try {
        const models = await fetchModels(baseUrl, apiKey);
        set({ aiModels: models, aiModelsLoading: false });
        return models;
      } catch (error) {
        set({ aiModelsLoading: false, aiModelsError: explain(error) });
        return null;
      }
    },
    loadAiSessions: async () => {
      try {
        set({ aiSessions: await listSessions() });
      } catch (error) {
        set({ aiError: explain(error) });
      }
    },
    selectAiSession: async (id) => {
      if (id === null) {
        set({ aiSession: null });
        return;
      }
      const cached = get().aiSession;
      if (cached?.id === id) return;
      try {
        set({ aiSession: await getSession(id), aiStreamingText: "", aiStreamingReasoning: "", aiTraces: {}, aiApproval: null });
      } catch (error) {
        toast.error(i18n.t("ai.toast.openSessionFailed", { error: explain(error) }));
      }
    },
    newAiSession: async () => {
      try {
        const session = await createSession();
        syncSummary(session);
        set({ aiSession: session, aiStreamingText: "", aiStreamingReasoning: "", aiTraces: {}, aiApproval: null });
      } catch (error) {
        toast.error(i18n.t("ai.toast.createSessionFailed", { error: explain(error) }));
      }
    },
    removeAiSession: async (id) => {
      try {
        await deleteSession(id);
        set((state) => ({
          aiSessions: (state.aiSessions ?? []).filter((entry) => entry.id !== id),
          aiSession: state.aiSession?.id === id ? null : state.aiSession,
        }));
        if (get().aiSession === null) toast.success(i18n.t("ai.toast.sessionDeleted"));
      } catch (error) {
        toast.error(i18n.t("ai.toast.deleteSessionFailed", { error: explain(error) }));
      }
    },
    saveAiConfig: async (patch) => {
      set({ aiConfigSaving: true, aiError: "" });
      try {
        const config = await patchConfig(patch);
        set({ aiConfig: config, aiConfigSaving: false });
        return true;
      } catch (error) {
        set({ aiError: explain(error), aiConfigSaving: false });
        return false;
      }
    },
    testAiConnection: async (baseUrl, apiKey, model) => {
      set({ aiConnectionTesting: true, aiConnectionResult: null });
      try {
        const result = await testConnection(baseUrl, apiKey, model);
        set({ aiConnectionTesting: false, aiConnectionResult: result });
        return result;
      } catch (error) {
        const message = explain(error);
        set({ aiConnectionTesting: false, aiConnectionResult: message });
        return null;
      }
    },
    testAiWebSearch: async (webApiBaseUrl, webApiKey, fallbackBaseUrl, fallbackApiKey) => {
      set({ aiWebTesting: true, aiWebTestResult: null });
      try {
        const result = await testWebSearch(webApiBaseUrl, webApiKey, fallbackBaseUrl, fallbackApiKey);
        set({ aiWebTesting: false, aiWebTestResult: result });
        return result;
      } catch (error) {
        const message = explain(error);
        set({ aiWebTesting: false, aiWebTestResult: message });
        return null;
      }
    },
    setAiDraft: (aiDraft) => set({ aiDraft }),
    setAiSettingsOpen: (aiSettingsOpen) => set({ aiSettingsOpen, aiConnectionResult: null, aiWebTestResult: null }),

    sendAiMessage: async (text) => {
      const trimmed = text.trim();
      if (!trimmed || get().aiBusy) return;
      set({ aiBusy: true, aiError: "", aiDraft: "", aiRunStartedAt: Date.now(), aiStreamingText: "", aiStreamingReasoning: "", aiTraces: {}, aiApproval: null });
      try {
        const { runId, session } = await sendMessage(get().aiSession?.id, trimmed, collectUiContext(get()));
        // 后端已把用户消息写入会话；先本地同步，随后由事件流驱动助手回复。
        set({ aiRunId: runId, aiSession: session });
        syncSummary(session);
      } catch (error) {
        const message = explain(error);
        set({ aiBusy: false, aiRunStartedAt: null, aiError: message, aiDraft: trimmed });
        toast.error(i18n.t("ai.toast.sendFailed", { error: message }));
      }
    },

    applyAiEvent: (event) => {
      const current = get();
      if (event.sessionId !== current.aiSession?.id) {
        // 事件属于另一个对话（例如用户已切换），只同步会话列表。
        if (event.kind === "run_finished" || event.kind === "run_error") syncSummary(event.session);
        return;
      }
      switch (event.kind) {
        case "run_started":
          set({
            aiRunId: event.runId,
            aiRunStartedAt: current.aiRunStartedAt ?? Date.now(),
            aiStreamingMessageId: event.messageId,
            aiStreamingText: "",
            aiStreamingReasoning: "",
            aiTraces: {},
            aiApproval: null,
          });
          break;
        case "text_delta":
          set({ aiStreamingText: current.aiStreamingText + event.delta });
          break;
        case "reasoning_delta":
          set({ aiStreamingReasoning: current.aiStreamingReasoning + event.delta });
          break;
        case "tool_updated":
          set({ aiTraces: { ...current.aiTraces, [event.trace.callId]: event.trace } });
          break;
        case "approval_required":
          set({
            aiTraces: {
              ...current.aiTraces,
              [event.callId]: {
                callId: event.callId, name: event.name, title: event.title, detail: event.detail, arguments: event.arguments,
                output: null, status: "awaiting_approval", highRisk: true,
              },
            },
            aiApproval: { runId: event.runId, callId: event.callId, name: event.name, title: event.title, detail: event.detail, arguments: event.arguments },
          });
          break;
        case "run_finished":
          set({
            aiSession: event.session,
            aiBusy: false,
            aiRunId: null,
            aiRunStartedAt: null,
            aiStreamingMessageId: null,
            aiStreamingText: "",
            aiStreamingReasoning: "",
            aiTraces: {},
            aiApproval: null,
          });
          syncSummary(event.session);
          break;
        case "run_error":
          set({
            aiSession: event.session,
            aiBusy: false,
            aiRunId: null,
            aiRunStartedAt: null,
            aiStreamingMessageId: null,
            aiStreamingText: "",
            aiStreamingReasoning: "",
            aiTraces: {},
            aiApproval: null,
            aiError: event.error,
          });
          syncSummary(event.session);
          const isStopped = event.code === "stopped" || event.error === "已停止生成";
          toast.error(isStopped ? i18n.t("ai.toast.stopped") : i18n.t("ai.toast.runError", { error: event.error }));
          break;
      }
    },

    applyAiDataChange: (change) => {
      const state = get();
      if (change.kind === "library") {
        void state.reloadLibrary();
        if (state.view === "editor" && state.schemeId && change.schemeId === state.schemeId && !state.dirty) {
          const scheme = state.library?.schemes.find((entry) => entry.id === state.schemeId);
          if (scheme) state.openDraft(scheme, scheme.profile.server ?? "international");
        }
      } else if (change.kind === "editor-draft") {
        const nextProfile = normalizeProfile(change.profile);
        const keepActive = nextProfile.rules.some((rule) => rule.id === state.activeRuleId)
          ? state.activeRuleId
          : (nextProfile.rules[0]?.id ?? null);
        set({ profile: nextProfile, dirty: true, activeRuleId: keepActive, generated: null });
        toast.success(i18n.t("ai.toast.draftUpdated"));
      } else if (change.kind === "saved-conditions") {
        set({ savedConditions: undefined });
        void state.loadSavedConditions();
      } else if (change.kind === "regex-apply") {
        state.setRegexItem(change.item);
        set((current) => ({ regexConditions: { ...current.regexConditions, [change.item]: { ...current.regexConditions[change.item], ...change.conditions } as typeof current.regexConditions[typeof change.item] } }));
        state.setView("regex");
        toast.success(
          i18n.t("ai.toast.regexApplied", {
            item: change.item === "tablet" ? i18n.t("ai.toast.itemTablet") : i18n.t("ai.toast.itemWaystone"),
          }),
        );
      }
    },

    approveAiTool: async (approved) => {
      const approval = get().aiApproval;
      if (!approval) return;
      set({ aiApproval: null });
      try {
        await approveTool(approval.runId, approval.callId, approved);
      } catch (error) {
        toast.error(explain(error));
      }
    },
    stopAiRun: async () => {
      const runId = get().aiRunId;
      if (!runId) return;
      try {
        await cancelRun(runId);
      } catch (error) {
        toast.error(explain(error));
      }
    },
    syncAiSessionSummary: syncSummary,
  };
};
