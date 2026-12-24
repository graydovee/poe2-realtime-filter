import type { StateCreator } from "zustand";
import { toast } from "sonner";

import { explain, local, type Library, type LocalScheme } from "../../lib/desktop";
import type { GameServer } from "../../lib/types";
import { counters } from "./counters";
import { i18n } from "../i18n";
import type { AppState } from "./store";
import type {
  BaseDecision, DownloadOffer, ManagerDialog, ManagerDialogKind, PackageDecisions, PackageImport, PickedPackage, ShareDetails,
} from "./types";

export type ManagerState = {
  library: Library | undefined;
  managerBusy: boolean;
  managerError: string;
  selectedSchemeId: string | null;
  managerDialog: ManagerDialog | null;
  /** 基础过滤器缺失时的下载来源，按提示名索引。 */
  baseOffers: Record<string, DownloadOffer[]>;
  importOpen: boolean;
  shareCode: string;
  importName: string;
  importTarget: ShareDetails | null;
  importLeague: string;
  /** 剪贴板不可用时，把分享码显示在这里供手动复制。 */
  shareOutput: string;
  directoryDraft: string | undefined;
  directoryError: string;
  intervalDraft: string | undefined;
  removeFile: boolean;
  /** 每次收到 `local-refresh` 递增，用来重新读取下载来源。 */
  refreshTick: number;
  /** 导出方案包的对话框：选中的方案和可选的包名称。 */
  exportOpen: boolean;
  exportIds: string[];
  exportTitle: string;
  /** 待确认的方案包导入。 */
  packageImport: PackageImport | null;
};

export type ManagerActions = {
  reloadLibrary: () => Promise<void>;
  /** 包一层统一的忙碌态与错误处理，结束后重新读取过滤器方案。 */
  runManager: (action: () => Promise<void>) => Promise<void>;
  selectServer: (server: GameServer) => Promise<void>;
  saveDirectory: (path: string | null) => Promise<void>;
  updateSettings: (intervalMinutes: number, paused: boolean) => Promise<void>;
  setAutostart: (enabled: boolean) => Promise<void>;
  setAutoUpdate: (enabled: boolean) => Promise<void>;
  setSelectedSchemeId: (id: string | null) => void;
  openManagerDialog: (kind: ManagerDialogKind, scheme: LocalScheme) => void;
  setManagerDialog: (dialog: ManagerDialog | null) => void;
  confirmManagerDialog: () => Promise<void>;
  /** 保存方案的名称和描述，成功后刷新过滤器方案并同步编辑器里的名称。失败时抛出错误信息。 */
  updateSchemeInfo: (id: string, name: string, description: string) => Promise<void>;
  installScheme: (scheme: LocalScheme) => Promise<void>;
  copyScheme: (id: string) => Promise<void>;
  shareScheme: (scheme: LocalScheme) => Promise<void>;
  downloadZip: (scheme: LocalScheme) => Promise<void>;
  pickFilterDirectory: (current: string) => Promise<void>;
  refreshLeagueMarket: (league: string) => Promise<void>;
  /** 解析导入框里的分享码；服务器或赛季不一致时先进入确认对话框。 */
  inspectShare: () => Promise<void>;
  importShare: (server: GameServer, league?: string) => Promise<void>;
  downloadBase: (scheme: LocalScheme, hint: string, source: string, label: string) => Promise<void>;
  /** 打开导出方案包的对话框；带方案时预先选中它。 */
  openExport: (scheme?: LocalScheme) => void;
  exportSelected: () => Promise<void>;
  /** 直接导出一个方案。 */
  exportPackage: (scheme: LocalScheme) => Promise<void>;
  /** 选择方案包；没有需要决定的事项时直接导入。 */
  pickPackage: () => Promise<void>;
  importPackage: () => Promise<void>;
  patchManager: (patch: Partial<ManagerState>) => void;
};

export type ManagerSlice = ManagerState & ManagerActions;

