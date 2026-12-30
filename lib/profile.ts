import rulesData from "../data/default-rules.json";
import { getCatalog, isSupportedGameVersion, legacyEffectItemId, profileGameVersion } from "./data";
import { DEFAULT_PROFILE } from "./default-profile";
import { PROFILE_VALIDATION_ERRORS as E } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import { RARITIES, selectedRarities } from "./drop-conditions";
import { normalizeRuleTargetSelection } from "./rule-target";
import type { BaseOverlay, DropConditions, FilterProfile, FilterRule, PresetSound, PriceCurrency, PricePoint, PriceRange, RuleTarget, UnifiedSoundEntry, UnifiedSoundSettings } from "./types";

const legacyEffectSnapshots = new Map(rulesData.rules.map((rule) => [rule.id, rule]));

/** 对比快照的完整内容；JSON 对象里的字段顺序不代表编辑。 */
function sameSnapshot(value: unknown, expected: unknown): boolean {
  if (value === expected) return true;
  if (!value || !expected || typeof value !== "object" || typeof expected !== "object" || Array.isArray(value) || Array.isArray(expected)) return false;
  const saved = value as Record<string, unknown>;
  const original = expected as Record<string, unknown>;
  const keys = Object.keys(original);
  return Object.keys(saved).length === keys.length && keys.every((key) =>
    Object.prototype.hasOwnProperty.call(saved, key) && sameSnapshot(saved[key], original[key]));
}

function normalizeRuleEffects(rule: FilterRule) {
  const legacyItemId = legacyEffectItemId(rule.id);
  if (rule.baselineEffectItemId === undefined && legacyItemId !== undefined) {
    const snapshot = rule.followBaseline === undefined ? legacyEffectSnapshots.get(rule.id) : undefined;
    if (rule.followBaseline === true || (snapshot && rule.effectPresetId === snapshot.effectPresetId
      && sameSnapshot(rule.effects, snapshot.effects))) {
      rule.baselineEffectItemId = legacyItemId;
    }
  }
  if (rule.baselineEffectItemId !== undefined) {
    if (typeof rule.followBaseline === "boolean") delete rule.followBaseline;
    delete rule.effectPresetId;
    rule.effects = {};
  }
  // 显式的 false 要保留：再次读取时，这条规则仍按自己的样式处理。
}

type LegacyPoint = PricePoint & { referenceItemId?: string };

/** 用锚点通货 id 写的价格点（如「1 枚剥离石」），读成计价单位。 */
const LEGACY_UNITS: Record<string, PriceCurrency> = {
  "exalted-orb": "exalted", "chaos-orb": "chaos", "orb-of-annulment": "annulment", "divine-orb": "divine",
};

function normalizePoint(value?: LegacyPoint): PricePoint | undefined {
  if (!value) return undefined;
  const unit = LEGACY_UNITS[value.referenceItemId ?? ""];
  return { amount: value.amount, currency: unit ?? value.currency };
}

/** 非对象的区间原样留着，交给校验报错。 */
function normalizeRange(range: PriceRange): PriceRange {
  if (!range || typeof range !== "object") return range;
  const min = normalizePoint(range.min);
  const max = normalizePoint(range.max);
  return { ...(min ? { min } : {}), ...(max ? { max } : {}) };
}

function normalizeCustomSound(sound?: PresetSound): PresetSound | undefined {
  if (!sound || typeof sound !== "object") return sound;
  if (sound.type === "custom" && sound.volume === 300) {
    const copy = { ...sound };
    delete copy.volume;
    return copy;
  }
  return sound;
}

function normalizeDropConditions(drop?: DropConditions): DropConditions | undefined {
  if (!drop || typeof drop !== "object" || Array.isArray(drop)) return drop;
  const rarity = drop.rarity;
  if (!rarity || typeof rarity !== "object" || Array.isArray(rarity)) return drop;
  const rawList = rarity.values !== undefined
    ? rarity.values
    : rarity.value !== undefined
      ? [rarity.value]
      : [];
  if (!Array.isArray(rawList) || rawList.some((entry) => !RARITIES.includes(entry))) return drop;
  const rarities = selectedRarities(rarity);
  if (!rarities.length) return drop;
  const normalizedRarity = rarities.length === 1
    ? { enabled: rarity.enabled, value: rarities[0] }
    : { enabled: rarity.enabled, values: rarities };
  return { ...drop, rarity: normalizedRarity };
}

