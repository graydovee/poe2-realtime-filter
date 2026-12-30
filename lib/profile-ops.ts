/**
 * 四端（桌面前端、Tauri 后端、poe2rf CLI、AI/MCP 工具）共享的方案命令层与视图投影层。
 * 所有 FilterProfile 状态变更、规则目标折叠、掉落条件校验、目录引导与地图碑牌计算统一收口于此。
 */
import { blockKey, conditionLineIssue } from "./base-overlays";
import { canFollowBaselineItem } from "./baseline-effects";
import { buildCatalogTree, catalogIcons, groupName, groupOrder, itemLabel, searchCatalog, type CatalogNode } from "./catalog";
import { getCatalog, marketItemId, profileGameVersion, type CatalogBundle } from "./data";
import { DROP_KEYS, RARITIES, dropConditionsIssue, rarityMask, summarizeDrop, supportsDropField, supportsIdentified } from "./drop-conditions";
import { DEFAULT_UI_LOCALE, isUiLocale, uiLocaleToCatalogLocale, type UiLocale } from "./i18n/locale";
import { expandCategoryPaths, expandRuleCategories, regexBuild } from "./ai-engine";
import { PRICE_UNITS, PRICE_UNIT_ITEMS, formatPrice, formatUnit, getPriceUnitFallback, getPriceUnitName, itemPrice, marketSource, toExalted } from "./pricing";
import { validateProfile } from "./profile-validation";
import { newRuleId } from "./rule-id";
import {
  applyTargetItemsDelta,
  clearTargetSelection,
  removeTargetCategory,
  resolveRuleItemIds,
  summarizeRuleTarget,
  toggleTargetCategory,
  toggleTargetItem,
  type RuleTargetSummary,
} from "./rule-target";
import {
  EMPTY_CONDITIONS,
  STASH_SEARCH_LIMIT,
  addGroup,
  describeBounds,
  hasConditions,
  modRange,
  removeGroup,
  removeGroupMod,
  setActiveGroup,
  setConditionMode,
  setGroupModBounds,
  setGroupType,
  setModBounds,
  toggleExcluded,
  toggleGroupMod,
  toggleIncluded,
  type ModGroup,
  type RegexConditions,
} from "./stash-regex";
import { REGEX_ITEMS, STASH_REGEX_DATA, getRegexDomainLabel, type RegexItem, type RegexLocale } from "./stash-regex-data";
import { restoreConditions, type StoredConditions } from "./saved-conditions";
import type { TradeStatus } from "./trade-link";
import type {
  DropField,
  FilterProfile,
  FilterRule,
  GameServer,
  ItemRarity,
  Locale,
  MarketSnapshot,
  PriceCurrency,
  RuleTarget,
  UnifiedSoundEntry,
} from "./types";

const POPULAR_CURRENCY_PRESETS: Array<{ itemId: string; builtinId: number; volume: number }> = [
  { itemId: "mirror-of-kalandra", builtinId: 6, volume: 300 },
  { itemId: "hinekora-s-lock", builtinId: 6, volume: 300 },
  { itemId: "divine-orb", builtinId: 6, volume: 300 },
  { itemId: "fracturing-orb", builtinId: 1, volume: 300 },
  { itemId: "perfect-jeweller-s-orb", builtinId: 1, volume: 300 },
  { itemId: "orb-of-annulment", builtinId: 1, volume: 280 },
  { itemId: "orb-of-chance", builtinId: 2, volume: 260 },
  { itemId: "chaos-orb", builtinId: 2, volume: 260 },
  { itemId: "exalted-orb", builtinId: 3, volume: 240 },
  { itemId: "vaal-orb", builtinId: 4, volume: 220 },
  { itemId: "orb-of-alchemy", builtinId: 4, volume: 220 },
  { itemId: "gemcutter-s-prism", builtinId: 5, volume: 220 },
];

const resolveUiLocale = (value: unknown): UiLocale => (isUiLocale(value) ? value : DEFAULT_UI_LOCALE);
const resolveCatalogLocale = (value: unknown, uiLocale: UiLocale): Locale =>
  value === "cn" || value === "tw" || value === "us" ? value : uiLocaleToCatalogLocale(uiLocale);

function takenIds(profile: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const key of ["rules", "overlays"]) {
    const arr = profile[key];
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
          ids.push((entry as { id: string }).id);
        }
      }
    }
  }
  const unified = profile.unifiedSounds as { entries?: unknown[] } | undefined;
  if (Array.isArray(unified?.entries)) {
    for (const entry of unified.entries) {
      if (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
        ids.push((entry as { id: string }).id);
      }
    }
  }
  return ids;
}

