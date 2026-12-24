import { AI_LABELS_BY_LOCALE, pickLocale } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import type { RegexConditions } from "./stash-regex";
import type { RegexItem } from "./stash-regex-data";
import type { FilterProfile, GameServer } from "./types";

/** AI 助手执行操作时的确认策略。 */
export type ApprovalMode = "tiered" | "full";

export type ModelInputType = "text" | "image" | "video" | "pdf";

export type ModelCapabilities = {
  structuredOutput: boolean;
  nativeWebSearch: boolean;
  midConversationSystem: boolean;
};

/** 已配置的一条模型元数据（在设置页管理，在输入框下方快捷切换）。 */
export type ConfiguredModel = {
  id: string;
  name: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  inputTypes: ModelInputType[];
  capabilities: ModelCapabilities;
  /** 从低到高排列的推理等级。 */
  reasoningLevels: string[];
  /** 推理等级到请求 `reasoning` 字段的自定义 JSON 映射。 */
  reasoningParamMap: Record<string, unknown>;
};

/** 界面提交的配置更新；没写的字段保持不变。 */
export type AiConfigPatch = {
  baseUrl?: string;
  model?: string;
  reasoningEffort?: string;
  models?: ConfiguredModel[];
  apiKey?: string;
  clearApiKey?: boolean;
  approvalMode?: ApprovalMode;
  webSearchEnabled?: boolean;
  webApiBaseUrl?: string;
  webApiKey?: string;
  clearWebApiKey?: boolean;
};

/** 后端返回的脱敏配置，不含明文密钥；附带默认运行的内置 MCP 地址供只读展示与复制。 */
export type AiConfigView = {
  baseUrl: string;
  model: string;
  /** 空串表示使用模型服务端默认思考等级。 */
  reasoningEffort: string;
  models: ConfiguredModel[];
  hasApiKey: boolean;
  apiKeyMask: string;
  /** 本地保存的密钥无法解密（换过 Windows 账户或文件损坏），需要重新填写。 */
  keyDecryptError: boolean;
  approvalMode: ApprovalMode;
  mcpUrl: string | null;
  webSearchEnabled: boolean;
  webApiBaseUrl: string;
  hasWebApiKey: boolean;
  webApiKeyMask: string;
  webKeyDecryptError: boolean;
};

/** 从 `/models` 接口拉取的模型元数据条目。 */
export type AiModelOption = {
  id: string;
  name: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  inputTypes?: ModelInputType[];
  nativeWebSearch?: boolean;
  midConversationSystem?: boolean;
  reasoningLevels?: string[];
  defaultReasoning?: string | null;
};

export const MODEL_INPUT_LABELS: Record<ModelInputType, string> = {
  text: "文本",
  image: "图片",
  video: "视频",
  pdf: "PDF",
};

export const REASONING_EFFORT_LABELS: Record<string, string> = {
  default: "默认",
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
};

export const STANDARD_REASONING_LEVELS = ["none", "low", "medium", "high", "max"] as const;

export function getModelInputLabel(input: ModelInputType, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  return pickLocale(AI_LABELS_BY_LOCALE.modelInput, locale)[input] ?? input;
}

export function getReasoningEffortLabel(level: string, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  const table = pickLocale(AI_LABELS_BY_LOCALE.reasoningEffort, locale) as Record<string, string>;
  return table[level] ?? level;
}

export function modelDisplayName(
  model: ConfiguredModel | undefined,
  fallbackId: string,
  locale: UiLocale = DEFAULT_UI_LOCALE,
): string {
  const name = model?.name?.trim();
  return name || fallbackId || pickLocale(AI_LABELS_BY_LOCALE.noModelSelected, locale);
}

export function formatTokenCount(count: number | null | undefined): string | null {
  if (!count || count <= 0) return null;
  if (count >= 1_000_000) return `${Number((count / 1_048_576).toFixed(1))}M`;
  if (count >= 1000) return `${Math.round(count / 1024)}K`;
  return String(count);
}

