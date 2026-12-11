import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { itemClassesFor } from "./lib/item-classes.mjs";
import { loadClient } from "./lib/client-data.mjs";
import { editDropMetadata, removeEntry, setEntry } from "./lib/drop-metadata.mjs";
import { CURRENT_VERSION, loadVersionData, versionDataDir } from "./lib/item-data.mjs";
import { baseClassesFor, namesInClasses } from "./sync-client-items.mjs";

const LEVELED = /\(Level \d+\)$/;
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const CATEGORY_BY_ROOT = { currency: "currency", essences: "essence", gems: "gem", endgame: "fragment" };
const categoryFor = (categoryPath) => {
  const [root, group, leaf] = categoryPath;
  if (root === "runes") return /soul-cores/.test(group) ? "soul-core" : "rune";
  if (root === "gameplay" && leaf === "fragments") return "fragment";
  if (categoryPath.join("/") === "endgame/waystones") return "map";
  return CATEGORY_BY_ROOT[root] ?? "base";
};
const waystoneTier = (name) => Number(/^Waystone \(Tier (\d+)\)$/.exec(name)?.[1] ?? 0);

export function buildItemPlan({ client, catalog, metadata, reference, details = { items: {}, uniques: {} }, version = CURRENT_VERSION }) {
  const { categoryPathFor, classifiedRecord, UNIQUE_BASE_CLASSES } = itemClassesFor(version);
  const baseClasses = baseClassesFor(version);
  const concrete = catalog.items.filter((item) => !item.matcher.class);
  const catalogByName = new Map(concrete.map((item) => [item.name.toLowerCase(), item]));
  const classEntryNames = new Set(catalog.items.filter((item) => item.matcher.class).map((item) => item.name.toLowerCase()));
  const uniqueBaseNames = new Set(namesInClasses(catalog, client, UNIQUE_BASE_CLASSES, version));

  const itemPlan = { add: [], remove: [] };
  for (const listed of reference.items) {
    if (baseClasses.has(listed.itemClass)) continue;
    const entry = client.byName.get(listed.name) ?? client.byLowerName.get(listed.name.toLowerCase());
    if (!entry || catalogByName.has(entry.name.toLowerCase()) || classEntryNames.has(entry.name.toLowerCase())) continue;
    const record = classifiedRecord(entry);
    if (!record) continue;
    if ([...catalogByName.keys()].some((other) => other.startsWith(entry.name.toLowerCase() + " (level "))) continue;
    itemPlan.add.push({ name: entry.name, categoryPath: categoryPathFor(record, entry.name), localeNames: entry.localeNames, icon: details.items[entry.name]?.icon });
  }
  itemPlan.add.sort((a, b) => a.categoryPath.join("/").localeCompare(b.categoryPath.join("/")) || waystoneTier(b.name) - waystoneTier(a.name));
  const kept = new Set([...reference.items, ...reference.uniqueBases].map((item) => item.name.toLowerCase()));
  const removed = new Set(concrete.filter((item) => !kept.has(item.name.toLowerCase())).map((item) => item.name));
  itemPlan.remove.push(...removed);

  const listedUniques = new Map();
  for (const { name, base, cn, tw } of reference.uniques) {
    const listed = listedUniques.get(name) ?? { bases: [], cn, tw };
    if (!listed.bases.includes(base)) listed.bases.push(base);
    listedUniques.set(name, listed);
  }
  const catalogBaseOf = new Map(Object.entries(metadata.uniques).flatMap(([base, variants]) => Object.keys(variants).map((name) => [name, base])));
  const mine = metadata.localizedUniqueNames;
  const uniquePlan = { add: [], remove: [], move: [], rename: [], withoutBase: [] };
  const uniqueIcons = [];
  for (const [name, listed] of listedUniques) {
    const hanging = listed.bases.filter((base) => uniqueBaseNames.has(base));
    if (!hanging.length) {
      uniquePlan.withoutBase.push(name);
      continue;
    }
    const base = hanging.includes(catalogBaseOf.get(name)) ? catalogBaseOf.get(name) : hanging[0];
    const icon = details.uniques[name]?.icon ?? null;
    const localized = { cn: listed.cn ?? mine[name]?.cn, tw: listed.tw ?? mine[name]?.tw };
    if (!catalogBaseOf.has(name)) uniquePlan.add.push({ name, base, ...localized, icon });
    else {
      if (catalogBaseOf.get(name) !== base) uniquePlan.move.push({ name, from: catalogBaseOf.get(name), base });
      if (icon && !metadata.uniques[catalogBaseOf.get(name)]?.[name]) uniqueIcons.push({ name, base, icon });
    }
    if (localized.cn && localized.tw && (mine[name]?.cn !== localized.cn || mine[name]?.tw !== localized.tw)) uniquePlan.rename.push({ name, ...localized });
  }
  for (const [name, base] of catalogBaseOf) {
    if (!listedUniques.has(name)) uniquePlan.remove.push({ name, base });
  }

  const icons = { fill: [] };
  for (const item of concrete) {
    if (removed.has(item.name) || LEVELED.test(item.name) || metadata.items[item.name]?.icon) continue;
    const icon = details.items[item.name]?.icon;
    if (icon) icons.fill.push({ name: item.name, icon });
  }
  return { uniques: uniquePlan, uniqueIcons, items: itemPlan, icons };
}

