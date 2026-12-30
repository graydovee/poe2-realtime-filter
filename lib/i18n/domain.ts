import type { DropField, GameServer, ItemRarity, Locale, PriceCurrency, Strictness } from "../types";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./locale";

export function pickLocale<T>(table: Record<UiLocale, T>, locale: UiLocale = DEFAULT_UI_LOCALE): T {
  return table[locale] ?? table[DEFAULT_UI_LOCALE];
}

// ---- Effect labels ----

export const BEAM_COLOR_NAMES_BY_LOCALE: Record<UiLocale, Record<string, string>> = {
  "zh-CN": {
    Red: "红色",
    Orange: "橙色",
    Yellow: "黄色",
    Green: "绿色",
    Blue: "蓝色",
    Cyan: "青色",
    Purple: "紫色",
    Pink: "粉色",
    White: "白色",
    Brown: "棕色",
    Grey: "灰色",
  },
  "zh-TW": {
    Red: "紅色",
    Orange: "橙色",
    Yellow: "黃色",
    Green: "綠色",
    Blue: "藍色",
    Cyan: "青色",
    Purple: "紫色",
    Pink: "粉色",
    White: "白色",
    Brown: "棕色",
    Grey: "灰色",
  },
  "en-US": {
    Red: "Red",
    Orange: "Orange",
    Yellow: "Yellow",
    Green: "Green",
    Blue: "Blue",
    Cyan: "Cyan",
    Purple: "Purple",
    Pink: "Pink",
    White: "White",
    Brown: "Brown",
    Grey: "Grey",
  },
};

export const MAP_ICON_SIZE_NAMES_BY_LOCALE: Record<UiLocale, Record<string, string>> = {
  "zh-CN": { "0": "大", "1": "中", "2": "小" },
  "zh-TW": { "0": "大", "1": "中", "2": "小" },
  "en-US": { "0": "Large", "1": "Medium", "2": "Small" },
};

export const MAP_ICON_SHAPE_NAMES_BY_LOCALE: Record<UiLocale, Record<string, string>> = {
  "zh-CN": {
    Circle: "圆形",
    Star: "星形",
    Diamond: "菱形",
    Square: "方形",
    Pentagon: "五边形",
    Hexagon: "六边形",
    Triangle: "三角",
    Cross: "十字",
    Kite: "风筝",
    UpsideDownHouse: "倒屋",
    Moon: "月亮",
    Raindrop: "水滴",
  },
  "zh-TW": {
    Circle: "圓形",
    Star: "星形",
    Diamond: "菱形",
    Square: "方形",
    Pentagon: "五邊形",
    Hexagon: "六邊形",
    Triangle: "三角",
    Cross: "十字",
    Kite: "風箏",
    UpsideDownHouse: "倒屋",
    Moon: "月亮",
    Raindrop: "水滴",
  },
  "en-US": {
    Circle: "Circle",
    Star: "Star",
    Diamond: "Diamond",
    Square: "Square",
    Pentagon: "Pentagon",
    Hexagon: "Hexagon",
    Triangle: "Triangle",
    Cross: "Cross",
    Kite: "Kite",
    UpsideDownHouse: "Upside-Down House",
    Moon: "Moon",
    Raindrop: "Raindrop",
  },
};

