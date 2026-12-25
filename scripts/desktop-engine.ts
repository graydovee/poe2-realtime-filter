import {
  catalogBootstrap,
  editorSnapshot,
  pickerMutateTarget,
  pickerSearch,
  profileMutate,
  regexBootstrap,
  regexMutate,
  validateOverlayCondition,
} from "../lib/profile-ops";
import { toExalted } from "../lib/pricing";
import {
  catalogCategories, catalogSearch, defaultProfile, expandCategoryPaths, expandRuleCategories, marketQuery, regexBuild, regexListMods, tradeLink,
} from "../lib/ai-engine";
import { referenceLeague, tencentCatalog, tencentSnapshot } from "../worker/tencent-market";
import { generateFilter } from "../lib/filter-engine";
import { extractBaseCurrencyMappings, inspectBaseFilter } from "../lib/baseline-effects";
import { inspectBaseRules } from "../lib/base-overlays";
import { CURRENT_GAME_VERSION, FALLBACK_SNAPSHOT, allShareCatalogs, getCatalog, profileGameVersion, resolveGameVersion, shareCatalog } from "../lib/data";
import { DESKTOP_ENGINE_TEXT as T } from "../lib/i18n/domain";
import { DEFAULT_UI_LOCALE, isUiLocale, type UiLocale } from "../lib/i18n/locale";
import { normalizeLeague } from "../lib/profile";
import { validateProfile } from "../lib/profile-validation";
import type { BaseOverlay, FilterProfile, LeagueCatalog, LeagueOption, MarketSnapshot } from "../lib/types";
import { internationalSnapshot } from "../worker/international-market";
import { NINJA_TYPES } from "../worker/market-adapter.mjs";
import { NINJA_STASH_TYPES } from "../worker/unique-market";

const localeOf = (input: unknown): UiLocale => {
  const value = input && typeof input === "object" ? (input as { uiLocale?: unknown }).uiLocale : undefined;
  return isUiLocale(value) ? value : DEFAULT_UI_LOCALE;
};

function catalog(input: { economyLeagues?: Array<{ name: string; displayName?: string; hardcore?: boolean; isPrivate?: boolean }>; uiLocale?: UiLocale }): LeagueCatalog {
  const leagues = new Map<string, LeagueOption>();
  for (const entry of input.economyLeagues ?? []) {
    if (entry.isPrivate) continue;
    const id = normalizeLeague(entry.name);
    leagues.set(id, { id, label: entry.displayName || id, hardcore: Boolean(entry.hardcore || /^HC\b|^Hardcore$/i.test(id)), permanent: id === "Standard" || id === "Hardcore" });
  }
  if (!leagues.size) throw new Error(T.ninjaNoLeagues(localeOf(input)));
  for (const id of ["Standard", "Hardcore"]) {
    if (!leagues.has(id)) leagues.set(id, { id, label: id, hardcore: id === "Hardcore", permanent: true });
  }
  return { leagues: [...leagues.values()], defaultLeague: [...leagues.values()].find((entry) => !entry.hardcore && !entry.permanent)?.id ?? "Standard", capturedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString() };
}

/** 行情解析用的目录：按赛季对应的大版本取原始物品与传奇条目。 */
const pricedCatalog = (league?: string) => {
  const bundle = getCatalog(league);
  return [...bundle.itemCatalog, ...bundle.uniques];
};

