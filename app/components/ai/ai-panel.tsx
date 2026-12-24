"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Bot, Brain, Check, ChevronDown, Cpu, Globe, MessageSquarePlus, Settings2, ShieldCheck, Trash2, X, Zap } from "lucide-react";
import { toast } from "sonner";

import {
  STANDARD_REASONING_LEVELS,
  supportsNativeWebSearch,
  type AiMessage,
  type ApprovalMode,
} from "../../../lib/ai";
import { AiMarkdown } from "../../../lib/ai-markdown";
import { cn } from "../../../lib/cn";
import { explain, openAiLink } from "../../../lib/desktop";
import { useI18n } from "../../hooks/use-i18n";
import { i18n } from "../../i18n";
import { useAppStore } from "../../state/store";
import { ApprovalCard, ThinkingStepsBlock, useStickToBottom } from "./ai-parts";
import { Button, IconButton } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { EmptyState } from "../ui/empty-state";
import { Badge } from "../ui/badge";
import { Tooltip } from "../ui/tooltip";

/** 随当前视图变化的示例指令键。 */
const SUGGESTION_KEYS = {
  manager: ["ai.panel.suggestions.manager1", "ai.panel.suggestions.manager2", "ai.panel.suggestions.manager3"],
  editor: ["ai.panel.suggestions.editor1", "ai.panel.suggestions.editor2", "ai.panel.suggestions.editor3"],
  regex: ["ai.panel.suggestions.regex1", "ai.panel.suggestions.regex2", "ai.panel.suggestions.regex3"],
} as const;

/** 回复里的链接交给系统默认的浏览器打开，登录状态用的是浏览器自己的；打不开时提示原因。 */
const openLink = async (href: string) => {
  try {
    await openAiLink(href);
  } catch (error) {
    toast.error(i18n.t("ai.panel.openLinkFailed", { error: explain(error) }));
  }
};

