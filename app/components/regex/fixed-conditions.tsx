"use client";

import type { ChangeEvent, ReactNode } from "react";

import type {
  EnumSelection,
  RegexConditions,
  RegexEnum,
  RegexItem,
  RegexLocale,
  RegexRange,
  RegexThreshold,
  TabletProps,
  WaystoneProps,
} from "../../state/regex-types";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import { Checkbox } from "../ui/checkbox";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { Panel } from "../ui/panel";
import { SegmentedControl } from "../ui/segmented";
import { Switch } from "../ui/switch";

type Patch = (patch: Partial<RegexConditions>) => void;
type Shared = { conditions: RegexConditions; patch: Patch; locale: RegexLocale };

/** 数值输入框的值和变更：清空时是 undefined。 */
const number = (value: number | undefined, onChange: (value: number | undefined) => void) => ({
  value: value ?? "",
  onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value === "" ? undefined : Number(event.target.value)),
});

/** 一行带标签的条件。 */
function Group({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className="text-xs font-medium text-ink-muted">{label}</span>
      {children}
    </div>
  );
}

/** 从某个数到某个数的区间，一个端点留空就是不限那一头，两个都留空就是全程（不生效）。 */
function RangeField({ label, value, full, onChange, hint, className }: {
  label: string;
  value?: RegexRange;
  full: [number, number];
  onChange: (value?: RegexRange) => void;
  hint?: string;
  className?: string;
}) {
  const { t, catalogLocale } = useI18n();
  const bound = (which: 0 | 1) => (next: number | undefined) => {
    const other = value?.[1 - which];
    if (next === undefined && other === undefined) onChange(undefined);
    else onChange([which === 0 ? next : other, which === 1 ? next : other]);
  };
  return (
    <Field label={label} hint={hint} className={className}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Input type="number" className="min-w-0" min={full[0]} max={full[1]} step={1} placeholder={String(full[0])} aria-label={t("regex.fixed.minAria", { label })} {...number(value?.[0], bound(0))} />
        <span className="shrink-0 text-ink-faint">–</span>
        <Input type="number" className="min-w-0" min={full[0]} max={full[1]} step={1} placeholder={String(full[1])} aria-label={t("regex.fixed.maxAria", { label })} {...number(value?.[1], bound(1))} />
      </div>
    </Field>
  );
}

/** 多选项：勾选若干项，再选是包括还是排除。一项都没勾时不生效。 */
function EnumField({ prop, locale, value, onChange }: { prop: RegexEnum; locale: RegexLocale; value?: EnumSelection; onChange: (value?: EnumSelection) => void }) {
  const { t, catalogLocale } = useI18n();
  const selected = value?.selected ?? [];
  const mode = value?.mode ?? "include";
  const toggle = (option: string) => {
    const next = selected.includes(option) ? selected.filter((entry) => entry !== option) : [...selected, option];
    onChange(next.length ? { selected: next, mode } : undefined);
  };
  return (
    <Group label={prop.label[catalogLocale]}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {prop.options.map((option) => (
          <label key={option} className="flex cursor-pointer items-center gap-1.5 text-sm text-ink select-none">
            <Checkbox checked={selected.includes(option)} onCheckedChange={() => toggle(option)} />
            {prop.labels[catalogLocale][option]}
          </label>
        ))}
        {selected.length > 0 && (
          <SegmentedControl
            ariaLabel={t("regex.fixed.includeExcludeAria", { label: prop.label[catalogLocale] })}
            value={mode}
            onValueChange={(next) => onChange({ selected, mode: next })}
            options={[{ value: "include", label: t("regex.fixed.include") }, { value: "exclude", label: t("regex.fixed.exclude") }]}
          />
        )}
      </div>
    </Group>
  );
}

function ThresholdField({ threshold, locale, value, onChange }: { threshold: RegexThreshold; locale: RegexLocale; value?: number; onChange: (value?: number) => void }) {
  const { t, catalogLocale } = useI18n();
  return (
    <Field label={`${threshold.label[catalogLocale]} ≥`}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Input type="number" className="min-w-0" min={1} step={1} placeholder={t("regex.fixed.unlimited")} {...number(value, onChange)} />
        <span className="shrink-0 text-sm text-ink-faint">%</span>
      </div>
    </Field>
  );
}

