"use client";

import { useEffect, useMemo, useRef } from "react";
import { Eye, Save, X } from "lucide-react";

import { itemLabel } from "../../../lib/catalog";
import { getCatalog, profileGameVersion } from "../../../lib/data";
import { useAppStore } from "../../state/store";
import { ItemPickerDialog } from "../item-picker";
import { PreviewView } from "../preview-view";
import { requestLeaveEditor } from "../../hooks/use-shortcuts";
import { Alert } from "../ui/alert";
import { Badge, StatusDot } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from "../ui/dialog";
import { Tooltip } from "../ui/tooltip";
import { SchemeInfoDialog } from "../manager/scheme-info-dialog";
import { BaseFilterModule } from "./base-filter-module";
import { RulesModule } from "./rules-module";
import { SeasonModule } from "./season-module";

const HIGH_VALUE_PREVIEW_LIMIT = 12;

function EditorDialogs() {
  const dialog = useAppStore((state) => state.editorDialog);
  const setDialog = useAppStore((state) => state.setEditorDialog);
  const schemeId = useAppStore((state) => state.schemeId);
  const schemeName = useAppStore((state) => state.schemeName);
  const schemeDescription = useAppStore((state) => state.schemeDescription);
  const schemeBusy = useAppStore((state) => state.schemeBusy);
  const profile = useAppStore((state) => state.profile);
  const pendingHighValueItems = useAppStore((state) => state.pendingHighValueItems);
  const saveScheme = useAppStore((state) => state.saveScheme);
  const confirmSaveWithHiddenHighValue = useAppStore((state) => state.confirmSaveWithHiddenHighValue);
  const updateSchemeInfo = useAppStore((state) => state.updateSchemeInfo);
  const leaveEditor = useAppStore((state) => state.leaveEditor);
  const previewOpen = useAppStore((state) => state.previewOpen);
  const previewBusy = useAppStore((state) => state.previewBusy);
  const previewError = useAppStore((state) => state.previewError);
  const generated = useAppStore((state) => state.generated);
  const closePreview = useAppStore((state) => state.closePreview);

  const highValueLabels = useMemo(() => {
    if (!pendingHighValueItems.length) return [];
    const catalog = getCatalog(profileGameVersion(profile));
    const byName = new Map(catalog.filterItems.map((item) => [item.name, item]));
    return pendingHighValueItems.map((name) => {
      const item = byName.get(name);
      const cn = item ? itemLabel(item, "cn") : "";
      return cn && cn !== name ? `${cn}（${name}）` : name;
    });
  }, [pendingHighValueItems, profile]);

  return (
    <>
      <Dialog
        open={previewOpen}
        onOpenChange={(open) => {
          if (!open) closePreview();
        }}
      >
        <DialogContent className="max-w-5xl">
          <DialogHeader title="预览过滤器" description={generated?.fileName ?? "根据当前方案生成过滤器内容。"} />
          {previewBusy && (
            <p role="status" className="text-sm text-ink-muted">
              正在生成预览…
            </p>
          )}
          {previewError && <Alert tone="ember">{previewError}</Alert>}
          {generated && <PreviewView generated={generated} />}
          <DialogFooter>
            <Button onClick={closePreview}>关闭预览</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SchemeInfoDialog
        open={dialog === "saveName"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title="保存新方案"
        description="方案名同时是游戏里的过滤器文件名。名称和描述之后可以修改。"
        initialName=""
        initialDescription=""
        submitLabel="保存方案"
        onSubmit={saveScheme}
      />

      <SchemeInfoDialog
        open={dialog === "nameDescription"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title="名称和描述"
        description="方案名同时是游戏里的过滤器文件名。保存后立即生效，不影响还没保存的规则。"
        initialName={schemeName}
        initialDescription={schemeDescription}
        submitLabel="保存"
        onSubmit={(name, description) => (schemeId ? updateSchemeInfo(schemeId, name, description) : Promise.resolve())}
      />

      <ConfirmDialog
        open={dialog === "confirmHighValueHide"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        busy={schemeBusy}
        title="隐藏了高价值物品，确认保存？"
        description={`当前规则会隐藏以下市价不低于 1 神圣石的物品（共 ${pendingHighValueItems.length} 件）。确认后将按当前配置保存并更新过滤器。`}
        size="md"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>返回修改</Button>
            <Button variant="danger" disabled={schemeBusy} onClick={confirmSaveWithHiddenHighValue}>
              确认保存
            </Button>
          </>
        }
      >
        <div className="max-h-56 overflow-y-auto rounded-md border border-ember/30 bg-ember/6 p-3">
          <ul className="flex flex-wrap gap-1.5 text-xs text-ink">
            {highValueLabels.slice(0, HIGH_VALUE_PREVIEW_LIMIT).map((label) => (
              <li key={label} className="rounded-sm border border-line bg-surface-2 px-2 py-0.5">
                {label}
              </li>
            ))}
            {highValueLabels.length > HIGH_VALUE_PREVIEW_LIMIT && (
              <li className="rounded-sm border border-line bg-surface px-2 py-0.5 text-ink-muted">
                另有 {highValueLabels.length - HIGH_VALUE_PREVIEW_LIMIT} 件高价值物品
              </li>
            )}
          </ul>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === "discard"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title="放弃未保存的修改？"
        description="返回过滤器方案后，本次未保存的修改将丢失。"
        size="sm"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>继续编辑</Button>
            <Button variant="danger" onClick={leaveEditor}>
              放弃修改
            </Button>
          </>
        }
      />
    </>
  );
}

/** 编辑器：页内粘性操作栏常驻「保存方案 / 预览 / 取消」，下面依次是赛季与行情、基础过滤器、自定义规则。 */
export function EditorWorkspace() {
  const schemeBusy = useAppStore((state) => state.schemeBusy);
  const previewBusy = useAppStore((state) => state.previewBusy);
  const schemeId = useAppStore((state) => state.schemeId);
  const schemeName = useAppStore((state) => state.schemeName);
  const schemeStatus = useAppStore((state) => state.schemeStatus);
  const dirty = useAppStore((state) => state.dirty);
  const ruleCount = useAppStore((state) => state.profile.rules.length);
  const saveError = useAppStore((state) => state.saveError);
  const saveErrorNonce = useAppStore((state) => state.saveErrorNonce);
  const editorDialog = useAppStore((state) => state.editorDialog);
  const setSaveError = useAppStore((state) => state.setSaveError);
  const requestSave = useAppStore((state) => state.requestSave);
  const generate = useAppStore((state) => state.generate);
  const errorAlertRef = useRef<HTMLDivElement>(null);
  const bannerError = saveError || schemeStatus;

  useEffect(() => {
    if (!saveErrorNonce || !bannerError) return;
    errorAlertRef.current?.focus();
    errorAlertRef.current?.scrollIntoView({ block: "nearest" });
  }, [saveErrorNonce, bannerError]);

  return (
    <>
      <fieldset disabled={schemeBusy} aria-busy={schemeBusy || undefined} className="mx-auto flex w-full min-w-0 max-w-[1200px] flex-col gap-4 p-4">
        {/* 粘性页内操作栏：滚到下方规则区时保存与预览依然随手可点。 */}
        <div className="sticky top-0 z-sticky -mx-1 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface/95 px-3 py-2 shadow-panel backdrop-blur-sm">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm font-semibold text-ink">{schemeName || "未命名方案"}</span>
            {!schemeId ? (
              <Badge tone="muted">
                <StatusDot tone="muted" />
                新方案
              </Badge>
            ) : dirty ? (
              <Badge tone="gold">
                <StatusDot tone="gold" />
                未保存
              </Badge>
            ) : schemeStatus ? (
              <Badge tone="ember">
                <StatusDot tone="ember" />
                未更新到游戏
              </Badge>
            ) : (
              <Badge tone="muted">
                <StatusDot tone="sage" />
                已保存
              </Badge>
            )}
            <span className="hidden text-xs text-ink-faint sm:inline">{ruleCount} 条规则</span>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button variant="ghost" disabled={schemeBusy} onClick={requestLeaveEditor}>
              取消
            </Button>
            <Tooltip label="生成预览（Ctrl+Enter）">
              <Button disabled={schemeBusy || previewBusy} onClick={() => void generate()}>
                <Eye aria-hidden="true" />
                {previewBusy ? "生成中…" : "预览"}
              </Button>
            </Tooltip>
            <Tooltip label="保存方案（Ctrl+S）">
              <Button variant="primary" disabled={schemeBusy} onClick={() => void requestSave()}>
                <Save aria-hidden="true" />
                {schemeBusy ? "保存中…" : "保存方案"}
              </Button>
            </Tooltip>
          </div>
        </div>
        {bannerError && !editorDialog && (
          <div ref={errorAlertRef} tabIndex={-1} className="outline-none focus-visible:ring-2 focus-visible:ring-gold-bright rounded-lg">
            <Alert
              tone="ember"
              title={schemeStatus ? "游戏里的过滤器尚未更新" : undefined}
              action={
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" disabled={previewBusy} onClick={() => void generate()}>
                    查看预览报告
                  </Button>
                  {saveError && !schemeStatus && (
                    <IconButton label="关闭错误提示" size="icon-sm" onClick={() => setSaveError("")}>
                      <X aria-hidden="true" />
                    </IconButton>
                  )}
                </div>
              }
            >
              {bannerError}
            </Alert>
          </div>
        )}
        <SeasonModule />
        <BaseFilterModule />
        <RulesModule />
      </fieldset>
      <EditorDialogs />
      <ItemPickerDialog />
    </>
  );
}
