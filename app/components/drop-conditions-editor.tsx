"use client";

import { getCatalog, profileGameVersion } from "../../lib/data";
import {
  DROP_FIELDS,
  DROP_KEYS,
  DROP_OPERATORS,
  RARITIES,
  dropConditionsIssue,
  getDropFieldLabel,
  getRarityLabel,
  supportsDropField,
} from "../../lib/drop-conditions";
import type { DropConditions, DropField, DropNumber, DropOperator, FilterRule, ItemRarity } from "../../lib/types";
import { useI18n } from "../hooks/use-i18n";
import { useAppStore } from "../state/store";
import { CopyPasteButtons } from "./editor/copy-paste-buttons";
import { Button } from "./ui/button";
import { Disclosure } from "./ui/collapsible";
import { applyTargetItemsDelta, resolveRuleItemIds } from "../../lib/rule-target";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

/** 掉落条件：堆叠数量、物品等级、孔数、未鉴定阶级等数值条件，以及稀有度。 */
export function DropConditionsEditor({
  rule,
  onChange,
}: {
  rule: FilterRule;
  onChange: (patch: Partial<FilterRule["target"]>) => void;
}) {
  const { t, locale } = useI18n();
  const gameVersion = useAppStore((state) => profileGameVersion(state.profile));
  const catalog = getCatalog(gameVersion);
  const drop = rule.target.dropConditions ?? {};
  const resolvedItemIds = resolveRuleItemIds(rule.target, catalog);
  const issue = dropConditionsIssue(rule, gameVersion, locale);
  const invalidStackIds = drop.stackSize?.enabled
    ? resolvedItemIds.filter((id) => !catalog.filterItemsById.get(id)?.stackable)
    : [];

  function update(patch: DropConditions) {
    onChange({ dropConditions: { ...drop, ...patch } });
  }

  function numberControl(field: DropField) {
    const label = getDropFieldLabel(field, locale);
    const setting = drop[field];
    const enabled = setting?.enabled ?? false;
    const bounds = setting?.bounds.length ? setting.bounds : [{ op: ">=" as const, value: 1 }];
    const setNumber = (next: DropNumber) => update({ [field]: next });
    const allSupported =
      resolvedItemIds.length > 0 &&
      resolvedItemIds.every((id) => {
        const item = catalog.filterItemsById.get(id);
        return item && supportsDropField(item, field, catalog.equipmentClasses);
      });
    return (
      <div key={field} className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface p-2.5">
        <Switch label={label} checked={enabled} onCheckedChange={(checked) => setNumber({ enabled: checked, bounds })} />
        {enabled && (
          <div className="flex flex-col gap-2">
            {bounds.map((bound, index) => (
              <div key={index} className="grid grid-cols-[minmax(4rem,0.7fr)_minmax(0,1fr)_auto] items-center gap-2">
                <Select
                  value={bound.op}
                  ariaLabel={t("editor.drop.compareAria", { label, index: index + 1 })}
                  options={DROP_OPERATORS.map((op) => ({ value: op, label: op }))}
                  onValueChange={(op) =>
                    setNumber({ enabled, bounds: bounds.map((entry, i) => (i === index ? { ...entry, op: op as DropOperator } : entry)) })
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
                    setNumber({ enabled, bounds: bounds.map((entry, i) => (i === index ? { ...entry, value: event.currentTarget.valueAsNumber } : entry)) })
                  }
                />
                {index === 1 && (
                  <Button variant="ghost" size="sm" aria-label={t("editor.drop.removeBoundAria", { label })} onClick={() => setNumber({ enabled, bounds: bounds.slice(0, 1) })}>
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
                  setNumber({ enabled, bounds: [...bounds, { op: bounds[0].op.startsWith("<") ? ">=" : "<=", value: bounds[0].value }] })
                }
              >
                {t("editor.drop.addBound")}
              </Button>
            )}
            {field === "stackSize" && allSupported && (
              <span className="text-xs text-ink-muted">{t("editor.drop.sharedStack", { count: resolvedItemIds.length })}</span>
            )}
          </div>
        )}
      </div>
    );
  }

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
        defaultOpen={DROP_KEYS.slice(2).some((field) => drop[field]?.enabled) || drop.rarity?.enabled}
        contentClassName="pt-2"
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-2 rounded-md border border-line bg-surface p-2.5">
            <Switch
              label={t("editor.drop.rarity")}
              checked={drop.rarity?.enabled ?? false}
              onCheckedChange={(enabled) => update({ rarity: { enabled, value: drop.rarity?.value ?? "Rare" } })}
            />
            {drop.rarity?.enabled && (
              <Select
                value={drop.rarity.value}
                ariaLabel={t("editor.drop.rarityAria")}
                options={RARITIES.map((value) => ({ value, label: getRarityLabel(value, locale) }))}
                onValueChange={(value) => update({ rarity: { enabled: true, value: value as ItemRarity } })}
              />
            )}
          </div>
          {DROP_KEYS.slice(2).map(numberControl)}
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
          onClick={() => onChange(applyTargetItemsDelta(rule.target, invalidStackIds, false, catalog))}
        >
          {t("editor.drop.removeNonStackable", { count: invalidStackIds.length })}
        </Button>
      )}
    </div>
  );
}
