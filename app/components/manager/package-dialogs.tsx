"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FileArchive, PackagePlus } from "lucide-react";

import { cn } from "../../../lib/cn";
import { type LocalScheme } from "../../../lib/desktop";
import { groupSchemesByLeague } from "../../../lib/scheme-groups";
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
      title="导出方案包"
      size="lg"
      description="把选中的方案连同它们用到的基础过滤器和音效打成一个压缩包。对方导入后可以直接编辑和安装。"
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button variant="primary" disabled={busy || !selected.length} onClick={() => void exportSelected()}>
            <FileArchive aria-hidden="true" />
            {busy ? "正在打包…" : "导出"}
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-4">
        <Field label="包名称" hint="可选。留空时，单个方案用方案名，多个方案叫「方案包」。">
          <Input
            maxLength={80}
            value={title}
            disabled={busy}
            placeholder="例如：开荒到终局"
            onChange={(event) => patch({ exportTitle: event.target.value })}
          />
        </Field>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-medium text-ink-muted">方案</h4>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={busy || !schemes.length}
                onClick={() => pick(schemes.map((scheme) => scheme.id))}
                className={link}
              >
                全选
              </button>
              <button type="button" disabled={busy || !ids.length} onClick={() => pick([])} className={link}>
                清空
              </button>
            </div>
          </div>
          <div
            role="group"
            aria-label="要打包的方案"
            className="max-h-[38dvh] space-y-2.5 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
          >
            {groups.map(({ league, schemes: groupSchemes }) => {
              const leagueLabel = league || "待选赛季";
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
                        aria-label={`选择 ${leagueLabel} 全部方案`}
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
                      {allSelected ? "取消本赛季" : "全选本赛季"}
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
                                  {baseLabel(scheme.profile.baseFilter, scheme.profile.baseFilterHint)} ·{" "}
                                  {scheme.profile.rules.length} 条规则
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
          将打包：{selected.length} 个方案 · {bases} 份基础过滤器 · {sounds} 个音效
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
            <Badge tone="sage">新导入</Badge>
          </div>
          {scheme.conflict ? (
            <ImportNameField
              value={state.names[index] ?? ""}
              disabled={busy}
              onChange={(name) => update({ names: { ...state.names, [index]: name } })}
            />
          ) : (
            <p className="text-xs text-ink-faint">{scheme.rules} 条规则</p>
          )}
        </li>
      );
    case "latest":
      return (
        <li className={cn(card, "flex min-w-0 items-center gap-2")}>
          <span className="min-w-0 flex-1 truncate text-sm text-ink-muted" title={scheme.name}>
            {scheme.name}
          </span>
          <Badge>已是最新</Badge>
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
              {copied ? "另存副本" : skipped ? "不改动" : scheme.blocked ? "不能更新" : "有更新"}
            </Badge>
          </div>
          {scheme.localName !== scheme.name && (
            <p className={note}>
              名称：「{scheme.localName}」改为「{scheme.name}」
            </p>
          )}
          {scheme.blocked ? (
            <p className="text-xs leading-relaxed text-ember">
              名称「{scheme.name}」已被本机另一个方案占用，不能更新。
            </p>
          ) : (
            !skipped && <p className="text-xs leading-relaxed text-ink-faint">用包里的内容替换本机的方案。</p>
          )}
          <SegmentedControl
            ariaLabel={`方案「${scheme.name}」的处理方式`}
            disabled={busy}
            value={scheme.blocked ? (copied ? "copy" : "skip") : copied ? "copy" : skipped ? "skip" : "update"}
            onValueChange={(value) => (value === "update" ? update({ skips: toggle(state.skips, index, false), copies: toggle(state.copies, index, false) }) : choice(value))}
            options={
              scheme.blocked
                ? [
                    { value: "skip", label: "跳过" },
                    { value: "copy", label: "另存副本" },
                  ]
                : [
                    { value: "update", label: "更新" },
                    { value: "skip", label: "跳过" },
                    { value: "copy", label: "另存副本" },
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
            <Badge>{copied ? "另存副本" : "不改动"}</Badge>
          </div>
          <p className="text-xs leading-relaxed text-ink-faint">
            本机有同一个方案，它在另一个服务器上。
          </p>
          <SegmentedControl
            ariaLabel={`方案「${scheme.name}」的处理方式`}
            disabled={busy}
            value={copied ? "copy" : "skip"}
            onValueChange={choice}
            options={[
              { value: "skip", label: "跳过" },
              { value: "copy", label: "另存副本" },
            ]}
          />
        </li>
      );
  }
}

/** 同名基础过滤器的处理方式：使用本机、覆盖本机，或重命名另存。 */
function BaseRow({ base, state, busy, update }: RowProps & { base: FilterChoice }) {
  const index = base.index;
  const decision: BaseDecision = state.baseDecisions[index] ?? { mode: "local" };
  const setDecision = (next: BaseDecision) =>
    update({ baseDecisions: { ...state.baseDecisions, [index]: next } });

  const options = base.canOverwrite
    ? ([
        { value: "local", label: "使用本机" },
        { value: "overwrite", label: "覆盖" },
        { value: "rename", label: "重命名" },
      ] as const)
    : ([
        { value: "local", label: "使用本机" },
        { value: "rename", label: "重命名" },
      ] as const);

  const badge =
    decision.mode === "overwrite"
      ? { tone: "ember" as const, label: "覆盖本机" }
      : decision.mode === "rename"
        ? { tone: "sage" as const, label: "重命名存入" }
        : { tone: "gold" as const, label: "使用本机" };

  const hint =
    decision.mode === "overwrite"
      ? "用方案包里的内容覆盖本机同名基础过滤器，引用它的现有方案也会生效。"
      : decision.mode === "rename"
        ? "以新名称另存为独立副本，不影响本机原有的同名过滤器。"
        : base.canOverwrite
          ? "方案绑定本机的基础过滤器，跟随你自己的更新与修改。"
          : "方案绑定本机的基础过滤器，跟随你自己的更新与修改；游戏订阅由客户端托管，不提供覆盖。";

  return (
    <li className={cn(card, "space-y-2")}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink" title={base.name}>
          {base.name}
        </span>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <p className={note}>本机已有同名的{base.source}，内容和包里的不同。</p>
      <SegmentedControl
        ariaLabel={`基础过滤器「${base.name}」的处理方式`}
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
        <Field label="新基础过滤器名称">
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
    added ? `导入 ${added} 个新方案` : "",
    updated ? `更新 ${updated} 个方案` : "",
    pending ? `${pending} 个需要你决定` : "",
    latest ? `${latest} 个已是最新` : "",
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
      title={state?.title ? `导入方案包「${state.title}」` : "导入方案包"}
      description={summary.length ? `${summary.join("，")}。` : "包里没有方案。"}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void importPackage()}>
            <PackagePlus aria-hidden="true" />
            {busy ? "正在导入…" : "导入"}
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
              hint="包里的赛季在本机已经不存在，这些方案改为所选的赛季。"
              onChange={(league) => update({ league })}
            />
          )}
          <div className="space-y-1.5">
            <h4 className="text-xs font-medium text-ink-muted">方案</h4>
            <ul
              aria-label="包里的方案"
              className="max-h-[40dvh] space-y-1 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
            >
              {plan.schemes.map((scheme) => (
                <SchemeRow key={scheme.index} scheme={scheme} state={state} busy={busy} update={update} />
              ))}
            </ul>
          </div>
          {choices.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-medium text-ink-muted">基础过滤器</h4>
              <ul aria-label="需要选择的基础过滤器" className="space-y-1">
                {choices.map((base) => (
                  <BaseRow key={base.index} base={base} state={state} busy={busy} update={update} />
                ))}
              </ul>
            </div>
          )}
          {plan.sounds > 0 && <p className={note}>另含 {plan.sounds} 个自定义音效。</p>}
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
