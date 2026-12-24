"use client";

import { useTranslation } from "react-i18next";

import { uiLocaleToCatalogLocale, type UiLocale } from "../../lib/i18n/locale";
import type { Locale } from "../../lib/types";
import "../i18n";
import { useAppStore } from "../state/store";

export function useUiLocale(): UiLocale {
  return useAppStore((state) => state.uiLocale);
}

export function useCatalogLocale(): Locale {
  const uiLocale = useUiLocale();
  return uiLocaleToCatalogLocale(uiLocale);
}

export function useI18n() {
  const translation = useTranslation();
  const locale = useAppStore((state) => state.uiLocale);
  const setUiLocale = useAppStore((state) => state.setUiLocale);
  const catalogLocale = uiLocaleToCatalogLocale(locale);
  return {
    ...translation,
    locale,
    catalogLocale,
    setUiLocale,
  };
}
