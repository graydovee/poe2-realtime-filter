"use client";

import Image from "next/image";
import { ArrowLeft, Megaphone, Pencil, Search } from "lucide-react";

import { ANNOUNCEMENTS, activeAnnouncements, unreadAnnouncements } from "../../../lib/announcements";
import { requestLeaveEditor } from "../../hooks/use-shortcuts";
import { SERVER_LABELS } from "../../../lib/desktop";
import type { UiLocale } from "../../../lib/locale";
import type { GameServer } from "../../../lib/types";
import { useAppStore } from "../../state/store";
import { DesktopUpdate } from "../desktop-update";
import { Badge, StatusDot } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { SegmentedControl } from "../ui/segmented";
import { Separator } from "../ui/separator";
import { Tooltip } from "../ui/tooltip";
import { AiToggleButton } from "./ai-dock";
import { InspectorToggleButton } from "./inspector";

const SERVERS = Object.entries(SERVER_LABELS).map(([value, label]) => ({ value: value as GameServer, label }));
const UI_LOCALES: { value: UiLocale; label: string }[] = [
  { value: "zh-CN", label: "简" },
  { value: "zh-TW", label: "繁" },
];

function LocaleControl() {
  const uiLocale = useAppStore((state) => state.uiLocale);
  const setUiLocale = useAppStore((state) => state.setUiLocale);
  return (
    <div data-no-locale-convert="" className="shrink-0">
      <SegmentedControl
        ariaLabel="界面语言"
        value={uiLocale}
        onValueChange={setUiLocale}
        options={UI_LOCALES}
      />
    </div>
  );
}

/** 服务器属于过滤器方案设置：在过滤器方案和地图碑牌工具里可切换，编辑中只读，避免编辑途中换环境。 */
function ServerControl() {
  const view = useAppStore((state) => state.view);
  const library = useAppStore((state) => state.library);
  const busy = useAppStore((state) => state.managerBusy);
  const profileServer = useAppStore((state) => state.profile.server) ?? "international";
  const selectServer = useAppStore((state) => state.selectServer);

  if (view === "editor") {
    return (
      <Tooltip label="服务器在过滤器方案里切换，编辑中不可更改">
        <Badge tone="muted" className="h-7 px-2 text-xs">
          {SERVER_LABELS[profileServer]}
        </Badge>
      </Tooltip>
    );
  }
  return (
    <SegmentedControl
      ariaLabel="游戏服务器"
      value={library?.server ?? "international"}
      onValueChange={(server) => void selectServer(server)}
      options={SERVERS}
      disabled={busy || !library}
    />
  );
}

/** 顶栏里平级的两个界面。当前界面的名字是标题，另一个是切换过去的按钮。 */
const TOP_LEVEL_VIEWS = [
  { id: "manager", label: "过滤器方案" },
  { id: "regex", label: "地图碑牌工具" },
] as const;

function TopLevelNavigation() {
  const view = useAppStore((state) => state.view);
  const setView = useAppStore((state) => state.setView);
  return (
    <nav aria-label="界面" className="flex min-w-0 items-center gap-0.5">
      {TOP_LEVEL_VIEWS.map((entry) =>
        entry.id === view ? (
          <h1 key={entry.id} aria-current="page" className="truncate whitespace-nowrap px-2.5 text-sm font-semibold text-ink">
            {entry.label}
          </h1>
        ) : (
          <Button key={entry.id} variant="ghost" size="sm" className="shrink-0 whitespace-nowrap text-ink-muted" onClick={() => setView(entry.id)}>
            {entry.label}
          </Button>
        ),
      )}
    </nav>
  );
}