export type RuleTargetAction =
  | { type: "toggleCategory"; path: string[]; checked: boolean }
  | { type: "removeCategory"; path: string[] }
  | { type: "toggleItem"; itemId: string; checked: boolean }
  | { type: "applyItemsDelta"; ids: string[]; checked: boolean }
  | { type: "clear" };

export function applyRuleTargetAction(
  target: RuleTarget,
  action: RuleTargetAction,
  catalog: CatalogBundle,
): RuleTarget {
  switch (action.type) {
    case "toggleCategory":
      return toggleTargetCategory(target, action.path, action.checked, catalog);
    case "removeCategory":
      return removeTargetCategory(target, action.path, catalog);
    case "toggleItem":
      return toggleTargetItem(target, action.itemId, catalog);
    case "applyItemsDelta":
      return applyTargetItemsDelta(target, action.ids, action.checked, catalog);
    case "clear":
      return clearTargetSelection(target);
  }
}

export type ProfileOp =
  | { kind: "addRule"; rule: Record<string, unknown>; index?: number }
  | { kind: "updateRule"; ruleId: string; patch: Record<string, unknown> }
  | { kind: "removeRule"; ruleId: string }
  | { kind: "reorderRules"; ruleIds: string[] }
  | { kind: "mutateRuleTarget"; ruleId: string; action: RuleTargetAction }
  | { kind: "setSkippedItems"; itemIds: string[] }
  | { kind: "upsertOverlay"; overlay: Record<string, unknown> }
  | { kind: "removeOverlay"; overlayId: string }
  | { kind: "setUnifiedSoundsEnabled"; enabled: boolean }
  | { kind: "upsertUnifiedSound"; entry: Record<string, unknown> }
  | { kind: "addPopularUnifiedSounds" }
  | { kind: "removeUnifiedSound"; entryId?: string; removeItems?: string[]; clearAll?: boolean }
  | { kind: "applySoundPack"; entries: Array<{ enabled?: boolean; itemIds: string[]; muted?: boolean; sound?: unknown }>; mode: "merge" | "replace" | "library-only" }
  | { kind: "patchMeta"; league?: string; strictness?: number; style?: string; locale?: string; editsEnabled?: boolean };

function ensureUnifiedSounds(profile: Record<string, unknown>): { enabled: boolean; entries: Record<string, unknown>[] } {
  const existing = profile.unifiedSounds;
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
    const fresh = { enabled: true, entries: [] as Record<string, unknown>[] };
    profile.unifiedSounds = fresh;
    return fresh;
  }
  const obj = existing as { enabled?: unknown; entries?: unknown };
  if (typeof obj.enabled !== "boolean") obj.enabled = true;
  if (!Array.isArray(obj.entries)) obj.entries = [];
  return obj as { enabled: boolean; entries: Record<string, unknown>[] };
}

