import { STASH_REGEX_ERRORS } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import { REGEX_ITEMS, regexMod, type RegexEnum, type RegexItem, type RegexLocale, type RegexMod, type RegexSpan, type RegexThreshold } from "./stash-regex-data";

/** 游戏仓库搜索框的字数上限。 */
export const STASH_SEARCH_LIMIT = 250;

type Range = [number, number];

/** 条件里填的区间：一个端点没填就是不限那一头。 */
export type RegexRange = [number | undefined, number | undefined];

/** 选中的词缀。`min`、`max` 是数值范围，取词缀自己的端点或不写表示不限数值，只按片段匹配。 */
export type ModSelection = { id: string; min?: number; max?: number };

/** 词缀组合里的一组：组内的词缀是且（全部满足）、或（任一满足）还是非（都不能有）。 */
export type ModGroup = { id: string; type: "all" | "any" | "not"; mods: ModSelection[] };

/** 多选项：选了哪些，以及是包括还是排除。 */
export type EnumSelection = { selected: string[]; mode: "include" | "exclude" };

export type PriceSelection = { min?: number; max?: number; currencies: string[] };

/** 一件物品上选的全部条件。 */
export type RegexConditions = {
  /** 数值门槛，键是固定条件的 key。 */
  thresholds: Record<string, number | undefined>;
  /** 门槛向下取整到十位，正则更短。 */
  roundToTen: boolean;
  tier?: RegexRange;
  revives?: RegexRange;
  uses?: RegexRange;
  rarity?: EnumSelection;
  type?: EnumSelection;
  corrupted?: "include" | "exclude";
  price?: PriceSelection;
  /** 条件模式：简单模式用包含、排除和匹配方式；高级模式用词缀组合。 */
  mode: "simple" | "advanced";
  /** 包含的词缀之间是全部满足还是任一满足（简单模式）。 */
  match: "all" | "any";
  included: ModSelection[];
  excluded: ModSelection[];
  /** 词缀组合（高级模式）。多组之间全部满足。 */
  groups: ModGroup[];
  /** 高级模式下点词缀文字时加入的那一组。 */
  activeGroup: string;
};

export const EMPTY_CONDITIONS: RegexConditions = {
  thresholds: {}, roundToTen: false, mode: "simple", match: "all", included: [], excluded: [], groups: [], activeGroup: "",
};

export type RegexResult = {
  /** 引号里的各个块，按拼出来的顺序。 */
  blocks: string[];
  text: string;
  length: number;
  tooLong: boolean;
};

// ---- 数值正则 ----

/** [low, high] 里的每个整数，写成按十进制位拆开的数字类：15~25 → `(1[5-9]|2[0-5])`。负数带 `-` 前缀。 */
export function rangeRegex(low: number, high: number): string {
  return "(" + rangeAlternatives(low, high) + ")";
}

function rangeAlternatives(first: number, second: number): string {
  const [low, high] = first <= second ? [first, second] : [second, first];
  if (low === high) return String(low);
  if (high - low === 1) return `${low}|${high}`;
  const negatives = low < 0 ? segments(high < 0 ? Math.abs(high) : 1, Math.abs(low)) : [];
  const positives = high >= 0 ? segments(low < 0 ? 0 : low, high) : [];
  const negativeOnly = negatives.filter((pattern) => !positives.includes(pattern)).map((pattern) => "-" + pattern);
  // 正负两边都有的数字类合并成带 `-?` 的一档。
  const shared = negatives.filter((pattern) => positives.includes(pattern)).map((pattern) => "-?" + pattern);
  const positiveOnly = positives.filter((pattern) => !negatives.includes(pattern));
  return [...negativeOnly, ...shared, ...positiveOnly].join("|");
}

/** [low, high] 按分割点拆成连续的几段，每段一个数字类；末尾连续的 0-9 位合并成 `\d{n,m}`。 */
function segments(low: number, high: number): string[] {
  const result: string[] = [];
  let previous: { pattern: string; counts: number[] } | undefined;
  let start = low;
  for (const end of splits(low, high)) {
    const [pattern, count] = segment(start, end);
    if (previous && previous.pattern === pattern) {
      // 和上一段的数字类相同：把两段末尾的位数并成一个区间。
      if (previous.counts.length > 1) previous.counts.pop();
      previous.counts.push(count);
      result[result.length - 1] = previous.pattern + repeat(previous.counts);
    } else {
      previous = { pattern, counts: [count] };
      result.push(pattern + repeat([count]));
    }
    start = end + 1;
  }
  return result;
}

