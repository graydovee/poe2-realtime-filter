import fs from "node:fs";
import path from "node:path";
import { itemClassesFor } from "./lib/item-classes.mjs";
import { validateCatalogShareData, validateItemRenames, catalogPickerPaths } from "./lib/catalog-data.mjs";
import { SUPPORTED_VERSIONS, VERSIONS_CONFIG, loadVersionData, versionDataDir, versionNeversinkDir } from "./lib/item-data.mjs";

const root = process.cwd();
const required = [
  "NeverSink's filter 2 - 0-SOFT.filter",
  "NeverSink's filter 2 - 1-REGULAR.filter",
  "NeverSink's filter 2 - 2-SEMI-STRICT.filter",
  "NeverSink's filter 2 - 3-STRICT.filter",
  "NeverSink's filter 2 - 4-VERY-STRICT.filter",
  "NeverSink's filter 2 - 5-UBER-STRICT.filter",
  "NeverSink's filter 2 - 6-UBER-PLUS-STRICT.filter",
];

const problems = [];
const uncutGroup = (item) => (item.categoryPath?.[0] === "gems" ? item.categoryPath[1] : undefined);
const summaries = [];

for (const version of SUPPORTED_VERSIONS) {
  const tag = "[" + version + "] ";
  const vendor = versionNeversinkDir(version);
  const missing = required.filter((name) => !fs.existsSync(path.join(vendor, name)));
  if (missing.length) {
    problems.push(tag + "missing NeverSink baseline files: " + missing.join(", "));
    continue;
  }
  for (const name of required) {
    const text = fs.readFileSync(path.join(vendor, name), "utf8");
    if (!/^Show\b/m.test(text)) problems.push(tag + name + ": no Show rule");
    if (!/^Hide\b/m.test(text)) problems.push(tag + name + ": no Hide rule");
    if (!text.includes("Unknown")) problems.push(tag + name + ": unknown-item marker not found");
  }

  const dir = versionDataDir(version);
  const { CATEGORY_NODES, EQUIPMENT_CLASSES } = itemClassesFor(version);
  const { ITEM_LIST, CATEGORY_REFERENCE } = loadVersionData(version);
  const catalog = JSON.parse(fs.readFileSync(path.join(dir, "item-catalog.json"), "utf8"));
  if (!Array.isArray(catalog.items) || catalog.items.length < 1000) problems.push(tag + "catalog: expected at least 1000 parsed items");
  const expectedCatalogVersion = VERSIONS_CONFIG.versions[version].catalogVersion;
  if (catalog.catalogVersion !== expectedCatalogVersion) {
    problems.push(tag + "catalog: catalogVersion must be " + expectedCatalogVersion + ", found " + catalog.catalogVersion);
  }
  if (["hash", "version", "captured"].some((field) => CATEGORY_REFERENCE[field] !== ITEM_LIST[field])) {
    problems.push(tag + "reference: item-category-reference.json was not built from the current item-list.json，运行 npm run catalog:update -- --game-version " + version + " --client <客户端版本目录> --apply 重新生成");
  }
  const expectedSourceVersion = ITEM_LIST.version + " 版本物品列表";
  if (catalog.sourceVersion !== expectedSourceVersion) problems.push(tag + "catalog: sourceVersion must be " + expectedSourceVersion + ", found " + catalog.sourceVersion);
  const dropMetadata = JSON.parse(fs.readFileSync(path.join(dir, "item-drop-metadata.json"), "utf8"));
  const dropEnabled = dropMetadata.dropEnabled ?? {};
  const itemClasses = dropMetadata.items ?? {};
  const itemIds = new Set();
  for (const item of catalog.items || []) {
    if (!item.id || itemIds.has(item.id)) problems.push(tag + "catalog: duplicate or empty item id " + item.id);
    itemIds.add(item.id);
    if (!item.name || !item.matcher || (!item.matcher.baseType && !item.matcher.class && item.matcher.waystoneTier === undefined)) problems.push(tag + "catalog: invalid matcher " + item.id);
    if (!Array.isArray(item.categoryPath) || item.categoryPath.length < 2) problems.push(tag + "catalog: missing category path " + item.id);
    const categoryPath = item.categoryPath ?? [];
    const isClassEntry = Boolean(item.matcher?.class);
    const classMarker = isClassEntry && categoryPath.at(-1) === "class-selection";
    if (isClassEntry && !classMarker) problems.push(tag + "catalog: class entry path must end with class-selection " + item.id);
    const known = CATEGORY_NODES.some((entry) => entry.path === (classMarker ? categoryPath.slice(0, -1) : categoryPath).join("/") && (classMarker || entry.leaf));
    if (!known && categoryPath[1] !== "other-items") {
      problems.push(tag + "catalog: category path is not in the category tree: " + categoryPath.join("/") + " (" + item.id + ")");
    }
    if (categoryPath[1] === "other-items") problems.push(tag + "catalog: item filed under other/other-items " + item.id);
    if (!item.localeNames?.cn || !item.localeNames?.tw || !item.localeNames?.us) problems.push(tag + "catalog: missing locale name " + item.id);
    const uncut = /^uncut-(skill|spirit|support)-gem-(\d+)$/.exec(item.id || "");
    if (uncut && (item.matcher.gemLevel !== Number(uncut[2]) || categoryPath.join("/") !== "gems/" + uncut[1])) {
      problems.push(tag + "catalog: inconsistent uncut gem level " + item.id);
    }
    if (!isClassEntry && !itemClasses[item.name] && !/\(Level \d+\)$/.test(item.name)) problems.push(tag + "catalog: missing item class " + item.name);
  }
  for (const [kind, first, last] of [["skill", 1, 20], ["spirit", 4, 20], ["support", 1, 5]]) {
    const levels = (catalog.items || []).filter((item) => uncutGroup(item) === kind).map((item) => item.matcher.gemLevel);
    const expected = Array.from({ length: last - first + 1 }, (_, index) => first + index);
    if (levels.length !== expected.length || expected.some((level) => !levels.includes(level))) {
      problems.push(tag + "catalog: expected uncut " + kind + " gem levels " + first + "-" + last + ", found " + levels.join(","));
    }
  }
  for (let tier = 1; tier <= 16; tier += 1) {
    const waystones = (catalog.items || []).filter((item) => item.id === "waystone-tier-" + tier || item.name === "Waystone (Tier " + tier + ")" || item.matcher?.waystoneTier === tier);
    const [waystone] = waystones;
    if (waystones.length !== 1 || waystone.id !== "waystone-tier-" + tier || waystone.name !== "Waystone (Tier " + tier + ")"
      || JSON.stringify(waystone.matcher) !== JSON.stringify({ waystoneTier: tier }) || waystone.categoryPath.join("/") !== "endgame/waystones") {
      problems.push(tag + "catalog: waystone tier " + tier + " must be one item waystone-tier-" + tier + " with matcher {waystoneTier: " + tier + "} under endgame/waystones");
    }
  }
  const listedNames = new Set(CATEGORY_REFERENCE.items.map((entry) => entry.name.toLowerCase()));
  const catalogNames = new Set((catalog.items || []).map((item) => item.name.toLowerCase()));
  const selectableNames = new Set((catalog.items || []).filter((item) => !item.matcher?.class).map((item) => item.name.toLowerCase()));
  const carrierNames = new Set(CATEGORY_REFERENCE.uniqueBases.map((entry) => entry.name.toLowerCase()));
  const missingItems = [...listedNames].filter((name) => !catalogNames.has(name));
  const extraItems = [...selectableNames].filter((name) => !listedNames.has(name) && !carrierNames.has(name));
  const listedUniques = new Set(CATEGORY_REFERENCE.uniques.map((entry) => entry.name));
  const catalogUniques = new Set(Object.values(dropMetadata.uniques ?? {}).flatMap((variants) => Object.keys(variants)));
  const missingUniques = [...listedUniques].filter((name) => !catalogUniques.has(name));
  const extraUniques = [...catalogUniques].filter((name) => !listedUniques.has(name));
  for (const name of missingItems) console.error("FAIL: " + tag + "物品列表里有、目录里没有的物品：" + name);
  for (const name of extraItems) console.error("FAIL: " + tag + "目录里有、物品列表里没有的物品：" + name);
  for (const name of missingUniques) console.error("FAIL: " + tag + "物品列表里有、目录里没有的传奇：" + name);
  for (const name of extraUniques) console.error("FAIL: " + tag + "目录里有、物品列表里没有的传奇：" + name);
  const listedDiffers = missingItems.length + extraItems.length + missingUniques.length + extraUniques.length;
  if (listedDiffers) {
    problems.push(tag + "catalog: " + listedDiffers + " entries differ from the item list (see FAIL lines above)");
  }
  const pickerPaths = await catalogPickerPaths(catalog, version);
  const emptyLeaves = CATEGORY_NODES.filter((entry) => entry.leaf).map((entry) => entry.path).filter((p) => !pickerPaths.has(p));
  if (emptyLeaves.length) problems.push(tag + "category tree: leaves without items in the picker: " + emptyLeaves.join(", "));
  const unrecorded = (catalog.items || [])
    .filter((item) => item.matcher?.baseType && !item.matcher.class && EQUIPMENT_CLASSES.has(itemClasses[item.name]?.itemClass) && typeof dropEnabled[item.name] !== "boolean")
    .map((item) => item.name);
  if (unrecorded.length) {
    for (const name of unrecorded.slice(0, 10)) console.warn("WARN: " + tag + "装备基底没有掉落记录：" + name);
    problems.push(tag + unrecorded.length + " equipment bases have no drop record (see WARN above)");
  }
  try {
    await validateCatalogShareData(catalog, version);
  } catch (error) {
    problems.push(tag + "share catalog: " + error.message);
  }
  try {
    await validateItemRenames(catalog, version);
  } catch (error) {
    problems.push(tag + "item renames: " + error.message);
  }

  const stashRegex = JSON.parse(fs.readFileSync(path.join(dir, "stash-regex.json"), "utf8"));
  const LOCALES = ["cn", "tw", "us"];
  const isText = (value) => typeof value === "string" && value.length > 0;
  if (!isText(stashRegex.version)) problems.push(tag + "stash regex: version must be a non-empty string");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(stashRegex.captured ?? "")) problems.push(tag + "stash regex: captured must be a date YYYY-MM-DD");
  const walkLocales = (value, where) => {
    if (Array.isArray(value)) return value.forEach((entry, index) => walkLocales(entry, where + "[" + index + "]"));
    if (!value || typeof value !== "object") return;
    const keys = Object.keys(value);
    if (keys.length === LOCALES.length && LOCALES.every((locale) => keys.includes(locale))) {
      for (const locale of LOCALES) {
        if (isText(value[locale])) continue;
        for (const [option, text] of Object.entries(value[locale] ?? {})) if (!isText(text)) problems.push(tag + "stash regex: " + where + "." + locale + "." + option + " must be a non-empty string");
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) walkLocales(child, where + "." + key);
  };
  const REQUIRED_PROPS = { waystone: ["thresholds", "tier", "revives", "rarity", "corrupted", "price"], tablet: ["uses", "rarity", "type", "price"] };
  for (const [item, keys] of Object.entries(REQUIRED_PROPS)) {
    const table = stashRegex.items?.[item];
    if (!table) { problems.push(tag + "stash regex: missing item " + item); continue; }
    for (const key of keys) if (!table.props?.[key]) problems.push(tag + "stash regex: " + item + " is missing prop " + key);
    walkLocales(table.props, item + ".props");
    for (const key of ["rarity", "type"]) {
      const prop = table.props?.[key];
      if (!prop) continue;
      for (const option of prop.options ?? []) {
        for (const locale of LOCALES) {
          if (!isText(prop.labels?.[locale]?.[option])) problems.push(tag + "stash regex: " + item + "." + key + " label " + option + "." + locale + " must be a non-empty string");
          if (!isText(prop.values?.[locale]?.[option])) problems.push(tag + "stash regex: " + item + "." + key + " value " + option + "." + locale + " must be a non-empty string");
        }
      }
    }
    for (const key of ["thresholds", "tier", "revives", "uses"]) {
      for (const prop of key === "thresholds" ? table.props?.thresholds ?? [] : table.props?.[key] ? [table.props[key]] : []) {
        for (const locale of LOCALES) if (!prop.template?.[locale]?.includes("##")) problems.push(tag + "stash regex: " + item + "." + key + " template." + locale + " needs a ## placeholder");
      }
    }
    const domains = new Set();
    for (const domain of table.domains ?? []) {
      if (!isText(domain?.key)) problems.push(tag + "stash regex: " + item + " domain key must be a non-empty string");
      else domains.add(domain.key);
      for (const locale of LOCALES) {
        if (!isText(domain?.label?.[locale])) {
          problems.push(tag + "stash regex: " + item + " domain " + domain?.key + " label." + locale + " must be a non-empty string");
        }
      }
    }
    const ids = new Set();
    if (!Array.isArray(table.mods) || !table.mods.length) problems.push(tag + "stash regex: " + item + " needs mods");
    for (const mod of table.mods ?? []) {
      const where = item + " mod " + mod.id;
      if (!mod.id || ids.has(mod.id)) problems.push(tag + "stash regex: duplicate or empty mod id " + mod.id);
      ids.add(mod.id);
      if (mod.affix !== "prefix" && mod.affix !== "suffix") problems.push(tag + "stash regex: " + where + " affix must be prefix or suffix");
      if (!domains.has(mod.domain)) problems.push(tag + "stash regex: " + where + " has unknown domain " + mod.domain);
      for (const field of ["text", "fragment", "position"]) {
        for (const locale of LOCALES) if (!isText(mod[field]?.[locale])) problems.push(tag + "stash regex: " + where + " " + field + "." + locale + " must be a non-empty string");
      }
      for (const locale of LOCALES) {
        try { new RegExp(mod.fragment[locale]); } catch { problems.push(tag + "stash regex: " + where + " fragment." + locale + " is not a valid regular expression"); }
      }
      for (const tier of mod.tiers ?? []) {
        if (!Array.isArray(tier) || tier.length !== 2 || !tier.every(Number.isInteger) || tier[0] > tier[1]) problems.push(tag + "stash regex: " + where + " tier must be [low, high] with low <= high");
      }
      if (!Array.isArray(mod.trade)) problems.push(tag + "stash regex: " + where + " trade must be an array");
      for (const stat of mod.trade ?? []) if (!/^explicit\.stat_\d+$/.test(stat ?? "")) problems.push(tag + "stash regex: " + where + " trade entry " + stat + " must be explicit.stat_<digits>");
    }
    const names = table.props?.type?.names;
    if (table.props?.type) {
      for (const server of ["international", "tencent"]) {
        for (const option of table.props.type.options ?? []) {
          if (!isText(names?.[server]?.[option])) problems.push(tag + "stash regex: tablet.type name " + option + "." + server + " must be a non-empty string");
        }
      }
    }
  }
  summaries.push(version + ": " + catalog.items.length + " items, " + (stashRegex.items?.waystone?.mods.length ?? 0) + " ws / " + (stashRegex.items?.tablet?.mods.length ?? 0) + " tab mods");
}

