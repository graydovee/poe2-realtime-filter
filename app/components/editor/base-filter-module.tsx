"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Download, FileSearch, FolderOpen, PackageSearch, Trash2 } from "lucide-react";

import { displayDirectory, explain, local } from "../../../lib/desktop";
import { formatDate } from "../../../lib/i18n/locale";
import type { BaseFilter, Locale } from "../../../lib/types";
import { useI18n } from "../../hooks/use-i18n";
import { i18n } from "../../i18n";
import { catalogItemLabel, profileVersionKey } from "../../state/catalog-view";
import { isDownloadCancelled, subscribeDownloadProgress, type DownloadProgress } from "../../state/downloads";
import { useAppStore } from "../../state/store";
import { Alert } from "../ui/alert";
import { Badge, Chip } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "../ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { CollapsiblePanel } from "../ui/panel";
import { ProgressBar } from "../ui/progress";
import { Switch } from "../ui/switch";

const sources = [{ id: "neversink", name: "NeverSink" }] as const;
type Source = (typeof sources)[number];
type Picker = { kind: "scan" } | { kind: "source" } | { kind: "versions"; source: Source };
/** 方案包导入的副本在这一组里列出，组名用内部标识，显示时再翻译。 */
const IMPORTED_GROUP = "__imported__";
/** 扫描结果比方案里存的来源多一个登记时间，只有副本带。 */
type ScannedFilter = BaseFilter & { registeredAt?: number };


/** 收起时最多展示多少个跳过的物品。 */
const PREVIEW_LIMIT = 12;

/** 基础过滤器的完整位置。只用作列表项的键和悬停提示，不直接显示在界面上。 */
function filterLocation(base: BaseFilter) {
  switch (base.kind) {
    case "local":
      return displayDirectory(base.path);
    case "subscribed":
      return `${base.directory}\\${base.entry}`;
    case "downloaded":
      return `${base.source} · ${base.version} · ${base.entry}`;
    case "imported":
      return `${base.id.slice(0, 8)} · ${base.entry}`;
  }
}

/** 基础过滤器的来源，一行简短说明，不含路径。 */
function filterSource(base: BaseFilter) {
  switch (base.kind) {
    case "local":
      return i18n.t("editor.base.sourceLocal");
    case "subscribed":
      return base.source === "online" ? i18n.t("editor.base.sourceOnline") : i18n.t("editor.base.sourceWegame");
    case "downloaded":
      return `${sources.find((source) => source.id === base.source)?.name ?? base.source} · ${base.version}`;
    case "imported":
      return i18n.t("editor.base.sourceImported");
  }
}

function itemLabel(id: string, locale: Locale) {
  const state = useAppStore.getState();
  const view = state.catalogViews[profileVersionKey(state.profile)] ?? Object.values(state.catalogViews)[0];
  return catalogItemLabel(view?.itemsById.get(id), locale, id);
}

const cancelledNotice = () => i18n.t("editor.base.cancelledNotice");

function byteSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.floor(bytes / 1024))} KB`;
}

/** 检查新版本时的进度说明；正在下载且知道总大小时带百分比。 */
function downloadStatus(progress: DownloadProgress | null): { text: string; percent?: number } {
  if (!progress) return { text: i18n.t("editor.base.connecting") };
  if (progress.state === "checking") return { text: i18n.t("editor.base.checking") };
  if (progress.state === "extracting") return { text: i18n.t("editor.base.extracting") };
  const received = byteSize(progress.received);
  if (progress.total === null || progress.total <= 0) return { text: i18n.t("editor.base.downloadingUnknown", { received }) };
  const percent = Math.min(100, Math.floor((progress.received / progress.total) * 100));
  return { text: i18n.t("editor.base.downloading", { received, total: byteSize(progress.total), percent }), percent };
}

/** 选择基础过滤器的对话框：列出游戏目录和方案包导入的过滤器，或选一个下载来源再选版本。 */
function BaseFilterDialog({ initial, onClose }: { initial: Picker; onClose: () => void }) {
  const { t, locale } = useI18n();
  const setBaseFilter = useAppStore((state) => state.setBaseFilter);
  const [picker, setPicker] = useState<Picker>(initial);
  const [options, setOptions] = useState<ScannedFilter[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [hideSubscriptions, setHideSubscriptions] = useState(true);
  /** 检查新版本期间的进度和已等待的秒数。 */
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  /** 正在检查新版本的来源。取消或关闭对话框后，它后来的结果不再采纳。 */
  const checking = useRef<string | null>(null);
  const attempt = useRef(0);

  const scan = useCallback(async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setOptions(await local<ScannedFilter[]>("scan_base_filters"));
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  const loadSource = useCallback(async (source: Source, cachedOnly: boolean) => {
    const run = ++attempt.current;
    const current = () => run === attempt.current;
    setBusy(true);
    setError("");
    setNotice("");
    setProgress(null);
    checking.current = cachedOnly ? null : source.id;
    setStartedAt(cachedOnly ? null : Date.now());
    try {
      if (cachedOnly) {
        setOptions([]);
      } else {
        // 已下载的版本先列出来，检查新版本期间就能直接选用。
        const cached = await local<BaseFilter[]>("source_filters", { source: source.id, cachedOnly: true });
        if (!current()) return;
        setOptions(cached);
      }
      const filters = await local<BaseFilter[]>("source_filters", { source: source.id, cachedOnly });
      if (!current()) return;
      setOptions(filters);
    } catch (cause) {
      if (!current()) return;
      const message = explain(cause);
      if (isDownloadCancelled(message)) {
        setNotice(cancelledNotice());
        return;
      }
      setError(message);
      if (!cachedOnly) {
        // 检查失败时退回到已下载的版本。
        try {
          const cached = await local<BaseFilter[]>("source_filters", { source: source.id, cachedOnly: true });
          if (!current()) return;
          setOptions(cached);
          if (cached.length) setNotice(t("editor.base.pickCached"));
        } catch {
          // 保留检查失败的错误信息。
        }
      }
    } finally {
      if (current()) {
        checking.current = null;
        setBusy(false);
        setProgress(null);
        setStartedAt(null);
      }
    }
  }, []);

  const cancel = useCallback(async () => {
    // 后面到达的结果不再采纳；后端收到取消后停止下载。
    attempt.current += 1;
    checking.current = null;
    setBusy(false);
    setProgress(null);
    setStartedAt(null);
    setNotice(cancelledNotice());
    try {
      await local("base_download_cancel");
    } catch {
      // 没有正在进行的下载。
    }
  }, []);

  useEffect(() => {
    if (initial.kind === "scan") void scan();
    else if (initial.kind === "versions") void loadSource(initial.source, false);
  }, [initial, scan, loadSource]);

  useEffect(
    () =>
      subscribeDownloadProgress((source, update) => {
        if (checking.current === source) setProgress(update);
      }),
    [],
  );

  useEffect(() => {
    if (startedAt === null) return;
    const tick = () => setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  const visibleOptions: ScannedFilter[] =
    picker.kind === "scan" && hideSubscriptions ? options.filter((option) => option.kind !== "subscribed") : options;
  const optionGroups = new Map<string, ScannedFilter[]>();
  for (const option of visibleOptions) {
    const version =
      option.kind === "imported" ? IMPORTED_GROUP : option.kind === "downloaded" ? option.version : "";
    const group = optionGroups.get(version);
    if (group) group.push(option);
    else optionGroups.set(version, [option]);
  }

  const title = picker.kind === "scan" ? t("editor.base.titleScan") : picker.kind === "source" ? t("editor.base.titleSource") : picker.source.name;
  const checkingRelease = busy && startedAt !== null;
  const status = downloadStatus(progress);
  // 一直没有进展时说明原因，并提醒可以先取消。
  const slow = checkingRelease && elapsed >= 8 && progress?.state !== "downloading";
  // 关闭对话框时顺带停止还没结束的检查。
  const close = () => {
    if (checking.current) void cancel();
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent aria-busy={busy || undefined}>
        <DialogHeader
          title={title}
          description={
            picker.kind === "scan" ? t("editor.base.descScan") : undefined
          }
        />
        {picker.kind === "source" ? (
          <div className="grid gap-2">
            {sources.map((source) => (
              <Button key={source.id} size="lg" className="justify-start" onClick={() => {
                setPicker({ kind: "versions", source });
                void loadSource(source, false);
              }}>
                <Download aria-hidden="true" />
                {t("editor.base.downloadFrom", { name: source.name })}
              </Button>
            ))}
          </div>
        ) : (
          <div className="grid gap-3">
            {picker.kind === "scan" && (
              <Switch label={t("editor.base.hideSubscriptions")} checked={hideSubscriptions} onCheckedChange={setHideSubscriptions} />
            )}
            {busy &&
              (checkingRelease ? (
                <div role="status" aria-live="polite" className="rounded-md border border-line bg-surface-2 px-3 py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 text-sm text-ink">{status.text}</span>
                    <span className="shrink-0 text-xs text-ink-faint tabular-nums">{t("editor.base.seconds", { count: elapsed })}</span>
                  </div>
                  {progress?.state === "downloading" && (
                    <ProgressBar label={t("editor.base.downloadProgress")} value={status.percent} className="mt-2 h-1.5 w-full" />
                  )}
                  {slow && (
                    <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
                      {t("editor.base.slowGithub")}
                    </p>
                  )}
                </div>
              ) : (
                <p role="status" className="text-sm text-ink-muted">
                  {t("editor.base.scanning")}
                </p>
              ))}
            {error && <Alert tone="ember">{error}</Alert>}
            {notice && <Alert tone="gold">{notice}</Alert>}
            {!busy && !error && !visibleOptions.length && (
              <p className="text-sm text-ink-muted">
                {picker.kind === "scan"
                  ? options.length
                    ? t("editor.base.showSubsHint")
                    : t("editor.base.noneFound")
                  : t("editor.base.noDownloaded")}
              </p>
            )}
            {(!busy || checkingRelease) && optionGroups.size > 0 && (
              <div className="max-h-[50dvh] space-y-4 overflow-y-auto overscroll-contain py-1 pr-2 [scrollbar-gutter:stable]">
                {[...optionGroups].map(([group, options]) => {
                  const names = new Map<string, number>();
                  for (const option of options) names.set(option.name, (names.get(option.name) ?? 0) + 1);
                  return (
                    <div key={group}>
                      {group && (
                        <h4 className="mb-2 text-xs font-medium text-ink-muted">
                          {group === IMPORTED_GROUP ? t("editor.base.groupImported") : t("editor.base.versionGroup", { version: group })}
                        </h4>
                      )}
                      <ul className="space-y-1" role="list">
                        {options.map((option) => {
                          const repeated = (names.get(option.name) ?? 0) > 1;
                          const detail =
                            option.kind === "subscribed"
                              ? option.source === "online" ? t("editor.base.sourceOnline") : t("editor.base.sourceWegame")
                              : option.kind === "downloaded" && repeated
                                ? option.entry.split("/").slice(0, -1).join("/") || t("editor.base.defaultDir")
                                // 同名的两份副本用登记日期区分。
                                : option.kind === "imported" && repeated && option.registeredAt
                                  ? t("editor.base.importedOn", { date: formatDate(new Date(option.registeredAt * 1000).toISOString(), locale) })
                                : undefined;
                          return (
                            <li key={filterLocation(option)}>
                              <button
                                type="button"
                                onClick={() => {
                                  // 登记时间只用于显示，方案里只存来源。
                                  const { registeredAt: _registered, ...base } = option;
                                  setBaseFilter(base);
                                  close();
                                }}
                                className="flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-md border border-line bg-surface-2 px-3 py-2 text-left transition-colors duration-150 hover:border-gold/50 hover:bg-surface-3"
                              >
                                <span className="max-w-full text-sm font-medium text-ink [overflow-wrap:anywhere]">{option.name}</span>
                                {detail && <span className="max-w-full text-xs text-ink-muted [overflow-wrap:anywhere]">{detail}</span>}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          {picker.kind === "versions" &&
            (checkingRelease ? (
              <Button onClick={() => void cancel()}>{t("editor.base.cancelDownload")}</Button>
            ) : (
              <Button disabled={busy} onClick={() => void loadSource(picker.source, false)}>
                {t("editor.base.recheck")}
              </Button>
            ))}
          <Button disabled={busy && !checkingRelease} onClick={close}>
            {t("editor.base.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 模块 ②：基础过滤器 + 跳过物品。不常用，默认折叠；需要处理时自动展开。 */
export function BaseFilterModule() {
  const { t, catalogLocale } = useI18n();
  const base = useAppStore((state) => state.profile.baseFilter);
  const hint = useAppStore((state) => state.profile.baseFilterHint);
  const skipped = useAppStore((state) => state.profile.skippedItemIds);
  const baseStylesError = useAppStore((state) => state.baseStylesError);
  const open = useAppStore((state) => state.baseFilterOpen);
  const setBaseFilterOpen = useAppStore((state) => state.setBaseFilterOpen);
  const setBaseFilter = useAppStore((state) => state.setBaseFilter);
  const openPicker = useAppStore((state) => state.openPicker);
  const clearSkipped = useAppStore((state) => state.clearSkipped);
  const [picker, setPicker] = useState<Picker>();
  const [fileBusy, setFileBusy] = useState(false);
  const [fileError, setFileError] = useState("");

  useEffect(() => {
    if (baseStylesError || (!base && hint)) setBaseFilterOpen(true);
  }, [baseStylesError, base, hint, setBaseFilterOpen]);

  const pickFile = async () => {
    setFileBusy(true);
    setFileError("");
    try {
      const selected = await local<BaseFilter | null>("pick_base_filter");
      if (selected) setBaseFilter(selected);
    } catch (cause) {
      setFileError(explain(cause));
    } finally {
      setFileBusy(false);
    }
  };

  return (
    <>
      <CollapsiblePanel
        id="module-base"
        open={open}
        onOpenChange={setBaseFilterOpen}
        title={t("editor.base.moduleTitle")}
        summary={
          <span className={hint && !base ? "text-ember" : undefined} title={base ? filterLocation(base) : undefined}>
            {base ? base.name : hint ? t("editor.base.pending") : t("editor.base.customOnly")}
          </span>
        }
        actions={base ? <Badge tone="muted">{t("editor.base.skipBadge", { count: skipped.length })}</Badge> : undefined}
        bodyClassName="space-y-4"
      >
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 basis-80">
            <p className="text-sm font-medium break-all text-ink" title={base ? filterLocation(base) : undefined}>
              {base?.name ?? (hint ? t("editor.base.selectBase") : t("editor.base.customOnly"))}
            </p>
            <p className="mt-0.5 text-xs break-all text-ink-muted">
              {base
                ? filterSource(base)
                : hint
                  ? t("editor.base.hintRef", { hint })
                  : t("editor.base.customOnlyDesc")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" onClick={() => setPicker({ kind: "scan" })}>
              <FileSearch aria-hidden="true" />
              {t("editor.base.pickExisting")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm">
                  <FolderOpen aria-hidden="true" />
                  {t("editor.base.otherSources")}
                  <ChevronDown aria-hidden="true" className="text-ink-muted" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem disabled={fileBusy} onSelect={() => void pickFile()}>
                  <FolderOpen aria-hidden="true" />
                  {t("editor.base.pickLocal")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPicker({ kind: "source" })}>
                  <Download aria-hidden="true" />
                  {t("editor.base.downloadFilter")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {(base || hint) && (
              <Button size="sm" variant="ghost" onClick={() => setBaseFilter()}>
                <Trash2 aria-hidden="true" />
                {t("editor.base.clearBase")}
              </Button>
            )}
          </div>
        </div>
        {(fileError || baseStylesError) && <Alert tone="ember">{fileError || baseStylesError}</Alert>}

        {base && (
          <div className="border-t border-line pt-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 basis-72">
                <h3 className="text-sm font-semibold text-ink">{t("editor.base.skipTitle")}</h3>
                <p className="mt-0.5 text-sm leading-relaxed text-ink-muted">
                  {t("editor.base.skipDesc")}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge tone="muted">{t("editor.base.skippedBadge", { count: skipped.length })}</Badge>
                <Button size="sm" onClick={() => openPicker("skipped")}>
                  <PackageSearch aria-hidden="true" />
                  {t("editor.base.editList")}
                </Button>
                {skipped.length > 0 && (
                  <Button size="sm" variant="ghost" onClick={clearSkipped}>
                    {t("editor.base.clearList")}
                  </Button>
                )}
              </div>
            </div>
            {skipped.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5" aria-label={t("editor.base.skippedAria")}>
                {skipped.slice(0, PREVIEW_LIMIT).map((id) => (
                  <Chip key={id} className="max-w-56">
                    {itemLabel(id, catalogLocale)}
                  </Chip>
                ))}
                {skipped.length > PREVIEW_LIMIT && <Chip>{t("editor.base.moreItems", { count: skipped.length - PREVIEW_LIMIT })}</Chip>}
              </div>
            )}
          </div>
        )}
      </CollapsiblePanel>
      {picker && <BaseFilterDialog initial={picker} onClose={() => setPicker(undefined)} />}
    </>
  );
}
