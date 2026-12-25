import { DEFAULT_EFFECT_ITEMS, getCatalog, type CatalogBundle } from "./data";
import { BASELINE_EFFECT_TEXT } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import { ACTION_GROUPS, textFingerprint, tokenize, type BlockAction } from "./filter-blocks";
import type { EffectPreset, ItemDefinition, RuleEffects } from "./types";

export { DEFAULT_EFFECT_ITEMS } from "./data";

type Action = BlockAction;
type Probe = { baseType: string; className?: string; gemLevel?: number; rarity?: number; nonUnique?: boolean; currency: boolean; areaLevel?: number };
type Condition = (item: Probe) => boolean | undefined;
type Block = { index: number; show: boolean; continue: boolean; baseTypes?: Set<string>; conditions: Condition[]; actions: Action[] };
type BlockIndex = { general: Block[]; exact: Map<string, Block[]> };
export type InheritedStyle = { effects: RuleEffects; actions: string[]; warning?: string };
export type BaseCurrencySoundMapping = { itemIds: string[]; fileName: string; volume?: number };

/** 样式按参考物品的目录 ID 查找，和应用特效的规则 ID 无关。 */
export type BaseInspection = { styles: Record<string, InheritedStyle>; presets: EffectPreset[] };
type AudioReferences = Record<string, string>;

function readBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let current: Block | undefined;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const [command, ...args] = tokenize(line);
    if (!command) continue;
    if (command === "Show" || command === "Hide" || command === "Minimal") {
      current = { index: blocks.length, show: command === "Show", continue: false, conditions: [], actions: [] };
      blocks.push(current);
    } else if (current) {
      if (command === "Continue") current.continue = true;
      else if (Object.prototype.hasOwnProperty.call(ACTION_GROUPS, command)) {
        current.actions.push({ key: ACTION_GROUPS[command], command, value: args.join(" ") });
      } else if (command === "BaseType" && args[0] === "==" && args.length > 1 && !current.baseTypes) {
        current.baseTypes = new Set(args.slice(1).map(filterName));
      } else current.conditions.push(compileCondition(command, args));
    }
  }
  return blocks;
}

function indexBlocks(blocks: Block[]): BlockIndex {
  const general: Block[] = [];
  const exact = new Map<string, Block[]>();
  for (const block of blocks) {
    if (!block.baseTypes) general.push(block);
    else for (const baseType of block.baseTypes) {
      const selected = exact.get(baseType);
      if (selected) selected.push(block);
      else exact.set(baseType, [block]);
    }
  }
  return { general, exact };
}

const operators = new Set(["=", "==", "!=", ">", ">=", "<", "<="]);
const rarities = ["Normal", "Magic", "Rare", "Unique"];
const currencyFlags = new Set(["Corrupted", "TwiceCorrupted", "Mirrored", "Identified", "FracturedItem", "SynthesisedItem", "AnyEnchantment", "ShapedMap", "ElderMap", "BlightedMap", "UberBlightedMap", "Replica"]);
const currencyMods = new Set(["HasExplicitMod", "HasEnchantment", "EnchantmentPassiveNode", "HasImplicitMod", "HasInfluence"]);
const filterName = (word: string) => word.replace(/^"|"$/g, "").toLowerCase();
const unknown: Condition = () => undefined;

function compare(operator: string, actual: number, target: number) {
  switch (operator) {
    case ">": return actual > target;
    case ">=": return actual >= target;
    case "<": return actual < target;
    case "<=": return actual <= target;
    case "!=": return actual !== target;
    default: return actual === target;
  }
}

