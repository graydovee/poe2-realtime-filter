"use client";

import { useId, useState } from "react";

import { SAVED_NAME_MAX, type SavedConditions } from "../../../lib/saved-conditions";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Input } from "../ui/input";

/** 常用条件的对话框：保存当前的条件（同一物品下重名时先确认覆盖）、重命名和删除确认。 */
export function SavedDialogs() {
  const { t } = useI18n();
  const dialog = useAppStore((state) => state.savedDialog);
  const list = useAppStore((state) => state.savedConditions);
  const item = useAppStore((state) => state.regexItem);
  const busy = useAppStore((state) => state.savedBusy);
  const error = useAppStore((state) => state.savedError);
  const save = useAppStore((state) => state.saveSavedConditions);
  const rename = useAppStore((state) => state.renameSavedConditions);
  const remove = useAppStore((state) => state.removeSavedConditions);
  const close = () => useAppStore.getState().setSavedDialog(null);
  const saved = dialog && "id" in dialog ? list?.find((entry) => entry.id === dialog.id) : undefined;

  return (
    <>
      <NameDialog
        open={dialog?.kind === "save"}
        title={t("regex.saved.dialog.saveTitle")}
        description={t("regex.saved.dialog.saveDesc")}
        initialName=""
        submitLabel={t("common.actions.save")}
        existing={(name) => list?.find((entry) => entry.item === item && entry.name === name)}
        onSubmit={save}
      />
      <NameDialog
        open={dialog?.kind === "rename"}
        title={t("regex.saved.dialog.renameTitle")}
        initialName={saved?.name ?? ""}
        submitLabel={t("common.actions.save")}
        onSubmit={(name) => (saved ? rename(saved.id, name) : Promise.resolve())}
      />
      <ConfirmDialog
        open={dialog?.kind === "remove"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        busy={busy}
        title={t("regex.saved.dialog.removeTitle", { name: saved?.name ?? "" })}
        description={t("regex.saved.dialog.removeDesc")}
        size="sm"
        footer={
          <>
            <Button disabled={busy} onClick={close}>
              {t("common.actions.cancel")}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => saved && void remove(saved.id)}>
              {t("common.actions.confirmDelete")}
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
    </>
  );
}

/**
 * 常用条件的名称。输入值只在对话框里保存：每次打开时用条目当时的名字初始化；
 * 没写成的原因来自 store，显示在名称下面。
 * 带上 `existing` 时（保存）：名字和同一物品下已有的一样，先显示提示并把按钮换成「覆盖」，再提交一次才覆盖那一条。
 */
function NameDialog({
  open,
  title,
  description,
  initialName,
  submitLabel,
  existing,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description?: string;
  initialName: string;
  submitLabel: string;
  /** 返回同一物品下已经用了这个名字的条目。 */
  existing?: (name: string) => SavedConditions | undefined;
  /** `overwrite` 为真时替换同名的那一条。 */
  onSubmit: (name: string, overwrite: boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const formId = useId();
  const busy = useAppStore((state) => state.savedBusy);
  const error = useAppStore((state) => state.savedError);
  const [name, setName] = useState(initialName);
  const [conflict, setConflict] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  // 开关状态变化的那一次渲染记下当时的值；只在这一次渲染里调整自己的状态。
  if (open !== wasOpen) {
    setWasOpen(open);
    setName(initialName);
    setConflict("");
  }
  const close = () => useAppStore.getState().setSavedDialog(null);
  const trimmed = name.trim();
  // 用户确认过要覆盖的就是现在输入的这个名字；改了名字就回到普通的保存。
  const overwrite = Boolean(conflict) && conflict === trimmed;

  async function submit() {
    if (!trimmed || busy) return;
    if (!overwrite && existing?.(trimmed)) {
      setConflict(trimmed);
      return;
    }
    await onSubmit(trimmed, overwrite);
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      busy={busy}
      title={title}
      description={description}
      size="sm"
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {t("common.actions.cancel")}
          </Button>
          <Button variant={overwrite ? "danger" : "primary"} type="submit" form={formId} disabled={busy || !trimmed}>
            {busy ? t("common.actions.saving") : overwrite ? t("regex.saved.dialog.overwrite") : submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label={t("regex.saved.dialog.nameLabel")} error={error}>
          <Input required maxLength={SAVED_NAME_MAX} autoFocus value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
        </Field>
        {overwrite && (
          <p role="alert" className="text-xs leading-relaxed text-ember">
            {t("regex.saved.dialog.overwriteWarning", { name: trimmed })}
          </p>
        )}
      </form>
    </ConfirmDialog>
  );
}