/** AI 助手面板：会话、消息流、工具轨迹、审批卡片和输入框；`onClose` 提供时在标题栏右端显示收起按钮。 */
export function AiPanel({ onClose }: { onClose?: () => void } = {}) {
  const { t } = useI18n();
  const view = useAppStore((state) => state.view);
  const config = useAppStore((state) => state.aiConfig);
  const sessions = useAppStore((state) => state.aiSessions);
  const session = useAppStore((state) => state.aiSession);
  const busy = useAppStore((state) => state.aiBusy);
  const runStartedAt = useAppStore((state) => state.aiRunStartedAt);
  const streamingText = useAppStore((state) => state.aiStreamingText);
  const streamingReasoning = useAppStore((state) => state.aiStreamingReasoning);
  const traces = useAppStore((state) => state.aiTraces);
  const approval = useAppStore((state) => state.aiApproval);
  const error = useAppStore((state) => state.aiError);
  const draft = useAppStore((state) => state.aiDraft);
  const setDraft = useAppStore((state) => state.setAiDraft);
  const send = useAppStore((state) => state.sendAiMessage);
  const approve = useAppStore((state) => state.approveAiTool);
  const stop = useAppStore((state) => state.stopAiRun);
  const selectSession = useAppStore((state) => state.selectAiSession);
  const newSession = useAppStore((state) => state.newAiSession);
  const removeSession = useAppStore((state) => state.removeAiSession);
  const saveConfig = useAppStore((state) => state.saveAiConfig);
  const setSettingsOpen = useAppStore((state) => state.setAiSettingsOpen);
  const { ref: scrollRef, onScroll } = useStickToBottom<HTMLDivElement>();

  const configured = Boolean(config?.hasApiKey) && !config?.keyDecryptError;
  const activeModel = useMemo(
    () => config?.models.find((entry) => entry.id === config.model),
    [config?.models, config?.model],
  );
  const reasoningLevels = useMemo(
    () => (activeModel?.reasoningLevels.length ? activeModel.reasoningLevels : [...STANDARD_REASONING_LEVELS]),
    [activeModel],
  );
  const traceList = useMemo(() => Object.values(traces), [traces]);
  const suggestions = (SUGGESTION_KEYS[view] ?? SUGGESTION_KEYS.manager).map((key) => t(key));
  const composing = useImeGuard();
  const activeModelLabel = activeModel?.name?.trim() || config?.model || t("ai.panel.noModelSelected");
  const reasoningLabel = (level: string) => {
    const key = `ai.reasoningLevels.${level}` as const;
    return i18n.exists(key) ? t(key as never) : level;
  };

  const pickModel = (nextId: string) => {
    const nextMeta = config?.models.find((entry) => entry.id === nextId);
    const keepEffort =
      !config?.reasoningEffort ||
      !nextMeta?.reasoningLevels.length ||
      nextMeta.reasoningLevels.includes(config.reasoningEffort);
    void saveConfig({
      model: nextId,
      ...(keepEffort ? {} : { reasoningEffort: "" }),
    });
  };
  const pickReasoning = (effort: string) => void saveConfig({ reasoningEffort: effort === "default" ? "" : effort });
  const pickApproval = (mode: ApprovalMode) => void saveConfig({ approvalMode: mode });

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || composing.current) return;
    event.preventDefault();
    void send(draft);
  };

  return (
    <section aria-label={t("ai.panel.title")} className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-line pr-2 pl-2">
        {session ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="h-8 min-w-0 flex-1 justify-start gap-1.5 px-2 text-ink" aria-label={t("ai.panel.switchSession")}>
                <span className="min-w-0 truncate">{session.title || t("ai.panel.newChat")}</span>
                <ChevronDown aria-hidden="true" className="shrink-0 text-ink-faint" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
              <DropdownMenuItem onSelect={() => void newSession()}>
                <MessageSquarePlus aria-hidden="true" />
                {t("ai.panel.newSession")}
              </DropdownMenuItem>
              {(sessions ?? []).length > 0 && <DropdownMenuSeparator />}
              {(sessions ?? []).map((entry) => (
                <DropdownMenuItem
                  key={entry.id}
                  onSelect={() => void selectSession(entry.id)}
                  className={cn(entry.id === session.id && "text-gold-bright")}
                >
                  <span className="min-w-0 flex-1 truncate">{entry.title || t("ai.panel.newChat")}</span>
                  <IconButton
                    label={t("ai.panel.deleteSession", { title: entry.title || t("ai.panel.newChat") })}
                    size="icon-sm"
                    className="-mr-1 text-ink-faint hover:text-ember"
                    onClick={(event) => {
                      event.stopPropagation();
                      void removeSession(entry.id);
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </IconButton>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="min-w-0 flex-1 truncate pl-2 text-sm font-semibold text-ink">{t("ai.panel.title")}</span>
        )}
        {config?.webSearchEnabled && (
          <Tooltip
            label={
              supportsNativeWebSearch(config.baseUrl, config.model, activeModel)
                ? t("ai.panel.webTooltipNative")
                : t("ai.panel.webTooltipApi")
            }
          >
            <Badge tone="sage" className="shrink-0">
              <Globe aria-hidden="true" className="mr-1 size-3" />
              {t("ai.panel.webBadge")}
            </Badge>
          </Tooltip>
        )}
        <IconButton label={t("ai.panel.newSession")} size="icon-sm" className="text-ink-muted" disabled={busy} onClick={() => void newSession()}>
          <MessageSquarePlus aria-hidden="true" />
        </IconButton>
        <IconButton label={t("ai.panel.settings")} size="icon-sm" className="text-ink-muted" onClick={() => setSettingsOpen(true)}>
          <Settings2 aria-hidden="true" />
        </IconButton>
        {onClose && (
          <IconButton label={t("ai.panel.collapse")} size="icon-sm" onClick={onClose}>
            <X aria-hidden="true" />
          </IconButton>
        )}
      </header>

      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
        {!configured && config !== undefined ? (
          <EmptyState
            className="py-10"
            icon={<Settings2 aria-hidden="true" className="size-5" />}
            title={t("ai.panel.configureTitle")}
            description={t("ai.panel.configureDesc")}
            action={
              <Button variant="primary" onClick={() => setSettingsOpen(true)}>
                {t("ai.panel.openSettings")}
              </Button>
            }
          />
        ) : !session || session.messages.length === 0 ? (
          <EmptyState
            className="py-10"
            icon={<Bot aria-hidden="true" className="size-5" />}
            title={t("ai.panel.emptyTitle")}
            description={t("ai.panel.emptyDesc")}
            action={
              <div className="flex max-w-xs flex-col gap-1.5">
                {suggestions.map((text) => (
                  <Button key={text} size="sm" className="justify-start text-left" onClick={() => void send(text)}>
                    {text}
                  </Button>
                ))}
              </div>
            }
          />
        ) : (
          <ol className="flex flex-col gap-3 p-3">
            {session.messages.map((message) => (
              <MessageItem key={message.id} message={message} />
            ))}
            {(busy || traceList.length > 0 || streamingReasoning || streamingText) && (
              <li className="flex flex-col gap-2 pl-6">
                <ThinkingStepsBlock
                  reasoning={streamingReasoning}
                  traces={traceList}
                  active={busy}
                  startedAt={runStartedAt}
                />
                {approval && (
                  <ApprovalCard
                    title={approval.title}
                    detail={approval.detail}
                    arguments={approval.arguments}
                    busy={busy && !approval}
                    onDecide={(approved) => void approve(approved)}
                  />
                )}
                {streamingText && (
                  <div className="rounded-lg rounded-tl-sm border border-line bg-surface-2 px-3 py-2">
                    <AiMarkdown text={streamingText} onOpenLink={openLink} />
                  </div>
                )}
              </li>
            )}
            {error && !busy && session.messages[session.messages.length - 1]?.error !== error && (
              <li>
                <p role="alert" className="rounded-md border border-ember/35 bg-ember/8 px-3 py-2 text-xs text-ember">
                  {error}
                </p>
              </li>
            )}
          </ol>
        )}
      </div>

      <footer className="shrink-0 border-t border-line p-2">
        <div className="flex items-end gap-1.5 rounded-md border border-line-strong bg-surface-2 focus-within:border-gold">
          <textarea
            aria-label={t("ai.panel.inputLabel")}
            value={draft}
            rows={2}
            disabled={!configured && config !== undefined}
            placeholder={configured ? t("ai.panel.inputPlaceholder") : t("ai.panel.inputPlaceholderUnconfigured")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            className="max-h-40 min-h-[2.25rem] flex-1 resize-none bg-transparent px-2.5 py-1.5 text-sm text-ink outline-none placeholder:text-ink-faint"
          />
          {busy ? (
            <IconButton label={t("ai.panel.stop")} size="icon-sm" className="mb-1 mr-1 shrink-0 text-ink-muted hover:text-ember" onClick={() => void stop()}>
              <SquareIcon />
            </IconButton>
          ) : (
            <Button size="sm" variant="primary" className="mb-1 mr-1 shrink-0" disabled={!draft.trim() || !configured} onClick={() => void send(draft)}>
              {t("ai.panel.send")}
            </Button>
          )}
        </div>

        {/* 输入框下方的快捷控制栏：单行排列，模型名自适应截断，思考强度与执行方式紧凑靠右。 */}
        {config && (
          <div className="mt-1.5 flex min-w-0 items-center gap-0.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={t("ai.panel.switchModel")}
                  title={activeModelLabel}
                  className="h-7 min-w-0 flex-1 justify-start gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  <Cpu aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  <span className="min-w-0 truncate">{activeModelLabel}</span>
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-64 w-60 overflow-y-auto">
                <DropdownMenuLabel>{t("ai.panel.selectModel")}</DropdownMenuLabel>
                {config.models.map((entry) => (
                  <DropdownMenuItem key={entry.id} onSelect={() => pickModel(entry.id)}>
                    <Check aria-hidden="true" className={cn("size-3.5 shrink-0", entry.id === config.model ? "text-gold-bright" : "opacity-0")} />
                    <span className="min-w-0 flex-1 truncate">{entry.name || entry.id}</span>
                    {entry.capabilities.nativeWebSearch && (
                      <span className="shrink-0 text-[11px] text-sage">{t("ai.panel.webBadge")}</span>
                    )}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                  <Settings2 aria-hidden="true" />
                  {t("ai.panel.manageModels")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={t("ai.panel.switchReasoning")}
                  className="h-7 shrink-0 gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  <Brain aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  <span>{reasoningLabel(config.reasoningEffort || "default")}</span>
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuLabel>{t("ai.panel.reasoningLabel")}</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => pickReasoning("default")}>
                  <Check aria-hidden="true" className={cn("size-3.5 shrink-0", !config.reasoningEffort ? "text-gold-bright" : "opacity-0")} />
                  <span>{t("ai.panel.reasoningDefault")}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {reasoningLevels.map((level) => {
                  const key = `ai.reasoningLevels.${level}`;
                  const label = i18n.exists(key) ? t("ai.panel.reasoningOption", { label: t(key as never), level }) : level;
                  return (
                    <DropdownMenuItem key={level} onSelect={() => pickReasoning(level)}>
                      <Check aria-hidden="true" className={cn("size-3.5 shrink-0", config.reasoningEffort === level ? "text-gold-bright" : "opacity-0")} />
                      <span>{label}</span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={t("ai.panel.switchApproval")}
                  className="h-7 shrink-0 gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  {config.approvalMode === "full" ? (
                    <Zap aria-hidden="true" className="size-3.5 shrink-0 text-gold" />
                  ) : (
                    <ShieldCheck aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  )}
                  <span>{config.approvalMode === "full" ? t("ai.panel.approvalFull") : t("ai.panel.approvalTiered")}</span>
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel>{t("ai.panel.approvalLabel")}</DropdownMenuLabel>
                <ApprovalOption
                  selected={config.approvalMode === "tiered"}
                  label={t("ai.panel.approvalTiered")}
                  description={t("ai.panel.approvalTieredDesc")}
                  onSelect={() => pickApproval("tiered")}
                />
                <ApprovalOption
                  selected={config.approvalMode === "full"}
                  label={t("ai.panel.approvalFull")}
                  description={t("ai.panel.approvalFullDesc")}
                  onSelect={() => pickApproval("full")}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </footer>
    </section>
  );
}

/** 「执行方式」的选项：名称和说明各占一行，菜单项高度随内容撑开。 */
function ApprovalOption({
  selected,
  label,
  description,
  onSelect,
}: {
  selected: boolean;
  label: string;
  description: string;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="h-auto items-start py-1.5">
      <Check aria-hidden="true" className={cn("mt-0.5 shrink-0", selected ? "text-gold-bright" : "opacity-0")} />
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        <span className="text-xs text-ink-muted">{description}</span>
      </span>
    </DropdownMenuItem>
  );
}

function MessageItem({ message }: { message: AiMessage }) {
  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // 剪贴板不可用时保留手动选择复制。
    }
  };
  if (message.role === "user") {
    return (
      <li className="flex justify-end">
        <div className="max-w-[85%] rounded-lg rounded-br-sm border border-line-strong/60 bg-surface-3 px-3 py-2 text-sm whitespace-pre-wrap text-ink">
          {message.text}
        </div>
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-2 pl-6">
      <ThinkingStepsBlock reasoning={message.reasoning ?? ""} traces={message.toolCalls} />
      {message.text && (
        <div className="max-w-full rounded-lg rounded-tl-sm border border-line bg-surface-2 px-3 py-2">
          <AiMarkdown text={message.text} onCopyCode={(code) => void copyCode(code)} onOpenLink={openLink} />
        </div>
      )}
      {message.error && (
        <p role="alert" className="rounded-md border border-ember/35 bg-ember/8 px-3 py-2 text-xs text-ember">
          {message.error}
        </p>
      )}
    </li>
  );
}

/** 输入法组字过程中 Enter 是确认候选，不是发送。 */
function useImeGuard() {
  const composing = useRef(false);
  useEffect(() => {
    const start = () => (composing.current = true);
    const end = () => (composing.current = false);
    window.addEventListener("compositionstart", start);
    window.addEventListener("compositionend", end);
    return () => {
      window.removeEventListener("compositionstart", start);
      window.removeEventListener("compositionend", end);
    };
  }, []);
  return composing;
}

function SquareIcon() {
  return (
    <span aria-hidden="true" className="block size-3 rounded-[2px] border-2 border-current" />
  );
}
