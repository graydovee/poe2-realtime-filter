"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ArrowRight, CheckCircle2, Download, Loader2, RefreshCw, Sparkles } from "lucide-react";

import { explain, isDesktop, isTauri, local } from "../../lib/desktop";
import {
  formatUpdateBytes,
  parseUpdateNotes,
  shouldAutoPromptUpdate,
  type DesktopUpdateState,
} from "../../lib/desktop-update";
import { useI18n } from "../hooks/use-i18n";
import { useAppStore } from "../state/store";
import { Alert } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog";
import { ProgressBar } from "./ui/progress";
import { toast } from "./ui/toast";
import { Tooltip } from "./ui/tooltip";

const CHECK_EVENT = "poe2:check-update";

/** 顶栏更新入口与推荐升级弹窗：支持启动与运行时检测、立即升级、下次再说和忽略当前版本。 */
export function DesktopUpdate() {
  const { t } = useI18n();
  const [update, setUpdate] = useState<DesktopUpdateState>();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [snoozedVersion, setSnoozedVersion] = useState<string | null>(null);

  const hydrated = useAppStore((state) => state.uiHydrated);
  const announcementOpen = useAppStore((state) => state.announcementOpen);
  const autoUpdate = useAppStore((state) => state.library?.autoUpdate ?? true);
  const ignoredVersion = useAppStore((state) => state.ignoredUpdateVersion);
  const setIgnoredVersion = useAppStore((state) => state.setIgnoredUpdateVersion);
  const notifiedReadyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    const onPayload = (payload: DesktopUpdateState) => {
      if (active) setUpdate(payload);
    };
    let cleanupListener = () => {};
    let readyPromise: Promise<unknown> = Promise.resolve();
    if (isTauri()) {
      const listener = listen<DesktopUpdateState>("app-update", ({ payload }) => onPayload(payload));
      readyPromise = listener.catch(() => {});
      cleanupListener = () => {
        void listener.then((unlisten) => unlisten()).catch(() => {});
      };
    } else {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void import("../dev/mock-events").then(({ subscribeMockEvent }) => {
        if (disposed) return;
        unlisten = subscribeMockEvent("app-update", (payload) => onPayload(payload as DesktopUpdateState));
      });
      cleanupListener = () => {
        disposed = true;
        unlisten?.();
      };
    }
    void readyPromise
      .then(() => local<DesktopUpdateState>("update_status"))
      .then((status) => {
        if (active) setUpdate(status);
      })
      .catch((error) => {
        if (active) setUpdate({ phase: "error", error: explain(error) });
      });
    const onCheck = () => void check(true);
    window.addEventListener(CHECK_EVENT, onCheck);
    return () => {
      active = false;
      window.removeEventListener(CHECK_EVENT, onCheck);
      cleanupListener();
    };
  }, []);

  // 关闭自动更新时，检测到新版本自动弹出推荐升级框；开启自动更新时静默后台下载，就绪后以轻提示告知。
  useEffect(() => {
    if (
      shouldAutoPromptUpdate({
        update,
        hydrated,
        announcementOpen,
        autoUpdate,
        ignoredVersion,
        snoozedVersion,
      })
    ) {
      setDialogOpen(true);
    }
  }, [update, hydrated, announcementOpen, autoUpdate, ignoredVersion, snoozedVersion]);

  useEffect(() => {
    if (!hydrated || !autoUpdate || update?.phase !== "ready" || !update.version) return;
    if (notifiedReadyRef.current === update.version) return;
    notifiedReadyRef.current = update.version;
    toast.success(t("common.update.toastDownloaded", { version: update.version }));
  }, [hydrated, autoUpdate, update?.phase, update?.version, t]);

  async function check(manual = true) {
    setUpdate((current) => ({ ...current, phase: "checking", error: undefined }));
    try {
      const status = await local<DesktopUpdateState>("check_update");
      setUpdate(status);
      if (status.phase === "available" || status.phase === "ready") {
        if (manual) setDialogOpen(true);
      } else if (manual && status.phase === "current") {
        toast.success(t("common.update.toastUpToDate"));
      } else if (manual && status.error) {
        toast.error(status.error);
      }
    } catch (error) {
      setUpdate((current) => ({
        ...current,
        phase: current?.phase === "checking" ? "idle" : (current?.phase ?? "idle"),
        error: explain(error),
      }));
      if (manual) toast.error(explain(error));
    }
  }

  async function act() {
    if (!update) return;
    const install = update.phase === "ready";
    if (update.version && ignoredVersion === update.version) setIgnoredVersion(null);
    setUpdate((current) => ({
      ...current,
      phase: install ? "installing" : "downloading",
      error: undefined,
    }));
    try {
      setUpdate(await local<DesktopUpdateState>(install ? "update_install" : "update_download"));
    } catch (error) {
      const message = explain(error);
      setUpdate((current) => ({
        ...current,
        phase: install ? "ready" : "available",
        error: message,
      }));
      toast.error(message);
    }
  }

  const notes = useMemo(() => parseUpdateNotes(update?.notes), [update?.notes]);

  if (!update) return null;
  const checking = update.phase === "checking";
  const ready = update.phase === "ready";
  const working = ["downloading", "verifying", "installing"].includes(update.phase);
  const available = ready || working || update.phase === "available";
  const received = update.receivedBytes ?? 0;
  const total = update.totalBytes || undefined;
  const percent = total ? Math.min(100, Math.round((received / total) * 100)) : undefined;

  const dismissLater = () => {
    if (update.version && (update.phase === "available" || update.phase === "ready")) {
      setSnoozedVersion(update.version);
    }
    setDialogOpen(false);
  };

  const ignoreCurrentVersion = () => {
    if (!update.version) return;
    setIgnoredVersion(update.version);
    setSnoozedVersion(update.version);
    setDialogOpen(false);
    toast.message(t("common.update.toastIgnored", { version: update.version }));
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) dismissLater();
    else setDialogOpen(true);
  };

  const workingLabel =
    update.phase === "downloading"
      ? t("common.update.phaseDownloading")
      : update.phase === "verifying"
        ? t("common.update.phaseVerifying")
        : t("common.update.phaseInstalling");

  const defaultHighlights = [
    t("common.update.defaultHighlights.sync"),
    t("common.update.defaultHighlights.stability"),
    t("common.update.defaultHighlights.preserve"),
  ];

  return (
    <>
      <div className="flex items-center gap-1.5">
        {available && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => setDialogOpen(true)}
            title={update.version ? t("common.update.newVersionTitle", { version: update.version }) : undefined}
          >
            {ready ? (
              <>
                <Download aria-hidden="true" />
                {autoUpdate ? t("common.update.restartToFinish") : t("common.update.installAndRestart")}
              </>
            ) : working ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                {workingLabel}
              </>
            ) : (
              <>
                <Download aria-hidden="true" />
                {update.version ? t("common.update.updateButtonVersion", { version: update.version }) : t("common.update.updateButton")}
              </>
            )}
          </Button>
        )}
        {update.phase === "downloading" && (
          <ProgressBar label={t("common.update.progressLabel")} className="h-1 w-20" value={total ? (received / total) * 100 : undefined} />
        )}
        <Tooltip label={ready ? t("common.update.tooltipReady", { version: update.version ?? "" }) : working ? t("common.update.tooltipWorking") : t("common.update.tooltipCheck")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("common.update.tooltipCheck")}
            disabled={checking || working || ready}
            onClick={() => void check(true)}
            className="text-ink-muted"
          >
            {checking || working ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
          </Button>
        </Tooltip>
      </div>

      <Dialog open={dialogOpen && available} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-lg gap-4">
          <div className="space-y-2 pr-8">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="gold">
                <Sparkles aria-hidden="true" className="size-3" />
                {t("common.update.badgeNewVersion")}
              </Badge>
              <Badge tone="sage">{t("common.update.badgeRecommended")}</Badge>
              {update.version && (
                <span className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-surface-2 px-2 py-0.5 font-mono text-xs text-ink-muted">
                  {update.currentVersion && (
                    <>
                      <span>v{update.currentVersion}</span>
                      <ArrowRight aria-hidden="true" className="size-3 text-ink-faint" />
                    </>
                  )}
                  <span className="font-semibold text-gold-bright">v{update.version}</span>
                </span>
              )}
            </div>
            <DialogTitle className="text-base font-semibold leading-snug text-ink">
              {ready
                ? autoUpdate
                  ? t("common.update.dialogTitleReadyAuto")
                  : t("common.update.dialogTitleReadyManual")
                : t("common.update.dialogTitleAvailable")}
            </DialogTitle>
            <DialogDescription className="text-sm leading-relaxed text-ink-muted">
              {t("common.update.dialogDescription")}
            </DialogDescription>
          </div>

          <section className="rounded-lg border border-line bg-surface-2/80 p-3.5">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
              <span aria-hidden="true" className="size-1.5 rotate-45 bg-gold" />
              <span>{notes.length ? t("common.update.sectionNotes") : t("common.update.sectionHighlights")}</span>
            </h3>
            <ul className="max-h-[34vh] space-y-1.5 overflow-y-auto pr-1 text-sm leading-relaxed text-ink-muted">
              {(notes.length ? notes : defaultHighlights).map((line, index) => (
                <li key={index} className="flex items-start gap-2">
                  <span aria-hidden="true" className="mt-2 size-1 shrink-0 rounded-full bg-gold/70" />
                  <span className="min-w-0">{line}</span>
                </li>
              ))}
            </ul>
          </section>

          {working && (
            <div className="space-y-2 rounded-lg border border-gold/30 bg-gold/5 p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-medium text-ink">
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin text-gold-bright" />
                  {update.phase === "downloading"
                    ? t("common.update.statusDownloading")
                    : update.phase === "verifying"
                      ? t("common.update.statusVerifying")
                      : t("common.update.statusInstalling")}
                </span>
                {update.phase === "downloading" && (
                  <span className="font-mono text-ink-muted">
                    {total
                      ? `${formatUpdateBytes(received)} / ${formatUpdateBytes(total)} (${percent}%)`
                      : formatUpdateBytes(received)}
                  </span>
                )}
              </div>
              <ProgressBar
                label={t("common.update.progressLabel")}
                className="h-1.5 w-full"
                value={update.phase === "downloading" ? (total ? (received / total) * 100 : undefined) : 100}
              />
              {update.phase === "downloading" && (
                <p className="text-xs text-ink-faint">{t("common.update.backgroundHint")}</p>
              )}
            </div>
          )}

          {ready && (
            <div className="flex items-start gap-2.5 rounded-lg border border-sage/35 bg-sage/10 px-3 py-2.5 text-sm text-ink">
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-sage" />
              <span>
                {autoUpdate
                  ? t("common.update.readyAutoNotice")
                  : t("common.update.readyManualNotice")}
              </span>
            </div>
          )}

          {update.error && <Alert tone="ember">{update.error}</Alert>}

          <DialogFooter className="flex-wrap items-center justify-between gap-3 border-t border-line pt-3 sm:justify-between">
            <div>
              {update.phase === "available" && update.version && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={ignoreCurrentVersion}
                  className="px-2 text-xs text-ink-faint hover:text-ink"
                >
                  {t("common.update.ignoreVersion")}
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button disabled={update.phase === "installing"} onClick={dismissLater}>
                {working ? t("common.update.backgroundDownload") : ready && autoUpdate ? t("common.update.restartLater") : t("common.update.remindLater")}
              </Button>
              <Button variant="primary" disabled={working} onClick={() => void act()}>
                {working ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden="true" />
                    {workingLabel}
                  </>
                ) : ready ? (
                  <>
                    <Download aria-hidden="true" />
                    {autoUpdate ? t("common.update.restartNow") : t("common.update.installAndRestart")}
                  </>
                ) : (
                  <>
                    <Download aria-hidden="true" />
                    {t("common.update.upgradeNow")}
                  </>
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
