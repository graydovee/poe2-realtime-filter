import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import { DEFAULT_UI_LOCALE, type UiLocale } from "../../lib/i18n/locale";

import zhCnCommon from "../../locales/zh-CN/common.json";
import zhCnManager from "../../locales/zh-CN/manager.json";
import zhCnRegex from "../../locales/zh-CN/regex.json";
import zhCnEditor from "../../locales/zh-CN/editor.json";
import zhCnAi from "../../locales/zh-CN/ai.json";

import zhTwCommon from "../../locales/zh-TW/common.json";
import zhTwManager from "../../locales/zh-TW/manager.json";
import zhTwRegex from "../../locales/zh-TW/regex.json";
import zhTwEditor from "../../locales/zh-TW/editor.json";
import zhTwAi from "../../locales/zh-TW/ai.json";

import enUsCommon from "../../locales/en-US/common.json";
import enUsManager from "../../locales/en-US/manager.json";
import enUsRegex from "../../locales/en-US/regex.json";
import enUsEditor from "../../locales/en-US/editor.json";
import enUsAi from "../../locales/en-US/ai.json";

export const resources = {
  "zh-CN": {
    translation: {
      common: zhCnCommon,
      manager: zhCnManager,
      regex: zhCnRegex,
      editor: zhCnEditor,
      ai: zhCnAi,
    },
  },
  "zh-TW": {
    translation: {
      common: zhTwCommon,
      manager: zhTwManager,
      regex: zhTwRegex,
      editor: zhTwEditor,
      ai: zhTwAi,
    },
  },
  "en-US": {
    translation: {
      common: enUsCommon,
      manager: enUsManager,
      regex: enUsRegex,
      editor: enUsEditor,
      ai: enUsAi,
    },
  },
} as const;

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources,
    lng: DEFAULT_UI_LOCALE,
    fallbackLng: DEFAULT_UI_LOCALE,
    initAsync: false,
    interpolation: { escapeValue: false },
  });
}

export function syncDocumentLocale(locale: UiLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

export { i18n };
export default i18n;