export const EFFECT_TEXT = {
  beam: (colorLabel: string, temporary: boolean, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${colorLabel}光柱${temporary ? "（臨時）" : ""}`;
      case "en-US":
        return `${colorLabel} Beam${temporary ? " (Temp)" : ""}`;
      case "zh-CN":
      default:
        return `${colorLabel}光柱${temporary ? "（临时）" : ""}`;
    }
  },
  icon: (colorLabel: string, shapeLabel: string, sizeLabel: string | undefined, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${colorLabel}${shapeLabel}圖示${sizeLabel ? `·${sizeLabel}` : ""}`;
      case "en-US": {
        const base = [colorLabel, shapeLabel, "Icon"].filter(Boolean).join(" ");
        return sizeLabel ? `${base} · ${sizeLabel}` : base;
      }
      case "zh-CN":
      default:
        return `${colorLabel}${shapeLabel}图标${sizeLabel ? `·${sizeLabel}` : ""}`;
    }
  },
  iconShort: (colorLabel: string, shapeLabel: string, sizeLabel: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    if (locale === "en-US") return `${[colorLabel, shapeLabel].filter(Boolean).join(" ")} · ${sizeLabel}`;
    return `${colorLabel}${shapeLabel} · ${sizeLabel}`;
  },
  fontSize: (size: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${size}號`;
      case "en-US":
        return `${size}pt`;
      case "zh-CN":
      default:
        return `${size}号`;
    }
  },
  font: (bits: string[], locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    const joined = bits.join(" / ");
    switch (locale) {
      case "zh-TW":
        return `字體 ${joined}`;
      case "en-US":
        return `Font ${joined}`;
      case "zh-CN":
      default:
        return `字体 ${joined}`;
    }
  },
  sound: (name: string | number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `音效 ${name}`;
      case "en-US":
        return `Sound ${name}`;
      case "zh-CN":
      default:
        return `音效 ${name}`;
    }
  },
  followBase: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "跟随基础过滤器",
        "zh-TW": "跟隨基礎過濾器",
        "en-US": "Follow Base Filter",
      },
      locale,
    ),
};

// ---- Pricing ----

export const PRICE_UNIT_NAMES_BY_LOCALE: Record<UiLocale, Record<PriceCurrency, string>> = {
  "zh-CN": { exalted: "崇高石", chaos: "混沌石", annulment: "剥离石", divine: "神圣石" },
  "zh-TW": { exalted: "崇高石", chaos: "混沌石", annulment: "剝離石", divine: "神聖石" },
  "en-US": { exalted: "Exalted Orb", chaos: "Chaos Orb", annulment: "Orb of Annulment", divine: "Divine Orb" },
};

export const PRICE_UNIT_FALLBACKS_BY_LOCALE: Record<UiLocale, Record<PriceCurrency, string>> = {
  "zh-CN": { exalted: "E", chaos: "C", annulment: "剥", divine: "D" },
  "zh-TW": { exalted: "E", chaos: "C", annulment: "剝", divine: "D" },
  "en-US": { exalted: "E", chaos: "C", annulment: "A", divine: "D" },
};

export const PRICE_UNIT_LABELS_BY_LOCALE: Record<UiLocale, Record<PriceCurrency, string>> = {
  "zh-CN": { exalted: "E · 崇高石", chaos: "C · 混沌石", annulment: "剥离石", divine: "D · 神圣石" },
  "zh-TW": { exalted: "E · 崇高石", chaos: "C · 混沌石", annulment: "剝離石", divine: "D · 神聖石" },
  "en-US": { exalted: "E · Exalted", chaos: "C · Chaos", annulment: "Annulment", divine: "D · Divine" },
};

export const PRICING_TEXT = {
  waitingForMarket: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "（等待行情）",
        "zh-TW": "（等待行情）",
        "en-US": " (awaiting market)",
      },
      locale,
    ),
  uniqueMarketSource: (source: string, uniqueLeague: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${source}，傳奇報價來自 poe.ninja ${uniqueLeague}`;
      case "en-US":
        return `${source}, unique prices from poe.ninja ${uniqueLeague}`;
      case "zh-CN":
      default:
        return `${source}，传奇报价来自 poe.ninja ${uniqueLeague}`;
    }
  },
};

// ---- Drop conditions ----

export const DROP_FIELD_LABELS_BY_LOCALE: Record<UiLocale, Record<DropField, string>> = {
  "zh-CN": { stackSize: "堆叠数量", itemLevel: "物品等级", sockets: "孔数", unidentifiedTier: "未鉴定阶级" },
  "zh-TW": { stackSize: "堆疊數量", itemLevel: "物品等級", sockets: "插槽數", unidentifiedTier: "未鑑定階級" },
  "en-US": { stackSize: "Stack Size", itemLevel: "Item Level", sockets: "Sockets", unidentifiedTier: "Unidentified Tier" },
};

export const RARITY_LABELS_BY_LOCALE: Record<UiLocale, Record<ItemRarity, string>> = {
  "zh-CN": { Normal: "普通", Magic: "魔法", Rare: "稀有", Unique: "传奇" },
  "zh-TW": { Normal: "普通", Magic: "魔法", Rare: "稀有", Unique: "傳奇" },
  "en-US": { Normal: "Normal", Magic: "Magic", Rare: "Rare", Unique: "Unique" },
};

export const IDENTIFIED_LABELS_BY_LOCALE: Record<UiLocale, { identified: string; unidentified: string }> = {
  "zh-CN": { identified: "已鉴定", unidentified: "未鉴定" },
  "zh-TW": { identified: "已鑑定", unidentified: "未鑑定" },
  "en-US": { identified: "Identified", unidentified: "Unidentified" },
};

export const IDENTIFIED_FIELD_LABEL_BY_LOCALE: Record<UiLocale, string> = {
  "zh-CN": "鉴定状态",
  "zh-TW": "鑑定狀態",
  "en-US": "Identified State",
};