/** [low, high] 的分割点：从 low 往上到 9 结尾的数、从 high 往下到 0 结尾的数减一，加上 high 本身。 */
function splits(low: number, high: number): number[] {
  const points = new Set<number>([high]);
  for (let width = 1, point = upToNines(low, width); low <= point && point <= high; width += 1, point = upToNines(low, width)) points.add(point);
  for (let width = 1, point = downToTens(high + 1, width) - 1; low < point && point <= high; width += 1, point = downToTens(high + 1, width) - 1) points.add(point);
  return [...points].sort((a, b) => a - b);
}

/** 把 value 末尾 width 位换成 9；width 不少于位数时就是 width 位的最大值。 */
function upToNines(value: number, width: number): number {
  const text = String(value);
  if (width >= text.length) return 10 ** width - 1;
  return Number(text.slice(0, -width) + "9".repeat(width));
}

const downToTens = (value: number, width: number) => value - (value % 10 ** width);

/** 位数对齐后逐位比较：相同的位照写，整段 0-9 的位计一次数，其余写成数字类。 */
function segment(low: number, high: number): [pattern: string, count: number] {
  const size = Math.max(String(low).length, String(high).length);
  let pattern = "";
  let count = 0;
  for (const [lowDigit, highDigit] of pairDigits(String(low).padStart(size, "0"), String(high).padStart(size, "0"))) {
    if (lowDigit === highDigit) pattern += lowDigit;
    else if (lowDigit === "0" && highDigit === "9") count += 1;
    else pattern += `[${lowDigit}${Number(highDigit) - Number(lowDigit) === 1 ? "" : "-"}${highDigit}]`;
  }
  return [count ? pattern + "\\d" : pattern, count];
}

function* pairDigits(low: string, high: string): Generator<[string, string]> {
  for (let index = 0; index < low.length; index += 1) yield [low[index], high[index]];
}

const repeat = (counts: number[]) => (counts.length > 1 || counts[0] > 1 ? "{" + counts.join(",") + "}" : "");

/** 不小于 value 的数：高位用数字类，其余位用 `.` 通配，60 → `([6-9].|\d..)`。通配符匹配任意字符，后面要紧跟单位或边界。 */
export function atLeastRegex(value: number, roundToTen = false, uiLocale: UiLocale = DEFAULT_UI_LOCALE): string {
  if (value < 1) throw new Error(STASH_REGEX_ERRORS.thresholdMustBePositive(value, uiLocale));
  if (roundToTen && value < 10) return ".";
  const target = roundToTen ? value - (value % 10) : value;
  const digits = String(target);
  if (digits.length === 1) return `(${span(Number(digits), 9)}|\\d..?)`;
  return "(" + [...atLeastAlternatives(digits), "\\d" + ".".repeat(digits.length)].join("|") + ")";
}

/** 位数和 digits 相同、且不小于 digits 的数，各位的写法。 */
function atLeastAlternatives(digits: string): string[] {
  const head = Number(digits[0]);
  if ([...digits.slice(1)].every((digit) => digit === "0")) return [span(head, 9) + ".".repeat(digits.length - 1)];
  if (digits.length === 2) {
    const rest = Number(digits[1]);
    if (head === 9) return ["9" + span(rest, 9)];
    return [`${head}${span(rest, 9)}`, span(head + 1, 9) + "."];
  }
  const inner = atLeastAlternatives(digits.slice(1));
  const core = [inner.length > 1 ? `${head}(${inner.join("|")})` : `${head}${inner[0]}`];
  return head === 9 ? core : [...core, span(head + 1, 9) + ".".repeat(digits.length - 1)];
}

/** 一位数字 [low, high] 的数字类：5 → `5`、[5-9] → `[5-9]`、[8-9] → `[89]`。 */
function span(low: number, high: number): string {
  if (low === high) return String(low);
  return high - low === 1 ? `[${low}${high}]` : `[${low}-${high}]`;
}

/** 不超过两位的小整数区间（阶级、次数）写成数字类。`split` 时跨十位拆成个位段和十位段：3~10 → `[3-9]`、`10`。 */
export function spanRegex(low: number, high: number, split = false): string[] {
  if (!split) return [digitClass(between(low, high))];
  return [digitClass(between(low, Math.min(9, high))), digitClass(between(Math.max(10, low), high))].filter(Boolean);
}

/** [from, to] 之间的整数。 */
const between = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);

function digitClass(values: number[]): string {
  if (!values.length) return "";
  if (values.length === 1) return String(values[0]);
  // 十位段首位都是 1，写成 `1[012345]`。
  if (values[0] >= 10) return "1[" + values.map((value) => String(value)[1]).join("") + "]";
  return values.length > 2 ? `[${values[0]}-${values[values.length - 1]}]` : "[" + values.join("") + "]";
}

