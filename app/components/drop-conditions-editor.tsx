"use client";

import { cn } from "../../lib/cn";
import type { DropConditions, DropField, DropNumber, DropOperator, FilterRule, ItemRarity } from "../../lib/types";
import { useI18n } from "../hooks/use-i18n";
import {
  DROP_OPERATORS,
  ITEM_RARITIES,
  dropFieldLabel,
  itemRarityLabel,
  profileVersionKey,
} from "../state/catalog-view";
import { useAppStore } from "../state/store";
import { CopyPasteButtons } from "./editor/copy-paste-buttons";
import { Button } from "./ui/button";
import { Disclosure } from "./ui/collapsible";
import { Input } from "./ui/input";
import { SegmentedControl } from "./ui/segmented";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

const RARITY_DOT_CLASS: Record<ItemRarity, string> = {
  Normal: "bg-rarity-normal",
  Magic: "bg-rarity-magic",
  Rare: "bg-rarity-rare",
  Unique: "bg-rarity-unique",
};

type IdentifiedMode = "any" | "unidentified" | "identified";

/** 掉落条件：堆叠数量、物品等级，以及高级匹配条件（稀有度多选、孔数、鉴定状态与未鉴定阶级联动）。 */
export function DropConditionsEditor({
  rule,
  onChange,
}: {
  rule: FilterRule;
  onChange: (patch: Partial<FilterRule["target"]>) => void;
}) {
  const { t, locale } = useI18n();
  const versionKey = useAppStore((state) => profileVersionKey(state.profile));
  const catalogView = useAppStore((state) => state.catalogViews[versionKey]);
  const ruleView = useAppStore((state) => state.editorSnapshot?.ruleViews[rule.id]);
  const mutateRuleTarget = useAppStore((state) => state.mutateRuleTarget);
  const drop = rule.target.dropConditions ?? {};
  const resolvedItemIds = ruleView?.resolvedItemIds ?? rule.target.itemIds ?? [];
  const issue = ruleView?.dropIssue;
  const invalidStackIds = drop.stackSize?.enabled
    ? resolvedItemIds.filter((id) => !catalogView?.itemsById.get(id)?.stackable)
    : [];

  const allowedRarities = ruleView?.allowedRarities ?? ITEM_RARITIES;
  const canIdentify = ruleView?.supportsIdentified ?? true;
  const canUnidentifiedTier = ruleView?.supportsUnidentifiedTier ?? true;

  const tierEnabled = drop.unidentifiedTier?.enabled ?? false;
  const identifiedMode: IdentifiedMode = drop.identified?.enabled && drop.identified.value
    ? "identified"
    : (drop.identified?.enabled && !drop.identified.value) || tierEnabled
      ? "unidentified"
      : "any";
  const identifiedActive = identifiedMode !== "any";

  const activeRarities: ItemRarity[] = (() => {
    const raw = drop.rarity?.values ?? (drop.rarity?.value ? [drop.rarity.value] : ["Rare"]);
    const set = new Set(raw);
    const ordered = ITEM_RARITIES.filter((value) => set.has(value));
    return ordered.length ? ordered : ["Rare"];
  })();

  function update(patch: Partial<Record<keyof DropConditions, unknown>>) {
    const next: Record<string, unknown> = { ...drop, ...patch };
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) delete next[key];
    }
    onChange({
      dropConditions: Object.keys(next).length ? (next as DropConditions) : undefined,
    });
  }

  function toggleRarity(value: ItemRarity) {
    const has = activeRarities.includes(value);
    if (has && activeRarities.length <= 1) return;
    const nextSet = new Set(activeRarities);
    if (has) nextSet.delete(value);
    else nextSet.add(value);
    const values = ITEM_RARITIES.filter((entry) => nextSet.has(entry));
    update({
      rarity: values.length === 1 ? { enabled: true, value: values[0] } : { enabled: true, values },
    });
  }

  function setRarityEnabled(enabled: boolean) {
    const nextRarity = activeRarities.length === 1
      ? { enabled, value: activeRarities[0] }
      : { enabled, values: activeRarities };
    update({ rarity: nextRarity });
  }

  function setIdentifiedMode(next: IdentifiedMode) {
    if (next === "any") {
      update({
        identified: undefined,
        ...(drop.unidentifiedTier?.enabled
          ? { unidentifiedTier: { ...drop.unidentifiedTier, enabled: false } }
          : {}),
      });
      return;
    }
    if (next === "unidentified") {
      update({ identified: { enabled: true, value: false } });
      return;
    }
    update({
      identified: { enabled: true, value: true },
      ...(drop.unidentifiedTier?.enabled
        ? { unidentifiedTier: { ...drop.unidentifiedTier, enabled: false } }
        : {}),
    });
  }

  function setTier(next: DropNumber) {
    if (next.enabled) {
      update({
        unidentifiedTier: next,
        identified: { enabled: true, value: false },
      });
    } else {
      update({ unidentifiedTier: next });
    }
  }

  function rarityDisabledReason(value: ItemRarity): string | undefined {
    if (!allowedRarities.includes(value)) return t("editor.drop.rarityDisabledByItems");
    if (tierEnabled && value !== "Magic" && value !== "Rare") return t("editor.drop.rarityDisabledByTier");
    if (identifiedActive && value === "Normal") return t("editor.drop.rarityDisabledByIdentified");
    return undefined;
  }

  function renderBoundsEditor(field: DropField, setting: DropNumber | undefined, onChangeNumber: (next: DropNumber) => void) {
    const label = dropFieldLabel(field, locale);
    const bounds = setting?.bounds.length ? setting.bounds : [{ op: ">=" as const, value: 1 }];
    return (
      <div className="flex flex-col gap-2">
        {bounds.map((bound, index) => (
          <div key={index} className="grid grid-cols-[minmax(4rem,0.7fr)_minmax(0,1fr)_auto] items-center gap-2">
            <Select
              value={bound.op}
              ariaLabel={t("editor.drop.compareAria", { label, index: index + 1 })}
              options={DROP_OPERATORS.map((op) => ({ value: op, label: op }))}
              onValueChange={(op) =>
                onChangeNumber({
                  enabled: true,
                  bounds: bounds.map((entry, i) => (i === index ? { ...entry, op: op as DropOperator } : entry)),
                })
              }
            />
            <Input
              aria-label={t("editor.drop.valueAria", { label, index: index + 1 })}
              type="number"
              min={0}
              max={2147483647}
              step={1}
              value={Number.isFinite(bound.value) ? bound.value : ""}
              onChange={(event) =>
                onChangeNumber({
                  enabled: true,
                  bounds: bounds.map((entry, i) => (i === index ? { ...entry, value: event.currentTarget.valueAsNumber } : entry)),
                })
              }
            />
            {index === 1 && (
              <Button
                variant="ghost"
                size="sm"
                aria-label={t("editor.drop.removeBoundAria", { label })}
                onClick={() => onChangeNumber({ enabled: true, bounds: bounds.slice(0, 1) })}
              >
                {t("editor.drop.remove")}
              </Button>
            )}
          </div>
        ))}
        {bounds.length === 1 && (
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() =>
              onChangeNumber({
                enabled: true,
                bounds: [...bounds, { op: bounds[0].op.startsWith("<") ? ">=" : "<=", value: bounds[0].value }],
              })
            }
          >
            {t("editor.drop.addBound")}
          </Button>
        )}
      </div>
    );
  }

  function numberControl(field: DropField) {
    const label = dropFieldLabel(field, locale);
    const setting = drop[field];
    const enabled = setting?.enabled ?? false;
    const bounds = setting?.bounds.length ? setting.bounds : [{ op: ">=" as const, value: 1 }];
    const setNumber = (next: DropNumber) => update({ [field]: next });
    const allSupported =
      resolvedItemIds.length > 0 &&
      resolvedItemIds.every((id) => catalogView?.itemsById.get(id)?.supportedDropFields?.includes(field));
    return (
      <div key={field} className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface p-2.5">
        <Switch label={label} checked={enabled} onCheckedChange={(checked) => setNumber({ enabled: checked, bounds })} />
        {enabled && (
          <>
            {renderBoundsEditor(field, setting, setNumber)}
            {field === "stackSize" && allSupported && (
              <span className="text-xs text-ink-muted">{t("editor.drop.sharedStack", { count: resolvedItemIds.length })}</span>
            )}
          </>
        )}
      </div>
    );
  }

  const tierBounds = drop.unidentifiedTier?.bounds.length ? drop.unidentifiedTier.bounds : [{ op: ">=" as const, value: 2 }];
  const tierDisabled = identifiedMode === "identified" || (!canUnidentifiedTier && !tierEnabled);
  const tierHint = identifiedMode === "identified"
    ? t("editor.drop.tierDisabledByIdentified")
    : !canUnidentifiedTier
      ? t("editor.drop.tierDisabledByItems")
      : tierEnabled && !drop.rarity?.enabled
        ? t("editor.drop.tierImpliesUnidentifiedHint")
        : undefined;

  return (
    <div className="space-y-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-ink">{t("editor.drop.title")}</h4>
        <div className="flex items-center gap-2">
          <CopyPasteButtons ruleId={rule.id} module="drop" title={t("editor.drop.title")} />
          <span className="text-xs text-ink-faint">{t("editor.drop.optional")}</span>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {numberControl("stackSize")}
        {numberControl("itemLevel")}
      </div>
      <Disclosure
        summary={t("editor.drop.advanced")}
        defaultOpen={Boolean(drop.rarity?.enabled || drop.sockets?.enabled || drop.identified?.enabled || drop.unidentifiedTier?.enabled)}
        contentClassName="pt-2"
      >
        <div className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-2 rounded-md border border-line bg-surface p-2.5">
              <Switch
                label={t("editor.drop.rarity")}
                checked={drop.rarity?.enabled ?? false}
                onCheckedChange={setRarityEnabled}
              />
              {drop.rarity?.enabled && (
                <>
                  <div role="group" aria-label={t("editor.drop.rarityAria")} className="flex flex-wrap gap-1.5">
                    {ITEM_RARITIES.map((value) => {
                      const selected = activeRarities.includes(value);
                      const reason = !selected ? rarityDisabledReason(value) : undefined;
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          disabled={Boolean(reason)}
                          title={reason}
                          onClick={() => toggleRarity(value)}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors duration-150",
                            selected
                              ? "border-gold/70 bg-gold/15 font-medium text-ink"
                              : "border-line bg-surface-2 text-ink-muted hover:border-line-strong hover:text-ink",
                            reason && "cursor-not-allowed opacity-40 hover:border-line hover:text-ink-muted",
                          )}
                        >
                          <span aria-hidden="true" className={cn("size-1.5 rounded-full", RARITY_DOT_CLASS[value])} />
                          <span>{itemRarityLabel(value, locale)}</span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-xs text-ink-faint">{t("editor.drop.rarityHint")}</p>
                </>
              )}
            </div>
            {numberControl("sockets")}
          </div>

          <div className="space-y-2.5 rounded-md border border-line bg-surface p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink">{t("editor.drop.identified")}</span>
              <SegmentedControl<IdentifiedMode>
                ariaLabel={t("editor.drop.identifiedAria")}
                value={identifiedMode}
                disabled={!canIdentify && identifiedMode === "any"}
                onValueChange={setIdentifiedMode}
                options={[
                  { value: "any", label: t("editor.drop.identifiedAny") },
                  { value: "unidentified", label: t("editor.drop.identifiedFalse") },
                  { value: "identified", label: t("editor.drop.identifiedTrue") },
                ]}
              />
            </div>
            {!canIdentify && (
              <p className="text-xs text-ink-muted">{t("editor.drop.identifiedDisabledByItems")}</p>
            )}

            <div className="space-y-2 border-t border-line/70 pt-2.5">
              <Switch
                label={dropFieldLabel("unidentifiedTier", locale)}
                checked={tierEnabled}
                disabled={tierDisabled}
                onCheckedChange={(checked) => setTier({ enabled: checked, bounds: tierBounds })}
              />
              {tierEnabled && renderBoundsEditor("unidentifiedTier", drop.unidentifiedTier, setTier)}
              {tierHint && (
                <p className="text-xs text-ink-muted">{tierHint}</p>
              )}
            </div>
          </div>
        </div>
      </Disclosure>
      {issue && (
        <p role="status" className="rounded-md border border-ember/40 px-3 py-2 text-xs text-ember">
          {issue}
        </p>
      )}
      {invalidStackIds.length > 0 && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void mutateRuleTarget(rule.id, { type: "applyItemsDelta", ids: invalidStackIds, checked: false })}
        >
          {t("editor.drop.removeNonStackable", { count: invalidStackIds.length })}
        </Button>
      )}
    </div>
  );
}
