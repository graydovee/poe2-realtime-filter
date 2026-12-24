import type { LocalScheme } from "../../../lib/desktop";
import { DEFAULT_UI_LOCALE, type UiLocale } from "../../../lib/i18n/locale";
import type { BaseFilter } from "../../../lib/types";

/** 旧版后端没有 `statusKind` 时，按这些成功状态说明判断。 */
const legacyOkStatuses = new Set(["过滤器已写入游戏目录", "过滤器内容无变化", "过滤器已卸载", "请先选择基础过滤器"]);

const REDACTED_PATH: Record<UiLocale, string> = {
  "zh-CN": "请检查游戏过滤器目录和文件权限",
  "zh-TW": "請檢查遊戲過濾器目錄與檔案權限",
  "en-US": "Check the game filter directory and file permissions",
};

type BaseText = {
  pending: (hint: string) => string;
  customOnly: string;
  online: string;
  wegame: string;
  imported: string;
};

const BASE_TEXT: Record<UiLocale, BaseText> = {
  "zh-CN": { pending: (hint) => `待选择（${hint}）`, customOnly: "仅自定义规则", online: "国际服订阅", wegame: "WeGame 订阅", imported: "来自方案包" },
  "zh-TW": { pending: (hint) => `待選擇（${hint}）`, customOnly: "僅自訂規則", online: "國際服訂閱", wegame: "WeGame 訂閱", imported: "來自方案包" },
  "en-US": { pending: (hint) => `Pending (${hint})`, customOnly: "Custom rules only", online: "Global Subscription", wegame: "WeGame Subscription", imported: "From Package" },
};

/** 方案的状态说明；成功类状态不展示，详细错误里的文件路径做脱敏。 */
export function schemeIssue(status: string, statusKind?: LocalScheme["statusKind"], locale: UiLocale = DEFAULT_UI_LOCALE) {
  if (statusKind === "ok") return "";
  if (statusKind === undefined && legacyOkStatuses.has(status)) return "";
  return status.replace(/(?:[a-z]:[\\/]|\\\\)[^\r\n]+/gi, REDACTED_PATH[locale]);
}

/** 方案引用了分享码里的基础过滤器，但本机还没有选到。 */
export function missingBaseHint(scheme: LocalScheme) {
  return scheme.profile.baseFilter ? undefined : scheme.profile.baseFilterHint;
}

export function schemeTone(scheme: LocalScheme): "sage" | "ember" | "muted" {
  if (schemeIssue(scheme.status, scheme.statusKind) || missingBaseHint(scheme)) return "ember";
  return scheme.installed ? "sage" : "muted";
}

/** 方案所用基础过滤器的简短说明：只有名字和来源。文件路径对判断方案状态没有帮助，一律不显示。 */
export function baseLabel(base?: BaseFilter, hint?: string, locale: UiLocale = DEFAULT_UI_LOCALE) {
  const text = BASE_TEXT[locale];
  if (!base) return hint ? text.pending(hint) : text.customOnly;
  switch (base.kind) {
    case "local":
      return base.name;
    case "subscribed":
      return `${base.name} · ${base.source === "online" ? text.online : text.wegame}`;
    case "downloaded":
      return `${base.name} · ${base.source} · ${base.version}`;
    case "imported":
      return `${base.name} · ${text.imported}`;
  }
}

/** 缺失的基础过滤器提示名（去重排序后的 JSON 字符串），用作请求下载来源的键。 */
export function missingBaseNames(schemes: LocalScheme[] | undefined) {
  const names = new Set<string>();
  for (const scheme of schemes ?? []) {
    const hint = missingBaseHint(scheme);
    if (hint) names.add(hint);
  }
  return JSON.stringify([...names].sort());
}