// ---- 块 ----

const group = (parts: string[]) => (parts.length === 1 ? parts[0] : "(" + parts.join("|") + ")");

/** 多选项的块：`(魔|稀)` 或 `!魔`。全选或不选时为空。 */
export function enumBlock(options: string[], selected: string[], mode: "include" | "exclude" = "include"): string {
  const chosen = options.filter((option) => selected.includes(option));
  if (!chosen.length || (mode === "include" && chosen.length === options.length)) return "";
  // 块首的 ! 否定整块，所以几个选项留在同一个括号里。
  return (mode === "exclude" ? "!" : "") + group(chosen.length === options.length ? options : chosen);
}

/** 阶级、次数这类区间的块。取满全程时为空。`repeat` 时每段各套一次模板（`[5-9] 阶）|1[012345] 阶）`），否则把各段合并后套一次（`剩餘([3-9]|10)`）。 */
function spanBlock(prop: RegexSpan, locale: RegexLocale, range: RegexRange | undefined, split: boolean, repeatTemplate: boolean): string {
  if (!range) return "";
  const [min, max] = prop.full;
  // 填反或超出全程的端点收回到全程上。
  const clamp = (value: number | undefined, fallback: number) => Math.min(max, Math.max(min, value ?? fallback));
  const low = Math.min(clamp(range[0], min), clamp(range[1], max));
  const high = Math.max(clamp(range[0], min), clamp(range[1], max));
  if (low === min && high === max) return "";
  const template = prop.template[locale];
  const parts = spanRegex(low, high, split);
  return repeatTemplate ? parts.map((part) => template.replaceAll("##", part)).join("|") : template.replaceAll("##", parts.join("|"));
}

function thresholdBlock(threshold: RegexThreshold, locale: RegexLocale, value: number | undefined, roundToTen: boolean): string {
  if (!value) return "";
  return threshold.template[locale].replaceAll("##", atLeastRegex(value, roundToTen));
}

function priceBlock(price: NonNullable<RegexConditions["price"]>, locale: RegexLocale, item: RegexItem): string {
  const { min, max, currencies } = price;
  const [low, high] = REGEX_ITEMS[item].props.price.full;
  if (!min || !max || min < low || max > high || min > max || !currencies.length) return "";
  return "~b/o " + rangeRegex(min, max) + " " + (currencies.length === 1 ? currencies[0] : "(" + currencies.join("|") + ")");
}

/** 词缀数值的全程：各档位下限里最小的和上限里最大的。没有档位的词缀返回 undefined。 */
export function modRange(mod: RegexMod): Range | undefined {
  if (!mod.tiers.length) return undefined;
  return [Math.min(...mod.tiers.map(([low]) => low)), Math.max(...mod.tiers.map(([, high]) => high))];
}

/**
 * 一条词缀的块：不限数值时只有片段；限了数值时区间正则后面接 `\s*\(`（游戏里数值后面跟着区间注释），
 * 再按数值位置和片段拼起来。
 */
export function modPattern(mod: RegexMod, locale: RegexLocale, bounds?: { min?: number; max?: number }): string {
  const fragment = mod.fragment[locale];
  const full = modRange(mod);
  if (!full) return fragment;
  // 超出词缀全程的端点收回到全程上。
  const clamp = (value: number | undefined, fallback: number) => Math.min(full[1], Math.max(full[0], value ?? fallback));
  const low = Math.min(clamp(bounds?.min, full[0]), clamp(bounds?.max, full[1]));
  const high = Math.max(clamp(bounds?.min, full[0]), clamp(bounds?.max, full[1]));
  if (low === full[0] && high === full[1]) return fragment;
  const number = rangeRegex(low, high) + "\\s*\\(";
  const position = mod.position[locale];
  if (position === "before") return `${number}.*${fragment}`;
  if (position === "after") return `${fragment}.*${number}`;
  if (position.includes("##")) return position.replaceAll("##", number);
  return fragment;
}

const selectionPattern = (item: RegexItem, locale: RegexLocale, selection: ModSelection) => {
  const mod = regexMod(item, selection.id);
  return mod ? modPattern(mod, locale, selection) : "";
};

/** 当前模式下的词缀组合。简单模式是包含的词缀一组（按匹配方式）、排除的词缀一组；高级模式就是条件里的组合。 */
export function conditionGroups(conditions: RegexConditions): ModGroup[] {
  if (conditions.mode === "advanced") return conditions.groups;
  return [
    ...(conditions.included.length ? [{ id: "", type: conditions.match, mods: conditions.included }] : []),
    ...(conditions.excluded.length ? [{ id: "", type: "not" as const, mods: conditions.excluded }] : []),
  ];
}