const UI_LOCALES = ["zh-CN", "zh-TW", "en-US"];
const checkLocalizedString = (value, label) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    problems.push(label + " must be a localized object { zh-CN, zh-TW, en-US }");
    return;
  }
  for (const locale of UI_LOCALES) {
    if (typeof value[locale] !== "string" || value[locale].trim().length === 0) {
      problems.push(label + "." + locale + " must be a non-empty string");
    }
  }
};

const defaultRules = JSON.parse(fs.readFileSync(path.join(root, "data", "default-rules.json"), "utf8")).rules || [];
if (defaultRules.length !== 4) problems.push("default rules: expected 4 price tiers, found " + defaultRules.length);
const tiers = [["default-exalted", "exalted"], ["default-chaos", "chaos"], ["default-annulment", "annulment"], ["default-divine", "divine"]];
const ruleIds = new Set();
defaultRules.forEach((rule, index) => {
  if (!rule.id || ruleIds.has(rule.id)) problems.push("default rules: duplicate id " + rule.id);
  ruleIds.add(rule.id);
  if (!rule.name || typeof rule.enabled !== "boolean" || typeof rule.hidden !== "boolean") problems.push("default rules: incomplete " + rule.id);
  checkLocalizedString(rule.localeNames, "default rules: " + rule.id + ".localeNames");
  if (!Array.isArray(rule.target?.itemIds) || rule.target.itemIds.length !== 0) problems.push("default rules: price tier must not select items " + rule.id);
  if (rule.autoRange !== undefined) problems.push("default rules: price tiers are ordinary ranges, no autoRange " + rule.id);
  const [expectedId, unit] = tiers[index] ?? [];
  const next = tiers[index + 1];
  if (rule.id !== expectedId) problems.push("default rules: expected " + expectedId + " at position " + index + ", found " + rule.id);
  const wrong = (point, currency) => !point || point.amount !== 1 || point.currency !== currency;
  const max = rule.target?.range?.max;
  if (wrong(rule.target?.range?.min, unit)) problems.push("default rules: lower bound of " + rule.id + " must be 1 " + unit + ", found " + JSON.stringify(rule.target?.range?.min));
  if (next ? wrong(max, next[1]) : max !== undefined) problems.push("default rules: upper bound of " + rule.id + (next ? " must be 1 " + next[1] : " must be unset") + ", found " + JSON.stringify(max));
  if (!rule.effectPresetId || !rule.effects?.beam || !rule.effects?.icon || !rule.effects?.font) problems.push("default rules: incomplete appearance " + rule.id);
});

