import type { LocalScheme } from "../../lib/desktop";
import type { GameServer, LeagueCatalog, MarketSnapshot } from "../../lib/types";

export type View = "manager" | "editor" | "regex";

/** 编辑区当前选中的基础过滤器一侧的条目：一条基础规则（它在基础过滤器里的序号），或一处失效的修改。 */
export type BaseSelection = { kind: "rule"; index: number } | { kind: "edit"; id: string };

/** 物品选择器正在编辑的条件、跳过物品或特效来源。 */
export type PickerTarget = "rule" | "skipped" | { kind: "effect-source"; ruleId: string; itemIds?: string[] };

export type EditorDialog = "saveName" | "nameDescription" | "discard" | "confirmHighValueHide";

export type SoundPackImportMode = "audioAndMappings" | "audioOnly";
export type SoundPackMergeMode = "merge" | "replace";
export type SoundPackConflictMode = "rename" | "overwrite";
export type RuleImportMissingSoundMode = "fallback" | "keep";
export type RuleImportPosition = "afterCurrent" | "append";

export type ManagerDialogKind = "nameDescription" | "remove" | "uninstall";
export type ManagerDialog = { kind: ManagerDialogKind; scheme: LocalScheme };

export type ShareDetails = {
  server: GameServer;
  name: string;
  description: string;
  league: string | null;
  gameVersion?: string;
  hasServer: boolean;
  needsLeague: boolean;
  conflict: string | null;
  catalog: LeagueCatalog;
};

export type DownloadOffer = { source: string; label: string };

/** 方案包导入前，后端对包里一个方案的判断。`index` 是包内下标。 */
export type SchemePlan =
  | { state: "new"; index: number; name: string; rules: number; /** 本机有同名方案时，后端给的空闲名称。 */ conflict: string | null }
  | { state: "latest"; index: number; name: string }
  /** 同一个方案 ID，内容不同。`blocked` 表示包里的名称已被本机另一个方案占用。 */
  | { state: "update"; index: number; name: string; localName: string; blocked: boolean }
  /** 同一个方案 ID 在另一个服务器，只能跳过或另存为副本。 */
  | { state: "foreign"; index: number; name: string; localName: string };

/** 后端对包里一份基础过滤器的判断。`source` 是本机那份的来源说明。 */
export type BasePlan =
  | { state: "bound"; index: number; name: string; source: string }
  | { state: "current"; index: number; name: string }
  | { state: "same"; index: number; name: string; source: string }
  | { state: "seedDownload"; index: number; name: string; source: string; version: string }
  /** 非下载来源的基础过滤器与本机同名且内容不同。 */
  | { state: "conflict"; index: number; name: string; source: string; canOverwrite: boolean; suggestedName: string }
  | { state: "copy"; index: number; name: string };

export type PackagePlan = {
  server: GameServer;
  schemes: SchemePlan[];
  bases: BasePlan[];
  /** 包里自定义音效的文件数。 */
  sounds: number;
  /** 有需要用户决定或确认的事项。 */
  review: boolean;
  /** 包里的赛季在本机已不存在。 */
  needsLeague: boolean;
};

/** 选好方案包后后端返回的内容。 */
export type PickedPackage = {
  path: string;
  title: string | null;
  /** 当前所在的服务器；与包不一致时导入后会切换过去。 */
  current: GameServer;
  plan: PackagePlan;
  catalog: LeagueCatalog;
};

/** 非下载来源的基础过滤器同名冲突时的处理方式。 */
export type BaseDecision =
  | { mode: "local" }
  | { mode: "overwrite" }
  | { mode: "rename"; name: string };

/** 传给后端的导入选择，下标都是包内下标。 */
export type PackageDecisions = {
  league?: string;
  names: Record<number, string>;
  schemeSkips: number[];
  schemeCopies: number[];
  baseDecisions: Record<number, BaseDecision>;
};

/** 导入方案包的确认框：包的内容和用户做出的选择。 */
export type PackageImport = {
  path: string;
  title: string;
  current: GameServer;
  plan: PackagePlan;
  catalog: LeagueCatalog;
  league: string;
  /** 另起的方案名称，按包内下标。 */
  names: Record<number, string>;
  /** 选择跳过、另存为副本的方案。 */
  skips: number[];
  copies: number[];
  /** 同名基础过滤器的处理方式，按包内下标。 */
  baseDecisions: Record<number, BaseDecision>;
};

export type ItemPickerToggle = { ids: string[]; checked: boolean; label: string; key: string; categoryPath?: string[] };

/** 生成预览的返回结构（后端 `preview` 命令）。 */
export type Generated = {
  filterFile: string;
  fileName: string;
  baselineFile: string;
  appliedRules: Array<{ ruleId: string; ruleName: string; itemCount: number }>;
  safetyReport: {
    passed: boolean;
    warnings: string[];
    coveredRules?: Array<{ ruleId: string; ruleName: string }>;
    unknownItems: number;
    unpricedItems: number;
    ambiguousItems: number;
    hiddenHighValueItems: string[];
    /** 基础过滤器里让游戏拒绝加载的问题，带着最终文本里的行号。 */
    baselineIssues: string[];
    coveredItems: number;
    catalogSize: number;
  };
  market: MarketSnapshot;
};
