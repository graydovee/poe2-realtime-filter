"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FileArchive, PackagePlus } from "lucide-react";

import { cn } from "../../../lib/cn";
import { type LocalScheme } from "../../../lib/desktop";
import { groupSchemesByLeague } from "../../../lib/scheme-groups";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import type { BaseDecision, BasePlan, PackageImport, SchemePlan } from "../../state/types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { ConfirmDialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { SegmentedControl } from "../ui/segmented";
import { ImportLeagueField, ImportNameField, ImportServerNotice } from "./import-fields";
import { baseLabel } from "./scheme-meta";

/** 本机存在同名且内容不同的非下载基础过滤器，需要用户决定处理方式。 */
type FilterChoice = Extract<BasePlan, { state: "conflict" }>;

function toggle(list: number[], index: number, on: boolean) {
  return on ? [...new Set([...list, index])] : list.filter((value) => value !== index);
}

function customSounds(scheme: LocalScheme) {
  return scheme.profile.rules.flatMap((rule) =>
    rule.effects.sound?.type === "custom" ? [rule.effects.sound.fileName] : [],
  );
}

const card = "min-w-0 rounded-md border border-line bg-surface-2 px-3 py-2";
const note = "text-xs leading-relaxed text-ink-muted";

/** 导出方案包：按赛季分组勾选方案，最新赛季排在最前，支持按赛季全选，随时显示将打包的内容。 */
function ExportDialog() {
  const { t, locale } = useI18n();
  const open = useAppStore((state) => state.exportOpen);
  const ids = useAppStore((state) => state.exportIds);
  const title = useAppStore((state) => state.exportTitle);
  const library = useAppStore((state) => state.library);
  const leagueCatalog = useAppStore((state) => state.leagueCatalog);
  const leagueCatalogServer = useAppStore((state) => state.leagueCatalogServer);
  const busy = useAppStore((state) => state.managerBusy);
  const error = useAppStore((state) => state.managerError);
  const patch = useAppStore((state) => state.patchManager);
  const exportSelected = useAppStore((state) => state.exportSelected);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const close = () => patch({ exportOpen: false, managerError: "" });
  const server = library?.server ?? "international";
  const activeCatalog = leagueCatalogServer === server ? leagueCatalog : null;
  const groups = useMemo(
    () => groupSchemesByLeague(library?.schemes, { server, catalog: activeCatalog }),
    [library, server, activeCatalog],
  );
  const schemes = library?.schemes ?? [];
  const selectedSet = useMemo(() => new Set(ids), [ids]);
  const selected = schemes.filter((scheme) => selectedSet.has(scheme.id));
  // 多个方案可能共用一份过滤器，包里只存一份。
  const bases = new Set(
    selected.flatMap((scheme) => (scheme.profile.baseFilter ? [JSON.stringify(scheme.profile.baseFilter)] : [])),
  ).size;
  const sounds = new Set(selected.flatMap(customSounds)).size;
  const pick = (next: string[]) => patch({ exportIds: next });
  const toggleGroupSelection = (groupSchemes: LocalScheme[], selectAll: boolean) => {
    const groupIds = new Set(groupSchemes.map((scheme) => scheme.id));
    if (selectAll) {
      const next = [...ids];
      for (const scheme of groupSchemes) {
        if (!selectedSet.has(scheme.id)) next.push(scheme.id);
      }
      pick(next);
    } else {
      pick(ids.filter((id) => !groupIds.has(id)));
    }
  };
  const toggleGroupCollapse = (leagueKey: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(leagueKey)) next.delete(leagueKey);
      else next.add(leagueKey);
      return next;
    });
  const link =
    "cursor-pointer text-xs text-ink-muted underline underline-offset-4 hover:text-ink disabled:opacity-50";

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      busy={busy}
      title={t("manager.package.exportTitle")}
      size="lg"
      description={t("manager.package.exportDesc")}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {t("common.actions.cancel")}
          </Button>
          <Button variant="primary" disabled={busy || !selected.length} onClick={() => void exportSelected()}>
            <FileArchive aria-hidden="true" />
            {busy ? t("manager.package.exporting") : t("manager.package.exportAction")}
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-4">
        <Field label={t("manager.package.packageNameLabel")} hint={t("manager.package.packageNameHint")}>
          <Input
            maxLength={80}
            value={title}
            disabled={busy}
            placeholder={t("manager.package.packageNamePlaceholder")}
            onChange={(event) => patch({ exportTitle: event.target.value })}
          />
        </Field>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-medium text-ink-muted">{t("manager.package.schemesHeading")}</h4>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={busy || !schemes.length}
                onClick={() => pick(schemes.map((scheme) => scheme.id))}
                className={link}
              >
                {t("manager.package.selectAll")}
              </button>
              <button type="button" disabled={busy || !ids.length} onClick={() => pick([])} className={link}>
                {t("manager.package.clearAll")}
              </button>
            </div>
          </div>
          <div
            role="group"
            aria-label={t("manager.package.schemesGroupAria")}
            className="max-h-[38dvh] space-y-2.5 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
          >
            {groups.map(({ league, schemes: groupSchemes }) => {
              const leagueLabel = league || t("manager.list.pendingLeague");
              const isOpen = !collapsed.has(league);
              const selectedCount = groupSchemes.filter((scheme) => selectedSet.has(scheme.id)).length;
              const allSelected = selectedCount === groupSchemes.length && groupSchemes.length > 0;
              const someSelected = selectedCount > 0 && !allSelected;
              return (
                <section
                  key={league}
                  aria-label={leagueLabel}
                  className="rounded-md border border-line/70 bg-surface p-1.5"
                >
                  <div className="flex items-center justify-between gap-2 px-1.5 py-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        aria-label={t("manager.package.selectLeagueAllAria", { league: leagueLabel })}
                        checked={allSelected ? true : someSelected ? "indeterminate" : false}
                        disabled={busy}
                        onCheckedChange={() => toggleGroupSelection(groupSchemes, !allSelected)}
                      />
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => toggleGroupCollapse(league)}
                        className="flex min-w-0 cursor-pointer items-center gap-1 rounded-sm py-0.5 text-left text-xs font-semibold text-ink hover:text-gold-bright"
                      >
                        {isOpen ? (
                          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-ink-muted" />
                        ) : (
                          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-ink-muted" />
                        )}
                        <span className="truncate">{leagueLabel}</span>
                        <span className="font-mono text-xs font-normal text-ink-faint">
                          {selectedCount}/{groupSchemes.length}
                        </span>
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => toggleGroupSelection(groupSchemes, !allSelected)}
                      className={link}
                    >
                      {allSelected ? t("manager.package.unselectLeague") : t("manager.package.selectLeague")}
                    </button>
                  </div>
                  {isOpen && (
                    <ul className="mt-1 space-y-1">
                      {groupSchemes.map((scheme) => {
                        const checked = selectedSet.has(scheme.id);
                        return (
                          <li key={scheme.id}>
                            <label
                              className={cn(
                                "flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 transition-colors duration-150",
                                checked ? "border-gold/45 bg-gold/6" : "border-line bg-surface-2 hover:border-line-strong",
                              )}
                            >
                              <Checkbox
                                className="mt-0.5"
                                checked={checked}
                                disabled={busy}
                                onCheckedChange={() =>
                                  pick(checked ? ids.filter((id) => id !== scheme.id) : [...ids, scheme.id])
                                }
                              />
                              <span className="min-w-0 flex-1 basis-0">
                                <span className="block truncate text-sm text-ink">{scheme.name}</span>
                                <span className="block truncate text-xs text-ink-faint">
                                  {t("manager.row.metaSummary", { base: baseLabel(scheme.profile.baseFilter, scheme.profile.baseFilterHint, locale), count: scheme.profile.rules.length })}
                                </span>
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        </div>
        <p role="status" className={note}>
          {t("manager.package.exportSummary", { schemes: selected.length, bases, sounds })}
        </p>
        {error && (
          <p role="alert" className="text-sm text-ember">
            {error}
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}

type RowProps = {
  state: PackageImport;
  busy: boolean;
  update: (changes: Partial<PackageImport>) => void;
};

/** 包里的一个方案；需要选择的地方就地选择。 */
function SchemeRow({ scheme, state, busy, update }: RowProps & { scheme: SchemePlan }) {
  const { t } = useI18n();
  const index = scheme.index;
  const choice = (value: "skip" | "copy") =>
    update({ skips: toggle(state.skips, index, value === "skip"), copies: toggle(state.copies, index, value === "copy") });
  const skipped = state.skips.includes(index);
  const copied = state.copies.includes(index);

  switch (scheme.state) {
    case "new":
      return (
        <li className={cn(card, "space-y-1.5")}>
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-ink" title={scheme.name}>
              {scheme.name}
            </span>
            <Badge tone="sage">{t("manager.package.scheme.badgeNew")}</Badge>
          </div>
          {scheme.conflict ? (
            <ImportNameField
              value={state.names[index] ?? ""}
              disabled={busy}
              onChange={(name) => update({ names: { ...state.names, [index]: name } })}
            />
          ) : (
            <p className="text-xs text-ink-faint">{t("manager.package.scheme.rulesCount", { count: scheme.rules })}</p>
          )}
        </li>
      );
    case "latest":
      return (
        <li className={cn(card, "flex min-w-0 items-center gap-2")}>
          <span className="min-w-0 flex-1 truncate text-sm text-ink-muted" title={scheme.name}>
            {scheme.name}
          </span>
          <Badge>{t("manager.package.scheme.badgeLatest")}</Badge>
        </li>
      );
    case "update":
      return (
        <li className={cn(card, "space-y-1.5")}>
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-ink" title={scheme.name}>
              {scheme.name}
            </span>
            <Badge tone={skipped || scheme.blocked ? "muted" : "gold"}>
              {copied ? t("manager.package.scheme.badgeCopy") : skipped ? t("manager.package.scheme.badgeSkip") : scheme.blocked ? t("manager.package.scheme.badgeBlocked") : t("manager.package.scheme.badgeUpdate")}
            </Badge>
          </div>
          {scheme.localName !== scheme.name && (
            <p className={note}>
              {t("manager.package.scheme.renameNote", { from: scheme.localName, to: scheme.name })}
            </p>
          )}
          {scheme.blocked ? (
            <p className="text-xs leading-relaxed text-ember">
              {t("manager.package.scheme.blockedNote", { name: scheme.name })}
            </p>
          ) : (
            !skipped && <p className="text-xs leading-relaxed text-ink-faint">{t("manager.package.scheme.updateNote")}</p>
          )}
          <SegmentedControl
            ariaLabel={t("manager.package.scheme.actionAria", { name: scheme.name })}
            disabled={busy}
            value={scheme.blocked ? (copied ? "copy" : "skip") : copied ? "copy" : skipped ? "skip" : "update"}
            onValueChange={(value) => (value === "update" ? update({ skips: toggle(state.skips, index, false), copies: toggle(state.copies, index, false) }) : choice(value))}
            options={
              scheme.blocked
                ? [
                    { value: "skip", label: t("manager.package.scheme.optSkip") },
                    { value: "copy", label: t("manager.package.scheme.optCopy") },
                  ]
                : [
                    { value: "update", label: t("manager.package.scheme.optUpdate") },
                    { value: "skip", label: t("manager.package.scheme.optSkip") },
                    { value: "copy", label: t("manager.package.scheme.optCopy") },
                  ]
            }
          />
        </li>
      );
    case "foreign":
      return (
        <li className={cn(card, "space-y-1.5")}>
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-ink" title={scheme.name}>
              {scheme.name}
            </span>
            <Badge>{copied ? t("manager.package.scheme.badgeCopy") : t("manager.package.scheme.badgeSkip")}</Badge>
          </div>
          <p className="text-xs leading-relaxed text-ink-faint">
            {t("manager.package.scheme.foreignNote")}
          </p>
          <SegmentedControl
            ariaLabel={t("manager.package.scheme.actionAria", { name: scheme.name })}
            disabled={busy}
            value={copied ? "copy" : "skip"}
            onValueChange={choice}
            options={[
              { value: "skip", label: t("manager.package.scheme.optSkip") },
              { value: "copy", label: t("manager.package.scheme.optCopy") },
            ]}
          />
        </li>
      );
  }
}

/** 同名基础过滤器的处理方式：使用本机、覆盖本机，或重命名另存。 */
function BaseRow({ base, state, busy, update }: RowProps & { base: FilterChoice }) {
  const { t } = useI18n();
  const index = base.index;
  const decision: BaseDecision = state.baseDecisions[index] ?? { mode: "local" };
  const setDecision = (next: BaseDecision) =>
    update({ baseDecisions: { ...state.baseDecisions, [index]: next } });

  const options = base.canOverwrite
    ? ([
        { value: "local", label: t("manager.package.base.optLocal") },
        { value: "overwrite", label: t("manager.package.base.optOverwrite") },
        { value: "rename", label: t("manager.package.base.optRename") },
      ] as const)
    : ([
        { value: "local", label: t("manager.package.base.optLocal") },
        { value: "rename", label: t("manager.package.base.optRename") },
      ] as const);

  const badge =
    decision.mode === "overwrite"
      ? { tone: "ember" as const, label: t("manager.package.base.badgeOverwrite") }
      : decision.mode === "rename"
        ? { tone: "sage" as const, label: t("manager.package.base.badgeRename") }
        : { tone: "gold" as const, label: t("manager.package.base.badgeLocal") };

  const hint =
    decision.mode === "overwrite"
      ? t("manager.package.base.hintOverwrite")
      : decision.mode === "rename"
        ? t("manager.package.base.hintRename")
        : base.canOverwrite
          ? t("manager.package.base.hintLocalCanOverwrite")
          : t("manager.package.base.hintLocalSub");

  return (
    <li className={cn(card, "space-y-2")}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink" title={base.name}>
          {base.name}
        </span>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <p className={note}>{t("manager.package.base.conflictNote", { source: base.source })}</p>
      <SegmentedControl
        ariaLabel={t("manager.package.base.actionAria", { name: base.name })}
        disabled={busy}
        value={decision.mode}
        onValueChange={(mode) => {
          if (mode === "rename") {
            setDecision({
              mode: "rename",
              name: decision.mode === "rename" ? decision.name : base.suggestedName,
            });
          } else {
            setDecision({ mode });
          }
        }}
        options={[...options]}
      />
      {decision.mode === "rename" && (
        <Field label={t("manager.package.base.newNameLabel")}>
          <Input
            maxLength={80}
            value={decision.name}
            disabled={busy}
            onChange={(event) => setDecision({ mode: "rename", name: event.target.value })}
          />
        </Field>
      )}
      <p className="text-xs leading-relaxed text-ink-faint">{hint}</p>
    </li>
  );
}

/** 导入方案包的确认：列出每个方案的去向，需要选择的地方就地选择。 */
function ImportDialog() {
  const { t } = useI18n();
  const state = useAppStore((current) => current.packageImport);
  const busy = useAppStore((current) => current.managerBusy);
  const error = useAppStore((current) => current.managerError);
  const patch = useAppStore((current) => current.patchManager);
  const importPackage = useAppStore((current) => current.importPackage);
  const close = () => patch({ packageImport: null, managerError: "" });
  const update = (changes: Partial<PackageImport>) =>
    state && patch({ packageImport: { ...state, ...changes } });
  const plan = state?.plan;

  let added = 0;
  let updated = 0;
  let pending = 0;
  let latest = 0;
  for (const scheme of plan?.schemes ?? []) {
    if (scheme.state === "new") added += 1;
    else if (scheme.state === "latest") latest += 1;
    else if (scheme.state === "update" && !scheme.blocked) updated += 1;
    else pending += 1;
  }
  const summary = [
    added ? t("manager.package.summary.added", { count: added }) : "",
    updated ? t("manager.package.summary.updated", { count: updated }) : "",
    pending ? t("manager.package.summary.pending", { count: pending }) : "",
    latest ? t("manager.package.summary.latest", { count: latest }) : "",
  ].filter(Boolean);
  const choices = plan?.bases.filter((base): base is FilterChoice => base.state === "conflict") ?? [];

  return (
    <ConfirmDialog
      open={Boolean(state)}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      busy={busy}
      size="lg"
      title={state?.title ? t("manager.package.importTitleNamed", { title: state.title }) : t("manager.package.importTitle")}
      description={summary.length ? t("manager.package.summary.sentence", { parts: summary.join(t("manager.package.summary.joiner")) }) : t("manager.package.importEmptyDesc")}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {t("common.actions.cancel")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void importPackage()}>
            <PackagePlus aria-hidden="true" />
            {busy ? t("manager.package.importing") : t("manager.package.importAction")}
          </Button>
        </>
      }
    >
      {state && plan && (
        <div className="min-w-0 space-y-4">
          <ImportServerNotice server={plan.server} current={state.current} />
          {plan.needsLeague && (
            <ImportLeagueField
              catalog={state.catalog}
              value={state.league}
              hint={t("manager.package.importLeagueHint")}
              onChange={(league) => update({ league })}
            />
          )}
          <div className="space-y-1.5">
            <h4 className="text-xs font-medium text-ink-muted">{t("manager.package.schemesHeading")}</h4>
            <ul
              aria-label={t("manager.package.importSchemesAria")}
              className="max-h-[40dvh] space-y-1 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
            >
              {plan.schemes.map((scheme) => (
                <SchemeRow key={scheme.index} scheme={scheme} state={state} busy={busy} update={update} />
              ))}
            </ul>
          </div>
          {choices.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-medium text-ink-muted">{t("manager.package.importBasesHeading")}</h4>
              <ul aria-label={t("manager.package.importBasesAria")} className="space-y-1">
                {choices.map((base) => (
                  <BaseRow key={base.index} base={base} state={state} busy={busy} update={update} />
                ))}
              </ul>
            </div>
          )}
          {plan.sounds > 0 && <p className={note}>{t("manager.package.importSoundsNote", { count: plan.sounds })}</p>}
          {error && (
            <p role="alert" className="text-sm text-ember">
              {error}
            </p>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}

/** 过滤器方案里和方案包有关的对话框。 */
export function PackageDialogs() {
  return (
    <>
      <ExportDialog />
      <ImportDialog />
    </>
  );
}