function applySingleOp(
  profile: Record<string, unknown>,
  op: ProfileOp,
  uiLocale: UiLocale,
): Record<string, unknown> {
  const league = typeof profile.league === "string" ? profile.league : undefined;
  const catalog = getCatalog(profileGameVersion(profile as Partial<FilterProfile>));
  const details: Record<string, unknown> = {};

  switch (op.kind) {
    case "addRule": {
      if (!op.rule || typeof op.rule !== "object" || Array.isArray(op.rule)) {
        throw new Error("rule 必须是 JSON 对象");
      }
      const expanded = expandRuleCategories({ rule: op.rule, league, uiLocale });
      const rule = expanded.rule;
      const used = takenIds(profile);
      const existingId = typeof rule.id === "string" ? rule.id.trim() : "";
      const assignedId = existingId && !used.includes(existingId) ? existingId : newRuleId(used);
      rule.id = assignedId;
      if (rule.enabled === undefined) rule.enabled = true;
      if (rule.hidden === undefined) rule.hidden = false;
      if (rule.effects === undefined) rule.effects = {};
      if (!Array.isArray(profile.rules)) profile.rules = [];
      const rules = profile.rules as Record<string, unknown>[];
      const pos = op.index === undefined ? rules.length : Math.max(0, Math.min(op.index, rules.length));
      rules.splice(pos, 0, rule);
      details.ruleId = assignedId;
      details.index = pos;
      details.expandedCount = expanded.expandedCount;
      details.skippedUnsupportedCount = expanded.skippedUnsupportedCount;
      details.skippedSample = expanded.skippedSample;
      break;
    }

    case "updateRule": {
      if (!op.patch || typeof op.patch !== "object" || Array.isArray(op.patch)) {
        throw new Error("patch 必须是 JSON 对象");
      }
      const rules = profile.rules as Record<string, unknown>[] | undefined;
      if (!Array.isArray(rules)) throw new Error("方案缺少 rules 数组");
      const idx = rules.findIndex((item) => item.id === op.ruleId);
      if (idx < 0) throw new Error(`未找到规则 ID：${op.ruleId}`);
      const deepMerge = (target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> => {
        const out = { ...target };
        for (const [key, value] of Object.entries(patch)) {
          if (value === null) {
            delete out[key];
          } else if (
            value &&
            typeof value === "object" &&
            !Array.isArray(value) &&
            out[key] &&
            typeof out[key] === "object" &&
            !Array.isArray(out[key])
          ) {
            out[key] = deepMerge(out[key] as Record<string, unknown>, value as Record<string, unknown>);
          } else {
            out[key] = value;
          }
        }
        return out;
      };
      const merged = deepMerge(rules[idx], op.patch);
      merged.id = op.ruleId;
      const expanded = expandRuleCategories({ rule: merged, league, uiLocale });
      rules[idx] = expanded.rule;
      details.ruleId = op.ruleId;
      details.expandedCount = expanded.expandedCount;
      details.skippedUnsupportedCount = expanded.skippedUnsupportedCount;
      details.skippedSample = expanded.skippedSample;
      break;
    }

    case "removeRule": {
      const rules = profile.rules as Record<string, unknown>[] | undefined;
      if (!Array.isArray(rules)) throw new Error("方案缺少 rules 数组");
      const before = rules.length;
      profile.rules = rules.filter((item) => item.id !== op.ruleId);
      if ((profile.rules as unknown[]).length === before) throw new Error(`未找到规则 ID：${op.ruleId}`);
      details.ruleId = op.ruleId;
      break;
    }

    case "reorderRules": {
      const rules = profile.rules as Record<string, unknown>[] | undefined;
      if (!Array.isArray(rules)) throw new Error("方案缺少 rules 数组");
      if (op.ruleIds.length !== rules.length) {
        throw new Error(`重排 ID 数量（${op.ruleIds.length}）与方案规则数量（${rules.length}）不一致`);
      }
      const byId = new Map<string, Record<string, unknown>>();
      for (const rule of rules) byId.set(String(rule.id ?? ""), rule);
      const next: Record<string, unknown>[] = [];
      for (const id of op.ruleIds) {
        const found = byId.get(id);
        if (!found) throw new Error(`重排列表中包含不存在或重复的规则 ID：${id}`);
        byId.delete(id);
        next.push(found);
      }
      profile.rules = next;
      details.order = op.ruleIds;
      break;
    }

    case "mutateRuleTarget": {
      const rules = profile.rules as FilterRule[] | undefined;
      if (!Array.isArray(rules)) throw new Error("方案缺少 rules 数组");
      const idx = rules.findIndex((item) => item.id === op.ruleId);
      if (idx < 0) throw new Error(`未找到规则 ID：${op.ruleId}`);
      const rule = rules[idx];
      const nextTarget = applyRuleTargetAction(rule.target, op.action, catalog);
      const enableItems =
        (op.action.type === "toggleCategory" && op.action.checked) ||
        (op.action.type === "applyItemsDelta" && op.action.checked) ||
        (op.action.type === "toggleItem" && op.action.checked);
      rules[idx] = {
        ...rule,
        target: enableItems ? { ...nextTarget, itemEnabled: true } : nextTarget,
      };
      details.ruleId = op.ruleId;
      break;
    }

    case "setSkippedItems": {
      const unique = [...new Set(op.itemIds.map((id) => id.trim()).filter(Boolean))];
      profile.skippedItemIds = unique;
      details.skippedCount = unique.length;
      break;
    }

    case "upsertOverlay": {
      if (!op.overlay || typeof op.overlay !== "object" || Array.isArray(op.overlay)) {
        throw new Error("overlay 必须是 JSON 对象");
      }
      const input = { ...op.overlay };
      if (!Array.isArray(profile.overlays)) profile.overlays = [];
      const overlays = profile.overlays as Record<string, unknown>[];
      const conds = Array.isArray(input.conditions) ? input.conditions.map(String) : [];
      const targetKey = conds.length ? blockKey(conds) : "";
      const explicitId = typeof input.id === "string" ? input.id.trim() : "";
      const matchIdx = explicitId
        ? overlays.findIndex((item) => item.id === explicitId)
        : targetKey
          ? overlays.findIndex((item) => Array.isArray(item.conditions) && blockKey(item.conditions.map(String)) === targetKey)
          : -1;
      if (matchIdx >= 0) {
        const keptId = String(overlays[matchIdx].id);
        overlays[matchIdx] = { ...overlays[matchIdx], ...input, id: keptId };
        details.overlayId = keptId;
      } else {
        const used = takenIds(profile);
        const assignedId = explicitId && !used.includes(explicitId) ? explicitId : newRuleId(used);
        input.id = assignedId;
        if (input.enabled === undefined) input.enabled = true;
        if (input.effects === undefined) input.effects = {};
        overlays.push(input);
        details.overlayId = assignedId;
      }
      break;
    }

    case "removeOverlay": {
      const overlays = profile.overlays as Record<string, unknown>[] | undefined;
      if (!Array.isArray(overlays)) throw new Error(`未找到基础规则修改 ID：${op.overlayId}`);
      const before = overlays.length;
      profile.overlays = overlays.filter((item) => item.id !== op.overlayId);
      if ((profile.overlays as unknown[]).length === before) throw new Error(`未找到基础规则修改 ID：${op.overlayId}`);
      details.overlayId = op.overlayId;
      break;
    }

    case "setUnifiedSoundsEnabled": {
      const unified = ensureUnifiedSounds(profile);
      unified.enabled = Boolean(op.enabled);
      details.enabled = unified.enabled;
      break;
    }

    case "upsertUnifiedSound": {
      const obj = op.entry;
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        throw new Error("自定义音效条目必须是 JSON 对象");
      }
      const seen = new Set<string>();
      const itemIds: string[] = [];
      if (Array.isArray(obj.itemIds)) {
        for (const raw of obj.itemIds) {
          const s = typeof raw === "string" ? raw.trim() : "";
          if (!s) throw new Error("itemIds 元素必须是非空字符串");
          if (!seen.has(s)) {
            seen.add(s);
            itemIds.push(s);
          }
        }
      }
      let expandedCount = 0;
      if (Array.isArray(obj.categoryPaths) && obj.categoryPaths.length > 0) {
        const exclude = Array.isArray(obj.excludeCategoryPaths)
          ? obj.excludeCategoryPaths.filter((v): v is string => typeof v === "string")
          : [];
        const expanded = expandCategoryPaths({
          categoryPaths: obj.categoryPaths.filter((v): v is string => typeof v === "string"),
          excludeCategoryPaths: exclude,
          league,
          uiLocale,
        });
        expandedCount = expanded.expandedCount;
        for (const id of expanded.itemIds) {
          if (!seen.has(id)) {
            seen.add(id);
            itemIds.push(id);
          }
        }
      }
      if (!itemIds.length) {
        throw new Error("自定义音效条目需要提供至少一个物品 ID（itemIds）或分类路径（categoryPaths）");
      }
      const muted = obj.muted === true;
      const sound = obj.sound;
      if (!muted && (!sound || typeof sound !== "object")) {
        throw new Error("自定义音效条目未静音时必须提供 sound 对象");
      }
      const enabled = obj.enabled !== false;
      const used = takenIds(profile);
      const unified = ensureUnifiedSounds(profile);
      const explicitId = typeof obj.id === "string" ? obj.id.trim() : "";
      let targetId: string;
      if (explicitId) {
        if (unified.entries.some((e) => e.id === explicitId)) targetId = explicitId;
        else if (used.includes(explicitId)) throw new Error(`ID「${explicitId}」已被其他规则占用`);
        else targetId = explicitId;
      } else {
        targetId = newRuleId(used);
      }

      const buildEntry = (): Record<string, unknown> => ({
        id: targetId,
        enabled,
        itemIds,
        ...(muted ? { muted: true } : { sound }),
      });

      let updatedInPlace = false;
      const nextEntries: Record<string, unknown>[] = [];
      for (const existing of unified.entries) {
        if (existing.id === targetId) {
          nextEntries.push(buildEntry());
          updatedInPlace = true;
          continue;
        }
        const kept = Array.isArray(existing.itemIds)
          ? existing.itemIds.filter((v): v is string => typeof v === "string" && !seen.has(v))
          : [];
        if (kept.length > 0) nextEntries.push({ ...existing, itemIds: kept });
      }
      if (!updatedInPlace) nextEntries.push(buildEntry());
      unified.entries = nextEntries;
      details.entryId = targetId;
      details.expandedCount = expandedCount;
      break;
    }

    case "addPopularUnifiedSounds": {
      const unified = ensureUnifiedSounds(profile);
      const assigned = new Set(
        unified.entries.flatMap((entry) => (Array.isArray(entry.itemIds) ? entry.itemIds.map(String) : [])),
      );
      const reserved = new Set(takenIds(profile));
      const added: UnifiedSoundEntry[] = [];
      for (const preset of POPULAR_CURRENCY_PRESETS) {
        if (!catalog.filterItemsById.has(preset.itemId) || assigned.has(preset.itemId)) continue;
        const id = newRuleId([...reserved]);
        reserved.add(id);
        assigned.add(preset.itemId);
        added.push({
          id,
          enabled: true,
          itemIds: [preset.itemId],
          sound: { type: "builtin", id: preset.builtinId, volume: preset.volume },
        });
      }
      if (added.length) {
        unified.enabled = true;
        unified.entries = [...unified.entries, ...added];
      }
      details.addedCount = added.length;
      break;
    }

    case "removeUnifiedSound": {
      const unified = profile.unifiedSounds as { enabled?: boolean; entries?: Record<string, unknown>[] } | undefined;
      const entries = Array.isArray(unified?.entries) ? unified.entries : [];
      if (op.clearAll) {
        details.removedCount = entries.length;
        if (unified) unified.entries = [];
        break;
      }
      let next = [...entries];
      if (op.entryId) {
        const before = next.length;
        next = next.filter((e) => e.id !== op.entryId);
        if (next.length === before) throw new Error(`未找到自定义音效条目 ID：${op.entryId}`);
      }
      if (op.removeItems?.length) {
        const removeSet = new Set(op.removeItems);
        next = next.flatMap((entry) => {
          const kept = Array.isArray(entry.itemIds)
            ? entry.itemIds.filter((v): v is string => typeof v === "string" && !removeSet.has(v))
            : [];
          return kept.length ? [{ ...entry, itemIds: kept }] : [];
        });
      }
      if (unified) unified.entries = next;
      details.removedCount = entries.length - next.length;
      break;
    }

    case "applySoundPack": {
      if (op.mode === "library-only") {
        details.appliedCount = 0;
        break;
      }
      const unified = ensureUnifiedSounds(profile);
      const reserved = new Set(takenIds(profile));
      const incomingItems = new Set(op.entries.flatMap((entry) => entry.itemIds));
      const nextEntries: Record<string, unknown>[] = [];
      if (op.mode === "merge") {
        for (const existing of unified.entries) {
          const kept = Array.isArray(existing.itemIds)
            ? existing.itemIds.filter((v): v is string => typeof v === "string" && !incomingItems.has(v))
            : [];
          if (kept.length) nextEntries.push({ ...existing, itemIds: kept });
        }
      }
      let appliedCount = 0;
      for (const packEntry of op.entries) {
        if (!packEntry.itemIds.length) continue;
        if (!packEntry.muted && !packEntry.sound) continue;
        const id = newRuleId([...reserved]);
        reserved.add(id);
        nextEntries.push({
          id,
          enabled: packEntry.enabled !== false,
          itemIds: packEntry.itemIds,
          ...(packEntry.muted ? { muted: true } : { sound: packEntry.sound }),
        });
        appliedCount += 1;
      }
      unified.entries = nextEntries;
      details.appliedCount = appliedCount;
      break;
    }

    case "patchMeta": {
      if (op.league !== undefined) profile.league = op.league;
      if (op.strictness !== undefined) profile.strictness = op.strictness;
      if (op.style !== undefined) profile.style = op.style;
      if (op.locale !== undefined) profile.locale = op.locale;
      if (op.editsEnabled !== undefined) profile.editsEnabled = op.editsEnabled;
      break;
    }
  }
  return details;
}

