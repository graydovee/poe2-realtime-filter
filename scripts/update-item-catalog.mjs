import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { itemClassesFor } from "./lib/item-classes.mjs";
import { loadClient } from "./lib/client-data.mjs";
import { writeCatalogWithShareData } from "./lib/catalog-data.mjs";
import { editDropMetadata } from "./lib/drop-metadata.mjs";
import { buildCategoryReference, formatCategoryReference } from "./lib/category-reference.mjs";
import { CURRENT_VERSION, loadVersionData, versionDataDir } from "./lib/item-data.mjs";
import { applyItemPlan, buildItemPlan, describePlan } from "./sync-item-list.mjs";
import { syncCatalogItems, syncDropEnabled, syncDropLevels, syncItemClasses, syncStackable } from "./sync-client-items.mjs";

/**
 * 按指定大版本的输入数据刷新物品目录：
 *
 *   npm run catalog:update -- --client <客户端版本目录> [--game-version <0.5.5|1.0.0>] [--apply]
 */

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const flag = (name) => args.includes(name);
const clientRoot = option("--client");
const version = option("--game-version") ?? CURRENT_VERSION;
if (!clientRoot) throw new Error("Usage: node scripts/update-item-catalog.mjs --client <client-version-directory> [--game-version <version>] [--apply]");

const client = loadClient(clientRoot);
const { ITEM_LIST, ITEM_DETAILS } = loadVersionData(version);
const { categorizeCatalog } = itemClassesFor(version);
const reference = buildCategoryReference(client, ITEM_LIST, version);
const skippedMessages = {
  internal: "客户端里是内部记录、规则不定分类的物品（不进参考数据）",
  cutOnly: "只从没切割的辅助宝石里出来的普通辅助宝石（不进参考数据）",
};
for (const [reason, names] of Object.entries(reference.skipped)) if (names.length) console.log(skippedMessages[reason] + "：" + names.join(", "));
if (reference.unknownClasses.length) console.log("还没有登记类名的物品类别编号：" + reference.unknownClasses.join(", "));

const dir = versionDataDir(version);
const catalogFile = path.join(dir, "item-catalog.json");
const metadataFile = path.join(dir, "item-drop-metadata.json");
const referenceFile = path.join(dir, "item-category-reference.json");
const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
catalog.sourceVersion = reference.version + " 版本物品列表";
let metadataText = fs.readFileSync(metadataFile, "utf8");

const bases = syncCatalogItems(catalog, client, reference, version);
console.log("[" + version + "] 物品列表里、目录里新增的装备基底：" + bases.added.length);
for (const name of bases.added) console.log("  - " + name);
console.log("三语名字换成客户端写法：" + bases.renamed + " 处");

const plan = buildItemPlan({ client, catalog, metadata: JSON.parse(metadataText), reference, details: ITEM_DETAILS, version });
for (const line of describePlan(plan)) console.log(line);

if (!flag("--apply")) {
  console.log("\n只报告差异，没有写入。确认后加 --apply 运行。");
  process.exit(0);
}

const itemEdit = editDropMetadata(metadataText, applyItemPlan(plan, catalog));
const levels = syncDropLevels(itemEdit.text, catalog, client);
const classes = syncItemClasses(levels.text, catalog, client, version);
const drops = syncDropEnabled(classes.text, catalog, client, reference, version);
const stackable = syncStackable(drops.text, catalog, ITEM_DETAILS);
console.log("掉落等级更新 " + levels.changed + " 条，物品类别编号更新 " + classes.changed + " 条，掉落记录更新 " + drops.changed + " 条，可堆叠名单新增 " + stackable.added + " 条、去掉 " + stackable.removed + " 条");

const unclassified = categorizeCatalog(catalog, client);
if (unclassified.length) console.warn("客户端表里没有、或者类别还没有登记分类，放在「其他物品」：" + unclassified.join(", "));
fs.writeFileSync(referenceFile, formatCategoryReference(reference));
fs.writeFileSync(metadataFile, stackable.text);
await writeCatalogWithShareData(catalogFile, catalog, version);

console.log("\n已写入。检查：");
const validation = spawnSync(process.execPath, [path.resolve("scripts/validate-data.mjs")], { stdio: "inherit" });
if (validation.status !== 0) throw new Error("validate:data 没有通过，先看上面的问题");
console.log("接下来运行 npm run build:engine、npm test，以及 cargo test。");
