"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Bot, Brain, Check, ChevronDown, Cpu, Globe, MessageSquarePlus, Settings2, ShieldCheck, Trash2, X, Zap } from "lucide-react";
import { toast } from "sonner";

import {
  AI_APPROVAL_MODE_LABELS,
  modelDisplayName,
  REASONING_EFFORT_LABELS,
  STANDARD_REASONING_LEVELS,
  supportsNativeWebSearch,
  type AiMessage,
  type ApprovalMode,
} from "../../../lib/ai";
import { AiMarkdown } from "../../../lib/ai-markdown";
import { cn } from "../../../lib/cn";
import { explain, openAiLink } from "../../../lib/desktop";
import { useAppStore } from "../../state/store";
import { ApprovalCard, ThinkingStepsBlock, useStickToBottom } from "./ai-parts";
import { Button, IconButton } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { EmptyState } from "../ui/empty-state";
import { Badge } from "../ui/badge";
import { Tooltip } from "../ui/tooltip";

/** 随当前视图变化的示例指令。 */
const SUGGESTIONS: Record<string, string[]> = {
  manager: ["列出当前服务器的方案", "新建一个突出高价值通货的方案", "看看现在神圣石多少钱"],
  editor: ["给这个方案加一条高亮神圣石的规则", "检查这个方案的安全报告", "把高价值规则排到最前面"],
  regex: ["帮我写一个 T15 以上、复活 4 次的换界石正则", "列出碑牌有哪些负面词缀", "把这组条件保存为常用条件"],
};

/** 回复里的链接交给系统默认的浏览器打开，登录状态用的是浏览器自己的；打不开时提示原因。 */
const openLink = async (href: string) => {
  try {
    await openAiLink(href);
  } catch (error) {
    toast.error(`无法打开链接：${explain(error)}`);
  }
};

