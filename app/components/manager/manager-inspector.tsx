"use client";

import { useId } from "react";
import {
  ArrowLeft,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  FilePen,
  PackageOpen,
  PackagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
} from "lucide-react";

import { getServerLabel, local, type Library, type LocalScheme } from "../../../lib/desktop";
import { formatMarketTimeFull } from "../../../lib/time";
import type { GameServer } from "../../../lib/types";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import type { DownloadOffer } from "../../state/types";
import { Alert } from "../ui/alert";
import { Badge, StatusDot } from "../ui/badge";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { Panel } from "../ui/panel";
import { Switch } from "../ui/switch";
import { Tooltip } from "../ui/tooltip";
import { baseLabel, missingBaseHint, schemeIssue, schemeTone } from "./scheme-meta";

function SchemeRules({ scheme }: { scheme: LocalScheme }) {
  const { t } = useI18n();
  const rules = scheme.profile.rules ?? [];
  if (!rules.length) return <p className="text-sm text-ink-muted">{t("manager.inspector.noCustomRules")}</p>;
  return (
    <ol className="space-y-1">
      {rules.map((rule, index) => (
        <li key={rule.id} className="flex min-w-0 items-center gap-2 text-sm">
          <span className="w-4 shrink-0 text-right font-mono text-xs text-ink-faint">{index + 1}</span>
          <span
            className={rule.enabled ? "min-w-0 truncate text-ink" : "min-w-0 truncate text-ink-faint line-through"}
            title={rule.name}
          >
            {rule.name}
          </span>
          {rule.hidden ? (
            <EyeOff aria-label={t("manager.inspector.hideMatchedAria")} className="size-3.5 shrink-0 text-ember" />
          ) : (
            rule.enabled && <Eye aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
          )}
        </li>
      ))}
    </ol>
  );
}

