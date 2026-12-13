import versionsData from "../data/versions.json";

export type GameVersion = keyof typeof versionsData.versions;

export type VersionMeta = {
  catalogVersion: number;
  neversinkReferenceVersion: string;
  renamedItemClasses: Record<string, string>;
  marketLeagues: {
    international: string[];
    tencent: string[];
    legacy: string[];
  };
};

export const CURRENT_GAME_VERSION = versionsData.current as GameVersion;
export const VERSION_META = versionsData.versions as Record<GameVersion, VersionMeta>;
export const SUPPORTED_GAME_VERSIONS = Object.keys(VERSION_META) as GameVersion[];

export const leagueAliasKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

const VERSION_BY_ALIAS = new Map<string, GameVersion>();
const VERSION_BY_CATALOG_NUMBER = new Map<number, GameVersion>();

for (const version of SUPPORTED_GAME_VERSIONS) {
  const meta = VERSION_META[version];
  VERSION_BY_CATALOG_NUMBER.set(meta.catalogVersion, version);
  VERSION_BY_ALIAS.set(leagueAliasKey(version), version);
  const aliases = [
    ...meta.marketLeagues.international,
    ...meta.marketLeagues.tencent,
    ...meta.marketLeagues.legacy,
  ];
  for (const alias of aliases) {
    VERSION_BY_ALIAS.set(leagueAliasKey(alias), version);
  }
}

/** 按版本号或市场赛季别名解析所属的游戏大版本；未登记的新赛季默认归入当前最新版本。 */
export function resolveGameVersion(leagueOrVersion?: string | null): GameVersion {
  if (!leagueOrVersion) return CURRENT_GAME_VERSION;
  const trimmed = leagueOrVersion.trim();
  if (!trimmed) return CURRENT_GAME_VERSION;
  if (Object.prototype.hasOwnProperty.call(VERSION_META, trimmed)) return trimmed as GameVersion;
  const found = VERSION_BY_ALIAS.get(leagueAliasKey(trimmed));
  if (found) return found;
  // 1.0.0 之前的早期版本号形式（例如 0.5.x / 0.4.x）归入 0.5.5。
  if (/^0\.[1-5](?:\.\d+)?[a-z]?$/i.test(trimmed)) return "0.5.5";
  return CURRENT_GAME_VERSION;
}

export function isSupportedGameVersion(value: unknown): value is GameVersion {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(VERSION_META, value);
}

/** 方案所属的游戏大版本：优先读取显式保存的 `gameVersion`，仅旧数据缺省时由 `league` 补齐。 */
export function profileGameVersion(profile?: { gameVersion?: string | null; league?: string | null } | null): GameVersion {
  if (profile?.gameVersion && isSupportedGameVersion(profile.gameVersion)) return profile.gameVersion;
  return resolveGameVersion(profile?.league);
}

export function gameVersionByCatalogNumber(catalogVersion: number): GameVersion | undefined {
  return VERSION_BY_CATALOG_NUMBER.get(catalogVersion);
}

export function marketLeaguesFor(version: GameVersion, server: "international" | "tencent"): readonly string[] {
  return VERSION_META[version].marketLeagues[server];
}
