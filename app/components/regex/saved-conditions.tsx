"use client";

import { useEffect, useMemo, useState } from "react";
import { BookmarkPlus, MoreHorizontal, Pencil, RefreshCw, Trash2 } from "lucide-react";

import { hasConditions } from "../../../lib/stash-regex";
import { REGEX_ITEM_LABELS } from "../../../lib/stash-regex-data";
import { describeSaved, type SavedConditions } from "../../../lib/saved-conditions";
import { useAppStore } from "../../state/store";
import { Button, IconButton } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Skeleton } from "../ui/empty-state";
import { Panel } from "../ui/panel";

/**
 * 「常用条件」面板：只列当前物品保存的条件，换界石和碑牌各记各的。点一条就复原成这组条件；
 * 标题栏的「保存条件」把当前物品的条件存进来。
 */
export function SavedConditionsPanel() {
  const item = useAppStore((state) => state.regexItem);
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const list = useAppStore((state) => state.savedConditions);
  const busy = useAppStore((state) => state.savedBusy);
  const setDialog = useAppStore((state) => state.setSavedDialog);
  const [failed, setFailed] = useState(false);
  const hasAny = useMemo(() => hasConditions(conditions), [conditions]);

  const load = async () => {
    setFailed(false);
    setFailed(!(await useAppStore.getState().loadSavedConditions()));
  };
  useEffect(() => {
    void load();
  }, []);

  const entries = list?.filter((saved) => saved.item === item);

  return (
    <Panel
      title="常用条件"
      bodyClassName="p-2"
      actions={
        <Button variant="primary" size="sm" disabled={busy || !hasAny} onClick={() => setDialog({ kind: "save" })}>
          <BookmarkPlus aria-hidden="true" />
          保存条件
        </Button>
      }
    >
      {failed ? (
        <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-ember">
          <p role="alert">常用条件读取失败。</p>
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            重试
          </Button>
        </div>
      ) : list === undefined ? (
        <Skeleton className="h-10" />
      ) : !entries?.length ? (
        <p className="px-2 py-1.5 text-xs text-ink-faint">还没有保存的条件。</p>
      ) : (
        <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
          {entries.map((saved) => (
            <SavedRow key={saved.id} saved={saved} busy={busy} canUpdate={hasAny} />
          ))}
        </ul>
      )}
      <p className="px-2 pt-1 pb-1 text-xs leading-relaxed text-ink-muted">「保存条件」保存当前物品（{REGEX_ITEM_LABELS[item]}）的全部条件；点击条目即复原为该组条件。</p>
    </Panel>
  );
}

function SavedRow({ saved, busy, canUpdate }: { saved: SavedConditions; busy: boolean; canUpdate: boolean }) {
  const apply = useAppStore((state) => state.applySavedConditions);
  const update = useAppStore((state) => state.updateSavedConditions);
  const setDialog = useAppStore((state) => state.setSavedDialog);

  return (
    <li className="flex min-w-0 items-center gap-1 rounded-md border border-line bg-surface-2/50 transition-colors duration-150 hover:border-line-strong">
      <button
        type="button"
        aria-label={`复原常用条件 ${saved.name}`}
        onClick={() => apply(saved.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 rounded-md px-3 py-2 text-left transition-colors duration-150 hover:bg-surface-2"
      >
        <span className="min-w-0 truncate text-sm font-semibold text-ink">{saved.name}</span>
        <span className="shrink-0 text-xs text-ink-muted">{describeSaved(saved)}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label={`常用条件 ${saved.name} 的更多操作`} size="icon-sm" disabled={busy} className="mr-1 text-ink-muted">
            <MoreHorizontal aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled={!canUpdate} onSelect={() => void update(saved.id)}>
            <RefreshCw aria-hidden="true" />
            更新为当前条件
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog({ kind: "rename", id: saved.id })}>
            <Pencil aria-hidden="true" />
            重命名
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="danger" onSelect={() => setDialog({ kind: "remove", id: saved.id })}>
            <Trash2 aria-hidden="true" />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