export function describePlan(plan) {
  const lines = [];
  const section = (title, rows) => {
    lines.push(title + "：" + rows.length);
    for (const row of rows) lines.push("  - " + row);
  };
  section("新增传奇", plan.uniques.add.map((unique) => unique.name + "（" + unique.base + "）"));
  section("换基底的传奇", plan.uniques.move.map((unique) => unique.name + "：" + unique.from + " → " + unique.base));
  section("改译名的传奇", plan.uniques.rename.map((unique) => unique.name + "：" + unique.cn + " / " + unique.tw));
  section("去掉的传奇", plan.uniques.remove.map((unique) => unique.name + "（" + unique.base + "）"));
  lines.push("基底不在目录里的传奇：" + plan.uniques.withoutBase.length + " 件");
  section("新增物品", plan.items.add.map((item) => item.name + " → " + item.categoryPath.join("/")));
  section("去掉的物品", plan.items.remove);
  section("补图标", [...plan.icons.fill.map((icon) => icon.name), ...plan.uniqueIcons.map((icon) => icon.name)]);
  return lines;
}

export function applyItemPlan(plan, catalog) {
  const removed = new Set(plan.items.remove);
  catalog.items = catalog.items.filter((item) => !removed.has(item.name));
  for (const item of plan.items.add) {
    const tier = item.categoryPath.join("/") === "endgame/waystones" ? waystoneTier(item.name) : 0;
    catalog.items.push({
      id: slugOf(item.name),
      name: item.name,
      localeNames: item.localeNames,
      category: categoryFor(item.categoryPath),
      baseType: tier ? undefined : item.name,
      marketKey: item.name,
      known: true,
      priceable: !tier,
      matcher: tier ? { waystoneTier: tier } : { baseType: item.name },
      ambiguous: false,
      categoryPath: item.categoryPath,
    });
  }

  return (sections) => {
    for (const item of plan.items.add) if (item.icon) setEntry(sections.items, item.name, { icon: item.icon });
    const recorded = new Set(catalog.items.filter((item) => !item.matcher.class).flatMap((item) => [item.name, item.name.replace(/ \(Level \d+\)$/, "")]));
    for (const entry of [...sections.items]) if (!recorded.has(entry.name)) removeEntry(sections.items, entry.name);
    for (const { name, icon } of plan.icons.fill) {
      const { dropLevel, ...rest } = sections.items.find((entry) => entry.name === name)?.value ?? {};
      setEntry(sections.items, name, dropLevel === undefined ? { ...rest, icon } : { dropLevel, ...rest, icon });
    }
    const baseEntry = (base) => {
      if (!sections.uniques.some((entry) => entry.name === base)) setEntry(sections.uniques, base, {});
      return sections.uniques.find((entry) => entry.name === base);
    };
    const detach = (base, name) => {
      const entry = sections.uniques.find((item) => item.name === base);
      if (!entry) return undefined;
      const { [name]: icon, ...rest } = entry.value;
      if (Object.keys(rest).length) entry.value = rest;
      else removeEntry(sections.uniques, base);
      return icon;
    };
    for (const unique of plan.uniques.add) baseEntry(unique.base).value = { ...baseEntry(unique.base).value, [unique.name]: unique.icon };
    for (const { name, from, base } of plan.uniques.move) {
      const icon = detach(from, name);
      baseEntry(base).value = { ...baseEntry(base).value, [name]: icon ?? null };
    }
    for (const { name, base } of plan.uniques.remove) detach(base, name);
    for (const { name, base, icon } of plan.uniqueIcons) baseEntry(base).value = { ...baseEntry(base).value, [name]: icon };
    for (const unique of [...plan.uniques.add, ...plan.uniques.rename]) {
      if (unique.cn && unique.tw) setEntry(sections.localizedUniqueNames, unique.name, { cn: unique.cn, tw: unique.tw });
    }
    for (const { name } of plan.uniques.remove) removeEntry(sections.localizedUniqueNames, name);
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const optIndex = args.indexOf("--game-version");
  const version = optIndex >= 0 ? args[optIndex + 1] : CURRENT_VERSION;
  const clientRoot = args.find((arg, i) => !arg.startsWith("--") && (optIndex < 0 || i !== optIndex + 1));
  if (!clientRoot) throw new Error("Usage: node scripts/sync-item-list.mjs <client-version-directory> [--game-version <version>] [--apply]");
  const client = loadClient(clientRoot);
  const { CATEGORY_REFERENCE, ITEM_DETAILS } = loadVersionData(version);
  const dir = versionDataDir(version);
  const catalogFile = path.join(dir, "item-catalog.json");
  const metadataFile = path.join(dir, "item-drop-metadata.json");
  const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
  const metadataText = fs.readFileSync(metadataFile, "utf8");
  const plan = buildItemPlan({ client, catalog, metadata: JSON.parse(metadataText), reference: CATEGORY_REFERENCE, details: ITEM_DETAILS, version });
  for (const line of describePlan(plan)) console.log(line);
  if (!args.includes("--apply")) {
    console.log("\n只报告差异。加 --apply 写入，然后运行 npm run catalog:update 完成其余步骤。");
  } else {
    const { text } = editDropMetadata(metadataText, applyItemPlan(plan, catalog));
    fs.writeFileSync(catalogFile, JSON.stringify(catalog, null, 2) + "\n");
    fs.writeFileSync(metadataFile, text);
    console.log("\n已写入。接着运行 npm run catalog:update 完成其余步骤。");
  }
}
