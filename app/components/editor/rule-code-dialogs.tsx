"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardPaste,
  Copy,
  CornerDownRight,
  EyeOff,
  FileInput,
  PauseCircle,
  TriangleAlert,
  Volume2,
} from "lucide-react";

import { groupName, itemLabel } from "../../../lib/catalog";
import { resolveRuleItemIds } from "../../../lib/rule-target";
import { cn } from "../../../lib/cn";
import { getCatalog, profileGameVersion } from "../../../lib/data";
import {
  encodeRuleCode,
  explain,
  inspectRuleCode,
  type RuleCodeInspectItem,
  type RuleCodeInspection,
} from "../../../lib/desktop";
import { describeEffects } from "../../../lib/effect-labels";
import { copiedRuleName } from "../../../lib/rule-clipboard";
import { customSoundOptions } from "../../../lib/sound-library";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import type { RuleImportMissingSoundMode, RuleImportPosition } from "../../state/types";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { ConfirmDialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Textarea } from "../ui/input";
import { SegmentedControl } from "../ui/segmented";
import { toast } from "../ui/toast";
import { Tooltip } from "../ui/tooltip";
import { effectSourceLabel } from "./appearance-preview";
import { ruleSummary } from "./rule-summary";

const linkClass =
  "cursor-pointer text-xs text-ink-muted underline underline-offset-4 hover:text-ink disabled:opacity-50";