function compileCondition(field: string, args: string[]): Condition {
  const operator = operators.has(args[0]) ? args.shift()! : "=";
  if (!args.length) return unknown;
  if (field === "BaseType" || field === "Class") {
    if (!["=", "==", "!="].includes(operator)) return unknown;
    const values = new Set(args.map(filterName));
    const names = [...values];
    return (item) => {
      const actual = field === "BaseType" ? item.baseType : item.className;
      if (!actual) return undefined;
      if (operator === "==") return values.has(actual);
      if (operator === "!=") return !values.has(actual);
      return names.some((name) => actual.includes(name));
    };
  }
  if (field === "Rarity") {
    const choices = args.map((value) => rarities.indexOf(value));
    if (choices.includes(-1) || (choices.length > 1 && !["=", "==", "!="].includes(operator))) return unknown;
    const matches = (actual: number) => choices.length === 1
      ? compare(operator, actual, choices[0])
      : choices.includes(actual) === (operator !== "!=");
    const possible = rarities.map((_, index) => matches(index));
    return (item) => {
      if (item.rarity !== undefined) return possible[item.rarity];
      const limit = item.nonUnique ? 3 : 4;
      for (let index = 1; index < limit; index += 1) if (possible[index] !== possible[0]) return undefined;
      return possible[0];
    };
  }
  if (field === "AreaLevel") {
    const target = Number(args[0]);
    if (args.length !== 1 || !Number.isFinite(target)) return unknown;
    return (item) => (item.areaLevel === undefined ? undefined : compare(operator, item.areaLevel, target));
  }
  if (field === "GemLevel" || field === "StackSize" || field === "Quality") {
    const target = Number(args[0]);
    if (args.length !== 1 || !Number.isFinite(target)) return unknown;
    return (item) => {
      const actual = field === "GemLevel" ? item.gemLevel : item.currency ? (field === "StackSize" ? 1 : 0) : undefined;
      return actual === undefined ? undefined : compare(operator, actual, target);
    };
  }
  if (currencyFlags.has(field)) {
    if (args.length !== 1 || !["True", "False"].includes(args[0]) || !["=", "==", "!="].includes(operator)) return unknown;
    const matches = ((field === "Identified") === (args[0] === "True")) === (operator !== "!=");
    return (item) => item.currency ? matches : undefined;
  }
  if (currencyMods.has(field) && operator !== "!=") return (item) => item.currency ? false : undefined;
  return unknown;
}

export function canFollowBaselineItem(item: ItemDefinition | undefined): item is ItemDefinition {
  return Boolean(item?.known && !item.ambiguous && item.matcher.baseType);
}

function catalogProbe(item: ItemDefinition, catalog: CatalogBundle, areaLevel?: number): Probe {
  const { baseType, gemLevel, rarity, nonUnique } = item.matcher;
  const [group, leaf] = item.categoryPath;
  const mappedClass = item.itemClass !== undefined ? catalog.itemClassNames[item.itemClass] : undefined;
  const currency = (group === "currency" && item.stackable === true && (leaf !== "shards" || item.category === "currency"))
    || ((item.itemClass === 30 || item.itemClass === 106 || item.itemClass === 108) && !rarity && !nonUnique);
  const className = item.matcher.class ?? catalog.classOfItem.get(item.id)?.item.matcher.class ?? mappedClass ?? (currency ? "Stackable Currency" : undefined);
  return {
    baseType: baseType!.toLowerCase(), className: className?.toLowerCase(), gemLevel,
    rarity: rarity ? rarities.indexOf(rarity) : (currency ? 0 : undefined), nonUnique, currency, areaLevel,
  };
}

export function displayEffects(actions: Action[], audio: AudioReferences): RuleEffects {
  const latest = new Map(actions.map((action) => [action.key, action]));
  // Build in a fixed order so equivalent effects have the same preset key.
  actions = [...latest.values()].sort((left, right) => left.key.localeCompare(right.key));
  const effects: RuleEffects = {};
  for (const { key, command, value } of actions) {
    if (key === "beam" && value !== "None") effects.beam = value;
    if (key === "icon" && value !== "-1") effects.icon = value;
    if (key === "fontSize") effects.font = { ...effects.font, fontSize: Number(value) };
    if (key === "textColor" || key === "borderColor" || key === "backgroundColor") effects.font = { ...effects.font, [key]: value };
    if (key === "builtinSound" || key === "customSound") {
      const [first, volume] = tokenize(value);
      if (!first || /^(?:"?none"?|0)$/i.test(first)) continue;
      if (command.startsWith("Custom")) {
        const references = first.replace(/^"|"$/g, "").split(";");
        if (references.every((reference) => Object.prototype.hasOwnProperty.call(audio, reference))) effects.sound = {
          type: "baseline", fileName: references.map((reference) => audio[reference]).join(";"),
          ...(volume !== undefined ? { volume: Number(volume) } : {}),
          ...(command === "CustomAlertSoundOptional" ? { optional: true, ...(effects.sound?.type === "builtin" ? { fallback: effects.sound } : {}) } : {}),
        };
      } else if (/^\d+$/.test(first)) effects.sound = {
        type: "builtin", id: Number(first), volume: Number(volume ?? 50),
        ...(command === "PlayAlertSoundPositional" ? { positional: true } : {}),
      };
    }
  }
  return effects;
}

type State = { actions: Action[]; show: boolean; block?: number };