export const DROP_CONDITION_ERRORS = {
  invalidFormat: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "掉落条件格式无效",
        "zh-TW": "掉落條件格式無效",
        "en-US": "Invalid drop condition format",
      },
      locale,
    ),
  selectItemsOrCategory: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "请为掉落条件选择物品或分类",
        "zh-TW": "請為掉落條件選擇物品或分類",
        "en-US": "Select items or categories for drop conditions",
      },
      locale,
    ),
  invalidRarity: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "请选择有效的稀有度",
        "zh-TW": "請選擇有效的稀有度",
        "en-US": "Select a valid rarity",
      },
      locale,
    ),
  rarityMismatch: (itemName: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${itemName}與所選稀有度不符`;
      case "en-US":
        return `${itemName} does not match the selected rarity`;
      case "zh-CN":
      default:
        return `${itemName}与所选稀有度不匹配`;
    }
  },
  unknownCondition: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "无法识别的掉落条件",
        "zh-TW": "無法識別的掉落條件",
        "en-US": "Unrecognized drop condition",
      },
      locale,
    ),
  invalidBounds: (fieldLabel: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${fieldLabel}需要有效的整數與比較方式`;
      case "en-US":
        return `${fieldLabel} requires valid integers and comparison operators`;
      case "zh-CN":
      default:
        return `${fieldLabel}需要有效的整数和比较方式`;
    }
  },
  emptyRange: (fieldLabel: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${fieldLabel}區間需要至少包含一個有效數值`;
      case "en-US":
        return `${fieldLabel} range must include at least one valid value`;
      case "zh-CN":
      default:
        return `${fieldLabel}区间需要至少包含一个有效数值`;
    }
  },
  unsupportedItems: (fieldLabel: string, sample: string[], total: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${fieldLabel}不適用於 ${sample.join("、")}${total > 3 ? `等 ${total} 項` : ""}`;
      case "en-US":
        return `${fieldLabel} does not apply to ${sample.join(", ")}${total > 3 ? ` and ${total - 3} more (${total} total)` : ""}`;
      case "zh-CN":
      default:
        return `${fieldLabel}不适用于 ${sample.join("、")}${total > 3 ? `等 ${total} 项` : ""}`;
    }
  },
  unidentifiedTierRequiresRare: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "未鉴定阶级适用于魔法或稀有装备",
        "zh-TW": "未鑑定階級適用於魔法或稀有裝備",
        "en-US": "Unidentified Tier applies to Magic or Rare equipment",
      },
      locale,
    ),
  unidentifiedTierRequiresUnidentified: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "未鉴定阶级仅适用于未鉴定装备",
        "zh-TW": "未鑑定階級僅適用於未鑑定裝備",
        "en-US": "Unidentified Tier only applies to Unidentified equipment",
      },
      locale,
    ),
  identifiedRequiresNonNormal: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "鉴定状态不适用于普通物品",
        "zh-TW": "鑑定狀態不適用於普通物品",
        "en-US": "Identified state does not apply to Normal items",
      },
      locale,
    ),
};

// ---- Saved conditions ----

export const SAVED_CONDITIONS_TEXT = {
  advanced: (count: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `進階 · ${count} 組`;
      case "en-US":
        return `Advanced · ${count} ${count === 1 ? "group" : "groups"}`;
      case "zh-CN":
      default:
        return `高级 · ${count} 组`;
    }
  },
  simple: (count: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `簡單 · ${count} 條詞綴`;
      case "en-US":
        return `Simple · ${count} ${count === 1 ? "mod" : "mods"}`;
      case "zh-CN":
      default:
        return `简单 · ${count} 条词缀`;
    }
  },
};

// ---- Trade link ----

export const TRADE_STATUS_LABELS_BY_LOCALE: Record<UiLocale, Record<string, string>> = {
  "zh-CN": {
    securable: "即时买断",
    available: "即时买断或当面交易",
    onlineleague: "当面交易（联赛内在线）",
    online: "当面交易（在线）",
    any: "不限",
  },
  "zh-TW": {
    securable: "即時買斷",
    available: "即時買斷或當面交易",
    onlineleague: "當面交易（聯盟內在線）",
    online: "當面交易（在線）",
    any: "不限",
  },
  "en-US": {
    securable: "Instant Buyout",
    available: "Instant Buyout & In Person",
    onlineleague: "In Person (Online in League)",
    online: "In Person (Online)",
    any: "Any",
  },
};

export const TRADE_LINK_ERRORS = {
  unknownMod: (id: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `詞綴表裡沒有這條詞綴：${id}`;
      case "en-US":
        return `Unknown mod in mod table: ${id}`;
      case "zh-CN":
      default:
        return `词缀表里没有这条词缀：${id}`;
    }
  },
  noLeagues: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "集市没有返回赛季",
        "zh-TW": "市集沒有回傳聯盟",
        "en-US": "Trade site returned no leagues",
      },
      locale,
    ),
};

// ---- Rule clipboard ----

export const COPIED_RULE_SUFFIX_BY_LOCALE: Record<UiLocale, string> = {
  "zh-CN": "副本",
  "zh-TW": "副本",
  "en-US": "Copy",
};

