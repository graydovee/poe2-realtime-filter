import type { StateCreator } from "zustand";
import { toast } from "sonner";

import type { BaseInspection } from "../../lib/baseline-effects";
import type { BaseRules } from "../../lib/base-overlays";
import {
  encodeRuleCode,
  explain,
  fetchCatalogBootstrap,
  fetchDefaultProfile,
  fetchEditorSnapshot,
  fileToBase64,
  inspectBaseSounds,
  local,
  mutateProfileRemote,
  pickSoundPack,
  readSound,
  readStagedSound,
  validateProfileRemote,
  type BaseSoundInspection,
  type LocalScheme,
  type PickedSoundPack,
  type RuleCodeInspectItem,
  type SavedScheme,
} from "../../lib/desktop";
import { copiedRuleName, copyRuleModule, pasteRuleModule, type ModuleCopy } from "../../lib/rule-clipboard";
import { newRuleId } from "../../lib/rule-id";
import {
  customSoundFileName,
  customSoundOptions,
  isLibrarySoundKey,
  librarySoundKey,
  librarySoundName,
  resolveCustomSoundFile,
} from "../../lib/sound-library";
import type {
  BaseFilter,
  BaseOverlay,
  FilterProfile,
  FilterRule,
  GameServer,
  LeagueCatalog,
  MarketSnapshot,
  PresetSound,
  RuleEffects,
  UnifiedSoundEntry,
  UnifiedSoundSettings,
} from "../../lib/types";
import {
  EMPTY_EDITOR_PROFILE,
  FALLBACK_MARKET_SNAPSHOT,
  indexCatalogBootstrap,
  legacyEffectItemId,
  overlayBlockKey,
  profileVersionKey,
  type EditorSnapshot,
  type IndexedCatalogView,
} from "./catalog-view";
import { counters } from "./counters";
import { i18n } from "../i18n";
import type { AppState } from "./store";
import type {
  BaseSelection,
  EditorDialog,
  Generated,
  ItemPickerToggle,
  PickerTarget,
  RuleImportMissingSoundMode,
  RuleImportPosition,
  SoundPackConflictMode,
  SoundPackImportMode,
  SoundPackMergeMode,
} from "./types";

