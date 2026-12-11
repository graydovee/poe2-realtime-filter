import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { itemClassesFor } from "./lib/item-classes.mjs";
import { isUniqueOnlyRecord, loadClient } from "./lib/client-data.mjs";
import { writeCatalogWithShareData } from "./lib/catalog-data.mjs";
import { CURRENT_VERSION, loadVersionData, versionDataDir } from "./lib/item-data.mjs";

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const record = (value) => value && typeof value === "object"
  ? "{" + Object.entries(value).map(([key, item]) => JSON.stringify(key) + ": " + record(item)).join(", ") + "}"
  : JSON.stringify(value);
const plain = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorter = (names) => {
  const sorted = (compare) => names.every((name, index) => index === 0 || compare(names[index - 1], name) <= 0);
  return sorted(plain) ? plain : sorted((a, b) => a.localeCompare(b)) ? (a, b) => a.localeCompare(b) : null;
};

export const baseClassesFor = (version = CURRENT_VERSION) => new Set([...itemClassesFor(version).EQUIPMENT_CLASSES, 0, 1, 33]);
export const BASE_CLASSES = baseClassesFor(CURRENT_VERSION);

const recordOf = (client, item, version = CURRENT_VERSION) =>
  itemClassesFor(version).classifiedRecord(client.byLowerName.get(item.name.toLowerCase()), item.name);

export const namesInClasses = (catalog, client, classes, version = CURRENT_VERSION) => catalog.items
  .filter((item) => item.matcher.baseType && classes.has(recordOf(client, item, version)?.ItemClass))
  .map((item) => item.name);

export const referenceBases = (reference, version = CURRENT_VERSION) => {
  const baseClasses = baseClassesFor(version);
  return [
    ...reference.items.filter((item) => baseClasses.has(item.itemClass)).map((item) => item.name),
    ...reference.uniqueBases.map((item) => item.name),
  ];
};

export function syncCatalogItems(catalog, client, reference, version = CURRENT_VERSION) {
  const { categoryPathFor } = itemClassesFor(version);
  const baseClasses = baseClassesFor(version);
  const items = catalog.items;
  const ids = new Set(items.map((item) => item.id));
  const known = new Set(items.map((item) => item.name.toLowerCase()));
  let renamed = 0;
  for (const item of items) {
    if (item.matcher.class || item.searchNames) continue;
    const entry = client.byName.get(item.name);
    if (!entry) continue;
    for (const language of ["tw", "cn"]) {
      if (client.hasLocale && !client.hasLocale[language]) continue;
      if (item.localeNames[language] !== entry.localeNames[language]) {
        item.localeNames[language] = entry.localeNames[language];
        renamed += 1;
      }
    }
  }

  const added = [];
  for (const listed of referenceBases(reference, version).sort((a, b) => a.localeCompare(b))) {
    const entry = client.byLowerName.get(listed.toLowerCase());
    if (!entry) throw new Error("物品列表里的基底在客户端表里找不到：" + listed);
    const name = entry.name;
    if (known.has(name.toLowerCase())) continue;
    const id = slug(name);
    if (ids.has(id)) throw new Error("新增装备基底 " + name + " 的 ID 与已有物品重复：" + id);
    ids.add(id);
    known.add(name.toLowerCase());
    const base = entry.records.find((r) => baseClasses.has(r.ItemClass) && !isUniqueOnlyRecord(r))
      ?? entry.records.find((r) => baseClasses.has(r.ItemClass));
    items.push({
      id,
      name,
      localeNames: { ...entry.localeNames },
      category: "base",
      baseType: name,
      marketKey: name,
      known: true,
      priceable: true,
      matcher: { baseType: name },
      ambiguous: false,
      categoryPath: categoryPathFor(base, name),
    });
    added.push(name);
  }
  return { renamed, added };
}

function editRecords(text, header, edit) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(header);
  const end = lines.indexOf("  },", start);
  if (start < 0 || end < 0) throw new Error("item-drop-metadata.json 里找不到分段 " + header);
  const entry = /^    ("(?:[^"\\]|\\.)*"): (.*?)(,?)$/;
  const records = lines.slice(start + 1, end).map((line) => {
    const match = entry.exec(line);
    if (!match) throw new Error(header + " 里有无法识别的行：" + line);
    const item = { name: JSON.parse(match[1]), value: JSON.parse(match[2]) };
    if ("    " + match[1] + ": " + record(item.value) + match[3] !== line) throw new Error(header + " 里的写法和预期不同：" + line);
    return item;
  });
  const names = records.map((item) => item.name);
  const compare = sorter(names);
  const before = new Map(records.map((item) => [item.name, JSON.stringify(item.value)]));
  edit(records);
  if (compare) records.sort((a, b) => compare(a.name, b.name));
  const changed = records.filter((item) => before.get(item.name) !== JSON.stringify(item.value)).length + names.filter((name) => !records.some((item) => item.name === name)).length;
  lines.splice(start + 1, end - start - 1, ...records.map((item, index) => "    " + JSON.stringify(item.name) + ": " + record(item.value) + (index + 1 < records.length ? "," : "")));
  return { text: lines.join(eol), changed };
}

const itemsSection = '  "items": {';
const upsert = (records, name, value) => {
  const existing = records.find((item) => item.name === name);
  if (existing) existing.value = value;
  else records.push({ name, value });
};