// ---- Data / strictness ----

export const STRICTNESS_LABELS_BY_LOCALE: Record<UiLocale, Record<Strictness, string>> = {
  "zh-CN": { 0: "宽松", 1: "普通", 2: "半严格", 3: "严格", 4: "非常严格", 5: "超级严格", 6: "终极严格" },
  "zh-TW": { 0: "寬鬆", 1: "普通", 2: "半嚴格", 3: "嚴格", 4: "非常嚴格", 5: "超級嚴格", 6: "終極嚴格" },
  "en-US": { 0: "Soft", 1: "Regular", 2: "Semi-Strict", 3: "Strict", 4: "Very Strict", 5: "Uber Strict", 6: "Uber Plus Strict" },
};

// ---- Stash regex data ----

export const REGEX_ITEM_LABELS_BY_LOCALE: Record<UiLocale, Record<"waystone" | "tablet", string>> = {
  "zh-CN": { waystone: "换界石", tablet: "碑牌" },
  "zh-TW": { waystone: "換界石", tablet: "碑牌" },
  "en-US": { waystone: "Waystone", tablet: "Tablet" },
};

export const REGEX_LOCALE_LABELS_BY_LOCALE: Record<UiLocale, Record<Locale, string>> = {
  "zh-CN": { cn: "简体中文", tw: "繁體中文", us: "English" },
  "zh-TW": { cn: "简体中文", tw: "繁體中文", us: "English" },
  "en-US": { cn: "简体中文", tw: "繁體中文", us: "English" },
};

export const STASH_REGEX_ERRORS = {
  thresholdMustBePositive: (value: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `門檻必須大於 0：${value}`;
      case "en-US":
        return `Threshold must be greater than 0: ${value}`;
      case "zh-CN":
      default:
        return `门槛要大于 0：${value}`;
    }
  },
};

// ---- Base overlays ----

export const BASE_OVERLAY_TEXT = {
  reasonNoBase: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "方案没有选择基础过滤器。",
        "zh-TW": "方案沒有選擇基礎過濾器。",
        "en-US": "No base filter is selected for this scheme.",
      },
      locale,
    ),
  reasonBaseChanged: (overlayBaseName: string, currentBaseName: string | undefined, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `它是對基礎過濾器「${overlayBaseName}」做的，目前是「${currentBaseName}」。`;
      case "en-US":
        return `Created for base filter "${overlayBaseName}", but current is "${currentBaseName}".`;
      case "zh-CN":
      default:
        return `它是对基础过滤器「${overlayBaseName}」做的，当前是「${currentBaseName}」。`;
    }
  },
  reasonRuleChanged: (overlayBaseName: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `基礎過濾器「${overlayBaseName}」裡找不到條件相同的規則，它可能已經改動或刪除。`;
      case "en-US":
        return `No rule with matching conditions was found in "${overlayBaseName}"; it may have been changed or removed.`;
      case "zh-CN":
      default:
        return `基础过滤器「${overlayBaseName}」里找不到条件相同的规则，它可能已经改动或删除。`;
    }
  },
  overlayWarning: (count: number, reason: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${count} 處對基礎規則的修改不生效：${reason}`;
      case "en-US":
        return `${count} base rule ${count === 1 ? "edit is" : "edits are"} inactive: ${reason}`;
      case "zh-CN":
      default:
        return `${count} 处对基础规则的修改不生效：${reason}`;
    }
  },
  conditionEmpty: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "条件不能为空", "zh-TW": "條件不能為空", "en-US": "Condition cannot be empty" }, locale),
  conditionTooLong: (max: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `一行最多 ${max} 個字元`;
      case "en-US":
        return `A condition line can be at most ${max} characters`;
      case "zh-CN":
      default:
        return `一行最多 ${max} 个字符`;
    }
  },
  conditionNoNewline: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "条件里不能换行", "zh-TW": "條件裡不能換行", "en-US": "Condition cannot contain line breaks" }, locale),
  conditionNoComment: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "条件里不能写注释", "zh-TW": "條件裡不能寫註解", "en-US": "Condition cannot contain comments (#)" }, locale),
  conditionMustStartWithField: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "要以条件名开头，例如 StackSize",
        "zh-TW": "要以條件名開頭，例如 StackSize",
        "en-US": "Must start with a condition keyword, e.g. StackSize",
      },
      locale,
    ),
  conditionIsAction: (field: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `「${field}」是顯示動作，不是條件`;
      case "en-US":
        return `"${field}" is a display action, not a condition`;
      case "zh-CN":
      default:
        return `「${field}」是显示动作，不是条件`;
    }
  },
  conditionMissingValue: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "条件后面要有值", "zh-TW": "條件後面要有值", "en-US": "Condition requires a value" }, locale),
  conditionEmptyQuotes: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "引号里不能是空的", "zh-TW": "引號裡不能是空的", "en-US": "Quoted value cannot be empty" }, locale),
  conditionUnmatchedQuotes: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "引号要成对", "zh-TW": "引號要成對", "en-US": "Quotes must be balanced" }, locale),
  blockNamesSummary: (names: string[], locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return names.slice(0, 2).join("、") + (names.length > 2 ? ` 等 ${names.length} 項` : "");
      case "en-US":
        return names.slice(0, 2).join(", ") + (names.length > 2 ? ` (+${names.length - 2} more)` : "");
      case "zh-CN":
      default:
        return names.slice(0, 2).join("、") + (names.length > 2 ? ` 等 ${names.length} 项` : "");
    }
  },
  blockFallbackLabel: (index: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `第 ${index + 1} 條規則`;
      case "en-US":
        return `Rule #${index + 1}`;
      case "zh-CN":
      default:
        return `第 ${index + 1} 条规则`;
    }
  },
};

