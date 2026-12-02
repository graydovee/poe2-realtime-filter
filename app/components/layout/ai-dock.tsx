"use client";

import { useEffect, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Bot } from "lucide-react";

import { cn } from "../../../lib/cn";
import { toggleAiForViewport, useAppStore, useDockedInspector, useDualRightDock } from "../../state/store";
import { AiPanel } from "../ai/ai-panel";
import { Button } from "../ui/button";
import { Dialog, SheetContent } from "../ui/dialog";
import { Tooltip } from "../ui/tooltip";

const MIN_WIDTH = 280;
const MAX_WIDTH = 520;

/** 停靠在最右侧的 AI 助手栏：宽屏（≥1440px）与检查器并排共存，支持独立拖动调宽。 */
function DockedAiPanel() {
  const width = useAppStore((state) => state.aiWidth);
  const setWidth = useAppStore((state) => state.setAiWidth);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const stop = () => setDragging(false);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
    };
  }, [dragging]);

  const resize = (clientX: number) =>
    setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - clientX)));
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(true);
    resize(event.clientX);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging) resize(event.clientX);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") setWidth(Math.min(MAX_WIDTH, width + 16));
    else if (event.key === "ArrowRight") setWidth(Math.max(MIN_WIDTH, width - 16));
    else return;
    event.preventDefault();
  };

  return (
    <aside aria-label="AI 助手" className="relative flex shrink-0 flex-col border-l border-line bg-surface" style={{ width }}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整 AI 助手宽度"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
        className="absolute inset-y-0 -left-1.5 z-sticky w-3 cursor-col-resize after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-transparent after:transition-colors hover:after:bg-gold/60 focus-visible:after:bg-gold"
      />
      <div className="min-h-0 flex-1">
        <AiPanel onClose={() => useAppStore.getState().setAiOpen(false)} />
      </div>
    </aside>
  );
}

/** 宽窗口独立停靠在右侧；窄窗口从侧边滑出，不与检查器重叠。1180–1439px 若两栏同时记录为开，优先保留检查器。 */
export function AiDock() {
  const docked = useDockedInspector();
  const dual = useDualRightDock();
  const open = useAppStore((state) => state.aiOpen);
  const inspectorOpen = useAppStore((state) => state.inspectorOpen);
  const peek = useAppStore((state) => state.aiPeek);
  const setPeek = useAppStore((state) => state.setAiPeek);

  if (docked) {
    const shown = open && (dual || !inspectorOpen);
    return shown ? <DockedAiPanel /> : null;
  }
  if (!peek) return null;
  return (
    <Dialog open onOpenChange={setPeek}>
      <SheetContent aria-label="AI 助手" hideClose>
        <div className="min-h-0 flex-1">
          <AiPanel onClose={() => setPeek(false)} />
        </div>
      </SheetContent>
    </Dialog>
  );
}

/** 顶栏里的 AI 助手独立开关；收起状态下若助手正在运行或等待确认，右上角显示金色提示点。 */
export function AiToggleButton() {
  const docked = useDockedInspector();
  const dual = useDualRightDock();
  const open = useAppStore((state) => state.aiOpen);
  const inspectorOpen = useAppStore((state) => state.inspectorOpen);
  const peek = useAppStore((state) => state.aiPeek);
  const busy = useAppStore((state) => state.aiBusy);
  const approval = useAppStore((state) => state.aiApproval);
  const shown = docked ? open && (dual || !inspectorOpen) : peek;
  const attention = !shown && (busy || approval !== null);

  return (
    <Tooltip label={shown ? "收起 AI 助手（Ctrl+Shift+A）" : "打开 AI 助手（Ctrl+Shift+A）"}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={shown ? "收起 AI 助手" : "打开 AI 助手"}
        aria-pressed={shown}
        onClick={toggleAiForViewport}
        className={cn(
          "relative gap-1.5 px-2",
          shown ? "bg-surface-3/80 text-gold-bright hover:text-gold-bright" : "text-ink-muted",
        )}
      >
        <Bot aria-hidden="true" />
        <span className="hidden md:inline">AI 助手</span>
        {attention && (
          <span
            aria-label="AI 助手运行中或等待确认"
            className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-gold-bright"
          />
        )}
      </Button>
    </Tooltip>
  );
}