function SchemeDetail({ scheme, server, busy, offers }: {
  scheme: LocalScheme;
  server: GameServer;
  busy: boolean;
  offers?: DownloadOffer[];
}) {
  const { t, locale } = useI18n();
  const installScheme = useAppStore((state) => state.installScheme);
  const openManagerDialog = useAppStore((state) => state.openManagerDialog);
  const openDraft = useAppStore((state) => state.openDraft);
  const copyScheme = useAppStore((state) => state.copyScheme);
  const shareScheme = useAppStore((state) => state.shareScheme);
  const downloadZip = useAppStore((state) => state.downloadZip);
  const downloadBase = useAppStore((state) => state.downloadBase);
  const runManager = useAppStore((state) => state.runManager);
  const exportPackage = useAppStore((state) => state.exportPackage);

  const issue = schemeIssue(scheme.status, scheme.statusKind, locale);
  const missingBase = missingBaseHint(scheme);
  const rules = scheme.profile.rules ?? [];
  const marketTime = formatMarketTimeFull(scheme.installed?.marketCapturedAt, locale);
  // 文件路径一律不显示：它们对判断方案状态没有帮助，还会把版面撑坏。
  const rows: Array<[string, string]> = [
    [t("manager.inspector.detail.league"), scheme.profile.league || t("manager.list.pendingLeague")],
    [t("manager.inspector.detail.baseFilter"), baseLabel(scheme.profile.baseFilter, scheme.profile.baseFilterHint, locale)],
    [t("manager.inspector.detail.rules"), t("manager.inspector.detail.rulesSummary", { total: rules.length, enabled: rules.filter((rule) => rule.enabled).length, hidden: rules.filter((rule) => rule.hidden).length })],
    ...(marketTime ? [[t("manager.inspector.detail.marketTime"), marketTime] as [string, string]] : []),
  ];

  return (
    <div>
      <div className="flex min-w-0 items-start gap-2">
        <StatusDot tone={schemeTone(scheme)} className="mt-1.5" />
        <h3 className="min-w-0 text-base leading-snug font-semibold break-words text-ink">{scheme.name}</h3>
      </div>
      {scheme.description && (
        <p className="mt-2 pl-3.5 text-sm leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{scheme.description}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5 pl-3.5">
        <Badge>{getServerLabel(server, locale)}</Badge>
        <Badge tone={scheme.installed ? "sage" : "muted"}>{scheme.installed ? t("manager.row.installed") : t("manager.row.notInstalled")}</Badge>
      </div>

      {missingBase && (
        <Alert tone="ember" title={t("manager.inspector.detail.missingBaseTitle", { hint: missingBase })} className="mt-4">
          {offers?.length
            ? offers.map((offer) => (
                <button
                  key={offer.source}
                  type="button"
                  disabled={busy}
                  onClick={() => void downloadBase(scheme, missingBase, offer.source, offer.label)}
                  className="mr-3 cursor-pointer text-gold-bright underline underline-offset-4 hover:text-gold-press disabled:opacity-50"
                >
                  {t("manager.row.downloadFrom", { label: offer.label })}
                </button>
              ))
            : t("manager.inspector.detail.missingBaseFallback")}
        </Alert>
      )}
      {issue && (
        <Alert tone="ember" className="mt-4">
          {issue}
        </Alert>
      )}

      <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="min-w-0 text-right text-ink [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 border-t border-line pt-4">
        <h4 className="mb-2 text-xs font-medium text-ink-muted">{t("manager.inspector.detail.ruleOrder")}</h4>
        <SchemeRules scheme={scheme} />
      </div>

      {/* 分享以方案包为主：它带上基础过滤器和音效，对方导入后能直接编辑。 */}
      <div className="mt-4 space-y-2 border-t border-line pt-4">
        <h4 className="text-xs font-medium text-ink-muted">{t("manager.inspector.detail.share")}</h4>
        <Button size="lg" className="w-full" disabled={busy} onClick={() => void exportPackage(scheme)}>
          <FileArchive aria-hidden="true" />
          {t("manager.inspector.detail.exportPackage")}
        </Button>
        <p className="text-xs leading-relaxed text-ink-muted">
          {t("manager.inspector.detail.exportPackageHint")}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Tooltip label={t("manager.inspector.detail.shareCodeTooltip")}>
            <Button className="w-full" disabled={busy} onClick={() => void shareScheme(scheme)}>
              <Share2 aria-hidden="true" />
              {t("manager.inspector.detail.shareCode")}
            </Button>
          </Tooltip>
          <Tooltip label={t("manager.inspector.detail.downloadZipTooltip")}>
            <Button className="w-full" disabled={busy} onClick={() => void downloadZip(scheme)}>
              <Download aria-hidden="true" />
              {t("manager.inspector.detail.downloadZip")}
            </Button>
          </Tooltip>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button variant="primary" className="col-span-2" disabled={busy} onClick={() => void openDraft(scheme, server)}>
          <FilePen aria-hidden="true" />
          {t("manager.inspector.detail.editScheme")}
        </Button>
        {scheme.installed ? (
          <Button className="col-span-2" disabled={busy} onClick={() => openManagerDialog("uninstall", scheme)}>
            {t("manager.inspector.detail.uninstallFilter")}
          </Button>
        ) : (
          <Button className="col-span-2" disabled={busy} onClick={() => void installScheme(scheme)}>
            {t("manager.inspector.detail.installToGame")}
          </Button>
        )}
        <Button disabled={busy} onClick={() => openManagerDialog("nameDescription", scheme)}>
          <Pencil aria-hidden="true" />
          {t("manager.inspector.detail.nameAndDesc")}
        </Button>
        <Button disabled={busy} onClick={() => void copyScheme(scheme.id)}>
          <Copy aria-hidden="true" />
          {t("manager.inspector.detail.copy")}
        </Button>
        {scheme.installed && (
          <>
            <div className="flex items-center">
              <Switch
                label={t("manager.inspector.detail.autoRefresh")}
                checked={scheme.autoRefresh}
                disabled={busy}
                onCheckedChange={(enabled) => void runManager(() => local("scheme_auto", { id: scheme.id, enabled }))}
              />
            </div>
            <Button variant="ghost" disabled={busy} onClick={() => void installScheme(scheme)}>
              <RefreshCw aria-hidden="true" />
              {t("manager.inspector.detail.regenerate")}
            </Button>
          </>
        )}
        <Button variant="danger" className="col-span-2" disabled={busy} onClick={() => openManagerDialog("remove", scheme)}>
          <Trash2 aria-hidden="true" />
          {t("manager.inspector.detail.deleteScheme")}
        </Button>
      </div>
    </div>
  );
}

function Overview({ library, busy, server }: { library: Library; busy: boolean; server: GameServer }) {
  const { t } = useI18n();
  const openDraft = useAppStore((state) => state.openDraft);
  const setSelectedSchemeId = useAppStore((state) => state.setSelectedSchemeId);
  const patch = useAppStore((state) => state.patchManager);
  const pickPackage = useAppStore((state) => state.pickPackage);
  const openExport = useAppStore((state) => state.openExport);
  const installed = library.schemes.filter((scheme) => scheme.installed).length;
  const attention = library.schemes.filter((scheme) => schemeTone(scheme) === "ember").length;
  return (
    <div>
      <h3 className="text-sm font-semibold text-ink">{t("manager.inspector.overview.title")}</h3>
      <p className="mt-1 text-sm leading-relaxed text-ink-muted">{t("manager.inspector.overview.desc")}</p>
      <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
        {([
          [t("manager.inspector.overview.total"), library.schemes.length],
          [t("manager.inspector.overview.installed"), installed],
          [t("manager.inspector.overview.attention"), attention],
        ] as Array<[string, number]>).map(([label, value]) => (
          <div key={label} className="rounded-md border border-line bg-surface-2 px-2 py-2.5">
            <dt className="text-xs text-ink-muted">{label}</dt>
            <dd className="mt-0.5 font-mono text-lg text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 grid gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void openDraft(null, server)}>
          <Plus aria-hidden="true" />
          {t("manager.toolbar.newScheme")}
        </Button>
        <Button disabled={busy} onClick={() => void pickPackage()}>
          <PackagePlus aria-hidden="true" />
          {t("manager.toolbar.importPackage")}
        </Button>
        <Button disabled={busy} onClick={() => patch({ importOpen: true })}>
          <PackageOpen aria-hidden="true" />
          {t("manager.toolbar.importShare")}
        </Button>
        <Button disabled={busy} onClick={() => openExport()}>
          <FileArchive aria-hidden="true" />
          {t("manager.toolbar.exportPackage")}
        </Button>
      </div>
      {library.schemes.length > 0 && (
        <button
          type="button"
          onClick={() => setSelectedSchemeId(library.schemes[0].id)}
          className="mt-3 w-full cursor-pointer rounded-sm py-1 text-xs text-ink-muted underline underline-offset-4 hover:text-ink"
        >
          {t("manager.inspector.overview.viewFirst")}
        </button>
      )}
    </div>
  );
}

function RefreshSettings({ library, busy }: { library: Library; busy: boolean }) {
  const { t } = useI18n();
  const intervalDraft = useAppStore((state) => state.intervalDraft);
  const patch = useAppStore((state) => state.patchManager);
  const updateSettings = useAppStore((state) => state.updateSettings);
  return (
    <Panel className="border-line/80 bg-surface-2/60" bodyClassName="p-4">
      <h3 className="text-sm font-semibold text-ink">{t("manager.inspector.refresh.title")}</h3>
      <p className="mt-1 text-sm leading-relaxed text-ink-muted">
        {t("manager.inspector.refresh.desc")}
      </p>
      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void updateSettings(Number(intervalDraft ?? library.settings.intervalMinutes), library.settings.paused);
        }}
      >
        <Field label={t("manager.inspector.refresh.intervalLabel")} className="min-w-0 flex-1">
          <Input
            type="number"
            min={1}
            max={1440}
            required
            disabled={busy}
            value={intervalDraft ?? library.settings.intervalMinutes}
            onChange={(event) => patch({ intervalDraft: event.target.value })}
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {t("common.actions.apply")}
        </Button>
      </form>
      <Switch
        label={t("manager.inspector.refresh.pause")}
        className="mt-3"
        checked={library.settings.paused}
        disabled={busy}
        onCheckedChange={(paused) => void updateSettings(library.settings.intervalMinutes, paused)}
      />
    </Panel>
  );
}

/** 开机启动与刷新无关，单独一张卡片，结构和另外两张设置卡片一致。 */
function StartupSettings({ library, busy }: { library: Library; busy: boolean }) {
  const { t } = useI18n();
  const setAutostart = useAppStore((state) => state.setAutostart);
  const description = useId();
  // 读不到启动项时开关不可用，说明文字换成原因。
  const unavailable = library.autostart === null;
  return (
    <Panel className="border-line/80 bg-surface-2/60" bodyClassName="p-4">
      <h3 className="text-sm font-semibold text-ink">{t("manager.inspector.startup.title")}</h3>
      <p id={description} className="mt-1 text-sm leading-relaxed text-ink-muted">
        {unavailable ? t("manager.inspector.startup.unavailable") : t("manager.inspector.startup.desc")}
      </p>
      <Switch
        className="mt-3"
        label={t("manager.inspector.startup.autostart")}
        describedBy={description}
        checked={library.autostart === true}
        disabled={busy || unavailable}
        onCheckedChange={(enabled) => void setAutostart(enabled)}
      />
    </Panel>
  );
}

/** 自动更新设置卡片：默认开启，检测到新版本后后台下载并在下次重启时自动安装。 */
function AutoUpdateSettings({ library, busy }: { library: Library; busy: boolean }) {
  const { t } = useI18n();
  const setAutoUpdate = useAppStore((state) => state.setAutoUpdate);
  const description = useId();
  return (
    <Panel className="border-line/80 bg-surface-2/60" bodyClassName="p-4">
      <h3 className="text-sm font-semibold text-ink">{t("manager.inspector.autoUpdate.title")}</h3>
      <p id={description} className="mt-1 text-sm leading-relaxed text-ink-muted">
        {t("manager.inspector.autoUpdate.desc")}
      </p>
      <Switch
        className="mt-3"
        label={t("manager.inspector.autoUpdate.label")}
        describedBy={description}
        checked={library.autoUpdate !== false}
        disabled={busy}
        onCheckedChange={(enabled) => void setAutoUpdate(enabled)}
      />
    </Panel>
  );
}

function FilterDirectory({ library, busy }: { library: Library; busy: boolean }) {
  const { t } = useI18n();
  const draft = useAppStore((state) => state.directoryDraft);
  const error = useAppStore((state) => state.directoryError);
  const patch = useAppStore((state) => state.patchManager);
  const saveDirectory = useAppStore((state) => state.saveDirectory);
  const pickFilterDirectory = useAppStore((state) => state.pickFilterDirectory);
  const effective = library.filterDirectory ?? "";
  const value = draft ?? effective;

  return (
    <Panel className="border-line/80 bg-surface-2/60" bodyClassName="p-4">
      <h3 className="text-sm font-semibold text-ink">{t("manager.inspector.directory.title")}</h3>
      <p className="mt-1 text-sm leading-relaxed text-ink-muted">{t("manager.inspector.directory.desc")}</p>
      <form
        className="mt-3 grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void saveDirectory(value);
        }}
      >
        <Field label={t("manager.inspector.directory.fieldLabel")} error={error}>
          <Input
            disabled={busy}
            aria-invalid={Boolean(error)}
            value={value}
            onChange={(event) => patch({ directoryDraft: event.target.value, directoryError: "" })}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => void pickFilterDirectory(value)}>
            {t("common.actions.browse")}
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={busy || !value.trim() || value === effective}>
            {t("manager.inspector.directory.saveDirectory")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || (!library.customDirectory && draft === undefined)}
            onClick={() => void saveDirectory(null)}
          >
            {t("common.actions.resetDefault")}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** 过滤器方案的检查器：选中方案的详情与操作；下方常驻刷新、启动和过滤器目录三张设置卡片。 */
export function ManagerInspector() {
  const { t } = useI18n();
  const library = useAppStore((state) => state.library);
  const busy = useAppStore((state) => state.managerBusy);
  const selectedSchemeId = useAppStore((state) => state.selectedSchemeId);
  const setSelectedSchemeId = useAppStore((state) => state.setSelectedSchemeId);
  const baseOffers = useAppStore((state) => state.baseOffers);

  if (!library) return <EmptyState compact title={t("manager.list.loadingInspector")} className="py-10" />;
  const scheme = library.schemes.find((entry) => entry.id === selectedSchemeId);
  const hint = scheme ? missingBaseHint(scheme) : undefined;

  return (
    <div className="space-y-4 p-4">
      {scheme ? (
        // 选中方案后概览被详情替换，这里留一个明确的返回入口。
        <div>
          <Button variant="ghost" size="sm" className="-ml-2 mb-1 text-ink-muted" onClick={() => setSelectedSchemeId(null)}>
            <ArrowLeft aria-hidden="true" />
            {t("manager.inspector.backToOverview")}
          </Button>
          <SchemeDetail scheme={scheme} server={library.server} busy={busy} offers={hint ? baseOffers[hint] : undefined} />
        </div>
      ) : (
        <Overview library={library} busy={busy} server={library.server} />
      )}
      <RefreshSettings library={library} busy={busy} />
      <StartupSettings library={library} busy={busy} />
      <AutoUpdateSettings library={library} busy={busy} />
      <FilterDirectory library={library} busy={busy} />
    </div>
  );
}