const api = {
  types: () => NINJA_TYPES,
  stashTypes: () => NINJA_STASH_TYPES,
  catalog,
  shareCatalog: (input?: { league?: string; version?: string; gameVersion?: string }) =>
    shareCatalog(input?.gameVersion ?? input?.version ?? input?.league),
  shareCatalogs: () => allShareCatalogs(),
  currentGameVersion: () => CURRENT_GAME_VERSION,
  resolveGameVersion: (input?: { gameVersion?: string; league?: string }) => profileGameVersion(input),
  snapshot: (input: Parameters<typeof internationalSnapshot>[0]) => internationalSnapshot(input, pricedCatalog(input.league)),
  referenceLeague: ({ league, catalog }: { league: string; catalog: LeagueCatalog }) => referenceLeague(league, catalog),
  tencentCatalog,
  tencentSnapshot: (input: Parameters<typeof tencentSnapshot>[0]) => tencentSnapshot(input, pricedCatalog(input.league)),
  validate: (input: unknown) => validateProfile(input, localeOf(input)),
  baseStyles: ({ text, audio, gameVersion, league, uiLocale }: { text: string; audio: Record<string, string>; gameVersion?: string; league?: string; uiLocale?: UiLocale }) =>
    inspectBaseFilter(text, audio, gameVersion ?? league, localeOf({ uiLocale })),
  baseSoundMappings: ({ text, audio, gameVersion, league }: { text: string; audio: Record<string, string>; gameVersion?: string; league?: string }) =>
    extractBaseCurrencyMappings(text, audio, gameVersion ?? league),
  // 草稿里的修改可以还没填完，这里只读它的结构，不跑方案校验。
  baseRules: ({ text, audio, baseName, overlays, uiLocale }: { text: string; audio: Record<string, string>; baseName: string; overlays: unknown; uiLocale?: UiLocale }) =>
    inspectBaseRules(text, audio, baseName, Array.isArray(overlays) ? overlays as BaseOverlay[] : [], localeOf({ uiLocale })),
  catalogSearch,
  catalogCategories,
  expandCategoryPaths,
  expandRuleCategories,
  marketQuery,
  regexListMods,
  regexBuild,
  tradeLink,
  defaultProfile,
  catalogBootstrap,
  editorSnapshot,
  profileMutate,
  pickerSearch,
  pickerMutateTarget,
  validateOverlayCondition,
  regexBootstrap,
  regexMutate,
  requiresMarket: (input: unknown) => validateProfile(input, localeOf(input)).rules.some((rule) => rule.enabled && rule.target.priceEnabled !== false && Boolean(rule.target.range)),
  generate: ({ profile, baseline, baselineName, market, distinguishCustom, uiLocale: rawLocale, prevalidated }: { profile: unknown; baseline: string | null; baselineName: string | null; market?: MarketSnapshot; distinguishCustom?: boolean; uiLocale?: UiLocale; prevalidated?: boolean }) => {
    const uiLocale = localeOf({ uiLocale: rawLocale });
    const valid = prevalidated ? (profile as FilterProfile) : validateProfile(profile, uiLocale);
    const server = valid.server ?? "international";
    const quote = market?.league === valid.league && (market.server ?? "international") === server && Date.parse(market.expiresAt) >= Date.now()
      ? market : { ...FALLBACK_SNAPSHOT, server, league: valid.league };
    if (server === "tencent") {
      const cutoff = Date.now() - 86400000;
      quote.prices = Object.fromEntries(Object.entries(quote.prices).filter(([, price]) => Date.parse(price.capturedAt) > cutoff));
    }
    const priceRules = valid.rules.filter((rule) => rule.enabled && rule.target.priceEnabled !== false && rule.target.range);
    // 价格区间的每个端点都要能换算成崇高石；区间里选中的个别物品没有报价不算错误，它们只是不被这条规则命中。
    const unpricedBound = priceRules
      .flatMap((rule) => [rule.target.range?.min, rule.target.range?.max].map((point) => ({ rule, point })))
      .find(({ point }) => point && toExalted(point, quote.rates, quote.prices) === undefined);
    const marketIssue = priceRules.length && !quote.rates
      ? T.waitingValidMarket(uiLocale)
      : unpricedBound
        ? T.missingBoundPrice(unpricedBound.rule.name, unpricedBound.point?.currency === "annulment", uiLocale)
        : undefined;
    const bundle = generateFilter(valid, baseline, quote, { includeMarketTimestamp: false, baselineName: baselineName ?? undefined, distinguishCustom: distinguishCustom ?? true, uiLocale });
    if (marketIssue) bundle.safetyReport.warnings.push(marketIssue);
    return { ...bundle, market: quote, marketIssue };
  },
};

export function dispatch(method: keyof typeof api, payload: string): string {
  return JSON.stringify((api[method] as (arg: unknown) => unknown)(JSON.parse(payload)));
}
