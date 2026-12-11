import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 按游戏大版本读取数据目录（data/versions/<version>/）下的输入数据：
 * - item-list.json：物品列表。收哪些物品和传奇、传奇挂在哪件基底上、传奇的译名，都以它为准；
 * - item-details.json：每件物品的堆叠上限和图标；
 * - item-category-reference.json：参考数据，由物品列表和客户端表生成（lib/category-reference.mjs），
 *   每件物品带着定分类要用的客户端记录。
 */
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const dataRoot = () => (fs.existsSync(path.join(process.cwd(), "data/versions.json")) ? process.cwd() : repoRoot);
export const VERSIONS_CONFIG = JSON.parse(fs.readFileSync(path.join(repoRoot, "data/versions.json"), "utf8"));
export const CURRENT_VERSION = VERSIONS_CONFIG.current;
export const SUPPORTED_VERSIONS = Object.keys(VERSIONS_CONFIG.versions);

export const versionDataDir = (version = CURRENT_VERSION) => path.join(dataRoot(), "data/versions", version);
export const versionNeversinkDir = (version = CURRENT_VERSION) => path.join(dataRoot(), "vendor/neversink", version);

export function loadVersionData(version = CURRENT_VERSION) {
  const dir = versionDataDir(version);
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  return {
    version,
    dir,
    ITEM_LIST: read("item-list.json"),
    ITEM_DETAILS: read("item-details.json"),
    CATEGORY_REFERENCE: read("item-category-reference.json"),
  };
}
