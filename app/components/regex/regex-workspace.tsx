"use client";

import { useEffect, useMemo } from "react";
import { Copy, Eraser, ExternalLink } from "lucide-react";

import { isDesktop } from "../../../lib/desktop";
import { STASH_SEARCH_LIMIT, buildRegex, hasConditions } from "../../../lib/stash-regex";
import { REGEX_ITEM_LABELS, REGEX_LOCALE_LABELS, regexLocale, type RegexItem } from "../../../lib/stash-regex-data";
import { aiShownForViewport, revealInspector, useAppStore, useDockedInspector, useDualRightDock } from "../../state/store";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SegmentedControl } from "../ui/segmented";
import { Tooltip } from "../ui/tooltip";
import { FixedConditions } from "./fixed-conditions";
import { ModGroups } from "./mod-groups";
import { ModList } from "./mod-list";
import { SavedConditionsPanel } from "./saved-conditions";
import { SavedDialogs } from "./saved-conditions-dialogs";

const ITEMS = (Object.keys(REGEX_ITEM_LABELS) as RegexItem[]).map((value) => ({ value, label: REGEX_ITEM_LABELS[value] }));

/** 地图碑牌工具：为换界石和碑牌生成仓库搜索框里用的正则。顶部工具栏直接提供字数统计、复制正则与打开集市；完整正则预览、集市选项和匹配方式在检查器里。 */
export function RegexWorkspace() {
  const item = useAppStore((state) => state.regexItem);
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const hasAny = useMemo(() => hasConditions(conditions), [conditions]);
  const setItem = useAppStore((state) => state.setRegexItem);
  const reset = useAppStore((state) => state.resetRegex);
  const copy = useAppStore((state) => state.copyRegex);
  const openTradeMarket = useAppStore((state) => state.openTradeMarket);
  const server = useAppStore((state) => state.library?.server) ?? "international";
  const locale = regexLocale(server);
  const result = useMemo(() => buildRegex(item, locale, conditions), [item, locale, conditions]);
  const docked = useDockedInspector();
  const dual = useDualRightDock();

  // 顶栏的服务器控件要等过滤器方案读到才能切换：还没读到时补读一次。
  useEffect(() => {
    if (isDesktop() && !useAppStore.getState().library) void useAppStore.getState().reloadLibrary();
  }, []);

  // 宽窗口进来且不会挤掉已打开的 AI 助手时展开检查器；窄窗口或单栏模式下不打断正在进行的 AI 对话。
  useEffect(() => {
    if (docked && (dual || !aiShownForViewport())) useAppStore.getState().setInspectorOpen(true);
  }, [docked, dual]);
  useEffect(() => {
    if (hasAny && (dual || !aiShownForViewport())) revealInspector();
  }, [hasAny, dual]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl ariaLabel="物品" value={item} onValueChange={setItem} options={ITEMS} />
        <Badge className="h-7 px-2">{REGEX_LOCALE_LABELS[locale]}</Badge>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Tooltip label={result.tooLong ? "超出游戏搜索框 250 字上限，粘贴后会被截断" : "当前生成的仓库搜索正则字数"}>
            <Badge tone={result.tooLong ? "ember" : "muted"} className="h-7 px-2 font-mono">
              {result.length} / {STASH_SEARCH_LIMIT}
            </Badge>
          </Tooltip>
          <Button size="sm" onClick={() => void openTradeMarket()}>
            <ExternalLink aria-hidden="true" />
            打开集市
          </Button>
          <Button variant="primary" size="sm" disabled={!result.text} onClick={() => void copy()}>
            <Copy aria-hidden="true" />
            复制正则
          </Button>
          <Button variant="ghost" size="sm" disabled={!hasAny} onClick={reset}>
            <Eraser aria-hidden="true" />
            清空条件
          </Button>
        </div>
      </div>
      <SavedConditionsPanel />
      <FixedConditions item={item} locale={locale} />
      {conditions.mode === "advanced" && <ModGroups item={item} locale={locale} />}
      <ModList item={item} locale={locale} />
      <SavedDialogs />
    </div>
  );
}