// ---- Baseline effects ----

export const BASELINE_EFFECT_TEXT = {
  cannotDetermineStyle: (itemName: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `無法確定基礎過濾器中「${itemName}」的顯示特效，使用遊戲預設顯示樣式。`;
      case "en-US":
        return `Could not determine the base filter style for "${itemName}"; using game default display.`;
      case "zh-CN":
      default:
        return `无法确定基础过滤器中「${itemName}」的显示特效，使用游戏默认显示样式。`;
    }
  },
};

// ---- Filter engine ----

export const FILTER_ENGINE_TEXT = {
  defaultDisplayStandalone: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "使用游戏默认显示",
        "zh-TW": "使用遊戲預設顯示",
        "en-US": "use game default display",
      },
      locale,
    ),
  defaultDisplayBase: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "沿用基础过滤器规则",
        "zh-TW": "沿用基礎過濾器規則",
        "en-US": "fall back to base filter rules",
      },
      locale,
    ),
  standaloneFollowBaseline: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "跟随基础过滤器的规则使用游戏默认样式。",
        "zh-TW": "跟隨基礎過濾器的規則使用遊戲預設樣式。",
        "en-US": "Rules following the base filter will use game default styles.",
      },
      locale,
    ),
  noEnabledRules: (defaultDisplay: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `目前未啟用規則，所有物品${defaultDisplay}。`;
      case "en-US":
        return `No rules are enabled; all items will ${defaultDisplay}.`;
      case "zh-CN":
      default:
        return `当前未启用规则，所有物品${defaultDisplay}。`;
    }
  },
  unusedRules: (ruleNames: string[], locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${ruleNames.join("、")} 沒有命中任何物品（價格區間或物品選擇可能為空）。`;
      case "en-US":
        return `${ruleNames.join(", ")} matched no items (price range or item selection may be empty).`;
      case "zh-CN":
      default:
        return `${ruleNames.join("、")} 没有命中任何物品（价格区间或物品选择可能为空）。`;
    }
  },
  noMarketRates: (defaultDisplay: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `目前聯盟缺少有效報價或匯率，帶價格條件的規則不會生效，未匹配的物品${defaultDisplay}。`;
      case "en-US":
        return `No valid market prices or rates for this league; price-based rules will not apply and unmatched items will ${defaultDisplay}.`;
      case "zh-CN":
      default:
        return `当前赛季缺少有效报价或汇率，带价格条件的规则不会生效，未匹配的物品${defaultDisplay}。`;
    }
  },
  unpricedItems: (count: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${count} 個可匹配物品沒有可靠當日價格，不會被價格條件命中。`;
      case "en-US":
        return `${count} matchable items have no reliable current price and will not match price rules.`;
      case "zh-CN":
      default:
        return `${count} 个可匹配物品没有可靠当日价格，不会被价格条件命中。`;
    }
  },
  ambiguousItems: (count: number, defaultDisplay: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${count} 個類別/歧義匹配項${defaultDisplay}。`;
      case "en-US":
        return `${count} class/ambiguous items will ${defaultDisplay}.`;
      case "zh-CN":
      default:
        return `${count} 个类别/歧义匹配项${defaultDisplay}。`;
    }
  },
  skippedItems: (count: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `跳過物品裡的 ${count} 件物品不參與自訂規則，保持基礎過濾器效果。`;
      case "en-US":
        return `${count} skipped ${count === 1 ? "item is" : "items are"} excluded from custom rules and will keep base filter styling.`;
      case "zh-CN":
      default:
        return `跳过物品里的 ${count} 件物品不参与自定义规则，保持基础过滤器效果。`;
    }
  },
  olderNeversink: (current: string, reference: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `基礎過濾器是 NeverSink ${current}，比應用內建的參考版本 ${reference} 舊。遊戲更新後，舊版裡可能有已經改名或刪除的類別與物品。`;
      case "en-US":
        return `Base filter is NeverSink ${current}, which is older than the built-in reference version ${reference}. After game updates, older filters may contain renamed or removed item classes and base types.`;
      case "zh-CN":
      default:
        return `基础过滤器是 NeverSink ${current}，比应用内置的参考版本 ${reference} 旧。游戏更新后，旧版里可能有已经改名或删除的类别和物品。`;
    }
  },
  renamedClassLabel: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "物品类别", "zh-TW": "物品類別", "en-US": "Item Class" }, locale),
  renamedBaseTypeLabel: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "物品基底", "zh-TW": "物品基底", "en-US": "Base Type" }, locale),
  renamedConditionIssue: (
    line: number,
    label: string,
    previous: string,
    current: string,
    isSplit: boolean,
    totalLines: number,
    locale: UiLocale = DEFAULT_UI_LOCALE,
  ): string => {
    switch (locale) {
      case "zh-TW": {
        const action = isSplit ? `已被遊戲拆分為 "${current}"` : `已被遊戲改名為 "${current}"`;
        return `第 ${line} 行：${label} "${previous}" ${action}，遊戲會拒絕載入整份過濾器。基礎過濾器需要更新到目前遊戲版本。${totalLines > 1 ? `（共 ${totalLines} 行用了舊名字）` : ""}`;
      }
      case "en-US": {
        const action = isSplit ? `was split into "${current}"` : `was renamed to "${current}"`;
        return `Line ${line}: ${label} "${previous}" ${action}, which will cause the game to reject the entire filter. Update the base filter to the current game version.${totalLines > 1 ? ` (${totalLines} lines use the old name)` : ""}`;
      }
      case "zh-CN":
      default: {
        const action = isSplit ? `已被游戏拆分为 "${current}"` : `已被游戏改名为 "${current}"`;
        return `第 ${line} 行：${label} "${previous}" ${action}，游戏会拒绝加载整份过滤器。基础过滤器需要更新到当前游戏版本。${totalLines > 1 ? `（共 ${totalLines} 行用了旧名字）` : ""}`;
      }
    }
  },
};

// ---- Profile & validation ----

export const PROFILE_VALIDATION_ERRORS = {
  priceMin: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "价格下限", "zh-TW": "價格下限", "en-US": "Minimum price" }, locale),
  priceMax: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "价格上限", "zh-TW": "價格上限", "en-US": "Maximum price" }, locale),
  invalidField: (label: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `${label}無效`;
      case "en-US":
        return `${label} is invalid`;
      case "zh-CN":
      default:
        return `${label}无效`;
    }
  },
  invalidRule: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效规则", "zh-TW": "無效規則", "en-US": "Invalid rule" }, locale),
  ruleNameLength: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "规则名称需要1–100个字符",
        "zh-TW": "規則名稱需要 1–100 個字元",
        "en-US": "Rule name must be 1–100 characters",
      },
      locale,
    ),
  invalidFollowBaseline: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "无效的基础特效跟随设置",
        "zh-TW": "無效的基礎特效跟隨設定",
        "en-US": "Invalid follow-baseline setting",
      },
      locale,
    ),
  invalidBaselineEffectItem: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "无效的基础特效参考物品",
        "zh-TW": "無效的基礎特效參考物品",
        "en-US": "Invalid baseline reference item",
      },
      locale,
    ),
  invalidEffectPreset: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效特效预设", "zh-TW": "無效特效預設", "en-US": "Invalid effect preset" }, locale),
  missingTargetItems: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "规则缺少适用物品", "zh-TW": "規則缺少適用物品", "en-US": "Rule is missing target items" }, locale),
  invalidRuleItems: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "规则物品无效", "zh-TW": "規則物品無效", "en-US": "Invalid rule items" }, locale),
  invalidPriceRange: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效价格区间", "zh-TW": "無效價格區間", "en-US": "Invalid price range" }, locale),
  ruleDropIssue: (ruleName: string, issue: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `「${ruleName}」${issue}`;
      case "en-US":
        return `"${ruleName}": ${issue}`;
      case "zh-CN":
      default:
        return `「${ruleName}」${issue}`;
    }
  },
  invalidBeam: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效光柱", "zh-TW": "無效光柱", "en-US": "Invalid beam effect" }, locale),
  invalidMapIcon: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效地图图标", "zh-TW": "無效地圖圖示", "en-US": "Invalid minimap icon" }, locale),
  fontSizeRange: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "字体范围为1–45", "zh-TW": "字體範圍為 1–45", "en-US": "Font size must be 1–45" }, locale),
  invalidColor: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效颜色", "zh-TW": "無效顏色", "en-US": "Invalid color" }, locale),
  invalidBaselineSoundPath: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "无效的基础过滤器音效路径",
        "zh-TW": "無效的基礎過濾器音效路徑",
        "en-US": "Invalid base filter sound path",
      },
      locale,
    ),
  invalidFallbackSound: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效的备用音效", "zh-TW": "無效的備用音效", "en-US": "Invalid fallback sound" }, locale),
  invalidSound: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效音效", "zh-TW": "無效音效", "en-US": "Invalid sound" }, locale),
  invalidOverlay: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效修改", "zh-TW": "無效修改", "en-US": "Invalid base rule edit" }, locale),
  invalidOverlaySource: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效的修改来源", "zh-TW": "無效的修改來源", "en-US": "Invalid edit base filter name" }, locale),
  invalidOverlayConditions: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "修改对应的规则条件无效",
        "zh-TW": "修改對應的規則條件無效",
        "en-US": "Invalid target conditions for base rule edit",
      },
      locale,
    ),
  duplicateOverlay: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "同一条基础规则只能有一处修改",
        "zh-TW": "同一條基礎規則只能有一處修改",
        "en-US": "Only one edit is allowed per base rule",
      },
      locale,
    ),
  invalidOverlayConditionLines: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "修改的条件无效", "zh-TW": "修改的條件無效", "en-US": "Invalid edited conditions" }, locale),
  invalidOverlayConditionLinesDetail: (issue: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `修改的條件無效：${issue}`;
      case "en-US":
        return `Invalid edited condition: ${issue}`;
      case "zh-CN":
      default:
        return `修改的条件无效：${issue}`;
    }
  },
  invalidProfileSettings: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效的方案设置", "zh-TW": "無效的方案設定", "en-US": "Invalid scheme settings" }, locale),
  invalidBaseFilterSource: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "无效的基础过滤器来源",
        "zh-TW": "無效的基礎過濾器來源",
        "en-US": "Invalid base filter source",
      },
      locale,
    ),
  invalidBaseFilterName: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "无效的基础过滤器名称",
        "zh-TW": "無效的基礎過濾器名稱",
        "en-US": "Invalid base filter name",
      },
      locale,
    ),
  invalidLeague: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效赛季", "zh-TW": "無效聯盟", "en-US": "Invalid league" }, locale),
  tooManyRules: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "自定义规则过多", "zh-TW": "自訂規則過多", "en-US": "Too many custom rules" }, locale),
  tooManyOverlays: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "对基础规则的修改过多",
        "zh-TW": "對基礎規則的修改過多",
        "en-US": "Too many base rule edits",
      },
      locale,
    ),
  invalidEditsEnabled: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "无效的基础规则修改设置",
        "zh-TW": "無效的基礎規則修改設定",
        "en-US": "Invalid base rule edits toggle",
      },
      locale,
    ),
  invalidSkippedItems: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "跳过物品无效", "zh-TW": "跳過物品無效", "en-US": "Invalid skipped items" }, locale),
  invalidUnifiedSounds: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效的自定义音效设置", "zh-TW": "無效的自訂音效設定", "en-US": "Invalid custom sound settings" }, locale),
  tooManyUnifiedSounds: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "自定义音效条目过多", "zh-TW": "自訂音效項目過多", "en-US": "Too many custom sound entries" }, locale),
  invalidUnifiedSoundEntry: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效的自定义音效条目", "zh-TW": "無效的自訂音效項目", "en-US": "Invalid custom sound entry" }, locale),
  invalidUnifiedSoundItems: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "自定义音效物品无效", "zh-TW": "自訂音效物品無效", "en-US": "Invalid custom sound items" }, locale),
  missingRulesList: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "方案缺少规则列表", "zh-TW": "方案缺少規則清單", "en-US": "Scheme is missing rules list" }, locale),
  invalidGameServer: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale({ "zh-CN": "无效游戏服务器", "zh-TW": "無效遊戲伺服器", "en-US": "Invalid game server" }, locale),
  unsupportedSchemaVersion: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "不支持的方案格式版本",
        "zh-TW": "不支援的方案格式版本",
        "en-US": "Unsupported scheme schema version",
      },
      locale,
    ),
  unsupportedGameVersion: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "不支持的游戏版本",
        "zh-TW": "不支援的遊戲版本",
        "en-US": "Unsupported game version",
      },
      locale,
    ),
};

// ---- AI engine ----

export const AI_ENGINE_TEXT = {
  unknownRegexItem: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "未知的正则物品类型，仅支持 waystone 或 tablet",
        "zh-TW": "未知的正則物品類型，僅支援 waystone 或 tablet",
        "en-US": "Unknown regex item type; only \"waystone\" or \"tablet\" is supported",
      },
      locale,
    ),
  noLocalMarketSnapshot: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "当前服务器与赛季暂无本地行情快照，可先调用 market_refresh 刷新行情。",
        "zh-TW": "目前伺服器與聯盟暫無本機行情快照，可先呼叫 market_refresh 重新整理行情。",
        "en-US": "No local market snapshot for the current server and league; call market_refresh first.",
      },
      locale,
    ),
  excludedCategoryNotFound: (path: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `未找到排除分類路徑：${path}`;
      case "en-US":
        return `Excluded category path not found: ${path}`;
      case "zh-CN":
      default:
        return `未找到排除分类路径：${path}`;
    }
  },
  categoryNotFound: (path: string, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `未找到分類路徑「${path}」，請先呼叫 catalog_categories 查看合法分類路徑`;
      case "en-US":
        return `Category path "${path}" not found; call catalog_categories to list valid paths`;
      case "zh-CN":
      default:
        return `未找到分类路径「${path}」，请先调用 catalog_categories 查看合法分类路径`;
    }
  },
  expandedCategoryTooMany: (count: number, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `展開分類後共有 ${count} 項物品，超過單條規則 2000 項上限，請縮小分類範圍或拆分為多條規則`;
      case "en-US":
        return `Expanding categories produced ${count} items, exceeding the 2000-item limit per rule; narrow the categories or split into multiple rules`;
      case "zh-CN":
      default:
        return `展开分类后共有 ${count} 项物品，超过单条规则 2000 项上限，请缩小分类范围或拆分为多条规则`;
    }
  },
};

// ---- Desktop engine ----

export const DESKTOP_ENGINE_TEXT = {
  ninjaNoLeagues: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "poe.ninja 没有返回可用赛季",
        "zh-TW": "poe.ninja 沒有回傳可用聯盟",
        "en-US": "poe.ninja returned no available leagues",
      },
      locale,
    ),
  waitingValidMarket: (locale: UiLocale = DEFAULT_UI_LOCALE): string =>
    pickLocale(
      {
        "zh-CN": "等待当前服务器和赛季的有效行情",
        "zh-TW": "等待目前伺服器與聯盟的有效行情",
        "en-US": "Waiting for valid market data for the current server and league",
      },
      locale,
    ),
  missingBoundPrice: (ruleName: string, isAnnulment: boolean, locale: UiLocale = DEFAULT_UI_LOCALE): string => {
    switch (locale) {
      case "zh-TW":
        return `「${ruleName}」的價格區間按${isAnnulment ? "剝離石" : "所選通貨"}計價，但缺少它的行情報價（錨點）`;
      case "en-US":
        return `The price range of "${ruleName}" is priced in ${isAnnulment ? "Orb of Annulment" : "the selected currency"}, which has no market quote (anchor)`;
      case "zh-CN":
      default:
        return `「${ruleName}」的价格区间按${isAnnulment ? "剥离石" : "所选通货"}计价，但缺少它的行情报价（锚点）`;
    }
  },
};

// ---- AI UI metadata ----

export const AI_LABELS_BY_LOCALE: {
  modelInput: Record<UiLocale, Record<"text" | "image" | "video" | "pdf", string>>;
  reasoningEffort: Record<UiLocale, Record<string, string>>;
  approvalMode: Record<UiLocale, Record<"tiered" | "full", string>>;
  noModelSelected: Record<UiLocale, string>;
  server: Record<UiLocale, Record<GameServer, string>>;
} = {
  modelInput: {
    "zh-CN": { text: "文本", image: "图片", video: "视频", pdf: "PDF" },
    "zh-TW": { text: "文字", image: "圖片", video: "影片", pdf: "PDF" },
    "en-US": { text: "Text", image: "Image", video: "Video", pdf: "PDF" },
  },
  reasoningEffort: {
    "zh-CN": { default: "默认", none: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最高" },
    "zh-TW": { default: "預設", none: "關閉", minimal: "極低", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最高" },
    "en-US": { default: "Default", none: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" },
  },
  approvalMode: {
    "zh-CN": { tiered: "手动确认", full: "自动执行" },
    "zh-TW": { tiered: "手動確認", full: "自動執行" },
    "en-US": { tiered: "Manual Approval", full: "Auto-Run" },
  },
  noModelSelected: {
    "zh-CN": "未选择模型",
    "zh-TW": "未選擇模型",
    "en-US": "No model selected",
  },
  server: {
    "zh-CN": { international: "国际服 POE2", tencent: "腾讯服 POE2" } ,
    "zh-TW": { international: "國際服 POE2", tencent: "騰訊服 POE2" } ,
    "en-US": { international: "International POE2", tencent: "Tencent POE2" } ,
  },
};