/** 词缀组合的块：且的组里每条词缀一块，或的组合成一块，非的组合成一块并以 `!` 开头。空组没有块。 */
function modBlocks(item: RegexItem, locale: RegexLocale, conditions: RegexConditions): string[] {
  const blocks: string[] = [];
  for (const { type, mods } of conditionGroups(conditions)) {
    const parts = mods.map((selection) => selectionPattern(item, locale, selection)).filter(Boolean);
    if (!parts.length) continue;
    if (type === "all") blocks.push(...parts);
    else blocks.push((type === "not" ? "!" : "") + parts.join("|"));
  }
  return blocks;
}

/**
 * 按条件拼出仓库搜索串。引号块之间用空格连接，是与的关系：
 * 换界石依次是数值门槛、阶级、复活次数、稀有度、腐化、词缀、价格备注；
 * 碑牌依次是剩余次数、稀有度、类型、词缀、价格备注。
 * 词缀按组合成块，见 `modBlocks`。
 */
export function buildRegex(item: RegexItem, locale: RegexLocale, conditions: RegexConditions): RegexResult {
  const blocks: string[] = [];
  if (item === "waystone") {
    const { props } = REGEX_ITEMS.waystone;
    for (const threshold of props.thresholds) blocks.push(thresholdBlock(threshold, locale, conditions.thresholds[threshold.key], conditions.roundToTen));
    blocks.push(spanBlock(props.tier, locale, conditions.tier, true, true));
    blocks.push(spanBlock(props.revives, locale, conditions.revives, false, false));
    blocks.push(conditions.rarity ? enumBlock(props.rarity.options.map((option) => props.rarity.values[locale][option]), conditions.rarity.selected.map((option) => props.rarity.values[locale][option]), conditions.rarity.mode) : "");
    blocks.push(conditions.corrupted ? (conditions.corrupted === "exclude" ? "!" : "") + props.corrupted.value[locale] : "");
  } else {
    const { props } = REGEX_ITEMS.tablet;
    blocks.push(spanBlock(props.uses, locale, conditions.uses, true, false));
    blocks.push(conditions.rarity ? enumBlock(props.rarity.options.map((option) => props.rarity.values[locale][option]), conditions.rarity.selected.map((option) => props.rarity.values[locale][option]), conditions.rarity.mode) : "");
    blocks.push(conditions.type ? enumBlock(props.type.options.map((option) => props.type.values[locale][option]), conditions.type.selected.map((option) => props.type.values[locale][option]), conditions.type.mode) : "");
  }
  blocks.push(...modBlocks(item, locale, conditions));
  blocks.push(conditions.price ? priceBlock(conditions.price, locale, item) : "");
  const chosen = blocks.filter(Boolean);
  const text = chosen.map((block) => `"${block}"`).join(" ");
  return { blocks: chosen, text, length: text.length, tooLong: text.length > STASH_SEARCH_LIMIT };
}

/** 这件物品上有没有选任何条件。 */
export function hasConditions(conditions: RegexConditions): boolean {
  return Boolean(Object.values(conditions.thresholds).some(Boolean) || conditions.tier || conditions.revives || conditions.uses || conditions.rarity?.selected.length
    || conditions.type?.selected.length || conditions.corrupted || conditions.price?.currencies.length || conditions.included.length || conditions.excluded.length
    || conditions.groups.some((group) => group.mods.length));
}

// ---- 选词缀 ----

/** 点词缀文字：在包含和未选之间切换。设为包含时不再是排除。 */
export function toggleIncluded(conditions: RegexConditions, id: string): RegexConditions {
  if (conditions.included.some((selection) => selection.id === id)) return { ...conditions, included: conditions.included.filter((selection) => selection.id !== id) };
  return { ...conditions, included: [...conditions.included, { id }], excluded: conditions.excluded.filter((selection) => selection.id !== id) };
}

/** 点词缀右侧的图标：在排除和未选之间切换。设为排除时不再是包含。 */
export function toggleExcluded(conditions: RegexConditions, id: string): RegexConditions {
  if (conditions.excluded.some((selection) => selection.id === id)) return { ...conditions, excluded: conditions.excluded.filter((selection) => selection.id !== id) };
  return { ...conditions, excluded: [...conditions.excluded, { id }], included: conditions.included.filter((selection) => selection.id !== id) };
}

