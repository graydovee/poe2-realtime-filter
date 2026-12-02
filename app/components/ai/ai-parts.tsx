"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleCheck, CircleX, Loader2, ShieldCheck, Sparkles, Wrench, X } from "lucide-react";

import type { AiToolTrace } from "../../../lib/ai";
import { cn } from "../../../lib/cn";
import { Button } from "../ui/button";

const STATUS_ICON = {
  pending: Loader2,
  awaiting_approval: ShieldCheck,
  running: Loader2,
  done: CircleCheck,
  denied: CircleX,
  error: CircleX,
} as const;

const STATUS_LABEL: Record<AiToolTrace["status"], string> = {
  pending: "等待中",
  awaiting_approval: "等待确认",
  running: "执行中",
  done: "已完成",
  denied: "已拒绝",
  error: "出错",
};

const STATUS_CLASS: Record<AiToolTrace["status"], string> = {
  pending: "text-ink-faint",
  awaiting_approval: "text-gold-bright",
  running: "text-gold-bright",
  done: "text-sage",
  denied: "text-ink-faint",
  error: "text-ember",
};

function summarizeOutput(output: unknown): string {
  try {
    const text = JSON.stringify(output, null, 2) ?? "";
    return text.length > 2000 ? text.slice(0, 2000) + "\n…" : text;
  } catch {
    return String(output);
  }
}

