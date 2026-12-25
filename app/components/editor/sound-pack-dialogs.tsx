"use client";

import { useEffect, useMemo, useState } from "react";
import { FileArchive, PackagePlus } from "lucide-react";

import { cn } from "../../../lib/cn";
import { explain, exportSoundPack, fileToBase64 } from "../../../lib/desktop";
import { customSoundOptions } from "../../../lib/sound-library";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import type { SoundPackConflictMode, SoundPackImportMode, SoundPackMergeMode } from "../../state/types";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Disclosure } from "../ui/collapsible";
import { ConfirmDialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { SegmentedControl } from "../ui/segmented";
import { toast } from "../ui/toast";

const AUDIO_TOTAL_LIMIT = 32 * 1024 * 1024;

function formatByteSize(bytes: number): string {
  if (bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 导出音效包对话框：支持打包方案音频文件、自定义音效配置，以及提取基础过滤器自带的音频文件与通货映射。 */
function ExportSoundPackDialog() {
  const { t } = useI18n();
  const open = useAppStore((state) => state.soundPackExportOpen);
  const setOpen = useAppStore((state) => state.setSoundPackExportOpen);
  const schemeId = useAppStore((state) => state.schemeId);
  const schemeName = useAppStore((state) => state.schemeName);
  const profile = useAppStore((state) => state.profile);
  const customSounds = useAppStore((state) => state.customSounds);
  const storedSoundMeta = useAppStore((state) => state.storedSoundMeta);
  const dirtySoundNames = useAppStore((state) => state.dirtySoundNames);
  const schemeSoundNames = useAppStore((state) => state.schemeSoundNames);
  const baseSoundInspection = useAppStore((state) => state.baseSoundInspection);
  const baseSoundLoading = useAppStore((state) => state.baseSoundLoading);
  const loadBaseSoundInspection = useAppStore((state) => state.loadBaseSoundInspection);

  const [title, setTitle] = useState("");
  const [includeSchemeSounds, setIncludeSchemeSounds] = useState(true);
  const [includeBaseSounds, setIncludeBaseSounds] = useState(false);
  const [includeBaseMappings, setIncludeBaseMappings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const base = profile.baseFilter;
  const displaySchemeName = schemeName.trim() || t("editor.workspace.unnamed");

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setIncludeSchemeSounds(true);
    setIncludeBaseSounds(false);
    setIncludeBaseMappings(false);
    setBusy(false);
    setError("");
    if (base && !baseSoundInspection && !baseSoundLoading) {
      void loadBaseSoundInspection();
    }
  }, [open, base, baseSoundInspection, baseSoundLoading, loadBaseSoundInspection]);

  const schemeOptions = useMemo(
    () => customSoundOptions(profile.rules, customSounds, profile.overlays, profile.unifiedSounds?.entries, storedSoundMeta),
    [profile.rules, customSounds, profile.overlays, profile.unifiedSounds?.entries, storedSoundMeta],
  );
  const schemeBytes = useMemo(() => schemeOptions.reduce((sum, option) => sum + option.size, 0), [schemeOptions]);
  const unifiedEntries = profile.unifiedSounds?.entries ?? [];
  const hasSchemeContent = schemeOptions.length > 0 || unifiedEntries.length > 0;

  const baseFiles = baseSoundInspection?.files ?? [];
  const baseBytes = baseSoundInspection?.totalBytes ?? 0;
  const baseMappings = baseSoundInspection?.currencyMappings ?? [];
  const hasBaseFiles = Boolean(base) && !baseSoundLoading && baseFiles.length > 0;

  // 若方案自身没有任何音频或自定义音效，而当前基础过滤器检测到音频文件，自动勾选基础过滤器音效。
  useEffect(() => {
    if (open && !hasSchemeContent && hasBaseFiles) {
      setIncludeSchemeSounds(false);
      setIncludeBaseSounds(true);
    }
  }, [open, hasSchemeContent, hasBaseFiles]);

  const estimatedFiles =
    (includeSchemeSounds ? schemeOptions.length : 0) + (includeBaseSounds && hasBaseFiles ? baseFiles.length : 0);
  const estimatedBytes =
    (includeSchemeSounds ? schemeBytes : 0) + (includeBaseSounds && hasBaseFiles ? baseBytes : 0);
  const estimatedMappings =
    (includeSchemeSounds ? unifiedEntries.length : 0) +
    (includeBaseSounds && includeBaseMappings && hasBaseFiles ? baseMappings.length : 0);
  const overLimit = estimatedBytes > AUDIO_TOTAL_LIMIT;
  const nothingSelected = estimatedFiles === 0 && estimatedMappings === 0;

  async function handleExport() {
    if (busy || nothingSelected || overLimit) return;
    setBusy(true);
    setError("");
    try {
      const draftSounds: Record<string, string> = {};
      if (includeSchemeSounds) {
        for (const option of schemeOptions) {
          if (option.file && (!schemeId || dirtySoundNames[option.fileName])) {
            draftSounds[option.fileName] = await fileToBase64(option.file);
          }
        }
      }
      const saved = await exportSoundPack({
        schemeId,
        schemeName: displaySchemeName,
        title: title.trim() || null,
        base: base ?? null,
        league: profile.league || null,
        includeSchemeSounds,
        includeBaseSounds: includeBaseSounds && hasBaseFiles,
        includeBaseMappings: includeBaseSounds && includeBaseMappings && hasBaseFiles,
        unifiedSounds: includeSchemeSounds ? profile.unifiedSounds ?? null : null,
        draftSounds,
        schemeSoundNames: [...new Set([...schemeSoundNames, ...schemeOptions.map((option) => option.fileName)])],
      });
      if (saved) {
        setOpen(false);
        toast.success(
          title.trim()
            ? t("editor.soundPack.toastExportedNamed", { name: title.trim() })
            : t("editor.soundPack.toastExported"),
        );
      }
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) setOpen(false);
      }}
      busy={busy}
      size="md"
      title={t("editor.soundPack.exportTitle")}
      description={t("editor.soundPack.exportDesc")}
      footer={
        <>
          <Button disabled={busy} onClick={() => setOpen(false)}>
            {t("common.actions.cancel")}
          </Button>
          <Button variant="primary" disabled={busy || nothingSelected || overLimit} onClick={() => void handleExport()}>
            <FileArchive aria-hidden="true" />
            {busy ? t("editor.soundPack.exporting") : t("editor.soundPack.exportAction")}
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-4">
        <Field label={t("editor.soundPack.nameLabel")} hint={t("editor.soundPack.nameHint", { name: displaySchemeName })}>
          <Input
            maxLength={80}
            value={title}
            disabled={busy}
            placeholder={t("editor.soundPack.namePlaceholder", { name: displaySchemeName })}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>

        <div className="space-y-2">
          <h4 className="text-xs font-medium text-ink-muted">{t("editor.soundPack.contentHeading")}</h4>

          <label
            className={cn(
              "flex items-start gap-2.5 rounded-md border px-3 py-2.5 transition-colors duration-150",
              !hasSchemeContent
                ? "cursor-not-allowed border-line/60 bg-bg/50 opacity-60"
                : includeSchemeSounds
                  ? "cursor-pointer border-gold/45 bg-gold/6"
                  : "cursor-pointer border-line bg-surface-2 hover:border-line-strong",
            )}
          >
            <Checkbox
              className="mt-0.5"
              checked={includeSchemeSounds && hasSchemeContent}
              disabled={busy || !hasSchemeContent}
              onCheckedChange={(checked) => setIncludeSchemeSounds(checked === true)}
            />
            <span className="min-w-0 flex-1 space-y-1">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink">{t("editor.soundPack.schemeCardTitle")}</span>
                <Badge tone={hasSchemeContent ? "gold" : "muted"}>
                  {t("editor.soundPack.schemeCardBadge", {
                    files: schemeOptions.length,
                    mappings: unifiedEntries.length,
                  })}
                </Badge>
              </span>
              <span className="block text-xs leading-relaxed text-ink-muted">
                {t("editor.soundPack.schemeCardDesc")}
              </span>
            </span>
          </label>

          <div
            className={cn(
              "rounded-md border px-3 py-2.5 transition-colors duration-150",
              !hasBaseFiles
                ? "border-line/60 bg-bg/50 opacity-75"
                : includeBaseSounds
                  ? "border-gold/45 bg-gold/6"
                  : "border-line bg-surface-2 hover:border-line-strong",
            )}
          >
            <label className={cn("flex items-start gap-2.5", hasBaseFiles ? "cursor-pointer" : "cursor-not-allowed")}>
              <Checkbox
                className="mt-0.5"
                checked={includeBaseSounds && hasBaseFiles}
                disabled={busy || !hasBaseFiles}
                onCheckedChange={(checked) => setIncludeBaseSounds(checked === true)}
              />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{t("editor.soundPack.baseCardTitle")}</span>
                  <Badge tone={hasBaseFiles ? "gold" : "muted"}>
                    {!base
                      ? t("editor.soundPack.baseBadgeNone")
                      : baseSoundLoading
                        ? t("editor.soundPack.baseBadgeScanning")
                        : baseFiles.length > 0
                          ? t("editor.soundPack.baseBadgeCount", {
                              count: baseFiles.length,
                              size: formatByteSize(baseBytes),
                            })
                          : t("editor.soundPack.baseBadgeZero")}
                  </Badge>
                </span>
                <span className="block text-xs leading-relaxed text-ink-muted">
                  {!base
                    ? t("editor.soundPack.baseDescNone")
                    : baseSoundLoading
                      ? t("editor.soundPack.baseDescScanning")
                      : baseFiles.length > 0
                        ? t("editor.soundPack.baseDescFound", { name: base.name })
                        : t("editor.soundPack.baseDescZero", { name: base.name })}
                </span>
              </span>
            </label>

            {includeBaseSounds && hasBaseFiles && baseMappings.length > 0 && (
              <label className="mt-2.5 flex cursor-pointer items-center gap-2 border-t border-line/60 pt-2.5 pl-6 text-xs text-ink">
                <Checkbox
                  checked={includeBaseMappings}
                  disabled={busy}
                  onCheckedChange={(checked) => setIncludeBaseMappings(checked === true)}
                />
                <span>{t("editor.soundPack.includeBaseMappings", { count: baseMappings.length })}</span>
              </label>
            )}
          </div>
        </div>

        <p role="status" className={cn("text-xs leading-relaxed", overLimit ? "text-ember" : "text-ink-muted")}>
          {overLimit
            ? t("editor.state.soundTooBig")
            : t("editor.soundPack.exportSummary", {
                files: estimatedFiles,
                size: formatByteSize(estimatedBytes),
                mappings: estimatedMappings,
              })}
        </p>

        {error && <Alert tone="ember">{error}</Alert>}
      </div>
    </ConfirmDialog>
  );
}

/** 导入音效包对话框：可选择「音频与自定义音效」或「仅导入到音效库」，支持合并更新与同名音频处理。 */
function ImportSoundPackDialog() {
  const { t } = useI18n();
  const picked = useAppStore((state) => state.soundPackImport);
  const close = useAppStore((state) => state.closeSoundPackImport);
  const applyImport = useAppStore((state) => state.applySoundPackImport);
  const undoImport = useAppStore((state) => state.undoSoundPackImport);
  const profile = useAppStore((state) => state.profile);
  const customSounds = useAppStore((state) => state.customSounds);
  const storedSoundMeta = useAppStore((state) => state.storedSoundMeta);

  const [mode, setMode] = useState<SoundPackImportMode>("audioAndMappings");
  const [mergeMode, setMergeMode] = useState<SoundPackMergeMode>("merge");
  const [conflictMode, setConflictMode] = useState<SoundPackConflictMode>("rename");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!picked) return;
    setMode(picked.entries.length > 0 ? "audioAndMappings" : "audioOnly");
    setMergeMode("merge");
    setConflictMode("rename");
    setBusy(false);
    setError("");
  }, [picked]);

  const existingEntries = useMemo(
    () => profile.unifiedSounds?.entries ?? [],
    [profile.unifiedSounds?.entries],
  );
  const existingOptions = useMemo(
    () => customSoundOptions(profile.rules, customSounds, profile.overlays, existingEntries, storedSoundMeta),
    [profile.rules, customSounds, profile.overlays, existingEntries, storedSoundMeta],
  );
  const conflictCount = useMemo(() => {
    if (!picked) return 0;
    return picked.files.filter((file) => {
      const found = existingOptions.find((option) => option.fileName === file.fileName);
      return Boolean(found && found.size !== file.size);
    }).length;
  }, [picked, existingOptions]);

  if (!picked) return null;

  const hasMappings = picked.entries.length > 0;
  const effectiveMode: SoundPackImportMode = hasMappings ? mode : "audioOnly";

  async function handleConfirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await applyImport({ mode: effectiveMode, mergeMode, conflictMode });
      toast.success(
        result.mappingCount > 0
          ? t("editor.soundPack.toastImportedBoth", {
              files: result.audioCount,
              mappings: result.mappingCount,
            })
          : t("editor.soundPack.toastImportedLibrary", { files: result.audioCount }),
        { action: { label: t("editor.rules.undo"), onClick: undoImport } },
      );
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
      busy={busy}
      size="md"
      title={
        picked.title
          ? t("editor.soundPack.importTitleNamed", { title: picked.title })
          : t("editor.soundPack.importTitle")
      }
      description={t("editor.soundPack.importDesc", {
        files: picked.files.length,
        size: formatByteSize(picked.totalBytes),
        mappings: picked.entries.length,
      })}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {t("common.actions.cancel")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void handleConfirm()}>
            <PackagePlus aria-hidden="true" />
            {busy ? t("editor.soundPack.importing") : t("editor.soundPack.importAction")}
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-4">
        {hasMappings ? (
          <Field
            label={t("editor.soundPack.modeLabel")}
            hint={
              effectiveMode === "audioAndMappings"
                ? t("editor.soundPack.modeBothHint")
                : t("editor.soundPack.modeLibraryHint")
            }
          >
            <SegmentedControl
              ariaLabel={t("editor.soundPack.modeLabel")}
              disabled={busy}
              value={effectiveMode}
              onValueChange={setMode}
              options={[
                { value: "audioAndMappings", label: t("editor.soundPack.modeBoth") },
                { value: "audioOnly", label: t("editor.soundPack.modeLibrary") },
              ]}
            />
          </Field>
        ) : (
          <p className="rounded-md border border-line bg-surface-2 px-3 py-2 text-xs leading-relaxed text-ink-muted">
            {t("editor.soundPack.audioOnlyNotice")}
          </p>
        )}

        {effectiveMode === "audioAndMappings" && existingEntries.length > 0 && (
          <Field
            label={t("editor.soundPack.mergeLabel")}
            hint={
              mergeMode === "merge"
                ? t("editor.soundPack.mergeHint")
                : t("editor.soundPack.replaceHint", { count: existingEntries.length })
            }
          >
            <SegmentedControl
              ariaLabel={t("editor.soundPack.mergeLabel")}
              disabled={busy}
              value={mergeMode}
              onValueChange={setMergeMode}
              options={[
                { value: "merge", label: t("editor.soundPack.optMerge") },
                { value: "replace", label: t("editor.soundPack.optReplace") },
              ]}
            />
          </Field>
        )}

        {conflictCount > 0 && (
          <Field
            label={t("editor.soundPack.conflictLabel", { count: conflictCount })}
            hint={
              conflictMode === "rename"
                ? t("editor.soundPack.conflictRenameHint")
                : t("editor.soundPack.conflictOverwriteHint")
            }
          >
            <SegmentedControl
              ariaLabel={t("editor.soundPack.conflictLabel", { count: conflictCount })}
              disabled={busy}
              value={conflictMode}
              onValueChange={setConflictMode}
              options={[
                { value: "rename", label: t("editor.soundPack.optRename") },
                { value: "overwrite", label: t("editor.soundPack.optOverwrite") },
              ]}
            />
          </Field>
        )}

        {picked.files.length > 0 && (
          <div className="rounded-md border border-line">
            <Disclosure
              summary={t("editor.soundPack.detailsSummary", {
                files: picked.files.length,
                mappings: picked.entries.length,
              })}
              className="px-3 text-xs"
              contentClassName="pb-3"
            >
              <ul className="max-h-40 space-y-1 overflow-y-auto overscroll-contain pr-1 text-xs">
                {picked.files.map((file) => (
                  <li
                    key={`${file.sha256}-${file.fileName}`}
                    className="flex min-w-0 items-center justify-between gap-2 rounded-sm bg-surface-2 px-2 py-1"
                  >
                    <span className="min-w-0 truncate font-mono text-ink" title={file.fileName}>
                      {file.fileName}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {file.origin === "base" && <Badge tone="muted">{t("editor.soundPack.originBase")}</Badge>}
                      <span className="font-mono text-ink-faint">{formatByteSize(file.size)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Disclosure>
          </div>
        )}

        {error && <Alert tone="ember">{error}</Alert>}
      </div>
    </ConfirmDialog>
  );
}

/** 编辑器内与音效包导出、导入相关的全部对话框。 */
export function SoundPackDialogs() {
  return (
    <>
      <ExportSoundPackDialog />
      <ImportSoundPackDialog />
    </>
  );
}
