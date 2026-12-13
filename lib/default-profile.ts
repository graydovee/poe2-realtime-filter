import { CURRENT_GAME_VERSION, DEFAULT_RULES } from "./data";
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
