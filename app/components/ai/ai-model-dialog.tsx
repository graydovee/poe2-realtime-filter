"use client";

import { useState } from "react";
import { HelpCircle, Lock, Plus } from "lucide-react";

import {
  STANDARD_REASONING_LEVELS,
  type ConfiguredModel,
  type ModelInputType,
} from "../../../lib/ai";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { i18n } from "../../i18n";
import { Chip } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Disclosure } from "../ui/collapsible";
import { ConfirmDialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Input, Textarea } from "../ui/input";
import { Tooltip } from "../ui/tooltip";

const INPUT_OPTIONS: ModelInputType[] = ["text", "image", "video", "pdf"];

const EMPTY_MODEL: ConfiguredModel = {
  id: "",
  name: "",
  contextWindow: null,
  maxOutputTokens: null,
  inputTypes: ["text"],
  capabilities: { structuredOutput: false, nativeWebSearch: false, midConversationSystem: false },
  reasoningLevels: [],
  reasoningParamMap: {},
};

function FieldLabelWithHelp({ label, tip }: { label: string; tip: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      <Tooltip label={tip}>
        <span tabIndex={0} aria-label={tip} className="inline-flex cursor-help text-ink-faint hover:text-ink-muted">
          <HelpCircle aria-hidden="true" className="size-3.5" />
        </span>
      </Tooltip>
    </span>
  );
}

