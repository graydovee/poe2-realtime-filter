/**
 * 浏览器预览用的数据垫片。
 * 只在开发构建且地址带 ?mock=1 时接入（见 lib/desktop.ts）：界面逻辑走真实的 lib/，
 * Tauri 命令返回内存里的演示数据。生产构建不会包含这个文件。
 */
import { defaultProfile as buildDefaultProfile } from "../../lib/ai-engine";
import { inspectBaseRules } from "../../lib/base-overlays";
import { inspectBaseFilter } from "../../lib/baseline-effects";
import {
  catalogBootstrap,
  editorSnapshot,
  pickerMutateTarget,
  pickerSearch,
  profileMutate,
  regexBootstrap,
  regexMutate,
  validateOverlayCondition,
} from "../../lib/profile-ops";
import { validateProfile } from "../../lib/profile-validation";
import type { AiConfigView, AiSession, AiToolTrace } from "../../lib/ai";
import { groupName } from "../../lib/catalog";
import type {
  BaseSoundInspection,
  ExportSoundPackInput,
  Library,
  PickedSoundPack,
  RuleCodeInspectItem,
  RuleCodeInspection,
} from "../../lib/desktop";
import { DEFAULT_RULES, ITEM_CATALOG } from "../../lib/data";
import { generateFilter } from "../../lib/filter-engine";
import { newRuleId } from "../../lib/rule-id";
import type { SavedConditions, SavedConditionsInput } from "../../lib/saved-conditions";
import { DOWNLOAD_CANCELLED, reportDownloadProgress } from "../state/downloads";
import { useAppStore } from "../state/store";
import { i18n } from "../i18n";
import { isUiLocale, uiLocaleToCatalogLocale } from "../../lib/i18n/locale";
import type {
  BaseFilter,
  BaseOverlay,
  Currency,
  FilterProfile,
  FilterRule,
  GameServer,
  LeagueCatalog,
  MarketSnapshot,
  UnifiedSoundSettings,
} from "../../lib/types";

