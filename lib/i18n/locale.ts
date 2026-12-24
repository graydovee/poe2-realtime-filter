import type { Locale } from "../types";

export type UiLocale = "zh-CN" | "zh-TW" | "en-US";

export const DEFAULT_UI_LOCALE: UiLocale = "zh-CN";

export const UI_LOCALES: readonly UiLocale[] = ["zh-CN", "zh-TW", "en-US"] as const;

export const UI_LOCALE_AUTONYMS: Record<UiLocale, string> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  "en-US": "English",
};

export function isUiLocale(value: unknown): value is UiLocale {
  return value === "zh-CN" || value === "zh-TW" || value === "en-US";
}

export function uiLocaleToCatalogLocale(locale: UiLocale): Locale {
  switch (locale) {
    case "zh-TW":
      return "tw";
    case "en-US":
      return "us";
    case "zh-CN":
    default:
      return "cn";
  }
}

export function catalogLocaleToUiLocale(locale: Locale): UiLocale {
  switch (locale) {
    case "tw":
      return "zh-TW";
    case "us":
      return "en-US";
    case "cn":
    default:
      return "zh-CN";
  }
}

export function formatDateTime(
  iso: string,
  locale: UiLocale = DEFAULT_UI_LOCALE,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(locale, options);
}

export function formatDate(iso: string, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(locale, { year: "numeric", month: "2-digit", day: "2-digit" });
}
