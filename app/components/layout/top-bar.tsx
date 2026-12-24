"use client";

import Image from "next/image";
import { ArrowLeft, Check, Globe, Megaphone, Pencil, Search } from "lucide-react";

import { ANNOUNCEMENTS, activeAnnouncements, unreadAnnouncements } from "../../../lib/announcements";
import { getServerLabel } from "../../../lib/desktop";
import { UI_LOCALES, UI_LOCALE_AUTONYMS } from "../../../lib/i18n/locale";
import type { GameServer } from "../../../lib/types";
import { useI18n } from "../../hooks/use-i18n";
import { requestLeaveEditor } from "../../hooks/use-shortcuts";
import { useAppStore } from "../../state/store";
import { DesktopUpdate } from "../desktop-update";
import { Badge, StatusDot } from "../ui/badge";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Kbd } from "../ui/kbd";
import { SegmentedControl } from "../ui/segmented";
import { Separator } from "../ui/separator";
import { Tooltip } from "../ui/tooltip";
import { AiToggleButton } from "./ai-dock";
import { InspectorToggleButton } from "./inspector";

const SERVER_KEYS: readonly GameServer[] = ["international", "tencent"];

/** 服务器属于过滤器方案设置：在过滤器方案和地图碑牌工具里可切换，编辑中只读，避免编辑途中换环境。 */
function ServerControl() {
  const { t, locale } = useI18n();
  const view = useAppStore((state) => state.view);
  const library = useAppStore((state) => state.library);
  const busy = useAppStore((state) => state.managerBusy);
  const profileServer = useAppStore((state) => state.profile.server) ?? "international";
  const selectServer = useAppStore((state) => state.selectServer);
  const servers = SERVER_KEYS.map((value) => ({ value, label: getServerLabel(value, locale) }));

  if (view === "editor") {
    return (
      <Tooltip label={t("common.topBar.serverEditorTooltip")}>
        <Badge tone="muted" className="h-7 px-2 text-xs">
          {getServerLabel(profileServer, locale)}
        </Badge>
      </Tooltip>
    );
  }
  return (
    <SegmentedControl
      ariaLabel={t("common.topBar.serverAria")}
      value={library?.server ?? "international"}
      onValueChange={(server) => void selectServer(server)}
      options={servers}
      disabled={busy || !library}
    />
  );
}

function LanguageMenu() {
  const { t, locale, setUiLocale } = useI18n();
  return (
    <DropdownMenu>
      <Tooltip label={t("common.topBar.language")}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-ink-muted"
            aria-label={t("common.topBar.language")}
          >
            <Globe aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end">
        {UI_LOCALES.map((entry) => (
          <DropdownMenuItem key={entry} onSelect={() => setUiLocale(entry)}>
            <span className="flex w-4 shrink-0 items-center justify-center">
              {locale === entry && <Check aria-hidden="true" className="size-3.5 text-gold-bright" />}
            </span>
            <span>{UI_LOCALE_AUTONYMS[entry]}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 顶栏里平级的两个界面。当前界面的名字是标题，另一个是切换过去的按钮。 */
function TopLevelNavigation() {
  const { t } = useI18n();
  const view = useAppStore((state) => state.view);
  const setView = useAppStore((state) => state.setView);
  const topLevelViews = [
    { id: "manager", label: t("common.nav.manager") },
    { id: "regex", label: t("common.nav.regex") },
  ] as const;
  return (
    <nav aria-label={t("common.nav.ariaLabel")} className="flex min-w-0 items-center gap-0.5">
      {topLevelViews.map((entry) =>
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
  const { t } = useI18n();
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
        {t("common.nav.manager")}
      </Button>
      <Separator />
      {/* 点方案名修改名称和描述；未保存的新方案还没有这两项，点了直接去保存。 */}
      <Tooltip label={schemeId ? t("common.topBar.editSchemeInfo") : t("common.topBar.saveNewScheme")}>
        <Button
          variant="ghost"
          disabled={schemeBusy}
          onClick={() => (schemeId ? setEditorDialog("nameDescription") : requestSave())}
          className="h-auto min-w-0 max-w-full shrink gap-1.5 px-1.5 py-1 font-semibold text-ink"
        >
          <Pencil aria-hidden="true" className="text-ink-faint" />
          <span className="min-w-0 truncate">{schemeName || t("common.topBar.unnamedScheme")}</span>
        </Button>
      </Tooltip>
      {!schemeId ? (
        <Badge tone="muted" className={badgeClassName}>
          <StatusDot tone="muted" />
          {t("common.topBar.statusNew")}
        </Badge>
      ) : dirty ? (
        <Badge tone="gold" className={badgeClassName}>
          <StatusDot tone="gold" />
          {t("common.topBar.statusUnsaved")}
        </Badge>
      ) : (
        <Badge tone="muted" className={badgeClassName}>
          <StatusDot tone="sage" />
          {t("common.topBar.statusSaved")}
        </Badge>
      )}
    </div>
  );
}

export function TopBar() {
  const { t } = useI18n();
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
        <ServerControl />
        <Separator />
        <DesktopUpdate />
        {hasAnnouncements && (
          <Tooltip label={hasUnreadAnnouncement ? t("common.topBar.announcementsUnread") : t("common.topBar.announcements")}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="relative text-ink-muted"
              aria-label={t("common.topBar.announcements")}
              onClick={() => openAnnouncements("all")}
            >
              <Megaphone aria-hidden="true" />
              {hasUnreadAnnouncement && (
                <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-gold" />
              )}
            </Button>
          </Tooltip>
        )}
        <LanguageMenu />
        <Tooltip label={t("common.topBar.commandPalette")}>
          <Button
            variant="ghost"
            size="sm"
            className="text-ink-muted"
            aria-label={t("common.topBar.openCommandPalette")}
            onClick={() => setPaletteOpen(true)}
          >
            <Search aria-hidden="true" />
            <span className="hidden md:inline">{t("common.topBar.search")}</span>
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