type Args = Record<string, unknown>;
/** 选择列表比方案里存的来源多一个登记时间，只有方案包导入的副本带。 */
type ScannedFilter = BaseFilter & { registeredAt?: number };

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let mockUpdateReady = false;
function mockUpdateState() {
  const version =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("update")?.trim() : "";
  if (!version) return { phase: "current", currentVersion: "0.7.1" };
  return {
    phase: mockUpdateReady ? "ready" : "available",
    currentVersion: "0.7.1",
    version,
    notes: [
      "- 新增运行时定期自动检查更新与托盘唤醒补检",
      "- 检测到新版本时弹出推荐升级对话框，支持立即升级、下次再说与忽略当前版本",
      "- 修复多传奇基底过滤语法与方案包导入问题",
    ].join("\n"),
  };
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const LEAGUE: LeagueCatalog = {
  leagues: [
    { id: "Conquerors of Wraeclast", label: "Conquerors of Wraeclast", hardcore: false, permanent: false },
    { id: "HC Conquerors of Wraeclast", label: "HC Conquerors of Wraeclast", hardcore: true, permanent: false },
    { id: "Standard", label: "Standard", hardcore: false, permanent: true },
    { id: "Hardcore", label: "Hardcore", hardcore: true, permanent: true },
  ],
  defaultLeague: "Conquerors of Wraeclast",
  capturedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};

/** 腾讯服的赛季目录照 poecurrency.top 的写法，赛季 ID 沿用接口原值。 */
const TENCENT_LEAGUE: LeagueCatalog = {
  leagues: [
    { id: "1.0.0", label: "1.0.0", hardcore: false, permanent: false },
    { id: "0.5.5", label: "0.5.5", hardcore: false, permanent: false },
    { id: "standard", label: "standard", hardcore: false, permanent: true },
  ],
  defaultLeague: "1.0.0",
  capturedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};

const BASE: BaseFilter = {
  kind: "downloaded",
  source: "neversink",
  version: "2.3.1",
  entry: "NeverSink's filter 2 - 2-SEMI-STRICT.filter",
  name: "NeverSink's filter 2 - 2-SEMI-STRICT",
};

/** 从游戏目录里选出来的本地文件：名字就是文件名，路径很长，用来检查界面会不会被长路径撑坏。 */
const LOCAL_BASE: BaseFilter = {
  kind: "local",
  path: "C:\\Users\\grayd\\Documents\\My Games\\Path of Exile 2\\NeverSink's filter 2 - 6-UBER-PLUS-STRICT.filter",
  name: "NeverSink's filter 2 - 6-UBER-PLUS-STRICT.filter",
};

/**
 * 上面那份本地文件的缩影：一份过期的 NeverSink。游戏在 2025 年 12 月把物品类别 Socketable 改名成了 Augment，
 * 0.8.3 用的是游戏改名前的类别名，游戏会拒绝加载。选了它的方案，预览里就能看到「基础过滤器与当前游戏版本不兼容」。
 */
const STALE_BASE_TEXT = [
  "# NeverSink's Indepth Loot Filter - for Path of Exile 2 (fixture)",
  "# VERSION:  0.8.3",
  "",
  "Show # $type->currency $tier->high",
  "\tClass == \"Stackable Currency\"",
  "\tBaseType == \"Divine Orb\" \"Exalted Orb\"",
  "\tSetFontSize 45",
  "",
  "Show # $type->sockets->general $tier->s",
  "\tClass == \"Socketable\"",
  "\tBaseType == \"Amanamu's Gaze\"",
  "\tSetFontSize 45",
  "",
  "Show",
  "\tSetFontSize 32",
  "",
].join("\n");

/** 一份 450 条规则的基础过滤器，用来检查规则列表的滚动和搜索。 */
const LARGE_BASE: BaseFilter = {
  kind: "downloaded",
  source: "neversink",
  version: "demo",
  entry: "demo/long-list.filter",
  name: "NeverSink's filter 2 - 1-REGULAR（长列表演示）",
};

const BASES: BaseFilter[] = [
  BASE,
  {
    kind: "downloaded",
    source: "neversink",
    version: "2.3.1",
    entry: "NeverSink's filter 2 - 1-REGULAR.filter",
    name: "NeverSink's filter 2 - 1-REGULAR",
  },
  LARGE_BASE,
  {
    kind: "subscribed",
    source: "online",
    directory: "C:\\Users\\grayd\\Documents\\My Games\\Path of Exile 2",
    entry: "Subscribed/Neversink.filter",
    name: "订阅的过滤器",
  },
];

/** 方案包带进来的副本，只出现在选择列表里。 */
const IMPORTED: ScannedFilter = {
  kind: "imported",
  id: "3f2a91bea8b3c1d40e7f6a5b4c3d2e1f",
  entry: "OnlineFilters/4pQrzmUJ",
  name: "NeverSink-6uberplu-poe2",
  registeredAt: Date.now() / 1000,
};

/** 行情照着 2026-11 的 poe.ninja 抄的（单位 E）：未切割宝石只有部分等级有报价，而且各等级价格互不相干；传奇取交易站的挂牌。 */
const PRICES: Array<[itemId: string, exalted: number]> = [
  ["exalted-orb", 1],
  ["chaos-orb", 33.55],
  ["orb-of-annulment", 107.4],
  ["divine-orb", 450.2],
  ["regal-orb", 2.414],
  ["vaal-orb", 7.827],
  ["uncut-skill-gem-1", 745.1],
  ["uncut-skill-gem-10", 346.3],
  ["uncut-skill-gem-18", 15.01],
  ["uncut-skill-gem-19", 16.85],
  ["uncut-skill-gem-20", 3764],
  ["uncut-spirit-gem-10", 105.9],
  ["uncut-spirit-gem-20", 4962],
  ["uncut-support-gem-1", 3.063],
  ["uncut-support-gem-5", 23.97],
  ["unique:silk-robe", 1569937],
  ["unique:utility-belt", 90040],
  ["unique:heavy-belt", 37772],
  ["unique:gold-ring", 8],
];

function market(league: string, server: GameServer = "international"): MarketSnapshot {
  const capturedAt = new Date(Date.now() - 2 * 60_000).toISOString();
  const source = server === "tencent" ? "poecurrency.top" : "poe.ninja";
  // 腾讯服的行情源没有宝石报价；传奇的报价来自国际服的交易站。
  const prices = Object.fromEntries(
    PRICES.filter(([itemId]) => server !== "tencent" || !itemId.startsWith("uncut-")).map(([itemId, amount]) => [
      itemId,
      { itemId, amount, currency: "exalted" as Currency, confidence: 0.9, capturedAt, source: itemId.startsWith("unique:") ? "poe.ninja PoE2 uniques" : source },
    ]),
  );
  return {
    server,
    league,
    capturedAt,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    source: server === "tencent" ? "poecurrency.top PoE2" : `${source} PoE2 exchange`,
    // 传奇的报价来自国际服当前赛季的交易站。
    uniqueLeague: "Forbidden Rites",
    rates: { divineToChaos: 13.42, divineToExalted: 450.2, capturedAt, source: `${source} currency stats` },
    prices,
  };
}

const CUSTOM_RULES: FilterRule[] = [
  {
    id: "rule-demo-gems",
    name: "满级未切割宝石",
    enabled: true,
    hidden: false,
    target: { itemIds: ["uncut-skill-gem-20", "uncut-spirit-gem-20"], itemEnabled: true, priceEnabled: false },
    effects: {
      beam: "Green",
      icon: "1 Green Star",
      font: { fontSize: 45, textColor: "180 255 200 255", borderColor: "0 80 40 255" },
      sound: { type: "builtin", id: 9, volume: 300 },
    },
  },
  {
    id: "rule-demo-maps",
    name: "高价值地图与远征日志",
    enabled: true,
    hidden: false,
    target: {
      itemIds: ["waystone-tier-16", "waystone-tier-15", "waystone-tier-14", "waystone-tier-13", "waystone-tier-12", "waystone-tier-11", "class-expedition-logbook"],
      itemEnabled: true,
      priceEnabled: false,
    },
    effects: {
      beam: "Blue",
      icon: "1 Blue Circle",
      font: { fontSize: 42, textColor: "200 200 255 255" },
      sound: { type: "builtin", id: 6, volume: 300 },
    },
  },
  {
    id: "rule-demo-splinters",
    name: "隐藏低价值裂片",
    enabled: true,
    hidden: true,
    target: { itemIds: ["breach-splinter", "animus-splinters"], itemEnabled: true, priceEnabled: false },
    effects: {},
  },
];

function profile(league: string, base?: BaseFilter, extra: Partial<FilterProfile> = {}): FilterProfile {
  return {
    schemaVersion: 3,
    league,
    strictness: 2,
    style: "default",
    locale: uiLocaleToCatalogLocale(useAppStore.getState().uiLocale),
    rules: [...clone(DEFAULT_RULES), ...clone(CUSTOM_RULES)],
    skippedItemIds: ["exalted-orb", "chaos-orb"],
    overlays: [],
    editsEnabled: true,
    ...(base ? { baseFilter: base } : {}),
    ...extra,
  };
}

/** 演示用的几处修改，条件行和 mockBaseline 里对应规则写的一样：有效、改过条件、已关闭、换了基础过滤器而失效、规则没了而失效。 */
const DEMO_EDITS: BaseOverlay[] = [
  { id: "edit-divine", baseName: BASE.name, conditions: ['BaseType == "Divine Orb"'], enabled: true, effects: { beam: "Yellow", font: { fontSize: 50, textColor: "255 240 200 255" } } },
  { id: "edit-conditions", baseName: BASE.name, conditions: ['BaseType == "Exalted Orb" "Chaos Orb"'], enabled: true, conditionLines: ['BaseType == "Exalted Orb" "Chaos Orb"', "AreaLevel >= 60"], effects: {} },
  { id: "edit-off", baseName: BASE.name, conditions: ['BaseType == "Gold"', "StackSize >= 2000"], enabled: false, hidden: true, effects: {} },
  { id: "edit-other-base", baseName: "NeverSink's filter 2 - 1-REGULAR", conditions: ['BaseType == "Vaal Orb"', "ItemLevel >= 60"], enabled: true, effects: { beam: "Red" } },
  { id: "edit-removed", baseName: BASE.name, conditions: ['BaseType == "Mirror Shard"'], enabled: true, effects: { font: { fontSize: 45 } } },
];

let library: Library = {
  server: "international",
  settings: { intervalMinutes: 120, paused: false },
  filterDirectory: "C:\\Users\\grayd\\Documents\\My Games\\Path of Exile 2",
  customDirectory: false,
  autostart: false,
  autoUpdate: true,
  schemes: [
    {
      id: "scheme-1",
      name: "崇高石开荒",
      description: "开荒期用，崇高石以上保留光柱，其余交给基础过滤器。",
      profile: profile("Conquerors of Wraeclast", BASE),
      autoRefresh: true,
      installed: {
        name: "崇高石开荒.filter",
        directory: "C:\\Users\\grayd\\Documents\\My Games\\Path of Exile 2",
        marketCapturedAt: "2026-12-12T08:40:00.000Z",
      },
      status: "过滤器已写入游戏目录",
    },
    {
      id: "scheme-2",
      name: "终局刷图 · 半严格",
      description: "终局刷图：只留高价值掉落，低阶通货全部隐藏。",
      profile: profile("Runes of Aldur", BASES[1], { strictness: 4 }),
      autoRefresh: false,
      installed: null,
      status: "请先选择基础过滤器",
    },
    {
      id: "scheme-3",
      name: "朋友的分享方案",
      description: "",
      profile: profile("Standard", undefined, { baseFilterHint: "NeverSink's filter 2 - 3-STRICT" }),
      autoRefresh: false,
      installed: null,
      status: "",
    },
    {
      id: "scheme-4",
      name: "方案一",
      description: "",
      profile: profile("Forbidden Rites", LOCAL_BASE, { rules: clone(DEFAULT_RULES) }),
      autoRefresh: false,
      installed: null,
      status: "",
    },
    {
      // 名称达到 80 字上限、描述也很长，用来检查再长的文字也不会把列表撑坏。
      id: "scheme-5",
      name: "名字特别长的方案".repeat(10),
      description: "这是一段很长的描述，用来检查卡片在窄窗口里不会被撑坏：超出宽度的部分应当截断并以省略号结尾，完整的内容在方案详情里能看到。".repeat(2),
      profile: profile("Forbidden Rites", BASE, { rules: clone(DEFAULT_RULES) }),
      autoRefresh: false,
      installed: null,
      status: "",
    },
    {
      id: "scheme-6",
      name: "基础规则修改演示",
      description: "对基础过滤器里的规则做了几处修改：有效、改过条件、已关闭、失效的都有。",
      profile: profile("Forbidden Rites", BASE, { overlays: clone(DEMO_EDITS) }),
      autoRefresh: false,
      installed: null,
      status: "",
    },
    {
      id: "scheme-8",
      name: "基础规则修改已关闭演示",
      description: "有 5 处修改，但标题栏的总开关是关着的：修改都不生效，批量操作里也没有复制、粘贴和还原。",
      profile: profile("Runes of Aldur", BASE, { overlays: clone(DEMO_EDITS), editsEnabled: false }),
      autoRefresh: false,
      installed: null,
      status: "",
    },
    {
      id: "scheme-7",
      name: "长列表演示",
      description: "基础过滤器里有 450 条规则。",
      profile: profile("Forbidden Rites", LARGE_BASE, { rules: clone(DEFAULT_RULES) }),
      autoRefresh: false,
      installed: null,
      status: "",
    },
    {
      id: "scheme-9",
      name: "腾讯服打宝",
      description: "腾讯服方案：通货按 poecurrency.top 的行情，传奇按国际服的报价折算。",
      profile: profile("0.5.5", BASE, { server: "tencent", rules: clone(DEFAULT_RULES) }),
      autoRefresh: true,
      installed: {
        name: "腾讯服打宝.filter",
        directory: "C:\\Users\\grayd\\Documents\\My Games\\Path of Exile 2",
        marketCapturedAt: "2026-11-26T08:40:00.000Z",
      },
      status: "过滤器已写入游戏目录",
    },
  ],
};

/** 描述和后端一样存成一行。 */
const oneLine = (text: unknown) => String(text).trim().split(/\s+/).join(" ");

let nextId = 10;
/** 演示里保存的常用条件，带着一条换界石的例子。 */
const savedList: SavedConditions[] = [
  {
    id: "saved-1",
    name: "T15 以上 复活 4",
    item: "waystone",
    conditions: { thresholds: { itemRarity: 20 }, roundToTen: false, tier: [15, 16], revives: [4, 5], mode: "simple", match: "all", included: [], excluded: [], groups: [], activeGroup: "" },
  },
];
/** 最近一次解析的分享码里的描述，导入时带给新方案。 */
let sharedDescription = "";
/** 演示里的下载是否被取消。 */
let downloadStopped = false;

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function bytesToBase62(bytes: Uint8Array): string {
  if (!bytes.length) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  let num = 0n;
  for (const byte of bytes) num = (num << 8n) | BigInt(byte);
  const chars: string[] = [];
  while (num > 0n) {
    const rem = Number(num % 62n);
    chars.push(BASE62[rem]);
    num /= 62n;
  }
  for (let i = 0; i < zeros; i += 1) chars.push("0");
  return chars.reverse().join("");
}

function base62ToBytes(text: string): Uint8Array {
  if (!text) return new Uint8Array();
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "0") zeros += 1;
  let num = 0n;
  for (let i = 0; i < text.length; i += 1) {
    const idx = BASE62.indexOf(text[i]);
    if (idx < 0) throw new Error("Invalid Base62 character");
    num = num * 62n + BigInt(idx);
  }
  const rev: number[] = [];
  while (num > 0n) {
    rev.push(Number(num & 0xffn));
    num >>= 8n;
  }
  const out = new Uint8Array(zeros + rev.length);
  for (let i = 0; i < rev.length; i += 1) out[zeros + i] = rev[rev.length - 1 - i];
  return out;
}