const announcementsFile = JSON.parse(fs.readFileSync(path.join(root, "data", "announcements.json"), "utf8"));
const announcements = announcementsFile.announcements;
if (!Array.isArray(announcements)) {
  problems.push("announcements: expected announcements array");
} else {
  const announcementIds = new Set();
  for (const entry of announcements) {
    if (!entry?.id || typeof entry.id !== "string" || announcementIds.has(entry.id)) {
      problems.push("announcements: duplicate or empty id " + String(entry?.id));
    }
    if (entry?.id) announcementIds.add(entry.id);
    if (entry?.badge !== undefined) checkLocalizedString(entry.badge, "announcements: " + entry?.id + ".badge");
    checkLocalizedString(entry?.title, "announcements: " + entry?.id + ".title");
    checkLocalizedString(entry?.summary, "announcements: " + entry?.id + ".summary");
    if (entry?.note !== undefined) checkLocalizedString(entry.note, "announcements: " + entry?.id + ".note");
    if (!entry?.publishedAt || typeof entry.publishedAt !== "string") problems.push("announcements: missing publishedAt " + entry?.id);
    if (entry?.startsAt !== undefined && Number.isNaN(Date.parse(entry.startsAt))) {
      problems.push("announcements: invalid startsAt " + entry?.id);
    }
    if (entry?.expiresAt !== undefined && Number.isNaN(Date.parse(entry.expiresAt))) {
      problems.push("announcements: invalid expiresAt " + entry?.id);
    }
    if (!Array.isArray(entry?.sections) || entry.sections.length === 0) {
      problems.push("announcements: missing sections " + entry?.id);
    } else {
      entry.sections.forEach((section, sIdx) => {
        checkLocalizedString(section?.title, "announcements: " + entry?.id + ".sections[" + sIdx + "].title");
        if (!Array.isArray(section?.items) || section.items.length === 0) {
          problems.push("announcements: incomplete section in " + entry?.id);
        }
        (section?.items ?? []).forEach((item, iIdx) => {
          if (item?.label !== undefined) {
            checkLocalizedString(item.label, "announcements: " + entry?.id + ".sections[" + sIdx + "].items[" + iIdx + "].label");
          }
          checkLocalizedString(item?.text, "announcements: " + entry?.id + ".sections[" + sIdx + "].items[" + iIdx + "].text");
        });
      });
    }
  }
}

