"use client";

import { useMemo, useState, type ChangeEvent, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Ban, Check, SearchX } from "lucide-react";

import { describeBounds, modRange, type ModGroup, type ModSelection, type RegexConditions } from "../../../lib/stash-regex";
import { REGEX_ITEMS, type RegexItem, type RegexLocale, type RegexMod } from "../../../lib/stash-regex-data";
import { cn } from "../../../lib/cn";
import { useAppStore } from "../../state/store";
import { Badge, badgeTones, Chip } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Input, SearchInput } from "../ui/input";
import { Panel } from "../ui/panel";
import { SegmentedControl } from "../ui/segmented";
import { GROUP_TONES } from "./mod-groups";

const AFFIX_LABELS = { prefix: "前缀", suffix: "后缀" } as const;
type Affix = keyof typeof AFFIX_LABELS;
const TYPE_LABELS: Record<ModGroup["type"], string> = { all: "且", any: "或", not: "非" };
/** 词缀条件的写法，在词缀面板的标题栏上切换。 */
const MODES: Array<{ value: RegexConditions["mode"]; label: string }> = [{ value: "simple", label: "简单" }, { value: "advanced", label: "高级" }];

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
  mod: RegexMod;
  locale: RegexLocale;
  selection: ModSelection;
  excluded?: boolean;
  onRemove: () => void;
}) {
  const text = mod.text[locale];
  const bounds = describeBounds(mod, selection);
  const label = bounds ? `${text} ${bounds}` : text;
  return (
    <Chip
      tone={excluded ? "ember" : "gold"}
      className="max-w-64"
      icon={excluded ? <Ban aria-hidden="true" /> : <Check aria-hidden="true" />}
      onRemove={onRemove}
      removeLabel={`${excluded ? "取消排除" : "取消包含"}：${label}`}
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
  mod: RegexMod;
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
  const text = mod.text[locale];
  const full = modRange(mod);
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
          aria-label={`${included ? (advanced ? "从当前组移出" : "取消包含") : advanced ? "加入当前组" : "包含"}：${text}`}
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
        <Badge>{AFFIX_LABELS[mod.affix]}</Badge>
        {mod.negative && <Badge tone="ember">负面</Badge>}
        {full && !selection && (
          <span className="hidden shrink-0 font-mono text-xs text-ink-faint @xl:inline">{mod.tiers.map(([low, high]) => `${low}~${high}`).join(" | ")}</span>
        )}
        {memberships?.map(({ groupId, index, type }) => (
          <button
            key={groupId}
            type="button"
            aria-label={`从第 ${index + 1} 组（${TYPE_LABELS[type]}）移出：${text}`}
            className={cn("inline-flex h-5 shrink-0 cursor-pointer items-center rounded-sm border px-1.5 font-mono text-xs font-medium leading-none transition-[filter] duration-150 hover:brightness-125", badgeTones[GROUP_TONES[type]])}
            onClick={() => onRemoveFromGroup?.(groupId)}
          >
            {index + 1}
          </button>
        ))}
        {onToggleExcluded && (
          <IconButton
            size="icon-sm"
            label={`${excluded ? "取消排除" : "排除"}：${text}`}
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
          <span className="text-xs text-ink-faint">数值</span>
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
          <Input type="number" aria-label={`${text}的最小值`} className="h-6 w-16 text-xs" min={full[0]} max={full[1]} step={1} placeholder={String(full[0])} value={selection.min ?? ""} onChange={bound("min")} />
          <span className="text-ink-faint">–</span>
          <Input type="number" aria-label={`${text}的最大值`} className="h-6 w-16 text-xs" min={full[0]} max={full[1]} step={1} placeholder={String(full[1])} value={selection.max ?? ""} onChange={bound("max")} />
        </div>
      )}
    </li>
  );
}

/** 词缀列表：标题栏上是条件模式；下面是搜索、前后缀和区域筛选、已选的词缀，再下面是全部词缀。碑牌按区域分段。 */
export function ModList({ item, locale }: { item: RegexItem; locale: RegexLocale }) {
  const table = REGEX_ITEMS[item];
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
  const tags = table.domains.length > 1 ? table.domains.map((domain) => ({ key: domain.key, label: domain.label })) : [{ key: "negative", label: "负面" }];
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = <T extends string>(setter: Dispatch<SetStateAction<ReadonlySet<T>>>, key: T) =>
    setter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return table.mods.filter((mod) => {
      if (!affixes.has(mod.affix)) return false;
      if (chosen.size) {
        if (item === "waystone" ? !mod.negative : !chosen.has(mod.domain)) return false;
      }
      // 简中和繁中的文字、片段都能搜到。
      if (needle && ![mod.id, mod.text.tw, mod.text.cn, mod.fragment.tw, mod.fragment.cn].some((text) => text.toLocaleLowerCase().includes(needle))) return false;
      return true;
    });
  }, [table, item, affixes, chosen, query]);

  const advanced = conditions.mode === "advanced";
  const activeGroup = conditions.groups.find((group) => group.id === conditions.activeGroup);
  const byId = new Map(table.mods.map((mod) => [mod.id, mod]));
  const renderRow = (mod: RegexMod) => (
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
      title="词缀"
      bodyClassName="@container p-2"
      actions={
        <>
          <span className="text-xs text-ink-muted">条件模式</span>
          <SegmentedControl ariaLabel="条件模式" value={conditions.mode} onValueChange={setMode} options={MODES} />
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-1.5 px-2 pt-1 pb-2">
        <SearchInput className="w-56 max-w-full" aria-label="搜索词缀" placeholder="搜索简中或繁中词缀" value={query} onChange={(event) => setQuery(event.target.value)} />
        {(["prefix", "suffix"] as Affix[]).map((affix) => (
          <ToggleButton key={affix} pressed={affixes.has(affix)} onClick={() => toggle(setAffixes, affix)}>{AFFIX_LABELS[affix]}</ToggleButton>
        ))}
        {tags.map((tag) => (
          <ToggleButton key={tag.key} pressed={chosen.has(tag.key)} onClick={() => toggle(setChosen, tag.key)}>{tag.label}</ToggleButton>
        ))}
      </div>
      {advanced ? (
        <p className="px-2 pb-2 text-xs leading-relaxed text-ink-muted">
          点词缀文字加入或移出当前组，数值行限的是它在当前组里的数值；右侧的数字是它所在的组，点数字移出。
        </p>
      ) : selected > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-2 pb-2" aria-label="已选词缀">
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
        <EmptyState compact icon={<SearchX className="size-4" aria-hidden="true" />} title="没有匹配的词缀" description="换一个关键词，或减少筛选条件。" />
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
