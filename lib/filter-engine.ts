import { hiddenByOverlays, inspectBaseStyles } from "./baseline-effects";
import { applyOverlays, overlayWarnings, resolveOverlays, type OverlayState } from "./base-overlays";
import { FALLBACK_SNAPSHOT, getCatalog, marketItemId, type CatalogBundle, type ClassMatch } from "./data";
import { CURRENT_GAME_VERSION, VERSION_META, profileGameVersion } from "./versions";
import { DROP_KEYS, dropInterval, dropLines, effectiveIdentified, rarityInterval, rarityMask, selectedRarities, type Interval } from "./drop-conditions";
import { parseFilterBlocks, soundLine, tokenize, type FilterBlock, type ParsedFilter } from "./filter-blocks";
import { FILTER_ENGINE_TEXT as T } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import { marketSource, toExalted } from "./pricing";
import { resolveRuleItemIds } from "./rule-target";
import type {
  BaseOverlay,
  DropConditions,
  FilterProfile,
  FilterRule,
  GeneratedBundle,
  ItemDefinition,
  MarketSnapshot,
  PriceRange,
  SafetyReport,
  Strictness,
  UnifiedSoundEntry,
} from "./types";

const BASELINE_NAMES: Record<Strictness, string> = {
  0: "0-SOFT",
  1: "1-REGULAR",
  2: "2-SEMI-STRICT",
  3: "3-STRICT",
  4: "4-VERY-STRICT",
  5: "5-UBER-STRICT",
  6: "6-UBER-PLUS-STRICT",
};

const STYLE_DIRS: Record<string, string> = {
  aura: "(STYLE) AURA",
  cobalt: "(STYLE) COBALT",
  customsounds: "(STYLE) CUSTOMSOUNDS",
  darkmode: "(STYLE) DARKMODE",
  mythic: "(STYLE) MYTHIC",
  vaal: "(STYLE) VAAL",
  zen: "(STYLE) ZEN",
};

export function baselineFileFor(profile: FilterProfile): string {
  const suffix = BASELINE_NAMES[profile.strictness];
  if (profile.style === "default") return "NeverSink's filter 2 - " + suffix + ".filter";
  const dir = STYLE_DIRS[profile.style] ?? STYLE_DIRS.customsounds;
  const styleName = profile.style === "customsounds" ? "customsounds" : profile.style;
  return dir + "/NeverSink's filter 2 - " + suffix + " (" + styleName + ") .filter";
}

