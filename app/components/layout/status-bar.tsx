"use client";

import { formatDateTime } from "../../../lib/i18n/locale";
import { marketSource } from "../../../lib/pricing";
import { STASH_REGEX_DATA } from "../../../lib/stash-regex-data";
import { useI18n } from "../../hooks/use-i18n";
import { effectiveRegexLocale, useAppStore, useEditorMarket } from "../../state/store";
import { StatusDot } from "../ui/badge";
import { Kbd } from "../ui/kbd";

function ManagerStatus() {
  const { t } = useI18n();
  const library = useAppStore((state) => state.library);
  if (!library) return <span>{t("common.statusBar.loadingSchemes")}</span>;
  const installed = library.schemes.filter((scheme) => scheme.installed).length;
  return (
    <span className="truncate">
      {t(library.settings.paused ? "common.statusBar.managerSummaryPaused" : "common.statusBar.managerSummary", {
        total: library.schemes.length,
        installed,
        interval: library.settings.intervalMinutes,
      })}
    </span>
  );
}

function EditorStatus() {
  const { t, locale } = useI18n();
  const { selected } = useEditorMarket();
  const usable = Boolean(selected.rates);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <StatusDot tone={usable ? "sage" : "muted"} />
      <span className="truncate">
        {usable
          ? t("common.statusBar.marketStatus", {
              source: marketSource(selected, locale),
              time: formatDateTime(selected.capturedAt, locale),
            })
          : t("common.statusBar.noMarket")}
      </span>
    </span>
  );
}

function RegexStatus() {
  const { t } = useI18n();
  const regexLoc = useAppStore(effectiveRegexLocale);
  return (
    <span className="truncate">
      {t("common.statusBar.regexData", {
        version: STASH_REGEX_DATA.version,
        locale: t(`regex.toolbar.regexLang.${regexLoc}`),
      })}
    </span>
  );
}

export function StatusBar() {
  const { t } = useI18n();
  const view = useAppStore((state) => state.view);
  return (
    <footer className="flex h-(--status-bar-height) shrink-0 items-center gap-3 border-t border-line bg-bg pr-3 pl-4 text-xs whitespace-nowrap text-ink-faint">
      <div className="min-w-0 flex-1">
        {view === "editor" ? <EditorStatus /> : view === "regex" ? <RegexStatus /> : <ManagerStatus />}
      </div>
      {view === "editor" && (
        <div className="hidden shrink-0 items-center gap-4 lg:flex">
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            {t("common.statusBar.shortcutSwitchRule")}
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Ctrl</Kbd>
            <Kbd>S</Kbd>
            {t("common.statusBar.shortcutSave")}
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Ctrl</Kbd>
            <Kbd>Enter</Kbd>
            {t("common.statusBar.shortcutPreview")}
          </span>
        </div>
      )}
    </footer>
  );
}