/** 添加 / 编辑单个模型的弹窗：模型 ID、展示名、上下文窗口、最大输出 Token 与高级配置（输入类型、能力、推理等级与参数映射）。 */
export function AiModelDialog({
  open,
  initial,
  existingIds,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  /** 传 null 为新增模型；传对象为编辑该模型。 */
  initial: ConfiguredModel | null;
  existingIds: string[];
  onOpenChange: (open: boolean) => void;
  onSave: (model: ConfiguredModel) => void;
}) {
  const { t } = useI18n();
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [contextWindow, setContextWindow] = useState("");
  const [maxOutputTokens, setMaxOutputTokens] = useState("");
  const [inputTypes, setInputTypes] = useState<ModelInputType[]>(["text"]);
  const [structuredOutput, setStructuredOutput] = useState(false);
  const [nativeWebSearch, setNativeWebSearch] = useState(false);
  const [midConversationSystem, setMidConversationSystem] = useState(false);
  const [reasoningLevels, setReasoningLevels] = useState<string[]>([]);
  const [addingLevel, setAddingLevel] = useState(false);
  const [levelDraft, setLevelDraft] = useState("");
  const [paramMapText, setParamMapText] = useState("");
  const [error, setError] = useState("");

  const applyModel = (source: ConfiguredModel) => {
    setId(source.id);
    setName(source.name);
    setContextWindow(source.contextWindow ? String(source.contextWindow) : "");
    setMaxOutputTokens(source.maxOutputTokens ? String(source.maxOutputTokens) : "");
    setInputTypes(source.inputTypes.includes("text") ? [...source.inputTypes] : ["text", ...source.inputTypes]);
    setStructuredOutput(source.capabilities.structuredOutput);
    setNativeWebSearch(source.capabilities.nativeWebSearch);
    setMidConversationSystem(source.capabilities.midConversationSystem);
    setReasoningLevels([...source.reasoningLevels]);
    setAddingLevel(false);
    setLevelDraft("");
    setParamMapText(
      source.reasoningParamMap && Object.keys(source.reasoningParamMap).length > 0
        ? JSON.stringify(source.reasoningParamMap, null, 2)
        : "",
    );
    setError("");
  };

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) applyModel(initial ?? EMPTY_MODEL);
  }

  const toggleInputType = (kind: ModelInputType) => {
    if (kind === "text") return;
    setInputTypes((prev) => (prev.includes(kind) ? prev.filter((item) => item !== kind) : [...prev, kind]));
  };

  const addReasoningLevel = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!reasoningLevels.includes(trimmed)) {
      setReasoningLevels((prev) => [...prev, trimmed]);
    }
    setLevelDraft("");
    setAddingLevel(false);
  };

  const parsePositiveInt = (raw: string, label: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error(t("ai.modelDialog.positiveIntError", { label }));
    }
    return value;
  };

  const submit = () => {
    setError("");
    const trimmedId = id.trim();
    if (!trimmedId) {
      setError(t("ai.modelDialog.modelIdRequired"));
      return;
    }
    const duplicate = existingIds.some((other) => other === trimmedId && other !== initial?.id);
    if (duplicate) {
      setError(t("ai.modelDialog.duplicateModelId", { id: trimmedId }));
      return;
    }
    try {
      const ctx = parsePositiveInt(contextWindow, t("ai.modelDialog.contextWindow"));
      const maxOut = parsePositiveInt(maxOutputTokens, t("ai.modelDialog.maxOutputTokens"));
      let paramMap: Record<string, unknown> = {};
      if (paramMapText.trim()) {
        const parsed = JSON.parse(paramMapText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error(t("ai.modelDialog.paramMapInvalid"));
        }
        paramMap = parsed as Record<string, unknown>;
      }
      onSave({
        id: trimmedId,
        name: name.trim(),
        contextWindow: ctx,
        maxOutputTokens: maxOut,
        inputTypes: ["text", ...inputTypes.filter((item) => item !== "text")],
        capabilities: { structuredOutput, nativeWebSearch, midConversationSystem },
        reasoningLevels,
        reasoningParamMap: paramMap,
      });
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const quickLevels = STANDARD_REASONING_LEVELS.filter((level) => !reasoningLevels.includes(level));
  const formatReasoningLevel = (level: string) => {
    const key = `ai.reasoningLevels.${level}`;
    return i18n.exists(key) ? `${t(key as never)} (${level})` : level;
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={initial ? t("ai.modelDialog.editTitle") : t("ai.modelDialog.addTitle")}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => applyModel(EMPTY_MODEL)}
            className="text-ink-muted underline underline-offset-4"
          >
            {t("ai.modelDialog.resetForm")}
          </Button>
          <div className="flex items-center gap-2">
            <Button onClick={() => onOpenChange(false)}>{t("ai.modelDialog.cancel")}</Button>
            <Button variant="primary" onClick={submit}>
              {t("ai.modelDialog.save")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="grid gap-4">
        <Field label={t("ai.modelDialog.modelId")}>
          <Input value={id} onChange={(event) => setId(event.target.value)} placeholder={t("ai.modelDialog.modelIdPlaceholder")} autoFocus />
        </Field>
        <Field label={t("ai.modelDialog.displayName")} hint={t("ai.modelDialog.displayNameHint")}>
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t("ai.modelDialog.displayNamePlaceholder")} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={<FieldLabelWithHelp label={t("ai.modelDialog.contextWindow")} tip={t("ai.modelDialog.contextWindowTip")} />}>
            <Input
              type="number"
              min={1}
              value={contextWindow}
              onChange={(event) => setContextWindow(event.target.value)}
              placeholder={t("ai.modelDialog.contextWindowPlaceholder")}
            />
          </Field>
          <Field label={<FieldLabelWithHelp label={t("ai.modelDialog.maxOutputTokens")} tip={t("ai.modelDialog.maxOutputTokensTip")} />}>
            <Input
              type="number"
              min={1}
              value={maxOutputTokens}
              onChange={(event) => setMaxOutputTokens(event.target.value)}
              placeholder={t("ai.modelDialog.maxOutputTokensPlaceholder")}
            />
          </Field>
        </div>

        <Disclosure summary={t("ai.modelDialog.advancedSummary")} defaultOpen>
          <div className="grid gap-4 pt-2">
            <Field label={<FieldLabelWithHelp label={t("ai.modelDialog.inputTypes")} tip={t("ai.modelDialog.inputTypesTip")} />}>
              <div className="flex flex-wrap gap-2">
                {INPUT_OPTIONS.map((kind) => {
                  const locked = kind === "text";
                  const checked = locked || inputTypes.includes(kind);
                  return (
                    <button
                      key={kind}
                      type="button"
                      disabled={locked}
                      aria-pressed={checked}
                      onClick={() => toggleInputType(kind)}
                      className={cn(
                        "inline-flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150",
                        locked
                          ? "cursor-not-allowed border-line bg-surface-3/70 text-ink"
                          : checked
                            ? "cursor-pointer border-gold/55 bg-gold/10 text-ink"
                            : "cursor-pointer border-line bg-surface-2 text-ink-muted hover:border-line-strong hover:text-ink",
                      )}
                    >
                      <Checkbox checked={checked} disabled={locked} tabIndex={-1} className="pointer-events-none size-3.5" />
                      <span>{t(`ai.inputTypes.${kind}`)}</span>
                      {locked && <Lock aria-hidden="true" className="size-3 text-ink-faint" />}
                    </button>
                  );
                })}
              </div>
            </Field>

            <Field label={<FieldLabelWithHelp label={t("ai.modelDialog.capabilities")} tip={t("ai.modelDialog.capabilitiesTip")} />}>
              <div className="flex flex-wrap gap-2">
                {[
                  { key: "structuredOutput", label: t("ai.modelDialog.structuredOutput"), checked: structuredOutput, toggle: () => setStructuredOutput((v) => !v) },
                  { key: "nativeWebSearch", label: t("ai.modelDialog.nativeWebSearch"), checked: nativeWebSearch, toggle: () => setNativeWebSearch((v) => !v) },
                  { key: "midConversationSystem", label: t("ai.modelDialog.midConversationSystem"), checked: midConversationSystem, toggle: () => setMidConversationSystem((v) => !v) },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={item.checked}
                    onClick={item.toggle}
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150",
                      item.checked
                        ? "border-gold/55 bg-gold/10 text-ink"
                        : "border-line bg-surface-2 text-ink-muted hover:border-line-strong hover:text-ink",
                    )}
                  >
                    <Checkbox checked={item.checked} tabIndex={-1} className="pointer-events-none size-3.5" />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </Field>

            <Field label={<FieldLabelWithHelp label={t("ai.modelDialog.reasoningLevels")} tip={t("ai.modelDialog.reasoningLevelsTip")} />}>
              <div className="flex flex-wrap items-center gap-1.5">
                {reasoningLevels.map((level) => (
                  <Chip
                    key={level}
                    removeLabel={t("ai.modelDialog.removeReasoningLevel", { level })}
                    onRemove={() => setReasoningLevels((prev) => prev.filter((item) => item !== level))}
                  >
                    {formatReasoningLevel(level)}
                  </Chip>
                ))}
                {addingLevel ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input
                      aria-label={t("ai.modelDialog.newReasoningLevelAria")}
                      value={levelDraft}
                      onChange={(event) => setLevelDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          addReasoningLevel(levelDraft);
                        } else if (event.key === "Escape") {
                          setAddingLevel(false);
                          setLevelDraft("");
                        }
                      }}
                      placeholder={t("ai.modelDialog.newReasoningLevelPlaceholder")}
                      className="h-7 w-36 text-xs"
                      autoFocus
                    />
                    <Button size="sm" onClick={() => addReasoningLevel(levelDraft)} disabled={!levelDraft.trim()}>
                      {t("ai.modelDialog.add")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setAddingLevel(false);
                        setLevelDraft("");
                      }}
                    >
                      {t("ai.modelDialog.cancel")}
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="icon-sm"
                    aria-label={t("ai.modelDialog.addReasoningLevelAria")}
                    onClick={() => setAddingLevel(true)}
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                )}
              </div>
              {addingLevel && quickLevels.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <span className="text-xs text-ink-faint">{t("ai.modelDialog.quickLevelsLabel")}</span>
                  {quickLevels.map((level) => (
                    <button
                      key={level}
                      type="button"
                      onClick={() => addReasoningLevel(level)}
                      className="cursor-pointer rounded-sm border border-line bg-surface-2 px-1.5 py-0.5 text-xs text-ink-muted hover:border-gold/50 hover:text-gold-bright"
                    >
                      + {formatReasoningLevel(level)}
                    </button>
                  ))}
                </div>
              )}
            </Field>

            <Field
              label={<FieldLabelWithHelp label={t("ai.modelDialog.reasoningParamMap")} tip={t("ai.modelDialog.reasoningParamMapTip")} />}
            >
              <Textarea
                value={paramMapText}
                onChange={(event) => setParamMapText(event.target.value)}
                rows={3}
                placeholder={t("ai.modelDialog.reasoningParamMapPlaceholder")}
                className="font-mono text-xs"
              />
            </Field>
          </div>
        </Disclosure>

        {error && (
          <p role="alert" className="text-xs text-ember">
            {error}
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}
