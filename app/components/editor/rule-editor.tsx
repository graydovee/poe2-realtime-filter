"use client";

import { useId } from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, Layers, PackageSearch, Share2, Trash2 } from "lucide-react";

import { cn } from "../../../lib/cn";
import { groupName, itemLabel } from "../../../lib/catalog";
import { getCatalog, profileGameVersion } from "../../../lib/data";
import { PRICE_UNITS, formatPrice, toExalted } from "../../../lib/pricing";
import { clearTargetSelection, removeTargetCategory, summarizeRuleTarget, toggleTargetItem, type CategoryChipSummary } from "../../../lib/rule-target";
import type { BaseFilter, EffectPreset, FilterRule, MarketSnapshot, PriceCurrency, PricePoint } from "../../../lib/types";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import { CurrencyIcon } from "../currency-icon";
import { DropConditionsEditor } from "../drop-conditions-editor";
import { Chip } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { Input } from "../ui/input";
import { selectTriggerClass } from "../ui/select";
import { Switch } from "../ui/switch";
import { Tooltip } from "../ui/tooltip";
import { CopyPasteButtons } from "./copy-paste-buttons";
import { EffectSection } from "./effect-section";

/** 物品条件里最多直接展示多少枚标签（优先展示整选分类，再展示散选物品），其余折叠成数量。 */
const CHIPS_LIMIT = 8;

function ItemChips({
  categories,
  extraIds,
  gameVersion,
  onRemoveCategory,
  onRemoveItem,
}: {
  categories: CategoryChipSummary[];
  extraIds: string[];
  gameVersion: string;
  onRemoveCategory: (path: string[]) => void;
  onRemoveItem: (id: string) => void;
}) {
  const { t, catalogLocale } = useI18n();
  const catalog = getCatalog(gameVersion);
  const shownCategories = categories.slice(0, CHIPS_LIMIT);
  const remainingSlots = Math.max(0, CHIPS_LIMIT - shownCategories.length);
  const shownExtras = extraIds.slice(0, remainingSlots);
  const hiddenCount = (categories.length - shownCategories.length) + (extraIds.length - shownExtras.length);

  return (
    <div className="mt-2 flex flex-wrap gap-1.5" aria-label={t("editor.rule.selectedItemsAria")}>
      {shownCategories.map((cat) => {
        const name = groupName(cat.path, catalogLocale, gameVersion);
        const label = cat.excludedCount > 0
          ? t("editor.rule.categoryExcluded", { name, count: cat.excludedCount })
          : t("editor.rule.categoryAll", { name });
        const excludedPreview = cat.excludedCount > 0
          ? cat.excludedIds
            .slice(0, 6)
            .map((id) => {
              const item = catalog.filterItemsById.get(id);
              return item ? itemLabel(item, catalogLocale) : id;
            })
            .join("、") + (cat.excludedIds.length > 6 ? "…" : "")
          : "";
        const chip = (
          <Chip
            key={`cat:${cat.key}`}
            tone="gold"
            className="max-w-60 border-gold/60 bg-gold/12 whitespace-nowrap"
            onRemove={() => onRemoveCategory(cat.path)}
            removeLabel={t("editor.rule.removeItem", { label })}
          >
            <span className="inline-flex min-w-0 items-center gap-1">
              <Layers aria-hidden="true" className="size-3 shrink-0 text-gold-bright" />
              <span className="min-w-0 truncate">{label}</span>
            </span>
          </Chip>
        );
        return excludedPreview ? (
          <Tooltip key={`cat:${cat.key}`} label={excludedPreview}>
            <span className="inline-flex">{chip}</span>
          </Tooltip>
        ) : chip;
      })}
      {shownExtras.map((id) => {
        const item = catalog.filterItemsById.get(id);
        const label = item ? itemLabel(item, catalogLocale) : id;
        return (
          <Chip
            key={id}
            tone="gold"
            className="max-w-56 whitespace-nowrap"
            onRemove={() => onRemoveItem(id)}
            removeLabel={t("editor.rule.removeItem", { label })}
          >
            <span className="min-w-0 truncate">{label}</span>
          </Chip>
        );
      })}
      {hiddenCount > 0 && <Chip className="whitespace-nowrap">{t("editor.rule.moreChip", { count: hiddenCount })}</Chip>}
    </div>
  );
}