/** 检查本地方案的规则列表和格式版本，补齐默认字段，统一赛季名，去掉物品目录里已经没有的物品。 */
export function normalizeProfile(input: unknown, uiLocale: UiLocale = DEFAULT_UI_LOCALE): FilterProfile {
  const raw = (input ?? {}) as Partial<FilterProfile>;
  if (!Array.isArray(raw.rules)) throw new Error(E.missingRulesList(uiLocale));
  const server = raw.server;
  if (server !== undefined && server !== "international" && server !== "tencent") throw new Error(E.invalidGameServer(uiLocale));
  const season = (value: unknown) => normalizeLeague(value, server === "tencent", uiLocale);
  const league = server === "tencent" && raw.league === "" ? "" : season(raw.league ?? DEFAULT_PROFILE.league);
  if (raw.schemaVersion !== 2 && raw.schemaVersion !== 3) throw new Error(E.unsupportedSchemaVersion(uiLocale));
  if (raw.gameVersion !== undefined && !isSupportedGameVersion(raw.gameVersion)) throw new Error(E.unsupportedGameVersion(uiLocale));
  const gameVersion = profileGameVersion({ gameVersion: raw.gameVersion, league });
  const catalog = getCatalog(gameVersion);
  const pickerItemIds = new Set(catalog.pickerItems.map((item) => item.id));
  // 物品目录里曾经有过、后来移除的物品不会掉落，读取时去掉。不认识的 ID 原样留着，由校验报错。
  const current = (id: unknown) => typeof id === "string" && (catalog.filterItemsById.has(id) || !catalog.retiredItemIds.has(id));
  // 选择器里不显示的整类条目（它代表的类别有逐件物品，例如换界石）展开成逐件物品；历史按件拆分的传奇 ID 归并到对应基底条目并去重。
  const expand = (id: unknown): unknown[] => {
    if (typeof id !== "string") return [id];
    if (pickerItemIds.has(id)) return [id];
    const members = catalog.classMatchById.get(id)?.members;
    return members?.length ? members.map((item) => item.id) : [id];
  };
  const items = (ids: unknown[] | undefined) => {
    if (!Array.isArray(ids)) return [];
    const aliasedTargets = new Set<string>();
    for (const rawId of ids) {
      const target = typeof rawId === "string" ? catalog.legacyItemAliases.get(rawId) : undefined;
      if (target) aliasedTargets.add(target);
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const rawId of ids) {
      const aliased = typeof rawId === "string" ? catalog.legacyItemAliases.get(rawId) : undefined;
      const expanded = aliased ? [aliased] : expand(rawId);
      for (const entry of expanded) {
        if (!current(entry)) continue;
        const id = entry as string;
        if (aliasedTargets.has(id) || catalog.filterItemsById.get(id)?.category === "unique") {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        out.push(id);
      }
    }
    return out;
  };
  const rules = raw.rules.map((entry) => {
    const candidate = (entry ?? {}) as FilterRule & { autoRange?: boolean };
    const baselineEffectItemId = typeof candidate.baselineEffectItemId === "string"
      ? catalog.legacyItemAliases.get(candidate.baselineEffectItemId) ?? candidate.baselineEffectItemId
      : candidate.baselineEffectItemId;
    const rawEffects = candidate.effects ?? {};
    const normalizedSound = normalizeCustomSound(rawEffects.sound);
    const rawTarget = candidate.target;
    const rawCategoryPaths = Array.isArray(rawTarget?.categoryPaths)
      ? rawTarget.categoryPaths
        .filter((entry): entry is string[] => Array.isArray(entry) && entry.length > 0 && entry.every((part) => typeof part === "string" && Boolean(part)))
        .map((entry) => [...entry])
      : undefined;
    const rawExcludedItemIds = Array.isArray(rawTarget?.excludedItemIds)
      ? items(rawTarget.excludedItemIds)
      : undefined;
    const baseTarget: RuleTarget = {
      itemIds: items(rawTarget?.itemIds),
      ...(rawCategoryPaths !== undefined ? { categoryPaths: rawCategoryPaths } : {}),
      ...(rawExcludedItemIds !== undefined ? { excludedItemIds: rawExcludedItemIds } : {}),
      ...(rawTarget?.dropConditions !== undefined ? { dropConditions: normalizeDropConditions(rawTarget.dropConditions) } : {}),
      ...(rawTarget?.range ? { range: normalizeRange(rawTarget.range) } : {}),
      ...(rawTarget?.itemEnabled === false ? { itemEnabled: false } : {}),
      ...(rawTarget?.priceEnabled === false ? { priceEnabled: false } : {}),
    };
    // 只有当 rawTarget 合法（categoryPaths 要么省略要么是合法二维数组）时执行规范化与老方案全集折叠；否则原样留给 validateRule 报错。
    const hasInvalidCategoryPaths = rawTarget?.categoryPaths !== undefined && (
      !Array.isArray(rawTarget.categoryPaths)
      || rawTarget.categoryPaths.some((entry) => !Array.isArray(entry) || !entry.length || entry.some((part) => typeof part !== "string" || !part) || !catalog.validCategoryPaths.has(entry.join("/")))
    );
    const hasInvalidExcluded = rawTarget?.excludedItemIds !== undefined && !Array.isArray(rawTarget.excludedItemIds);
    const normalizedTarget = hasInvalidCategoryPaths || hasInvalidExcluded
      ? {
          ...baseTarget,
          ...(rawTarget?.categoryPaths !== undefined ? { categoryPaths: rawTarget.categoryPaths } : {}),
          ...(rawTarget?.excludedItemIds !== undefined ? { excludedItemIds: rawTarget.excludedItemIds } : {}),
        }
      : normalizeRuleTargetSelection(baseTarget, catalog, {
          collapseFullCategories: true,
          patchAdditions: catalog.patchAddedItemIds,
        });
    const rule = {
      ...candidate,
      ...(baselineEffectItemId !== undefined ? { baselineEffectItemId } : {}),
      target: normalizedTarget,
      effects: normalizedSound !== undefined ? { ...rawEffects, sound: normalizedSound } : rawEffects,
    } as FilterRule;
    // 读取时去掉 `autoRange`；`continue` 仅在为 true 时保留，false 按未开启省略。
    delete (rule as { autoRange?: boolean }).autoRange;
    if (rule.continue === false) delete rule.continue;
    normalizeRuleEffects(rule);
    return rule;
  });
  const skippedItemIds = items(raw.skippedItemIds);
  const overlays: BaseOverlay[] = Array.isArray(raw.overlays)
    ? raw.overlays.map((ov) => {
        if (!ov || typeof ov !== "object" || !ov.effects || typeof ov.effects !== "object") return ov;
        const normalizedSound = normalizeCustomSound(ov.effects.sound);
        return normalizedSound !== ov.effects.sound ? { ...ov, effects: { ...ov.effects, sound: normalizedSound } } : ov;
      })
    : [];
  let unifiedSounds: UnifiedSoundSettings | undefined;
  if (raw.unifiedSounds !== undefined) {
    if (!raw.unifiedSounds || typeof raw.unifiedSounds !== "object" || Array.isArray(raw.unifiedSounds) || !Array.isArray(raw.unifiedSounds.entries)) {
      unifiedSounds = raw.unifiedSounds as UnifiedSoundSettings;
    } else {
      const entries = raw.unifiedSounds.entries.map((rawEntry) => {
        if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) return rawEntry as UnifiedSoundEntry;
        const entry = {
          ...rawEntry,
          itemIds: Array.isArray(rawEntry.itemIds) ? items(rawEntry.itemIds) : (rawEntry.itemIds as string[]),
        } as UnifiedSoundEntry;
        if (entry.muted === true) {
          delete entry.sound;
        } else {
          if (entry.muted === false) delete entry.muted;
          if (entry.sound !== undefined) entry.sound = normalizeCustomSound(entry.sound);
        }
        return entry;
      });
      unifiedSounds = {
        ...raw.unifiedSounds,
        entries,
      };
    }
  }
  const hasCustomVol = (sound?: PresetSound) => Boolean(sound && typeof sound === "object" && sound.type === "custom" && sound.volume !== undefined);
  const variantId = (id: unknown) => typeof id === "string" && /^(base|unique):/.test(id);
  const hasUnifiedSounds = Boolean(
    unifiedSounds && typeof unifiedSounds === "object" && !Array.isArray(unifiedSounds)
    && (unifiedSounds.enabled === false || (Array.isArray(unifiedSounds.entries) && unifiedSounds.entries.length > 0)),
  );
  const version3 = raw.schemaVersion === 3 || overlays.length > 0 || hasUnifiedSounds
    || overlays.some((ov) => hasCustomVol(ov?.effects?.sound))
    || skippedItemIds.some(variantId) || rules.some((rule) =>
      rule.target.dropConditions !== undefined || rule.target.itemIds.some(variantId)
      || variantId(rule.baselineEffectItemId) || hasCustomVol(rule.effects?.sound),
    );
  return {
    ...DEFAULT_PROFILE,
    ...(server ? { server } : {}),
    baseFilter: raw.baseFilter,
    baseFilterHint: raw.baseFilterHint,
    strictness: raw.strictness ?? DEFAULT_PROFILE.strictness,
    style: raw.style ?? DEFAULT_PROFILE.style,
    locale: raw.locale ?? DEFAULT_PROFILE.locale,
    schemaVersion: version3 ? 3 : 2,
    gameVersion,
    league,
    originalLeague: typeof raw.originalLeague === "string" && raw.originalLeague.trim() ? season(raw.originalLeague) : league,
    rules,
    skippedItemIds,
    overlays,
    editsEnabled: raw.editsEnabled === undefined ? true : raw.editsEnabled,
    ...(unifiedSounds !== undefined ? { unifiedSounds } : {}),
  };
}

export function normalizeLeague(value: unknown, preserve = false, uiLocale: UiLocale = DEFAULT_UI_LOCALE): string {
  if (typeof value !== "string" || !value.trim() || value.length > 120 || /[\x00-\x1f]/.test(value)) throw new Error(E.invalidLeague(uiLocale));
  return preserve ? value : value.trim();
}
