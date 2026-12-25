"use client";

import { useEffect } from "react";
import { Check, Copy, Eraser, ExternalLink, Languages } from "lucide-react";

import { isDesktop } from "../../../lib/desktop";
import { REGEX_ITEM_KEYS, STASH_SEARCH_LIMIT, type RegexLocale } from "../../state/regex-types";
import { useI18n } from "../../hooks/use-i18n";
import { aiShownForViewport, effectiveRegexLocale, revealInspector, useAppStore, useDockedInspector, useDualRightDock } from "../../state/store";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { SegmentedControl } from "../ui/segmented";
import { Tooltip } from "../ui/tooltip";
import { FixedConditions } from "./fixed-conditions";
import { ModGroups } from "./mod-groups";
import { ModList } from "./mod-list";
import { SavedConditionsPanel } from "./saved-conditions";
import { SavedDialogs } from "./saved-conditions-dialogs";

const REGEX_LOCALES: readonly RegexLocale[] = ["cn", "tw", "us"];

/** 正则语言选择：对应游戏客户端的语言，决定生成的仓库搜索正则文本；「跟随界面」取界面语言对应的游戏语言。 */
function RegexLanguageMenu({ locale }: { locale: RegexLocale }) {
  const { t } = useI18n();
  const override = useAppStore((state) => state.regexLocaleOverride);
  const setOverride = useAppStore((state) => state.setRegexLocaleOverride);
  const autoLabel = t("regex.toolbar.regexLang.followUi", { lang: t(`regex.toolbar.regexLang.${locale}`) });
  const options: Array<{ value: RegexLocale | null; label: string }> = [
    { value: null, label: autoLabel },
    ...REGEX_LOCALES.map((entry) => ({ value: entry, label: t(`regex.toolbar.regexLang.${entry}`) })),
  ];
  return (
    <DropdownMenu>
      <Tooltip label={t("regex.toolbar.regexLang.tooltip")}>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="secondary" aria-label={t("regex.toolbar.regexLang.aria")} className="h-7 gap-1.5 px-2">
            <Languages aria-hidden="true" />
            <span>{t(`regex.toolbar.regexLang.short.${locale}`)}</span>
            {override === null && <span className="text-ink-faint">{t("regex.toolbar.regexLang.followUiShort")}</span>}
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start">
        {options.map((option) => (
          <DropdownMenuItem key={option.value ?? "auto"} onSelect={() => setOverride(option.value)}>
            <span className="flex w-4 shrink-0 items-center justify-center">
              {override === option.value && <Check aria-hidden="true" className="size-3.5 text-gold-bright" />}
            </span>
            <span>{option.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 地图碑牌工具：为换界石和碑牌生成仓库搜索框里用的正则。顶部工具栏直接提供字数统计、复制正则与打开集市；完整正则预览、集市选项和匹配方式在检查器里。 */
export function RegexWorkspace() {
  const { t } = useI18n();
  const item = useAppStore((state) => state.regexItem);
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const result = useAppStore((state) => state.regexResults[item]);
  const hasAny = result.hasConditions;
  const setItem = useAppStore((state) => state.setRegexItem);
  const reset = useAppStore((state) => state.resetRegex);
  const copy = useAppStore((state) => state.copyRegex);
  const openTradeMarket = useAppStore((state) => state.openTradeMarket);
  const loadRegexBootstrap = useAppStore((state) => state.loadRegexBootstrap);
  const refreshRegexResult = useAppStore((state) => state.refreshRegexResult);
  const locale = useAppStore(effectiveRegexLocale);
  const docked = useDockedInspector();
  const dual = useDualRightDock();
  const items = REGEX_ITEM_KEYS.map((value) => ({ value, label: t(`regex.toolbar.items.${value}`) }));

  // 顶栏的服务器控件要等过滤器方案读到才能切换：还没读到时补读一次。
  useEffect(() => {
    if (isDesktop() && !useAppStore.getState().library) void useAppStore.getState().reloadLibrary();
  }, []);
  useEffect(() => {
    void loadRegexBootstrap();
    void refreshRegexResult();
  }, [locale, loadRegexBootstrap, refreshRegexResult]);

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
        <SegmentedControl ariaLabel={t("regex.toolbar.itemAria")} value={item} onValueChange={setItem} options={items} />
        <RegexLanguageMenu locale={locale} />
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Tooltip
            label={
              result.tooLong
                ? t("regex.toolbar.charCountOverTooltip", { limit: STASH_SEARCH_LIMIT })
                : t("regex.toolbar.charCountTooltip")
            }
          >
            <Badge tone={result.tooLong ? "ember" : "muted"} className="h-7 px-2 font-mono">
              {result.length} / {STASH_SEARCH_LIMIT}
            </Badge>
          </Tooltip>
          <Button size="sm" onClick={() => void openTradeMarket()}>
            <ExternalLink aria-hidden="true" />
            {t("regex.toolbar.openTrade")}
          </Button>
          <Button variant="primary" size="sm" disabled={!result.text} onClick={() => void copy()}>
            <Copy aria-hidden="true" />
            {t("regex.toolbar.copyRegex")}
          </Button>
          <Button variant="ghost" size="sm" disabled={!hasAny} onClick={reset}>
            <Eraser aria-hidden="true" />
            {t("regex.toolbar.clearConditions")}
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