/** 通货单位下拉：收起时只显示通货图标并带悬停中文提示，展开后显示图标与完整中文名。 */
function PriceUnitSelect({
  value,
  ariaLabel,
  onValueChange,
}: {
  value: PriceCurrency;
  ariaLabel: string;
  onValueChange: (currency: PriceCurrency) => void;
}) {
  const { t } = useI18n();
  const unitName = t(`editor.units.${value}`);
  return (
    <SelectPrimitive.Root value={value} onValueChange={(next) => onValueChange(next as PriceCurrency)}>
      <Tooltip label={unitName}>
        <SelectPrimitive.Trigger
          aria-label={t("editor.rule.priceUnitAria", { label: ariaLabel, unit: unitName })}
          className={cn(selectTriggerClass, "w-auto shrink-0 gap-1.5 px-2")}
        >
          <CurrencyIcon currency={value} size={18} decorative />
          <SelectPrimitive.Icon asChild>
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-ink-muted" />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
      </Tooltip>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          align="end"
          sideOffset={4}
          className="z-dropdown min-w-[8.5rem] overflow-hidden rounded-lg border border-line-strong/60 bg-surface-2 shadow-overlay"
        >
          <SelectPrimitive.Viewport className="p-1">
            {PRICE_UNITS.map(({ value: unit }) => (
              <SelectPrimitive.Item
                key={unit}
                value={unit}
                className="relative flex h-8 cursor-default select-none items-center rounded-sm pl-8 pr-3 text-sm text-ink outline-none data-[highlighted]:bg-surface-3 data-[state=checked]:font-medium data-[state=checked]:text-gold-bright"
              >
                <SelectPrimitive.ItemText>
                  <span className="flex items-center gap-2">
                    <CurrencyIcon currency={unit} size={16} decorative />
                    <span>{t(`editor.units.${unit}`)}</span>
                  </span>
                </SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="absolute left-2.5 flex size-4 items-center justify-center">
                  <Check aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

/** 价格区间的一个端点：数值 + 计价单位图标。剥离石没有固定汇率，按它的行情报价折算。 */
function PriceBoundEditor({ label, point, market, onChange }: {
  label: string;
  point?: PricePoint;
  market: MarketSnapshot;
  onChange: (point?: PricePoint) => void;
}) {
  const { t, locale } = useI18n();
  const currency = point?.currency ?? "divine";
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-md border border-line bg-surface px-2.5 py-2">
      <span className="text-xs text-ink-muted">{label}</span>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
        <Input
          type="number"
          min={0}
          step={0.01}
          placeholder={t("editor.rule.noLimit")}
          aria-label={t("editor.rule.valueAria", { label })}
          value={point?.amount ?? ""}
          onChange={(event) =>
            onChange(event.target.value === "" ? undefined : { amount: Number(event.target.value), currency })
          }
        />
        <PriceUnitSelect
          value={currency}
          ariaLabel={t("editor.rule.unitAria", { label })}
          onValueChange={(next) => onChange({ amount: point?.amount ?? 0, currency: next })}
        />
      </div>
      {point?.currency === "annulment" && point.amount !== 0 && (
        <span className="truncate font-mono text-xs text-ink-faint" title={t("editor.rule.convertedTip")}>
          {formatPrice(point, market, locale)}
        </span>
      )}
    </div>
  );
}

/** 选中规则的编辑器：匹配条件（物品 / 价格 / 掉落）与显示特效。实时光柱预览在右侧检查器里。 */
export function RuleEditor({
  rule,
  index,
  base,
  presets,
  market,
  onChange,
  onRemove,
}: {
  rule: FilterRule;
  index: number;
  base?: BaseFilter;
  presets: EffectPreset[];
  market: MarketSnapshot;
  onChange: (patch: Partial<FilterRule>) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const openPicker = useAppStore((state) => state.openPicker);
  const copySingleRuleCode = useAppStore((state) => state.copySingleRuleCode);
  const gameVersion = useAppStore((state) => profileGameVersion(state.profile));
  const catalog = getCatalog(gameVersion);
  const conditionId = useId();

  const selection = summarizeRuleTarget(rule.target, catalog);
  const hasItems = selection.totalCount > 0;
  const hasPrice = Boolean(rule.target.range?.min || rule.target.range?.max);
  const itemConditionOn = rule.target.itemEnabled !== false && hasItems;
  const priceConditionOn = rule.target.priceEnabled !== false && hasPrice;
  // 换算成崇高石比较，两个端点单位不同（比如 1 C 对 1 枚剥离石）时也能看出区间是否反了。
  const inExalted = (point: PricePoint | undefined) => (point ? toExalted(point, market.rates, market.prices) : undefined);
  const lower = inExalted(rule.target.range?.min);
  const upper = inExalted(rule.target.range?.max);
  const inverted = priceConditionOn && lower !== undefined && upper !== undefined && lower >= upper;

  function editTarget(patch: Partial<FilterRule["target"]>) {
    onChange({ target: { ...rule.target, ...patch } });
  }

  function editPriceBound(bound: "min" | "max", point?: PricePoint) {
    const nextRange = { ...rule.target.range, [bound]: point };
    const hasBound = Boolean(nextRange.min || nextRange.max);
    editTarget({
      range: hasBound ? nextRange : undefined,
      ...(hasBound ? { priceEnabled: true } : {}),
    });
  }

  return (
    <div className="@container min-w-0">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-1 py-2">
        <span
          aria-hidden="true"
          className="grid size-7 shrink-0 place-items-center rounded-sm border border-gold/35 bg-gold/10 font-mono text-xs text-gold-bright"
        >
          {index + 1}
        </span>
        <Input
          aria-label={t("editor.rule.nameAria", { index: index + 1 })}
          value={rule.name}
          onChange={(event) => onChange({ name: event.target.value })}
          className="h-8 min-w-0 flex-1 basis-40 border-transparent bg-transparent px-2 font-semibold hover:border-line-strong focus:border-gold focus:bg-surface"
        />
        <Switch checked={rule.enabled} onCheckedChange={(enabled) => onChange({ enabled })} label={t("editor.rule.enabled")} />
        <IconButton
          label={t("editor.ruleCode.copySingleAria", { name: rule.name || t("editor.ruleList.namePlaceholder") })}
          size="icon-sm"
          onClick={() => void copySingleRuleCode(rule.id)}
        >
          <Share2 aria-hidden="true" className="size-3.5" />
        </IconButton>
        <IconButton label={t("editor.rule.deleteRule", { name: rule.name })} variant="danger" size="icon-sm" onClick={onRemove}>
          <Trash2 aria-hidden="true" className="size-3.5" />
        </IconButton>
      </header>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-1 py-2.5">
        <Switch checked={rule.hidden} onCheckedChange={(hidden) => onChange({ hidden })} label={t("editor.rule.hideItems")} />
        <Switch checked={Boolean(rule.continue)} onCheckedChange={(next) => onChange({ continue: next || undefined })} label={t("editor.rule.continueMatch")} />
      </div>

      {rule.hidden && (
        <p className="border-b border-line bg-ember/6 px-1 py-2 text-xs leading-relaxed text-ember">
          {t("editor.rule.hiddenNote")}
        </p>
      )}

      {rule.continue && (
        <p className="border-b border-line bg-gold/6 px-1 py-2 text-xs leading-relaxed text-ink-muted">
          {t("editor.rule.continueNote")}
        </p>
      )}

      {rule.enabled && !itemConditionOn && !priceConditionOn && (hasItems || hasPrice) && (
        <p className="border-b border-line px-1 py-2 text-xs leading-relaxed text-ink-muted">
          {t("editor.rule.noEffect")}
        </p>
      )}

      <section aria-labelledby={conditionId + "-title"} className="space-y-3 p-1 pt-4">
        <h3 id={conditionId + "-title"} className="text-xs font-semibold tracking-wide text-ink-muted">
          {t("editor.rule.matchConditions")}
        </h3>
        <div className="grid gap-3 @3xl:grid-cols-2">
          <div
            className={cn(
              "min-w-0 rounded-md border p-3 transition-colors duration-150",
              itemConditionOn
                ? "border-line-strong/55 bg-surface-2/90"
                : "border-line/45 bg-bg/55",
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <h4 className={cn("text-sm font-semibold transition-colors duration-150", itemConditionOn ? "text-ink" : "text-ink-muted")}>
                {t("editor.rule.itemCondition")}
              </h4>
              <div className="flex shrink-0 items-center gap-2">
                <CopyPasteButtons ruleId={rule.id} module="item" title={t("editor.rule.itemCondition")} />
                <Switch
                  checked={itemConditionOn}
                  disabled={!hasItems}
                  onCheckedChange={(next) => editTarget({ itemEnabled: next })}
                  label={t("editor.rule.enabled")}
                  describedBy={conditionId + "-items"}
                />
              </div>
            </div>
            <div className={cn("transition-opacity duration-150", !itemConditionOn && "opacity-50 focus-within:opacity-90")}>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" variant={hasItems ? "secondary" : "primary"} onClick={() => openPicker("rule")}>
                  <PackageSearch aria-hidden="true" />
                  {hasItems ? t("editor.rule.selectedCount", { count: selection.totalCount }) : t("editor.rule.selectItems")}
                </Button>
                {hasItems && (
                  <Button size="sm" variant="ghost" onClick={() => onChange({ target: clearTargetSelection(rule.target) })}>
                    {t("editor.rule.clear")}
                  </Button>
                )}
              </div>
              {hasItems && (
                <ItemChips
                  categories={selection.categories}
                  extraIds={selection.extraItemIds}
                  gameVersion={gameVersion}
                  onRemoveCategory={(path) => onChange({ target: removeTargetCategory(rule.target, path, catalog) })}
                  onRemoveItem={(id) => onChange({ target: toggleTargetItem(rule.target, id, catalog) })}
                />
              )}
            </div>
            <p id={conditionId + "-items"} className="mt-2 text-xs leading-relaxed text-ink-muted">
              {!hasItems
                ? t("editor.rule.itemHintNone")
                : itemConditionOn
                  ? priceConditionOn
                    ? t("editor.rule.itemHintBoth")
                    : t("editor.rule.itemHintOnly")
                  : t("editor.rule.itemHintOff")}
            </p>
          </div>

          <div
            className={cn(
              "min-w-0 rounded-md border p-3 transition-colors duration-150",
              priceConditionOn
                ? "border-line-strong/55 bg-surface-2/90"
                : "border-line/45 bg-bg/55",
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <h4 className={cn("text-sm font-semibold transition-colors duration-150", priceConditionOn ? "text-ink" : "text-ink-muted")}>
                {t("editor.rule.priceCondition")}
              </h4>
              <div className="flex shrink-0 items-center gap-2">
                <CopyPasteButtons ruleId={rule.id} module="price" title={t("editor.rule.priceCondition")} />
                <Switch
                  checked={priceConditionOn}
                  disabled={!hasPrice}
                  onCheckedChange={(next) => editTarget({ priceEnabled: next })}
                  label={t("editor.rule.enabled")}
                  describedBy={conditionId + "-price"}
                />
              </div>
            </div>
            <div
              className={cn(
                "mt-3 grid gap-2 transition-opacity duration-150 sm:grid-cols-2",
                !priceConditionOn && "opacity-50 focus-within:opacity-90",
              )}
            >
              <PriceBoundEditor
                label={t("editor.rule.lowerBound")}
                point={rule.target.range?.min}
                market={market}
                onChange={(point) => editPriceBound("min", point)}
              />
              <PriceBoundEditor
                label={t("editor.rule.upperBound")}
                point={rule.target.range?.max}
                market={market}
                onChange={(point) => editPriceBound("max", point)}
              />
            </div>
            <p id={conditionId + "-price"} className={`mt-2 text-xs leading-relaxed ${inverted ? "text-ember" : "text-ink-muted"}`} role={inverted ? "status" : undefined}>
              {inverted
                ? t("editor.rule.priceInverted")
                : !hasPrice
                  ? t("editor.rule.priceNone")
                  : !priceConditionOn
                    ? t("editor.rule.priceOff")
                    : t("editor.rule.priceOpen")}
            </p>
          </div>
        </div>

        <div className="rounded-md border border-line bg-surface-2/70">
          <DropConditionsEditor rule={rule} onChange={editTarget} />
        </div>
      </section>

      <section aria-label={t("editor.rule.displayEffects")} className="border-t border-line p-1 pt-4">
        <h3 className="mb-3 text-xs font-semibold tracking-wide text-ink-muted">{t("editor.rule.displayEffects")}</h3>
        <EffectSection rule={rule} presets={presets} base={base} />
      </section>
    </div>
  );
}
