"use client";

import { Copy } from "lucide-react";

import { getServerLabel } from "../../../lib/desktop";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Input, Textarea } from "../ui/input";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toast";
import { ImportLeagueField, ImportNameField, ImportServerNotice } from "./import-fields";
import { SchemeInfoDialog } from "./scheme-info-dialog";

/** 过滤器方案用到的全部对话框：名称和描述、卸载、删除、导入分享码、导入确认、手动复制分享码。 */
export function SchemeDialogs() {
  const { t, locale } = useI18n();
  const library = useAppStore((state) => state.library);
  const busy = useAppStore((state) => state.managerBusy);
  const error = useAppStore((state) => state.managerError);
  const dialog = useAppStore((state) => state.managerDialog);
  const setDialog = useAppStore((state) => state.setManagerDialog);
  const updateSchemeInfo = useAppStore((state) => state.updateSchemeInfo);
  const removeFile = useAppStore((state) => state.removeFile);
  const importOpen = useAppStore((state) => state.importOpen);
  const shareCode = useAppStore((state) => state.shareCode);
  const importName = useAppStore((state) => state.importName);
  const importTarget = useAppStore((state) => state.importTarget);
  const importLeague = useAppStore((state) => state.importLeague);
  const shareOutput = useAppStore((state) => state.shareOutput);
  const patch = useAppStore((state) => state.patchManager);
  const confirm = useAppStore((state) => state.confirmManagerDialog);
  const inspectShare = useAppStore((state) => state.inspectShare);
  const importShare = useAppStore((state) => state.importShare);

  const scheme = dialog?.scheme;
  const closeDialog = () => setDialog(null);
  const closeImport = () => patch({ importOpen: false, managerError: "" });

  const copyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareOutput);
      toast.success(t("manager.dialogs.toastShareCopied"));
      patch({ shareOutput: "" });
    } catch {
      toast.error(t("manager.dialogs.toastShareCopyFailed"));
    }
  };

  return (
    <>
      <SchemeInfoDialog
        open={dialog?.kind === "nameDescription"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        title={t("manager.dialogs.nameDescTitle")}
        description={t("manager.dialogs.nameDescDescription")}
        initialName={scheme?.name ?? ""}
        initialDescription={scheme?.description ?? ""}
        submitLabel={t("common.actions.save")}
        onSubmit={(name, description) => (scheme ? updateSchemeInfo(scheme.id, name, description) : Promise.resolve())}
      />

      <ConfirmDialog
        open={dialog?.kind === "uninstall"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        busy={busy}
        title={t("manager.dialogs.uninstallTitle", { name: scheme?.name ?? "" })}
        description={t("manager.dialogs.uninstallDesc")}
        size="sm"
        footer={
          <>
            <Button disabled={busy} onClick={closeDialog}>
              {t("common.actions.cancel")}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void confirm()}>
              {t("manager.dialogs.confirmUninstall")}
            </Button>
          </>
        }
      >
        {error && (
          <p role="alert" className="text-sm text-ember">
            {error}
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog?.kind === "remove"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        busy={busy}
        title={t("manager.dialogs.removeTitle", { name: scheme?.name ?? "" })}
        description={t("manager.dialogs.removeDesc")}
        size="sm"
        footer={
          <>
            <Button disabled={busy} onClick={closeDialog}>
              {t("common.actions.cancel")}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void confirm()}>
              {t("common.actions.confirmDelete")}
            </Button>
          </>
        }
      >
        {scheme?.installed && (
          <Switch label={t("manager.dialogs.removeFileSwitch")} checked={removeFile} disabled={busy} onCheckedChange={(checked) => patch({ removeFile: checked })} />
        )}
        {error && (
          <p role="alert" className="text-sm text-ember">
            {error}
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={importOpen}
        onOpenChange={(open) => {
          if (!open) closeImport();
        }}
        busy={busy}
        title={t("manager.dialogs.importShareTitle")}
        description={t("manager.dialogs.importShareDesc")}
        footer={
          <>
            <Button disabled={busy} onClick={closeImport}>
              {t("common.actions.cancel")}
            </Button>
            <Button variant="primary" type="submit" form="scheme-import" disabled={busy || !library || !shareCode.trim()}>
              {t("manager.dialogs.importAction")}
            </Button>
          </>
        }
      >
        <form
          id="scheme-import"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && library && shareCode.trim()) void inspectShare();
          }}
          className="grid gap-4"
        >
          <Field label={t("manager.dialogs.shareCodeLabel")}>
            <Textarea
              required
              className="min-h-28 font-mono text-xs"
              placeholder={t("manager.dialogs.shareCodePlaceholder")}
              maxLength={1404096}
              value={shareCode}
              disabled={busy}
              onChange={(event) => patch({ shareCode: event.target.value })}
            />
          </Field>
          <Field label={t("manager.dialogs.importNameLabel")} hint={t("manager.dialogs.importNameHint")}>
            <Input maxLength={80} value={importName} disabled={busy} onChange={(event) => patch({ importName: event.target.value })} />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-ember">
              {error}
            </p>
          )}
        </form>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(importTarget)}
        onOpenChange={(open) => {
          if (!open) patch({ importTarget: null, managerError: "" });
        }}
        busy={busy}
        title={t("manager.dialogs.importTargetTitle", { server: importTarget ? getServerLabel(importTarget.server, locale) : "" })}
        description={importName.trim() || importTarget?.name}
        size="sm"
        footer={
          <>
            <Button disabled={busy} onClick={() => patch({ importTarget: null, managerError: "" })}>
              {t("common.actions.cancel")}
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => importTarget && void importShare(importTarget.server, importLeague)}>
              {t("manager.dialogs.importAction")}
            </Button>
          </>
        }
      >
        {importTarget && library && (
          <div className="space-y-3">
            <ImportServerNotice server={importTarget.server} current={library.server} />
            {importTarget.conflict && (
              <ImportNameField
                value={importName}
                disabled={busy}
                onChange={(name) => patch({ importName: name })}
              />
            )}
            {importTarget.needsLeague ? (
              <ImportLeagueField
                catalog={importTarget.catalog}
                value={importLeague}
                hint={t("manager.dialogs.importShareLeagueHint")}
                onChange={(value) => patch({ importLeague: value })}
              />
            ) : (
              <p className="text-sm text-ink-muted">
                {importTarget.league ? t("manager.dialogs.leagueDisplay", { league: importTarget.league }) : t("manager.list.pendingLeague")}
                {importTarget.gameVersion ? ` (${importTarget.gameVersion})` : ""}
              </p>
            )}
            {importTarget.description && (
              <p className="text-sm leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{importTarget.description}</p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-ember">
            {error}
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(shareOutput)}
        onOpenChange={(open) => {
          if (!open) patch({ shareOutput: "" });
        }}
        title={t("manager.dialogs.manualShareTitle")}
        description={t("manager.dialogs.manualShareDesc")}
        footer={
          <>
            <Button onClick={() => patch({ shareOutput: "" })}>{t("common.actions.close")}</Button>
            <Button variant="primary" onClick={() => void copyShare()}>
              <Copy aria-hidden="true" />
              {t("common.actions.copy")}
            </Button>
          </>
        }
      >
        <Textarea aria-label={t("manager.dialogs.shareCodeLabel")} className="min-h-40 font-mono text-xs" value={shareOutput} readOnly onFocus={(event) => event.currentTarget.select()} />
      </ConfirmDialog>
    </>
  );
}