/** Treat an unresolved condition as branching. The outcome counts only when both outcomes agree. */
function finalState(blocks: BlockIndex, item: Probe): State | undefined {
  let active: State[] = [{ actions: [], show: false }];
  let result: State | undefined;
  const signature = (state: State) => JSON.stringify([state.show, state.actions.map(({ command, value }) => [command, value]).sort()]);
  const finish = (state: State) => {
    if (result && signature(result) !== signature(state)) return false;
    result = state;
    return true;
  };
  // 按原顺序合并通用块和匹配该基底的块，避免每件物品重复检查所有精确匹配条件。
  const { general } = blocks;
  const exact = blocks.exact.get(item.baseType) ?? [];
  let generalIndex = 0;
  let exactIndex = 0;
  while (active.length && (generalIndex < general.length || exactIndex < exact.length)) {
    const broad = general[generalIndex];
    const specific = exact[exactIndex];
    const block = broad && (!specific || broad.index < specific.index) ? general[generalIndex++] : exact[exactIndex++];
    let uncertain = false;
    if (block.conditions.some((condition) => {
      const match = condition(item);
      if (match === undefined) uncertain = true;
      return match === false;
    })) continue;
    const next = new Map<string, State>();
    for (const state of active) {
      if (uncertain) next.set(signature(state), state);
      const actions = new Map(state.actions.map((action) => [action.key, action]));
      for (const action of block.actions) actions.set(action.key, action);
      const matched: State = { show: block.show, actions: [...actions.values()], block: block.index };
      if (block.continue) next.set(signature(matched), matched);
      else if (!finish(matched)) return undefined;
    }
    if (next.size > 32) return undefined;
    active = [...next.values()];
  }
  for (const state of active) if (!finish(state)) return undefined;
  return result;
}

function styleFor(blocks: BlockIndex, item: Probe, audio: AudioReferences): InheritedStyle | undefined {
  const result = finalState(blocks, item);
  if (!result?.show) return undefined;
  return {
    effects: displayEffects(result.actions, audio),
    actions: result.actions.map(({ command, value }) => "\t" + command + (value ? " " + value : "")),
  };
}

const BLOCK_INDEX_CACHE_MAX = 4;
const blockIndexCache = new Map<string, { text: string; blocks: Block[]; index: BlockIndex }>();

function readIndexedBlocks(text: string): { blocks: Block[]; index: BlockIndex } {
  const fp = textFingerprint(text);
  const cached = blockIndexCache.get(fp);
  if (cached && cached.text === text) {
    blockIndexCache.delete(fp);
    blockIndexCache.set(fp, cached);
    return { blocks: cached.blocks, index: cached.index };
  }
  const blocks = readBlocks(text);
  const index = indexBlocks(blocks);
  if (blockIndexCache.size >= BLOCK_INDEX_CACHE_MAX) {
    const oldest = blockIndexCache.keys().next().value;
    if (oldest !== undefined) blockIndexCache.delete(oldest);
  }
  blockIndexCache.set(fp, { text, blocks, index });
  return { blocks, index };
}

/** 在应用了修改的基础过滤器里，找出最终落进这些规则、因此被隐藏的物品。结果不确定的物品不算。 */
export function hiddenByOverlays(text: string, hiddenBlocks: Set<number>, itemIds: Iterable<string>, versionOrLeague?: string | null): ItemDefinition[] {
  const catalog = getCatalog(versionOrLeague);
  const { index } = readIndexedBlocks(text);
  const hidden: ItemDefinition[] = [];
  for (const itemId of itemIds) {
    const item = catalog.filterItemsById.get(itemId);
    if (!canFollowBaselineItem(item)) continue;
    const final = finalState(index, catalogProbe(item, catalog));
    if (final && !final.show && final.block !== undefined && hiddenBlocks.has(final.block)) hidden.push(item);
  }
  return hidden;
}

function itemStyles(index: BlockIndex, audio: AudioReferences, itemIds: Iterable<string>, catalog: CatalogBundle, uiLocale: UiLocale = DEFAULT_UI_LOCALE): BaseInspection["styles"] {
  const entries: [string, InheritedStyle][] = [];
  for (const itemId of itemIds) {
    const item = catalog.filterItemsById.get(itemId);
    if (!canFollowBaselineItem(item)) continue;
    entries.push([itemId, styleFor(index, catalogProbe(item, catalog), audio) ?? {
      effects: {}, actions: [], warning: BASELINE_EFFECT_TEXT.cannotDetermineStyle(item.name, uiLocale),
    }]);
  }
  return Object.fromEntries(entries);
}