/** 从接口拉取的模型元数据转换为可保存的 `ConfiguredModel`。 */
export function configuredModelFromOption(option: AiModelOption): ConfiguredModel {
  const levels = option.reasoningLevels?.length
    ? ["none", ...option.reasoningLevels.filter((level) => level !== "none")]
    : [];
  const inputs: ModelInputType[] = ["text"];
  for (const item of option.inputTypes ?? []) {
    if ((item === "image" || item === "video" || item === "pdf") && !inputs.includes(item)) {
      inputs.push(item);
    }
  }
  return {
    id: option.id,
    name: option.name && option.name !== option.id ? option.name : "",
    contextWindow: option.contextWindow ?? null,
    maxOutputTokens: option.maxOutputTokens ?? null,
    inputTypes: inputs,
    capabilities: {
      structuredOutput: true,
      nativeWebSearch: Boolean(option.nativeWebSearch),
      midConversationSystem: Boolean(option.midConversationSystem),
    },
    reasoningLevels: levels,
    reasoningParamMap: {},
  };
}

/** 发消息时附带的界面上下文，让助手了解当前页面、直接读写编辑器草稿并保护未保存修改。 */
export type AiUiContext = {
  view?: "manager" | "editor" | "regex";
  activeSchemeId?: string;
  activeSchemeName?: string;
  activeSchemeDirty?: boolean;
  activeRuleId?: string;
  draftProfile?: FilterProfile;
  regexItem?: RegexItem;
  regexConditions?: RegexConditions;
};

export type AiToolTraceStatus = "pending" | "awaiting_approval" | "running" | "done" | "denied" | "error";

export type AiToolTrace = {
  callId: string;
  name: string;
  title: string;
  detail: string;
  arguments: Record<string, unknown>;
  output: unknown;
  status: AiToolTraceStatus;
  highRisk: boolean;
};

export type AiMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  reasoning?: string;
  toolCalls: AiToolTrace[];
  createdAt: number;
  error: string | null;
};

export type AiSession = { id: string; title: string; createdAt: number; updatedAt: number; messages: AiMessage[] };
export type AiSessionSummary = { id: string; title: string; createdAt: number; updatedAt: number; messageCount: number };

/** 后端通过 `ai-event` 推送的运行事件。 */
export type AiEvent =
  | { kind: "run_started"; runId: string; sessionId: string; messageId: string }
  | { kind: "text_delta"; runId: string; sessionId: string; messageId: string; delta: string }
  | { kind: "reasoning_delta"; runId: string; sessionId: string; messageId: string; delta: string }
  | { kind: "tool_updated"; runId: string; sessionId: string; messageId: string; trace: AiToolTrace }
  | { kind: "approval_required"; runId: string; sessionId: string; messageId: string; callId: string; name: string; title: string; detail: string; arguments: Record<string, unknown> }
  | { kind: "run_finished"; runId: string; sessionId: string; session: AiSession }
  | { kind: "run_error"; runId: string; sessionId: string; error: string; code?: string; session: AiSession };

/** 工具写操作完成后后端推送的同步事件。 */
export type AiDataChange =
  | { kind: "library"; schemeId: string | null }
  | { kind: "editor-draft"; profile: FilterProfile }
  | { kind: "saved-conditions" }
  | { kind: "regex-apply"; item: RegexItem; conditions: Partial<RegexConditions> };

export const AI_APPROVAL_MODE_LABELS: Record<ApprovalMode, string> = { tiered: "手动确认", full: "自动执行" };

export function getAiApprovalModeLabel(mode: ApprovalMode, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  return pickLocale(AI_LABELS_BY_LOCALE.approvalMode, locale)[mode];
}

export const aiServerLabel = (server: GameServer, locale: UiLocale = DEFAULT_UI_LOCALE) =>
  pickLocale(AI_LABELS_BY_LOCALE.server, locale)[server];

/** 与后端同口径的模型内置网络检索支持判定。 */
export function supportsNativeWebSearch(baseUrl: string, model: string, configured?: ConfiguredModel): boolean {
  if (configured) return configured.capabilities.nativeWebSearch;
  let host = "";
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }
  const lower = model.trim().toLowerCase();
  if (!lower) return false;
  if (host.includes("deepseek.com") || lower.startsWith("deepseek")) {
    if (lower.includes("flash")) return false;
    return lower.includes("v4-pro") || lower.includes("deepseek-pro");
  }
  if (
    host.includes("openai.com") ||
    lower.startsWith("gpt-5") ||
    lower.startsWith("gpt-4.1") ||
    lower.startsWith("gpt-4o") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4-mini")
  ) {
    return !lower.includes("mini-realtime") && !lower.includes("audio");
  }
  return false;
}
