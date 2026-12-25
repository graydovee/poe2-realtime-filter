import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "../../../lib/cn";

/** 标题前的小菱形，是界面里唯一的装饰图形。 */
export function Ornament({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 8 8" aria-hidden="true" className={cn("size-2 shrink-0 text-gold/70", className)}>
      <path d="M4 0 8 4 4 8 0 4Z" fill="currentColor" />
    </svg>
  );
}

type PanelProps = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  title?: ReactNode;
  description?: ReactNode;
  /** 标题栏右侧的操作区。 */
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
};

export function Panel({ title, description, actions, children, className, bodyClassName, ...rest }: PanelProps) {
  return (
    <section
      className={cn("min-w-0 rounded-lg border border-line bg-surface shadow-panel", className)}
      {...rest}
    >
      {(title || actions) && (
        <header className="flex min-h-11 items-center justify-between gap-3 border-b border-line px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Ornament />
            <div className="min-w-0">
              {title && <h2 className="truncate text-sm leading-snug font-semibold text-ink">{title}</h2>}
              {description && <p className="truncate text-xs text-ink-muted">{description}</p>}
            </div>
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
        </header>
      )}
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

/** 可折叠面板：左侧标题与摘要点击展开或收起，右侧 `actions` 独立排列（可放置开关或状态徽标，点击开关不会误触折叠）。 */
export function CollapsiblePanel({
  open,
  onOpenChange,
  title,
  summary,
  actions,
  children,
  className,
  bodyClassName,
  ...rest
}: Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  summary?: ReactNode;
  /** 标题栏右侧的状态徽标或快捷开关。 */
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn("min-w-0 rounded-lg border bg-surface shadow-panel", open ? "border-line" : "border-line/80", className)}
      {...rest}
    >
      <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className="group flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left transition-colors duration-150 hover:text-gold-bright"
        >
          <Ornament />
          <span className="truncate text-sm leading-snug font-semibold text-ink">{title}</span>
          {summary && <span className="min-w-0 truncate text-sm text-ink-muted">{summary}</span>}
          {!actions && (
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "ml-auto size-4 shrink-0 text-ink-muted transition-transform duration-200 ease-out group-hover:text-ink",
                open && "rotate-180",
              )}
            />
          )}
        </button>
        {actions && (
          <div className="flex shrink-0 items-center gap-2.5">
            {actions}
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={() => onOpenChange(!open)}
              className="grid size-6 cursor-pointer place-items-center rounded-sm text-ink-muted transition-colors duration-150 hover:bg-surface-2 hover:text-ink"
            >
              <ChevronDown
                aria-hidden="true"
                className={cn("size-4 transition-transform duration-200 ease-out", open && "rotate-180")}
              />
            </button>
          </div>
        )}
      </div>
      {open && <div className={cn("border-t border-line p-4", bodyClassName)}>{children}</div>}
    </section>
  );
}