/** 生成一段短促可播放的 WAV 提示音（Base64），供浏览器演示模式下试听自定义音效和音效包。 */
function makeMockWavBase64(freq = 660, durationMs = 140): string {
  const sampleRate = 8000;
  const samples = Math.floor((sampleRate * durationMs) / 1000);
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i += 1) {
    const envelope = Math.max(0, 1 - i / samples);
    const val = Math.sin((2 * Math.PI * freq * i) / sampleRate) * envelope * 0.45;
    view.setInt16(44 + i * 2, Math.round(val * 32767), true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const DEFAULT_PRICED_MARKER = "__MOCK_DEFAULT_PRICED__";
const DEFAULT_PRICED_IDS = DEFAULT_RULES[0]?.target.itemIds ?? [];
const DEFAULT_PRICED_KEY = JSON.stringify(DEFAULT_PRICED_IDS);

/** 演示模式下的暂存音效池（sha256 -> base64）及方案音效表（schemeId -> fileName -> sha256）。 */
const mockStagedSounds: Record<string, string> = {
  "a1b2c3d4divine00000000000000000000000000000000000000000000000001": makeMockWavBase64(880, 180),
  "a1b2c3d4exalt000000000000000000000000000000000000000000000000002": makeMockWavBase64(660, 150),
  "a1b2c3d4chaos000000000000000000000000000000000000000000000000003": makeMockWavBase64(520, 140),
  "a1b2c3d4mirror00000000000000000000000000000000000000000000000004": makeMockWavBase64(1046, 220),
};
const mockSchemeSounds: Record<string, Record<string, string>> = {};

let mockSoundPackCandidate: PickedSoundPack = {
  fileName: "高辨识度通货音效包.zip",
  title: "高辨识度通货音效包",
  source: { schemeName: "崇高石开荒", baseFilterName: BASE.name },
  files: [
    { fileName: "divine_alert.wav", sha256: "a1b2c3d4divine00000000000000000000000000000000000000000000000001", size: 24_580, origin: "custom" },
    { fileName: "exalt_alert.wav", sha256: "a1b2c3d4exalt000000000000000000000000000000000000000000000000002", size: 19_200, origin: "custom" },
    { fileName: "chaos_alert.wav", sha256: "a1b2c3d4chaos000000000000000000000000000000000000000000000000003", size: 18_432, origin: "custom" },
    { fileName: "mirror_fanfare.wav", sha256: "a1b2c3d4mirror00000000000000000000000000000000000000000000000004", size: 32_768, origin: "base" },
  ],
  totalBytes: 94_980,
  entries: [
    { enabled: true, itemIds: ["mirror-of-kalandra"], sound: { type: "custom", fileName: "mirror_fanfare.wav", volume: 300 } },
    { enabled: true, itemIds: ["divine-orb"], sound: { type: "custom", fileName: "divine_alert.wav", volume: 300 } },
    { enabled: true, itemIds: ["exalted-orb"], sound: { type: "custom", fileName: "exalt_alert.wav", volume: 260 } },
    { enabled: true, itemIds: ["chaos-orb"], sound: { type: "custom", fileName: "chaos_alert.wav", volume: 250 } },
  ],
};

function encodeMockRuleCode(rules: FilterRule[]): string {
  const compact = rules.map((rule) => {
    const copy = clone(rule);
    delete (copy as Partial<FilterRule>).id;
    if (JSON.stringify(copy.target.itemIds) === DEFAULT_PRICED_KEY) {
      copy.target = { ...copy.target, itemIds: [DEFAULT_PRICED_MARKER] };
    }
    return copy;
  });
  const encoded = new TextEncoder().encode(JSON.stringify(compact));
  return "POE2R1" + bytesToBase62(encoded);
}

function decodeMockRuleTokens(rawText: string, knownSounds: string[]): RuleCodeInspection {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error(i18n.t("editor.ruleCode.errEmpty"));
  const tokenRegex = /(?:^|[^0-9A-Za-z])(POE2R1[0-9A-Za-z]+)/g;
  const tokens: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(trimmed)) !== null) {
    tokens.push(match[1]);
  }
  if (!tokens.length) {
    if (/(?:^|[^0-9A-Za-z])POE2F[123]/.test(trimmed)) {
      throw new Error(i18n.t("editor.ruleCode.errIsShareCode"));
    }
    throw new Error(i18n.t("editor.ruleCode.errInvalid"));
  }
  const knownSet = new Set(knownSounds);
  const items: RuleCodeInspectItem[] = [];
  const usedIds: string[] = [];
  for (const token of tokens) {
    const payload = token.slice("POE2R1".length);
    let decoded: Array<Omit<FilterRule, "id">>;
    try {
      const json = new TextDecoder().decode(base62ToBytes(payload));
      const parsed = JSON.parse(json) as unknown;
      if (!Array.isArray(parsed) || !parsed.length) throw new Error("empty");
      decoded = parsed as Array<Omit<FilterRule, "id">>;
    } catch {
      throw new Error(i18n.t("editor.ruleCode.errInvalid"));
    }
    for (const rawRule of decoded) {
      const id = newRuleId(usedIds);
      usedIds.push(id);
      const itemIds =
        rawRule.target?.itemIds?.length === 1 && rawRule.target.itemIds[0] === DEFAULT_PRICED_MARKER
          ? [...DEFAULT_PRICED_IDS]
          : [...(rawRule.target?.itemIds ?? [])];
      const rule: FilterRule = {
        ...rawRule,
        id,
        name: String(rawRule.name || i18n.t("editor.ruleList.namePlaceholder")),
        enabled: rawRule.enabled !== false,
        hidden: Boolean(rawRule.hidden),
        target: { ...rawRule.target, itemIds },
        effects: rawRule.effects ?? {},
      };
      let matchedSoundInStore: RuleCodeInspectItem["matchedSoundInStore"] = null;
      let missingSound: RuleCodeInspectItem["missingSound"] = null;
      if (!rule.baselineEffectItemId && rule.effects.sound?.type === "custom") {
        const fileName = rule.effects.sound.fileName;
        if (!knownSet.has(fileName)) {
          const storeFound = Object.values(mockSchemeSounds).find((map) => map[fileName])?.[fileName];
          if (storeFound) {
            matchedSoundInStore = { fileName, sha256: storeFound };
          } else {
            missingSound = { fileName, fallback: { type: "builtin", id: 6, volume: rule.effects.sound.volume ?? 300 } };
          }
        }
      }
      items.push({ rule, matchedSoundInStore, missingSound });
    }
  }
  return { catalogVersion: 2, ignored: 0, items };
}

