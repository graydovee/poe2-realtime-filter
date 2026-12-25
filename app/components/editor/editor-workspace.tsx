"use client";

import { useEffect, useMemo, useRef } from "react";
import { Eye, Save, X } from "lucide-react";

import { useI18n } from "../../hooks/use-i18n";
import { catalogItemLabel, profileVersionKey } from "../../state/catalog-view";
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
import { RuleCodeDialogs } from "./rule-code-dialogs";
import { RulesModule } from "./rules-module";
import { SeasonModule } from "./season-module";
import { SoundModule } from "./sound-module";
import { SoundPackDialogs } from "./sound-pack-dialogs";

const HIGH_VALUE_PREVIEW_LIMIT = 12;

function EditorDialogs() {
  const { t, catalogLocale } = useI18n();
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

  const versionKey = profileVersionKey(profile);
  const catalogView = useAppStore((state) => state.catalogViews[versionKey]);

  const highValueLabels = useMemo(() => {
    if (!pendingHighValueItems.length) return [];
    const byName = new Map((catalogView?.items ?? []).map((item) => [item.name, item]));
    return pendingHighValueItems.map((name) => {
      const item = byName.get(name);
      const localized = item ? catalogItemLabel(item, catalogLocale) : "";
      return localized && localized !== name ? `${localized} (${name})` : name;
    });
  }, [pendingHighValueItems, catalogView, catalogLocale]);

  return (
    <>
      <Dialog
        open={previewOpen}
        onOpenChange={(open) => {
          if (!open) closePreview();
        }}
      >
        <DialogContent className="max-w-5xl">
          <DialogHeader title={t("editor.workspace.previewTitle")} description={generated?.fileName ?? t("editor.workspace.previewDescDefault")} />
          {previewBusy && (
            <p role="status" className="text-sm text-ink-muted">
              {t("editor.workspace.generatingPreview")}
            </p>
          )}
          {previewError && <Alert tone="ember">{previewError}</Alert>}
          {generated && <PreviewView generated={generated} />}
          <DialogFooter>
            <Button onClick={closePreview}>{t("editor.workspace.closePreview")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SchemeInfoDialog
        open={dialog === "saveName"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={t("editor.workspace.saveNewTitle")}
        description={t("editor.workspace.saveNewDesc")}
        initialName=""
        initialDescription=""
        submitLabel={t("editor.workspace.saveSubmit")}
        onSubmit={saveScheme}
      />

      <SchemeInfoDialog
        open={dialog === "nameDescription"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={t("editor.workspace.nameDescTitle")}
        description={t("editor.workspace.nameDescDesc")}
        initialName={schemeName}
        initialDescription={schemeDescription}
        submitLabel={t("editor.workspace.nameDescSubmit")}
        onSubmit={(name, description) => (schemeId ? updateSchemeInfo(schemeId, name, description) : Promise.resolve())}
      />

      <ConfirmDialog
        open={dialog === "confirmHighValueHide"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        busy={schemeBusy}
        title={t("editor.workspace.highValueTitle")}
        description={t("editor.workspace.highValueDesc", { count: pendingHighValueItems.length })}
        size="md"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>{t("editor.workspace.backToEdit")}</Button>
            <Button variant="danger" disabled={schemeBusy} onClick={confirmSaveWithHiddenHighValue}>
              {t("editor.workspace.confirmSave")}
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
                {t("editor.workspace.moreHighValue", { count: highValueLabels.length - HIGH_VALUE_PREVIEW_LIMIT })}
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
        title={t("editor.workspace.discardTitle")}
        description={t("editor.workspace.discardDesc")}
        size="sm"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>{t("editor.workspace.continueEditing")}</Button>
            <Button variant="danger" onClick={leaveEditor}>
              {t("editor.workspace.discardChanges")}
            </Button>
          </>
        }
      />
    </>
  );
}

/** 编辑器：页内粘性操作栏常驻「保存方案 / 预览 / 取消」，下面依次是赛季与行情、基础过滤器、自定义规则。 */
export function EditorWorkspace() {
  const { t } = useI18n();
  const schemeBusy = useAppStore((state) => state.schemeBusy);
  const previewBusy = useAppStore((state) => state.previewBusy);
  const schemeId = useAppStore((state) => state.schemeId);
  const schemeName = useAppStore((state) => state.schemeName);
  const schemeStatus = useAppStore((state) => state.schemeStatus);
  const dirty = useAppStore((state) => state.dirty);
  const ruleCount = useAppStore((state) => state.profile.rules.length);
  const saveError = useAppStore((state) => state.saveError);
  const profile = useAppStore((state) => state.profile);
  const market = useAppStore((state) => state.market);
  const uiLocale = useAppStore((state) => state.uiLocale);
  const loadCatalogView = useAppStore((state) => state.loadCatalogView);
  const refreshEditorSnapshot = useAppStore((state) => state.refreshEditorSnapshot);
  const saveErrorNonce = useAppStore((state) => state.saveErrorNonce);
  const editorDialog = useAppStore((state) => state.editorDialog);
  const setSaveError = useAppStore((state) => state.setSaveError);
  const requestSave = useAppStore((state) => state.requestSave);
  const generate = useAppStore((state) => state.generate);
  const errorAlertRef = useRef<HTMLDivElement>(null);
  const bannerError = saveError || schemeStatus;

  useEffect(() => {
    void loadCatalogView(profileVersionKey(profile));
    void refreshEditorSnapshot(profile, market);
  }, [profile, market, uiLocale, loadCatalogView, refreshEditorSnapshot]);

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
            <span className="min-w-0 truncate text-sm font-semibold text-ink">{schemeName || t("editor.workspace.unnamed")}</span>
            {!schemeId ? (
              <Badge tone="muted">
                <StatusDot tone="muted" />
                {t("editor.workspace.badgeNew")}
              </Badge>
            ) : dirty ? (
              <Badge tone="gold">
                <StatusDot tone="gold" />
                {t("editor.workspace.badgeUnsaved")}
              </Badge>
            ) : schemeStatus ? (
              <Badge tone="ember">
                <StatusDot tone="ember" />
                {t("editor.workspace.badgeNotSynced")}
              </Badge>
            ) : (
              <Badge tone="muted">
                <StatusDot tone="sage" />
                {t("editor.workspace.badgeSaved")}
              </Badge>
            )}
            <span className="hidden text-xs text-ink-faint sm:inline">{t("editor.workspace.ruleCount", { count: ruleCount })}</span>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button variant="ghost" disabled={schemeBusy} onClick={requestLeaveEditor}>
              {t("editor.workspace.cancel")}
            </Button>
            <Tooltip label={t("editor.workspace.previewTip")}>
              <Button disabled={schemeBusy || previewBusy} onClick={() => void generate()}>
                <Eye aria-hidden="true" />
                {previewBusy ? t("editor.workspace.generating") : t("editor.workspace.previewBtn")}
              </Button>
            </Tooltip>
            <Tooltip label={t("editor.workspace.saveTip")}>
              <Button variant="primary" disabled={schemeBusy} onClick={() => void requestSave()}>
                <Save aria-hidden="true" />
                {schemeBusy ? t("editor.workspace.saving") : t("editor.workspace.saveBtn")}
              </Button>
            </Tooltip>
          </div>
        </div>
        {bannerError && !editorDialog && (
          <div ref={errorAlertRef} tabIndex={-1} className="outline-none focus-visible:ring-2 focus-visible:ring-gold-bright rounded-lg">
            <Alert
              tone="ember"
              title={schemeStatus ? t("editor.workspace.notUpdatedTitle") : undefined}
              action={
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" disabled={previewBusy} onClick={() => void generate()}>
                    {t("editor.workspace.viewReport")}
                  </Button>
                  {saveError && !schemeStatus && (
                    <IconButton label={t("editor.workspace.dismissError")} size="icon-sm" onClick={() => setSaveError("")}>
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
        <SoundModule />
        <RulesModule />
      </fieldset>
      <EditorDialogs />
      <SoundPackDialogs />
      <RuleCodeDialogs />
      <ItemPickerDialog />
    </>
  );
}
