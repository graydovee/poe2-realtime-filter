"use client";

import { useId, useState } from "react";
import { PenLine, Plus, Trash2, TriangleAlert, Undo2, X } from "lucide-react";
import { toast } from "sonner";

import { validateOverlayConditionRemote } from "../../../lib/desktop";
import { describeEffects, describeIcon } from "../../../lib/effect-labels";
import { customSoundOptions } from "../../../lib/sound-library";
import type { UiLocale } from "../../../lib/i18n/locale";
import type { BaseOverlay, RuleEffects, RuleFont } from "../../../lib/types";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { effectiveRule, useBaseEdits } from "../../state/base-edits";
import { MAX_OVERLAY_CONDITIONS as MAX_CONDITIONS, overlayBlockKey as blockKey } from "../../state/catalog-view";
import { useAppStore } from "../../state/store";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { BeamField, FontSizeField, MapIconField, RgbColorField, SoundField } from "./appearance-fields";

/** 条件行里的条件名；格式不对时为空。 */
const conditionField = (line: string) => /^([A-Za-z]+)\b/.exec(line.trim())?.[1];

/** 特效的七项：光柱、地图图标、字号、三种颜色和音效。 */
type EffectFieldKey = "beam" | "icon" | "fontSize" | "textColor" | "borderColor" | "backgroundColor" | "sound";

const COLOR_KEYS = ["textColor", "borderColor", "backgroundColor"] as const;

/** 没写的那一项，占位文字里写基础规则现在的值。 */
function inheritedText(
  t: (key: string, options?: Record<string, unknown>) => string,
  locale: UiLocale,
  original: RuleEffects,
  key: EffectFieldKey,
): string {
  const font = original.font ?? {};
  const sound = original.sound ? (original.sound.type === "builtin" ? t("editor.baseRule.builtinSound", { id: original.sound.id }) : original.sound.fileName) : "";
  const value = {
    beam: original.beam ? describeEffects({ beam: original.beam }, locale) : "",
    icon: original.icon ? describeIcon(original.icon, locale) : "",
    fontSize: font.fontSize ? t("editor.baseRule.fontSize", { size: font.fontSize }) : "",
    textColor: font.textColor ?? "",
    borderColor: font.borderColor ?? "",
    backgroundColor: font.backgroundColor ?? "",
    sound,
  }[key];
  return value ? t("editor.baseRule.inheritedValue", { value }) : t("editor.baseRule.inheritedNone");
}

/**
 * 基础过滤器一侧的编辑区：一条基础规则的匹配条件、显示与特效，改它就是在建立对这条规则的修改；
 * 或者一处失效的修改，只能查看、启停和删除。
 */
