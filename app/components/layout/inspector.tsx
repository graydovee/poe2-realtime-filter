"use client";

import { useEffect, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PanelRightClose, PanelRightOpen, X } from "lucide-react";

import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { toggleInspectorForViewport, useAppStore, useDockedInspector, useDualRightDock } from "../../state/store";
import { EditorInspector } from "../editor/editor-inspector";
import { ManagerInspector } from "../manager/manager-inspector";
import { RegexInspector } from "../regex/regex-inspector";
import { Button, IconButton } from "../ui/button";
import { Dialog, SheetContent } from "../ui/dialog";
import { Tooltip } from "../ui/tooltip";

const MIN_WIDTH = 280;
const MAX_WIDTH = 440;

function InspectorBody() {
  const view = useAppStore((state) => state.view);
  if (view === "editor") return <EditorInspector />;
  if (view === "regex") return <RegexInspector />;
  return <ManagerInspector />;
}

/** 停靠在右侧的检查器：拖动左侧分隔条或在其上按左右方向键调整宽度。 */
function DockedInspector({ rightOffset }: { rightOffset: number }) {
  const { t } = useI18n();
  const width = useAppStore((state) => state.inspectorWidth);
  const setWidth = useAppStore((state) => state.setInspectorWidth);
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

  // 宽屏与 AI 助手并排停靠时，扣除右侧 AI 助手宽度再计算检查器宽度。
  const resize = (clientX: number) =>
    setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - rightOffset - clientX)));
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
    <aside aria-label={t("common.inspector.title")} className="relative flex shrink-0 flex-col border-l border-line bg-surface" style={{ width }}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("common.inspector.resizeAria")}
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
        className="absolute inset-y-0 -left-1.5 z-sticky w-3 cursor-col-resize after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-transparent after:transition-colors hover:after:bg-gold/60 focus-visible:after:bg-gold"
      />
      <InspectorHeader title={t("common.inspector.title")} onClose={() => useAppStore.getState().setInspectorOpen(false)} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <InspectorBody />
      </div>
    </aside>
  );
}

/** 宽窗口停靠在右侧；窄窗口默认收起，点按钮后从侧边滑出。 */
export function InspectorDock() {
  const { t } = useI18n();
  const docked = useDockedInspector();
  const dual = useDualRightDock();
  const open = useAppStore((state) => state.inspectorOpen);
  const aiOpen = useAppStore((state) => state.aiOpen);
  const aiWidth = useAppStore((state) => state.aiWidth);
  const peek = useAppStore((state) => state.inspectorPeek);
  const setPeek = useAppStore((state) => state.setInspectorPeek);

  if (docked) {
    return open ? <DockedInspector rightOffset={dual && aiOpen ? aiWidth : 0} /> : null;
  }
  if (!peek) return null;
  return (
    <Dialog open onOpenChange={setPeek}>
      <SheetContent aria-label={t("common.inspector.title")} hideClose>
        <InspectorHeader title={t("common.inspector.title")} onClose={() => setPeek(false)} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <InspectorBody />
        </div>
      </SheetContent>
    </Dialog>
  );
}

export function InspectorToggleButton() {
  const { t } = useI18n();
  const docked = useDockedInspector();
  const open = useAppStore((state) => state.inspectorOpen);
  const peek = useAppStore((state) => state.inspectorPeek);
  const shown = docked ? open : peek;
  return (
    <Tooltip label={shown ? t("common.inspector.collapseTooltip") : t("common.inspector.expandTooltip")}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={shown ? t("common.inspector.collapse") : t("common.inspector.expand")}
        aria-pressed={shown}
        onClick={toggleInspectorForViewport}
        className={cn(shown ? "bg-surface-3/80 text-gold-bright hover:text-gold-bright" : "text-ink-muted")}
      >
        {shown ? <PanelRightClose aria-hidden="true" /> : <PanelRightOpen aria-hidden="true" />}
      </Button>
    </Tooltip>
  );
}

export function InspectorHeader({ title, onClose }: { title: string; onClose?: () => void }) {
  const { t } = useI18n();
  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line pr-2 pl-4">
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {onClose && (
        <IconButton label={t("common.inspector.collapse")} size="icon-sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      )}
    </header>
  );
}
