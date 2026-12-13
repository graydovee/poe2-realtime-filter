import type { GameServer, LeagueCatalog } from "./types";
import {
  CURRENT_GAME_VERSION,
  VERSION_META,
  leagueAliasKey,
  marketLeaguesFor,
  profileGameVersion,
  resolveGameVersion,
  type GameVersion,
} from "./versions";

const PERMANENT_KEYS = new Set(["standard", "hardcore", "earlyaccess", "hcearlyaccess"]);

export type SchemeGroup<T> = {
  league: string;
  schemes: T[];
  isLatest: boolean;
};

/** 确定当前服务器的最新赛季标识：优先取行情目录里的默认赛季，尚未拉取时回退到最新版本配置里的首个赛季。 */
export function resolveLatestLeague(server: GameServer, catalog?: LeagueCatalog | null): string {
  const fromCatalog = catalog?.defaultLeague?.trim();
  if (fromCatalog) return fromCatalog;
  return marketLeaguesFor(CURRENT_GAME_VERSION, server)[0] ?? "";
}

/**
 * 判断某个赛季分组是否展开：
 * - 搜索时全部展开，避免匹配结果被折叠隐藏；
 * - 平时仅展开最新赛季，其余赛季默认折叠。
 */
export function isLeagueGroupOpen(
  league: string,
  options: {
    latestLeague: string;
    searching: boolean;
    override?: boolean;
  },
): boolean {
  if (options.searching) return true;
  if (options.override !== undefined) return options.override;
  if (!options.latestLeague) return true;
  return leagueAliasKey(league) === leagueAliasKey(options.latestLeague);
}

type LeagueRank = [tier: number, sub: number, order: number, originalIndex: number];

function leagueRank(
  league: string,
  originalIndex: number,
  server: GameServer,
  latestKey: string,
  versionHint?: GameVersion,
  catalog?: LeagueCatalog | null,
): LeagueRank {
  const trimmed = league.trim();
  if (!trimmed) return [4, 0, 0, originalIndex];

  const key = leagueAliasKey(trimmed);
  if (latestKey && key === latestKey) return [0, 0, 0, originalIndex];

  if (catalog?.leagues?.length) {
    const catalogIndex = catalog.leagues.findIndex((entry) => leagueAliasKey(entry.id) === key);
    if (catalogIndex >= 0) {
      const entry = catalog.leagues[catalogIndex];
      return [entry.permanent ? 2 : 1, 0, catalogIndex, originalIndex];
    }
  }

  const version = versionHint ?? resolveGameVersion(trimmed);
  const meta = VERSION_META[version];
  const serverLeagues = meta.marketLeagues[server];
  const serverIndex = serverLeagues.findIndex((entry) => leagueAliasKey(entry) === key);

  if (PERMANENT_KEYS.has(key)) {
    return [2, -meta.catalogVersion, serverIndex >= 0 ? serverIndex : Number.MAX_SAFE_INTEGER, originalIndex];
  }

  if (version === CURRENT_GAME_VERSION && serverIndex >= 0) {
    return [1, -meta.catalogVersion, serverIndex, originalIndex];
  }

  const legacyIndex = meta.marketLeagues.legacy.findIndex((entry) => leagueAliasKey(entry) === key);
  const inVersionOrder =
    serverIndex >= 0
      ? serverIndex
      : legacyIndex >= 0
        ? 1000 + (meta.marketLeagues.legacy.length - 1 - legacyIndex)
        : 2000;

  return [3, -meta.catalogVersion, inVersionOrder, originalIndex];
}

function compareRank(a: LeagueRank, b: LeagueRank): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** 按赛季分组方案并排序：最新赛季始终排在最前，其余赛季依次按当前活跃赛季、永久服、历史赛季、待选赛季排列。 */
export function groupSchemesByLeague<T extends { name: string; profile: { league: string; gameVersion?: string } }>(
  schemes: readonly T[] | undefined,
  options: {
    server: GameServer;
    catalog?: LeagueCatalog | null;
    query?: string;
  },
): SchemeGroup<T>[] {
  const byLeague = new Map<string, T[]>();
  const search = options.query?.trim().toLocaleLowerCase() ?? "";
  for (const scheme of schemes ?? []) {
    if (search && !scheme.name.toLocaleLowerCase().includes(search)) continue;
    const list = byLeague.get(scheme.profile.league);
    if (list) list.push(scheme);
    else byLeague.set(scheme.profile.league, [scheme]);
  }

  const latestLeague = resolveLatestLeague(options.server, options.catalog);
  const latestKey = latestLeague ? leagueAliasKey(latestLeague) : "";

  return [...byLeague.entries()]
    .map(([league, list], index) => {
      const versionHint = list
        .map((scheme) => profileGameVersion(scheme.profile))
        .sort((a, b) => VERSION_META[b].catalogVersion - VERSION_META[a].catalogVersion)[0];
      return {
        league,
        schemes: list,
        isLatest: Boolean(latestKey) && leagueAliasKey(league) === latestKey,
        rank: leagueRank(league, index, options.server, latestKey, versionHint, options.catalog),
      };
    })
    .sort((a, b) => compareRank(a.rank, b.rank))
    .map(({ league, schemes: list, isLatest }) => ({ league, schemes: list, isLatest }));
}
