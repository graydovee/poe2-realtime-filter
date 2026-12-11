import fs from "node:fs";
import path from "node:path";
import { itemClassesFor } from "./lib/item-classes.mjs";
import { loadClient } from "./lib/client-data.mjs";
import { writeCatalogWithShareData } from "./lib/catalog-data.mjs";
import { CURRENT_VERSION, versionDataDir } from "./lib/item-data.mjs";

/**
 * 按客户端表给指定版本的目录重新定分类，然后同步分享码的槽位和分类序号。
 *
 *   node scripts/build-catalog-groups.mjs <client-version-directory> [--game-version <version>]
 */
const args = process.argv.slice(2);
const optIndex = args.indexOf("--game-version");
const version = optIndex >= 0 ? args[optIndex + 1] : CURRENT_VERSION;
const clientRoot = args.find((arg, i) => !arg.startsWith("--") && (optIndex < 0 || i !== optIndex + 1));
if (!clientRoot) throw new Error("Usage: node scripts/build-catalog-groups.mjs <client-version-directory> [--game-version <version>]");
const client = loadClient(clientRoot);
const { categorizeCatalog } = itemClassesFor(version);
const catalogFile = path.join(versionDataDir(version), "item-catalog.json");
const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
const unclassified = categorizeCatalog(catalog, client);
if (unclassified.length) console.warn("客户端表里没有、或者类别还没有登记分类，放在「其他物品」：" + unclassified.join(", "));
await writeCatalogWithShareData(catalogFile, catalog, version);
const paths = new Set(catalog.items.map((item) => item.categoryPath.join("/")));
console.log("[" + version + "] 已按客户端表给 " + catalog.items.length + " 件物品定分类（" + paths.size + " 个分类路径），并同步分享码槽位和分类序号");