/** 编辑器里的顶栏上下文：返回过滤器方案的按钮和方案名。 */
function EditorContext() {
  const schemeName = useAppStore((state) => state.schemeName);
  const schemeId = useAppStore((state) => state.schemeId);
  const dirty = useAppStore((state) => state.dirty);
  const schemeBusy = useAppStore((state) => state.schemeBusy);
  const requestSave = useAppStore((state) => state.requestSave);
  const setEditorDialog = useAppStore((state) => state.setEditorDialog);

  // 窄窗口里先收起状态徽标，给方案名留出截断空间。
  const badgeClassName = "hidden md:inline-flex";
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Button variant="ghost" size="sm" className="-ml-1.5 shrink-0 text-ink-muted" onClick={requestLeaveEditor}>
        <ArrowLeft aria-hidden="true" />
        过滤器方案
      </Button>
      <Separator />
      {/* 点方案名修改名称和描述；未保存的新方案还没有这两项，点了直接去保存。 */}
      <Tooltip label={schemeId ? "修改名称和描述" : "保存新方案"}>
        <Button
          variant="ghost"
          disabled={schemeBusy}
          onClick={() => (schemeId ? setEditorDialog("nameDescription") : requestSave())}
          className="h-auto min-w-0 max-w-full shrink gap-1.5 px-1.5 py-1 font-semibold text-ink"
        >
          <Pencil aria-hidden="true" className="text-ink-faint" />
          <span className="min-w-0 truncate">{schemeName || "未命名方案"}</span>
        </Button>
      </Tooltip>
      {!schemeId ? (
        <Badge tone="muted" className={badgeClassName}>
          <StatusDot tone="muted" />
          新方案
        </Badge>
      ) : dirty ? (
        <Badge tone="gold" className={badgeClassName}>
          <StatusDot tone="gold" />
          未保存
        </Badge>
      ) : (
        <Badge tone="muted" className={badgeClassName}>
          <StatusDot tone="sage" />
          已保存
        </Badge>
      )}
    </div>
  );
}

export function TopBar() {
  const view = useAppStore((state) => state.view);
  const setPaletteOpen = useAppStore((state) => state.setPaletteOpen);
  const dismissedAnnouncementIds = useAppStore((state) => state.dismissedAnnouncementIds);
  const openAnnouncements = useAppStore((state) => state.openAnnouncements);
  const hasAnnouncements = activeAnnouncements(ANNOUNCEMENTS).length > 0;
  const hasUnreadAnnouncement = unreadAnnouncements(ANNOUNCEMENTS, dismissedAnnouncementIds).length > 0;
  return (
    <header className="flex h-(--top-bar-height) shrink-0 items-center gap-3 border-b border-line bg-surface px-3">
      <div className="flex shrink-0 items-center gap-2.5">
        <Image src="/brand/poe2-filter.png" alt="" width={26} height={26} className="shrink-0 overflow-hidden rounded-md" unoptimized />
        <span className="hidden font-display text-sm font-semibold tracking-wide text-ink lg:inline">PoE2 Filter</span>
      </div>
      <Separator />
      {view === "editor" ? <EditorContext /> : <TopLevelNavigation />}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <LocaleControl />
        <ServerControl />
        <Separator />
        <DesktopUpdate />
        {hasAnnouncements && (
          <Tooltip label={hasUnreadAnnouncement ? "查看公告（有未读）" : "查看公告"}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="relative text-ink-muted"
              aria-label="查看公告"
              onClick={() => openAnnouncements("all")}
            >
              <Megaphone aria-hidden="true" />
              {hasUnreadAnnouncement && (
                <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-gold" />
              )}
            </Button>
          </Tooltip>
        )}
        <Tooltip label="命令面板">
          <Button
            variant="ghost"
            size="sm"
            className="text-ink-muted"
            aria-label="打开命令面板"
            onClick={() => setPaletteOpen(true)}
          >
            <Search aria-hidden="true" />
            <span className="hidden md:inline">搜索</span>
            <span className="hidden items-center gap-1 lg:flex">
              <Kbd>Ctrl</Kbd>
              <Kbd>K</Kbd>
            </span>
          </Button>
        </Tooltip>
        <AiToggleButton />
        <InspectorToggleButton />
        <span className="hidden pr-1 font-mono text-xs text-ink-faint xl:inline">v{process.env.NEXT_PUBLIC_APP_VERSION}</span>
      </div>
    </header>
  );
}
