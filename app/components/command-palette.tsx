"use client";

import { Command } from "cmdk";
import {
  ArrowLeft,
  BookmarkCheck,
  BookmarkPlus,
  Bot,
  ClipboardPaste,
  Copy,
  Eraser,
  ExternalLink,
  Eye,
  FileArchive,
  FileInput,
  FilePen,
  Globe,
  Layers,
  ListX,
  Megaphone,
  PackagePlus,
  PackageSearch,
  PanelRight,
  Plus,
  RefreshCw,
  Regex,
  Save,
  Search,
  Settings2,
  Share2,
  Sparkles,
  Volume2,
  type LucideIcon,
} from "lucide-react";

import { UI_LOCALES, UI_LOCALE_AUTONYMS } from "../../lib/i18n/locale";
import { useI18n } from "../hooks/use-i18n";
import { scrollToModule } from "../hooks/navigation";
import { requestLeaveEditor } from "../hooks/use-shortcuts";
import { aiShownForViewport, inspectorShownForViewport, toggleAiForViewport, toggleInspectorForViewport, useAppStore } from "../state/store";
import { scrollToSoundsModule } from "./editor/sound-module";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Kbd } from "./ui/kbd";

type CommandEntry = {
  id: string;
  label: string;
  group: string;
  icon: LucideIcon;
  keywords?: string;
  shortcut?: string[];
  run: () => void;
};