export function syncDropLevels(text, catalog, client) {
  return editRecords(text, itemsSection, (records) => {
    const positions = new Map(records.map((item, index) => [item.name, index]));
    for (const item of catalog.items) {
      if (item.matcher.class || /\(Level \d+\)$/.test(item.name) || item.categoryPath[0] === "gems") continue;
      const entry = client.byName.get(item.name);
      if (!entry) continue;
      const previous = positions.has(item.name) ? records[positions.get(item.name)].value : {};
      const { dropLevel, ...rest } = previous;
      const value = { dropLevel: entry.dropLevel, ...rest };
      if (positions.has(item.name)) records[positions.get(item.name)].value = value;
      else {
        records.push({ name: item.name, value });
        positions.set(item.name, records.length - 1);
      }
    }
  });
}

export function syncItemClasses(text, catalog, client, version = CURRENT_VERSION) {
  const { classifiedRecord } = itemClassesFor(version);
  return editRecords(text, itemsSection, (records) => {
    for (const item of catalog.items) {
      if (item.matcher.class) continue;
      const entry = client.byLowerName.get(item.name.toLowerCase());
      const rec = classifiedRecord(entry, item.name) ?? entry?.records[0];
      if (!rec) continue;
      const previous = records.find((known) => known.name === item.name)?.value ?? {};
      const { dropLevel, itemClass, ...rest } = previous;
      upsert(records, item.name, dropLevel === undefined ? { itemClass: rec.ItemClass, ...rest } : { dropLevel, itemClass: rec.ItemClass, ...rest });
    }
  });
}

export function syncDropEnabled(text, catalog, client, reference, version = CURRENT_VERSION) {
  const { EQUIPMENT_CLASSES } = itemClassesFor(version);
  const listed = new Set(reference.items.map((item) => item.name.toLowerCase()));
  const bases = namesInClasses(catalog, client, EQUIPMENT_CLASSES, version);
  return editRecords(text, '  "dropEnabled": {', (records) => {
    records.splice(0, records.length, ...bases.map((name) => ({
      name,
      value: listed.has(name.toLowerCase()) && Boolean(client.byLowerName.get(name.toLowerCase())?.records.some((r) => !isUniqueOnlyRecord(r))),
    })));
  });
}

export function syncStackable(text, catalog, details = loadVersionData(CURRENT_VERSION).ITEM_DETAILS) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf('  "stackable": [');
  const end = lines.findIndex((line, index) => index > start && line === "  ],");
  if (start < 0 || end < 0) throw new Error("item-drop-metadata.json 里找不到 stackable 段");
  const previous = lines.slice(start + 1, end).map((line) => JSON.parse(/^    (".*"),?$/.exec(line)?.[1] ?? "null"));
  const leveled = previous.filter((name) => name && /\(Level \d+\)$/.test(name) && catalog.items.some((item) => item.name === name));
  const names = catalog.items
    .filter((item) => !item.matcher.class && !/\(Level \d+\)$/.test(item.name))
    .filter((item) => details.items[item.name]?.stackSize || (!details.items[item.name]?.listed && previous.includes(item.name)))
    .map((item) => item.name)
    .concat(leveled);
  const compare = sorter(previous.filter(Boolean));
  if (compare) names.sort(compare);
  lines.splice(start + 1, end - start - 1, ...names.map((name, index) => "    " + JSON.stringify(name) + (index + 1 < names.length ? "," : "")));
  return { text: lines.join(eol), added: names.filter((name) => !previous.includes(name)).length, removed: previous.filter((name) => !names.includes(name)).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const optIndex = args.indexOf("--game-version");
  const version = optIndex >= 0 ? args[optIndex + 1] : CURRENT_VERSION;
  const clientRoot = args.find((arg, i) => !arg.startsWith("--") && (optIndex < 0 || i !== optIndex + 1));
  if (!clientRoot) throw new Error("Usage: node scripts/sync-client-items.mjs <client-version-directory> [--game-version <version>]");
  const client = loadClient(clientRoot);
  const { CATEGORY_REFERENCE, ITEM_DETAILS } = loadVersionData(version);
  const { EQUIPMENT_CLASSES } = itemClassesFor(version);
  const dir = versionDataDir(version);
  const catalogFile = path.join(dir, "item-catalog.json");
  const metadataFile = path.join(dir, "item-drop-metadata.json");
  const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));

  const gone = catalog.items
    .filter((item) => item.matcher.baseType && EQUIPMENT_CLASSES.has(recordOf(client, item, version)?.ItemClass) && !client.byName.has(item.name))
    .map((item) => item.name);
  if (gone.length) console.warn("客户端里已经没有这些装备基底：" + gone.join(", "));

  const { renamed, added } = syncCatalogItems(catalog, client, CATEGORY_REFERENCE, version);
  let metadata = fs.readFileSync(metadataFile, "utf8");
  const levels = syncDropLevels(metadata, catalog, client);
  const classes = syncItemClasses(levels.text, catalog, client, version);
  const drops = syncDropEnabled(classes.text, catalog, client, CATEGORY_REFERENCE, version);
  metadata = drops.text;
  const stackable = syncStackable(metadata, catalog, ITEM_DETAILS);
  metadata = stackable.text;
  fs.writeFileSync(metadataFile, metadata);
  await writeCatalogWithShareData(catalogFile, catalog, version);
  console.log("[" + version + "] 物品列表里的基底 " + referenceBases(CATEGORY_REFERENCE, version).length + " 件，新增 " + added.length + " 件：" + (added.join(", ") || "无"));
  console.log("本地化名字换成客户端写法 " + renamed + " 处，掉落等级更新 " + levels.changed + " 条，物品类别编号更新 " + classes.changed + " 条，掉落记录更新 " + drops.changed + " 条");
  console.log("可堆叠名单按物品详情更新：新增 " + stackable.added + " 条，去掉 " + stackable.removed + " 条");
}