/** 多规则导出对话框：勾选一条或多条自定义规则，实时生成纯 Base62 规则码（POE2R1...）并一键复制。 */
function ExportRuleCodeDialog() {
  const { t } = useI18n();
  const open = useAppStore((state) => state.ruleCodeExportOpen);
  const setOpen = useAppStore((state) => state.setRuleCodeExportOpen);
  const rules = useAppStore((state) => state.profile.rules);
  const league = useAppStore((state) => state.profile.league);
  const schemeId = useAppStore((state) => state.schemeId);
  const activeRuleId = useAppStore((state) => state.activeRuleId);
  const activeBase = useAppStore((state) => state.activeBase);
  const setManualRuleCode = useAppStore((state) => state.setManualRuleCode);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [code, setCode] = useState("");
  const [encoding, setEncoding] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setError("");
    const activeRule = !activeBase ? rules.find((rule) => rule.id === activeRuleId) : undefined;
    if (activeRule) {
      setSelectedIds([activeRule.id]);
    } else {
      const enabledIds = rules.filter((rule) => rule.enabled).map((rule) => rule.id);
      setSelectedIds(enabledIds.length ? enabledIds : rules.map((rule) => rule.id));
    }
  }, [open, rules, activeRuleId, activeBase]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedRules = useMemo(() => rules.filter((rule) => selectedSet.has(rule.id)), [rules, selectedSet]);

  useEffect(() => {
    if (!open) return;
    if (!selectedRules.length) {
      setCode("");
      setError("");
      setEncoding(false);
      return;
    }
    let cancelled = false;
    setEncoding(true);
    setError("");
    void encodeRuleCode(selectedRules, league || undefined, schemeId)
      .then((encoded) => {
        if (!cancelled) {
          setCode(encoded);
          setEncoding(false);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setCode("");
          setError(explain(cause));
          setEncoding(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedRules, league, schemeId]);

  const customSoundNames = useMemo(
    () => [
      ...new Set(
        selectedRules.flatMap((rule) =>
          !rule.baselineEffectItemId && rule.effects.sound?.type === "custom" ? [rule.effects.sound.fileName] : [],
        ),
      ),
    ],
    [selectedRules],
  );

  async function handleCopy() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setOpen(false);
      toast.success(t("editor.ruleCode.copiedMulti", { count: selectedRules.length }));
    } catch {
      setOpen(false);
      setManualRuleCode(code);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      size="md"
      title={t("editor.ruleCode.exportTitle")}
      description={t("editor.ruleCode.exportDesc")}
      footer={
        <>
          <Button onClick={() => setOpen(false)}>{t("common.actions.cancel")}</Button>
          <Button variant="primary" disabled={!code || encoding} onClick={() => void handleCopy()}>
            <Copy aria-hidden="true" />
            {t("editor.ruleCode.copyAction")}
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-medium text-ink-muted">{t("editor.rules.title")}</h4>
            <span className="font-mono text-xs text-ink-faint">
              {selectedRules.length}/{rules.length}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={!rules.length}
              onClick={() => setSelectedIds(rules.map((rule) => rule.id))}
              className={linkClass}
            >
              {t("manager.package.selectAll")}
            </button>
            <button
              type="button"
              disabled={!rules.some((rule) => rule.enabled)}
              onClick={() => setSelectedIds(rules.filter((rule) => rule.enabled).map((rule) => rule.id))}
              className={linkClass}
            >
              {t("editor.ruleCode.selectEnabled")}
            </button>
            <button
              type="button"
              disabled={!selectedIds.length}
              onClick={() => setSelectedIds([])}
              className={linkClass}
            >
              {t("manager.package.clearAll")}
            </button>
          </div>
        </div>

        <ul
          aria-label={t("editor.ruleCode.exportListAria")}
          className="max-h-[34dvh] space-y-1 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
        >
          {rules.map((rule, index) => {
            const checked = selectedSet.has(rule.id);
            const customFile =
              !rule.baselineEffectItemId && rule.effects.sound?.type === "custom"
                ? rule.effects.sound.fileName
                : undefined;
            return (
              <li key={rule.id}>
                <label
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 transition-colors duration-150",
                    checked ? "border-gold/45 bg-gold/6" : "border-line bg-surface-2 hover:border-line-strong",
                  )}
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={checked}
                    onCheckedChange={(next) =>
                      setSelectedIds((prev) =>
                        next === true ? [...new Set([...prev, rule.id])] : prev.filter((id) => id !== rule.id),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="flex items-center gap-1.5 text-sm">
                      <span className="font-mono text-xs text-gold">{index + 1}</span>
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate font-medium",
                          rule.enabled ? "text-ink" : "text-ink-faint line-through",
                        )}
                      >
                        {rule.name || t("editor.ruleList.namePlaceholder")}
                      </span>
                      {rule.continue && <CornerDownRight aria-hidden="true" className="size-3.5 shrink-0 text-gold" />}
                      {rule.hidden && <EyeOff aria-hidden="true" className="size-3.5 shrink-0 text-ember" />}
                      {!rule.enabled && <PauseCircle aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted">
                      <span className="truncate">{ruleSummary(rule)}</span>
                      {customFile && (
                        <span className="inline-flex items-center gap-1 text-gold-bright">
                          <Volume2 aria-hidden="true" className="size-3" />
                          <span className="truncate">{customFile}</span>
                        </span>
                      )}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>

        {customSoundNames.length > 0 && (
          <p className="rounded-md border border-gold/30 bg-gold/8 px-3 py-2 text-xs leading-relaxed text-ink-muted">
            {t("editor.ruleCode.customSoundNotice", {
              names: customSoundNames.join(t("editor.state.listSeparator")),
            })}
          </p>
        )}

        {selectedRules.length > 0 && (
          <div className="rounded-md border border-line bg-bg px-3 py-2">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-ink-muted">
                {t("editor.ruleCode.selectedSummary", { count: selectedRules.length })}
              </span>
              {code && (
                <span className="font-mono text-ink-faint">
                  {t("editor.ruleCode.codeLength", { count: code.length })}
                </span>
              )}
            </div>
            {code && (
              <input
                type="text"
                readOnly
                value={code}
                aria-label={t("editor.ruleCode.codeAria")}
                onFocus={(event) => event.currentTarget.select()}
                className="mt-1.5 w-full truncate bg-transparent font-mono text-xs text-ink outline-none selection:bg-gold/25"
              />
            )}
          </div>
        )}

        {error && <Alert tone="ember">{error}</Alert>}
      </div>
    </ConfirmDialog>
  );
}

/** 规则码导入对话框：粘贴后即时解析预览规则明细、检测自定义音效匹配状态，并选择插入位置。 */
function ImportRuleCodeDialog() {
  const { t, locale, catalogLocale } = useI18n();
  const open = useAppStore((state) => state.ruleCodeImportOpen);
  const setOpen = useAppStore((state) => state.setRuleCodeImportOpen);
  const profile = useAppStore((state) => state.profile);
  const customSounds = useAppStore((state) => state.customSounds);
  const schemeId = useAppStore((state) => state.schemeId);
  const activeRuleId = useAppStore((state) => state.activeRuleId);
  const activeBase = useAppStore((state) => state.activeBase);
  const uiLocale = useAppStore((state) => state.uiLocale);
  const importParsedRules = useAppStore((state) => state.importParsedRules);
  const undoImportRules = useAppStore((state) => state.undoImportRules);

  const activeCustomRule = !activeBase
    ? profile.rules.find((rule) => rule.id === activeRuleId) ?? profile.rules[0]
    : undefined;

  const [rawCode, setRawCode] = useState("");
  const [inspection, setInspection] = useState<RuleCodeInspection | null>(null);
  const [checkedIndices, setCheckedIndices] = useState<number[]>([]);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [error, setError] = useState("");
  const [missingMode, setMissingMode] = useState<RuleImportMissingSoundMode>("fallback");
  const [position, setPosition] = useState<RuleImportPosition>("afterCurrent");
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRawCode("");
    setInspection(null);
    setCheckedIndices([]);
    setInspectBusy(false);
    setError("");
    setMissingMode("fallback");
    setPosition(activeCustomRule ? "afterCurrent" : "append");
    setImporting(false);
  }, [open, activeCustomRule]);

  const knownSounds = useMemo(
    () =>
      customSoundOptions(profile.rules, customSounds, profile.overlays, profile.unifiedSounds?.entries).map(
        (option) => option.fileName,
      ),
    [profile.rules, customSounds, profile.overlays, profile.unifiedSounds?.entries],
  );
  const knownSoundSet = useMemo(() => new Set(knownSounds), [knownSounds]);

  useEffect(() => {
    if (!open) return;
    const trimmed = rawCode.trim();
    if (!trimmed) {
      setInspection(null);
      setCheckedIndices([]);
      setError("");
      setInspectBusy(false);
      return;
    }
    let cancelled = false;
    setInspectBusy(true);
    const timer = setTimeout(() => {
      void inspectRuleCode(trimmed, profile.league || undefined, schemeId, knownSounds)
        .then((result) => {
          if (cancelled) return;
          setInspection(result);
          setCheckedIndices(result.items.map((_, index) => index));
          setError("");
          setInspectBusy(false);
        })
        .catch((cause) => {
          if (cancelled) return;
          setInspection(null);
          setCheckedIndices([]);
          setError(explain(cause));
          setInspectBusy(false);
        });
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, rawCode, profile.league, schemeId, knownSounds]);

  const catalog = useMemo(() => getCatalog(profileGameVersion(profile)), [profile]);
  const checkedSet = useMemo(() => new Set(checkedIndices), [checkedIndices]);
  const selectedItems: RuleCodeInspectItem[] = useMemo(
    () => (inspection ? inspection.items.filter((_, index) => checkedSet.has(index)) : []),
    [inspection, checkedSet],
  );

  const resolvedNames = useMemo(() => {
    if (!inspection) return [];
    const names = profile.rules.map((rule) => rule.name);
    return inspection.items.map((item, index) => {
      if (!checkedSet.has(index)) return item.rule.name;
      const nextName = copiedRuleName(item.rule.name, names, uiLocale);
      names.push(nextName);
      return nextName;
    });
  }, [inspection, checkedSet, profile.rules, uiLocale]);

  const missingSoundItems = useMemo(
    () => selectedItems.filter((item) => Boolean(item.missingSound)),
    [selectedItems],
  );

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setRawCode(text);
    } catch {
      toast.error(t("editor.ruleCode.clipboardReadFailed"));
    }
  }

  async function handleImport() {
    if (!selectedItems.length || importing) return;
    setImporting(true);
    try {
      const effectivePos: RuleImportPosition = activeCustomRule ? position : "append";
      const count = await importParsedRules(selectedItems, { missingMode, position: effectivePos });
      if (count > 0) {
        const note = t("editor.ruleCode.toastImported", { count });
        toast.success(
          inspection && inspection.ignored > 0
            ? t("editor.ruleCode.toastImportedIgnored", { note, ignored: inspection.ignored })
            : note,
          { action: { label: t("editor.rules.undo"), onClick: undoImportRules } },
        );
      }
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setImporting(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !importing) setOpen(false);
      }}
      busy={importing}
      size="md"
      title={t("editor.ruleCode.importTitle")}
      description={t("editor.ruleCode.importDesc")}
      footer={
        <>
          <Button disabled={importing} onClick={() => setOpen(false)}>
            {t("common.actions.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={importing || inspectBusy || selectedItems.length === 0}
            onClick={() => void handleImport()}
          >
            <FileInput aria-hidden="true" />
            {selectedItems.length > 1
              ? t("editor.ruleCode.importActionCount", { count: selectedItems.length })
              : t("editor.ruleCode.importAction")}
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-3.5">
        <Field
          label={
            <span className="flex items-center justify-between gap-2">
              <span>{t("editor.ruleCode.codeLabel")}</span>
              <button type="button" onClick={() => void pasteFromClipboard()} className={linkClass}>
                <span className="inline-flex items-center gap-1">
                  <ClipboardPaste aria-hidden="true" className="size-3" />
                  {t("editor.ruleCode.pasteClipboard")}
                </span>
              </button>
            </span>
          }
        >
          <Textarea
            autoFocus
            value={rawCode}
            disabled={importing}
            placeholder={t("editor.ruleCode.codePlaceholder")}
            onChange={(event) => setRawCode(event.target.value)}
            className="min-h-24 font-mono text-xs"
          />
        </Field>

        {error && <Alert tone="ember">{error}</Alert>}

        {inspection && inspection.items.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-muted">
                {t("editor.ruleCode.parsedHeading", { count: inspection.items.length })}
              </span>
              {inspection.items.length > 1 && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setCheckedIndices(inspection.items.map((_, index) => index))}
                    className={linkClass}
                  >
                    {t("manager.package.selectAll")}
                  </button>
                  <button
                    type="button"
                    disabled={!checkedIndices.length}
                    onClick={() => setCheckedIndices([])}
                    className={linkClass}
                  >
                    {t("manager.package.clearAll")}
                  </button>
                </div>
              )}
            </div>

            <ul
              aria-label={t("editor.ruleCode.previewListAria")}
              className="max-h-[28dvh] space-y-1.5 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
            >
              {inspection.items.map((item, index) => {
                const { rule, matchedSoundInStore, missingSound } = item;
                const checked = checkedSet.has(index);
                const resolvedName = resolvedNames[index] ?? rule.name;
                const renamed = checked && resolvedName !== rule.name;
                const resolvedIds = resolveRuleItemIds(rule.target, catalog);
                const catPreview = (rule.target.categoryPaths ?? []).map((p) => groupName(p, catalogLocale, catalog.version));
                const previewNames = [
                  ...catPreview,
                  ...resolvedIds.slice(0, Math.max(0, 6 - catPreview.length)).map((id) => {
                    const entry = catalog.filterItemsById.get(id);
                    return entry ? itemLabel(entry, catalogLocale) : id;
                  }),
                ].join("、");
                const effectDesc = rule.baselineEffectItemId
                  ? t("editor.effect.sourceItem", {
                      name: effectSourceLabel(rule.baselineEffectItemId, catalogLocale),
                    })
                  : Object.keys(rule.effects).length
                    ? describeEffects(rule.effects, locale)
                    : "";
                const customFile =
                  !rule.baselineEffectItemId && rule.effects.sound?.type === "custom"
                    ? rule.effects.sound.fileName
                    : undefined;
                const matchedLocal =
                  Boolean(matchedSoundInStore) || Boolean(customFile && knownSoundSet.has(customFile));

                return (
                  <li
                    key={`${rule.id}-${index}`}
                    className={cn(
                      "rounded-md border px-3 py-2 transition-colors",
                      checked ? "border-line-strong/60 bg-surface-2" : "border-line/60 bg-bg/50 opacity-60",
                    )}
                  >
                    <div className="flex items-start gap-2.5">
                      {inspection.items.length > 1 && (
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          onCheckedChange={(next) =>
                            setCheckedIndices((prev) =>
                              next === true ? [...new Set([...prev, index])] : prev.filter((at) => at !== index),
                            )
                          }
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="min-w-0 truncate text-sm font-medium text-ink">{rule.name}</span>
                          {renamed && (
                            <span className="truncate text-xs text-ink-faint">
                              {t("editor.ruleCode.renamedAs", { name: resolvedName })}
                            </span>
                          )}
                          {rule.continue && <Badge tone="gold">Continue</Badge>}
                          {rule.hidden && <Badge tone="ember">{t("editor.rule.hideItems")}</Badge>}
                          {!rule.enabled && <Badge tone="muted">{t("editor.ruleList.disabledTip")}</Badge>}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted">
                          {resolvedIds.length > 0 ? (
                            <Tooltip label={previewNames}>
                              <span className="underline decoration-dotted underline-offset-2">
                                {ruleSummary(rule)}
                              </span>
                            </Tooltip>
                          ) : (
                            <span>{ruleSummary(rule)}</span>
                          )}
                          {effectDesc && (
                            <span className="min-w-0 truncate text-ink-faint" title={effectDesc}>
                              · {effectDesc}
                            </span>
                          )}
                        </div>

                        {matchedLocal && customFile && (
                          <p className="flex items-center gap-1 text-xs text-sage">
                            <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0" />
                            <span className="truncate">
                              {t("editor.ruleCode.matchedSound", { file: customFile })}
                            </span>
                          </p>
                        )}

                        {missingSound && (
                          <p className="flex items-center gap-1 text-xs text-gold-bright">
                            <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
                            <span className="truncate">
                              {t("editor.ruleCode.missingSoundItem", { file: missingSound.fileName })}
                            </span>
                          </p>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {missingSoundItems.length > 0 && (
              <Field
                label={t("editor.ruleCode.missingSoundLabel")}
                hint={
                  missingMode === "fallback"
                    ? t("editor.ruleCode.missingFallbackHint")
                    : t("editor.ruleCode.missingKeepHint")
                }
              >
                <SegmentedControl
                  ariaLabel={t("editor.ruleCode.missingSoundLabel")}
                  disabled={importing}
                  value={missingMode}
                  onValueChange={setMissingMode}
                  options={[
                    { value: "fallback", label: t("editor.ruleCode.optFallback") },
                    { value: "keep", label: t("editor.ruleCode.optKeepName") },
                  ]}
                />
              </Field>
            )}

            {activeCustomRule && (
              <Field
                label={t("editor.ruleCode.positionLabel")}
                hint={
                  position === "afterCurrent"
                    ? t("editor.ruleCode.afterCurrentHint", {
                        name: activeCustomRule.name || t("editor.ruleList.namePlaceholder"),
                      })
                    : t("editor.ruleCode.appendHint")
                }
              >
                <SegmentedControl
                  ariaLabel={t("editor.ruleCode.positionLabel")}
                  disabled={importing}
                  value={position}
                  onValueChange={setPosition}
                  options={[
                    { value: "afterCurrent", label: t("editor.ruleCode.optAfterCurrent") },
                    { value: "append", label: t("editor.ruleCode.optAppend") },
                  ]}
                />
              </Field>
            )}
          </div>
        )}
      </div>
    </ConfirmDialog>
  );
}

/** 剪贴板不可访问时的手动复制规则码对话框。 */
function ManualRuleCodeDialog() {
  const { t } = useI18n();
  const code = useAppStore((state) => state.manualRuleCode);
  const setCode = useAppStore((state) => state.setManualRuleCode);

  async function copyAgain() {
    try {
      await navigator.clipboard.writeText(code);
      setCode("");
      toast.success(t("editor.ruleCode.toastCopied"));
    } catch {
      toast.error(t("manager.dialogs.toastShareCopyFailed"));
    }
  }

  return (
    <ConfirmDialog
      open={Boolean(code)}
      onOpenChange={(open) => {
        if (!open) setCode("");
      }}
      size="md"
      title={t("editor.ruleCode.manualTitle")}
      description={t("editor.ruleCode.manualDesc")}
      footer={
        <>
          <Button onClick={() => setCode("")}>{t("common.actions.close")}</Button>
          <Button variant="primary" onClick={() => void copyAgain()}>
            <Copy aria-hidden="true" />
            {t("common.actions.copy")}
          </Button>
        </>
      }
    >
      <Textarea
        aria-label={t("editor.ruleCode.codeLabel")}
        className="min-h-32 font-mono text-xs"
        value={code}
        readOnly
        onFocus={(event) => event.currentTarget.select()}
      />
    </ConfirmDialog>
  );
}

/** 编辑器内与规则码导出、导入、手动复制相关的全部对话框。 */
export function RuleCodeDialogs() {
  return (
    <>
      <ExportRuleCodeDialog />
      <ImportRuleCodeDialog />
      <ManualRuleCodeDialog />
    </>
  );
}
