"use client";

import { useEffect } from "react";
import { ChevronDown, ClipboardPaste, Copy, FileInput, Plus, Share2, Sparkles, TriangleAlert, Undo2 } from "lucide-react";

import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { useActiveEntry } from "../../state/active-entry";
import { useAppStore, useEditorMarket } from "../../state/store";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { EmptyState } from "../ui/empty-state";
import { Panel } from "../ui/panel";
import { Separator } from "../ui/separator";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toast";
import { Tooltip } from "../ui/tooltip";
import { BaseRuleEditor } from "./base-rule-editor";
import { BaseRuleList } from "./base-rule-list";
import { RuleEditor } from "./rule-editor";
import { RuleList, RuleStrip } from "./rule-list";

/** 模块 ③：自定义规则。左边是规则顺序，右边是选中规则的编辑器。 */
export function RulesModule() {
  const { t } = useI18n();
  const rules = useAppStore((state) => state.profile.rules);
  const base = useAppStore((state) => state.profile.baseFilter);
  const overlays = useAppStore((state) => state.profile.overlays);
  const profileEditsEnabled = useAppStore((state) => state.profile.editsEnabled);
  const editsOn = profileEditsEnabled !== false;
  const baseRules = useAppStore((state) => state.baseRules);
  const baseRulesError = useAppStore((state) => state.baseRulesError);
  const showBaseRules = useAppStore((state) => state.showBaseRules);
  const setShowBaseRules = useAppStore((state) => state.setShowBaseRules);
  const loadBaseRules = useAppStore((state) => state.loadBaseRules);
  const baseInspection = useAppStore((state) => state.baseInspection);
  const activeBase = useAppStore((state) => state.activeBase);
  const clipboard = useAppStore((state) => state.overlayClipboard);
  const ruleClipboard = useAppStore((state) => state.ruleClipboard);
  const updateRule = useAppStore((state) => state.updateRule);
  const removeRule = useAppStore((state) => state.removeRule);
  const undoRemoveRule = useAppStore((state) => state.undoRemoveRule);
  const addRule = useAppStore((state) => state.addRule);
  const copyRule = useAppStore((state) => state.copyRule);
  const pasteRule = useAppStore((state) => state.pasteRule);
  const copyOverlays = useAppStore((state) => state.copyOverlays);
  const pasteOverlays = useAppStore((state) => state.pasteOverlays);
  const setEditsEnabled = useAppStore((state) => state.setEditsEnabled);
  const restoreBaseRules = useAppStore((state) => state.restoreBaseRules);
  const undoRestoreBaseRules = useAppStore((state) => state.undoRestoreBaseRules);
  const setRuleCodeExportOpen = useAppStore((state) => state.setRuleCodeExportOpen);
  const setRuleCodeImportOpen = useAppStore((state) => state.setRuleCodeImportOpen);
  const { selected: market } = useEditorMarket();

  const { rule: active, baseSelected } = useActiveEntry();
  const enabledEdits = overlays.filter((overlay) => overlay.enabled).length;
  const invalidEdits = editsOn
    ? (baseRules ? Object.values(baseRules.overlays) : []).filter((status) => status.state === "invalid").length
    : 0;

  // 列出基础规则，或者方案里有修改时，读取基础规则表。
  useEffect(() => {
    if (base && (showBaseRules || overlays.length) && !baseRules && !baseRulesError) void loadBaseRules();
  }, [base, showBaseRules, overlays.length, baseRules, baseRulesError, loadBaseRules]);

  function removeActive() {
    if (!active) return;
    const name = active.name;
    removeRule(active.id);
    toast(t("editor.rules.deletedRule", { name }), { action: { label: t("editor.rules.undo"), onClick: undoRemoveRule } });
  }

  // 总开关。按下时每处修改按自己的启用状态生效；不按下时全部不生效，下面这一组操作也不显示。
  // 按钮文字里带着「开 / 关」，数量和失效的说明放在悬停提示里。
  const invalidText = editsOn && invalidEdits > 0 ? t("editor.rules.invalidText", { count: invalidEdits }) : "";
  const countText = overlays.length ? t("editor.rules.countText", { total: overlays.length, enabled: enabledEdits }) : "";
  const edits = (base || overlays.length > 0) && (
    <Tooltip label={t(editsOn ? "editor.rules.tooltipOn" : "editor.rules.tooltipOff", { detail: `${countText}${invalidText}` })}>
      <Button
        size="sm"
        aria-pressed={editsOn}
        aria-label={t(editsOn ? "editor.rules.ariaOn" : "editor.rules.ariaOff")}
        className={cn("text-ink-muted", editsOn && "border-gold/35 bg-gold/10 text-gold-bright hover:border-gold/50 hover:bg-gold/15")}
        onClick={() => {
          setEditsEnabled(!editsOn);
          toast(editsOn ? t("editor.rules.toastEditsOff") : t("editor.rules.toastEditsOn"));
        }}
      >
        {editsOn ? t("editor.rules.toggleOn") : t("editor.rules.toggleOff")}
        {invalidText && <TriangleAlert aria-hidden="true" className="size-3.5 text-ember" />}
      </Button>
    </Tooltip>
  );

  const editItems = editsOn && (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={!overlays.length}
        onSelect={() => {
          copyOverlays();
          toast.success(t("editor.rules.copiedEdits", { count: overlays.length }));
        }}
      >
        <Copy aria-hidden="true" />
        {t("editor.rules.copyEdits")}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={!clipboard?.length}
        onSelect={() => {
          const result = pasteOverlays();
          if (!result) return;
          if (result.invalid) toast(t("editor.rules.pastedEditsInvalid", { pasted: result.pasted, invalid: result.invalid }));
          else toast.success(t("editor.rules.pastedEdits", { pasted: result.pasted }));
        }}
      >
        <ClipboardPaste aria-hidden="true" />
        {t("editor.rules.pasteEdits")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={!overlays.length}
        onSelect={() => {
          const count = restoreBaseRules();
          if (count) toast(t("editor.rules.restored", { count }), { action: { label: t("editor.rules.undo"), onClick: undoRestoreBaseRules } });
        }}
      >
        <Undo2 aria-hidden="true" />
        {t("editor.rules.restoreBase")}
      </DropdownMenuItem>
    </>
  );

  // 菜单里包含内置粘贴板（复制/粘贴规则）、跨玩家分享的规则码（导出/导入规则码）与基础规则修改操作。
  const batch = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" className="text-ink-muted">
          <Copy aria-hidden="true" />
          {t("editor.rules.batch")}
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem
          disabled={!active}
          onSelect={() => {
            if (!active) return;
            copyRule(active.id);
            toast.success(t("editor.rules.copiedRule", { name: active.name }));
          }}
        >
          <Copy aria-hidden="true" />
          {t("editor.rules.copyRule")}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!ruleClipboard.rule}
          onSelect={() => {
            const pasted = pasteRule();
            if (pasted) toast.success(t("editor.rules.pastedRule", { name: pasted.name }));
          }}
        >
          <ClipboardPaste aria-hidden="true" />
          {t("editor.rules.pasteRule")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!rules.length} onSelect={() => setRuleCodeExportOpen(true)}>
          <Share2 aria-hidden="true" />
          {t("editor.ruleCode.exportMenu")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setRuleCodeImportOpen(true)}>
          <FileInput aria-hidden="true" />
          {t("editor.ruleCode.importMenu")}
        </DropdownMenuItem>
        {editItems}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <Panel
      id="module-rules"
      title={t("editor.rules.title")}
      description={t("editor.rules.description")}
      actions={
        <div className="flex items-center gap-2">
          <Switch
            checked={showBaseRules}
            onCheckedChange={setShowBaseRules}
            disabled={!base}
            label={t("editor.rules.showBase")}
            title={t("editor.rules.showBaseTip")}
          />
          {edits}
          {batch && (
            <>
              <Separator orientation="vertical" className="mx-0 h-4" />
              {batch}
            </>
          )}
        </div>
      }
      bodyClassName="@container"
    >
      {/* 面板内容区是容器查询的参照物；列模板要写在它的子元素上，写在自己身上不会生效。 */}
      <div className="grid gap-3 @3xl:grid-cols-[13.5rem_minmax(0,1fr)] @3xl:items-start">
        {/* 窄的时候规则列表是一行可横向滚动的标签；够宽时排成左栏。标签条自身可横向滚动，所以必须允许它收缩。 */}
        <div className="min-w-0 @3xl:hidden">
          <RuleStrip />
          {showBaseRules && <BaseRuleList />}
        </div>
        <div className="hidden min-w-0 @3xl:block">
          <RuleList />
        </div>
        <div className="min-w-0 @3xl:border-l @3xl:border-line @3xl:pl-3">
          {baseSelected ? (
            <BaseRuleEditor
              key={activeBase?.kind === "rule" ? `rule:${activeBase.index}` : activeBase?.kind === "edit" ? `edit:${activeBase.id}` : "base"}
            />
          ) : active ? (
            <RuleEditor
              key={active.id}
              rule={active}
              index={rules.indexOf(active)}
              base={base}
              presets={baseInspection?.presets ?? []}
              market={market}
              onChange={(patch) => updateRule(active.id, patch)}
              onRemove={removeActive}
            />
          ) : (
            <EmptyState
              icon={<Sparkles className="size-5" aria-hidden="true" />}
              title={t("editor.rules.emptyTitle")}
              description={t("editor.rules.emptyDesc")}
              action={
                <Button variant="primary" onClick={addRule}>
                  <Plus aria-hidden="true" />
                  {t("editor.rules.addRule")}
                </Button>
              }
            />
          )}
        </div>
      </div>
    </Panel>
  );
}