/** 换界石：五项数值门槛、阶级、复活次数、稀有度、腐化。 */
function WaystoneConditions({ conditions, patch, locale, props }: Shared & { props: WaystoneProps }) {
  const { t, catalogLocale } = useI18n();
  return (
    <>
      <Group label={t("regex.fixed.thresholds")}>
        <div className="grid gap-3 @xl:grid-cols-2 @3xl:grid-cols-3">
          {props.thresholds.map((threshold) => (
            <ThresholdField key={threshold.key} threshold={threshold} locale={locale} value={conditions.thresholds[threshold.key]}
              onChange={(value) => patch({ thresholds: { ...conditions.thresholds, [threshold.key]: value } })} />
          ))}
        </div>
        <Switch className="mt-1" checked={conditions.roundToTen} onCheckedChange={(roundToTen) => patch({ roundToTen })} label={t("regex.fixed.roundToTen")} title={t("regex.fixed.roundToTenTitle")} />
      </Group>
      <div className="grid gap-4 @xl:grid-cols-2">
        <RangeField label={props.tier.label[catalogLocale]} value={conditions.tier} full={props.tier.full} onChange={(tier) => patch({ tier })} />
        <RangeField label={props.revives.label[catalogLocale]} value={conditions.revives} full={props.revives.full} onChange={(revives) => patch({ revives })} />
      </div>
      <EnumField prop={props.rarity} locale={locale} value={conditions.rarity} onChange={(rarity) => patch({ rarity })} />
      <Group label={props.corrupted.label[catalogLocale]}>
        <SegmentedControl
          className="self-start"
          ariaLabel={props.corrupted.label[catalogLocale]}
          value={conditions.corrupted ?? "any"}
          onValueChange={(next) => patch({ corrupted: next === "any" ? undefined : next })}
          options={[
            { value: "any", label: t("regex.fixed.any") },
            { value: "include", label: t("regex.fixed.onlyFlag", { label: props.corrupted.label[catalogLocale] }) },
            { value: "exclude", label: t("regex.fixed.excludeFlag", { label: props.corrupted.label[catalogLocale] }) },
          ]}
        />
      </Group>
    </>
  );
}

/** 碑牌：剩余次数、稀有度、类型。 */
function TabletConditions({ conditions, patch, locale, props }: Shared & { props: TabletProps }) {
  const { catalogLocale } = useI18n();
  return (
    <>
      <RangeField label={props.uses.label[catalogLocale]} value={conditions.uses} full={props.uses.full} onChange={(uses) => patch({ uses })} />
      <EnumField prop={props.rarity} locale={locale} value={conditions.rarity} onChange={(rarity) => patch({ rarity })} />
      <EnumField prop={props.type} locale={locale} value={conditions.type} onChange={(type) => patch({ type })} />
    </>
  );
}

/** 价格备注：金额区间和通货，按公开仓库备注里的 `~b/o 价格 通货` 筛选。 */
function PriceConditions({ conditions, patch, prop }: Shared & { prop: WaystoneProps["price"] }) {
  const { t, catalogLocale } = useI18n();
  const price = conditions.price ?? { currencies: [] };
  const toggleCurrency = (value: string) =>
    patch({ price: { ...price, currencies: price.currencies.includes(value) ? price.currencies.filter((entry) => entry !== value) : [...price.currencies, value] } });
  return (
    <Group label={t("regex.fixed.priceNote")}>
      <div className="flex flex-col gap-3 @xl:flex-row @xl:items-start">
        <RangeField
          className="@xl:w-56 @xl:shrink-0"
          label={t("regex.fixed.amount")}
          hint={t("regex.fixed.amountHint")}
          value={conditions.price && (conditions.price.min !== undefined || conditions.price.max !== undefined) ? [conditions.price.min, conditions.price.max] : undefined}
          full={prop.full}
          onChange={(range) => patch({ price: { min: range?.[0], max: range?.[1], currencies: price.currencies } })}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 @xl:pt-5">
          {prop.currencies.map((currency) => (
            <label key={currency.value} className="flex cursor-pointer items-center gap-1.5 text-sm text-ink select-none">
              <Checkbox checked={price.currencies.includes(currency.value)} onCheckedChange={() => toggleCurrency(currency.value)} />
              {currency.label[catalogLocale]}
            </label>
          ))}
        </div>
      </div>
    </Group>
  );
}

/** 固定条件：换界石有数值门槛、阶级、复活次数、稀有度、腐化和价格备注，碑牌有剩余次数、稀有度、类型和价格备注。 */
export function FixedConditions({ item, locale }: { item: RegexItem; locale: RegexLocale }) {
  const { t } = useI18n();
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const bootstrap = useAppStore((state) => state.regexBootstrap);
  const patch = useAppStore((state) => state.patchRegex);
  if (!bootstrap) return null;
  const shared = { conditions, patch, locale };
  return (
    <Panel title={t("regex.fixed.title")} bodyClassName="@container p-4">
      <div className="flex flex-col gap-4">
        {item === "waystone" ? (
          <WaystoneConditions {...shared} props={bootstrap.items.waystone.props} />
        ) : (
          <TabletConditions {...shared} props={bootstrap.items.tablet.props} />
        )}
        <PriceConditions {...shared} prop={bootstrap.items[item].props.price} />
      </div>
    </Panel>
  );
}
