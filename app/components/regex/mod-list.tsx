"use client";

import { useMemo, useState, type ChangeEvent, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Ban, Check, SearchX } from "lucide-react";

import {
  formatSelectionBounds,
  type ModGroup,
  type ModSelection,
  type RegexBootstrapMod,
  type RegexConditions,
  type RegexItem,
  type RegexLocale,
} from "../../state/regex-types";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import { Badge, badgeTones, Chip } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Input, SearchInput } from "../ui/input";
import { Panel } from "../ui/panel";
import { SegmentedControl } from "../ui/segmented";
import { GROUP_TONES } from "./mod-groups";

type Affix = "prefix" | "suffix";

/** 筛选条上的开关按钮：按下时金色描边。 */
function ToggleButton({ pressed, children, onClick }: { pressed: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <Button
      size="sm"
      variant={pressed ? "secondary" : "ghost"}
      aria-pressed={pressed}
      className={cn("text-ink-muted", pressed && "border-gold/35 bg-gold/10 text-gold-bright hover:border-gold/50 hover:bg-gold/15")}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** 已选词缀的标签：包含是金色，排除是血焰色，文字后面是限定的数值。 */
function SelectionChip({ mod, locale, selection, excluded, onRemove }: {
  mod: RegexBootstrapMod;
  locale: RegexLocale;
  selection: ModSelection;
  excluded?: boolean;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const text = mod.text[locale];
  const bounds = formatSelectionBounds(selection);
  const label = bounds ? `${text} ${bounds}` : text;
  return (
    <Chip
      tone={excluded ? "ember" : "gold"}
      className="max-w-64"
      icon={excluded ? <Ban aria-hidden="true" /> : <Check aria-hidden="true" />}
      onRemove={onRemove}
      removeLabel={t(excluded ? "regex.mods.chipRemoveExclude" : "regex.mods.chipRemoveInclude", { label })}
    >
      {label}
    </Chip>
  );
}

/** 一条词缀所在的组：高级模式下标在词缀行的右侧，点一下从那一组移出。 */
type Membership = { groupId: string; index: number; type: ModGroup["type"] };

/**
 * 一条词缀。简单模式：点文字设为包含，点右侧图标设为排除；
 * 高级模式：点文字加入或移出当前组，右侧的数字是它所在的组。选中的词缀可以在第二行限数值。
 */
function ModRow({ mod, locale, selection, excluded, memberships, onToggle, onToggleExcluded, onBounds, onRemoveFromGroup }: {
  mod: RegexBootstrapMod;
  locale: RegexLocale;
  /** 简单模式下是包含的选中项；高级模式下是它在当前组里的选中项。 */
  selection?: ModSelection;
  excluded?: boolean;
  /** 给了就是高级模式。 */
  memberships?: Membership[];
  onToggle: () => void;
  onToggleExcluded?: () => void;
  onBounds: (min?: number, max?: number) => void;
  onRemoveFromGroup?: (groupId: string) => void;
}) {
  const { t } = useI18n();
  const text = mod.text[locale];
  const full = mod.range;
  const included = Boolean(selection);
  const advanced = memberships !== undefined;
  const bound = (which: "min" | "max") => (event: ChangeEvent<HTMLInputElement>) =>
    onBounds(which === "min" ? (event.target.value === "" ? undefined : Number(event.target.value)) : selection?.min,
      which === "max" ? (event.target.value === "" ? undefined : Number(event.target.value)) : selection?.max);
  return (
    <li className={cn("rounded-md transition-colors duration-150 hover:bg-surface-2/60", included && "bg-surface-2/80")}>
      <div className="flex min-w-0 items-center gap-2 px-2 py-1">
        {/* 简单模式下点文字一律是设为包含（已是包含时取消），排除的词缀点了文字也变成包含；高级模式下是加入或移出当前组。 */}
        <button
          type="button"
          aria-pressed={included}
          aria-label={t(included ? (advanced ? "regex.mods.rowAction.removeFromGroup" : "regex.mods.rowAction.uninclude") : advanced ? "regex.mods.rowAction.addToGroup" : "regex.mods.rowAction.include", { text })}
          onClick={onToggle}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 rounded-sm text-left text-sm leading-snug outline-none",
            excluded ? "text-ember" : included ? "text-gold-bright" : "text-ink",
          )}
        >
          {included ? (
            <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-gold" />
          ) : excluded ? (
            <Ban aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-ember" />
          ) : (
            <span aria-hidden="true" className="mt-0.5 w-3.5 shrink-0" />
          )}
          <span className="min-w-0 break-words">{text}</span>
        </button>
        <Badge>{t(`regex.mods.affix.${mod.affix}`)}</Badge>
        {mod.negative && <Badge tone="ember">{t("regex.mods.negative")}</Badge>}
        {full && !selection && (
          <span className="hidden shrink-0 font-mono text-xs text-ink-faint @xl:inline">{mod.tiers.map(([low, high]) => `${low}~${high}`).join(" | ")}</span>
        )}
        {memberships?.map(({ groupId, index, type }) => (
          <button
            key={groupId}
            type="button"
            aria-label={t("regex.mods.removeFromGroupBtnAria", { index: index + 1, type: t(`regex.groups.types.${type}`), text })}
            className={cn("inline-flex h-5 shrink-0 cursor-pointer items-center rounded-sm border px-1.5 font-mono text-xs font-medium leading-none transition-[filter] duration-150 hover:brightness-125", badgeTones[GROUP_TONES[type]])}
            onClick={() => onRemoveFromGroup?.(groupId)}
          >
            {index + 1}
          </button>
        ))}
        {onToggleExcluded && (
          <IconButton
            size="icon-sm"
            label={t(excluded ? "regex.mods.unexcludeBtnAria" : "regex.mods.excludeBtnAria", { text })}
            aria-pressed={Boolean(excluded)}
            className={cn(excluded && "text-ember hover:text-ember")}
            onClick={onToggleExcluded}
          >
            <Ban aria-hidden="true" />
          </IconButton>
        )}
      </div>
      {selection && full && (
        <div className="flex flex-wrap items-center gap-1.5 pb-2 pl-2">
          <span className="text-xs text-ink-faint">{t("regex.mods.valueLabel")}</span>
          {mod.tiers.map(([low, high]) => {
            const active = selection.min === low && selection.max === high;
            return (
              <Button
                key={`${low}~${high}`}
                size="sm"
                variant={active ? "secondary" : "ghost"}
                aria-pressed={active}
                className={cn("h-6 px-1.5 font-mono text-xs text-ink-muted", active && "border-gold/35 bg-gold/10 text-gold-bright hover:border-gold/50 hover:bg-gold/15")}
                onClick={() => onBounds(active ? undefined : low, active ? undefined : high)}
              >
                {low}~{high}
              </Button>
            );
          })}
          <Input type="number" aria-label={t("regex.mods.minAria", { text })} className="h-6 w-16 text-xs" min={full[0]} max={full[1]} step={1} placeholder={String(full[0])} value={selection.min ?? ""} onChange={bound("min")} />
          <span className="text-ink-faint">–</span>
          <Input type="number" aria-label={t("regex.mods.maxAria", { text })} className="h-6 w-16 text-xs" min={full[0]} max={full[1]} step={1} placeholder={String(full[1])} value={selection.max ?? ""} onChange={bound("max")} />
        </div>
      )}
    </li>
  );
}

/** 词缀列表：标题栏上是条件模式；下面是搜索、前后缀和区域筛选、已选的词缀，再下面是全部词缀。碑牌按区域分段。 */
export function ModList({ item, locale }: { item: RegexItem; locale: RegexLocale }) {
  const { t, catalogLocale } = useI18n();
  const modes: Array<{ value: RegexConditions["mode"]; label: string }> = [
    { value: "simple", label: t("regex.mods.modes.simple") },
    { value: "advanced", label: t("regex.mods.modes.advanced") },
  ];
  const bootstrap = useAppStore((state) => state.regexBootstrap);
  const table = bootstrap?.items[item];
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const setMode = useAppStore((state) => state.setRegexMode);
  const toggleIncluded = useAppStore((state) => state.toggleRegexIncluded);
  const toggleExcluded = useAppStore((state) => state.toggleRegexExcluded);
  const setBounds = useAppStore((state) => state.setRegexModBounds);
  const toggleGroupMod = useAppStore((state) => state.toggleRegexGroupMod);
  const removeGroupMod = useAppStore((state) => state.removeRegexGroupMod);
  const setGroupBounds = useAppStore((state) => state.setRegexGroupModBounds);
  const [query, setQuery] = useState("");
  const [affixes, setAffixes] = useState<ReadonlySet<Affix>>(() => new Set(["prefix", "suffix"]));
  // 碑牌按区域筛，换界石只有「负面」一个标签。
  const tags = table && table.domains.length > 1
    ? table.domains.map((domain) => ({ key: domain.key, label: domain.label }))
    : [{ key: "negative", label: t("regex.mods.negative") }];
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = <T extends string>(setter: Dispatch<SetStateAction<ReadonlySet<T>>>, key: T) =>
    setter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const visible = useMemo(() => {
    if (!table) return [];
    const needle = query.trim().toLocaleLowerCase();
    return table.mods.filter((mod) => {
      if (!affixes.has(mod.affix)) return false;
      if (chosen.size) {
        if (item === "waystone" ? !mod.negative : !chosen.has(mod.domain)) return false;
      }
      // 简中、繁中和英文的文字、片段都能搜到。
      if (needle && ![mod.id, mod.text.tw, mod.text.cn, mod.text.us, mod.fragment.tw, mod.fragment.cn, mod.fragment.us].some((text) => text?.toLocaleLowerCase().includes(needle))) return false;
      return true;
    });
  }, [table, item, affixes, chosen, query]);

  if (!table) return null;

  const advanced = conditions.mode === "advanced";
  const activeGroup = conditions.groups.find((group) => group.id === conditions.activeGroup);
  const byId = new Map(table.mods.map((mod) => [mod.id, mod]));
  const renderRow = (mod: RegexBootstrapMod) => (
    <ModRow
      key={mod.id}
      mod={mod}
      locale={locale}
      selection={advanced ? activeGroup?.mods.find((entry) => entry.id === mod.id) : conditions.included.find((entry) => entry.id === mod.id)}
      excluded={advanced ? undefined : conditions.excluded.some((entry) => entry.id === mod.id)}
      memberships={advanced ? conditions.groups.flatMap((group, index) => (group.mods.some((entry) => entry.id === mod.id) ? [{ groupId: group.id, index, type: group.type }] : [])) : undefined}
      onToggle={advanced ? () => toggleGroupMod(mod.id) : () => toggleIncluded(mod.id)}
      onToggleExcluded={advanced ? undefined : () => toggleExcluded(mod.id)}
      onBounds={advanced ? (min, max) => setGroupBounds(mod.id, min, max) : (min, max) => setBounds(mod.id, min, max)}
      onRemoveFromGroup={advanced ? (groupId) => removeGroupMod(groupId, mod.id) : undefined}
    />
  );
  const selected = conditions.included.length + conditions.excluded.length;

  return (
    <Panel
      title={t("regex.mods.title")}
      bodyClassName="@container p-2"
      actions={
        <>
          <span className="text-xs text-ink-muted">{t("regex.mods.modeLabel")}</span>
          <SegmentedControl ariaLabel={t("regex.mods.modeAria")} value={conditions.mode} onValueChange={setMode} options={modes} />
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-1.5 px-2 pt-1 pb-2">
        <SearchInput className="w-56 max-w-full" aria-label={t("regex.mods.searchAria")} placeholder={t("regex.mods.searchPlaceholder")} value={query} onChange={(event) => setQuery(event.target.value)} />
        {(["prefix", "suffix"] as Affix[]).map((affix) => (
          <ToggleButton key={affix} pressed={affixes.has(affix)} onClick={() => toggle(setAffixes, affix)}>{t(`regex.mods.affix.${affix}`)}</ToggleButton>
        ))}
        {tags.map((tag) => (
          <ToggleButton key={tag.key} pressed={chosen.has(tag.key)} onClick={() => toggle(setChosen, tag.key)}>{tag.label}</ToggleButton>
        ))}
      </div>
      {advanced ? (
        <p className="px-2 pb-2 text-xs leading-relaxed text-ink-muted">
          {t("regex.mods.advancedHint")}
        </p>
      ) : selected > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-2 pb-2" aria-label={t("regex.mods.selectedAria")}>
          {conditions.included.map((selection) => {
            const mod = byId.get(selection.id);
            return mod ? <SelectionChip key={`in-${selection.id}`} mod={mod} locale={locale} selection={selection} onRemove={() => toggleIncluded(selection.id)} /> : null;
          })}
          {conditions.excluded.map((selection) => {
            const mod = byId.get(selection.id);
            return mod ? <SelectionChip key={`out-${selection.id}`} mod={mod} locale={locale} selection={selection} excluded onRemove={() => toggleExcluded(selection.id)} /> : null;
          })}
        </div>
      ) : null}
      {visible.length === 0 ? (
        <EmptyState compact icon={<SearchX className="size-4" aria-hidden="true" />} title={t("regex.mods.emptyTitle")} description={t("regex.mods.emptyDesc")} />
      ) : table.domains.length > 1 ? (
        table.domains.map((domain) => {
          const mods = visible.filter((mod) => mod.domain === domain.key);
          if (!mods.length) return null;
          return (
            <section key={domain.key} aria-label={domain.label}>
              <h3 className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-ink-muted">{domain.label}</h3>
              <ul>{mods.map(renderRow)}</ul>
            </section>
          );
        })
      ) : (
        <ul>{visible.map(renderRow)}</ul>
      )}
    </Panel>
  );
}