const schemeById = (id: unknown) => library.schemes.find((entry) => entry.id === id);

let longList: string | undefined;

/** 450 条规则、30 个分节的基础过滤器，物品取自目录，用来检查规则列表的滚动和搜索。 */
function longListBaseline() {
  if (longList) return longList;
  const items = ITEM_CATALOG.filter((item) => item.matcher.baseType && !item.id.includes(":"));
  const lines: string[] = ["# NeverSink's Indepth Loot Filter - long list demo", ""];
  const banner = "#===================================================================================================";
  let section = -1;
  for (let index = 0; index < 450; index += 1) {
    const item = items[index % items.length];
    const tier = index % 15;
    if (section !== Math.floor(index / 15)) {
      section = Math.floor(index / 15);
      lines.push(banner, `# [[${String(section * 100).padStart(4, "0")}]] ${groupName(item.categoryPath, uiLocaleToCatalogLocale(useAppStore.getState().uiLocale))} · 第 ${section + 1} 档`, banner);
    }
    lines.push(
      `Show # $type->demo $tier->t${tier + 1}`,
      `\tBaseType == "${item.matcher.baseType}"`,
      `\tItemLevel >= ${10 + tier * 5}`,
      `\tSetFontSize ${30 + tier}`,
      tier % 3 === 0 ? "\tPlayEffect Blue Temp" : "\tSetBorderColor 120 120 255 255",
      "",
    );
  }
  lines.push("Show", "\tSetFontSize 32");
  longList = lines.join("\n");
  return longList;
}

/** 画廊、规则表和生成预览读取同一份演示用的基础过滤器，涵盖单一来源、多个来源和无法绑定的预设。 */
function mockBaseline(base: BaseFilter) {
  if (base.kind === "local") return STALE_BASE_TEXT;
  if (base.name === LARGE_BASE.name) return longListBaseline();
  const regular = base.kind === "downloaded" && base.entry.endsWith("1-REGULAR.filter");
  const banner = "#===================================================================================================";
  return [
    "# NeverSink's Indepth Loot Filter - for Path of Exile 2 (demo)",
    "",
    banner,
    "# [[2600]] Currency - Regular Currency Tiering",
    banner,
    "",
    "Show # $type->currency $tier->t1",
    '\tBaseType == "Divine Orb"',
    "\tSetFontSize 45",
    regular ? "\tPlayEffect Purple" : "\tPlayEffect Red",
    regular ? "\tMinimapIcon 1 Purple Star" : "\tMinimapIcon 0 Red Star",
    "\tPlayAlertSound 6 300",
    "",
    "Show # $type->currency $tier->t2",
    '\tBaseType == "Orb of Annulment"',
    regular ? "\tSetFontSize 38" : "\tSetFontSize 42",
    "\tSetBorderColor 0 240 190 255",
    "\tPlayEffect Green",
    "",
    "Show # $type->currency $tier->t3",
    '\tBaseType == "Exalted Orb" "Chaos Orb"',
    regular ? "\tSetFontSize 40" : "\tSetFontSize 44",
    "\tPlayEffect Blue",
    "\tMinimapIcon 1 Blue Diamond",
    "\tPlayAlertSound 3 300",
    "",
    "Show # $type->currency $tier->vaal",
    '\tBaseType == "Vaal Orb"',
    "\tItemLevel >= 60",
    "\tSetFontSize 34",
    "\tSetBorderColor 255 140 0 255",
    "",
    banner,
    "# [[0100]] Gold",
    banner,
    "",
    "Show # $type->gold $tier->large",
    '\tBaseType == "Gold"',
    "\tStackSize >= 2000",
    "\tSetFontSize 40",
    "\tPlayEffect Orange",
    "\tMinimapIcon 1 Yellow Cross",
    "",
    "Hide # $type->gold $tier->small",
    '\tBaseType == "Gold"',
    "\tSetFontSize 30",
    "",
    banner,
    "# [[2300]] Waystones",
    banner,
    "",
    "Show # $type->waystone $tier->high",
    '\tClass == "Waystones"',
    "\tWaystoneTier >= 14",
    "\tSetFontSize 42",
    "\tPlayEffect Blue Temp",
    "",
    "Show # $type->waystone $tier->rest",
    '\tClass == "Waystones"',
    "\tSetFontSize 34",
    "\tSetBorderColor 120 120 255 255",
    "",
    "Show",
    "\tSetFontSize 32",
  ].join("\n");
}

type Handler = (args: Args) => unknown | Promise<unknown>;