/** 一条工具调用的轨迹卡片：默认只显示标题和状态，点开看说明、参数与结果。 */
export function ToolTraceCard({ trace }: { trace: AiToolTrace }) {
  const [open, setOpen] = useState(false);
  const Icon = STATUS_ICON[trace.status];
  const spinning = trace.status === "running" || trace.status === "pending";
  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-md border bg-surface-2/60 text-xs",
        trace.status === "error" ? "border-ember/40" : trace.status === "awaiting_approval" ? "border-gold/40" : "border-line",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors duration-150 hover:bg-surface-3/60"
      >
        {open ? <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" /> : <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />}
        <Wrench aria-hidden="true" className="size-3.5 shrink-0 text-ink-muted" />
        <span className="min-w-0 flex-1 truncate text-ink">{trace.title}</span>
        <span className={cn("flex shrink-0 items-center gap-1", STATUS_CLASS[trace.status])}>
          {spinning ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : <Icon aria-hidden="true" className="size-3.5" />}
          {STATUS_LABEL[trace.status]}
        </span>
      </button>
      {open && (
        <dl className="space-y-2 border-t border-line px-2.5 py-2">
          {trace.detail && (
            <div>
              <dt className="text-ink-faint">说明</dt>
              <dd className="mt-0.5 text-ink">{trace.detail}</dd>
            </div>
          )}
          <div>
            <dt className="text-ink-faint">参数</dt>
            <dd className="mt-0.5 max-h-40 overflow-auto rounded-sm border border-line bg-bg p-2 font-mono whitespace-pre-wrap select-text">{summarizeOutput(trace.arguments) || "{}"}</dd>
          </div>
          {trace.output !== null && trace.output !== undefined && (
            <div>
              <dt className="text-ink-faint">结果</dt>
              <dd className={cn("mt-0.5 max-h-48 overflow-auto rounded-sm border border-line bg-bg p-2 font-mono whitespace-pre-wrap select-text", trace.status === "error" && "text-ember")}>
                {summarizeOutput(trace.output)}
              </dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}

/**
 * 思考过程与操作步骤的折叠块：默认收起，点击后展开思考正文与每一步工具轨迹。
 * 运行中在标题行实时显示当前动作和已用秒数，方便区分正在思考、正在调工具还是等待确认。
 */
export function ThinkingStepsBlock({
  reasoning,
  traces,
  active = false,
  startedAt = null,
}: {
  reasoning: string;
  traces: AiToolTrace[];
  active?: boolean;
  startedAt?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const trimmedReasoning = reasoning.trim();
  if (!active && !trimmedReasoning && traces.length === 0) return null;

  const elapsed = active && startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : null;
  const runningTrace = traces.find((t) => t.status === "running" || t.status === "pending");
  const waitingTrace = traces.find((t) => t.status === "awaiting_approval");
  const hasError = traces.some((t) => t.status === "error");

  let summary: string;
  if (active) {
    if (waitingTrace) {
      summary = `等待确认：${waitingTrace.title}`;
    } else if (runningTrace) {
      summary = `执行中：${runningTrace.title}（第 ${traces.length} 步）`;
    } else if (trimmedReasoning) {
      summary = traces.length > 0 ? `正在思考 · 已完成 ${traces.length} 步` : `正在思考（${trimmedReasoning.length} 字）`;
    } else {
      summary = traces.length > 0 ? `正在整理结果 · 已完成 ${traces.length} 步` : "正在思考…";
    }
  } else if (trimmedReasoning && traces.length > 0) {
    summary = `思考过程与操作步骤 · ${traces.length} 步`;
  } else if (traces.length > 0) {
    summary = `操作步骤 · ${traces.length} 步`;
  } else {
    summary = "思考过程";
  }

  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-md border bg-surface-2/40 text-xs",
        active ? "border-gold/40" : hasError ? "border-ember/35" : "border-line",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-2 text-left transition-colors duration-150 hover:bg-surface-3/60"
      >
        {open ? (
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
        ) : (
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
        )}
        {active ? (
          <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-gold-bright" />
        ) : (
          <Sparkles aria-hidden="true" className="size-3.5 shrink-0 text-ink-muted" />
        )}
        <span className={cn("min-w-0 flex-1 truncate", active ? "font-medium text-ink" : "text-ink-muted")}>{summary}</span>
        {elapsed !== null && <span className="shrink-0 font-mono text-ink-faint">{elapsed}s</span>}
      </button>

      {open && (
        <div className="space-y-2.5 border-t border-line px-2.5 py-2.5">
          {trimmedReasoning ? (
            <div className="space-y-1">
              <p className="text-xs font-medium text-ink-faint">思考过程</p>
              <div className="max-h-56 overflow-y-auto rounded-sm border border-line bg-bg/80 px-2.5 py-2 leading-relaxed whitespace-pre-wrap text-ink-muted select-text">
                {trimmedReasoning}
              </div>
            </div>
          ) : active && traces.length === 0 ? (
            <p className="text-ink-faint">等待模型返回思考内容或工具调用…</p>
          ) : null}

          {traces.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-faint">操作步骤（{traces.length}）</p>
              <div className="flex flex-col gap-1.5">
                {traces.map((trace) => (
                  <ToolTraceCard key={trace.callId} trace={trace} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 高风险操作的确认卡片：批准前不执行，拒绝即取消。 */
export function ApprovalCard({
  title,
  detail,
  arguments: args,
  busy,
  onDecide,
}: {
  title: string;
  detail: string;
  arguments: Record<string, unknown>;
  busy: boolean;
  onDecide: (approved: boolean) => void;
}) {
  const [showArgs, setShowArgs] = useState(false);
  return (
    <div role="alertdialog" aria-label="确认高风险操作" className="rounded-md border border-gold/40 bg-gold/6 p-3">
      <div className="flex items-start gap-2">
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-gold-bright" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">需要确认：{title}</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">{detail || "这项操作会改动方案或游戏目录里的过滤器。"}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => setShowArgs(!showArgs)}
        aria-expanded={showArgs}
        className="mt-2 cursor-pointer text-xs text-ink-faint underline-offset-2 hover:text-gold-bright hover:underline"
      >
        {showArgs ? "收起参数" : "查看参数"}
      </button>
      {showArgs && <pre className="mt-1 max-h-40 overflow-auto rounded-sm border border-line bg-bg p-2 font-mono text-xs text-ink select-text">{summarizeOutput(args) || "{}"}</pre>}
      <div className="mt-3 flex gap-2">
        <Button size="sm" className="flex-1" disabled={busy} onClick={() => onDecide(false)}>
          <X aria-hidden="true" />
          拒绝
        </Button>
        <Button size="sm" variant="primary" className="flex-1" disabled={busy} onClick={() => onDecide(true)}>
          批准并执行
        </Button>
      </div>
    </div>
  );
}

/** 消息流自动贴底：新内容到达时滚到底部，用户手动上滚后不再跟随。 */
export function useStickToBottom<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    const observer = new MutationObserver(() => {
      if (pinned.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const node = ref.current;
    if (!node) return;
    pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
  };
  return { ref, onScroll };
}
