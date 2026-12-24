"use client";

import { RefreshCw } from "lucide-react";

import { formatDateTime } from "../../../lib/i18n/locale";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore, useEditorMarket } from "../../state/store";
import { Badge, StatusDot } from "../ui/badge";
import { IconButton } from "../ui/button";
import { Panel } from "../ui/panel";
import { Select, type SelectGroup } from "../ui/select";

/** 模块 ①：赛季与行情。 */
export function SeasonModule() {
  const { t, locale } = useI18n();
  const league = useAppStore((state) => state.profile.league);
  const originalLeague = useAppStore((state) => state.profile.originalLeague);
  const leagueCatalog = useAppStore((state) => state.leagueCatalog);
  const loading = useAppStore((state) => state.marketLoading);
  const marketError = useAppStore((state) => state.marketError);
  const selectLeague = useAppStore((state) => state.selectLeague);
  const refreshMarket = useAppStore((state) => state.refreshMarket);
  const market = useAppStore((state) => state.market);
  const { matching, selected } = useEditorMarket();

  // 服务器和赛季都对得上时展示真实行情（即使已过期，也能提示缓存时间）。
  const shown = matching ? market : selected;
  const usable = Boolean(shown.rates) && Date.parse(shown.expiresAt) >= Date.now();
  const tone = loading ? "gold" : marketError ? "ember" : usable ? "sage" : "muted";
  const statusText = loading
    ? t("editor.season.loading", { league })
    : marketError ||
      (shown.rates
        ? t(usable ? "editor.season.marketTime" : "editor.season.marketTimeExpired", { time: formatDateTime(shown.capturedAt, locale) })
        : t("editor.season.noMarket"));

  const leagueGroups: SelectGroup[] | undefined = leagueCatalog
    ? [false, true].map((permanent) => ({
        label: permanent ? t("editor.season.permanent") : t("editor.season.seasonGroup"),
        options: leagueCatalog.leagues
          .filter((option) => option.permanent === permanent)
          .map((option) => ({ value: option.id, label: option.label })),
      }))
    : undefined;
  if (league && leagueGroups && !leagueCatalog?.leagues.some((option) => option.id === league)) {
    leagueGroups.unshift({ label: t("editor.season.originalGroup"), options: [{ value: league, label: league }] });
  }
  const leagueOptions = leagueCatalog || !league ? undefined : [{ value: league, label: league }];

  return (
    <Panel
      id="module-season"
      title={t("editor.season.title")}
      description={t("editor.season.description")}
      bodyClassName="p-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex w-full max-w-xl items-center gap-2 sm:max-w-sm">
          <Select
            value={league}
            onValueChange={selectLeague}
            groups={leagueGroups}
            options={leagueOptions}
            disabled={loading}
            ariaLabel={t("editor.season.selectLabel")}
            placeholder={t("editor.season.placeholder")}
          />
          <IconButton label={t("editor.season.refresh")} variant="secondary" disabled={loading} onClick={() => void refreshMarket()}>
            <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
          </IconButton>
        </div>
        <Badge tone={tone} className="h-6 min-w-0 max-w-full" title={statusText}>
          <StatusDot tone={tone} className={loading ? "animate-pulse" : undefined} />
          <span className="truncate">{statusText}</span>
        </Badge>
        {originalLeague && originalLeague !== league && (
          <p className="text-xs whitespace-nowrap text-gold-bright">{t("editor.season.original", { league: originalLeague })}</p>
        )}
      </div>
    </Panel>
  );
}
