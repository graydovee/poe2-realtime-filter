"use client";

import { Ban, Check, Plus, Trash2 } from "lucide-react";

import { describeBounds, type ModGroup } from "../../../lib/stash-regex";
import { REGEX_ITEMS, type RegexItem, type RegexLocale } from "../../../lib/stash-regex-data";
import { cn } from "../../../lib/cn";
import { useAppStore } from "../../state/store";
import { Chip, type BadgeTone } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { Panel } from "../ui/panel";
import { SegmentedControl } from "../ui/segmented";

const TYPES: Array<{ value: ModGroup["type"]; label: string }> = [{ value: "all", label: "且" }, { value: "any", label: "或" }, { value: "not", label: "非" }];
/** 组合方式的颜色：且金色、或青绿、非血焰色，和词缀行上标着所在组的数字一致。 */
const TONES: Record<ModGroup["type"], BadgeTone> = { all: "gold", any: "sage", not: "ember" };
export const GROUP_TONES = TONES;

/**
 * 词缀组合：高级模式的词缀条件。每组的词缀之间是且、或或非，组与组之间全部满足。
 * 当前组带金色描边；在词缀列表里点词缀文字就是加入当前组。
 */
export function ModGroups({ item, locale }: { item: RegexItem; locale: RegexLocale }) {
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const add = useAppStore((state) => state.addRegexGroup);
  const remove = useAppStore((state) => state.removeRegexGroup);
  const setType = useAppStore((state) => state.setRegexGroupType);
  const setActive = useAppStore((state) => state.setActiveRegexGroup);
  const removeMod = useAppStore((state) => state.removeRegexGroupMod);
  const byId = new Map(REGEX_ITEMS[item].mods.map((mod) => [mod.id, mod]));

  return (
    <Panel title="词缀组合" bodyClassName="@container p-2">
      <div className="flex flex-col gap-2 px-2 pb-2">
        {conditions.groups.map((group, index) => {
          const active = group.id === conditions.activeGroup;
          return (
            <section
              key={group.id}
              aria-label={`第 ${index + 1} 组`}
              className={cn("rounded-md border p-2 transition-colors duration-150", active ? "border-gold/40 bg-surface-2" : "border-line bg-surface-2/50")}
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-medium text-ink-muted">第 {index + 1} 组</h3>
                <SegmentedControl ariaLabel={`第 ${index + 1} 组词缀之间的组合方式`} value={group.type} onValueChange={(type) => setType(group.id, type)} options={TYPES} />
                <span className="ml-auto text-xs text-ink-faint">{active ? "当前组" : ""}</span>
                {!active && (
                  <Button size="sm" variant="ghost" onClick={() => setActive(group.id)}>
                    设为当前组
                  </Button>
                )}
                <IconButton size="icon-sm" label={`删除第 ${index + 1} 组`} onClick={() => remove(group.id)}>
                  <Trash2 aria-hidden="true" />
                </IconButton>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {group.mods.length === 0 && (
                  <p className="text-xs leading-relaxed text-ink-faint">{active ? "在词缀列表里点词缀文字，加入这一组。" : "这一组还没有词缀。"}</p>
                )}
                {group.mods.map((selection) => {
                  const mod = byId.get(selection.id);
                  if (!mod) return null;
                  const bounds = describeBounds(mod, selection);
                  const label = bounds ? `${mod.text[locale]} ${bounds}` : mod.text[locale];
                  return (
                    <Chip
                      key={selection.id}
                      tone={TONES[group.type]}
                      className="max-w-64"
                      icon={group.type === "not" ? <Ban aria-hidden="true" /> : <Check aria-hidden="true" />}
                      onRemove={() => removeMod(group.id, selection.id)}
                      removeLabel={`从第 ${index + 1} 组移出：${label}`}
                    >
                      {label}
                    </Chip>
                  );
                })}
              </div>
            </section>
          );
        })}
        <div>
          <Button size="sm" variant="ghost" onClick={add}>
            <Plus aria-hidden="true" />
            添加一组
          </Button>
        </div>
      </div>
    </Panel>
  );
}
