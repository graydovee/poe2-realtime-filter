import { SAVED_CONDITIONS_TEXT } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import { EMPTY_CONDITIONS, type ModGroup, type ModSelection, type RegexConditions, type RegexRange } from "./stash-regex";
import { REGEX_ITEMS, type RegexItem } from "./stash-regex-data";

export const SAVED_NAME_MAX = 80;

/** 一条常用条件：换界石或碑牌的一组条件，连同它的名字。 */
export type SavedConditions = { id: string; name: string; item: RegexItem; conditions: RegexConditions };

/** 保存时送出去的内容；没有 `id` 的是新条目。 */
export type SavedConditionsInput = { id?: string; name: string; item: RegexItem; conditions: RegexConditions };

/** 文件里的条件：经过 JSON 往返，空端点是 `null`，后来才加的字段可能没有。 */
export type StoredConditions = Partial<RegexConditions>;

/** 空端点存成 `null`，只在是有限数时才算填了。 */
const endpoint = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

const range = (value: unknown): RegexRange | undefined => (Array.isArray(value) ? [endpoint(value[0]), endpoint(value[1])] : undefined);

const selections = (value: unknown): ModSelection[] =>
  Array.isArray(value)
    ? value
        .filter((selection): selection is ModSelection => typeof selection?.id === "string")
        .map(({ id, min, max }) => ({ id, min: endpoint(min), max: endpoint(max) }))
    : [];

/**
 * 复原一条常用条件：整理成界面上用的形状。空端点还原成 `undefined`，补上条件模式的字段，
 * 丢掉词缀表里已经没有的词缀，当前组指向不存在的组时改成最后一组。`dropped` 是丢掉的词缀数。
 */
export function restoreConditions(item: RegexItem, stored: StoredConditions): { conditions: RegexConditions; dropped: number } {
  const known = new Set(REGEX_ITEMS[item].mods.map((mod) => mod.id));
  const kept = (list: ModSelection[]) => list.filter((selection) => known.has(selection.id));
  const groups: ModGroup[] = (Array.isArray(stored.groups) ? stored.groups : [])
    .filter((group): group is ModGroup => typeof group?.id === "string")
    .map((group) => ({ ...group, mods: kept(selections(group.mods)) }));
  const included = kept(selections(stored.included));
  const excluded = kept(selections(stored.excluded));
  const storedLists: unknown[] = [stored.included, stored.excluded, ...((stored.groups ?? []) as Array<{ mods?: unknown }>).map((group) => group.mods)];
  const count = (list: unknown) => selections(list).length;
  const restored = included.length + excluded.length + groups.reduce((sum, group) => sum + group.mods.length, 0);
  const active = groups.some((group) => group.id === stored.activeGroup) ? stored.activeGroup ?? "" : (groups[groups.length - 1]?.id ?? "");
  return {
    conditions: {
      ...EMPTY_CONDITIONS,
      ...stored,
      thresholds: { ...stored.thresholds },
      tier: range(stored.tier),
      revives: range(stored.revives),
      uses: range(stored.uses),
      included,
      excluded,
      groups,
      activeGroup: active,
    },
    dropped: storedLists.reduce<number>((sum, list) => sum + count(list), 0) - restored,
  };
}

/** 条目在列表里的摘要：条件模式和词缀的数量。 */
export function describeSaved(saved: Pick<SavedConditions, "conditions">, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  const { conditions } = saved;
  if (conditions.mode === "advanced") return SAVED_CONDITIONS_TEXT.advanced(conditions.groups?.length ?? 0, locale);
  return SAVED_CONDITIONS_TEXT.simple((conditions.included?.length ?? 0) + (conditions.excluded?.length ?? 0), locale);
}
