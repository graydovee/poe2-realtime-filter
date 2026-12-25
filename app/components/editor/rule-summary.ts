import type { FilterRule } from "../../../lib/types";
import { i18n } from "../../i18n";
import { useAppStore } from "../../state/store";

/** 规则匹配条件的摘要，直接读取后端投影的 `editorSnapshot.ruleViews`。 */
export function ruleSummary(rule: FilterRule, _versionOrLeague?: string | null) {
  const view = useAppStore.getState().editorSnapshot?.ruleViews[rule.id];
  if (view?.summary) return view.summary;
  const hasCats = Boolean(rule.target.categoryPaths?.length);
  const hasItems = Boolean(rule.target.itemIds?.length);
  const hasRange = Boolean(rule.target.range?.min || rule.target.range?.max);
  if (!hasCats && !hasItems && !hasRange) return i18n.t("editor.ruleSummary.choose");
  return "";
}