/** AI 助手面板：会话、消息流、工具轨迹、审批卡片和输入框；`onClose` 提供时在标题栏右端显示收起按钮。 */
export function AiPanel({ onClose }: { onClose?: () => void } = {}) {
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
  const suggestions = SUGGESTIONS[view] ?? SUGGESTIONS.manager;
  const composing = useImeGuard();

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
    <section aria-label="AI 助手" className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-line pr-2 pl-2">
        {session ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="h-8 min-w-0 flex-1 justify-start gap-1.5 px-2 text-ink" aria-label="切换对话">
                <span className="min-w-0 truncate">{session.title || "新对话"}</span>
                <ChevronDown aria-hidden="true" className="shrink-0 text-ink-faint" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
              <DropdownMenuItem onSelect={() => void newSession()}>
                <MessageSquarePlus aria-hidden="true" />
                新建对话
              </DropdownMenuItem>
              {(sessions ?? []).length > 0 && <DropdownMenuSeparator />}
              {(sessions ?? []).map((entry) => (
                <DropdownMenuItem
                  key={entry.id}
                  onSelect={() => void selectSession(entry.id)}
                  className={cn(entry.id === session.id && "text-gold-bright")}
                >
                  <span className="min-w-0 flex-1 truncate">{entry.title || "新对话"}</span>
                  <IconButton
                    label={`删除对话 ${entry.title || "新对话"}`}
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
          <span className="min-w-0 flex-1 truncate pl-2 text-sm font-semibold text-ink">AI 助手</span>
        )}
        {config?.webSearchEnabled && (
          <Tooltip
            label={
              supportsNativeWebSearch(config.baseUrl, config.model, activeModel)
                ? "已开启联网搜索（优先使用模型原生联网检索）"
                : "已开启联网搜索（使用 DeepSeek Search / Fetch API）"
            }
          >
            <Badge tone="sage" className="shrink-0">
              <Globe aria-hidden="true" className="mr-1 size-3" />
              联网
            </Badge>
          </Tooltip>
        )}
        <IconButton label="新建对话" size="icon-sm" className="text-ink-muted" disabled={busy} onClick={() => void newSession()}>
          <MessageSquarePlus aria-hidden="true" />
        </IconButton>
        <IconButton label="AI 设置" size="icon-sm" className="text-ink-muted" onClick={() => setSettingsOpen(true)}>
          <Settings2 aria-hidden="true" />
        </IconButton>
        {onClose && (
          <IconButton label="收起 AI 助手" size="icon-sm" onClick={onClose}>
            <X aria-hidden="true" />
          </IconButton>
        )}
      </header>

      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
        {!configured && config !== undefined ? (
          <EmptyState
            className="py-10"
            icon={<Settings2 aria-hidden="true" className="size-5" />}
            title="先配置模型"
            description="填写 OpenAI Responses API 的地址、密钥和模型后，助手才能帮你查询行情、搜索集市挂单、编辑方案、组装正则和检索百科。"
            action={
              <Button variant="primary" onClick={() => setSettingsOpen(true)}>
                打开 AI 设置
              </Button>
            }
          />
        ) : !session || session.messages.length === 0 ? (
          <EmptyState
            className="py-10"
            icon={<Bot aria-hidden="true" className="size-5" />}
            title="让助手帮你管理方案与正则"
            description="仅使用本工具内置功能读写方案、规则、行情、正则与百科资料，查询集市挂单；删除方案或改动游戏过滤器前会先请你确认。"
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
            aria-label="给 AI 助手的消息"
            value={draft}
            rows={2}
            disabled={!configured && config !== undefined}
            placeholder={configured ? "描述你想做的事，Enter 发送，Shift+Enter 换行" : "请先在设置中配置模型"}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            className="max-h-40 min-h-[2.25rem] flex-1 resize-none bg-transparent px-2.5 py-1.5 text-sm text-ink outline-none placeholder:text-ink-faint"
          />
          {busy ? (
            <IconButton label="停止生成" size="icon-sm" className="mb-1 mr-1 shrink-0 text-ink-muted hover:text-ember" onClick={() => void stop()}>
              <SquareIcon />
            </IconButton>
          ) : (
            <Button size="sm" variant="primary" className="mb-1 mr-1 shrink-0" disabled={!draft.trim() || !configured} onClick={() => void send(draft)}>
              发送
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
                  aria-label="切换模型"
                  title={modelDisplayName(activeModel, config.model)}
                  className="h-7 min-w-0 flex-1 justify-start gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  <Cpu aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  <span className="min-w-0 truncate">{modelDisplayName(activeModel, config.model)}</span>
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-64 w-60 overflow-y-auto">
                <DropdownMenuLabel>选择模型</DropdownMenuLabel>
                {config.models.map((entry) => (
                  <DropdownMenuItem key={entry.id} onSelect={() => pickModel(entry.id)}>
                    <Check aria-hidden="true" className={cn("size-3.5 shrink-0", entry.id === config.model ? "text-gold-bright" : "opacity-0")} />
                    <span className="min-w-0 flex-1 truncate">{entry.name || entry.id}</span>
                    {entry.capabilities.nativeWebSearch && (
                      <span className="shrink-0 text-[11px] text-sage">联网</span>
                    )}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                  <Settings2 aria-hidden="true" />
                  管理模型
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label="切换思考强度"
                  className="h-7 shrink-0 gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  <Brain aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  <span>{REASONING_EFFORT_LABELS[config.reasoningEffort || "default"] ?? config.reasoningEffort}</span>
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuLabel>思考强度</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => pickReasoning("default")}>
                  <Check aria-hidden="true" className={cn("size-3.5 shrink-0", !config.reasoningEffort ? "text-gold-bright" : "opacity-0")} />
                  <span>默认（跟随模型）</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {reasoningLevels.map((level) => (
                  <DropdownMenuItem key={level} onSelect={() => pickReasoning(level)}>
                    <Check aria-hidden="true" className={cn("size-3.5 shrink-0", config.reasoningEffort === level ? "text-gold-bright" : "opacity-0")} />
                    <span>{REASONING_EFFORT_LABELS[level] ? `${REASONING_EFFORT_LABELS[level]}（${level}）` : level}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label="切换执行方式"
                  className="h-7 shrink-0 gap-1 px-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  {config.approvalMode === "full" ? (
                    <Zap aria-hidden="true" className="size-3.5 shrink-0 text-gold" />
                  ) : (
                    <ShieldCheck aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  )}
                  <span>{AI_APPROVAL_MODE_LABELS[config.approvalMode]}</span>
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel>执行方式</DropdownMenuLabel>
                <ApprovalOption
                  selected={config.approvalMode === "tiered"}
                  label="手动确认"
                  description="改动游戏文件或删方案前确认"
                  onSelect={() => pickApproval("tiered")}
                />
                <ApprovalOption
                  selected={config.approvalMode === "full"}
                  label="自动执行"
                  description="程序内操作直接执行"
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
