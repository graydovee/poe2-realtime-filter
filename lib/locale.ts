import { Converter } from "opencc-js";

import { searchCatalog } from "./catalog";
import type { ItemDefinition, Locale } from "./types";

export type UiLocale = "zh-CN" | "zh-TW";

const cnToTwp = Converter({ from: "cn", to: "twp" });
const twpToCn = Converter({ from: "twp", to: "cn" });

/** PoE2 繁體中文（台服／國際服繁中）專用術語對照，於 OpenCC 簡轉繁後套用。 */
const POE2_TW_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ["剝離石", "無效石"],
  ["魂核", "靈魂核心"],
  ["先兆", "徵兆"],
  ["集市", "市集"],
  ["孔數", "插槽數"],
  ["底材", "基底"],
];

const POE2_TW_PATTERN = new RegExp(POE2_TW_PHRASES.map(([from]) => from).join("|"), "g");
const POE2_TW_MAP = new Map<string, string>(POE2_TW_PHRASES);

const CACHE_LIMIT = 5000;
const twCache = new Map<string, string>();
const cnCache = new Map<string, string>();

function setBoundedCache(cache: Map<string, string>, key: string, value: string) {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

/** 只有包含 CJK 字元時才需要轉換，避免無謂處理純英文或數字。 */
const HAS_CJK = /[\u4e00-\u9fff]/;

/** 將簡體中文介面文案轉換為繁體中文（含 PoE2 術語對照）。 */
export function toTraditionalText(text: string): string {
  if (!text || !HAS_CJK.test(text)) return text;
  const cached = twCache.get(text);
  if (cached !== undefined) return cached;

  const converted = cnToTwp(text).replace(POE2_TW_PATTERN, (match) => POE2_TW_MAP.get(match) ?? match);
  setBoundedCache(twCache, text, converted);
  return converted;
}

/** 將繁體中文查詢正規化為簡體中文，用於搜尋比對。 */
export function toSimplifiedText(text: string): string {
  if (!text || !HAS_CJK.test(text)) return text;
  const cached = cnCache.get(text);
  if (cached !== undefined) return cached;

  const normalized = text
    .replace(/無效石/g, "剥离石")
    .replace(/靈魂核心/g, "魂核")
    .replace(/徵兆/g, "先兆")
    .replace(/市集/g, "集市")
    .replace(/插槽數/g, "孔数");
  const converted = twpToCn(normalized);
  setBoundedCache(cnCache, text, converted);
  return converted;
}

/** 依目前介面語系格式化顯示文字。 */
export function formatUiText(text: string, locale: UiLocale): string {
  return locale === "zh-TW" ? toTraditionalText(text) : text;
}

/** 對應物品目錄的三語鍵值。 */
export function toCatalogLocale(locale: UiLocale): Locale {
  return locale === "zh-TW" ? "tw" : "cn";
}

/** 支援繁簡互通的目錄搜尋。 */
export function searchCatalogLocalized(items: ItemDefinition[], query: string): ItemDefinition[] {
  const direct = searchCatalog(items, query);
  const simplified = toSimplifiedText(query.trim());
  if (!simplified || simplified === query.trim()) return direct;
  const seen = new Set(direct.map((item) => item.id));
  const extra = searchCatalog(items, simplified).filter((item) => !seen.has(item.id));
  return extra.length ? [...direct, ...extra] : direct;
}