const STYLE_CACHE_MAX = 6;
const baseStyleCache = new Map<string, { text: string; styles: Map<string, InheritedStyle> }>();

export function inspectBaseStyles(baseline: string, itemIds: Iterable<string> = Object.values(DEFAULT_EFFECT_ITEMS), versionOrLeague?: string | null, uiLocale: UiLocale = DEFAULT_UI_LOCALE): BaseInspection["styles"] {
  const catalog = getCatalog(versionOrLeague);
  const fp = textFingerprint(baseline);
  const key = `${fp}\0${catalog.version}\0${uiLocale}`;
  let bucket = baseStyleCache.get(key);
  if (!bucket || bucket.text !== baseline) {
    if (baseStyleCache.size >= STYLE_CACHE_MAX) {
      const oldest = baseStyleCache.keys().next().value;
      if (oldest !== undefined) baseStyleCache.delete(oldest);
    }
    bucket = { text: baseline, styles: new Map() };
    baseStyleCache.set(key, bucket);
  } else {
    baseStyleCache.delete(key);
    baseStyleCache.set(key, bucket);
  }

  const wanted = [...itemIds];
  const missing: string[] = [];
  for (const itemId of wanted) {
    if (!bucket.styles.has(itemId)) missing.push(itemId);
  }
  if (missing.length) {
    const { index } = readIndexedBlocks(baseline);
    for (const itemId of missing) {
      const item = catalog.filterItemsById.get(itemId);
      if (!canFollowBaselineItem(item)) continue;
      bucket.styles.set(itemId, styleFor(index, catalogProbe(item, catalog), {}) ?? {
        effects: {}, actions: [], warning: BASELINE_EFFECT_TEXT.cannotDetermineStyle(item.name, uiLocale),
      });
    }
  }
  const out: BaseInspection["styles"] = {};
  for (const itemId of wanted) {
    const found = bucket.styles.get(itemId);
    if (found) out[itemId] = found;
  }
  return out;
}

export function inspectBaseFilter(baseline: string, audio: AudioReferences, versionOrLeague?: string | null, uiLocale: UiLocale = DEFAULT_UI_LOCALE): BaseInspection {
  const catalog = getCatalog(versionOrLeague);
  const { blocks, index } = readIndexedBlocks(baseline);
  const styles = itemStyles(index, audio, catalog.filterItemsById.keys(), catalog, uiLocale);
  const presets = new Map<string, EffectPreset>();
  function add(effects: RuleEffects, sourceItemId?: string) {
    if (!Object.keys(effects).length) return;
    const key = JSON.stringify(effects);
    let preset = presets.get(key);
    if (!preset) {
      preset = { id: `base-${presets.size + 1}`, ...effects };
      presets.set(key, preset);
    }
    if (sourceItemId !== undefined) (preset.sourceItemIds ??= []).push(sourceItemId);
  }
  for (const block of blocks) if (block.show) add(displayEffects(block.actions, audio));
  for (const [itemId, style] of Object.entries(styles)) if (!style.warning) add(style.effects, itemId);
  return { styles, presets: [...presets.values()] };
}

/** 提取基础过滤器中通货及可堆叠材料使用的外部音频映射，供音效包导出复用。 */
export function extractBaseCurrencyMappings(
  baseline: string,
  audio: AudioReferences,
  versionOrLeague?: string | null,
): BaseCurrencySoundMapping[] {
  const catalog = getCatalog(versionOrLeague);
  const { index } = readIndexedBlocks(baseline);
  const groups = new Map<string, BaseCurrencySoundMapping>();
  for (const item of catalog.pickerItems) {
    if (item.id.startsWith("base:") || item.id.startsWith("unique:") || item.matcher.class) continue;
    if (!item.stackable && !["currency", "essences", "runes"].includes(item.categoryPath[0])) continue;
    if (!canFollowBaselineItem(item)) continue;
    const style = styleFor(index, catalogProbe(item, catalog, 68), audio) ?? styleFor(index, catalogProbe(item, catalog), audio);
    const sound = style?.effects.sound;
    if (sound?.type !== "baseline") continue;
    const fileName = sound.fileName.split(";")[0];
    if (!fileName) continue;
    const volume = sound.volume;
    const key = `${fileName}\0${volume ?? ""}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = { itemIds: [], fileName, ...(volume !== undefined ? { volume } : {}) };
      groups.set(key, bucket);
    }
    bucket.itemIds.push(item.id);
  }
  return [...groups.values()];
}
