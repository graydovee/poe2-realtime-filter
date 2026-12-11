import fs from "node:fs";
import path from "node:path";
import { writeCatalogWithShareData } from "./lib/catalog-data.mjs";
import { CURRENT_VERSION, versionDataDir } from "./lib/item-data.mjs";

/**
 * 同步指定版本分享码的槽位和分类路径序号。
 *
 *   node scripts/sync-share-addresses.mjs [--game-version <version>]
 */
const args = process.argv.slice(2);
const optIndex = args.indexOf("--game-version");
const version = optIndex >= 0 ? args[optIndex + 1] : CURRENT_VERSION;
const catalogFile = path.join(versionDataDir(version), "item-catalog.json");
const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
await writeCatalogWithShareData(catalogFile, catalog, version);
console.log("[" + version + "] 已同步 " + Object.keys(catalog.shareGroups).length + " 个分享码分类及其路径序号");