export function profileMutate(input: {
  profile: unknown;
  op?: ProfileOp;
  ops?: ProfileOp[];
  market?: MarketSnapshot | null;
  locale?: Locale;
  uiLocale?: UiLocale;
  includeSnapshot?: boolean;
}) {
  const uiLocale = resolveUiLocale(input.uiLocale);
  const working = JSON.parse(JSON.stringify(input.profile ?? {})) as Record<string, unknown>;
  const list = input.ops ?? (input.op ? [input.op] : []);
  const detailsList = list.map((op) => applySingleOp(working, op, uiLocale));
  const validated = validateProfile(working, uiLocale);
  return {
    profile: validated,
    details: list.length === 1 ? detailsList[0] : detailsList,
    ...(input.includeSnapshot
      ? {
          snapshot: editorSnapshot({
            profile: validated,
            market: input.market,
            locale: input.locale,
            uiLocale,
          }),
        }
      : {}),
  };
}

/** 规则列表摘要文案（由后端统一计算，替代前端 rule-summary.ts 领域逻辑）。 */
function summarizeRuleText(rule: FilterRule, catalog: CatalogBundle, uiLocale: UiLocale): string {
  const parts: string[] = [];
  const itemIds = resolveRuleItemIds(rule.target, catalog);
  const useItems = rule.target.itemEnabled !== false && itemIds.length > 0;
  const usePrice = rule.target.priceEnabled !== false && Boolean(rule.target.range);
  if (useItems) {
    parts.push(
      uiLocale === "en-US"
        ? `${itemIds.length} items`
        : uiLocale === "zh-TW"
          ? `${itemIds.length} 項物品`
          : `${itemIds.length} 项物品`,
    );
  }
  if (usePrice && rule.target.range) {
    const { min, max } = rule.target.range;
    const minStr = min ? `>= ${formatUnit(min, uiLocale)}` : "";
    const maxStr = max ? `< ${formatUnit(max, uiLocale)}` : "";
    const priceLabel = uiLocale === "en-US" ? "Unit price" : uiLocale === "zh-TW" ? "單件價格" : "单件价格";
    parts.push(`${priceLabel} ${[minStr, maxStr].filter(Boolean).join(" ")}`.trim());
  }
  const drop = summarizeDrop(rule.target.dropConditions, uiLocale);
  if (drop.length) parts.push(...drop);
  if (rule.continue) {
    parts.push(uiLocale === "en-US" ? "Continue" : uiLocale === "zh-TW" ? "繼續匹配" : "继续匹配");
  }
  if (!parts.length) {
    return uiLocale === "en-US"
      ? "No match conditions enabled"
      : uiLocale === "zh-TW"
        ? "未啟用任何匹配條件"
        : "未启用任何匹配条件";
  }
  return parts.join(" · ");
}

