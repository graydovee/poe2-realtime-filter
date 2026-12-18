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
  const renamesPath = path.join(dir, "item-renames.json");
  const renames = fs.existsSync(renamesPath) ? JSON.parse(fs.readFileSync(renamesPath, "utf8")) : { baseTypes: [] };
  const classItems = CLASS_ITEMS_BY_VERSION[version];
  return { view: deriveCatalogView(catalog.items, metadata, categoryTree, classItems, renames.baseTypes ?? []), allocateShareGroups, allocateShareTree, projectShareCatalog };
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

/** 校验版本目录下的 item-renames.json：记录字段完整，且 replay 后的最终目标名均存在于当前物品目录。 */
export async function validateItemRenames(catalog, version = CURRENT_VERSION) {
  const dir = versionDataDir(version);
  const renamesPath = path.join(dir, "item-renames.json");
  if (!fs.existsSync(renamesPath)) throw new Error("缺少 item-renames.json");
  const raw = JSON.parse(fs.readFileSync(renamesPath, "utf8"));
  if (!Array.isArray(raw?.baseTypes)) throw new Error("item-renames.json 缺少 baseTypes 数组");
  for (let i = 0; i < raw.baseTypes.length; i += 1) {
    const step = raw.baseTypes[i];
    if (typeof step?.from !== "string" || !step.from.trim() || typeof step?.to !== "string" || !step.to.trim() || typeof step?.since !== "string" || !step.since.trim()) {
      throw new Error(`item-renames.json baseTypes[${i}] 缺少有效的 from / to / since 字段`);
    }
    if (step.from.trim().toLowerCase() === step.to.trim().toLowerCase()) {
      throw new Error(`item-renames.json baseTypes[${i}] 的 from 与 to 相同：${step.from}`);
    }
  }
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL("../../lib/item-renames.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2021",
  });
  const { resolveBaseTypeRenames } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);
  const activeNames = new Set((catalog.items || []).filter((item) => !item.matcher?.class && item.matcher?.baseType).map((item) => item.matcher.baseType.toLowerCase()));
  const resolved = resolveBaseTypeRenames(raw.baseTypes, activeNames);
  if (resolved.unresolvedTargets.length) {
    throw new Error("item-renames.json 里的最终目标基底在当前目录中找不到：" + resolved.unresolvedTargets.join(", "));
  }
}

/** 选择器里的条目所在的分类路径；整类条目记它代表的那一个分类。 */
export async function catalogPickerPaths(catalog, version = CURRENT_VERSION) {
  const { view } = await catalogShareInputs(catalog, version);
  return new Set(view.pickerItems.map((item) => item.categoryPath.join("/").replace(/\/class-selection$/, "")));
}