export function BaseRuleEditor() {
  const { t, locale } = useI18n();
  const activeBase = useAppStore((state) => state.activeBase);
  const baseRules = useAppStore((state) => state.baseRules);
  const baseRulesError = useAppStore((state) => state.baseRulesError);
  const overlays = useAppStore((state) => state.profile.overlays);
  const editsOn = useAppStore((state) => state.profile.editsEnabled !== false);
  const rules = useAppStore((state) => state.profile.rules);
  const customSounds = useAppStore((state) => state.customSounds);
  const storedSoundMeta = useAppStore((state) => state.storedSoundMeta);
  const editBaseRule = useAppStore((state) => state.editBaseRule);
  const updateOverlay = useAppStore((state) => state.updateOverlay);
  const removeOverlay = useAppStore((state) => state.removeOverlay);
  const undoRemoveOverlay = useAppStore((state) => state.undoRemoveOverlay);
  const setOverlaySound = useAppStore((state) => state.setOverlaySound);
  const pickOverlaySound = useAppStore((state) => state.pickOverlaySound);
  const byKey = useBaseEdits();
  const titleId = useId();
  const conditionsId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [draftIssues, setDraftIssues] = useState<Array<string | null>>([]);

  const rule = activeBase?.kind === "rule" ? baseRules?.rules[activeBase.index] : undefined;
  const stale = activeBase?.kind === "edit" ? overlays.find((overlay) => overlay.id === activeBase.id) : undefined;
  const edit = rule ? byKey.get(blockKey(rule.conditions)) : undefined;
  // 总开关关闭时这里只读：修改都按关闭显示，不能改条件、改特效，也不能还原或删除。
  const editOn = editsOn && Boolean(edit?.enabled);
  const view = rule ? effectiveRule(rule, edit, editsOn) : undefined;
  const editingNow = editing && editsOn;
  const reading = activeBase?.kind === "rule" && !baseRules && !baseRulesError;
  if (!rule && !stale) {
    return reading ? <p role="status" className="px-1 py-6 text-center text-sm text-ink-muted">{t("editor.baseRule.reading")}</p> : null;
  }

  const conditions = view?.conditions ?? stale?.conditions ?? [];
  const name = rule?.label ?? t("editor.baseRuleList.staleName");
  const ruleIndex = rule?.index;

  /** 条件输入框里的草稿：每一行都没有格式问题时才写进方案。 */
  const commit = (next: string[]) => {
    setDraft(next);
    void Promise.all(next.map((line) => validateOverlayConditionRemote(line).then((r) => r.issue).catch(() => null))).then((issues) => {
      setDraftIssues(issues);
      if (ruleIndex !== undefined && issues.every((issue) => !issue)) {
        editBaseRule(ruleIndex, { conditionLines: next.map((line) => line.trim()) });
      }
    });
  };
  // 总开关关闭时各项按没写显示，占位文字是基础规则现在的值。
  const effects: RuleEffects = editsOn ? edit?.effects ?? {} : {};
  const font = effects.font ?? {};
  const inherited = (key: EffectFieldKey) => (rule ? inheritedText(t as never, locale, rule.effects, key) : "");
  const reset = (key: EffectFieldKey) => {
    if (ruleIndex === undefined || !edit) return;
    const next = { ...edit.effects };
    if (key === "beam" || key === "icon" || key === "sound") delete next[key];
    else {
      const nextFont = { ...next.font };
      delete nextFont[key];
      if (Object.keys(nextFont).length) next.font = nextFont;
      else delete next.font;
    }
    editBaseRule(ruleIndex, { effects: next });
  };
  /** 改一项特效：合并进这处修改，空项去掉。 */
  const editEffects = (patch: Partial<RuleEffects>) => {
    if (ruleIndex === undefined) return;
    const next: RuleEffects = { ...effects, ...patch };
    for (const key of Object.keys(next) as Array<keyof RuleEffects>) {
      const entry = next[key];
      if (entry === undefined || entry === "" || (key === "font" && (!entry || Object.keys(entry).length === 0))) delete next[key];
    }
    editBaseRule(ruleIndex, { effects: next });
  };
  const editFont = (patch: Partial<RuleFont>) => {
    const next: RuleFont = { ...font, ...patch };
    for (const key of Object.keys(next) as Array<keyof RuleFont>) {
      if (next[key] === undefined || next[key] === "") delete next[key];
    }
    editEffects({ font: next });
  };
  const remove = (overlay: BaseOverlay) => {
    removeOverlay(overlay.id);
    toast(t("editor.baseRuleList.deletedEdit"), { action: { label: t("editor.rules.undo"), onClick: undoRemoveOverlay } });
  };

  return (
    <div className="@container min-w-0">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-1 py-2">
        <span
          aria-hidden="true"
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-sm border font-mono text-xs",
            stale ? "border-ember/35 bg-ember/10 text-ember" : "border-line bg-surface-2 text-ink-muted",
          )}
        >
          {ruleIndex === undefined ? <TriangleAlert className="size-3.5" /> : ruleIndex + 1}
        </span>
        <div className="min-w-0 flex-1 basis-40">
          <h2 id={titleId} className="truncate text-sm font-semibold text-ink">{name}</h2>
          <p className="truncate text-xs text-ink-muted">{rule?.section || t("editor.baseRule.sectionDefault")}</p>
        </div>
        {stale ? (
          <>
            <Badge tone="ember">{t("editor.baseRuleList.invalidBadge")}</Badge>
            {editsOn && (
              <IconButton label={t("editor.baseRuleList.deleteEdit")} variant="danger" size="icon-sm" onClick={() => remove(stale)}>
                <Trash2 aria-hidden="true" className="size-3.5" />
              </IconButton>
            )}
          </>
        ) : edit ? (
          <>
            <Badge tone="muted">{t("editor.baseRuleList.base")}</Badge>
            <Badge tone={editOn ? "gold" : "muted"}>{editOn ? t("editor.baseRuleList.modified") : t("editor.baseRuleList.closed")}</Badge>
            <Switch checked={edit.enabled} disabled={!editsOn} onCheckedChange={(enabled) => updateOverlay(edit.id, { enabled })} label={t("editor.baseRule.enableEdit")} />
            {editsOn && (
              <IconButton label={t("editor.baseRule.restoreRule")} size="icon-sm" onClick={() => remove(edit)}>
                <Undo2 aria-hidden="true" className="size-3.5" />
              </IconButton>
            )}
          </>
        ) : (
          <Badge tone="muted">{t("editor.baseRuleList.base")}</Badge>
        )}
      </header>

      {rule && !editsOn && (
        <Alert tone="muted" className="mt-3">
          {t("editor.baseRule.editsClosedNotice")}
        </Alert>
      )}

      {stale && (
        <Alert tone="ember" className="mt-3">
          {t("editor.baseRule.staleNotice", { reason: baseRules?.overlays[stale.id]?.state === "invalid" ? (baseRules.overlays[stale.id] as { reason: string }).reason : t("editor.baseRule.staleNoRule") })}
        </Alert>
      )}

      <section aria-labelledby={conditionsId} className="space-y-3 p-1 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id={conditionsId} className="text-xs font-semibold tracking-wide text-ink-muted">{t("editor.baseRule.conditionsTitle")}</h3>
          {rule && (editingNow ? (
            <div className="flex flex-wrap items-center gap-1">
              <Button size="sm" variant="ghost" disabled={draft.length >= MAX_CONDITIONS} onClick={() => commit([...draft, ""])}>
                <Plus aria-hidden="true" />{t("editor.baseRule.addCondition")}
              </Button>
              {edit?.conditionLines !== undefined && (
                <Button size="sm" variant="ghost" onClick={() => editBaseRule(rule.index, { conditionLines: undefined })}>{t("editor.baseRule.restoreOriginal")}</Button>
              )}
              <Button size="sm" disabled={draftIssues.some(Boolean)} onClick={() => setEditing(false)}>{t("editor.baseRule.done")}</Button>
            </div>
          ) : editsOn ? (
            <Button size="sm" onClick={() => { setDraft([...conditions]); setDraftIssues(conditions.map(() => null)); setEditing(true); }}>
              <PenLine aria-hidden="true" />{t("editor.baseRule.editConditions")}
            </Button>
          ) : null)}
        </div>
        <div className="rounded-md border border-line bg-surface-2/70 p-3">
          {conditions.length === 0 && !editingNow ? (
            <p className="text-xs leading-relaxed text-ink-muted">{t("editor.baseRule.noConditions")}</p>
          ) : editingNow ? (
            <div className="space-y-2">
              {draft.map((line, index) => {
                const issue = draftIssues[index] ?? undefined;
                const field = conditionField(line);
                const unused = !issue && rule && field && !baseRules?.conditionNames.includes(field.toLowerCase());
                return (
                  <div key={index} className="flex flex-col gap-1">
                    <div className="flex gap-2">
                      <Input
                        aria-label={t("editor.baseRule.conditionAria", { index: index + 1 })}
                        aria-invalid={issue ? true : undefined}
                        className="font-mono"
                        value={line}
                        onChange={(event) => commit(draft.map((entry, at) => (at === index ? event.target.value : entry)))}
                      />
                      <IconButton label={t("editor.baseRule.deleteConditionAria", { index: index + 1 })} size="icon-sm" onClick={() => commit(draft.filter((_, at) => at !== index))}>
                        <X aria-hidden="true" className="size-3.5" />
                      </IconButton>
                    </div>
                    {issue && <p role="alert" className="text-xs leading-relaxed text-ember">{issue}</p>}
                    {!issue && unused && <p className="text-xs leading-relaxed text-gold-bright">{t("editor.baseRule.unusedCondition", { field })}</p>}
                  </div>
                );
              })}
              {draft.length === 0 && <p className="text-xs leading-relaxed text-ember">{t("editor.baseRule.noConditionsWarn")}</p>}
            </div>
          ) : (
            <ul className="space-y-0.5 font-mono text-xs leading-relaxed text-ink">
              {conditions.map((line, index) => (
                <li key={index} className="truncate" title={line}>{line}</li>
              ))}
            </ul>
          )}
        </div>
        {rule && !editingNow && (
          <p className="text-xs leading-relaxed text-ink-muted">
            {editsOn ? t("editor.baseRule.conditionsHintEdit") : t("editor.baseRule.conditionsHintReadonly")}
          </p>
        )}
      </section>

      {rule && view && (
        <>
          {view.hidden && (
            <p className="border-y border-line bg-ember/6 px-1 py-2 text-xs leading-relaxed text-ember">
              {t("editor.rule.hiddenNote")}
            </p>
          )}
          <section aria-label={t("editor.rule.displayEffects")} className="p-1 pt-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-xs font-semibold tracking-wide text-ink-muted">{t("editor.rule.displayEffects")}</h3>
              <Switch checked={view.hidden} disabled={!editsOn} onCheckedChange={(hidden) => editBaseRule(rule.index, { hidden })} label={t("editor.rule.hideItems")} />
            </div>
            <p className="mb-3 text-xs leading-relaxed text-ink-muted">
              {editsOn ? t("editor.baseRule.effectsHint") : t("editor.baseRule.effectsHintReadonly")}
            </p>
            <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
              <MapIconField
                className="sm:col-span-2"
                ruleName={name}
                value={effects.icon}
                beamColor={(effects.beam ?? rule.effects.beam)?.split(" ")[0]}
                inherited={inherited("icon")}
                onReset={effects.icon !== undefined ? () => reset("icon") : undefined}
                disabled={!editsOn}
                onChange={(icon) => editEffects({ icon })}
              />
              <BeamField
                ruleName={name}
                value={effects.beam}
                inherited={inherited("beam")}
                onReset={effects.beam !== undefined ? () => reset("beam") : undefined}
                disabled={!editsOn}
                onChange={(beam) => editEffects({ beam })}
              />
              <FontSizeField
                ruleName={name}
                value={font.fontSize}
                inherited={inherited("fontSize")}
                onReset={font.fontSize !== undefined ? () => reset("fontSize") : undefined}
                disabled={!editsOn}
                onChange={(fontSize) => editFont({ fontSize })}
              />
              {COLOR_KEYS.map((key) => (
                <RgbColorField
                  key={key}
                  ruleName={name}
                  label={t(`editor.effect.${key}`)}
                  value={font[key]}
                  inherited={inherited(key)}
                  onReset={font[key] !== undefined ? () => reset(key) : undefined}
                  disabled={!editsOn}
                  onChange={(value) => editFont({ [key]: value })}
                />
              ))}
              <SoundField
                ruleName={name}
                value={effects.sound}
                inherited={inherited("sound")}
                onReset={effects.sound !== undefined ? () => reset("sound") : undefined}
                disabled={!editsOn}
                customOptions={customSoundOptions(rules, customSounds, overlays, undefined, storedSoundMeta)}
                onChange={(sound) => editEffects({ sound })}
                onReuse={(option) => edit && pickOverlaySound(edit.id, option)}
                onPickFile={(file) => editsOn && edit && file && setOverlaySound(edit.id, file)}
              />
            </fieldset>
          </section>
        </>
      )}

      {stale && (
        <section aria-label={t("editor.baseRule.editContent")} className="border-t border-line p-1 pt-4">
          <h3 className="mb-3 text-xs font-semibold tracking-wide text-ink-muted">{t("editor.baseRule.editContent")}</h3>
          <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-ink-muted">{t("editor.baseRule.display")}</dt>
            <dd className="text-ink">{stale.hidden === undefined ? t("editor.baseRule.noChange") : stale.hidden ? t("editor.baseRule.hideItemsVal") : t("editor.baseRule.showItemsVal")}</dd>
            <dt className="text-ink-muted">{t("editor.baseRule.conditions")}</dt>
            <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">{stale.conditionLines === undefined ? t("editor.baseRule.noChange") : stale.conditionLines.join(" · ")}</dd>
            <dt className="text-ink-muted">{t("editor.baseRule.effects")}</dt>
            <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">{Object.keys(stale.effects).length ? describeEffects(stale.effects, locale) : t("editor.baseRule.noChange")}</dd>
          </dl>
        </section>
      )}
    </div>
  );
}
