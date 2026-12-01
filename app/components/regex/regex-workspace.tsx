"use client";

import { useEffect, useMemo } from "react";
import { Eraser } from "lucide-react";

import { isDesktop } from "../../../lib/desktop";
import { hasConditions } from "../../../lib/stash-regex";
import { REGEX_ITEM_LABELS, REGEX_LOCALE_LABELS, regexLocale, type RegexItem } from "../../../lib/stash-regex-data";
import { revealInspector, useAppStore, useDockedInspector } from "../../state/store";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SegmentedControl } from "../ui/segmented";
import { FixedConditions } from "./fixed-conditions";
import { ModGroups } from "./mod-groups";
import { ModList } from "./mod-list";
import { SavedConditionsPanel } from "./saved-conditions";
import { SavedDialogs } from "./saved-conditions-dialogs";

const ITEMS = (Object.keys(REGEX_ITEM_LABELS) as RegexItem[]).map((value) => ({ value, label: REGEX_ITEM_LABELS[value] }));

/** 正则工具：为换界石和碑牌生成仓库搜索框里用的正则。主区是常用条件、固定条件、词缀组合（高级模式）和词缀，生成的正则和集市在检查器里。语言跟着顶栏的服务器走。 */
export function RegexWorkspace() {
  const item = useAppStore((state) => state.regexItem);
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const hasAny = useMemo(() => hasConditions(conditions), [conditions]);
  const setItem = useAppStore((state) => state.setRegexItem);
  const reset = useAppStore((state) => state.resetRegex);
  const server = useAppStore((state) => state.library?.server) ?? "international";
  const locale = regexLocale(server);
  const docked = useDockedInspector();

  // 顶栏的服务器控件要等过滤器方案读到才能切换：还没读到时补读一次。
  useEffect(() => {
    if (isDesktop() && !useAppStore.getState().library) void useAppStore.getState().reloadLibrary();
  }, []);

  // 正则在检查器里：宽窗口进来时展开停靠的检查器，窄窗口等选了条件再唤出侧滑层。
  useEffect(() => {
    if (docked) useAppStore.getState().setInspectorOpen(true);
  }, [docked]);
  useEffect(() => {
    if (hasAny) revealInspector();
  }, [hasAny]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl ariaLabel="物品" value={item} onValueChange={setItem} options={ITEMS} />
        <Badge className="h-7 px-2">{REGEX_LOCALE_LABELS[locale]}</Badge>
        <Button variant="ghost" size="sm" className="ml-auto" disabled={!hasAny} onClick={reset}>
          <Eraser aria-hidden="true" />
          清空条件
        </Button>
      </div>
      <SavedConditionsPanel />
      <FixedConditions item={item} locale={locale} />
      {conditions.mode === "advanced" && <ModGroups item={item} locale={locale} />}
      <ModList item={item} locale={locale} />
      <SavedDialogs />
    </div>
  );
}