/** 导入前的默认选择：重名的新方案用后端给的空闲名称，同名基础过滤器默认使用本机。 */
function packageImportFrom(picked: PickedPackage): PackageImport {
  const names: Record<number, string> = {};
  for (const scheme of picked.plan.schemes) {
    if (scheme.state === "new" && scheme.conflict) names[scheme.index] = scheme.conflict;
  }
  const baseDecisions: Record<number, BaseDecision> = {};
  for (const base of picked.plan.bases) {
    if (base.state === "conflict") baseDecisions[base.index] = { mode: "local" };
  }
  return {
    path: picked.path,
    title: picked.title ?? "",
    current: picked.current,
    plan: picked.plan,
    catalog: picked.catalog,
    league: picked.catalog.defaultLeague,
    names,
    skips: [],
    copies: [],
    baseDecisions,
  };
}

function decisionsFrom(state: PackageImport): PackageDecisions {
  return {
    league: state.plan.needsLeague ? state.league || undefined : undefined,
    names: state.names,
    schemeSkips: state.skips,
    schemeCopies: state.copies,
    baseDecisions: state.baseDecisions,
  };
}

function toastOutcome(state: PackageImport) {
  let added = 0;
  let updated = 0;
  let stored = 0;
  for (const scheme of state.plan.schemes) {
    if (state.copies.includes(scheme.index) || scheme.state === "new") added += 1;
    else if (scheme.state === "update" && !scheme.blocked && !state.skips.includes(scheme.index)) updated += 1;
  }
  for (const base of state.plan.bases) {
    const decision = state.baseDecisions[base.index];
    const wrote =
      base.state === "copy" ||
      base.state === "seedDownload" ||
      (base.state === "conflict" && (decision?.mode === "overwrite" || decision?.mode === "rename"));
    if (wrote) stored += 1;
  }
  const parts = [
    added ? i18n.t("manager.toast.outcomeAdded", { count: added }) : "",
    updated ? i18n.t("manager.toast.outcomeUpdated", { count: updated }) : "",
    stored ? i18n.t("manager.toast.outcomeStored", { count: stored }) : "",
  ].filter(Boolean);
  toast.success(parts.length ? i18n.t("manager.toast.outcomeSuccess", { parts: parts.join(i18n.t("manager.toast.clauseJoiner")) }) : i18n.t("manager.toast.outcomeLatest"));
}

