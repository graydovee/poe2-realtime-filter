import { useEffect, useMemo } from "react";
import { Copy, ExternalLink } from "lucide-react";

import { STASH_SEARCH_LIMIT, buildRegex } from "../../../lib/stash-regex";
import { tradeLeague } from "../../../lib/trade-link";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { effectiveRegexLocale, useAppStore } from "../../state/store";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { SegmentedControl } from "../ui/segmented";
import { Select } from "../ui/select";

/** 地图碑牌工具的检查器：生成的正则、集市（赛季、交易方式、打开集市）和匹配方式，跟着左侧的条件实时变。 */
export function RegexInspector() {
  const { t } = useI18n();
  const item = useAppStore((state) => state.regexItem);
  const conditions = useAppStore((state) => state.regexConditions[item]);
  const server = useAppStore((state) => state.library?.server) ?? "international";
  const leagues = useAppStore((state) => state.tradeLeagues[server]);
  const leaguePick = useAppStore((state) => state.tradeLeaguePick[server]);
  const status = useAppStore((state) => state.tradeStatus);
  const patch = useAppStore((state) => state.patchRegex);
  const copy = useAppStore((state) => state.copyRegex);
  const setLeague = useAppStore((state) => state.setTradeLeague);
  const setStatus = useAppStore((state) => state.setTradeStatus);
  const openTradeMarket = useAppStore((state) => state.openTradeMarket);
  const locale = useAppStore(effectiveRegexLocale);
  const result = useMemo(() => buildRegex(item, locale, conditions), [item, locale, conditions]);
  const where = `${t(`regex.toolbar.items.${item}`)} · ${t(`regex.toolbar.regexLang.${locale}`)}`;
  const tradeStatuses = ["securable", "available", "onlineleague", "online", "any"] as const;
  const advanced = conditions.mode === "advanced";

  // 集市的赛季表先读好；读不到时打开集市那一步会再试并提示。
  useEffect(() => {
    void useAppStore.getState().loadTradeLeagues().catch(() => {});
  }, [server]);

  return (
    <div className="space-y-4 p-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">{t("regex.inspector.regexTitle")}</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink-muted">{t("regex.inspector.regexDesc")}</p>
        <div
          role="region"
          aria-label={t("regex.inspector.regexAria")}
          tabIndex={0}
          className="mt-3 max-h-80 overflow-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-text"
        >
          {result.text || <span className="font-sans text-ink-faint">{t("regex.inspector.regexPlaceholder")}</span>}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 truncate text-ink-faint">{where}</span>
          <span className={cn("shrink-0 font-mono", result.tooLong ? "text-ember" : "text-ink-muted")}>
            {result.length} / {STASH_SEARCH_LIMIT}
          </span>
        </div>
        {result.tooLong && (
          <p role="alert" className="mt-1 text-xs leading-relaxed text-ember">
            {t("regex.inspector.tooLongAlert")}
          </p>
        )}
        <Button className="mt-3 w-full" disabled={!result.text} onClick={() => void copy()}>
          <Copy aria-hidden="true" />
          {t("regex.inspector.copyRegex")}
        </Button>
      </div>
      <div className="border-t border-line pt-4">
        <h3 className="text-sm font-semibold text-ink">{t("regex.inspector.tradeTitle")}</h3>
        <Field label={t("regex.inspector.leagueLabel")} className="mt-3">
          <Select
            ariaLabel={t("regex.inspector.leagueAria")}
            value={leagues ? tradeLeague(leagues, leaguePick || undefined) : ""}
            onValueChange={setLeague}
            options={leagues?.map((league) => ({ value: league, label: league }))}
            placeholder={t("regex.inspector.loadingLeagues")}
            disabled={!leagues}
          />
        </Field>
        <Field label={t("regex.inspector.tradeStatusLabel")} className="mt-3">
          <Select ariaLabel={t("regex.inspector.tradeStatusAria")} value={status} onValueChange={(next) => setStatus(next as typeof status)} options={tradeStatuses.map((entry) => ({ value: entry, label: t(`regex.inspector.tradeStatuses.${entry}`) }))} />
        </Field>
        <Button className="mt-3 w-full" onClick={() => void openTradeMarket()}>
          <ExternalLink aria-hidden="true" />
          {t("regex.inspector.openTrade")}
        </Button>
        <p className="mt-2 text-xs leading-relaxed text-ink-muted">{t("regex.inspector.tradeHint")}</p>
      </div>
      {!advanced && (
        <div className="border-t border-line pt-4">
          <h4 className="text-xs font-medium text-ink-muted">{t("regex.inspector.matchTitle")}</h4>
          <SegmentedControl
            className="mt-2"
            ariaLabel={t("regex.inspector.matchAria")}
            value={conditions.match}
            onValueChange={(next) => patch({ match: next })}
            options={[{ value: "all", label: t("regex.inspector.matchAll") }, { value: "any", label: t("regex.inspector.matchAny") }]}
          />
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">{t("regex.inspector.matchHint")}</p>
        </div>
      )}
    </div>
  );
}