function quote(value: string): string {
  return '"' + value.replace(/"/g, '\\"') + '"';
}

export function matcherLines(item: ItemDefinition, withRarity = true): string[] {
  const lines: string[] = [];
  if (item.matcher.class) lines.push("\tClass == " + quote(item.matcher.class));
  if (item.matcher.baseType) lines.push("\tBaseType == " + quote(item.matcher.baseType));
  // 未切割宝石每个等级共用一个基底，靠 GemLevel 区分。
  if (item.matcher.gemLevel !== undefined) lines.push("\tGemLevel = " + item.matcher.gemLevel);
  // 换界石每个阶数是一件独立物品，靠 WaystoneTier 区分。
  if (item.matcher.waystoneTier !== undefined) lines.push("\tClass == \"Waystones\"", "\tWaystoneTier = " + item.matcher.waystoneTier);
  if (withRarity && item.matcher.rarity) lines.push("\tRarity " + item.matcher.rarity);
  if (withRarity && item.matcher.nonUnique) lines.push("\tRarity < Unique");
  return lines;
}

/** 只输出规则里真正填写的动作；留空 = 交给基础过滤器。 */
function effectLines(rule: FilterRule, distinguishCustom: boolean): string[] {
  const lines: string[] = [];
  const { beam, icon, font, sound } = rule.effects;
  if (beam) lines.push("\tPlayEffect " + beam);
  if (icon) lines.push("\tMinimapIcon " + icon);
  if (font) {
    if (Number.isFinite(font.fontSize)) lines.push("\tSetFontSize " + font.fontSize);
    if (font.textColor) lines.push("\tSetTextColor " + font.textColor);
    if (font.borderColor) lines.push("\tSetBorderColor " + font.borderColor);
    if (font.backgroundColor) lines.push("\tSetBackgroundColor " + font.backgroundColor);
  }
  if (sound) lines.push(soundLine(sound, distinguishCustom));
  return lines;
}

function ruleBlock(rule: FilterRule, item: ItemDefinition, actions: string[]): string {
  const head = (rule.hidden ? "Hide" : "Show") + " # poe2-filter rule: " + rule.id + " / " + item.name;
  const drop = rule.target.dropConditions;
  return [head, ...matcherLines(item, !drop?.rarity?.enabled), ...dropLines(drop), ...actions, ...(rule.continue ? ["\tContinue"] : [])].join("\n");
}

function encloses(outer: Interval, inner: Interval): boolean {
  return outer[0] <= inner[0] && inner[1] <= outer[1];
}

type Candidate = { rule: FilterRule; item: ItemDefinition };

/** 规则之间和跳过物品之间按它比较是不是同一件物品：逐件物品的基底。 */
const matchKey = (item: ItemDefinition) => item.matcher.baseType;

function candidateRarityMask({ item, rule }: Candidate): number {
  const drop = rule.target.dropConditions;
  if (drop?.rarity?.enabled) return rarityMask(item, selectedRarities(drop.rarity));
  const mask = rarityMask(item);
  if (drop?.unidentifiedTier?.enabled) return mask & ((1 << 1) | (1 << 2));
  return mask;
}

function covers(earlier: Candidate, current: Candidate, classOfItem: Map<string, ClassMatch>): boolean {
  // 带 Continue 的规则不会截断后续规则；仅在同一条规则内部仍覆盖其整类合并展开出来的成员项。
  if (earlier.rule.continue && earlier.rule.id !== current.rule.id) return false;
  const outer = earlier.item.matcher;
  const inner = current.item.matcher;
  const outerKey = matchKey(earlier.item);
  const innerKey = matchKey(current.item);
  if (outerKey && outerKey !== innerKey) return false;
  if (outer.gemLevel !== inner.gemLevel) return false;
  // 整类条目不限阶数，盖得住它那一类里的每一阶换界石；选定一阶的块只盖得住同一阶。
  if (outer.waystoneTier !== undefined && outer.waystoneTier !== inner.waystoneTier) return false;
  // 逐件物品自己不带 Class 条件，它属于哪个类别记在登记表里。
  const outerClass = outer.class ?? classOfItem.get(earlier.item.id)?.item.matcher.class;
  const innerClass = inner.class ?? classOfItem.get(current.item.id)?.item.matcher.class;
  if (outerClass && outerClass !== innerClass) return false;
  const outerRarity = candidateRarityMask(earlier);
  const innerRarity = candidateRarityMask(current);
  if ((innerRarity & ~outerRarity) !== 0) return false;
  const outerId = effectiveIdentified(earlier.rule.target.dropConditions);
  const innerId = effectiveIdentified(current.rule.target.dropConditions);
  if (outerId !== undefined && outerId !== innerId) return false;
  return DROP_KEYS.every((field) => {
    const previous = earlier.rule.target.dropConditions?.[field];
    if (!previous?.enabled) return true;
    const next = current.rule.target.dropConditions?.[field];
    return Boolean(next?.enabled && encloses(dropInterval(field, previous.bounds), dropInterval(field, next.bounds)));
  });
}

/** 一件物品属于哪个游戏类别：整类条目自己带着 Class 条件，其余的记在登记表里。 */
const classOf = (item: ItemDefinition, classOfItem: Map<string, ClassMatch>) => item.matcher.class ?? classOfItem.get(item.id)?.item.matcher.class;
/** 不带基底、也不带稀有度的条目：整类条目和换界石各阶。 */
const unbased = (item: ItemDefinition) => !item.matcher.baseType && !item.matcher.nonUnique && !item.matcher.rarity;

function overlapsSkipped(item: ItemDefinition, skipped: ItemDefinition[], classOfItem: Map<string, ClassMatch>): boolean {
  return skipped.some((other) => {
    if (other.id === item.id) return true;
    // 这类条目按类别比：整类条目和它那一类里的物品是同一批，跳过了一个，另一个也不再生成规则。
    if (unbased(other) && unbased(item)) {
      const otherClass = classOf(other, classOfItem);
      if (otherClass && otherClass === classOf(item, classOfItem)) return other.matcher.waystoneTier === undefined || item.matcher.waystoneTier === undefined
        || other.matcher.waystoneTier === item.matcher.waystoneTier;
      return false;
    }
    if (!matchKey(other) || matchKey(other) !== matchKey(item)) return false;
    if (other.matcher.gemLevel !== item.matcher.gemLevel) return false;
    if (item.matcher.class && other.matcher.class && item.matcher.class !== other.matcher.class) return false;
    const [lo, hi] = rarityInterval(item);
    const [otherLo, otherHi] = rarityInterval(other);
    return lo <= otherHi && otherLo <= hi;
  });
}

// 币种往返换算可能引入 1~2 ULP 的 IEEE-754 误差（例如 (1 / 258.3) * 258.3 = 0.9999999999999999）。
// 相邻半开区间 [a, b) 与 [b, c) 共用同一边界偏移 lowerEdge(b)，严格互补、不重叠也不留空隙。
const PRICE_EPSILON = 1e-12;
const lowerEdge = (bound: number): number => (Number.isFinite(bound) ? bound - Math.abs(bound) * PRICE_EPSILON : bound);

function withinRange(exaltedValue: number | undefined, range: PriceRange | undefined, snapshot: MarketSnapshot): boolean {
  if (!range) return true;
  if (exaltedValue === undefined) return false;
  const min = range.min ? toExalted(range.min, snapshot.rates, snapshot.prices) : 0;
  const max = range.max ? toExalted(range.max, snapshot.rates, snapshot.prices) : Number.POSITIVE_INFINITY;
  if (min === undefined || max === undefined) return false;
  return exaltedValue >= lowerEdge(min) && exaltedValue < lowerEdge(max);
}

/** 物品条件 / 价格条件各自可关闭；两个都关闭的规则不会命中任何物品。 */
function conditionUse(rule: FilterRule, catalog: CatalogBundle) {
  const itemIds = resolveRuleItemIds(rule.target, catalog);
  return {
    itemIds,
    useItems: rule.target.itemEnabled !== false && itemIds.length > 0,
    usePrice: rule.target.priceEnabled !== false && Boolean(rule.target.range),
  };
}

/** 规则参与生成：启用了，并且物品条件或价格条件有一个在起作用。两个条件都没启用的规则按停用处理。 */
function inEffect(rule: FilterRule, catalog: CatalogBundle) {
  if (!rule.enabled) return false;
  const { useItems, usePrice } = conditionUse(rule, catalog);
  return useItems || usePrice;
}

function matches(rule: FilterRule, useItems: boolean, usePrice: boolean, exaltedValue: number | undefined, snapshot: MarketSnapshot): boolean {
  if (!useItems && !usePrice) return false;
  // 开启价格条件时只匹配有明确行情报价且落入区间的物品；无报价物品交给后续无价格规则或基础过滤器兜底。
  if (usePrice && !withinRange(exaltedValue, rule.target.range, snapshot)) return false;
  return true;
}

function classMatchBlock(rule: FilterRule, match: ClassMatch, actions: string[]): string {
  // 和逐件块一样用条目自己的名字（Omen、Waystones、Amulets）作注释。
  const head = (rule.hidden ? "Hide" : "Show") + " # poe2-filter rule: " + rule.id + " / " + match.item.name;
  return [head, ...matcherLines(match.item), ...dropLines(rule.target.dropConditions), ...actions, ...(rule.continue ? ["\tContinue"] : [])].join("\n");
}

/**
 * 规则把某个分类的逐件物品全部选中时，换成登记表里对应的整类条目（嵌套时只取最大的那个）。
 * 带价格条件的规则不合并：整类条目没有行情，表达不了价格区间。
 * 这一类里有物品在跳过物品里时也不合并，否则整类块会盖掉基础过滤器对那件物品的处理。
 */
function compactClassMatches(
  selected: Set<string>,
  skipped: Set<string>,
  classMatches: ClassMatch[],
  unifiedByItemId?: ReadonlyMap<string, UnifiedSoundEntry>,
  ruleHasSoundOrHide = false,
): ClassMatch[] {
  const full = classMatches.filter((match) => {
    if (match.members.length === 0 || !match.members.every((item) => selected.has(item.id) && !skipped.has(item.id))) return false;
    if (unifiedByItemId?.size && ruleHasSoundOrHide) {
      const hitCount = match.members.filter((item) => unifiedByItemId.has(item.id)).length;
      if (hitCount > 0 && hitCount < match.members.length) return false;
      if (hitCount === match.members.length && match.members.some((item) => Boolean(unifiedByItemId.get(item.id)?.muted) !== Boolean(unifiedByItemId.get(match.members[0].id)?.muted))) return false;
    }
    return true;
  });
  return full.filter((match) => !full.some((other) => other !== match && other.members.length > match.members.length
    && match.members.every((item) => other.members.some((member) => member.id === item.id))));
}

const isPureBaseTypeItem = (item: ItemDefinition) =>
  Boolean(item.matcher.baseType)
  && !item.matcher.class
  && item.matcher.gemLevel === undefined
  && item.matcher.waystoneTier === undefined
  && !item.matcher.rarity
  && !item.matcher.nonUnique;

const isAlertSoundActionLine = (line: string) => /^\s*(?:PlayAlertSound(?:Positional)?|CustomAlertSound(?:Optional)?)\b/.test(line);
const isEnableDropSoundLine = (line: string) => /^\s*EnableDropSound\b(?!\s+False\b)/i.test(line);

const SILENCE_ALERT_LINES = ["\tPlayAlertSound None", "\tCustomAlertSound \"None\""];

/** 统一音效在顶部 Continue 块写出的双槽音效指令，同时清理另一音效槽防止后续串联残留。 */
function unifiedSoundLines(entry: UnifiedSoundEntry, distinguishCustom: boolean): string[] {
  if (entry.muted) {
    return [...SILENCE_ALERT_LINES, "\tDisableDropSound True"];
  }
  const sound = entry.sound!;
  if (sound.type === "builtin") {
    return [soundLine(sound, distinguishCustom), "\tCustomAlertSound \"None\""];
  }
  if (sound.type === "baseline") {
    const rendered = soundLine(sound, distinguishCustom).split("\n");
    return sound.fallback ? rendered : ["\tPlayAlertSound None", ...rendered];
  }
  return ["\tPlayAlertSound None", soundLine(sound, distinguishCustom)];
}

/** 调整命中统一音效物品的自定义规则动作：隐藏块清空警报音效，显示块移除自身音效以沿用顶部统一音效。 */
function adjustRuleActionsForUnified(actions: string[], hidden: boolean, entry: UnifiedSoundEntry): string[] {
  const stripped = actions.filter((line) => !isAlertSoundActionLine(line) && !(entry.muted && isEnableDropSoundLine(line)));
  return hidden ? [...stripped, ...SILENCE_ALERT_LINES] : stripped;
}

function hasEnabledDropConditions(drop?: DropConditions): boolean {
  if (!drop) return false;
  if (drop.rarity?.enabled) return true;
  return DROP_KEYS.some((field) => Boolean(drop[field]?.enabled));
}

const BASE_OPERATORS = new Set(["==", "!=", ">=", "<=", ">", "<", "="]);
const BASE_RARITIES = ["Normal", "Magic", "Rare", "Unique"];
const unquoteWord = (word: string) => word.replace(/^"|"$/g, "");

function compareNum(operator: string, actual: number, target: number): boolean {
  switch (operator) {
    case ">": return actual > target;
    case ">=": return actual >= target;
    case "<": return actual < target;
    case "<=": return actual <= target;
    case "!=": return actual !== target;
    default: return actual === target;
  }
}

function resolvedFilterClass(item: ItemDefinition, catalog: CatalogBundle): string | undefined {
  if (item.matcher.baseType === "Gold") return "Gold";
  return item.matcher.class
    ?? catalog.classOfItem.get(item.id)?.item.matcher.class
    ?? (item.itemClass !== undefined ? catalog.itemClassNames[item.itemClass] : undefined);
}

/** 判断基础过滤器的一条规则是否可能在运行时命中该目录物品，以及是否为无运行时分支的必中匹配。 */
function evaluateBaseBlockMatch(block: FilterBlock, item: ItemDefinition, catalog: CatalogBundle): { canMatch: boolean; unconditional: boolean } {
  const baseLower = item.matcher.baseType?.toLowerCase();
  const classLower = resolvedFilterClass(item, catalog)?.toLowerCase();
  const isCurrencyLike = (item.itemClass === 30 || item.itemClass === 106 || item.itemClass === 108)
    && !item.matcher.rarity && !item.matcher.nonUnique;
  let unconditional = !block.continue;

  for (const cond of block.parsedConditions) {
    const { field, op, values: vals, lowerValues: lowers, lowerSet } = cond;
    if (!vals.length) {
      unconditional = false;
      continue;
    }
    if (field === "BaseType") {
      if (!baseLower) return { canMatch: false, unconditional: false };
      if (op === "==") {
        if (!(lowerSet ? lowerSet.has(baseLower) : lowers.includes(baseLower))) return { canMatch: false, unconditional: false };
      } else if (op === "!=") {
        if (lowerSet ? lowerSet.has(baseLower) : lowers.includes(baseLower)) return { canMatch: false, unconditional: false };
      } else if (op === "=") {
        if (!lowers.some((v) => baseLower.includes(v))) return { canMatch: false, unconditional: false };
      } else {
        unconditional = false;
      }
    } else if (field === "Class") {
      if (!classLower) {
        unconditional = false;
      } else if (op === "==") {
        if (!(lowerSet ? lowerSet.has(classLower) : lowers.includes(classLower))) return { canMatch: false, unconditional: false };
      } else if (op === "!=") {
        if (lowerSet ? lowerSet.has(classLower) : lowers.includes(classLower)) return { canMatch: false, unconditional: false };
      } else if (op === "=") {
        if (!lowers.some((v) => classLower.includes(v))) return { canMatch: false, unconditional: false };
      } else {
        unconditional = false;
      }
    } else if (field === "Rarity") {
      const choices = vals.map((v) => BASE_RARITIES.indexOf(v));
      if (choices.includes(-1)) {
        unconditional = false;
      } else {
        const matchesRarity = (r: number) => choices.length === 1 ? compareNum(op, r, choices[0]) : choices.includes(r) === (op !== "!=");
        const allowed: number[] = item.matcher.rarity
          ? [BASE_RARITIES.indexOf(item.matcher.rarity)]
          : isCurrencyLike
            ? [0]
            : item.matcher.nonUnique
              ? [0, 1, 2]
              : [0, 1, 2, 3];
        const hits = allowed.filter(matchesRarity);
        if (hits.length === 0) return { canMatch: false, unconditional: false };
        if (hits.length < allowed.length) unconditional = false;
      }
    } else if (field === "GemLevel") {
      const target = Number(vals[0]);
      if (vals.length === 1 && Number.isFinite(target)) {
        if (item.matcher.gemLevel !== undefined) {
          if (!compareNum(op, item.matcher.gemLevel, target)) return { canMatch: false, unconditional: false };
        } else if (isCurrencyLike) {
          return { canMatch: false, unconditional: false };
        } else {
          unconditional = false;
        }
      } else {
        unconditional = false;
      }
    } else if (field === "WaystoneTier") {
      const target = Number(vals[0]);
      if (vals.length === 1 && Number.isFinite(target)) {
        if (item.matcher.waystoneTier !== undefined) {
          if (!compareNum(op, item.matcher.waystoneTier, target)) return { canMatch: false, unconditional: false };
        } else if (classLower && classLower !== "waystones") {
          return { canMatch: false, unconditional: false };
        } else {
          unconditional = false;
        }
      } else {
        unconditional = false;
      }
    } else {
      unconditional = false;
    }
  }
  return { canMatch: true, unconditional };
}

function blockExclusivelyMatches(block: FilterBlock, matching: ItemDefinition[]): boolean {
  if (!matching.every(isPureBaseTypeItem)) return false;
  const baseConds = block.conditions.filter((cond) => tokenize(cond)[0] === "BaseType");
  if (baseConds.length !== 1) return false;
  const [, ...rest] = tokenize(baseConds[0]);
  if (rest[0] !== "==" || rest.length < 2) return false;
  const matchedBases = new Set(matching.map((item) => item.matcher.baseType!.toLowerCase()));
  return rest.slice(1).every((raw) => matchedBases.has(unquoteWord(raw).toLowerCase()));
}

function buildNarrowedPreBlocks(
  parsed: ParsedFilter,
  block: FilterBlock,
  matching: ItemDefinition[],
  unifiedByItemId: ReadonlyMap<string, UnifiedSoundEntry>,
  headKeyword: "Show" | "Hide",
  extraTailLines: string[],
): string[] {
  const nonBaseConditions: string[] = [];
  for (const part of block.parts) {
    if (part.line < block.start || part.line > block.end) continue;
    if (part.kind === "condition" && part.command !== "BaseType") {
      nonBaseConditions.push(parsed.lines[part.line].replace(/\r$/, ""));
    }
  }
  const buildVisualActions = (muted: boolean) => {
    const out: string[] = [];
    for (const part of block.parts) {
      if (part.line < block.start || part.line > block.end) continue;
      if (part.kind === "action") {
        if (part.action.key === "builtinSound" || part.action.key === "customSound") continue;
        const raw = parsed.lines[part.line].replace(/\r$/, "");
        if (muted && isEnableDropSoundLine(raw)) continue;
        out.push(raw);
      }
    }
    return out;
  };

  const hasEnableDrop = block.parts.some(
    (part) => part.kind === "action" && isEnableDropSoundLine(parsed.lines[part.line].replace(/\r$/, "")),
  );
  const pureNormal: ItemDefinition[] = [];
  const pureMuted: ItemDefinition[] = [];
  const variants: ItemDefinition[] = [];
  for (const item of matching) {
    if (isPureBaseTypeItem(item)) {
      if (hasEnableDrop && unifiedByItemId.get(item.id)?.muted) pureMuted.push(item);
      else pureNormal.push(item);
    } else {
      variants.push(item);
    }
  }

  const emittedBlocks: string[] = [];
  for (const [group, muted] of [[pureNormal, false], [pureMuted, true]] as const) {
    if (!group.length) continue;
    const bases = [...new Set(group.map((item) => quote(item.matcher.baseType!)))].join(" ");
    const lines = [
      `${headKeyword} # poe2-filter unified-sound override`,
      ...nonBaseConditions,
      `\tBaseType == ${bases}`,
      ...buildVisualActions(muted),
      ...extraTailLines,
    ];
    emittedBlocks.push(...lines, "");
  }

  const hasRarityCond = block.conditions.some((c) => tokenize(c)[0] === "Rarity");
  const hasClassCond = block.conditions.some((c) => tokenize(c)[0] === "Class");
  for (const item of variants) {
    const muted = Boolean(unifiedByItemId.get(item.id)?.muted);
    const itemConds = matcherLines(item, !hasRarityCond).filter((line) => !(hasClassCond && /^\s*Class\b/.test(line)));
    const lines = [
      `${headKeyword} # poe2-filter unified-sound override: ${item.name}`,
      ...nonBaseConditions,
      ...itemConds,
      ...buildVisualActions(muted),
      ...extraTailLines,
    ];
    emittedBlocks.push(...lines, "");
  }
  return emittedBlocks;
}

/** 在不破坏基础过滤器其余物品的前提下，解决统一音效与基础过滤器显示/隐藏规则的音效冲突。 */
function patchBaseForUnifiedSounds(
  baseText: string,
  candidates: ItemDefinition[],
  unifiedByItemId: ReadonlyMap<string, UnifiedSoundEntry>,
  catalog: CatalogBundle,
  distinguishCustom: boolean,
): string {
  if (!baseText || !candidates.length) return baseText;
  const parsed = parseFilterBlocks(baseText);
  if (!parsed.blocks.length) return baseText;

  let remaining = [...candidates];
  const patches = new Map<number, { before?: string[]; replace?: string[]; after?: string[] }>();

  for (const block of parsed.blocks) {
    if (!remaining.length) break;
    const matching: ItemDefinition[] = [];
    const unconditionalIds = new Set<string>();
    for (const item of remaining) {
      const res = evaluateBaseBlockMatch(block, item, catalog);
      if (res.canMatch) {
        matching.push(item);
        if (res.unconditional) unconditionalIds.add(item.id);
      }
    }
    if (!matching.length) continue;

    const blockHasAlert = block.actions.some((a) => a.key === "builtinSound" || a.key === "customSound");
    const anyMuted = matching.some((item) => Boolean(unifiedByItemId.get(item.id)?.muted));
    const blockHasEnableDrop = anyMuted && block.parts.some(
      (part) => part.kind === "action" && isEnableDropSoundLine(parsed.lines[part.line].replace(/\r$/, "")),
    );

    if (!block.show) {
      if (!block.continue) {
        if (!blockHasAlert) {
          patches.set(block.index, { after: [...SILENCE_ALERT_LINES] });
        } else if (blockExclusivelyMatches(block, matching)) {
          const stripped: string[] = [];
          for (let lineIdx = block.start; lineIdx <= block.end; lineIdx += 1) {
            const raw = parsed.lines[lineIdx].replace(/\r$/, "");
            if (!isAlertSoundActionLine(raw)) stripped.push(raw);
          }
          stripped.push(...SILENCE_ALERT_LINES);
          patches.set(block.index, { replace: stripped });
        } else {
          patches.set(block.index, {
            before: buildNarrowedPreBlocks(parsed, block, matching, unifiedByItemId, "Hide", SILENCE_ALERT_LINES),
          });
        }
      }
    } else if (blockHasAlert || blockHasEnableDrop) {
      if (block.continue) {
        const restorers: string[] = [];
        for (const item of matching) {
          const entry = unifiedByItemId.get(item.id)!;
          restorers.push(
            "",
            `Show # poe2-filter unified-sound restore: ${item.name}`,
            ...matcherLines(item),
            ...unifiedSoundLines(entry, distinguishCustom),
            "\tContinue",
          );
        }
        patches.set(block.index, { after: restorers });
      } else if (blockExclusivelyMatches(block, matching) && (!blockHasEnableDrop || matching.every((i) => unifiedByItemId.get(i.id)?.muted))) {
        const stripped: string[] = [];
        for (let lineIdx = block.start; lineIdx <= block.end; lineIdx += 1) {
          const raw = parsed.lines[lineIdx].replace(/\r$/, "");
          if (isAlertSoundActionLine(raw)) continue;
          if (blockHasEnableDrop && isEnableDropSoundLine(raw)) continue;
          stripped.push(raw);
        }
        patches.set(block.index, { replace: stripped });
      } else {
        patches.set(block.index, {
          before: buildNarrowedPreBlocks(parsed, block, matching, unifiedByItemId, "Show", []),
        });
      }
    }

    if (unconditionalIds.size) {
      remaining = remaining.filter((item) => !unconditionalIds.has(item.id));
    }
  }

  if (!patches.size) return baseText;
  const eol = parsed.crlf ? "\r" : "";
  const lines = [...parsed.lines];
  for (const block of [...parsed.blocks].reverse()) {
    const patch = patches.get(block.index);
    if (!patch) continue;
    const segment = patch.replace
      ? patch.replace.map((line) => line + eol)
      : lines.slice(block.start, block.end + 1);
    if (segment.length && !segment[segment.length - 1].endsWith("\r") && eol && patch.after?.length) {
      segment[segment.length - 1] += eol;
    }
    const replacement = [
      ...(patch.before ? patch.before.map((line) => line + eol) : []),
      ...segment,
      ...(patch.after ? patch.after.map((line) => line + eol) : []),
    ];
    lines.splice(block.start, block.end - block.start + 1, ...replacement);
  }
  return lines.join("\n");
}

function snapshotUsable(snapshot: MarketSnapshot): boolean {
  return snapshot.source !== FALLBACK_SNAPSHOT.source && Date.parse(snapshot.expiresAt) >= Date.now();
}

/** 当前默认游戏版本中游戏已经改名或拆分的物品类别（旧名 → 现名）。 */
export const RENAMED_ITEM_CLASSES: Record<string, string> = VERSION_META[CURRENT_GAME_VERSION].renamedItemClasses;

/** 当前默认游戏版本中游戏已经改名且已失效的物品基底（旧名 → 现名）。 */
export const RENAMED_BASE_TYPES: Record<string, string> = getCatalog(CURRENT_GAME_VERSION).renamedBaseTypes;

/** 当前默认游戏版本仓库内置的 NeverSink 参考版本。 */
export const NEVERSINK_REFERENCE_VERSION: string = VERSION_META[CURRENT_GAME_VERSION].neversinkReferenceVersion;

/** 按版本号或市场赛季别名取该版本的改名类别表。 */
export function renamedItemClassesFor(versionOrLeague?: string | null): Record<string, string> {
  return getCatalog(versionOrLeague).renamedItemClasses;
}

/** 按版本号或市场赛季别名取该版本的已失效改名基底表。 */
export function renamedBaseTypesFor(versionOrLeague?: string | null): Record<string, string> {
  return getCatalog(versionOrLeague).renamedBaseTypes;
}

/** 按版本号或市场赛季别名取该版本内置的 NeverSink 参考版本。 */
export function neversinkReferenceVersionFor(versionOrLeague?: string | null): string {
  return getCatalog(versionOrLeague).neversinkReferenceVersion;
}

/** 过滤器里生效的 Class 或 BaseType 条件用到的名称 → 出现的行号（从 1 数）。注释行不算，带或不带引号与运算符的写法都算。 */
function conditionLineNumbers(filterFile: string, keyword: "Class" | "BaseType"): Map<string, number[]> {
  const lines = new Map<string, number[]>();
  const prefix = new RegExp(`^\\s*${keyword}\\b`);
  const strip = new RegExp(`^\\s*${keyword}\\s*(?:==|!=|<=|>=|=|!|<|>)?`);
  filterFile.split("\n").forEach((line, index) => {
    if (!prefix.test(line)) return;
    const rest = line.replace(strip, "");
    const quoted = [...rest.matchAll(/"([^"\n]+)"/g)].map((match) => match[1]);
    for (const name of quoted.length ? quoted : rest.trim().split(/\s+/).filter(Boolean)) {
      const found = lines.get(name) ?? [];
      found.push(index + 1);
      lines.set(name, found);
    }
  });
  return lines;
}

/** 在最终文本上查已改名或拆分的类别/基底，这样报出的行号和游戏报的行号是同一个数。 */
function renamedConditionIssues(
  filterFile: string,
  keyword: "Class" | "BaseType",
  label: string,
  renamed: Record<string, string>,
  uiLocale: UiLocale = DEFAULT_UI_LOCALE,
): string[] {
  const entries = Object.entries(renamed);
  if (!entries.length) return [];
  const present = entries.filter(([previous]) => filterFile.includes(previous));
  if (!present.length) return [];
  const used = conditionLineNumbers(filterFile, keyword);
  return present.flatMap(([previous, current]) => {
    const found = used.get(previous);
    if (!found) return [];
    return [T.renamedConditionIssue(found[0], label, previous, current, current.includes(" / "), found.length, uiLocale)];
  });
}

type ParsedVersion = { raw: string; nums: number[]; suffix: string };

function parseVersion(raw: string): ParsedVersion | undefined {
  const match = /^(\d+(?:\.\d+)+)([a-z]*)$/i.exec(raw.trim());
  if (!match) return undefined;
  const suffix = match[2].toLowerCase();
  return { raw: match[1] + suffix, nums: match[1].split(".").map(Number), suffix };
}

/** NeverSink 的过滤器文件头写着版本号（# VERSION:  0.10.4 或 1.0.1a）。 */
function neversinkVersion(text: string): ParsedVersion | undefined {
  const match = /^#\s*VERSION:\s*(\d+(?:\.\d+)+[a-z]*)/im.exec(text);
  return match ? parseVersion(match[1]) : undefined;
}

function olderVersion(left: ParsedVersion, right: ParsedVersion): boolean {
  for (let index = 0; index < Math.max(left.nums.length, right.nums.length); index += 1) {
    const a = left.nums[index] ?? 0;
    const b = right.nums[index] ?? 0;
    if (a !== b) return a < b;
  }
  return left.suffix < right.suffix;
}

function validateSafety(
  catalog: CatalogBundle,
  baselineFile: string,
  baseline: string,
  hidden: Array<{ item: ItemDefinition; exaltedValue?: number }>,
  skipped: Set<string>,
  warnings: string[],
  coveredRules: SafetyReport["coveredRules"],
  divineToExalted: number | undefined,
  baselineIssues: string[],
  editedHidden: Array<{ item: ItemDefinition; exaltedValue?: number }>,
): SafetyReport {
  const coveredItems = baseline ? parseFilterBlocks(baseline).coveredItems : 0;
  const divineFloor = divineToExalted === undefined ? Number.POSITIVE_INFINITY : lowerEdge(divineToExalted);
  const hiddenHighValueItems = [...new Set(
    [...hidden, ...editedHidden]
      .filter((entry) => (entry.exaltedValue ?? 0) >= divineFloor)
      .map((entry) => entry.item.name),
  )];
  const exclusionViolations = hidden.filter((entry) => skipped.has(entry.item.id)).map((entry) => entry.item.name);
  return {
    sourceVersion: "PoE2 client catalog",
    baselineFile,
    catalogSize: catalog.itemCatalog.length,
    coveredItems,
    unknownItems: catalog.itemCatalog.filter((item) => !item.known).length,
    unpricedItems: 0,
    ambiguousItems: catalog.itemCatalog.filter((item) => item.ambiguous && !item.matcher.class).length,
    hiddenHighValueItems,
    exclusionViolations,
    baselineIssues,
    warnings,
    coveredRules,
    // 高价值物品隐藏在保存时通过弹窗让用户确认，不再阻断生成与安装；仅拦截硬性兼容与跳过冲突错误。
    passed: exclusionViolations.length === 0 && baselineIssues.length === 0,
  };
}

export function generateFilter(profile: FilterProfile, baseline: string | null, inputSnapshot?: MarketSnapshot, options: { includeMarketTimestamp?: boolean; baselineName?: string; distinguishCustom?: boolean; uiLocale?: UiLocale } = {}): GeneratedBundle {
  const uiLocale = options.uiLocale ?? DEFAULT_UI_LOCALE;
  const standalone = baseline === null;
  const baselineFile = standalone ? "" : options.baselineName ?? baselineFileFor(profile);
  const league = profile.league ?? "Standard";
  const catalog = getCatalog(profileGameVersion(profile));
  const snapshot = inputSnapshot && inputSnapshot.league === league && snapshotUsable(inputSnapshot)
    ? inputSnapshot
    : { ...FALLBACK_SNAPSHOT, league };
  const skipped = new Set(standalone ? [] : profile.skippedItemIds ?? []);
  const rawRules = profile.rules ?? [];
  const rules = rawRules.filter((rule) => inEffect(rule, catalog));

  const overrides: string[] = [];
  const hidden: Array<{ item: ItemDefinition; exaltedValue?: number }> = [];
  const matched = new Set<string>();
  const applied = new Map<string, { rule: FilterRule; count: number }>();
  const baselineEffectItemIds = new Set(rules.flatMap(({ baselineEffectItemId }) => baselineEffectItemId === undefined ? [] : [baselineEffectItemId]));
  const inherited = baseline !== null && baselineEffectItemIds.size ? inspectBaseStyles(baseline, baselineEffectItemIds, catalog.version, uiLocale) : {};
  const warnings = Object.values(inherited).flatMap(({ warning }) => warning ? [warning] : []);
  if (standalone && baselineEffectItemIds.size) warnings.push(T.standaloneFollowBaseline(uiLocale));
  const soundFiles = new Set<string>();
  const distinguishCustom = options.distinguishCustom ?? false;
  const unifiedByItemId = new Map<string, UnifiedSoundEntry>();
  const unifiedItems: ItemDefinition[] = [];
  if (profile.unifiedSounds?.enabled) {
    for (const entry of profile.unifiedSounds.entries ?? []) {
      if (!entry.enabled || (!entry.muted && !entry.sound)) continue;
      for (const rawId of entry.itemIds ?? []) {
        if (unifiedByItemId.has(rawId)) continue;
        const item = catalog.filterItemsById.get(rawId);
        if (!item) continue;
        if (item.matcher.class && !catalog.classMatchById.has(item.id)) continue;
        const classMembers = catalog.classMatchById.get(item.id)?.members;
        if (classMembers?.length) {
          for (const member of classMembers) {
            if (!unifiedByItemId.has(member.id)) {
              unifiedByItemId.set(member.id, entry);
              unifiedItems.push(member);
            }
          }
        } else {
          unifiedByItemId.set(item.id, entry);
          unifiedItems.push(item);
        }
      }
    }
  }

  if (unifiedItems.length > 0) {
    const pureGroups = new Map<string, { lines: string[]; baseTypes: string[]; label: string }>();
    for (const item of unifiedItems) {
      const entry = unifiedByItemId.get(item.id)!;
      if (!entry.muted && entry.sound && entry.sound.type !== "builtin") {
        soundFiles.add(entry.sound.fileName);
      }
      const actionLines = unifiedSoundLines(entry, distinguishCustom);
      if (isPureBaseTypeItem(item)) {
        const key = actionLines.join("\n");
        let bucket = pureGroups.get(key);
        if (!bucket) {
          const label = entry.muted ? "muted" : entry.sound!.type === "builtin" ? `builtin-${entry.sound!.id}` : entry.sound!.fileName;
          bucket = { lines: actionLines, baseTypes: [], label };
          pureGroups.set(key, bucket);
        }
        const quoted = quote(item.matcher.baseType!);
        if (!bucket.baseTypes.includes(quoted)) bucket.baseTypes.push(quoted);
      } else {
        overrides.push([
          `Show # poe2-filter unified-sound: ${entry.id} / ${item.name}`,
          ...matcherLines(item),
          ...actionLines,
          "\tContinue",
        ].join("\n"));
      }
    }
    for (const bucket of pureGroups.values()) {
      overrides.push([
        `Show # poe2-filter unified-sound: ${bucket.label}`,
        `\tBaseType == ${bucket.baseTypes.join(" ")}`,
        ...bucket.lines,
        "\tContinue",
      ].join("\n"));
    }
  }
  const terminatedByCustomRule = new Set<string>();
  // 传奇条目是从基底派生的，不在原始目录里；价格表和「整个目录」的价格规则都把它们算上。
  const pricedItems = [...catalog.itemCatalog, ...catalog.uniques];
  const exaltedValues = new Map(pricedItems.map((item) => {
    const price = item.priceable ? snapshot.prices[marketItemId(item)] : undefined;
    return [marketItemId(item), price && snapshot.rates ? toExalted({ amount: price.amount, currency: price.currency }, snapshot.rates) : undefined];
  }));
  const unpriced = catalog.itemCatalog.filter((item) => item.priceable && exaltedValues.get(item.id) === undefined).length;
  // 没有有效挂牌的传奇很常见，它们只是交给基础过滤器，不算警告。
  const unpricedUniques = catalog.uniques.filter((item) => exaltedValues.get(item.id) === undefined).length;
  // 整类条目不算歧义项：它们要么由全选换出来，要么不可选。
  const ambiguous = catalog.itemCatalog.filter((item) => item.ambiguous && !item.matcher.class).length;
  const exclusions = [...skipped].map((id) => catalog.filterItemsById.get(id)).filter((item): item is ItemDefinition => Boolean(item));
  const priorByBase = new Map<string, Candidate[]>();
  const coveredRules: SafetyReport["coveredRules"] = [];

  for (const rule of rules) {
    const { itemIds, useItems, usePrice } = conditionUse(rule, catalog);
    // 没选物品时规则作用于整个目录，但整类条目只在被选中（或由全选换出来）时才生成规则。
    const selectedItems = useItems
      ? [...new Set(itemIds)].map((id) => catalog.filterItemsById.get(id)).filter((item): item is ItemDefinition => Boolean(item))
      : pricedItems.filter((item) => !item.matcher.class);
    const sourceItemId = rule.baselineEffectItemId;
    const actions = sourceItemId === undefined ? effectLines(rule, distinguishCustom) : inherited[sourceItemId]?.actions ?? [];
    const ruleHasSoundOrHide = rule.hidden || actions.some(isAlertSoundActionLine);
    // 整类条目排在它覆盖的逐件物品前面，后面的规则才能判断自己有没有被覆盖。
    const compacted = useItems && !usePrice
      ? compactClassMatches(new Set(selectedItems.map((item) => item.id)), skipped, catalog.classMatches, unifiedByItemId, ruleHasSoundOrHide)
      : [];
    const compactedMembers = new Set(compacted.flatMap((match) => match.members.map((item) => item.id)));
    // 整类块排在最前面；被它覆盖的逐件物品还要走一遍循环，才能知道这条规则有没有被更早的规则盖住。
    const items = [
      ...compacted.map((match) => match.item),
      ...compacted.flatMap((match) => match.members),
      ...selectedItems.filter((item) => !compactedMembers.has(item.id)),
    ];
    const unconditionalRule = !rule.continue && !hasEnabledDropConditions(rule.target.dropConditions);
    let eligibleCount = 0;
    let emittedCount = 0;
    let retainedRuleSound = false;
    for (const item of items) {
      if (!item || skipped.has(item.id) || overlapsSkipped(item, exclusions, catalog.classOfItem)) continue;
      // 没登记的整类条目（Stackable Currency 等）不生成任何规则。
      if (item.matcher.class && !catalog.classMatchById.has(item.id)) continue;
      const exaltedValue = item.priceable ? exaltedValues.get(marketItemId(item)) : undefined;
      if (!matches(rule, useItems, usePrice, exaltedValue, snapshot)) continue;
      eligibleCount += 1;
      const key = matchKey(item) ?? "";
      const prior = priorByBase.get(key) ?? [];
      const candidate = { rule, item };
      if (prior.some((earlier) => covers(earlier, candidate, catalog.classOfItem)) || (key && priorByBase.get("")?.some((earlier) => covers(earlier, candidate, catalog.classOfItem)))) continue;
      if (!prior.length) priorByBase.set(key, prior);
      prior.push(candidate);
      const match = catalog.classMatchById.get(item.id);
      if (match) {
        const members = match.members.length ? match.members : [match.item];
        const unifiedEntry = unifiedByItemId.get(members[0].id);
        const blockActions = unifiedEntry ? adjustRuleActionsForUnified(actions, rule.hidden, unifiedEntry) : actions;
        if (!unifiedEntry) retainedRuleSound = true;
        overrides.push(classMatchBlock(rule, match, blockActions));
        for (const member of members) {
          matched.add(member.id);
          if (unconditionalRule) terminatedByCustomRule.add(member.id);
          if (rule.hidden) hidden.push({ item: member, exaltedValue: member.priceable ? exaltedValues.get(marketItemId(member)) : undefined });
        }
        emittedCount += Math.max(match.members.length, 1);
      } else {
        const unifiedEntry = unifiedByItemId.get(item.id);
        const blockActions = unifiedEntry ? adjustRuleActionsForUnified(actions, rule.hidden, unifiedEntry) : actions;
        if (!unifiedEntry) retainedRuleSound = true;
        overrides.push(ruleBlock(rule, item, blockActions));
        matched.add(item.id);
        if (unconditionalRule) terminatedByCustomRule.add(item.id);
        emittedCount += 1;
        if (rule.hidden) hidden.push({ item, exaltedValue });
      }
    }
    if (emittedCount) {
      applied.set(rule.id, { rule, count: emittedCount });
      if (retainedRuleSound && sourceItemId === undefined && rule.effects.sound && rule.effects.sound.type !== "builtin") soundFiles.add(rule.effects.sound.fileName);
    } else if (eligibleCount) {
      coveredRules.push({ ruleId: rule.id, ruleName: rule.name });
    }
  }

  const defaultDisplay = standalone ? T.defaultDisplayStandalone(uiLocale) : T.defaultDisplayBase(uiLocale);
  if (!rawRules.some((rule) => inEffect(rule, catalog))) warnings.push(T.noEnabledRules(defaultDisplay, uiLocale));
  const unused = rules.filter((rule) => !applied.has(rule.id) && !coveredRules.some((entry) => entry.ruleId === rule.id)).map((rule) => rule.name);
  if (unused.length) warnings.push(T.unusedRules(unused, uiLocale));
  if (!snapshot.rates || snapshot.source === FALLBACK_SNAPSHOT.source) {
    warnings.push(T.noMarketRates(defaultDisplay, uiLocale));
  }
  if (unpriced > 0) warnings.push(T.unpricedItems(unpriced, uiLocale));
  if (ambiguous > 0) warnings.push(T.ambiguousItems(ambiguous, defaultDisplay, uiLocale));
  if (skipped.size) warnings.push(T.skippedItems(skipped.size, uiLocale));
  if (baseline !== null) {
    const version = neversinkVersion(baseline);
    const refVersion = catalog.neversinkReferenceVersion;
    const refParsed = parseVersion(refVersion);
    if (version && refParsed && olderVersion(version, refParsed)) {
      warnings.push(T.olderNeversink(version.raw, refVersion, uiLocale));
    }
  }

  // 生效的修改原地写进基础过滤器：每条修改对应条件相同的那几条规则。总开关关闭时全部修改按关闭处理。
  const editsOn = profile.editsEnabled !== false;
  const overlays = (profile.overlays ?? []).map((overlay) => editsOn ? overlay : { ...overlay, enabled: false });
  const baseName = profile.baseFilter?.name;
  const parsed = baseline !== null && overlays.length ? parseFilterBlocks(baseline) : undefined;
  const states = overlays.length ? resolveOverlays(overlays, baseName, parsed?.blocks ?? []) : new Map<string, OverlayState>();
  const byBlock = new Map<number, BaseOverlay>();
  const hiddenBlocks = new Set<number>();
  let appliedOverlays = 0;
  let disabledOverlays = 0;
  let invalidOverlays = 0;
  for (const overlay of overlays) {
    if (!overlay.enabled) {
      disabledOverlays += 1;
      continue;
    }
    const state = states.get(overlay.id);
    if (state?.state !== "ok") {
      invalidOverlays += 1;
      continue;
    }
    appliedOverlays += 1;
    for (const index of state.blocks) {
      byBlock.set(index, overlay);
      // 修改把这条规则改成隐藏，或者改了它的条件而它本来就隐藏时，它可能新隐藏掉高价值物品。
      if ((overlay.hidden ?? !parsed!.blocks[index].show) && (overlay.hidden || overlay.conditionLines !== undefined)) hiddenBlocks.add(index);
    }
  }
  const overlaidBaseText = parsed && byBlock.size ? applyOverlays(parsed, byBlock) : baseline;
  const remainingUnified = unifiedItems.filter((item) => !terminatedByCustomRule.has(item.id));
  const baseText = overlaidBaseText !== null && remainingUnified.length
    ? patchBaseForUnifiedSounds(overlaidBaseText, remainingUnified, unifiedByItemId, catalog, distinguishCustom)
    : overlaidBaseText;
  warnings.push(...overlayWarnings(overlays, states, baseName, uiLocale));
  // 改成隐藏的规则会命中高价值物品时，按隐藏了这些物品处理。在替换后的文本上模拟，改过条件的修改也算得准。
  const editedHidden: Array<{ item: ItemDefinition; exaltedValue?: number }> = [];
  if (baseline !== null && hiddenBlocks.size && snapshot.rates) {
    const floor = snapshot.rates.divineToExalted;
    editedHidden.push(...hiddenByOverlays(baseText ?? "", hiddenBlocks,
      pricedItems.filter((item) => item.priceable && (exaltedValues.get(marketItemId(item)) ?? 0) >= floor).map((item) => item.id),
      catalog.version)
      .map((item) => ({ item, exaltedValue: exaltedValues.get(marketItemId(item)) })));
  }

  const header = [
    "# poe2-filter generated overlay",
    standalone ? "# Mode: custom rules" : "# Mode: overlay",
    ...(/^[ -~]+$/.test(league) ? ["# League: " + league] : []),
    ...(!standalone && !options.baselineName ? ["# Strictness: " + profile.strictness] : []),
    "# Rules: " + rules.length + " enabled / " + skipped.size + " skipped items",
    ...(overlays.length
      ? ["# Base rule edits: " + appliedOverlays + " applied" + (disabledOverlays ? `, ${disabledOverlays} disabled` : "")
        + (invalidOverlays ? `, ${invalidOverlays} invalid` : "")]
      : []),
    "# Market: " + marketSource(snapshot) + (options.includeMarketTimestamp === false ? "" : " @ " + snapshot.capturedAt),
    standalone ? "# Unmatched items: game defaults" : "# Safety: Unspecified actions are handled by the base filter.",
    "",
  ].join("\n");
  const filterFile = header + "\n" + (overrides.length ? overrides.join("\n\n") + "\n\n" : "") + (baseText ?? "Show\n");
  for (const match of filterFile.matchAll(/^\s*CustomAlertSound(?:Optional)?\s+"([^"\n]+)"/gm)) soundFiles.add(match[1]);
  // 基础过滤器可能和当前游戏版本不兼容。在拼好的最终文本上查，报出的行号才和游戏报的行号一致。
  const baselineIssues = baseline === null
    ? []
    : [
        ...renamedConditionIssues(filterFile, "Class", T.renamedClassLabel(uiLocale), catalog.renamedItemClasses, uiLocale),
        ...renamedConditionIssues(filterFile, "BaseType", T.renamedBaseTypeLabel(uiLocale), catalog.renamedBaseTypes, uiLocale),
      ];
  const safetyReport = validateSafety(catalog, baselineFile, baseText ?? "", hidden, skipped, warnings, coveredRules, snapshot.rates?.divineToExalted, baselineIssues, editedHidden);
  return {
    filterFile,
    baseText: baseText ?? "",
    baselineFile,
    fileName: "poe2-filter-" + league.toLowerCase().replace(/[^a-z0-9]+/g, "-") + (options.baselineName || standalone ? "" : "-" + BASELINE_NAMES[profile.strictness].toLowerCase()) + ".filter",
    soundFiles: [...soundFiles],
    appliedRules: [...applied.values()].map(({ rule, count }) => ({ ruleId: rule.id, ruleName: rule.name, itemCount: count })),
    safetyReport: { ...safetyReport, unpricedItems: unpriced + unpricedUniques, ambiguousItems: ambiguous },
  };
}