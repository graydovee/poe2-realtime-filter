"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Megaphone } from "lucide-react";

import {
  ANNOUNCEMENTS,
  activeAnnouncements,
  localizeAnnouncement,
  unreadAnnouncements,
  type Announcement,
  type AnnouncementCategory,
} from "../../lib/announcements";
import { useI18n } from "../hooks/use-i18n";
import { useAppStore } from "../state/store";
import { Alert } from "./ui/alert";
import { Badge, type BadgeTone } from "./ui/badge";
import { Button, IconButton } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog";

const CATEGORY_TONE: Record<AnnouncementCategory, BadgeTone> = {
  version: "gold",
  notice: "sage",
  maintenance: "ember",
};

/** 启动公告与历史公告弹窗：支持多条公告切换，以及按条勾选「下次不再提示」。 */
export function AnnouncementDialog() {
  const { t, locale } = useI18n();
  const open = useAppStore((state) => state.announcementOpen);
  const mode = useAppStore((state) => state.announcementMode);
  const activeId = useAppStore((state) => state.activeAnnouncementId);
  const dismissedIds = useAppStore((state) => state.dismissedAnnouncementIds);
  const closeAnnouncements = useAppStore((state) => state.closeAnnouncements);
  const setActiveAnnouncementId = useAppStore((state) => state.setActiveAnnouncementId);
  const setAnnouncementDismissed = useAppStore((state) => state.setAnnouncementDismissed);

  const checkboxId = useId();
  const [sessionIds, setSessionIds] = useState<string[]>([]);
  const [dontShowAgain, setDontShowAgain] = useState(false);

  // 打开弹窗时固定本次要浏览的公告列表，避免勾选「下次不再提示」时当前列表发生跳动。
  useEffect(() => {
    if (!open) return;
    const state = useAppStore.getState();
    const list =
      state.announcementMode === "startup"
        ? unreadAnnouncements(ANNOUNCEMENTS, state.dismissedAnnouncementIds)
        : activeAnnouncements(ANNOUNCEMENTS);
    setSessionIds(list.map((entry) => entry.id));
  }, [open, mode]);

  const items = useMemo<Announcement[]>(() => {
    if (sessionIds.length) {
      const byId = new Map(ANNOUNCEMENTS.map((entry) => [entry.id, entry]));
      return sessionIds.map((id) => byId.get(id)).filter((entry): entry is Announcement => Boolean(entry));
    }
    return mode === "startup"
      ? unreadAnnouncements(ANNOUNCEMENTS, dismissedIds)
      : activeAnnouncements(ANNOUNCEMENTS);
  }, [sessionIds, mode, dismissedIds]);

  const currentIndex = useMemo(() => {
    if (!items.length) return -1;
    const found = activeId ? items.findIndex((entry) => entry.id === activeId) : 0;
    return found >= 0 ? found : 0;
  }, [items, activeId]);

  const current = currentIndex >= 0 ? items[currentIndex] : undefined;

  const currentId = current?.id;

  useEffect(() => {
    if (!open || !currentId) return;
    setDontShowAgain(useAppStore.getState().dismissedAnnouncementIds.includes(currentId));
  }, [open, currentId]);

  const commitCurrent = () => {
    if (!current) return;
    setAnnouncementDismissed(current.id, dontShowAgain);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      commitCurrent();
      closeAnnouncements();
    }
  };

  const stepAnnouncement = (delta: number) => {
    if (items.length <= 1 || currentIndex < 0) return;
    commitCurrent();
    const nextIndex = (currentIndex + delta + items.length) % items.length;
    setActiveAnnouncementId(items[nextIndex].id);
  };

  if (!current) return null;

  const localized = localizeAnnouncement(current, locale);
  const tone = CATEGORY_TONE[localized.category] ?? "sage";
  const badgeText = localized.badge || t(`common.announcements.category.${localized.category}`);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-xl gap-4">
        <div className="space-y-2 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={tone}>
              <Megaphone aria-hidden="true" className="size-3" />
              {badgeText}
            </Badge>
            {localized.version && (
              <Badge tone="muted" className="font-mono">
                {localized.version}
              </Badge>
            )}
            <span className="font-mono text-xs text-ink-faint">{localized.publishedAt}</span>
          </div>
          <DialogTitle className="text-base leading-snug font-semibold text-ink">{localized.title}</DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-ink-muted">{localized.summary}</DialogDescription>
        </div>

        <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
          {localized.sections.map((section) => (
            <section
              key={section.title}
              className="rounded-lg border border-line bg-surface-2/80 p-3.5"
            >
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
                <span aria-hidden="true" className="size-1.5 rotate-45 bg-gold" />
                <span>{section.title}</span>
              </h3>
              <ul className="space-y-1.5 text-sm leading-relaxed text-ink-muted">
                {section.items.map((item, index) => (
                  <li key={`${section.title}-${index}`} className="flex items-start gap-2">
                    <span aria-hidden="true" className="mt-2 size-1 shrink-0 rounded-full bg-ink-faint" />
                    <span className="min-w-0">
                      {item.label && <strong className="font-medium text-ink">{item.label}{locale === "en-US" ? ": " : "："}</strong>}
                      {item.text}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}

          {localized.note && <Alert tone="gold">{localized.note}</Alert>}
        </div>

        <DialogFooter className="justify-between gap-3">
          <label
            htmlFor={checkboxId}
            className="flex cursor-pointer items-center gap-2 text-sm text-ink-muted select-none hover:text-ink"
          >
            <Checkbox
              id={checkboxId}
              checked={dontShowAgain}
              onCheckedChange={(checked) => setDontShowAgain(checked === true)}
            />
            <span>{t("common.announcements.dontShowAgain")}</span>
          </label>

          <div className="flex items-center gap-2">
            {items.length > 1 && (
              <div className="flex items-center gap-1 pr-1">
                <IconButton label={t("common.announcements.prev")} size="icon-sm" onClick={() => stepAnnouncement(-1)}>
                  <ChevronLeft aria-hidden="true" />
                </IconButton>
                <span className="min-w-10 text-center font-mono text-xs text-ink-muted">
                  {currentIndex + 1} / {items.length}
                </span>
                <IconButton label={t("common.announcements.next")} size="icon-sm" onClick={() => stepAnnouncement(1)}>
                  <ChevronRight aria-hidden="true" />
                </IconButton>
              </div>
            )}
            <Button variant="primary" onClick={() => handleOpenChange(false)}>
              {t("common.announcements.gotIt")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
