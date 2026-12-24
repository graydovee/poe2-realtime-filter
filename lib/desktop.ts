import { invoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import type { AiConfigPatch, AiConfigView, AiModelOption, AiSession, AiSessionSummary, AiUiContext } from "./ai";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import type { SavedConditions, SavedConditionsInput } from "./saved-conditions";
import type { BaseFilter, FilterProfile, GameServer } from "./types";

export type LocalScheme = {
  id: string;
  name: string;
  /** 一行说明，显示在过滤器方案的卡片上。 */
  description: string;
  profile: FilterProfile;
  autoRefresh: boolean;
  installed: {
    name: string;
    directory: string;
    /** 已安装的过滤器所用行情的抓取时间（ISO）。升级前安装的方案和当时没有行情的方案为空。 */
    marketCapturedAt?: string | null;
  } | null;
  status: string;
  statusKind?: "ok" | "error" | "stale";
};

export type Settings = { intervalMinutes: number; paused: boolean; locale?: UiLocale };
export type DesktopSettings = Settings;
/** 保存方案的结果。已安装的方案保存后马上重新生成；没能重新生成时 `error` 是写进方案状态的说明。 */
export type SavedScheme = { id: string; regenerated: boolean; error: string | null };
export type Library = {
  server: GameServer;
  settings: Settings;
  schemes: LocalScheme[];
  filterDirectory: string;
  customDirectory: boolean;
  /** 开机启动项是否指向本客户端；读不到启动项时为 null，开关不可用。 */
  autostart: boolean | null;
  /** 是否开启自动更新：开启后后台自动下载并在下次重启客户端时自动安装。 */
  autoUpdate: boolean;
  /** 界面语言（顶层暴露，与 `autoUpdate` 同级）。 */
  locale?: UiLocale;
};
export const SERVER_LABELS: Record<GameServer, string> = { international: "国际服 POE2", tencent: "腾讯服 POE2" };

const SERVER_LABELS_BY_LOCALE: Record<UiLocale, Record<GameServer, string>> = {
  "zh-CN": { international: "国际服 POE2", tencent: "腾讯服 POE2" },
  "zh-TW": { international: "國際服 POE2", tencent: "騰訊服 POE2" },
  "en-US": { international: "Global PoE2", tencent: "Tencent PoE2" },
};

export function getServerLabel(server: GameServer, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  return SERVER_LABELS_BY_LOCALE[locale]?.[server] ?? SERVER_LABELS[server];
}
export function displayDirectory(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) return "\\\\" + path.slice(8);
  if (/^\\\\\?\\[A-Za-z]:/.test(path)) return path.slice(4);
  return path;
}

export const explain = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

/**
 * 开发构建下用 ?mock=1 打开时，Tauri 命令交给演示数据（app/dev/mock-bridge.ts），
 * 这样不启动桌面壳也能在浏览器里走完整套界面。生产构建里这段逻辑会被整体剔除。
 */
/** 是否启用了演示数据（开发构建且地址带 ?mock=1）。 */
export const mockEnabled = () =>
  typeof window !== "undefined" && new URLSearchParams(window.location.search).has("mock");

export const isDesktop = () => typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || (process.env.NODE_ENV === "development" && mockEnabled()));

/** 是否真的运行在桌面壳里。事件订阅只能用它判断：浏览器预览没有 Tauri 运行时，订阅会直接抛错。 */
export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function local<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  if (process.env.NODE_ENV === "development" && mockEnabled()) {
    const { mockInvoke } = await import("../app/dev/mock-bridge");
    return mockInvoke<T>(cmd, args as Record<string, unknown> | undefined);
  }
  return invoke<T>(cmd, args, options);
}

export async function setDesktopLocale(locale: UiLocale): Promise<void> {
  if (!isDesktop()) return;
  try {
    await local<void>("set_locale", { locale });
  } catch {
    // Ignore when backend/mock does not implement set_locale yet.
  }
}

export async function fileToBase64(file: File): Promise<string> {
  if (file.size <= 0 || file.size > 8 * 1024 * 1024) throw new Error("单个音效应为 1 字节至 8 MB");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取音效"));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(file);
  });
}

