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
import { useAppStore } from "../state/store";
import { Alert } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog";
import { ProgressBar } from "./ui/progress";
import { toast } from "./ui/toast";
import { Tooltip } from "./ui/tooltip";

const CHECK_EVENT = "poe2:check-update";

const DEFAULT_HIGHLIGHTS = [
  "同步最新赛季物品目录、基础过滤器兼容与规则修复。",
  "修复已知稳定性问题，提升方案管理与实时刷新体验。",
  "升级过程自动保留全部本地方案、规则配置与行情设置。",
];

/** 顶栏更新入口与推荐升级弹窗：支持启动与运行时检测、立即升级、下次再说和忽略当前版本。 */
export function DesktopUpdate() {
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
    toast.success(`新版本 v${update.version} 已下载，下次重启客户端将自动更新`);
  }, [hydrated, autoUpdate, update?.phase, update?.version]);

  async function check(manual = true) {
    setUpdate((current) => ({ ...current, phase: "checking", error: undefined }));
    try {
      const status = await local<DesktopUpdateState>("check_update");
      setUpdate(status);
      if (status.phase === "available" || status.phase === "ready") {
        if (manual) setDialogOpen(true);
      } else if (manual && status.phase === "current") {
        toast.success("已是最新版本");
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
    toast.message(`已忽略 v${update.version}，发布更新版本时会再次提醒`);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) dismissLater();
    else setDialogOpen(true);
  };

  const workingLabel =
    update.phase === "downloading"
      ? "正在下载…"
      : update.phase === "verifying"
        ? "正在校验…"
        : "正在安装…";

  return (
    <>
      <div className="flex items-center gap-1.5">
        {available && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => setDialogOpen(true)}
            title={update.version ? `发现新版本 ${update.version}` : undefined}
          >
            {ready ? (
              <>
                <Download aria-hidden="true" />
                {autoUpdate ? "重启完成更新" : "安装并重启"}
              </>
            ) : working ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                {workingLabel}
              </>
            ) : (
              <>
                <Download aria-hidden="true" />
                更新{update.version ? ` ${update.version}` : ""}
              </>
            )}
          </Button>
        )}
        {update.phase === "downloading" && (
          <ProgressBar label="更新下载进度" className="h-1 w-20" value={total ? (received / total) * 100 : undefined} />
        )}
        <Tooltip label={ready ? `新版本 ${update.version ?? ""} 已就绪` : working ? "正在更新…" : "检查更新"}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="检查更新"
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
                发现新版本
              </Badge>
              <Badge tone="sage">推荐升级</Badge>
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
                  ? "新版本已就绪，重启后将自动完成更新"
                  : "新版本已就绪，立即安装并重启"
                : "检测到新版本，建议立即升级"}
            </DialogTitle>
            <DialogDescription className="text-sm leading-relaxed text-ink-muted">
              保持客户端为最新版本可及时获得游戏目录适配、规则修复与体验优化，升级会完整保留你的全部本地方案与设置。
            </DialogDescription>
          </div>

          <section className="rounded-lg border border-line bg-surface-2/80 p-3.5">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
              <span aria-hidden="true" className="size-1.5 rotate-45 bg-gold" />
              <span>{notes.length ? "本次更新内容" : "为什么推荐升级"}</span>
            </h3>
            <ul className="max-h-[34vh] space-y-1.5 overflow-y-auto pr-1 text-sm leading-relaxed text-ink-muted">
              {(notes.length ? notes : DEFAULT_HIGHLIGHTS).map((line, index) => (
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
                    ? "正在下载更新包…"
                    : update.phase === "verifying"
                      ? "正在校验安装包签名…"
                      : "正在启动安装程序…"}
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
                label="更新下载进度"
                className="h-1.5 w-full"
                value={update.phase === "downloading" ? (total ? (received / total) * 100 : undefined) : 100}
              />
              {update.phase === "downloading" && (
                <p className="text-xs text-ink-faint">关闭窗口后仍会在后台继续下载，可在顶栏随时查看进度。</p>
              )}
            </div>
          )}

          {ready && (
            <div className="flex items-start gap-2.5 rounded-lg border border-sage/35 bg-sage/10 px-3 py-2.5 text-sm text-ink">
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-sage" />
              <span>
                {autoUpdate
                  ? "更新包已下载并完成签名校验，下次重启客户端时会自动完成更新，也可以现在点击「立即重启更新」。"
                  : "更新包已下载并完成签名校验，点击「安装并重启」即可完成升级。"}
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
                  忽略当前版本
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button disabled={update.phase === "installing"} onClick={dismissLater}>
                {working ? "后台下载" : ready && autoUpdate ? "稍后重启" : "下次再说"}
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
                    {autoUpdate ? "立即重启更新" : "安装并重启"}
                  </>
                ) : (
                  <>
                    <Download aria-hidden="true" />
                    立即升级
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
