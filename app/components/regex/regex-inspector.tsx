import { useEffect, useMemo } from "react";
import { Copy, ExternalLink } from "lucide-react";

import { STASH_SEARCH_LIMIT, buildRegex } from "../../../lib/stash-regex";
import { REGEX_ITEM_LABELS, REGEX_LOCALE_LABELS, regexLocale } from "../../../lib/stash-regex-data";
import { TRADE_STATUSES, tradeLeague } from "../../../lib/trade-link";
import { cn } from "../../../lib/cn";
import { useAppStore } from "../../state/store";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { SegmentedControl } from "../ui/segmented";
import { Select } from "../ui/select";

/** 地图碑牌工具的检查器：生成的正则、集市（赛季、交易方式、打开集市）和匹配方式，跟着左侧的条件实时变。 */
export function RegexInspector() {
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
  const locale = regexLocale(server);
  const result = useMemo(() => buildRegex(item, locale, conditions), [item, locale, conditions]);
  const where = `${REGEX_ITEM_LABELS[item]} · ${REGEX_LOCALE_LABELS[locale]}`;
  const advanced = conditions.mode === "advanced";

  // 集市的赛季表先读好；读不到时打开集市那一步会再试并提示。
  useEffect(() => {
    void useAppStore.getState().loadTradeLeagues().catch(() => {});
  }, [server]);

  return (
    <div className="space-y-4 p-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">正则</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink-muted">复制到游戏仓库的搜索框。</p>
        <div
          role="region"
          aria-label="正则"
          data-no-locale-convert=""
          tabIndex={0}
          className="mt-3 max-h-80 overflow-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-text"
        >
          {result.text || <span className="font-sans text-ink-faint">选择条件后生成正则。</span>}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 truncate text-ink-faint">{where}</span>
          <span className={cn("shrink-0 font-mono", result.tooLong ? "text-ember" : "text-ink-muted")}>
            {result.length} / {STASH_SEARCH_LIMIT}
          </span>
        </div>
        {result.tooLong && (
          <p role="alert" className="mt-1 text-xs leading-relaxed text-ember">
            超出游戏搜索框上限，粘贴后会被截断。
          </p>
        )}
        <Button className="mt-3 w-full" disabled={!result.text} onClick={() => void copy()}>
          <Copy aria-hidden="true" />
          复制正则
        </Button>
      </div>
      <div className="border-t border-line pt-4">
        <h3 className="text-sm font-semibold text-ink">集市</h3>
        <Field label="赛季" className="mt-3">
          <Select
            ariaLabel="集市赛季"
            value={leagues ? tradeLeague(leagues, leaguePick || undefined) : ""}
            onValueChange={setLeague}
            options={leagues?.map((league) => ({ value: league, label: league }))}
            placeholder="读取中…"
            disabled={!leagues}
          />
        </Field>
        <Field label="交易方式" className="mt-3">
          <Select ariaLabel="交易方式" value={status} onValueChange={(next) => setStatus(next as typeof status)} options={TRADE_STATUSES.map((entry) => ({ value: entry.value, label: entry.label }))} />
        </Field>
        <Button className="mt-3 w-full" onClick={() => void openTradeMarket()}>
          <ExternalLink aria-hidden="true" />
          打开集市
        </Button>
        <p className="mt-2 text-xs leading-relaxed text-ink-muted">在系统默认的浏览器里按当前条件搜索，需在浏览器里登录过集市。</p>
      </div>
      {!advanced && (
        <div className="border-t border-line pt-4">
          <h4 className="text-xs font-medium text-ink-muted">匹配方式</h4>
          <SegmentedControl
            className="mt-2"
            ariaLabel="包含的词缀之间的匹配方式"
            value={conditions.match}
            onValueChange={(next) => patch({ match: next })}
            options={[{ value: "all", label: "全部满足" }, { value: "any", label: "任一满足" }]}
          />
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">匹配方式仅作用于包含的词缀；固定条件和排除的词缀始终生效。</p>
        </div>
      )}
    </div>
  );
}