/** Ctrl+K 命令面板：按当前视图列出可执行的操作，也能搜索规则和方案。 */
export function CommandPalette() {
  const { t, setUiLocale } = useI18n();
  const open = useAppStore((state) => state.paletteOpen);
  const setOpen = useAppStore((state) => state.setPaletteOpen);

  // 命令列表很轻，每次渲染按 store 当前的快照直接生成；面板打开期间是模态的，数据不会变。
  function buildGroups() {
    const state = useAppStore.getState();
    const gUi = t("common.palette.group.ui");
    const gLang = t("common.palette.group.language");
    const gScheme = t("common.palette.group.scheme");
    const gMarket = t("common.palette.group.market");
    const gOpenScheme = t("common.palette.group.openScheme");
    const gRegex = t("common.palette.group.regex");
    const gEdit = t("common.palette.group.edit");
    const gRules = t("common.palette.group.rules");
    const gGotoRule = t("common.palette.group.gotoRule");

    const commands: CommandEntry[] = [
      {
        id: "inspector",
        label: inspectorShownForViewport() ? t("common.inspector.collapse") : t("common.inspector.expand"),
        group: gUi,
        icon: PanelRight,
        shortcut: ["Ctrl", "\\"],
        run: toggleInspectorForViewport,
      },
      {
        id: "ai-assistant",
        label: aiShownForViewport() ? t("common.aiDock.collapse") : t("common.aiDock.expand"),
        group: gUi,
        icon: Bot,
        shortcut: ["Ctrl", "Shift", "A"],
        run: toggleAiForViewport,
      },
      {
        id: "ai-settings",
        label: t("common.palette.cmd.aiSettings"),
        group: gUi,
        icon: Settings2,
        run: () => useAppStore.getState().setAiSettingsOpen(true),
      },
      {
        id: "announcements",
        label: t("common.palette.cmd.announcements"),
        group: gUi,
        keywords: t("common.palette.keywords.announcements"),
        icon: Megaphone,
        run: () => useAppStore.getState().openAnnouncements("all"),
      },
      {
        id: "update",
        label: t("common.palette.cmd.checkUpdate"),
        group: gUi,
        icon: RefreshCw,
        run: () => window.dispatchEvent(new Event("poe2:check-update")),
      },
      ...UI_LOCALES.map((entry) => ({
        id: `locale-${entry}`,
        label: t("common.palette.cmd.switchLanguage", { name: UI_LOCALE_AUTONYMS[entry] }),
        group: gLang,
        keywords: `${UI_LOCALE_AUTONYMS[entry]} ${entry} ${t("common.palette.keywords.language")}`,
        icon: Globe,
        run: () => setUiLocale(entry),
      })),
    ];
    if (state.view === "manager") {
      const library = state.library;
      commands.push(
        {
          id: "regex-tool",
          label: t("common.palette.cmd.openRegex"),
          group: gUi,
          keywords: t("common.palette.keywords.regexTool"),
          icon: Regex,
          run: () => state.setView("regex"),
        },
        {
          id: "import",
          label: t("common.palette.cmd.importShare"),
          group: gScheme,
          icon: ClipboardPaste,
          run: () => state.patchManager({ importOpen: true }),
        },
        {
          id: "import-package",
          label: t("common.palette.cmd.importPackage"),
          group: gScheme,
          icon: PackagePlus,
          run: () => void state.pickPackage(),
        },
        {
          id: "export-package",
          label: t("common.palette.cmd.exportPackage"),
          group: gScheme,
          icon: FileArchive,
          run: () => state.openExport(),
        },
      );
      if (library) {
        commands.push({
          id: "new",
          label: t("common.palette.cmd.newScheme"),
          group: gScheme,
          icon: Plus,
          run: () => void state.openDraft(null, library.server),
        });
        for (const league of new Set(library.schemes.map((scheme) => scheme.profile.league))) {
          commands.push({
            id: `refresh-${league}`,
            label: t("common.palette.cmd.refreshMarket", { league: league || t("common.palette.cmd.pendingLeague") }),
            group: gMarket,
            icon: RefreshCw,
            run: () => void state.refreshLeagueMarket(league),
          });
        }
        for (const scheme of library.schemes) {
          commands.push({
            id: `open-${scheme.id}`,
            label: t("common.palette.cmd.openScheme", { name: scheme.name }),
            group: gOpenScheme,
            keywords: scheme.profile.league,
            icon: FilePen,
            run: () => void state.openDraft(scheme, library.server),
          });
        }
      }
    } else if (state.view === "regex") {
      commands.push(
        { id: "back", label: t("common.palette.cmd.backToManager"), group: gUi, icon: ArrowLeft, shortcut: ["Alt", "←"], run: () => state.setView("manager") },
        { id: "save-conditions", label: t("common.palette.cmd.saveConditions"), group: gRegex, icon: BookmarkPlus, run: () => state.setSavedDialog({ kind: "save" }) },
        { id: "copy-regex", label: t("common.palette.cmd.copyRegex"), group: gRegex, icon: Copy, run: () => void state.copyRegex() },
        { id: "open-trade", label: t("common.palette.cmd.openTrade"), group: gRegex, icon: ExternalLink, run: () => void state.openTradeMarket() },
        { id: "reset-regex", label: t("common.palette.cmd.resetRegex"), group: gRegex, icon: Eraser, run: state.resetRegex },
      );
      for (const saved of state.savedConditions ?? []) {
        commands.push({
          id: `apply-saved-${saved.id}`,
          label: t("common.palette.cmd.applySaved", { item: t(`regex.toolbar.items.${saved.item}`), name: saved.name }),
          group: gRegex,
          icon: BookmarkCheck,
          run: () => state.applySavedConditions(saved.id),
        });
      }
    } else {
      commands.push(
        { id: "save", label: t("common.palette.cmd.saveScheme"), group: gScheme, icon: Save, shortcut: ["Ctrl", "S"], run: state.requestSave },
        {
          id: "preview",
          label: t("common.palette.cmd.preview"),
          group: gScheme,
          icon: Eye,
          shortcut: ["Ctrl", "Enter"],
          run: () => void state.generate(),
        },
        { id: "back", label: t("common.palette.cmd.backToManager"), group: gScheme, icon: ArrowLeft, shortcut: ["Alt", "←"], run: requestLeaveEditor },
        {
          id: "base-filter",
          label: state.baseFilterOpen ? t("common.palette.cmd.collapseBase") : t("common.palette.cmd.expandBase"),
          group: gEdit,
          icon: Layers,
          run: () => {
            state.setBaseFilterOpen(true);
            scrollToModule("base");
          },
        },
        { id: "skipped", label: t("common.palette.cmd.editSkipped"), group: gEdit, icon: ListX, run: () => state.openPicker("skipped") },
        {
          id: "unified-sounds",
          label: state.soundModuleOpen ? t("common.palette.cmd.collapseUnifiedSounds") : t("common.palette.cmd.expandUnifiedSounds"),
          group: gEdit,
          keywords: t("common.palette.keywords.unifiedSounds"),
          icon: Volume2,
          run: () => {
            const next = !state.soundModuleOpen;
            state.setSoundModuleOpen(next);
            if (next) scrollToSoundsModule();
          },
        },
        {
          id: "import-sound-pack",
          label: t("common.palette.cmd.importSoundPack"),
          group: gEdit,
          keywords: t("common.palette.keywords.unifiedSounds"),
          icon: PackagePlus,
          run: () => void state.openSoundPackImport(),
        },
        {
          id: "export-sound-pack",
          label: t("common.palette.cmd.exportSoundPack"),
          group: gEdit,
          keywords: t("common.palette.keywords.unifiedSounds"),
          icon: FileArchive,
          run: () => state.setSoundPackExportOpen(true),
        },
        {
          id: "add-rule",
          label: t("common.palette.cmd.addRule"),
          group: gRules,
          icon: Plus,
          run: () => {
            state.addRule();
            scrollToModule("rules");
          },
        },
        {
          id: "import-rule-code",
          label: t("common.palette.cmd.importRuleCode"),
          group: gRules,
          keywords: t("common.palette.keywords.ruleCode"),
          icon: FileInput,
          run: () => state.setRuleCodeImportOpen(true),
        },
      );
      if (state.profile.rules.length > 0) {
        commands.push({
          id: "export-rule-code",
          label: t("common.palette.cmd.exportRuleCode"),
          group: gRules,
          keywords: t("common.palette.keywords.ruleCode"),
          icon: Share2,
          run: () => state.setRuleCodeExportOpen(true),
        });
      }
      if (state.activeRuleId) {
        if (!state.activeBase) {
          commands.push({
            id: "copy-rule-code",
            label: t("common.palette.cmd.copyRuleCode"),
            group: gRules,
            keywords: t("common.palette.keywords.ruleCode"),
            icon: Share2,
            run: () => state.activeRuleId && void state.copySingleRuleCode(state.activeRuleId),
          });
        }
        commands.push(
          { id: "pick-items", label: t("common.palette.cmd.pickItems"), group: gRules, icon: PackageSearch, run: () => state.openPicker("rule") },
          { id: "pick-preset", label: t("common.palette.cmd.pickPreset"), group: gRules, icon: Sparkles, run: () => state.setPresetGalleryOpen(true) },
        );
      }
      for (const rule of state.profile.rules) {
        commands.push({
          id: `goto-${rule.id}`,
          label: t("common.palette.cmd.gotoRule", { name: rule.name }),
          group: gGotoRule,
          keywords: [
            rule.enabled ? t("common.palette.keywords.ruleEnabled") : t("common.palette.keywords.ruleDisabled"),
            rule.hidden ? t("common.palette.keywords.ruleHidden") : t("common.palette.keywords.ruleShown"),
          ].join(" "),
          icon: Sparkles,
          run: () => {
            state.setActiveRuleId(rule.id);
            scrollToModule("rules");
          },
        });
      }
    }
    const grouped = new Map<string, CommandEntry[]>();
    for (const command of commands) {
      const list = grouped.get(command.group);
      if (list) list.push(command);
      else grouped.set(command.group, [command]);
    }
    return [...grouped];
  }

  const groups = buildGroups();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent hideClose className="max-w-xl gap-0 overflow-hidden p-0">
        <DialogTitle className="sr-only">{t("common.palette.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("common.palette.description")}</DialogDescription>
        <Command loop label={t("common.palette.title")} className="flex flex-col overflow-hidden bg-surface-2 text-ink">
          <div className="flex h-12 items-center gap-2.5 border-b border-line px-4">
            <Search aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
            <Command.Input
              autoFocus
              className="h-full w-full bg-transparent text-base text-ink outline-none placeholder:text-ink-faint"
              placeholder={t("common.palette.placeholder")}
            />
          </div>
          <Command.List className="max-h-80 overflow-y-auto overscroll-contain p-2">
            <Command.Empty className="py-8 text-center text-sm text-ink-muted">{t("common.palette.empty")}</Command.Empty>
            {groups.map(([group, items]) => (
              <Command.Group
                key={group}
                heading={group}
                className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-ink-faint"
              >
                {items.map((entry) => (
                  <Command.Item
                    key={entry.id}
                    value={`${entry.label} ${entry.keywords ?? ""}`}
                    onSelect={() => {
                      setOpen(false);
                      entry.run();
                    }}
                    className="group flex h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm text-ink data-[selected=true]:bg-surface-3 data-[selected=true]:text-gold-bright"
                  >
                    <entry.icon aria-hidden="true" className="size-4 shrink-0 text-ink-muted group-data-[selected=true]:text-gold" />
                    <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                    {entry.shortcut && (
                      <span className="flex shrink-0 items-center gap-1">
                        {entry.shortcut.map((key) => (
                          <Kbd key={key}>{key}</Kbd>
                        ))}
                      </span>
                    )}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