export type EditorRuleView = {
  summary: string;
  targetSummary: RuleTargetSummary;
  resolvedItemIds: string[];
  supportedDropFields: DropField[];
  allowedRarities: ItemRarity[];
  supportsIdentified: boolean;
  supportsUnidentifiedTier: boolean;
  dropIssue?: string;
  priceBoundsValid: boolean;
};

export type EditorSnapshot = {
  gameVersion: string;
  ruleViews: Record<string, EditorRuleView>;
  priceDisplayById: Record<string, string>;
  marketSourceLabel: string;
};

export function editorSnapshot(input: {
  profile: FilterProfile;
  market?: MarketSnapshot | null;
  locale?: Locale;
  uiLocale?: UiLocale;
}): EditorSnapshot {
  const uiLocale = resolveUiLocale(input.uiLocale);
  const catalog = getCatalog(profileGameVersion(input.profile));
  const market = input.market ?? undefined;
  const ruleViews: Record<string, EditorRuleView> = {};

  for (const rule of input.profile.rules ?? []) {
    const resolvedItemIds = resolveRuleItemIds(rule.target, catalog);
    const targetSummary = summarizeRuleTarget(rule.target, catalog);
    const selectedItems = resolvedItemIds
      .map((id) => catalog.filterItemsById.get(id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    const supportedDropFields = DROP_KEYS.filter(
      (field) =>
        selectedItems.length === 0 ||
        selectedItems.some((item) => supportsDropField(item, field, catalog.equipmentClasses)),
    );
    const allowedRarities: ItemRarity[] = selectedItems.length === 0
      ? [...RARITIES]
      : RARITIES.filter((_, idx) => selectedItems.some((item) => (rarityMask(item) & (1 << idx)) !== 0));
    const canIdentify = selectedItems.length === 0
      || selectedItems.every((item) => supportsIdentified(item, catalog.equipmentClasses));
    const canUnidentifiedTier = selectedItems.length === 0
      || selectedItems.every((item) => supportsDropField(item, "unidentifiedTier", catalog.equipmentClasses));
    const dropIssue = dropConditionsIssue(rule, catalog.version, uiLocale);
    let priceBoundsValid = true;
    const range = rule.target.range;
    if (rule.target.priceEnabled !== false && range?.min && range?.max && market?.rates) {
      const minEx = toExalted(range.min, market.rates, market.prices);
      const maxEx = toExalted(range.max, market.rates, market.prices);
      if (minEx !== undefined && maxEx !== undefined && minEx >= maxEx) priceBoundsValid = false;
    }
    ruleViews[rule.id] = {
      summary: summarizeRuleText(rule, catalog, uiLocale),
      targetSummary,
      resolvedItemIds,
      supportedDropFields,
      allowedRarities,
      supportsIdentified: canIdentify,
      supportsUnidentifiedTier: canUnidentifiedTier,
      ...(dropIssue ? { dropIssue } : {}),
      priceBoundsValid,
    };
  }

  const priceDisplayById: Record<string, string> = {};
  if (market) {
    for (const item of catalog.pickerItems) {
      if (!item.priceable) continue;
      const point = itemPrice(marketItemId(item), market);
      if (point) priceDisplayById[item.id] = formatPrice(point, market);
    }
  }

  return {
    gameVersion: catalog.version,
    ruleViews,
    priceDisplayById,
    marketSourceLabel: market ? marketSource(market) : "",
  };
}

/** 序列化只读目录引导视图，供前端零 JSON 打包即可 60fps 渲染物品名称、图标与分类树。 */
export function catalogBootstrap(input: { gameVersion?: string; league?: string; uiLocale?: UiLocale } = {}) {
  const uiLocale = resolveUiLocale(input.uiLocale);
  const catalog = getCatalog(input.gameVersion ?? input.league);
  const tree = buildCatalogTree(catalog.pickerItems);
  const iconMap = catalogIcons(tree, catalog.version);

  const projectNode = (node: CatalogNode): Record<string, unknown> => ({
    key: node.key,
    path: node.path,
    labels: {
      cn: groupName(node.path, "cn", catalog.version),
      tw: groupName(node.path, "tw", catalog.version),
      us: groupName(node.path, "us", catalog.version),
    },
    icon: iconMap.get(node.path.join("/")),
    itemIds: node.items.map((item) => item.id),
    children: [...node.children]
      .sort((a, b) => groupOrder(a.path, catalog.version) - groupOrder(b.path, catalog.version))
      .map(projectNode),
  });

  const items = catalog.filterItems.map((item) => ({
    id: item.id,
    name: item.name,
    nameCn: itemLabel(item, "cn"),
    nameTw: itemLabel(item, "tw"),
    nameUs: itemLabel(item, "us"),
    icon: item.iconUrl,
    category: item.category,
    categoryPath: item.categoryPath,
    stackable: Boolean(item.stackable),
    priceable: item.priceable,
    canFollowBaseline: canFollowBaselineItem(item),
    isClassMatch: catalog.classMatchById.has(item.id),
    dropLevel: item.dropLevel,
    marketItemId: marketItemId(item),
    supportedDropFields: DROP_KEYS.filter((field) => supportsDropField(item, field, catalog.equipmentClasses)),
    matcherRarity: item.matcher.rarity,
    matcherNonUnique: item.matcher.nonUnique,
    matcherBaseType: item.matcher.baseType,
    baseLocaleNames: item.baseLocaleNames,
    searchNames: item.searchNames,
  }));

  const currencyUnits = PRICE_UNITS.map(({ value: unit }) => {
    const item = catalog.filterItemsById.get(PRICE_UNIT_ITEMS[unit]);
    return {
      unit,
      itemId: PRICE_UNIT_ITEMS[unit],
      icon: item?.iconUrl,
      name: getPriceUnitName(unit, uiLocale),
      fallback: getPriceUnitFallback(unit, uiLocale),
    };
  });

  return {
    gameVersion: catalog.version,
    catalogVersion: catalog.catalogVersion,
    items,
    pickerItemIds: catalog.pickerItems.map((item) => item.id),
    categoryTree: projectNode(tree),
    currencyUnits,
  };
}

export function pickerSearch(input: { gameVersion?: string; league?: string; query: string }) {
  const catalog = getCatalog(input.gameVersion ?? input.league);
  const matched = searchCatalog(catalog.pickerItems, input.query ?? "");
  return { itemIds: matched.map((item) => item.id) };
}

export function pickerMutateTarget(input: {
  gameVersion?: string;
  league?: string;
  target: RuleTarget;
  action: RuleTargetAction;
}) {
  const catalog = getCatalog(input.gameVersion ?? input.league);
  const target = applyRuleTargetAction(input.target, input.action, catalog);
  return {
    target,
    resolvedItemIds: resolveRuleItemIds(target, catalog),
    targetSummary: summarizeRuleTarget(target, catalog),
  };
}

export function validateOverlayCondition(input: { line: string; uiLocale?: UiLocale }) {
  return { issue: conditionLineIssue(input.line ?? "", resolveUiLocale(input.uiLocale)) ?? null };
}

/** 地图碑牌工具只读引导数据（词缀表与固定属性），前端无需打包 data/versions/stash-regex.json。 */
export function regexBootstrap(input: { uiLocale?: UiLocale; locale?: RegexLocale } = {}) {
  const uiLocale = resolveUiLocale(input.uiLocale);
  const locale: RegexLocale = resolveCatalogLocale(input.locale, uiLocale);
  const buildItem = (item: RegexItem) => {
    const table = REGEX_ITEMS[item];
    return {
      domains: table.domains.map((domain) => ({
        key: domain.key,
        label: getRegexDomainLabel(domain, locale),
      })),
      props: table.props,
      mods: table.mods.map((mod) => ({
        ...mod,
        range: modRange(mod),
      })),
    };
  };
  return {
    version: STASH_REGEX_DATA.version,
    limit: STASH_SEARCH_LIMIT,
    emptyConditions: EMPTY_CONDITIONS,
    items: {
      waystone: buildItem("waystone"),
      tablet: buildItem("tablet"),
    },
  };
}

export type RegexMutateOp =
  | { kind: "evaluate" }
  | { kind: "patch"; patch: Partial<RegexConditions> }
  | { kind: "toggleIncluded"; id: string }
  | { kind: "toggleExcluded"; id: string }
  | { kind: "setModBounds"; id: string; min?: number; max?: number }
  | { kind: "setMode"; mode: RegexConditions["mode"] }
  | { kind: "addGroup" }
  | { kind: "removeGroup"; id: string }
  | { kind: "setGroupType"; id: string; groupType: ModGroup["type"] }
  | { kind: "setActiveGroup"; id: string }
  | { kind: "toggleGroupMod"; id: string }
  | { kind: "removeGroupMod"; groupId: string; id: string }
  | { kind: "setGroupModBounds"; id: string; min?: number; max?: number }
  | { kind: "reset" }
  | { kind: "restore"; stored: StoredConditions };

export function regexMutate(input: {
  item: RegexItem;
  server?: GameServer;
  locale?: RegexLocale;
  uiLocale?: UiLocale;
  conditions?: RegexConditions;
  op: RegexMutateOp;
  status?: TradeStatus;
  league?: string;
}) {
  const uiLocale = resolveUiLocale(input.uiLocale);
  let next: RegexConditions = input.conditions ?? EMPTY_CONDITIONS;
  let dropped = 0;
  const op = input.op;
  switch (op.kind) {
    case "evaluate":
      break;
    case "patch":
      next = { ...next, ...op.patch };
      break;
    case "toggleIncluded":
      next = toggleIncluded(next, op.id);
      break;
    case "toggleExcluded":
      next = toggleExcluded(next, op.id);
      break;
    case "setModBounds":
      next = setModBounds(next, op.id, op.min, op.max);
      break;
    case "setMode":
      next = setConditionMode(next, op.mode);
      break;
    case "addGroup":
      next = addGroup(next);
      break;
    case "removeGroup":
      next = removeGroup(next, op.id);
      break;
    case "setGroupType":
      next = setGroupType(next, op.id, op.groupType);
      break;
    case "setActiveGroup":
      next = setActiveGroup(next, op.id);
      break;
    case "toggleGroupMod":
      next = toggleGroupMod(next, op.id);
      break;
    case "removeGroupMod":
      next = removeGroupMod(next, op.groupId, op.id);
      break;
    case "setGroupModBounds":
      next = setGroupModBounds(next, op.id, op.min, op.max);
      break;
    case "reset":
      next = EMPTY_CONDITIONS;
      break;
    case "restore": {
      const restored = restoreConditions(input.item, op.stored);
      next = restored.conditions;
      dropped = restored.dropped;
      break;
    }
  }
  const built = regexBuild({
    item: input.item,
    server: input.server,
    locale: input.locale,
    uiLocale,
    conditions: next,
    status: input.status,
    league: input.league,
  });
  return {
    conditions: built.conditions,
    hasConditions: hasConditions(built.conditions),
    dropped: dropped || built.dropped,
    regex: built.regex,
    trade: built.trade,
  };
}