const LOCALE_NAMESPACES = ["common", "manager", "regex", "editor", "ai"];
const localesDir = path.join(root, "locales");
const extractPlaceholders = (text) => [...new Set([...text.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)].map((m) => m[1]))].sort();
const flattenLocaleTree = (node, prefix, out, label) => {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    problems.push(label + ": expected object at " + (prefix || "<root>"));
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    const fullKey = prefix ? prefix + "." + key : key;
    if (typeof value === "string") {
      if (value.trim().length === 0) problems.push(label + ": empty string at " + fullKey);
      out.set(fullKey, value);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      flattenLocaleTree(value, fullKey, out, label);
    } else {
      problems.push(label + ": unsupported value type at " + fullKey);
    }
  }
};
let localeNamespacesChecked = 0;
if (fs.existsSync(localesDir)) {
  for (const ns of LOCALE_NAMESPACES) {
    const files = UI_LOCALES.map((locale) => ({
      locale,
      file: path.join(localesDir, locale, ns + ".json"),
    }));
    const existing = files.filter((entry) => fs.existsSync(entry.file));
    if (existing.length === 0) continue;
    localeNamespacesChecked += 1;
    if (existing.length !== UI_LOCALES.length) {
      const missing = files.filter((entry) => !fs.existsSync(entry.file)).map((entry) => entry.locale);
      problems.push("locales/" + ns + ".json: missing locale files for " + missing.join(", "));
      continue;
    }
    const maps = new Map();
    for (const { locale, file } of files) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (error) {
        problems.push("locales/" + locale + "/" + ns + ".json: invalid JSON (" + error.message + ")");
        continue;
      }
      const flat = new Map();
      flattenLocaleTree(parsed, "", flat, "locales/" + locale + "/" + ns + ".json");
      maps.set(locale, flat);
    }
    if (maps.size !== UI_LOCALES.length) continue;
    const baseLocale = UI_LOCALES[0];
    const baseMap = maps.get(baseLocale);
    for (const locale of UI_LOCALES.slice(1)) {
      const otherMap = maps.get(locale);
      for (const [key, baseValue] of baseMap) {
        if (!otherMap.has(key)) {
          problems.push("locales/" + locale + "/" + ns + ".json: missing key " + key);
          continue;
        }
        const baseVars = extractPlaceholders(baseValue);
        const otherVars = extractPlaceholders(otherMap.get(key));
        if (baseVars.join(",") !== otherVars.join(",")) {
          problems.push("locales/" + locale + "/" + ns + ".json: placeholder mismatch at " + key + " (expected [" + baseVars.join(", ") + "], found [" + otherVars.join(", ") + "])");
        }
      }
      for (const key of otherMap.keys()) {
        if (!baseMap.has(key)) {
          problems.push("locales/" + locale + "/" + ns + ".json: extra key " + key + " not present in " + baseLocale);
        }
      }
    }
  }
}

if (problems.length) {
  for (const problem of problems) console.error("FAIL: " + problem);
  process.exit(1);
}
console.log("data validation: ok (" + summaries.join(" | ") + ", " + defaultRules.length + " default rules, " + (Array.isArray(announcements) ? announcements.length : 0) + " announcements" + (localeNamespacesChecked ? ", " + localeNamespacesChecked + " locale namespaces" : "") + ")");