export async function readSound(name: string, id?: string, base?: BaseFilter): Promise<File> {
  const encoded = await invoke<string>("local_sound", { id: id ?? null, name, base: base ?? null });
  const bytes = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
  const ext = name.split(".").at(-1)?.toLowerCase();
  const type = ext === "mp3" ? "audio/mpeg" : ext === "wav" ? "audio/wav" : "audio/ogg";
  return new File([bytes], name, { type });
}

/** 集市的赛季表，按集市的顺序：当前赛季、上一个赛季、永久服，硬核跟在各自后面。 */
export const tradeLeagues = (server: GameServer) => local<string[]>("trade_leagues", { server });

/** 在系统默认的浏览器里打开集市的搜索链接；登录状态用的是浏览器自己的。 */
export const openTradeMarket = (url: string) => local<void>("open_trade_market", { url });

/** 在系统默认的浏览器里打开助手回复里的链接；登录状态用的是浏览器自己的。 */
export const openAiLink = (url: string) => local<void>("open_ai_link", { url });

/** 地图碑牌工具保存的常用条件，整张表。 */
export const savedConditions = () => local<SavedConditions[]>("saved_conditions");

/** 新增或按 id 更新一条常用条件，返回整张表。 */
export const putSavedConditions = (entry: SavedConditionsInput) => local<SavedConditions[]>("saved_conditions_put", { entry });

/** 删除一条常用条件，返回整张表。 */
export const removeSavedConditions = (id: string) => local<SavedConditions[]>("saved_conditions_remove", { id });

// ---- AI 助手 ----

/** 读取脱敏的 AI 配置。 */
export const aiConfigGet = () => local<AiConfigView>("ai_config_get");

/** 保存 AI 配置，返回更新后的脱敏配置。 */
export const aiConfigSave = (patch: AiConfigPatch) => local<AiConfigView>("ai_config_save", { patch });

/** 从 `/models` 拉取可用模型列表。 */
export const aiListModels = (baseUrl?: string, apiKey?: string) =>
  local<AiModelOption[]>("ai_list_models", { baseUrl: baseUrl ?? null, apiKey: apiKey ?? null });

/** 用给定或已保存的地址、密钥和模型发送一次最小请求。 */
export const aiTestConnection = (baseUrl?: string, apiKey?: string, model?: string) =>
  local<string>("ai_test_connection", { baseUrl: baseUrl ?? null, apiKey: apiKey ?? null, model: model ?? null });

/** 测试独立联网搜索 API 是否连通。 */
export const aiTestWebSearch = (webApiBaseUrl?: string, webApiKey?: string, fallbackBaseUrl?: string, fallbackApiKey?: string) =>
  local<string>("ai_test_web_search", {
    webApiBaseUrl: webApiBaseUrl ?? null,
    webApiKey: webApiKey ?? null,
    fallbackBaseUrl: fallbackBaseUrl ?? null,
    fallbackApiKey: fallbackApiKey ?? null,
  });

export const aiSessionsList = () => local<AiSessionSummary[]>("ai_sessions_list");
export const aiSessionGet = (id: string) => local<AiSession>("ai_session_get", { id });
export const aiSessionCreate = () => local<AiSession>("ai_session_create");
export const aiSessionDelete = (id: string) => local<void>("ai_session_delete", { id });

/** 发送一条消息并启动一轮 Agent 运行；后续进展通过 `ai-event` 事件推送。 */
export const aiSendMessage = (sessionId: string | undefined, text: string, uiContext: AiUiContext | undefined) =>
  local<{ runId: string; session: AiSession }>("ai_send_message", { sessionId: sessionId ?? null, text, uiContext: uiContext ?? null });

/** 批准或拒绝一次等待中的高风险操作。 */
export const aiApproveTool = (runId: string, callId: string, approved: boolean) =>
  local<void>("ai_approve_tool", { runId, callId, approved });

/** 停止当前运行。 */
export const aiCancelRun = (runId: string | undefined) => local<void>("ai_cancel_run", { runId: runId ?? null });
