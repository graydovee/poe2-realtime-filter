import { CURRENT_GAME_VERSION, DEFAULT_RULES, defaultRulesFor } from "./data";
import { DEFAULT_UI_LOCALE, uiLocaleToCatalogLocale, type UiLocale } from "./i18n/locale";
import type { FilterProfile } from "./types";

export const DEFAULT_PROFILE: FilterProfile = {
  schemaVersion: 2,
  gameVersion: CURRENT_GAME_VERSION,
  league: "Standard",
  originalLeague: "Standard",
  strictness: 2,
  style: "default",
  locale: "cn",
  rules: JSON.parse(JSON.stringify(DEFAULT_RULES)),
  skippedItemIds: [],
  overlays: [],
  editsEnabled: true,
};

export function createDefaultProfile(
  uiLocale: UiLocale = DEFAULT_UI_LOCALE,
  versionOrLeague?: string | null,
): FilterProfile {
  return {
    ...JSON.parse(JSON.stringify(DEFAULT_PROFILE)),
    locale: uiLocaleToCatalogLocale(uiLocale),
    rules: defaultRulesFor(versionOrLeague, uiLocale),
  };
}
