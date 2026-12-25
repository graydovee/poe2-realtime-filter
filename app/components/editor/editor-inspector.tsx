"use client";

import { scrollToModule } from "../../hooks/navigation";
import { hasCustomSound, resolveCustomSoundFile } from "../../../lib/sound-library";
import { overlayBlockKey as blockKey } from "../../state/catalog-view";
import { useI18n } from "../../hooks/use-i18n";
import { useActiveEntry } from "../../state/active-entry";
import { effectiveRule, useBaseEdits } from "../../state/base-edits";
import { ruleEffectsPending, shownRuleEffects } from "../../state/editor";
import { useAppStore } from "../../state/store";
import { SoundPreviewButton } from "../sound-preview";
import { EmptyState } from "../ui/empty-state";
import { Separator } from "../ui/separator";
import { effectSourceLabel, EffectSummary, LootScene } from "./appearance-preview";
import { scrollToSoundsModule } from "./sound-module";

type SummaryRow = { label: string; value: string; warning?: boolean; jump: () => void };

/** 方案摘要：每一行都能跳到对应的模块。 */
function Summary() {
  const { t } = useI18n();
  const profile = useAppStore((state) => state.profile);
  const baseRules = useAppStore((state) => state.baseRules);
  const customSounds = useAppStore((state) => state.customSounds);
  const storedSoundMeta = useAppStore((state) => state.storedSoundMeta);
  const setBaseFilterOpen = useAppStore((state) => state.setBaseFilterOpen);
  const setSoundModuleOpen = useAppStore((state) => state.setSoundModuleOpen);
  const rules = profile.rules ?? [];
  const edits = profile.overlays ?? [];
  const unified = profile.unifiedSounds;
  const unifiedEntries = unified?.entries ?? [];
  const activeUnified = unifiedEntries.filter((entry) => entry.enabled);
  const missingUnified = activeUnified.filter(
    (entry) => !entry.muted && entry.sound?.type === "custom" && !hasCustomSound(customSounds, storedSoundMeta, entry.id, entry.sound),
  ).length;
  const invalidEdits = (baseRules ? Object.values(baseRules.overlays) : []).filter((status) => status.state === "invalid").length;
  const jumpToBase = () => {
    setBaseFilterOpen(true);
    scrollToModule("base");
  };
  const jumpToSounds = () => {
    setSoundModuleOpen(true);
    scrollToSoundsModule();
  };
  const rows: SummaryRow[] = [
    {
      label: t("editor.inspector.season"),
      value: profile.league || t("editor.inspector.pending"),
      warning: !profile.league,
      jump: () => scrollToModule("season"),
    },
    {
      label: t("editor.inspector.baseFilter"),
      value: profile.baseFilter?.name ?? (profile.baseFilterHint ? t("editor.inspector.pending") : t("editor.inspector.customOnly")),
      warning: Boolean(profile.baseFilterHint) && !profile.baseFilter,
      jump: jumpToBase,
    },
    {
      label: t("editor.inspector.unifiedSounds"),
      value:
        unifiedEntries.length === 0
          ? t("editor.inspector.unifiedSoundsNone")
          : !unified?.enabled
            ? t("editor.inspector.unifiedSoundsOff", { count: unifiedEntries.length })
            : missingUnified > 0
              ? t("editor.inspector.unifiedSoundsMissing", { count: activeUnified.length, missing: missingUnified })
              : t("editor.inspector.unifiedSoundsActive", { count: activeUnified.length }),
      warning: Boolean(unified?.enabled) && missingUnified > 0,
      jump: jumpToSounds,
    },
    {
      label: t("editor.inspector.customRules"),
      value: t("editor.inspector.rulesValue", { count: rules.length, enabled: rules.filter((rule) => rule.enabled).length }),
      jump: () => scrollToModule("rules"),
    },
    {
      label: t("editor.inspector.hiddenRules"),
      value: t("editor.inspector.hiddenValue", { count: rules.filter((rule) => rule.enabled && rule.hidden).length }),
      jump: () => scrollToModule("rules"),
    },
  ];
  if (edits.length) {
    const editsOn = profile.editsEnabled !== false;
    const enabled = edits.filter((edit) => edit.enabled).length;
    rows.push({
      label: t("editor.inspector.baseEdits"),
      value: editsOn
        ? invalidEdits
          ? t("editor.inspector.editsValueInvalid", { count: edits.length, enabled, invalid: invalidEdits })
          : t("editor.inspector.editsValue", { count: edits.length, enabled })
        : t("editor.inspector.editsOff", { count: edits.length }),
      warning: editsOn && invalidEdits > 0,
      jump: () => scrollToModule("rules"),
    });
  }
  if (profile.baseFilter) {
    rows.push({ label: t("editor.inspector.skipped"), value: t("editor.inspector.skippedValue", { count: profile.skippedItemIds.length }), jump: jumpToBase });
  }

  return (
    <section aria-label={t("editor.inspector.summaryTitle")}>
      <h3 className="mb-1.5 px-1 text-xs font-semibold text-ink-muted">{t("editor.inspector.summaryTitle")}</h3>
      <ul className="grid gap-0.5">
        {rows.map((row) => (
          <li key={row.label}>
            <button
              type="button"
              onClick={row.jump}
              className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 rounded-sm px-1 py-1 text-left transition-colors duration-150 hover:bg-surface-2 hover:text-gold-bright"
            >
              <span className="text-sm text-ink-muted">{row.label}</span>
              <span className={`truncate text-right text-sm ${row.warning ? "text-ember" : "text-ink"}`} title={row.value}>
                {row.value}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 编辑器的检查器：当前选中条目在游戏里的实时效果和方案摘要。保存与预览在顶栏。 */
export function EditorInspector() {
  const { t, catalogLocale } = useI18n();
  const base = useAppStore((state) => state.profile.baseFilter);
  const baseInspection = useAppStore((state) => state.baseInspection);
  const customSounds = useAppStore((state) => state.customSounds);
  const activeBase = useAppStore((state) => state.activeBase);

  const { rule: active, base: baseRule, baseSelected } = useActiveEntry();
  const byKey = useBaseEdits();
  const editsOn = useAppStore((state) => state.profile.editsEnabled !== false);
  const edit = baseRule ? byKey.get(blockKey(baseRule.conditions)) : undefined;
  const baseView = baseRule ? effectiveRule(baseRule, edit, editsOn) : undefined;
  const awaitingEffects = useAppStore((state) => Boolean(active && ruleEffectsPending(active, state)));
  const sourceId = active?.baselineEffectItemId;
  const sourceStyle = sourceId ? baseInspection?.styles[sourceId] : undefined;
  const previewBase = sourceId && (!sourceStyle || sourceStyle.warning) ? undefined : base;
  const shownEffects = active ? shownRuleEffects(active, baseInspection) : {};
  const sound = baseSelected ? baseView?.effects.sound : shownEffects.sound;
  const customFile = baseSelected
    ? edit ? resolveCustomSoundFile(customSounds, edit.id, baseView?.effects.sound) : undefined
    : active ? resolveCustomSoundFile(customSounds, active.id, shownEffects.sound) : undefined;

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <section aria-label={t("editor.inspector.liveTitle")} className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-ink-muted">{t("editor.inspector.liveTitle")}</h3>
            {(active || baseView) && <SoundPreviewButton sound={sound} file={customFile} base={base} />}
          </div>
          {baseSelected ? (
            activeBase?.kind === "edit" ? (
              <p className="text-sm text-ink-muted">{t("editor.inspector.staleEdit")}</p>
            ) : baseView ? (
              <>
                <LootScene effects={baseView.effects} label={baseRule?.label ?? ""} hidden={baseView.hidden} />
                <EffectSummary effects={baseView.effects} base={editsOn && edit ? base : undefined} />
              </>
            ) : (
              <p role="status" className="text-sm text-ink-muted">{t("editor.inspector.readingBase")}</p>
            )
          ) : (
            <>
              {sourceId && <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{t("editor.inspector.effectSource", { name: effectSourceLabel(sourceId, catalogLocale) })}</p>}
              {awaitingEffects ? (
                <p role="status" className="text-sm text-ink-muted">{t("editor.inspector.readingEffects")}</p>
              ) : active ? (
                <>
                  <LootScene effects={shownEffects} label={active.name || t("editor.inspector.sampleItem")} hidden={active.hidden} />
                  <EffectSummary effects={shownEffects} base={previewBase} />
                </>
              ) : (
                <EmptyState compact title={t("editor.inspector.noRules")} description={t("editor.inspector.noRulesDesc")} />
              )}
            </>
          )}
        </section>
        <Separator orientation="horizontal" className="my-0" />
        <Summary />
      </div>
    </div>
  );
}
