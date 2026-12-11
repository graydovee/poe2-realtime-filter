import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { CURRENT_VERSION, versionDataDir } from "./item-data.mjs";

let cachedModule;
async function loadCatalogViewModule() {
  if (cachedModule) return cachedModule;
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL("../../lib/catalog-view.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2021",
  });
  cachedModule = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);
  return cachedModule;
}

async function catalogShareInputs(catalog, version = CURRENT_VERSION) {
  const { deriveCatalogView, allocateShareGroups, allocateShareTree, projectShareCatalog, CLASS_ITEMS_BY_VERSION } = await loadCatalogViewModule();
  const dir = versionDataDir(version);
  const metadata = JSON.parse(fs.readFileSync(path.join(dir, "item-drop-metadata.json"), "utf8"));
  const categoryTree = JSON.parse(fs.readFileSync(path.join(dir, "item-categories.json"), "utf8"));
  const classItems = CLASS_ITEMS_BY_VERSION[version];
  return { view: deriveCatalogView(catalog.items, metadata, categoryTree, classItems), allocateShareGroups, allocateShareTree, projectShareCatalog };
}

/**
 * 按选择器里的条目分配分享码的槽位和分类路径序号，写回目录文件。
 * 条目用磁盘上掉落数据里的物品类别编号来分普通基底和传奇，掉落数据有改动时先写它。
 */
export async function writeCatalogWithShareData(file, catalog, version = CURRENT_VERSION) {
  const { view, allocateShareGroups, allocateShareTree } = await catalogShareInputs(catalog, version);
  const shareGroups = allocateShareGroups(catalog.shareGroups, view);
  const shareTree = allocateShareTree(catalog.shareTree, catalog.shareGroups, view);
  fs.writeFileSync(file, JSON.stringify({ ...catalog, shareGroups, shareTree }, null, 2) + "\n");
  Object.assign(catalog, { shareGroups, shareTree });
}

export async function validateCatalogShareData(catalog, version = CURRENT_VERSION) {
  const { view, projectShareCatalog } = await catalogShareInputs(catalog, version);
  return projectShareCatalog(catalog.shareGroups, view, catalog.shareTree);
}

/** 选择器里的条目所在的分类路径；整类条目记它代表的那一个分类。 */
export async function catalogPickerPaths(catalog, version = CURRENT_VERSION) {
  const { view } = await catalogShareInputs(catalog, version);
  return new Set(view.pickerItems.map((item) => item.categoryPath.join("/").replace(/\/class-selection$/, "")));
}