const handlers: Record<string, Handler> = {
  // 和桌面端一样，只返回当前服务器的方案。
  library: () => ({
    ...clone(library),
    schemes: clone(library.schemes.filter((scheme) => (scheme.profile.server ?? "international") === library.server)),
  }),
  select_server: ({ server }) => void (library.server = server as GameServer),
  save_settings: ({ intervalMinutes, paused }) =>
    void (library.settings = { intervalMinutes: Number(intervalMinutes), paused: Boolean(paused) }),
  set_autostart: ({ enabled }) => void (library.autostart = Boolean(enabled)),
  set_locale: ({ locale }) => {
    if (isUiLocale(locale)) (library as Library & { locale?: string }).locale = locale;
  },
  set_auto_update: ({ enabled }) => void (library.autoUpdate = Boolean(enabled)),
  local_catalog: ({ server }) => clone(server === "tencent" ? TENCENT_LEAGUE : LEAGUE),
  local_market: ({ league, server }) => market(String(league), server as GameServer | undefined),
  trade_leagues: ({ server }) =>
    clone(
      server === "tencent"
        ? ["周年庆巅峰挑战", "周年庆巅峰挑战（专家）", "奥杜尔秘符", "奥杜尔秘符（专家）", "永久", "永久（专家）"]
        : ["Forbidden Rites", "HC Forbidden Rites", "Runes of Aldur", "HC Runes of Aldur", "Standard", "Hardcore"],
    ),
  // 演示模式跑在浏览器里，用新标签页代替系统默认的浏览器。
  open_trade_market: ({ url }) => void window.open(String(url), "_blank", "noopener"),
  open_ai_link: ({ url }) => void window.open(String(url), "_blank", "noopener"),
  saved_conditions: () => clone(savedList),
  // 和桌面端一样：名字去首尾空白、同一件物品内不重名，没有 id 的是新条目。
  saved_conditions_put: ({ entry }) => {
    const { name: raw, item, conditions } = entry as SavedConditionsInput;
    const name = raw.trim();
    if (!name || name.length > 80) throw new Error("名字需要 1–80 个字符");
    if (item !== "waystone" && item !== "tablet") throw new Error("未知的物品");
    const id = String((entry as SavedConditionsInput).id || `saved-${nextId++}`);
    if (savedList.some((other) => other.id !== id && other.item === item && other.name === name)) throw new Error("已经有同名的常用条件");
    const saved: SavedConditions = { id, name, item, conditions: clone(conditions) };
    const index = savedList.findIndex((other) => other.id === id);
    if (index < 0) savedList.push(saved);
    else savedList[index] = saved;
    return clone(savedList);
  },
  saved_conditions_remove: ({ id }) => {
    const index = savedList.findIndex((other) => other.id === String(id));
    if (index >= 0) savedList.splice(index, 1);
    return clone(savedList);
  },
  refresh_market: async () => delay(900),
  base_styles: ({ base }) => inspectBaseFilter(mockBaseline(base as BaseFilter), {}),
  base_rules: ({ base, profile }) =>
    inspectBaseRules(mockBaseline(base as BaseFilter), {}, (base as BaseFilter).name, (profile as FilterProfile).overlays ?? []),
  catalog_bootstrap: ({ gameVersion, league }) =>
    catalogBootstrap({
      gameVersion: (gameVersion as string | null) ?? undefined,
      league: (league as string | null) ?? undefined,
      uiLocale: useAppStore.getState().uiLocale,
    }),
  editor_snapshot: ({ profile, market: snap }) =>
    editorSnapshot({
      profile: profile as FilterProfile,
      market: (snap as MarketSnapshot | null) ?? undefined,
      uiLocale: useAppStore.getState().uiLocale,
    }),
  profile_mutate: ({ profile, op, ops, includeSnapshot }) =>
    profileMutate({
      profile,
      op: (op as Parameters<typeof profileMutate>[0]["op"]) ?? undefined,
      ops: (ops as Parameters<typeof profileMutate>[0]["ops"]) ?? undefined,
      includeSnapshot: Boolean(includeSnapshot),
      uiLocale: useAppStore.getState().uiLocale,
    }),
  picker_search: ({ gameVersion, league, query }) =>
    pickerSearch({
      gameVersion: (gameVersion as string | null) ?? undefined,
      league: (league as string | null) ?? undefined,
      query: String(query ?? ""),
    }),
  picker_mutate_target: ({ gameVersion, league, target, action }) =>
    pickerMutateTarget({
      gameVersion: (gameVersion as string | null) ?? undefined,
      league: (league as string | null) ?? undefined,
      target: target as Parameters<typeof pickerMutateTarget>[0]["target"],
      action: action as Parameters<typeof pickerMutateTarget>[0]["action"],
    }),
  validate_overlay_condition: ({ line }) =>
    validateOverlayCondition({ line: String(line ?? ""), uiLocale: useAppStore.getState().uiLocale }),
  default_profile: ({ server, league, gameVersion }) =>
    buildDefaultProfile({
      server: (server as GameServer | null) ?? undefined,
      league: (league as string | null) ?? undefined,
      gameVersion: (gameVersion as string | null) ?? undefined,
      uiLocale: useAppStore.getState().uiLocale,
    }),
  validate_profile: ({ profile }) => validateProfile(profile, useAppStore.getState().uiLocale),
  regex_bootstrap: ({ locale }) =>
    regexBootstrap({
      locale: (locale as "cn" | "tw" | "us" | null) ?? undefined,
      uiLocale: useAppStore.getState().uiLocale,
    }),
  regex_mutate: ({ payload }) =>
    regexMutate({
      ...(payload as Parameters<typeof regexMutate>[0]),
      uiLocale: useAppStore.getState().uiLocale,
    }),
  preview: ({ profile: value }) => {
    const profile = value as FilterProfile;
    const baseline = profile.baseFilter ? mockBaseline(profile.baseFilter) : null;
    const snapshot = market(profile.league, profile.server ?? "international");
    return { ...generateFilter(profile, baseline, snapshot), market: snapshot };
  },
  scheme_save: ({ edit }) => {
    const value = edit as {
      id: string | null;
      name: string;
      description: string;
      profile: FilterProfile;
      sounds?: Record<string, string>;
      retainSounds?: string[];
      baseFilterChanged?: boolean;
      confirmHighValueHide?: boolean;
    };
    const existing = value.id ? schemeById(value.id) : undefined;
    const draft = clone(value.profile);
    if (value.confirmHighValueHide === false) {
      const server = draft.server ?? "international";
      const snapshot = market(draft.league, server);
      const baseline = draft.baseFilter ? mockBaseline(draft.baseFilter) : null;
      const generated = generateFilter(draft, baseline, snapshot);
      const hiddenHighValue = generated.safetyReport?.hiddenHighValueItems ?? [];
      if (hiddenHighValue.length > 0) {
        return {
          id: existing?.id ?? "",
          regenerated: false,
          error: null,
          needsConfirm: true,
          hiddenHighValueItems: hiddenHighValue,
        };
      }
    }
    const persistSounds = (schemeId: string) => {
      const table = { ...(mockSchemeSounds[schemeId] ?? {}) };
      for (const [fileName, b64] of Object.entries(value.sounds ?? {})) {
        const sha = `mocksha-${schemeId}-${fileName}`;
        mockStagedSounds[sha] = b64;
        table[fileName] = sha;
      }
      if (value.retainSounds) {
        const keep = new Set([...value.retainSounds, ...Object.keys(value.sounds ?? {})]);
        for (const key of Object.keys(table)) {
          if (!keep.has(key)) delete table[key];
        }
      }
      mockSchemeSounds[schemeId] = table;
      return Object.keys(table);
    };
    if (existing) {
      if (value.baseFilterChanged === false) {
        draft.baseFilter = existing.profile.baseFilter;
        draft.baseFilterHint = existing.profile.baseFilterHint;
      }
      existing.description = oneLine(value.description);
      existing.profile = draft;
      existing.soundNames = persistSounds(existing.id);
      // 已安装的方案保存后马上重新生成，行情时间跟着更新。
      if (existing.installed) existing.installed.marketCapturedAt = new Date().toISOString();
      return { id: existing.id, regenerated: Boolean(existing.installed), error: null };
    }
    const id = `scheme-${nextId++}`;
    const soundNames = persistSounds(id);
    library.schemes.push({
      id,
      name: value.name,
      description: oneLine(value.description),
      profile: draft,
      autoRefresh: false,
      installed: null,
      status: "",
      soundNames,
    });
    return { id, regenerated: false, error: null };
  },
  scheme_copy: ({ id }) => {
    const scheme = schemeById(id);
    if (scheme) {
      library.schemes.push({ ...clone(scheme), id: `scheme-${nextId++}`, name: `${scheme.name} 副本`, installed: null });
    }
  },
  scheme_update_info: ({ id, name, description }) => {
    const scheme = schemeById(id);
    if (!scheme) throw new Error("方案不存在");
    const next = String(name).trim();
    if (library.schemes.some((entry) => entry !== scheme && entry.name.toLowerCase() === next.toLowerCase())) {
      throw new Error("已有同名方案，请选择其他名称");
    }
    scheme.name = next;
    if (scheme.installed) scheme.installed.name = `${next}.filter`;
    scheme.description = oneLine(description);
  },
  scheme_remove: ({ id }) => void (library.schemes = library.schemes.filter((entry) => entry.id !== id)),
  scheme_uninstall: ({ id }) => {
    const scheme = schemeById(id);
    if (scheme) {
      scheme.installed = null;
      scheme.status = "过滤器已卸载";
    }
  },
  scheme_install: ({ id }) => {
    const scheme = schemeById(id);
    if (scheme) {
      scheme.installed = { name: `${scheme.name}.filter`, directory: library.filterDirectory, marketCapturedAt: new Date().toISOString() };
      scheme.status = "过滤器已写入游戏目录";
    }
  },
  scheme_auto: ({ id, enabled }) => {
    const scheme = schemeById(id);
    if (scheme) scheme.autoRefresh = Boolean(enabled);
  },
  scheme_share: ({ id }) => {
    const scheme = schemeById(id);
    const payload = new TextEncoder().encode(JSON.stringify({ id: String(id), name: scheme?.name ?? "Scheme" }));
    return "POE2F3" + bytesToBase62(payload);
  },
  local_sound: ({ id, name }) => {
    const fileName = String(name ?? "").replace(/^@poe2rf-(?:baseline|custom)\//, "");
    const sha = id ? mockSchemeSounds[String(id)]?.[fileName] : undefined;
    if (sha && mockStagedSounds[sha]) return mockStagedSounds[sha];
    return makeMockWavBase64(fileName.includes("divine") || fileName.includes("6") ? 880 : 620, 160);
  },
  read_staged_sound: ({ sha256 }) => mockStagedSounds[String(sha256)] ?? makeMockWavBase64(740, 160),
  rule_code_encode: ({ rules }) => encodeMockRuleCode((rules as FilterRule[]) ?? []),
  rule_code_inspect: ({ code, knownSounds }) => decodeMockRuleTokens(String(code ?? ""), (knownSounds as string[]) ?? []),
  inspect_base_sounds: ({ base }): BaseSoundInspection => {
    const filter = base as BaseFilter | null | undefined;
    if (!filter || filter.name === LARGE_BASE.name) {
      return { files: [], totalBytes: 0, currencyMappings: [] };
    }
    return {
      files: [
        { fileName: "6veryvaluable.mp3", size: 58_320, originalPath: "6veryvaluable.mp3" },
        { fileName: "2currency.mp3", size: 46_080, originalPath: "2currency.mp3" },
        { fileName: "1maybevaluable.mp3", size: 44_080, originalPath: "1maybevaluable.mp3" },
      ],
      totalBytes: 148_480,
      currencyMappings: [
        { itemIds: ["divine-orb"], fileName: "6veryvaluable.mp3", volume: 300 },
        { itemIds: ["exalted-orb", "chaos-orb"], fileName: "2currency.mp3", volume: 300 },
      ],
    };
  },
  export_sound_pack: ({ input }) => {
    const payload = input as ExportSoundPackInput;
    const files: PickedSoundPack["files"] = [];
    let totalBytes = 0;
    if (payload.includeSchemeSounds) {
      for (const [fileName, b64] of Object.entries(payload.draftSounds ?? {})) {
        const sha = `mockpack-custom-${fileName}`;
        mockStagedSounds[sha] = b64;
        const size = Math.max(1024, Math.floor((b64.length * 3) / 4));
        files.push({ fileName, sha256: sha, size, origin: "custom" });
        totalBytes += size;
      }
    }
    if (payload.includeBaseSounds && payload.base && payload.base.name !== LARGE_BASE.name) {
      for (const baseFile of [
        { fileName: "6veryvaluable.mp3", size: 58_320, freq: 880 },
        { fileName: "2currency.mp3", size: 46_080, freq: 660 },
        { fileName: "1maybevaluable.mp3", size: 44_080, freq: 520 },
      ]) {
        if (files.some((entry) => entry.fileName === baseFile.fileName)) continue;
        const sha = `mockpack-base-${baseFile.fileName}`;
        mockStagedSounds[sha] = makeMockWavBase64(baseFile.freq, 170);
        files.push({ fileName: baseFile.fileName, sha256: sha, size: baseFile.size, origin: "base" });
        totalBytes += baseFile.size;
      }
    }
    const entries: PickedSoundPack["entries"] = [];
    const unified = payload.unifiedSounds as UnifiedSoundSettings | null | undefined;
    if (payload.includeSchemeSounds && unified?.entries.length) {
      for (const entry of unified.entries) {
        entries.push({
          enabled: entry.enabled,
          itemIds: [...entry.itemIds],
          ...(entry.muted ? { muted: true } : { sound: entry.sound }),
        });
      }
    }
    if (payload.includeBaseMappings && payload.base && payload.base.name !== LARGE_BASE.name) {
      const covered = new Set(entries.flatMap((entry) => entry.itemIds));
      if (!covered.has("divine-orb")) {
        entries.push({ enabled: true, itemIds: ["divine-orb"], sound: { type: "custom", fileName: "6veryvaluable.mp3", volume: 300 } });
      }
      if (!covered.has("exalted-orb")) {
        entries.push({ enabled: true, itemIds: ["exalted-orb"], sound: { type: "custom", fileName: "2currency.mp3", volume: 300 } });
      }
    }
    const packTitle = payload.title?.trim() || `${payload.schemeName}-音效包`;
    mockSoundPackCandidate = {
      fileName: `${packTitle}.zip`,
      title: packTitle,
      source: { schemeName: payload.schemeName, baseFilterName: payload.base?.name ?? null },
      files,
      totalBytes,
      entries,
    };
    return true;
  },
  pick_sound_pack: () => clone(mockSoundPackCandidate),
  scheme_download: () => false,
  scheme_download_base: ({ id, source }) => {
    const scheme = schemeById(id);
    const hint = scheme?.profile.baseFilterHint;
    if (scheme && hint) {
      scheme.profile.baseFilter = { kind: "downloaded", source: String(source), version: "2.3.1", entry: hint, name: hint };
      scheme.profile.baseFilterHint = undefined;
    }
  },
  base_download_offers: () => ({ "NeverSink's filter 2 - 3-STRICT": [{ source: "neversink", label: "NeverSink" }] }),
  inspect_share: ({ code }) => {
    const text = String(code ?? "").trim();
    if (/(?:^|[^0-9A-Za-z])POE2R1[0-9A-Za-z]+/.test(text) && !/POE2F[123]/.test(text)) {
      throw new Error(i18n.t("manager.dialogs.errIsRuleCode"));
    }
    sharedDescription = "分享者写的说明：开荒到中期都适用，崇高石以上高亮。";
    const tencent = /tencent/i.test(text);
    return {
      // 分享码里带 tencent 的当作腾讯服的方案，用来演示跨服务器的确认框。
      server: tencent ? "tencent" : "international",
      name: `分享方案 ${text.slice(-4)}`,
      description: sharedDescription,
      league: "Standard",
      gameVersion: "1.0.0",
      hasServer: true,
      needsLeague: false,
      conflict: null,
      catalog: tencent ? TENCENT_LEAGUE : LEAGUE,
    };
  },
  scheme_import: ({ name }) => {
    library.schemes.push({
      id: `scheme-${nextId++}`,
      name: String(name || "导入的方案"),
      description: sharedDescription,
      profile: profile("Standard", BASE),
      autoRefresh: false,
      installed: null,
      status: "",
    });
    return { missing: [], ignored: 0 };
  },
  scan_base_filters: async () => {
    await delay(700);
    return clone([...BASES, IMPORTED]);
  },
  scheme_export_package: () => false,
  scheme_import_package: () => ({ ids: [] }),
  /** 确认框的每一种情况：新导入、重名、更新、被占用、最新、另一个服务器，以及两种基础过滤器选择。 */
  pick_scheme_package: () => ({
    path: "D:\\Downloads\\开荒到终局 方案包.zip",
    title: "开荒到终局",
    current: "international" as GameServer,
    catalog: LEAGUE,
    plan: {
      server: "international" as GameServer,
      sounds: 2,
      review: true,
      needsLeague: true,
      schemes: [
        { state: "new", index: 0, name: "开荒速刷", rules: 6, conflict: null },
        { state: "new", index: 1, name: "终极打宝-自动更新物价", rules: 6, conflict: "终极打宝-自动更新物价 副本" },
        { state: "update", index: 2, name: "终极打法", localName: "终局策略", blocked: false },
        { state: "update", index: 3, name: "赛季冲刺", localName: "中期发育", blocked: true },
        { state: "latest", index: 4, name: "日常清图" },
        { state: "foreign", index: 5, name: "Boss 农场", localName: "Boss 农场" },
      ],
      bases: [
        { state: "conflict", index: 0, name: "MyCustomBase.filter", source: "本地文件", canOverwrite: true, suggestedName: "MyCustomBase 副本.filter" },
        { state: "conflict", index: 1, name: "订阅的过滤器", source: "国际服订阅", canOverwrite: false, suggestedName: "订阅的过滤器 副本" },
      ],
    },
  }),
  source_filters: async ({ source, cachedOnly }) => {
    const cached = clone(BASES.slice(0, 2));
    if (cachedOnly) {
      await delay(200);
      return cached;
    }
    // 分阶段推送进度，让对话框里的进度显示和取消可以演示。
    downloadStopped = false;
    reportDownloadProgress(String(source), { state: "checking" });
    await delay(900);
    const total = 4_700_000;
    for (let step = 1; step <= 5 && !downloadStopped; step += 1) {
      await delay(450);
      reportDownloadProgress(String(source), { state: "downloading", received: (total * step) / 5, total });
    }
    if (downloadStopped) throw new Error(DOWNLOAD_CANCELLED);
    reportDownloadProgress(String(source), { state: "extracting" });
    await delay(900);
    if (downloadStopped) throw new Error(DOWNLOAD_CANCELLED);
    return cached;
  },
  base_download_cancel: () => void (downloadStopped = true),
  pick_base_filter: () => null,
  pick_filter_directory: () => "D:\\PoE2\\Filters",
  save_filter_directory: ({ directory }) => {
    library.customDirectory = directory !== null;
    if (typeof directory === "string") library.filterDirectory = directory;
  },
  update_status: () => mockUpdateState(),
  check_update: async () => {
    await delay(400);
    return mockUpdateState();
  },
  update_download: async () => {
    const state = mockUpdateState();
    const total = 12 * 1024 * 1024;
    const { emitMockEvent } = await import("./mock-events");
    for (const step of [0.25, 0.55, 0.85, 1]) {
      const next = { ...state, phase: "downloading", receivedBytes: Math.round(total * step), totalBytes: total };
      emitMockEvent("app-update", next);
      await delay(180);
    }
    emitMockEvent("app-update", { ...state, phase: "verifying", receivedBytes: total, totalBytes: total });
    await delay(200);
    mockUpdateReady = true;
    const ready = { ...state, phase: "ready", receivedBytes: total, totalBytes: total };
    emitMockEvent("app-update", ready);
    return ready;
  },
  update_install: async () => {
    const state = mockUpdateState();
    await delay(200);
    return { ...state, phase: "ready" };
  },
  ai_config_get: () => clone(aiConfig),
  ai_config_save: async ({ patch: raw }) => {
    await delay(250);
    const patch = (raw ?? {}) as Partial<
      AiConfigView & { clearApiKey?: boolean; apiKey?: string; clearWebApiKey?: boolean; webApiKey?: string }
    >;
    if (typeof patch.baseUrl === "string") aiConfig.baseUrl = patch.baseUrl.replace(/\/+$/, "");
    if (typeof patch.model === "string") aiConfig.model = patch.model;
    if (typeof patch.reasoningEffort === "string") aiConfig.reasoningEffort = patch.reasoningEffort;
    if (Array.isArray(patch.models)) {
      aiConfig.models = clone(patch.models);
      if (aiConfig.models.length && !aiConfig.models.some((entry) => entry.id === aiConfig.model)) {
        aiConfig.model = aiConfig.models[0].id;
      }
    }
    if (patch.clearApiKey === true) aiConfig.hasApiKey = false;
    else if (typeof patch.apiKey === "string" && patch.apiKey.trim()) aiConfig.hasApiKey = true;
    if (patch.approvalMode === "tiered" || patch.approvalMode === "full") aiConfig.approvalMode = patch.approvalMode;
    if (typeof patch.webSearchEnabled === "boolean") aiConfig.webSearchEnabled = patch.webSearchEnabled;
    if (typeof patch.webApiBaseUrl === "string") aiConfig.webApiBaseUrl = patch.webApiBaseUrl.replace(/\/+$/, "");
    if (patch.clearWebApiKey === true) aiConfig.hasWebApiKey = false;
    else if (typeof patch.webApiKey === "string" && patch.webApiKey.trim()) aiConfig.hasWebApiKey = true;
    return clone(aiConfig);
  },
  ai_list_models: async ({ apiKey }) => {
    await delay(300);
    if (!aiConfig.hasApiKey && !(typeof apiKey === "string" && apiKey.trim())) throw new Error("请先填写 API 密钥");
    return [
      {
        id: "deepseek-flash",
        name: "DeepSeek-V4.1-Flash",
        contextWindow: 1_048_576,
        maxOutputTokens: 393_216,
        inputTypes: ["text", "image"],
        nativeWebSearch: false,
        midConversationSystem: true,
        reasoningLevels: ["low", "high", "max"],
        defaultReasoning: "high",
      },
      {
        id: "deepseek-v4-pro",
        name: "DeepSeek-V4-Pro",
        contextWindow: 1_048_576,
        maxOutputTokens: 393_216,
        inputTypes: ["text"],
        nativeWebSearch: true,
        midConversationSystem: false,
        reasoningLevels: ["low", "high", "max"],
        defaultReasoning: "high",
      },
    ];
  },
  ai_test_connection: async ({ apiKey, model }) => {
    await delay(600);
    if (!aiConfig.hasApiKey && !(typeof apiKey === "string" && apiKey.trim())) throw new Error("请先填写 API 密钥");
    return `连接正常（模型：${typeof model === "string" && model ? model : aiConfig.model}）`;
  },
  ai_test_web_search: async ({ webApiKey, fallbackApiKey }) => {
    await delay(500);
    const hasKey =
      aiConfig.hasWebApiKey ||
      aiConfig.hasApiKey ||
      (typeof webApiKey === "string" && webApiKey.trim()) ||
      (typeof fallbackApiKey === "string" && fallbackApiKey.trim());
    if (!hasKey) throw new Error("请先填写网络 API 密钥");
    return "联网搜索 API 连接正常（返回 1 条示例结果）";
  },
  ai_sessions_list: () => aiSessions.map(({ id, title, createdAt, updatedAt, messages }) => ({ id, title, createdAt, updatedAt, messageCount: messages.length })),
  ai_session_get: ({ id }) => {
    const session = aiSessions.find((entry) => entry.id === id);
    if (!session) throw new Error("对话不存在");
    return clone(session);
  },
  ai_session_create: () => {
    const now = Date.now();
    const session: AiSession = { id: `s-${nextId++}`, title: i18n.t("ai.panel.newChat"), createdAt: now, updatedAt: now, messages: [] };
    aiSessions.unshift(session);
    return clone(session);
  },
  ai_session_delete: ({ id }) => {
    aiSessions = aiSessions.filter((entry) => entry.id !== id);
  },
  ai_send_message: async ({ sessionId, text }) => {
    let session = aiSessions.find((entry) => entry.id === sessionId);
    if (!session) {
      const now = Date.now();
      session = { id: `s-${nextId++}`, title: i18n.t("ai.panel.newChat"), createdAt: now, updatedAt: now, messages: [] };
      aiSessions.unshift(session);
    }
    session.messages.push({ id: `m-${nextId++}`, role: "user", text: String(text), toolCalls: [], createdAt: Date.now(), error: null });
    // 第一条消息用来命名对话。
    if (session.messages.length === 1) session.title = String(text).slice(0, 36);
    session.updatedAt = Date.now();
    const runId = `run-${nextId++}`;
    const target = session;
    // 演示：换界石相关请求走「查询词缀 → 填入正则」的写操作，安装类请求触发手动确认。
    setTimeout(() => runAiDemo(runId, target, String(text)), 60);
    return { runId, session: clone(target) };
  },
  ai_approve_tool: ({ approved }) => {
    aiApprovalResult = approved === true;
    aiApproval = null;
    return approved === true;
  },
  ai_cancel_run: () => {
    aiApprovalResult = false;
    aiApproval = null;
  },
};

// ---- AI 助手演示：模拟流式回复、工具轨迹和手动确认 ----

let aiConfig: AiConfigView = {
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",
  reasoningEffort: "",
  models: [
    {
      id: "deepseek-flash",
      name: "DeepSeek-V4.1-Flash",
      contextWindow: 1_048_576,
      maxOutputTokens: 393_216,
      inputTypes: ["text", "image"],
      capabilities: { structuredOutput: true, nativeWebSearch: false, midConversationSystem: true },
      reasoningLevels: ["none", "low", "high", "max"],
      reasoningParamMap: {},
    },
    {
      id: "deepseek-v4-pro",
      name: "DeepSeek-V4-Pro",
      contextWindow: 1_048_576,
      maxOutputTokens: 393_216,
      inputTypes: ["text"],
      capabilities: { structuredOutput: true, nativeWebSearch: true, midConversationSystem: false },
      reasoningLevels: ["none", "low", "high", "max"],
      reasoningParamMap: {},
    },
  ],
  hasApiKey: true,
  apiKeyMask: "sk-d••••demo",
  keyDecryptError: false,
  approvalMode: "tiered",
  mcpUrl: "http://127.0.0.1:17432/mcp",
  webSearchEnabled: false,
  webApiBaseUrl: "https://api.deepseek.com",
  hasWebApiKey: false,
  webApiKeyMask: "",
  webKeyDecryptError: false,
};
let aiSessions: AiSession[] = [
  {
    id: "s-1", title: "介绍本工具能做什么", createdAt: Date.now() - 86_400_000, updatedAt: Date.now() - 86_400_000,
    messages: [
      { id: "m-1", role: "user", text: "介绍本工具能做什么", toolCalls: [], createdAt: Date.now() - 86_400_000, error: null },
      {
        id: "m-2", role: "assistant", createdAt: Date.now() - 86_400_000, error: null, toolCalls: [],
        text: "PoE2 Realtime Filter 是《流放之路 2》的掉落过滤器编辑器：\n\n- **过滤器方案**：按赛季行情、物品分类设置规则，生成能装进游戏的 `.filter`。\n- **地图碑牌工具**：为换界石和碑牌生成仓库搜索框里用的正则，条件可以直接在集市搜索。\n\n我可以替你查询物品目录与行情、新建或修改方案和规则、组装正则条件。告诉我你想做什么即可。",
      },
    ],
  },
];
let aiApproval: unknown = null;
/** 用户对最近一次审批的决定；null 表示还没决定。 */
let aiApprovalResult: boolean | null = null;

function pushEvent(event: Record<string, unknown>) {
  void import("./mock-events").then(({ emitMockEvent }) => emitMockEvent("ai-event", event));
}

/** 按用户输入挑一条演示路径：安装类走高风险确认，其余走词缀查询 + 填入正则。 */
async function runAiDemo(runId: string, session: AiSession, prompt: string) {
  const messageId = `m-${nextId++}`;
  const sessionId = session.id;
  const emit = (event: Record<string, unknown>) => pushEvent({ runId, sessionId, messageId, ...event });
  emit({ kind: "run_started" });
  const wantsInstall = /安装|卸载|删除/.test(prompt);
  const thought = wantsInstall
    ? "用户希望把方案装进游戏。先列出当前服务器的方案确认目标 ID，再发起高风险的安装确认。"
    : "用户希望组装换界石正则条件。先读取词缀表确认真实 ID，生成并核对字数未超过 250 字符，然后直接填入地图碑牌工具。";
  for (const piece of thought.match(/.{1,12}/gu) ?? []) {
    emit({ kind: "reasoning_delta", delta: piece });
    await delay(50);
  }
  await delay(250);

  const traceBase: Omit<AiToolTrace, "name" | "title" | "arguments"> = { callId: `call-${nextId++}`, detail: "", output: null, highRisk: false, status: "running" };
  const tools: AiToolTrace[] = wantsInstall
    ? [
        { ...traceBase, name: "scheme_list", title: "列出过滤器方案", arguments: {}, highRisk: true },
        { ...traceBase, callId: `call-${nextId++}`, name: "scheme_install", title: "安装到游戏", arguments: { schemeId: library.schemes[0]?.id }, detail: `将生成并写入游戏过滤器目录：方案「${library.schemes[0]?.name ?? ""}」`, highRisk: true },
      ]
    : [
        { ...traceBase, name: "regex_list_mods", title: "查询正则词缀表", arguments: { item: "waystone", query: "复活" } },
        { ...traceBase, callId: `call-${nextId++}`, name: "regex_apply", title: "填入地图碑牌工具", arguments: { item: "waystone", conditions: { tier: [15, 16], revives: [4, 5] } }, detail: "填入换界石正则条件" },
      ];

  // 每个工具依次：先报执行中，再报完成（和真实后端的 tool_updated 事件一致）。
  const completed: AiToolTrace[] = [];
  for (const [index, tool] of tools.entries()) {
    emit({ kind: "tool_updated", trace: tool });
    await delay(700);
    if (index === 1 && wantsInstall && aiConfig.approvalMode === "tiered") {
      const awaiting = { ...tool, status: "awaiting_approval" as const };
      emit({ kind: "tool_updated", trace: awaiting });
      emit({ kind: "approval_required", callId: tool.callId, name: tool.name, title: tool.title, detail: tool.detail, arguments: tool.arguments });
      aiApproval = { runId, callId: tool.callId };
      // 等待前端批准：演示里轮询 aiApproval 被清空，结果记在 aiApprovalResult。
      aiApprovalResult = null;
      for (let wait = 0; wait < 120 && aiApproval; wait += 1) await delay(250);
      const approved = aiApprovalResult === true;
      const final: AiToolTrace = { ...tool, status: approved ? "done" : "denied", output: approved ? { ok: true } : { ok: false, denied: true } };
      completed.push(final);
      emit({ kind: "tool_updated", trace: final });
      if (!approved) {
        const text = "已按你的要求取消安装，没有改动游戏目录里的过滤器。";
        emit({ kind: "text_delta", delta: text });
        finishDemo(sessionId, messageId, text, thought, completed, runId);
        return;
      }
      continue;
    }
    const final: AiToolTrace = {
      ...tool,
      status: "done",
      output: tool.name === "regex_list_mods" ? { ok: true, mods: [{ id: "revives", text: "复活次数" }] } : tool.name === "regex_apply" ? { ok: true, applied: true } : { ok: true },
    };
    completed.push(final);
    emit({ kind: "tool_updated", trace: final });
  }

  const text = wantsInstall
    ? "已把方案安装到游戏目录，安全检查通过。进入游戏后，在设置里选择这个过滤器即可。"
    : "已按 T15 以上、复活 4 次的条件生成正则并填入地图碑牌工具。\n\n正则长度 68 / 250，可以直接粘贴到仓库搜索框。";
  for (const piece of text.match(/.{1,6}/gu) ?? []) {
    emit({ kind: "text_delta", delta: piece });
    await delay(45);
  }
  await delay(200);
  if (!wantsInstall) {
    void import("./mock-events").then(({ emitMockEvent }) =>
      emitMockEvent("ai-data-changed", { kind: "regex-apply", item: "waystone", conditions: { tier: [15, 16], revives: [4, 5] } }),
    );
  }
  finishDemo(sessionId, messageId, text, thought, completed, runId);
}

function finishDemo(sessionId: string, messageId: string, text: string, reasoning: string, traces: AiToolTrace[], runId: string) {
  const session = aiSessions.find((entry) => entry.id === sessionId);
  if (!session) return;
  session.messages.push({ id: messageId, role: "assistant", text, reasoning, toolCalls: traces, createdAt: Date.now(), error: null });
  session.updatedAt = Date.now();
  pushEvent({ kind: "run_finished", runId, sessionId, session: clone(session) });
}

/** 接住界面发出的 Tauri 命令，返回演示数据。 */
export async function mockInvoke<T>(cmd: string, args?: Args): Promise<T> {
  await delay(100 + Math.random() * 150);
  const handler = handlers[cmd];
  if (!handler) throw new Error(`演示模式没有实现命令 ${cmd}`);
  return handler(args ?? {}) as T;
}