/** 给已选的词缀限数值；两个端点都不给就是不限。 */
export function setModBounds(conditions: RegexConditions, id: string, min?: number, max?: number): RegexConditions {
  const bounds = { id, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
  const apply = (list: ModSelection[]) => list.map((selection) => (selection.id === id ? bounds : selection));
  return { ...conditions, included: apply(conditions.included), excluded: apply(conditions.excluded) };
}

// ---- 词缀组合（高级模式） ----

const updateGroup = (conditions: RegexConditions, id: string, update: (mods: ModSelection[]) => ModSelection[]): RegexConditions =>
  ({ ...conditions, groups: conditions.groups.map((group) => (group.id === id ? { ...group, mods: update(group.mods) } : group)) });

/** 简单模式的条件起组：包含的词缀一组（按匹配方式），排除的词缀一组；都没有时是一组空的「且」。 */
function seedGroups(conditions: RegexConditions): ModGroup[] {
  const groups: ModGroup[] = [];
  if (conditions.included.length) groups.push({ id: "1", type: conditions.match, mods: conditions.included });
  if (conditions.excluded.length) groups.push({ id: String(groups.length + 1), type: "not", mods: conditions.excluded });
  return groups.length ? groups : [{ id: "1", type: "all", mods: [] }];
}

/** 切换条件模式。进入高级模式时还没有组合就按简单模式的条件起组，最后一组是当前组；回到简单模式时组合留着。 */
export function setConditionMode(conditions: RegexConditions, mode: RegexConditions["mode"]): RegexConditions {
  if (mode === conditions.mode) return conditions;
  if (mode === "simple") return { ...conditions, mode };
  const groups = conditions.groups.length ? conditions.groups : seedGroups(conditions);
  const kept = groups.some((group) => group.id === conditions.activeGroup);
  return { ...conditions, mode, groups, activeGroup: kept ? conditions.activeGroup : groups[groups.length - 1].id };
}

/** 加一组空的「且」，它是当前组。组的 id 比现有各组里最大的编号大一。 */
export function addGroup(conditions: RegexConditions): RegexConditions {
  const id = String(conditions.groups.reduce((max, group) => Math.max(max, Number(group.id) || 0), 0) + 1);
  return { ...conditions, groups: [...conditions.groups, { id, type: "all", mods: [] }], activeGroup: id };
}

/** 删一组。删的是当前组时，最后一组成为当前组。 */
export function removeGroup(conditions: RegexConditions, id: string): RegexConditions {
  const groups = conditions.groups.filter((group) => group.id !== id);
  return { ...conditions, groups, activeGroup: conditions.activeGroup === id ? (groups.at(-1)?.id ?? "") : conditions.activeGroup };
}

export function setGroupType(conditions: RegexConditions, id: string, type: ModGroup["type"]): RegexConditions {
  return { ...conditions, groups: conditions.groups.map((group) => (group.id === id ? { ...group, type } : group)) };
}

export function setActiveGroup(conditions: RegexConditions, id: string): RegexConditions {
  return { ...conditions, activeGroup: id };
}

/** 点词缀文字：在当前组里加入或移出。没有当前组时先加一组。 */
export function toggleGroupMod(conditions: RegexConditions, id: string): RegexConditions {
  const current = conditions.groups.some((group) => group.id === conditions.activeGroup) ? conditions : addGroup(conditions);
  const present = current.groups.find((group) => group.id === current.activeGroup)?.mods.some((selection) => selection.id === id);
  return updateGroup(current, current.activeGroup, (mods) => (present ? mods.filter((selection) => selection.id !== id) : [...mods, { id }]));
}

/** 把一条词缀从某一组里移出。 */
export function removeGroupMod(conditions: RegexConditions, groupId: string, id: string): RegexConditions {
  return updateGroup(conditions, groupId, (mods) => mods.filter((selection) => selection.id !== id));
}

/** 给当前组里的词缀限数值。 */
export function setGroupModBounds(conditions: RegexConditions, id: string, min?: number, max?: number): RegexConditions {
  const bounds = { id, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
  return updateGroup(conditions, conditions.activeGroup, (mods) => mods.map((selection) => (selection.id === id ? bounds : selection)));
}

/** 词缀选中的数值范围写在标签上的样子：`≥20`、`≤14`、`10~20`；不限时为空。 */
export function describeBounds(mod: RegexMod, selection: ModSelection | undefined): string {
  const full = modRange(mod);
  if (!full || !selection) return "";
  const low = selection.min ?? full[0];
  const high = selection.max ?? full[1];
  if (low === full[0] && high === full[1]) return "";
  if (low === full[0]) return `≤${high}`;
  if (high === full[1]) return `≥${low}`;
  return low === high ? String(low) : `${low}~${high}`;
}