/** 常用通货一键预设：按价值与掉落频率排序，默认绑定清晰易辨的游戏内置音效。 */
export const POPULAR_CURRENCY_PRESETS: Array<{ itemId: string; builtinId: number; volume: number }> = [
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

let baseSoundsRequest = 0;
let snapshotSeq = 0;

type RemovedRule = { rule: FilterRule; index: number; sound?: File };
type RemovedOverlay = { overlay: BaseOverlay; index: number; sound?: File };
type RemovedUnifiedEntry = { entry: UnifiedSoundEntry; index: number; sound?: File };
type ClearedUnifiedEntries = { entries: UnifiedSoundEntry[]; sounds: Record<string, File> };
type SoundPackSnapshot = {
  unifiedSounds?: UnifiedSoundSettings;
  customSounds: Record<string, File>;
  schemeSoundNames: string[];
};
/** 还原基础规则时去掉的修改，连同它们的自定义音效，供「撤销」恢复。 */
type RestoredOverlays = { overlays: BaseOverlay[]; sounds: Record<string, File> };
type RuleAppearance = { itemId: string } | { effects: RuleEffects; presetId?: string; file?: File };
/** 规则内置粘贴板：每个模块一格，连同用到的自定义音效文件。 */
type RuleClipboard = {
  item?: ModuleCopy;
  price?: ModuleCopy;
  drop?: ModuleCopy;
  effects?: { effects: RuleEffects; file?: File };
  rule?: { rule: FilterRule; file?: File };
};
/** 卡片标题栏里可以单独复制、粘贴的模块。 */
export type RuleClipboardModule = "item" | "price" | "drop" | "effects";
/** 改一条基础规则时能改的部分。 */
export type OverlayPatch = Partial<Pick<BaseOverlay, "hidden" | "conditionLines" | "effects">>;

/** 方案里的规则、修改和自定义音效条目共用一个 ID 空间。 */
const takenIds = (profile: FilterProfile) => [
  ...profile.rules.map((rule) => rule.id),
  ...profile.overlays.map((overlay) => overlay.id),
  ...(profile.unifiedSounds?.entries.map((entry) => entry.id) ?? []),
];
/** 特效里写了东西；空对象不算。 */
const hasEffects = (effects: RuleEffects) => effects.beam !== undefined || effects.icon !== undefined || effects.sound !== undefined
  || Object.keys(effects.font ?? {}).length > 0;

export function shownRuleEffects(rule: FilterRule, inspection?: BaseInspection): RuleEffects {
  const itemId = rule.baselineEffectItemId;
  return itemId ? inspection?.styles[itemId]?.effects ?? {} : rule.effects;
}

export function ruleEffectsPending(rule: FilterRule, state: Pick<EditorState, "profile" | "baseInspection" | "baseStylesError">) {
  return Boolean(rule.baselineEffectItemId && state.profile.baseFilter && !state.baseInspection && !state.baseStylesError);
}

/** 打开已保存的方案时通过后端 validate 规范化；读不了就原样交给后续校验报错。 */
async function readableProfile(profile: FilterProfile): Promise<FilterProfile> {
  try {
    return await validateProfileRemote(profile);
  } catch {
    return profile;
  }
}

/** 已安装方案处于未同步到游戏的异常状态（重新生成失败、刷新失败、原文件丢失等）。 */
const hasSyncFailure = (scheme: LocalScheme | null) => {
  if (!scheme?.installed) return false;
  // 后端给出结构化状态时以它为准；老版本后端只有状态文字时退回到关键词判断。
  if (scheme.statusKind) return scheme.statusKind === "error" || scheme.statusKind === "stale";
  return /(?:失败|请重新安装|请重新生成)/.test(scheme.status ?? "");
};

export type EditorState = {
  schemeId: string | null;
  schemeName: string;
  /** 已保存的描述；新建的方案在「保存新方案」里填写。 */
  schemeDescription: string;
  /** 已安装方案最近一次未同步到游戏的失败状态说明；正常时为空串。 */
  schemeStatus: string;
  profile: FilterProfile;
  dirty: boolean;
  /** 保存或读取方案期间为真，此时整个编辑器不可操作。 */
  schemeBusy: boolean;
  /** 尚未保存的自定义音效文件，按规则和修改的 id 索引。 */
  customSounds: Record<string, File>;
  activeRuleId: string | undefined;
  baseInspection: BaseInspection | undefined;
  baseStylesError: string;
  /** 每次更换基础过滤器递增，用来触发重新读取基础样式。 */
  baseRevision: number;
  baseFilterOpen: boolean;
  market: MarketSnapshot;
  marketLoading: boolean;
  marketError: string;
  leagueCatalog: LeagueCatalog | null;
  leagueCatalogServer: GameServer | null;
  generated: Generated | null;
  previewOpen: boolean;
  previewBusy: boolean;
  previewError: string;
  saveError: string;
  /** 每次保存或重新生成失败递增，用于将焦点移至编辑器顶部的错误摘要横幅。 */
  saveErrorNonce: number;
  /** 保存前预检发现将被隐藏的高价值物品（≥ 1 D），供二次确认弹窗展示。 */
  pendingHighValueItems: string[];
  editorDialog: EditorDialog | null;
  picker: PickerTarget | null;
  presetGalleryOpen: boolean;
  /** 最近删除的规则，供「撤销」恢复。 */
  lastRemoved: RemovedRule | null;
  /** 选中的基础规则或失效的修改；选中自定义规则时为空。 */
  activeBase: BaseSelection | null;
  /** 基础过滤器里的规则表。打开开关或方案有修改时读取。 */
  baseRules: BaseRules | undefined;
  baseRulesError: string;
  /** 复制的基础规则修改。离开编辑器后仍保留，可以粘贴到别的方案。 */
  overlayClipboard: Array<{ overlay: BaseOverlay; file?: File }> | null;
  /** 规则内置粘贴板，每个模块一格，互不覆盖。离开编辑器后仍保留，可以粘贴到别的方案。 */
  ruleClipboard: RuleClipboard;
  /** 最近删除的修改，供「撤销」恢复。 */
  lastRemovedOverlay: RemovedOverlay | null;
  /** 最近一次还原基础规则时去掉的修改，供「撤销」恢复。 */
  lastRestoredBaseRules: RestoredOverlays | null;
  /** 自定义音效折叠面板展开态。 */
  soundModuleOpen: boolean;
  /** 打开草稿时方案音效库已保存的自定义音效文件名列表。 */
  schemeSoundNames: string[];
  /** 已保存方案音效库中各音频的轻量元数据（大小与缺失标记），用于零二进制传输打开与保存。 */
  storedSoundMeta: Record<string, { size: number; missing?: boolean }>;
  /** 本次编辑会话中新增或替换、需要随 scheme_save 上传的音频文件名集合。 */
  dirtySoundNames: Record<string, true>;
  /** 当前基础过滤器的外部音频文件与通货音效检测结果。 */
  baseSoundInspection: BaseSoundInspection | undefined;
  baseSoundLoading: boolean;
  /** 规则码导出 / 导入与手动复制对话框状态。 */
  ruleCodeExportOpen: boolean;
  ruleCodeImportOpen: boolean;
  manualRuleCode: string;
  /** 音效包导出 / 导入对话框状态。 */
  soundPackExportOpen: boolean;
  soundPackImport: PickedSoundPack | null;
  /** 按游戏版本缓存的后端只读目录视图（零前端静态 JSON 打包）。 */
  catalogViews: Record<string, IndexedCatalogView>;
  /** 后端投影的编辑器只读视图快照（每条规则的列表摘要、整选分类芯片、掉落校验与行情单价）。 */
  editorSnapshot: EditorSnapshot | null;
  /** 规则码导入、自定义音效删除与音效包导入的撤销快照。 */
  lastImportedRuleIds: string[] | null;
  lastRemovedUnifiedEntry: RemovedUnifiedEntry | null;
  lastClearedUnifiedEntries: ClearedUnifiedEntries | null;
  lastBeforeSoundPack: SoundPackSnapshot | null;
};

export type EditorActions = {
  loadCatalogView: (versionOrLeague?: string) => Promise<IndexedCatalogView | undefined>;
  refreshEditorSnapshot: (profile?: FilterProfile, market?: MarketSnapshot) => Promise<void>;
  mutateRuleTarget: (ruleId: string, action: Record<string, unknown>) => Promise<void>;
  selectLeague: (league: string) => void;
  update: <K extends keyof FilterProfile>(key: K, value: FilterProfile[K]) => void;
  updateRule: (id: string, patch: Partial<FilterRule>) => void;
  addRule: () => string;
  removeRule: (id: string) => void;
  undoRemoveRule: () => void;
  moveRule: (id: string, delta: number) => void;
  /** 把当前规则的选择向前（负数）或向后（正数）移动一位。 */
  selectRule: (delta: number) => void;
  setActiveRuleId: (id: string | undefined) => void;
  setActiveBase: (selection: BaseSelection | null) => void;
  /** 把基础规则的选中向前（负数）或向后（正数）移动一条。 */
  selectBaseRule: (delta: number) => void;
  loadBaseRules: () => Promise<void>;
  /** 改一条基础规则：按它原有的条件找到或建立修改；所有改动都清掉时删除修改。 */
  editBaseRule: (index: number, patch: OverlayPatch) => void;
  updateOverlay: (id: string, patch: Partial<BaseOverlay>) => void;
  removeOverlay: (id: string) => void;
  undoRemoveOverlay: () => void;
  setOverlaySound: (id: string, file: File) => void;
  pickOverlaySound: (id: string, option: { fileName: string; file?: File }) => void;
  copyOverlays: () => void;
  /** 同一条基础规则的修改覆盖本方案原有的，其余追加。返回粘贴的数量和其中在当前基础过滤器上不生效的数量。 */
  pasteOverlays: () => { pasted: number; invalid: number } | null;
  /** 基础规则修改的总开关：关闭时全部修改不生效，编辑器里基础规则只读。 */
  setEditsEnabled: (enabled: boolean) => void;
  /** 还原基础规则：去掉方案里对基础规则的全部修改，记下来供「撤销」恢复。返回去掉的数量。 */
  restoreBaseRules: () => number;
  undoRestoreBaseRules: () => void;
  toggleSkipped: (toggle: ItemPickerToggle) => void;
  clearSkipped: () => void;
  setRuleAppearance: (id: string, appearance: RuleAppearance) => void;
  setRuleSound: (id: string, file: File | undefined) => void;
  pickRuleSound: (id: string, option: { fileName: string; file?: File }) => void;
  /** 把规则的一个模块写进内置粘贴板对应的格子。 */
  copyRuleModule: (id: string, module: RuleClipboardModule) => void;
  /** 把内置粘贴板里的一个模块原样写回规则。那一格是空的时返回 false。 */
  pasteRuleModule: (id: string, module: RuleClipboardModule) => boolean;
  copyRule: (id: string) => void;
  /** 把内置粘贴板里的规则加成一条新规则，排在当前规则后面并选中它。返回新规则，粘贴板里没有规则时返回 null。 */
  pasteRule: () => FilterRule | null;
  setBaseFilter: (base?: BaseFilter) => void;
  setBaseFilterOpen: (open: boolean) => void;
  loadBaseInspection: () => Promise<void>;
  loadCatalog: (server: GameServer) => Promise<void>;
  loadMarket: (server: GameServer, league: string) => Promise<void>;
  refreshMarket: () => Promise<void>;
  openDraft: (scheme: LocalScheme | null, server: GameServer) => Promise<void>;
  /** 保存方案。名称和描述随方案一起保存；失败时抛出错误信息。 */
  saveScheme: (name: string, description: string, options?: { confirmHighValueHide?: boolean }) => Promise<void>;
  requestSave: () => Promise<void>;
  confirmSaveWithHiddenHighValue: () => void;
  generate: () => Promise<void>;
  closePreview: () => void;
  leaveEditor: () => void;
  setEditorDialog: (dialog: EditorDialog | null) => void;
  setSaveError: (error: string) => void;
  openPicker: (target: PickerTarget) => void;
  closePicker: () => void;
  setPresetGalleryOpen: (open: boolean) => void;
  setSoundModuleOpen: (open: boolean) => void;
  loadBaseSoundInspection: () => Promise<void>;
  setUnifiedSoundsEnabled: (enabled: boolean) => void;
  addPopularUnifiedSounds: () => number;
  addUnifiedSoundItems: (itemIds: string[], grouped: boolean) => number;
  setUnifiedSoundEntryItems: (id: string, itemIds: string[]) => void;
  updateUnifiedSoundEntry: (id: string, patch: Partial<UnifiedSoundEntry>) => void;
  setUnifiedEntryCustomFile: (id: string, file: File | undefined) => void;
  pickUnifiedEntryExistingSound: (id: string, option: { fileName: string; file?: File }) => void;
  removeUnifiedSoundEntry: (id: string) => void;
  undoRemoveUnifiedSoundEntry: () => void;
  clearUnifiedSoundEntries: () => number;
  undoClearUnifiedSoundEntries: () => void;
  copySingleRuleCode: (ruleId: string) => Promise<void>;
  setManualRuleCode: (code: string) => void;
  setRuleCodeExportOpen: (open: boolean) => void;
  setRuleCodeImportOpen: (open: boolean) => void;
  importParsedRules: (
    items: RuleCodeInspectItem[],
    options: { missingMode: RuleImportMissingSoundMode; position: RuleImportPosition },
  ) => Promise<number>;
  undoImportRules: () => void;
  setSoundPackExportOpen: (open: boolean) => void;
  openSoundPackImport: () => Promise<void>;
  closeSoundPackImport: () => void;
  applySoundPackImport: (options: {
    mode: SoundPackImportMode;
    mergeMode: SoundPackMergeMode;
    conflictMode: SoundPackConflictMode;
  }) => Promise<{ audioCount: number; mappingCount: number }>;
  undoSoundPackImport: () => void;
};

export type EditorSlice = EditorState & EditorActions;

export const createEditorSlice: StateCreator<AppState, [], [], EditorSlice> = (set, get) => ({
  schemeId: null,
  schemeName: "",
  schemeDescription: "",
  schemeStatus: "",
  profile: EMPTY_EDITOR_PROFILE,
  dirty: false,
  schemeBusy: false,
  customSounds: {},
  activeRuleId: undefined,
  baseInspection: undefined,
  baseStylesError: "",
  baseRevision: 0,
  baseFilterOpen: false,
  market: FALLBACK_MARKET_SNAPSHOT,
  marketLoading: false,
  marketError: "",
  leagueCatalog: null,
  leagueCatalogServer: null,
  catalogViews: {},
  editorSnapshot: null,
  generated: null,
  previewOpen: false,
  previewBusy: false,
  previewError: "",
  saveError: "",
  saveErrorNonce: 0,
  pendingHighValueItems: [],
  editorDialog: null,
  picker: null,
  presetGalleryOpen: false,
  lastRemoved: null,
  activeBase: null,
  baseRules: undefined,
  baseRulesError: "",
  overlayClipboard: null,
  ruleClipboard: {},
  lastRemovedOverlay: null,
  lastRestoredBaseRules: null,
  soundModuleOpen: false,
  schemeSoundNames: [],
  storedSoundMeta: {},
  dirtySoundNames: {},
  baseSoundInspection: undefined,
  baseSoundLoading: false,
  ruleCodeExportOpen: false,
  ruleCodeImportOpen: false,
  manualRuleCode: "",
  soundPackExportOpen: false,
  soundPackImport: null,
  lastImportedRuleIds: null,
  lastRemovedUnifiedEntry: null,
  lastClearedUnifiedEntries: null,
  lastBeforeSoundPack: null,

  loadCatalogView: async (versionOrLeague) => {
    const key = versionOrLeague?.trim() || profileVersionKey(get().profile);
    const cached = get().catalogViews[key];
    if (cached) return cached;
    try {
      const raw = await fetchCatalogBootstrap(key);
      const indexed = indexCatalogBootstrap(raw);
      set((state) => ({
        catalogViews: {
          ...state.catalogViews,
          [key]: indexed,
          [indexed.gameVersion]: indexed,
        },
      }));
      return indexed;
    } catch {
      return undefined;
    }
  },

  refreshEditorSnapshot: async (nextProfile, nextMarket) => {
    const seq = ++snapshotSeq;
    const state = get();
    const profile = nextProfile ?? state.profile;
    const market = nextMarket ?? state.market;
    try {
      const snap = (await fetchEditorSnapshot(profile, market)) as EditorSnapshot;
      if (seq === snapshotSeq) set({ editorSnapshot: snap });
    } catch {
      // 快照计算失败时不覆盖旧视图。
    }
  },

  mutateRuleTarget: async (ruleId, action) => {
    const state = get();
    try {
      const result = await mutateProfileRemote(
        state.profile,
        { kind: "mutateRuleTarget", ruleId, action },
        true,
      );
      set({
        dirty: true,
        profile: result.profile,
        ...(result.snapshot ? { editorSnapshot: result.snapshot as EditorSnapshot } : {}),
      });
    } catch (cause) {
      toast.error(explain(cause));
    }
  },

  selectLeague: (league) => {
    counters.request += 1;
    set((state) => ({
      dirty: true,
      profile: { ...state.profile, league, originalLeague: league },
      market: { ...FALLBACK_MARKET_SNAPSHOT, league },
      marketLoading: false,
      marketError: "",
      generated: null,
      previewBusy: false,
      previewError: "",
    }));
    void get().loadCatalogView(league);
    void get().refreshEditorSnapshot();
  },

  update: (key, value) =>
    set((state) => ({ dirty: true, profile: { ...state.profile, [key]: value } })),

  updateRule: (id, patch) =>
    set((state) => ({
      dirty: true,
      profile: {
        ...state.profile,
        rules: state.profile.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
      },
    })),

  addRule: () => {
    const { profile, lastRemoved } = get();
    // 避开已有规则和「撤销删除」暂存的那一条，免得撤销之后出现重复 id。
    const id = newRuleId([...profile.rules.map((rule) => rule.id), ...(lastRemoved ? [lastRemoved.rule.id] : [])]);
    set((state) => ({
      dirty: true,
      activeRuleId: id,
      activeBase: null,
      profile: {
        ...state.profile,
        rules: [
          ...state.profile.rules,
          {
            id,
            name: i18n.t("editor.state.newRule", { n: state.profile.rules.length + 1 }),
            enabled: true,
            hidden: false,
            target: { itemIds: [], itemEnabled: true },
            effects: {},
          },
        ],
      },
    }));
    return id;
  },

  removeRule: (id) =>
    set((state) => {
      const index = state.profile.rules.findIndex((rule) => rule.id === id);
      if (index < 0) return state;
      const rules = state.profile.rules.filter((rule) => rule.id !== id);
      const customSounds = { ...state.customSounds };
      const sound = customSounds[id];
      delete customSounds[id];
      return {
        dirty: true,
        profile: { ...state.profile, rules },
        customSounds,
        activeRuleId: state.activeRuleId === id ? rules[index]?.id ?? rules[index - 1]?.id : state.activeRuleId,
        lastRemoved: { rule: state.profile.rules[index], index, sound },
      };
    }),

  undoRemoveRule: () =>
    set((state) => {
      const removed = state.lastRemoved;
      if (!removed) return state;
      const rules = [...state.profile.rules];
      rules.splice(Math.min(removed.index, rules.length), 0, removed.rule);
      return {
        dirty: true,
        profile: { ...state.profile, rules },
        customSounds: removed.sound ? { ...state.customSounds, [removed.rule.id]: removed.sound } : state.customSounds,
        activeRuleId: removed.rule.id,
        activeBase: null,
        lastRemoved: null,
      };
    }),

  moveRule: (id, delta) =>
    set((state) => {
      const index = state.profile.rules.findIndex((rule) => rule.id === id);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= state.profile.rules.length) return state;
      const rules = [...state.profile.rules];
      const [rule] = rules.splice(index, 1);
      rules.splice(target, 0, rule);
      return { dirty: true, profile: { ...state.profile, rules } };
    }),

  selectRule: (delta) =>
    set((state) => {
      const index = state.profile.rules.findIndex((rule) => rule.id === state.activeRuleId);
      const next = state.profile.rules[index + delta];
      return next ? { activeRuleId: next.id } : state;
    }),

  setActiveRuleId: (activeRuleId) => set({ activeRuleId, activeBase: null }),

  setActiveBase: (activeBase) => set({ activeBase }),

  selectBaseRule: (delta) =>
    set((state) => {
      if (state.activeBase?.kind !== "rule") return state;
      const next = state.activeBase.index + delta;
      return next >= 0 && next < (state.baseRules?.rules.length ?? 0) ? { activeBase: { kind: "rule", index: next } } : state;
    }),

  loadBaseRules: async () => {
    const base = get().profile.baseFilter;
    const request = ++counters.baseRules;
    set({ baseRules: undefined, baseRulesError: "" });
    if (!base) return;
    try {
      const rules = await local<BaseRules>("base_rules", { base, profile: get().profile });
      if (request !== counters.baseRules) return;
      // 重新读取后原来的序号可能已经不存在。
      const activeBase = get().activeBase;
      set({
        baseRules: rules,
        activeBase: activeBase?.kind === "rule" && !rules.rules[activeBase.index] ? null : activeBase,
      });
    } catch (cause) {
      if (request === counters.baseRules) set({ baseRulesError: explain(cause) || i18n.t("editor.state.baseRulesError") });
    }
  },

  editBaseRule: (index, patch) =>
    set((state) => {
      const rule = state.baseRules?.rules[index];
      const base = state.profile.baseFilter;
      if (!rule || !base || state.profile.editsEnabled === false) return state;
      const overlays = state.profile.overlays;
      // 规则表是读取时的快照，修改按规则原有的条件来找，不靠快照里记的对应关系。
      const key = overlayBlockKey(rule.conditions);
      const existing = overlays.find((overlay) => overlayBlockKey(overlay.conditions) === key);
      const edit: BaseOverlay = {
        id: existing?.id ?? newRuleId(takenIds(state.profile)),
        baseName: existing?.baseName ?? base.name,
        conditions: existing?.conditions ?? [...rule.conditions],
        enabled: existing?.enabled ?? true,
        hidden: existing?.hidden,
        conditionLines: existing?.conditionLines,
        effects: existing?.effects ?? {},
        ...patch,
      };
      // 和基础规则原样相同的项不算修改。
      if (edit.hidden === rule.hidden) delete edit.hidden;
      if (edit.conditionLines && overlayBlockKey(edit.conditionLines) === key) delete edit.conditionLines;
      const changed = edit.hidden !== undefined || edit.conditionLines !== undefined || hasEffects(edit.effects);
      const customSounds = { ...state.customSounds };
      if (existing && !changed) delete customSounds[existing.id];
      return {
        dirty: true,
        customSounds,
        profile: {
          ...state.profile,
          overlays: [...overlays.filter((overlay) => overlay !== existing), ...(changed ? [edit] : [])],
        },
      };
    }),

  updateOverlay: (id, patch) =>
    set((state) => ({
      dirty: true,
      profile: { ...state.profile, overlays: state.profile.overlays.map((overlay) => overlay.id === id ? { ...overlay, ...patch } : overlay) },
    })),

  removeOverlay: (id) =>
    set((state) => {
      const index = state.profile.overlays.findIndex((overlay) => overlay.id === id);
      if (index < 0) return state;
      const customSounds = { ...state.customSounds };
      const sound = customSounds[id];
      delete customSounds[id];
      return {
        dirty: true,
        profile: { ...state.profile, overlays: state.profile.overlays.filter((overlay) => overlay.id !== id) },
        customSounds,
        activeBase: state.activeBase?.kind === "edit" && state.activeBase.id === id ? null : state.activeBase,
        lastRemovedOverlay: { overlay: state.profile.overlays[index], index, sound },
      };
    }),

  undoRemoveOverlay: () =>
    set((state) => {
      const removed = state.lastRemovedOverlay;
      if (!removed) return state;
      const overlays = [...state.profile.overlays];
      overlays.splice(Math.min(removed.index, overlays.length), 0, removed.overlay);
      return {
        dirty: true,
        profile: { ...state.profile, overlays },
        customSounds: removed.sound ? { ...state.customSounds, [removed.overlay.id]: removed.sound } : state.customSounds,
        lastRemovedOverlay: null,
      };
    }),

  setOverlaySound: (id, file) => {
    const state = get();
    const overlay = state.profile.overlays.find((entry) => entry.id === id);
    if (!file || !overlay || state.profile.editsEnabled === false) return;
    const existing = customSoundOptions(
      state.profile.rules,
      state.customSounds,
      state.profile.overlays.filter((entry) => entry.id !== id),
      state.profile.unifiedSounds?.entries,
      state.storedSoundMeta,
    );
    const fileName = customSoundFileName(file, existing);
    const rawPicked = existing.find((option) => option.fileName === fileName)?.file ?? file;
    const picked = rawPicked.name === fileName ? rawPicked : new File([rawPicked], fileName, { type: rawPicked.type });
    const prevVolume = overlay.effects.sound?.type === "custom" ? overlay.effects.sound.volume : undefined;
    set({
      dirty: true,
      customSounds: { ...state.customSounds, [id]: picked, [librarySoundKey(fileName)]: picked },
      dirtySoundNames: { ...state.dirtySoundNames, [fileName]: true },
      profile: {
        ...state.profile,
        overlays: state.profile.overlays.map((entry) =>
          entry.id === id
            ? {
                ...entry,
                effects: {
                  ...entry.effects,
                  sound: { type: "custom", fileName, ...(prevVolume !== undefined ? { volume: prevVolume } : {}) },
                },
              }
            : entry),
      },
    });
  },

  /** 在下拉里选一个方案里已有的自定义音效，给一处修改用，名字和文件都照原样用。 */
  pickOverlaySound: (id, option) =>
    set((state) => {
      const customSounds = { ...state.customSounds };
      if (option.file) {
        customSounds[id] = option.file;
        customSounds[librarySoundKey(option.fileName)] = option.file;
      } else {
        delete customSounds[id];
      }
      return {
        dirty: true,
        customSounds,
        profile: {
          ...state.profile,
          overlays: state.profile.overlays.map((entry) =>
            entry.id === id ? { ...entry, effects: { ...entry.effects, sound: { type: "custom", fileName: option.fileName } } } : entry),
        },
      };
    }),

  copyOverlays: () =>
    set((state) => ({
      overlayClipboard: state.profile.overlays.map((overlay) => ({
        overlay: structuredClone(overlay),
        file: overlay.effects.sound?.type === "custom" ? state.customSounds[overlay.id] : undefined,
      })),
    })),

  pasteOverlays: () => {
    const state = get();
    const clipboard = state.overlayClipboard;
    if (!clipboard?.length || state.profile.editsEnabled === false) return null;
    const overlays = [...state.profile.overlays];
    const customSounds = { ...state.customSounds };
    for (const { overlay, file } of clipboard) {
      const index = overlays.findIndex((entry) => overlayBlockKey(entry.conditions) === overlayBlockKey(overlay.conditions));
      const id = newRuleId([...state.profile.rules.map((rule) => rule.id), ...overlays.map((entry) => entry.id)]);
      if (index >= 0) delete customSounds[overlays[index].id];
      const pasted = { ...structuredClone(overlay), id };
      if (file) {
        // 方案里已经有同名但内容不同的音效时，粘贴来的另起名字，两边的音效互不覆盖。
        const fileName = customSoundFileName(file, customSoundOptions(state.profile.rules, customSounds, overlays.filter((_, at) => at !== index)));
        if (pasted.effects.sound?.type === "custom") pasted.effects.sound.fileName = fileName;
        customSounds[id] = file;
      }
      if (index >= 0) overlays[index] = pasted;
      else overlays.push(pasted);
    }
    set({ dirty: true, customSounds, profile: { ...state.profile, overlays } });
    const base = state.profile.baseFilter;
    const known = state.baseRules && new Set(state.baseRules.rules.map((rule) => overlayBlockKey(rule.conditions)));
    const invalid = clipboard.filter(({ overlay }) =>
      !base || overlay.baseName !== base.name || Boolean(known && !known.has(overlayBlockKey(overlay.conditions)))).length;
    if (base) void get().loadBaseRules();
    return { pasted: clipboard.length, invalid };
  },

  setEditsEnabled: (enabled) => get().update("editsEnabled", enabled),

  restoreBaseRules: () => {
    const state = get();
    const overlays = state.profile.overlays;
    if (!overlays.length) return 0;
    const customSounds = { ...state.customSounds };
    const sounds: Record<string, File> = {};
    for (const overlay of overlays) {
      const file = customSounds[overlay.id];
      if (file) sounds[overlay.id] = file;
      delete customSounds[overlay.id];
    }
    set({
      dirty: true,
      customSounds,
      profile: { ...state.profile, overlays: [] },
      // 选中的失效修改已经不在了。
      activeBase: state.activeBase?.kind === "edit" ? null : state.activeBase,
      lastRestoredBaseRules: { overlays, sounds },
      lastRemovedOverlay: null,
    });
    return overlays.length;
  },

  undoRestoreBaseRules: () => {
    const state = get();
    const restored = state.lastRestoredBaseRules;
    if (!restored) return;
    // 还原之后又给同一条规则建了修改的，保留新的。
    const current = state.profile.overlays;
    const overlays = restored.overlays.filter((overlay) => !current.some((entry) => overlayBlockKey(entry.conditions) === overlayBlockKey(overlay.conditions)));
    const customSounds = { ...state.customSounds };
    for (const overlay of overlays) {
      const file = restored.sounds[overlay.id];
      if (file) customSounds[overlay.id] = file;
    }
    set({
      dirty: true,
      profile: { ...state.profile, overlays: [...current, ...overlays] },
      customSounds,
      lastRestoredBaseRules: null,
    });
  },

  toggleSkipped: ({ ids, checked }) =>
    set((state) => {
      const next = new Set(state.profile.skippedItemIds);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return { dirty: true, profile: { ...state.profile, skippedItemIds: [...next] } };
    }),

  clearSkipped: () => get().update("skippedItemIds", []),

  setRuleAppearance: (id, appearance) =>
    set((state) => {
      const index = state.profile.rules.findIndex((rule) => rule.id === id);
      if (index < 0) return state;
      const rule = state.profile.rules[index];
      const fixed = "effects" in appearance ? appearance : undefined;
      const itemId = "itemId" in appearance ? appearance.itemId : undefined;
      if (itemId && itemId === rule.baselineEffectItemId) return state;
      const customSounds = { ...state.customSounds };
      if (fixed?.file && fixed.effects.sound?.type === "custom") {
        customSounds[id] = fixed.file;
        customSounds[librarySoundKey(fixed.effects.sound.fileName)] = fixed.file;
      } else {
        delete customSounds[id];
      }
      const rules = [...state.profile.rules];
      rules[index] = {
        ...rule,
        baselineEffectItemId: itemId,
        // 规则 ID 隐式跟随的四个价格档，显式固定后记下 false，读取时保留自己的样式。
        followBaseline: fixed && legacyEffectItemId(id) ? false : undefined,
        effectPresetId: fixed?.presetId,
        effects: fixed?.effects ?? {},
      };
      return { dirty: true, customSounds, profile: { ...state.profile, rules } };
    }),

  setRuleSound: (id, file) => {
    const state = get();
    const rule = state.profile.rules.find((entry) => entry.id === id);
    if (!file || !rule || ruleEffectsPending(rule, state)) return;
    const effects = shownRuleEffects(rule, state.baseInspection);
    // 和方案里别的规则、修改或音效库已经在用的音效同名时：内容相同就共用那一份，内容不同就另起一个名字，两边的音效互不覆盖。
    const existing = customSoundOptions(
      state.profile.rules.filter((entry) => entry.id !== id),
      state.customSounds,
      state.profile.overlays,
      state.profile.unifiedSounds?.entries,
      state.storedSoundMeta,
    );
    const fileName = customSoundFileName(file, existing);
    const rawPicked = existing.find((option) => option.fileName === fileName)?.file ?? file;
    const picked = rawPicked.name === fileName ? rawPicked : new File([rawPicked], fileName, { type: rawPicked.type });
    set((prev) => ({ dirtySoundNames: { ...prev.dirtySoundNames, [fileName]: true } }));
    state.setRuleAppearance(id, { effects: { ...effects, sound: { type: "custom", fileName } }, file: picked });
  },

  /** 在下拉里选一个方案里已有的自定义音效，名字和文件都照原样用。 */
  pickRuleSound: (id, option) => {
    const state = get();
    const rule = state.profile.rules.find((entry) => entry.id === id);
    if (!rule || ruleEffectsPending(rule, state)) return;
    const effects = shownRuleEffects(rule, state.baseInspection);
    state.setRuleAppearance(id, { effects: { ...effects, sound: { type: "custom", fileName: option.fileName } }, file: option.file });
  },

  copyRuleModule: (id, module) =>
    set((state) => {
      const rule = state.profile.rules.find((entry) => entry.id === id);
      if (!rule) return state;
      if (module === "effects") {
        const effects = shownRuleEffects(rule, state.baseInspection);
        return {
          ruleClipboard: {
            ...state.ruleClipboard,
            effects: { effects: structuredClone(effects), file: effects.sound?.type === "custom" ? state.customSounds[id] : undefined },
          },
        };
      }
      return { ruleClipboard: { ...state.ruleClipboard, [module]: copyRuleModule(rule, module) } };
    }),

  pasteRuleModule: (id, module) => {
    const state = get();
    const rule = state.profile.rules.find((entry) => entry.id === id);
    if (!rule) return false;
    if (module === "effects") {
      const copied = state.ruleClipboard.effects;
      if (!copied) return false;
      state.setRuleAppearance(id, { effects: structuredClone(copied.effects), file: copied.file });
      return true;
    }
    const copied = state.ruleClipboard[module];
    if (!copied) return false;
    state.updateRule(id, { target: pasteRuleModule(rule, module, copied).target });
    return true;
  },

  copyRule: (id) =>
    set((state) => {
      const rule = state.profile.rules.find((entry) => entry.id === id);
      if (!rule) return state;
      return {
        ruleClipboard: {
          ...state.ruleClipboard,
          rule: {
            rule: structuredClone(rule),
            file: resolveCustomSoundFile(state.customSounds, id, rule.effects.sound),
          },
        },
      };
    }),

  pasteRule: () => {
    const state = get();
    const copied = state.ruleClipboard.rule;
    if (!copied) return null;
    // 避开已有规则和「撤销删除」暂存的那一条，免得撤销之后出现重复 id。
    const id = newRuleId([...takenIds(state.profile), ...(state.lastRemoved ? [state.lastRemoved.rule.id] : [])]);
    const name = copiedRuleName(copied.rule.name, state.profile.rules.map((rule) => rule.name), state.uiLocale);
    const pasted: FilterRule = { ...structuredClone(copied.rule), id, name };
    const customSounds = { ...state.customSounds };
    if (copied.file && pasted.effects.sound?.type === "custom") customSounds[id] = copied.file;
    const rules = [...state.profile.rules];
    // 排在当前规则后面；选中的是基础规则时加在列表末尾。
    const current = state.activeBase ? undefined : rules.find((rule) => rule.id === state.activeRuleId) ?? rules[0];
    rules.splice(current ? rules.indexOf(current) + 1 : rules.length, 0, pasted);
    set({ dirty: true, activeRuleId: id, activeBase: null, customSounds, profile: { ...state.profile, rules } });
    return pasted;
  },

  setBaseFilter: (base) => {
    counters.baseFilterChanged = true;
    counters.inspection += 1;
    baseSoundsRequest += 1;
    set((state) => ({
      dirty: true,
      baseInspection: undefined,
      baseStylesError: "",
      baseRules: undefined,
      baseRulesError: "",
      baseSoundInspection: undefined,
      baseSoundLoading: false,
      baseRevision: state.baseRevision + 1,
      activeBase: null,
      profile: { ...state.profile, baseFilter: base, baseFilterHint: undefined },
    }));
  },

  setBaseFilterOpen: (baseFilterOpen) => set({ baseFilterOpen }),

  loadBaseInspection: async () => {
    const { view, profile: { baseFilter: base } } = get();
    const request = ++counters.inspection;
    set({ baseInspection: undefined, baseStylesError: "" });
    if (view !== "editor" || !base) return;
    try {
      const inspection = await local<BaseInspection>("base_styles", { base });
      if (request === counters.inspection) set({ baseInspection: inspection });
    } catch (cause) {
      if (request === counters.inspection) set({ baseStylesError: explain(cause) || i18n.t("editor.state.baseStylesError") });
    }
  },

  loadCatalog: async (server) => {
    const request = ++counters.catalog;
    try {
      const catalog = await local<LeagueCatalog>("local_catalog", { server });
      if (request === counters.catalog) set({ leagueCatalog: catalog, leagueCatalogServer: server });
    } catch {
      // 读取失败时保留现有赛季列表。
    }
  },

  loadMarket: async (server, league) => {
    const request = ++counters.market;
    try {
      const cached = await local<MarketSnapshot | null>("local_market", { league, server });
      if (request === counters.market) {
        const nextMarket = cached ?? { ...FALLBACK_MARKET_SNAPSHOT, league };
        set({ market: nextMarket });
        void get().refreshEditorSnapshot(undefined, nextMarket);
      }
    } catch {
      // 没有缓存行情时沿用当前数据。
    }
  },

  refreshMarket: async () => {
    const { profile } = get();
    const server = profile.server ?? "international";
    set({ marketLoading: true, marketError: "" });
    try {
      await local("refresh_market", { server, league: profile.league || null });
    } catch (cause) {
      set({ marketError: explain(cause) });
    } finally {
      set({ marketLoading: false });
    }
  },

  openDraft: async (scheme, target) => {
    set({ schemeBusy: true });
    const draft = scheme ? await readableProfile(scheme.profile) : undefined;
    const soundFiles: Record<string, File> = {};
    const storedSoundMeta: Record<string, { size: number; missing?: boolean }> = {};
    const missing = new Set<string>();
    if (scheme && draft) {
      if (scheme.soundMeta) {
        // 桌面后端已提供轻量音频元数据：零二进制 IPC 瞬时打开方案，试听时再按需懒加载音频。
        Object.assign(storedSoundMeta, scheme.soundMeta);
        const checkReferenced = (sound: PresetSound | undefined) => {
          if (sound?.type !== "custom") return;
          const meta = storedSoundMeta[sound.fileName];
          if (!meta || meta.missing) missing.add(sound.fileName);
        };
        for (const rule of draft.rules) checkReferenced(rule.baselineEffectItemId ? undefined : rule.effects.sound);
        for (const overlay of draft.overlays) checkReferenced(overlay.effects.sound);
        for (const entry of draft.unifiedSounds?.entries ?? []) checkReferenced(entry.muted ? undefined : entry.sound);
      } else {
        const reads = new Map<string, Promise<File>>();
        const getFile = (fileName: string) => {
          let task = reads.get(fileName);
          if (!task) {
            task = readSound(fileName, scheme.id);
            reads.set(fileName, task);
          }
          return task;
        };
        const readReferenced = async (id: string, sound: PresetSound | undefined) => {
          if (sound?.type !== "custom") return;
          try {
            const file = await getFile(sound.fileName);
            soundFiles[id] = file;
            soundFiles[librarySoundKey(sound.fileName)] = file;
            storedSoundMeta[sound.fileName] = { size: file.size, missing: false };
          } catch {
            missing.add(sound.fileName);
          }
        };
        const readLibraryOnly = async (fileName: string) => {
          try {
            const file = await getFile(fileName);
            soundFiles[librarySoundKey(fileName)] = file;
            storedSoundMeta[fileName] = { size: file.size, missing: false };
          } catch {
            // 未分配给任何规则的音效库文件缺失时不阻断方案打开。
          }
        };
        await Promise.all([
          ...draft.rules.map((rule) => readReferenced(rule.id, rule.baselineEffectItemId ? undefined : rule.effects.sound)),
          ...draft.overlays.map((overlay) => readReferenced(overlay.id, overlay.effects.sound)),
          ...(draft.unifiedSounds?.entries ?? []).map((entry) => readReferenced(entry.id, entry.muted ? undefined : entry.sound)),
          ...(scheme.soundNames ?? []).map((fileName) => readLibraryOnly(fileName)),
        ]);
      }
    }
    counters.request += 1;
    counters.inspection += 1;
    baseSoundsRequest += 1;
    counters.baseFilterChanged = false;
    const catalog = await local<LeagueCatalog>("local_catalog", { server: target }).catch(() => null);
    const league = catalog?.defaultLeague ?? (target === "international" ? "Standard" : "");
    const initialProfile = draft
      ? { ...draft, server: target }
      : await fetchDefaultProfile(target, league).catch(() => ({
          ...EMPTY_EDITOR_PROFILE,
          server: target,
          league,
          originalLeague: league,
        }));
    void get().loadCatalogView(profileVersionKey(initialProfile));
    void get().refreshEditorSnapshot(initialProfile);
    set({
      baseInspection: undefined,
      baseStylesError: "",
      baseSoundInspection: undefined,
      baseSoundLoading: false,
      schemeId: scheme?.id ?? null,
      schemeName: scheme?.name ?? "",
      schemeDescription: scheme?.description ?? "",
      schemeStatus: hasSyncFailure(scheme) ? scheme?.status ?? "" : "",
      schemeSoundNames: scheme?.soundNames ? [...scheme.soundNames] : [],
      storedSoundMeta,
      dirtySoundNames: {},
      leagueCatalog: catalog,
      leagueCatalogServer: catalog ? target : null,
      profile: initialProfile,
      customSounds: soundFiles,
      activeRuleId: undefined,
      activeBase: null,
      lastRemoved: null,
      lastRemovedOverlay: null,
      lastRestoredBaseRules: null,
      lastImportedRuleIds: null,
      lastRemovedUnifiedEntry: null,
      lastClearedUnifiedEntries: null,
      lastBeforeSoundPack: null,
      baseRules: undefined,
      baseRulesError: "",
      baseFilterOpen: false,
      soundModuleOpen: false,
      ruleCodeExportOpen: false,
      ruleCodeImportOpen: false,
      manualRuleCode: "",
      soundPackExportOpen: false,
      soundPackImport: null,
      generated: null,
      previewOpen: false,
      previewBusy: false,
      previewError: "",
      marketLoading: false,
      marketError: "",
      editorDialog: null,
      picker: null,
      presetGalleryOpen: false,
      saveError: missing.size ? i18n.t("editor.state.missingSounds", { names: [...missing].join(i18n.t("editor.state.listSeparator")) }) : "",
      pendingHighValueItems: [],
      dirty: false,
      view: "editor",
      schemeBusy: false,
    });
  },

  saveScheme: async (name, description, options) => {
    const { profile, customSounds, schemeId, schemeSoundNames, dirtySoundNames } = get();
    set({ schemeBusy: true, saveError: "" });
    let saved: SavedScheme;
    try {
      const uploads: Record<string, string> = {};
      const retainSet = new Set<string>(schemeSoundNames);
      let bytes = 0;
      const shouldUpload = (fileName: string) => !schemeId || Boolean(dirtySoundNames[fileName]);
      const addUpload = async (fileName: string, file: File | undefined) => {
        retainSet.add(fileName);
        if (!file || !shouldUpload(fileName) || Object.prototype.hasOwnProperty.call(uploads, fileName)) return;
        bytes += file.size;
        if (bytes > 32 * 1024 * 1024) throw new Error(i18n.t("editor.state.soundTooBig"));
        uploads[fileName] = await fileToBase64(file);
      };
      for (const { id, sound } of [
        ...profile.rules.filter((rule) => !rule.baselineEffectItemId).map((rule) => ({ id: rule.id, sound: rule.effects.sound })),
        ...profile.overlays.map((overlay) => ({ id: overlay.id, sound: overlay.effects.sound })),
        ...(profile.unifiedSounds?.entries ?? []).filter((entry) => !entry.muted).map((entry) => ({ id: entry.id, sound: entry.sound })),
      ]) {
        if (sound?.type !== "custom") continue;
        await addUpload(sound.fileName, resolveCustomSoundFile(customSounds, id, sound));
      }
      for (const [key, file] of Object.entries(customSounds)) {
        if (!isLibrarySoundKey(key) || !file) continue;
        await addUpload(librarySoundName(key), file);
      }
      saved = await local<SavedScheme>("scheme_save", {
        edit: {
          id: schemeId,
          name,
          description,
          profile,
          sounds: uploads,
          retainSounds: [...retainSet],
          baseFilterChanged: counters.baseFilterChanged,
          confirmHighValueHide: options?.confirmHighValueHide ?? false,
        },
      });
    } catch (cause) {
      throw explain(cause);
    } finally {
      set({ schemeBusy: false });
    }
    if (saved.needsConfirm) {
      set({
        pendingHighValueItems: saved.hiddenHighValueItems ?? [],
        editorDialog: "confirmHighValueHide",
      });
      return;
    }
    // 已安装的方案保存后马上重新生成。没能重新生成时留在编辑器内提示具体原因，避免误以为游戏内已生效。
    if (saved.error) {
      set((state) => ({
        dirty: false,
        editorDialog: null,
        schemeStatus: saved.error ?? "",
        saveError: saved.error ?? "",
        saveErrorNonce: state.saveErrorNonce + 1,
        pendingHighValueItems: [],
      }));
      void get().reloadLibrary();
      toast.error(i18n.t("editor.state.savedNotSynced", { name }));
      return;
    }
    get().leaveEditor();
    toast.success(saved.regenerated ? i18n.t("editor.state.savedSynced", { name }) : i18n.t("editor.state.saved", { name }));
  },

  requestSave: async () => {
    const { schemeId, schemeName, schemeDescription, schemeBusy } = get();
    set({ saveError: "" });
    if (schemeBusy) return;
    if (schemeId) {
      void get().saveScheme(schemeName, schemeDescription, { confirmHighValueHide: false }).catch((cause) =>
        set((state) => ({ saveError: explain(cause), saveErrorNonce: state.saveErrorNonce + 1 })),
      );
    } else {
      set({ editorDialog: "saveName" });
    }
  },

  confirmSaveWithHiddenHighValue: () => {
    const { schemeId, schemeName, schemeDescription } = get();
    set({ editorDialog: null, pendingHighValueItems: [] });
    if (schemeId) {
      void get().saveScheme(schemeName, schemeDescription, { confirmHighValueHide: true }).catch((cause) =>
        set((state) => ({ saveError: explain(cause), saveErrorNonce: state.saveErrorNonce + 1 })),
      );
    } else {
      set({ editorDialog: "saveName" });
    }
  },

  generate: async () => {
    const version = counters.request;
    const league = get().profile.league;
    set({ previewOpen: true, generated: null, previewBusy: true, previewError: "" });
    try {
      const payload = await local<Generated>("preview", { profile: get().profile });
      if (version !== counters.request) return;
      if (payload.market?.league !== league) throw new Error(i18n.t("editor.state.marketMismatch"));
      set({ generated: payload });
    } catch (cause) {
      if (version === counters.request) set({ previewError: explain(cause) });
    } finally {
      if (version === counters.request) set({ previewBusy: false });
    }
  },

  closePreview: () => {
    counters.request += 1;
    set({ previewOpen: false, previewBusy: false });
  },

  leaveEditor: () => {
    counters.request += 1;
    baseSoundsRequest += 1;
    set({
      previewOpen: false,
      previewBusy: false,
      dirty: false,
      schemeStatus: "",
      saveError: "",
      pendingHighValueItems: [],
      activeBase: null,
      editorDialog: null,
      picker: null,
      presetGalleryOpen: false,
      ruleCodeExportOpen: false,
      ruleCodeImportOpen: false,
      manualRuleCode: "",
      soundPackExportOpen: false,
      soundPackImport: null,
      view: "manager",
    });
  },

  setEditorDialog: (editorDialog) => set({ editorDialog }),
  setSaveError: (saveError) => set({ saveError }),
  openPicker: (target) => set({ picker: target }),
  closePicker: () => set({ picker: null }),
  setPresetGalleryOpen: (presetGalleryOpen) => set({ presetGalleryOpen }),

  setSoundModuleOpen: (soundModuleOpen) => set({ soundModuleOpen }),

  loadBaseSoundInspection: async () => {
    const { profile } = get();
    const base = profile.baseFilter;
    const request = ++baseSoundsRequest;
    if (!base) {
      set({ baseSoundInspection: undefined, baseSoundLoading: false });
      return;
    }
    set({ baseSoundLoading: true });
    try {
      const inspection = await inspectBaseSounds(base, profile.league || undefined);
      if (request === baseSoundsRequest) set({ baseSoundInspection: inspection, baseSoundLoading: false });
    } catch {
      if (request === baseSoundsRequest) set({ baseSoundInspection: { files: [], totalBytes: 0, currencyMappings: [] }, baseSoundLoading: false });
    }
  },

  setUnifiedSoundsEnabled: (enabled) =>
    set((state) => ({
      dirty: true,
      profile: {
        ...state.profile,
        unifiedSounds: {
          enabled,
          entries: state.profile.unifiedSounds?.entries ?? [],
        },
      },
    })),

  addPopularUnifiedSounds: () => {
    const state = get();
    const catalog = state.catalogViews[profileVersionKey(state.profile)];
    const current = state.profile.unifiedSounds?.entries ?? [];
    const assigned = new Set(current.flatMap((entry) => entry.itemIds));
    const reserved = new Set([
      ...takenIds(state.profile),
      ...(state.lastRemoved ? [state.lastRemoved.rule.id] : []),
      ...(state.lastRemovedUnifiedEntry ? [state.lastRemovedUnifiedEntry.entry.id] : []),
    ]);
    const added: UnifiedSoundEntry[] = [];
    for (const preset of POPULAR_CURRENCY_PRESETS) {
      if ((catalog && !catalog.itemsById.has(preset.itemId)) || assigned.has(preset.itemId)) continue;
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
    if (!added.length) return 0;
    set({
      dirty: true,
      soundModuleOpen: true,
      profile: {
        ...state.profile,
        unifiedSounds: {
          enabled: true,
          entries: [...current, ...added],
        },
      },
    });
    return added.length;
  },

  addUnifiedSoundItems: (itemIds, grouped) => {
    const state = get();
    const catalog = state.catalogViews[profileVersionKey(state.profile)];
    const validIds = [...new Set(itemIds)].filter((id) => !catalog || catalog.itemsById.has(id));
    if (!validIds.length) return 0;
    const current = state.profile.unifiedSounds?.entries ?? [];
    const assigned = new Set(current.flatMap((entry) => entry.itemIds));
    const freshIds = validIds.filter((id) => !assigned.has(id));
    if (!freshIds.length) return 0;
    const reserved = new Set([
      ...takenIds(state.profile),
      ...(state.lastRemoved ? [state.lastRemoved.rule.id] : []),
      ...(state.lastRemovedUnifiedEntry ? [state.lastRemovedUnifiedEntry.entry.id] : []),
    ]);
    const presetByItem = new Map(POPULAR_CURRENCY_PRESETS.map((preset) => [preset.itemId, preset]));
    const added: UnifiedSoundEntry[] = [];
    if (grouped && freshIds.length > 1) {
      const id = newRuleId([...reserved]);
      reserved.add(id);
      const preset = presetByItem.get(freshIds[0]);
      added.push({
        id,
        enabled: true,
        itemIds: freshIds,
        sound: { type: "builtin", id: preset?.builtinId ?? 1, volume: preset?.volume ?? 300 },
      });
    } else {
      for (const itemId of freshIds) {
        const id = newRuleId([...reserved]);
        reserved.add(id);
        const preset = presetByItem.get(itemId);
        added.push({
          id,
          enabled: true,
          itemIds: [itemId],
          sound: { type: "builtin", id: preset?.builtinId ?? 1, volume: preset?.volume ?? 300 },
        });
      }
    }
    set({
      dirty: true,
      soundModuleOpen: true,
      profile: {
        ...state.profile,
        unifiedSounds: {
          enabled: state.profile.unifiedSounds ? state.profile.unifiedSounds.enabled || current.length === 0 : true,
          entries: [...current, ...added],
        },
      },
    });
    return added.length;
  },

  setUnifiedSoundEntryItems: (id, itemIds) =>
    set((state) => {
      const catalog = state.catalogViews[profileVersionKey(state.profile)];
      const nextIds = [...new Set(itemIds)].filter((itemId) => !catalog || catalog.itemsById.has(itemId));
      if (!nextIds.length || !state.profile.unifiedSounds) return state;
      const nextSet = new Set(nextIds);
      const entries = state.profile.unifiedSounds.entries.flatMap((entry) => {
        if (entry.id === id) return [{ ...entry, itemIds: nextIds }];
        const remaining = entry.itemIds.filter((itemId) => !nextSet.has(itemId));
        return remaining.length ? [{ ...entry, itemIds: remaining }] : [];
      });
      return {
        dirty: true,
        profile: {
          ...state.profile,
          unifiedSounds: { ...state.profile.unifiedSounds, entries },
        },
      };
    }),

  updateUnifiedSoundEntry: (id, patch) =>
    set((state) => {
      if (!state.profile.unifiedSounds) return state;
      const customSounds = { ...state.customSounds };
      const entries = state.profile.unifiedSounds.entries.map((entry) => {
        if (entry.id !== id) return entry;
        const next: UnifiedSoundEntry = { ...entry, ...patch };
        if (next.muted) {
          delete next.sound;
          delete customSounds[id];
        } else {
          delete next.muted;
          if (!next.sound) next.sound = { type: "builtin", id: 1, volume: 300 };
          if (next.sound.type !== "custom") delete customSounds[id];
          else if (!customSounds[id] && customSounds[librarySoundKey(next.sound.fileName)]) {
            customSounds[id] = customSounds[librarySoundKey(next.sound.fileName)];
          }
        }
        return next;
      });
      return {
        dirty: true,
        customSounds,
        profile: {
          ...state.profile,
          unifiedSounds: { ...state.profile.unifiedSounds, entries },
        },
      };
    }),

  setUnifiedEntryCustomFile: (id, file) => {
    const state = get();
    const entry = state.profile.unifiedSounds?.entries.find((item) => item.id === id);
    if (!file || !entry || !state.profile.unifiedSounds) return;
    const existing = customSoundOptions(
      state.profile.rules,
      state.customSounds,
      state.profile.overlays,
      state.profile.unifiedSounds.entries.filter((item) => item.id !== id),
      state.storedSoundMeta,
    );
    const fileName = customSoundFileName(file, existing);
    const rawPicked = existing.find((option) => option.fileName === fileName)?.file ?? file;
    const picked = rawPicked.name === fileName ? rawPicked : new File([rawPicked], fileName, { type: rawPicked.type });
    const prevVolume =
      entry.sound && (entry.sound.type === "custom" || entry.sound.type === "builtin" || entry.sound.type === "baseline")
        ? entry.sound.volume
        : undefined;
    set({
      dirty: true,
      customSounds: { ...state.customSounds, [id]: picked, [librarySoundKey(fileName)]: picked },
      dirtySoundNames: { ...state.dirtySoundNames, [fileName]: true },
      profile: {
        ...state.profile,
        unifiedSounds: {
          ...state.profile.unifiedSounds,
          entries: state.profile.unifiedSounds.entries.map((item) =>
            item.id === id
              ? {
                  ...item,
                  muted: undefined,
                  sound: {
                    type: "custom",
                    fileName,
                    ...(prevVolume !== undefined && prevVolume !== 300 ? { volume: prevVolume } : {}),
                  },
                }
              : item),
        },
      },
    });
  },

  pickUnifiedEntryExistingSound: (id, option) =>
    set((state) => {
      if (!state.profile.unifiedSounds) return state;
      const entry = state.profile.unifiedSounds.entries.find((item) => item.id === id);
      if (!entry) return state;
      const prevVolume =
        entry.sound && (entry.sound.type === "custom" || entry.sound.type === "builtin" || entry.sound.type === "baseline")
          ? entry.sound.volume
          : undefined;
      const customSounds = { ...state.customSounds };
      if (option.file) {
        customSounds[id] = option.file;
        customSounds[librarySoundKey(option.fileName)] = option.file;
      } else {
        delete customSounds[id];
      }
      return {
        dirty: true,
        customSounds,
        profile: {
          ...state.profile,
          unifiedSounds: {
            ...state.profile.unifiedSounds,
            entries: state.profile.unifiedSounds.entries.map((item) =>
              item.id === id
                ? {
                    ...item,
                    muted: undefined,
                    sound: {
                      type: "custom",
                      fileName: option.fileName,
                      ...(prevVolume !== undefined && prevVolume !== 300 ? { volume: prevVolume } : {}),
                    },
                  }
                : item),
          },
        },
      };
    }),

  removeUnifiedSoundEntry: (id) =>
    set((state) => {
      const entries = state.profile.unifiedSounds?.entries ?? [];
      const index = entries.findIndex((entry) => entry.id === id);
      if (index < 0 || !state.profile.unifiedSounds) return state;
      const customSounds = { ...state.customSounds };
      const sound = customSounds[id];
      delete customSounds[id];
      const nextEntries = entries.filter((entry) => entry.id !== id);
      return {
        dirty: true,
        customSounds,
        lastRemovedUnifiedEntry: { entry: entries[index], index, sound },
        profile: {
          ...state.profile,
          unifiedSounds: { ...state.profile.unifiedSounds, entries: nextEntries },
        },
      };
    }),

  undoRemoveUnifiedSoundEntry: () =>
    set((state) => {
      const removed = state.lastRemovedUnifiedEntry;
      if (!removed) return state;
      const entries = [...(state.profile.unifiedSounds?.entries ?? [])];
      entries.splice(Math.min(removed.index, entries.length), 0, removed.entry);
      return {
        dirty: true,
        customSounds: removed.sound ? { ...state.customSounds, [removed.entry.id]: removed.sound } : state.customSounds,
        lastRemovedUnifiedEntry: null,
        profile: {
          ...state.profile,
          unifiedSounds: {
            enabled: state.profile.unifiedSounds?.enabled ?? true,
            entries,
          },
        },
      };
    }),

  clearUnifiedSoundEntries: () => {
    const state = get();
    const entries = state.profile.unifiedSounds?.entries ?? [];
    if (!entries.length || !state.profile.unifiedSounds) return 0;
    const customSounds = { ...state.customSounds };
    const sounds: Record<string, File> = {};
    for (const entry of entries) {
      if (customSounds[entry.id]) sounds[entry.id] = customSounds[entry.id];
      delete customSounds[entry.id];
    }
    set({
      dirty: true,
      customSounds,
      lastClearedUnifiedEntries: { entries, sounds },
      lastRemovedUnifiedEntry: null,
      profile: {
        ...state.profile,
        unifiedSounds: { ...state.profile.unifiedSounds, entries: [] },
      },
    });
    return entries.length;
  },

  undoClearUnifiedSoundEntries: () =>
    set((state) => {
      const cleared = state.lastClearedUnifiedEntries;
      if (!cleared) return state;
      const current = state.profile.unifiedSounds?.entries ?? [];
      const currentItems = new Set(current.flatMap((entry) => entry.itemIds));
      const restored = cleared.entries
        .map((entry) => ({ ...entry, itemIds: entry.itemIds.filter((id) => !currentItems.has(id)) }))
        .filter((entry) => entry.itemIds.length > 0);
      const customSounds = { ...state.customSounds };
      for (const entry of restored) {
        if (cleared.sounds[entry.id]) customSounds[entry.id] = cleared.sounds[entry.id];
      }
      return {
        dirty: true,
        customSounds,
        lastClearedUnifiedEntries: null,
        profile: {
          ...state.profile,
          unifiedSounds: {
            enabled: state.profile.unifiedSounds?.enabled ?? true,
            entries: [...current, ...restored],
          },
        },
      };
    }),

  copySingleRuleCode: async (ruleId) => {
    const state = get();
    const rule = state.profile.rules.find((entry) => entry.id === ruleId);
    if (!rule) return;
    try {
      const code = await encodeRuleCode([rule], state.profile.league || undefined, state.schemeId);
      const hasCustom = !rule.baselineEffectItemId && rule.effects.sound?.type === "custom";
      try {
        await navigator.clipboard.writeText(code);
        toast.success(
          i18n.t(hasCustom ? "editor.ruleCode.copiedSingleCustom" : "editor.ruleCode.copiedSingle", {
            name: rule.name || i18n.t("editor.ruleList.namePlaceholder"),
          }),
        );
      } catch {
        set({ manualRuleCode: code });
      }
    } catch (cause) {
      toast.error(explain(cause));
    }
  },

  setManualRuleCode: (manualRuleCode) => set({ manualRuleCode }),
  setRuleCodeExportOpen: (ruleCodeExportOpen) => set({ ruleCodeExportOpen }),
  setRuleCodeImportOpen: (ruleCodeImportOpen) => set({ ruleCodeImportOpen }),

  importParsedRules: async (items, options) => {
    if (!items.length) return 0;
    const state = get();
    const customSounds = { ...state.customSounds };
    const dirtySoundNames = { ...state.dirtySoundNames };
    const stagedCache = new Map<string, File>();
    const reserved = new Set([
      ...takenIds(state.profile),
      ...(state.lastRemoved ? [state.lastRemoved.rule.id] : []),
    ]);
    const existingNames = state.profile.rules.map((rule) => rule.name);
    const imported: FilterRule[] = [];

    for (const item of items) {
      const id = newRuleId([...reserved]);
      reserved.add(id);
      const name = copiedRuleName(item.rule.name, existingNames, state.uiLocale);
      existingNames.push(name);
      const nextRule: FilterRule = { ...structuredClone(item.rule), id, name };

      if (item.matchedSoundInStore) {
        const { fileName, sha256 } = item.matchedSoundInStore;
        let file: File | undefined = customSounds[librarySoundKey(fileName)] ?? stagedCache.get(sha256);
        if (!file) {
          try {
            file = await readStagedSound(sha256, fileName);
            stagedCache.set(sha256, file);
          } catch {
            file = undefined;
          }
        }
        if (file) {
          customSounds[id] = file;
          customSounds[librarySoundKey(fileName)] = file;
          dirtySoundNames[fileName] = true;
        }
      } else if (!nextRule.baselineEffectItemId && nextRule.effects.sound?.type === "custom") {
        const fileName = nextRule.effects.sound.fileName;
        const localFile = customSounds[librarySoundKey(fileName)];
        if (localFile) {
          customSounds[id] = localFile;
        } else if (item.missingSound && options.missingMode === "fallback") {
          nextRule.effects = { ...nextRule.effects, sound: { ...item.missingSound.fallback } };
        }
      }
      imported.push(nextRule);
    }

    const rules = [...state.profile.rules];
    const current =
      options.position === "afterCurrent" && !state.activeBase
        ? rules.find((rule) => rule.id === state.activeRuleId) ?? rules[0]
        : undefined;
    const insertAt = current ? rules.indexOf(current) + 1 : rules.length;
    rules.splice(insertAt, 0, ...imported);

    set({
      dirty: true,
      customSounds,
      dirtySoundNames,
      activeRuleId: imported[0]?.id ?? state.activeRuleId,
      activeBase: null,
      ruleCodeImportOpen: false,
      lastImportedRuleIds: imported.map((rule) => rule.id),
      profile: { ...state.profile, rules },
    });
    return imported.length;
  },

  undoImportRules: () =>
    set((state) => {
      const ids = state.lastImportedRuleIds;
      if (!ids?.length) return state;
      const idSet = new Set(ids);
      const customSounds = { ...state.customSounds };
      for (const id of ids) delete customSounds[id];
      const rules = state.profile.rules.filter((rule) => !idSet.has(rule.id));
      return {
        dirty: true,
        customSounds,
        activeRuleId: state.activeRuleId && idSet.has(state.activeRuleId) ? rules[0]?.id : state.activeRuleId,
        lastImportedRuleIds: null,
        profile: { ...state.profile, rules },
      };
    }),

  setSoundPackExportOpen: (soundPackExportOpen) => set({ soundPackExportOpen }),

  openSoundPackImport: async () => {
    try {
      const picked = await pickSoundPack();
      if (picked) set({ soundPackImport: picked });
    } catch (cause) {
      toast.error(explain(cause));
    }
  },

  closeSoundPackImport: () => set({ soundPackImport: null }),

  applySoundPackImport: async ({ mode, mergeMode, conflictMode }) => {
    const state = get();
    const picked = state.soundPackImport;
    if (!picked) return { audioCount: 0, mappingCount: 0 };

    const snapshot: SoundPackSnapshot = {
      unifiedSounds: state.profile.unifiedSounds ? structuredClone(state.profile.unifiedSounds) : undefined,
      customSounds: { ...state.customSounds },
      schemeSoundNames: [...state.schemeSoundNames],
    };

    const customSounds = { ...state.customSounds };
    const dirtySoundNames = { ...state.dirtySoundNames };
    const schemeSoundSet = new Set<string>(state.schemeSoundNames);
    const fileNameMap = new Map<string, string>();

    for (const packFile of picked.files) {
      const rawFile = await readStagedSound(packFile.sha256, packFile.fileName);
      const currentOptions = customSoundOptions(
        state.profile.rules,
        customSounds,
        state.profile.overlays,
        state.profile.unifiedSounds?.entries,
        state.storedSoundMeta,
      );
      const clash = currentOptions.find((option) => option.fileName === packFile.fileName);
      let resolvedName = packFile.fileName;
      if (clash && clash.size !== rawFile.size && conflictMode === "rename") {
        resolvedName = customSoundFileName(rawFile, currentOptions);
      }
      const finalFile = rawFile.name === resolvedName ? rawFile : new File([rawFile], resolvedName, { type: rawFile.type });
      fileNameMap.set(packFile.fileName, resolvedName);
      customSounds[librarySoundKey(resolvedName)] = finalFile;
      dirtySoundNames[resolvedName] = true;
      schemeSoundSet.add(resolvedName);

      if (clash && conflictMode === "overwrite" && resolvedName === packFile.fileName) {
        for (const rule of state.profile.rules) {
          if (!rule.baselineEffectItemId && rule.effects.sound?.type === "custom" && rule.effects.sound.fileName === resolvedName) {
            customSounds[rule.id] = finalFile;
          }
        }
        for (const overlay of state.profile.overlays) {
          if (overlay.effects.sound?.type === "custom" && overlay.effects.sound.fileName === resolvedName) {
            customSounds[overlay.id] = finalFile;
          }
        }
        for (const entry of state.profile.unifiedSounds?.entries ?? []) {
          if (!entry.muted && entry.sound?.type === "custom" && entry.sound.fileName === resolvedName) {
            customSounds[entry.id] = finalFile;
          }
        }
      }
    }

    if (mode === "audioOnly" || picked.entries.length === 0) {
      set({
        dirty: true,
        customSounds,
        dirtySoundNames,
        schemeSoundNames: [...schemeSoundSet],
        soundPackImport: null,
        lastBeforeSoundPack: snapshot,
      });
      return { audioCount: picked.files.length, mappingCount: 0 };
    }

    const catalog = state.catalogViews[profileVersionKey(state.profile)];
    const reserved = new Set([
      ...takenIds(state.profile),
      ...(state.lastRemoved ? [state.lastRemoved.rule.id] : []),
    ]);
    const importedEntries: UnifiedSoundEntry[] = [];
    for (const rawEntry of picked.entries) {
      const validIds = [...new Set(rawEntry.itemIds)].filter((id) => !catalog || catalog.itemsById.has(id));
      if (!validIds.length) continue;
      const id = newRuleId([...reserved]);
      reserved.add(id);
      let sound = rawEntry.muted ? undefined : rawEntry.sound ? structuredClone(rawEntry.sound) : { type: "builtin" as const, id: 1, volume: 300 };
      if (sound?.type === "custom") {
        const mappedName = fileNameMap.get(sound.fileName) ?? sound.fileName;
        sound = { ...sound, fileName: mappedName };
        const libFile = customSounds[librarySoundKey(mappedName)];
        if (libFile) customSounds[id] = libFile;
      }
      importedEntries.push({
        id,
        enabled: rawEntry.enabled !== false,
        itemIds: validIds,
        ...(rawEntry.muted ? { muted: true } : { sound }),
      });
    }

    const existingEntries = state.profile.unifiedSounds?.entries ?? [];
    let finalEntries: UnifiedSoundEntry[];
    if (mergeMode === "replace") {
      for (const oldEntry of existingEntries) delete customSounds[oldEntry.id];
      finalEntries = importedEntries;
    } else {
      const importedItemSet = new Set(importedEntries.flatMap((entry) => entry.itemIds));
      const keptExisting: UnifiedSoundEntry[] = [];
      for (const oldEntry of existingEntries) {
        const remaining = oldEntry.itemIds.filter((id) => !importedItemSet.has(id));
        if (remaining.length > 0) {
          keptExisting.push(remaining.length === oldEntry.itemIds.length ? oldEntry : { ...oldEntry, itemIds: remaining });
        } else {
          delete customSounds[oldEntry.id];
        }
      }
      finalEntries = [...keptExisting, ...importedEntries];
    }

    set({
      dirty: true,
      customSounds,
      dirtySoundNames,
      schemeSoundNames: [...schemeSoundSet],
      soundModuleOpen: true,
      soundPackImport: null,
      lastBeforeSoundPack: snapshot,
      profile: {
        ...state.profile,
        unifiedSounds: {
          enabled: true,
          entries: finalEntries,
        },
      },
    });
    return { audioCount: picked.files.length, mappingCount: importedEntries.length };
  },

  undoSoundPackImport: () =>
    set((state) => {
      const prev = state.lastBeforeSoundPack;
      if (!prev) return state;
      return {
        dirty: true,
        customSounds: prev.customSounds,
        schemeSoundNames: prev.schemeSoundNames,
        lastBeforeSoundPack: null,
        profile: {
          ...state.profile,
          unifiedSounds: prev.unifiedSounds,
        },
      };
    }),
});