export const createManagerSlice: StateCreator<AppState, [], [], ManagerSlice> = (set, get) => {
  /** 确认后的分享码导入。直接导入和从确认框导入共用。 */
  const importConfirmed = async (server: GameServer, league?: string) => {
    const { shareCode, importName } = get();
    const { missing, ignored } = await local<{ missing: string[]; ignored: number }>("scheme_import", {
      code: shareCode,
      name: importName.trim() || null,
      server,
      league: league || null,
    });
    set({ shareCode: "", importName: "", importTarget: null, importOpen: false, intervalDraft: undefined });
    const note = missing.length
      ? i18n.t("manager.toast.shareImportedMissing", { missing: missing.join(i18n.t("manager.toast.listJoiner")) })
      : i18n.t("manager.toast.shareImported");
    toast.success(ignored > 0 ? i18n.t("manager.toast.shareImportedIgnored", { note, count: ignored }) : note);
  };

  return {
  library: undefined,
  managerBusy: false,
  managerError: "",
  selectedSchemeId: null,
  managerDialog: null,
  baseOffers: {},
  importOpen: false,
  shareCode: "",
  importName: "",
  importTarget: null,
  importLeague: "",
  shareOutput: "",
  directoryDraft: undefined,
  directoryError: "",
  intervalDraft: undefined,
  removeFile: false,
  refreshTick: 0,
  exportOpen: false,
  exportIds: [],
  exportTitle: "",
  packageImport: null,

  reloadLibrary: async () => {
    const version = ++counters.library;
    try {
      const value = await local<Library>("library");
      if (version === counters.library) set({ library: value });
    } catch (cause) {
      if (version === counters.library) set({ managerError: explain(cause) });
    }
  },

  runManager: async (action) => {
    set({ managerBusy: true, managerError: "" });
    try {
      await action();
    } catch (cause) {
      set({ managerError: explain(cause) });
    } finally {
      await get().reloadLibrary();
      set({ managerBusy: false });
    }
  },

  selectServer: async (server) => {
    await get().runManager(async () => {
      await local("select_server", { server });
      set({ intervalDraft: undefined });
    });
  },

  saveDirectory: async (path) => {
    await get().runManager(async () => {
      set({ directoryError: "" });
      try {
        await local("save_filter_directory", { directory: path });
        set({ directoryDraft: undefined });
        toast.success(path === null ? i18n.t("manager.toast.directoryReset") : i18n.t("manager.toast.directorySaved"));
      } catch (cause) {
        set({ directoryError: explain(cause) });
      }
    });
  },

  updateSettings: async (intervalMinutes, paused) => {
    const { library } = get();
    if (!library) return;
    await get().runManager(async () => {
      await local("save_settings", { server: library.server, intervalMinutes, paused });
      set({ intervalDraft: undefined });
      toast.success(i18n.t("manager.toast.settingsSaved"));
    });
  },

  setAutostart: async (enabled) => {
    await get().runManager(async () => {
      await local("set_autostart", { enabled });
      toast.success(i18n.t(enabled ? "manager.toast.autostartOn" : "manager.toast.autostartOff"));
    });
  },

  setAutoUpdate: async (enabled) => {
    await get().runManager(async () => {
      await local("set_auto_update", { enabled });
      toast.success(i18n.t(enabled ? "manager.toast.autoUpdateOn" : "manager.toast.autoUpdateOff"));
    });
  },

  setSelectedSchemeId: (selectedSchemeId) => set({ selectedSchemeId }),

  openManagerDialog: (kind, scheme) =>
    set({ managerDialog: { kind, scheme }, managerError: "", removeFile: false }),

  setManagerDialog: (managerDialog) => set({ managerDialog }),

  updateSchemeInfo: async (id, name, description) => {
    set({ managerBusy: true, managerError: "" });
    try {
      await local("scheme_update_info", { id, name, description });
    } catch (cause) {
      await get().reloadLibrary();
      set({ managerBusy: false });
      throw new Error(explain(cause));
    }
    await get().reloadLibrary();
    set({ managerBusy: false, managerDialog: null });
    const saved = get().library?.schemes.find((scheme) => scheme.id === id);
    if (saved && get().schemeId === id) set({ schemeName: saved.name, schemeDescription: saved.description });
    toast.success(i18n.t("manager.toast.infoUpdated"));
  },

  confirmManagerDialog: async () => {
    const dialog = get().managerDialog;
    if (!dialog) return;
    const { kind, scheme } = dialog;
    await get().runManager(async () => {
      if (kind === "uninstall") {
        await local("scheme_uninstall", { id: scheme.id });
        toast.success(i18n.t("manager.toast.uninstalled"));
      } else if (kind === "remove") {
        const removeFile = get().removeFile;
        await local("scheme_remove", { id: scheme.id, removeFile });
        toast.success(i18n.t(scheme.installed && !removeFile ? "manager.toast.removedKeepFile" : "manager.toast.removed"));
        if (get().selectedSchemeId === scheme.id) set({ selectedSchemeId: null });
      }
      set({ managerDialog: null });
    });
  },

  installScheme: async (scheme) => {
    await get().runManager(() => local("scheme_install", { id: scheme.id }));
  },

  copyScheme: async (id) => {
    await get().runManager(async () => {
      await local("scheme_copy", { id });
      toast.success(i18n.t("manager.toast.copied"));
    });
  },

  /** 优先复制到剪贴板；剪贴板不可用时把分享码显示出来供手动复制。 */
  shareScheme: async (scheme) => {
    await get().runManager(async () => {
      const code = await local<string>("scheme_share", { id: scheme.id });
      try {
        await navigator.clipboard.writeText(code);
        set({ shareOutput: "" });
        toast.success(i18n.t("manager.toast.shareCopied"));
      } catch {
        set({ shareOutput: code });
      }
    });
  },

  downloadZip: async (scheme) => {
    await get().runManager(async () => {
      if (await local<boolean>("scheme_download", { id: scheme.id })) toast.success(i18n.t("manager.toast.zipSaved", { name: scheme.name }));
    });
  },

  /** 打开系统目录选择框，选中的目录先填进输入框，保存后才生效。 */
  pickFilterDirectory: async (current) => {
    await get().runManager(async () => {
      set({ directoryError: "" });
      const picked = await local<string | null>("pick_filter_directory", { current });
      if (picked) set({ directoryDraft: picked });
    });
  },

  refreshLeagueMarket: async (league) => {
    await get().runManager(async () => {
      await local("refresh_market", { server: get().library?.server, league: league || null });
      toast.success(i18n.t("manager.toast.marketRefreshed"));
    });
  },

  inspectShare: async () => {
    const { library, shareCode, importName } = get();
    if (!library) return;
    await get().runManager(async () => {
      const target = await local<ShareDetails>("inspect_share", {
        code: shareCode,
        server: library.server,
        name: importName.trim() || null,
      });
      if (target.server !== library.server || target.needsLeague || target.conflict) {
        set({
          importLeague: target.needsLeague ? target.catalog.defaultLeague : "",
          importName: target.conflict ?? importName,
          importTarget: target,
        });
      } else {
        await importConfirmed(target.server);
      }
    });
  },

  /** 从确认框发起的导入也走统一的忙碌态和错误提示。 */
  importShare: (server, league) => get().runManager(() => importConfirmed(server, league)),

  downloadBase: async (scheme, hint, source, label) => {
    await get().runManager(async () => {
      toast.info(i18n.t("manager.toast.downloadingBase", { label }));
      try {
        await local("scheme_download_base", { id: scheme.id, source });
        toast.success(i18n.t("manager.toast.downloadedBase", { name: scheme.name }));
      } catch (cause) {
        throw new Error(`${hint}: ${explain(cause)}`);
      }
    });
  },

  openExport: (scheme) =>
    set({ exportOpen: true, exportIds: scheme ? [scheme.id] : [], exportTitle: "", managerError: "" }),

  exportSelected: async () => {
    const { exportIds: ids, exportTitle } = get();
    if (!ids.length) return;
    await get().runManager(async () => {
      if (await local<boolean>("scheme_export_package", { ids, title: exportTitle.trim() || null })) {
        set({ exportOpen: false });
        toast.success(i18n.t("manager.toast.packageSaved"));
      }
    });
  },

  exportPackage: (scheme) =>
    get().runManager(async () => {
      if (await local<boolean>("scheme_export_package", { ids: [scheme.id], title: null })) {
        toast.success(i18n.t("manager.toast.packageSavedNamed", { name: scheme.name }));
      }
    }),

  pickPackage: () =>
    get().runManager(async () => {
      const picked = await local<PickedPackage | null>("pick_scheme_package");
      if (!picked) return;
      // 导入到另一个服务器也要确认一次。
      if (picked.plan.review || picked.plan.server !== picked.current) {
        set({ packageImport: packageImportFrom(picked) });
        return;
      }
      const state = packageImportFrom(picked);
      await local("scheme_import_package", { path: state.path, decisions: decisionsFrom(state) });
      toastOutcome(state);
    }),

  importPackage: async () => {
    const state = get().packageImport;
    if (!state) return;
    await get().runManager(async () => {
      await local("scheme_import_package", { path: state.path, decisions: decisionsFrom(state) });
      set({ packageImport: null, intervalDraft: undefined });
      toastOutcome(state);
    });
  },

  patchManager: (patch) => set(patch),
  };
};
