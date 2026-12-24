"use client";

import { ClipboardPaste, Copy } from "lucide-react";

import { useI18n } from "../../hooks/use-i18n";
import type { RuleClipboardModule } from "../../state/editor";
import { useAppStore } from "../../state/store";
import { IconButton } from "../ui/button";
import { toast } from "../ui/toast";

/** 卡片标题栏右侧的复制、粘贴按钮：复制把当前规则这个模块的内容写进内置粘贴板对应的一格，粘贴把它原样写回当前规则。 */
export function CopyPasteButtons({
  ruleId,
  module,
  title,
  copyDisabled = false,
}: {
  ruleId: string;
  module: RuleClipboardModule;
  /** 模块在界面上的名字，用在按钮的可读名称、提示和操作反馈里。 */
  title: string;
  copyDisabled?: boolean;
}) {
  const { t } = useI18n();
  const copied = useAppStore((state) => state.ruleClipboard[module]);
  const copyRuleModule = useAppStore((state) => state.copyRuleModule);
  const pasteRuleModule = useAppStore((state) => state.pasteRuleModule);

  return (
    <div className="flex items-center gap-1">
      <IconButton
        label={t("editor.copyPaste.copyAria", { title })}
        size="icon-sm"
        disabled={copyDisabled}
        onClick={() => {
          copyRuleModule(ruleId, module);
          toast.success(t("editor.copyPaste.copied", { title }));
        }}
      >
        <Copy aria-hidden="true" className="size-3.5" />
      </IconButton>
      <IconButton
        label={t("editor.copyPaste.pasteAria", { title })}
        size="icon-sm"
        disabled={!copied}
        onClick={() => {
          if (pasteRuleModule(ruleId, module)) toast.success(t("editor.copyPaste.pasted", { title }));
        }}
      >
        <ClipboardPaste aria-hidden="true" className="size-3.5" />
      </IconButton>
    </div>
  );
}
