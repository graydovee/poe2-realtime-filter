import type { ItemDefinition, RuleTarget } from "./types";

/** 规则目标集合运算所需的最小目录视图（兼容 CatalogBundle 与单元测试夹具）。 */
export type RuleTargetCatalog = {
  pickerItems: readonly ItemDefinition[];
  filterItemsById: ReadonlyMap<string, ItemDefinition>;
  pickerIdsByCategoryPath?: ReadonlyMap<string, readonly string[]>;
  validCategoryPaths?: ReadonlySet<string>;
};

export type CategoryChipSummary = {
  path: string[];
  key: string;
  excludedIds: string[];
  excludedCount: number;
};

export type RuleTargetSummary = {
  categories: CategoryChipSummary[];
  extraItemIds: string[];
  totalCount: number;
};

const pathKey = (path: readonly string[]) => path.join("/");

const isAncestorOrSame = (ancestor: readonly string[], descendant: readonly string[]) =>
  ancestor.length <= descendant.length && ancestor.every((segment, index) => descendant[index] === segment);

const comparePaths = (a: readonly string[], b: readonly string[]) => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
};

type CategoryIndex = {
  byPath: ReadonlyMap<string, readonly string[]>;
  validPaths: ReadonlySet<string>;
  /** 按深度从深到浅排列的节点，便于自底向上折叠。 */
  bottomUpPaths: string[][];
  childrenByPath: Map<string, string[][]>;
};

const INDEX_CACHE = new WeakMap<readonly ItemDefinition[], CategoryIndex>();

function getCategoryIndex(catalog: RuleTargetCatalog): CategoryIndex {
  const cached = INDEX_CACHE.get(catalog.pickerItems);
  if (cached) return cached;

  const byPath = new Map<string, string[]>();
  const pathList = new Map<string, string[]>();
  const childrenByPath = new Map<string, Map<string, string[]>>();

  for (const item of catalog.pickerItems) {
    const full = item.categoryPath;
    for (let depth = 1; depth <= full.length; depth += 1) {
      const prefix = full.slice(0, depth);
      const key = pathKey(prefix);
      let list = byPath.get(key);
      if (!list) {
        list = [];
        byPath.set(key, list);
        pathList.set(key, prefix);
      }
      list.push(item.id);
      if (depth > 1) {
        const parentKey = pathKey(full.slice(0, depth - 1));
        let children = childrenByPath.get(parentKey);
        if (!children) {
          children = new Map();
          childrenByPath.set(parentKey, children);
        }
        if (!children.has(key)) children.set(key, prefix);
      }
    }
  }

  const bottomUpPaths = [...pathList.values()].sort(
    (a, b) => b.length - a.length || comparePaths(a, b),
  );
  const childrenMap = new Map<string, string[][]>();
  for (const [parent, kids] of childrenByPath) {
    childrenMap.set(parent, [...kids.values()].sort(comparePaths));
  }

  const index: CategoryIndex = {
    byPath: catalog.pickerIdsByCategoryPath ?? byPath,
    validPaths: catalog.validCategoryPaths ?? new Set(byPath.keys()),
    bottomUpPaths,
    childrenByPath: childrenMap,
  };
  INDEX_CACHE.set(catalog.pickerItems, index);
  return index;
}

/** 构造可供 CatalogBundle 复用的分类路径索引。 */
export function buildCategoryPathIndex(pickerItems: readonly ItemDefinition[]) {
  const byPath = new Map<string, string[]>();
  for (const item of pickerItems) {
    const full = item.categoryPath;
    for (let depth = 1; depth <= full.length; depth += 1) {
      const key = pathKey(full.slice(0, depth));
      let list = byPath.get(key);
      if (!list) {
        list = [];
        byPath.set(key, list);
      }
      list.push(item.id);
    }
  }
  return {
    pickerIdsByCategoryPath: byPath as ReadonlyMap<string, readonly string[]>,
    validCategoryPaths: new Set(byPath.keys()) as ReadonlySet<string>,
  };
}

/**
 * 解析规则当前生效的全部物品 ID：`(⋃ categoryPaths ∪ itemIds) \ excludedItemIds`。
 * 返回去重后的稳定列表（按整选分类顺序 + 散选顺序）。
 */
export function resolveRuleItemIds(
  target: Pick<RuleTarget, "itemIds" | "categoryPaths" | "excludedItemIds">,
  catalog: RuleTargetCatalog,
): string[] {
  const categoryPaths = target.categoryPaths;
  const excluded = target.excludedItemIds;
  if (!categoryPaths?.length) {
    return target.itemIds ?? [];
  }
  const index = getCategoryIndex(catalog);
  const excludedSet = excluded?.length ? new Set(excluded) : undefined;
  const seen = new Set<string>();
  const out: string[] = [];

  for (const path of categoryPaths) {
    const members = index.byPath.get(pathKey(path));
    if (!members) continue;
    for (const id of members) {
      if (excludedSet?.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of target.itemIds) {
    if (excludedSet?.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 规则是否选中了至少一件物品（O(1) 短路，不分配完整数组）。 */
export function hasRuleItems(
  target: Pick<RuleTarget, "itemIds" | "categoryPaths" | "excludedItemIds">,
  catalog: RuleTargetCatalog,
): boolean {
  const categoryPaths = target.categoryPaths;
  const itemIds = target.itemIds ?? [];
  if (!categoryPaths?.length) return itemIds.length > 0;
  const excluded = target.excludedItemIds;
  const excludedSet = excluded?.length ? new Set(excluded) : undefined;
  const index = getCategoryIndex(catalog);
  for (const path of categoryPaths) {
    const members = index.byPath.get(pathKey(path));
    if (!members) continue;
    if (!excludedSet) {
      if (members.length > 0) return true;
    } else {
      for (const id of members) {
        if (!excludedSet.has(id)) return true;
      }
    }
  }
  for (const id of itemIds) {
    if (!excludedSet?.has(id)) return true;
  }
  return false;
}

/** 判断某物品是否落在任一整选分类路径下。 */
function isCoveredByCategories(
  itemId: string,
  categoryPaths: readonly (readonly string[])[],
  catalog: RuleTargetCatalog,
): boolean {
  if (!categoryPaths.length) return false;
  const item = catalog.filterItemsById.get(itemId);
  if (!item) return false;
  return categoryPaths.some((path) => isAncestorOrSame(path, item.categoryPath));
}

function dedupeAndCollapsePaths(
  paths: readonly (readonly string[])[],
  index: CategoryIndex,
): string[][] {
  // 去掉无效路径与被祖先覆盖的子路径。
  const unique = new Map<string, string[]>();
  for (const path of paths) {
    if (!Array.isArray(path) || !path.length) continue;
    const key = pathKey(path);
    if (!index.validPaths.has(key)) continue;
    unique.set(key, [...path]);
  }
  const minimal = [...unique.values()]
    .sort((a, b) => a.length - b.length || comparePaths(a, b))
    .filter((path, idx, arr) => !arr.slice(0, idx).some((anc) => isAncestorOrSame(anc, path)));

  // 自底向上：若父分类的所有子分类均已整选，折叠为父分类。
  const selectedKeys = new Set(minimal.map(pathKey));
  for (const path of index.bottomUpPaths) {
    const key = pathKey(path);
    if (selectedKeys.has(key)) continue;
    const children = index.childrenByPath.get(key);
    if (!children?.length) continue;
    if (children.every((child) => selectedKeys.has(pathKey(child)))) {
      for (const child of children) selectedKeys.delete(pathKey(child));
      selectedKeys.add(key);
    }
  }

  return [...selectedKeys]
    .map((key) => key.split("/"))
    .sort(comparePaths);
}

function compactSelection(
  base: RuleTarget,
  categoryPaths: string[][],
  itemIds: string[],
  excludedItemIds: string[],
): RuleTarget {
  const next: RuleTarget = { ...base, itemIds };
  if (categoryPaths.length) next.categoryPaths = categoryPaths;
  else delete next.categoryPaths;
  if (excludedItemIds.length) next.excludedItemIds = excludedItemIds;
  else delete next.excludedItemIds;
  return next;
}

/** 用路径 key Set 做 O(depth) 的分类覆盖判断，避免线性遍历整选分类列表。 */
function isCoveredByKeySet(
  itemId: string,
  coveredKeys: ReadonlySet<string>,
  catalog: RuleTargetCatalog,
): boolean {
  if (coveredKeys.size === 0) return false;
  const item = catalog.filterItemsById.get(itemId);
  if (!item) return false;
  const full = item.categoryPath;
  let prefix = "";
  for (let depth = 0; depth < full.length; depth += 1) {
    prefix = depth === 0 ? full[0] : `${prefix}/${full[depth]}`;
    if (coveredKeys.has(prefix)) return true;
  }
  return false;
}

function isPathCoveredByKeySet(path: readonly string[], coveredKeys: ReadonlySet<string>): boolean {
  if (coveredKeys.size === 0) return false;
  let prefix = "";
  for (let depth = 0; depth < path.length; depth += 1) {
    prefix = depth === 0 ? path[0] : `${prefix}/${path[depth]}`;
    if (coveredKeys.has(prefix)) return true;
  }
  return false;
}

/**
 * 规范化规则目标的物品选择：
 * 1. 合并整选分类（去重、去冗余子路径、父子折叠）。
 * 2. 散选 itemIds 剔除已被整选分类覆盖的项；excludedItemIds 仅保留在整选分类内的项。
 * 3. 当某分类的所有成员均已被选中且无排除项（或旧方案命中补丁新增前全集）时，自动折叠为整选分类。
 * 4. 若某整选分类的所有成员均被排除，自动移除该分类。
 */
export function normalizeRuleTargetSelection(
  target: RuleTarget,
  catalog: RuleTargetCatalog,
  options?: {
    /** 将已覆盖整类所有当前物品的散选自动折叠为 categoryPaths。 */
    collapseFullCategories?: boolean;
    /** 针对无 categoryPaths 的历史规则，剔除这些小补丁新增物品后若恰好为旧全集则升级为整选分类。 */
    patchAdditions?: readonly string[];
  },
): RuleTarget {
  const index = getCategoryIndex(catalog);
  const hadExplicitCategories = target.categoryPaths !== undefined || target.excludedItemIds !== undefined;

  let categories = dedupeAndCollapsePaths(target.categoryPaths ?? [], index);
  const categoryKeys = new Set(categories.map(pathKey));
  const rawItemSet = new Set(target.itemIds);
  const rawExcluded = new Set<string>();
  for (const id of target.excludedItemIds ?? []) {
    if (rawItemSet.has(id)) {
      // 同时在散选和排除中出现时，视作重新选中（从两边同时移除，由分类覆盖）。
      rawItemSet.delete(id);
      continue;
    }
    if (isCoveredByKeySet(id, categoryKeys, catalog)) {
      rawExcluded.add(id);
    }
  }

  // 移除已被整选分类覆盖的散选项并保序去重（通过消费 rawItemSet 实现 O(1) 判重）。
  let extraItems: string[] = [];
  for (const id of target.itemIds) {
    if (!rawItemSet.delete(id)) continue;
    if (isCoveredByKeySet(id, categoryKeys, catalog)) continue;
    extraItems.push(id);
  }

  // 若启用折叠（或存在散选填满某分类的情况），自底向上把全选的分类折叠进 categoryPaths。
  const collapse = options?.collapseFullCategories ?? true;
  if (collapse && extraItems.length > 0) {
    const selectedIds = new Set<string>(extraItems);
    for (const path of categories) {
      const members = index.byPath.get(pathKey(path));
      if (!members) continue;
      for (const id of members) {
        if (!rawExcluded.has(id)) selectedIds.add(id);
      }
    }

    const additionsSet = !hadExplicitCategories && options?.patchAdditions?.length
      ? new Set(options.patchAdditions)
      : undefined;
    const newlyCovered: string[][] = [];
    const coveredKeys = new Set<string>(categoryKeys);

    for (const path of index.bottomUpPaths) {
      if (isPathCoveredByKeySet(path, coveredKeys)) continue;
      const members = index.byPath.get(pathKey(path));
      if (!members?.length) continue;

      let allSelected = true;
      let nonAddedCount = 0;
      let addedCount = 0;
      let allNonAddedSelected = true;

      for (const id of members) {
        const selected = selectedIds.has(id);
        if (!selected) allSelected = false;
        if (additionsSet?.has(id)) {
          addedCount += 1;
        } else {
          nonAddedCount += 1;
          if (!selected) allNonAddedSelected = false;
        }
        if (!allSelected && (!additionsSet || !allNonAddedSelected)) break;
      }

      if (allSelected || (additionsSet && addedCount > 0 && nonAddedCount > 0 && allNonAddedSelected)) {
        newlyCovered.push(path);
        coveredKeys.add(pathKey(path));
        for (const id of members) selectedIds.add(id);
      }
    }

    if (newlyCovered.length > 0) {
      categories = dedupeAndCollapsePaths([...categories, ...newlyCovered], index);
      const finalCategoryKeys = new Set(categories.map(pathKey));
      const newlyCoveredKeys = new Set(newlyCovered.map(pathKey));
      // 折叠后清理已落入整选分类的散选项与被重新覆写的排除项。
      extraItems = extraItems.filter((id) => !isCoveredByKeySet(id, finalCategoryKeys, catalog));
      for (const id of [...rawExcluded]) {
        if (isCoveredByKeySet(id, newlyCoveredKeys, catalog)) rawExcluded.delete(id);
      }
    }
  }

  // 若某个整选分类下全部物品都被排除，去掉该分类及对应排除项。
  if (categories.length > 0 && rawExcluded.size > 0) {
    const surviving: string[][] = [];
    for (const path of categories) {
      const members = index.byPath.get(pathKey(path)) ?? [];
      if (members.length > 0 && members.every((id) => rawExcluded.has(id))) {
        for (const id of members) rawExcluded.delete(id);
      } else {
        surviving.push(path);
      }
    }
    categories = surviving;
  }

  const finalKeys = categories.length > 0 && rawExcluded.size > 0
    ? new Set(categories.map(pathKey))
    : undefined;
  const excludedList = finalKeys
    ? [...rawExcluded].filter((id) => isCoveredByKeySet(id, finalKeys, catalog))
    : [];
  return compactSelection(target, categories, extraItems, excludedList);
}

/** 切换单件物品的选中状态。 */
export function toggleTargetItem(target: RuleTarget, itemId: string, catalog: RuleTargetCatalog): RuleTarget {
  const categories = target.categoryPaths ?? [];
  const excluded = new Set(target.excludedItemIds ?? []);
  const extras = [...target.itemIds];

  if (isCoveredByCategories(itemId, categories, catalog)) {
    if (excluded.has(itemId)) excluded.delete(itemId);
    else excluded.add(itemId);
    return normalizeRuleTargetSelection(
      compactSelection(target, categories.map((p) => [...p]), extras, [...excluded]),
      catalog,
    );
  }

  const idx = extras.indexOf(itemId);
  if (idx >= 0) extras.splice(idx, 1);
  else extras.push(itemId);

  return normalizeRuleTargetSelection(
    compactSelection(target, categories.map((p) => [...p]), extras, [...excluded]),
    catalog,
  );
}

/** 勾选或取消勾选一个完整的分类节点。 */
export function toggleTargetCategory(
  target: RuleTarget,
  path: readonly string[],
  select: boolean,
  catalog: RuleTargetCatalog,
): RuleTarget {
  const index = getCategoryIndex(catalog);
  const key = pathKey(path);
  const members = index.byPath.get(key);
  if (!members?.length) return target;
  const memberSet = new Set(members);

  const categories = (target.categoryPaths ?? []).map((p) => [...p]);
  const excluded = new Set(target.excludedItemIds ?? []);
  const extras = target.itemIds.filter((id) => !memberSet.has(id));

  if (select) {
    // 移除该分类下的排除项，把路径加入整选集合。
    for (const id of members) excluded.delete(id);
    if (!categories.some((anc) => isAncestorOrSame(anc, path))) {
      categories.push([...path]);
    }
    return normalizeRuleTargetSelection(
      compactSelection(target, categories, extras, [...excluded]),
      catalog,
    );
  }

  // 取消选择该分类：
  // 1) 移除该路径自身及其所有子路径；
  // 2) 若存在更粗粒度的祖先整选路径，则把该分类下所有物品记入 excluded（或拆成兄弟分类，由最简策略处理）。
  const hasStrictAncestor = categories.some(
    (anc) => anc.length < path.length && isAncestorOrSame(anc, path),
  );
  if (hasStrictAncestor) {
    // 将包含 path 的祖先路径展开为不包含 path 的兄弟路径，避免在 excludedItemIds 里塞入上百项。
    const expanded: string[][] = [];
    const splitWithout = (anc: readonly string[], targetPath: readonly string[]) => {
      if (anc.length === targetPath.length) return;
      const kids = index.childrenByPath.get(pathKey(anc)) ?? [];
      for (const kid of kids) {
        if (isAncestorOrSame(kid, targetPath)) splitWithout(kid, targetPath);
        else expanded.push(kid);
      }
    };
    const nextCategories: string[][] = [];
    for (const anc of categories) {
      if (anc.length < path.length && isAncestorOrSame(anc, path)) {
        splitWithout(anc, path);
      } else if (!isAncestorOrSame(path, anc)) {
        nextCategories.push(anc);
      }
    }
    for (const id of members) excluded.delete(id);
    return normalizeRuleTargetSelection(
      compactSelection(target, [...nextCategories, ...expanded], extras, [...excluded]),
      catalog,
    );
  }

  const nextCategories = categories.filter((c) => !isAncestorOrSame(path, c));
  for (const id of members) excluded.delete(id);
  return normalizeRuleTargetSelection(
    compactSelection(target, nextCategories, extras, [...excluded]),
    catalog,
  );
}

/** 批量加入或移除一组任意物品（如「全选可堆叠物品」），并自动折叠完整覆盖的分类。 */
export function applyTargetItemsDelta(
  target: RuleTarget,
  ids: readonly string[],
  add: boolean,
  catalog: RuleTargetCatalog,
): RuleTarget {
  const categories = (target.categoryPaths ?? []).map((p) => [...p]);
  const excluded = new Set(target.excludedItemIds ?? []);
  const extras = new Set(target.itemIds);

  for (const id of ids) {
    const covered = isCoveredByCategories(id, categories, catalog);
    if (add) {
      if (covered) excluded.delete(id);
      else extras.add(id);
    } else {
      if (covered) excluded.add(id);
      else extras.delete(id);
    }
  }

  return normalizeRuleTargetSelection(
    compactSelection(target, categories, [...extras], [...excluded]),
    catalog,
  );
}

/** 移除一条整选分类标签。 */
export function removeTargetCategory(target: RuleTarget, path: readonly string[], catalog: RuleTargetCatalog): RuleTarget {
  return toggleTargetCategory(target, path, false, catalog);
}

/** 清空规则的全部物品选择（整选分类、散选物品与排除项）。 */
export function clearTargetSelection(target: RuleTarget): RuleTarget {
  return compactSelection(target, [], [], []);
}

/** 汇总规则目标用于「物品条件」卡片的标签展示：先列整选分类（含各自排除数），再列散选物品。 */
export function summarizeRuleTarget(target: RuleTarget, catalog: RuleTargetCatalog): RuleTargetSummary {
  const index = getCategoryIndex(catalog);
  const excludedSet = new Set(target.excludedItemIds ?? []);
  const categories: CategoryChipSummary[] = [];

  for (const path of target.categoryPaths ?? []) {
    const key = pathKey(path);
    const members = index.byPath.get(key) ?? [];
    const excludedIds = members.filter((id) => excludedSet.has(id));
    categories.push({
      path,
      key,
      excludedIds,
      excludedCount: excludedIds.length,
    });
  }

  const extraItemIds = target.itemIds.filter((id) => !excludedSet.has(id));
  const totalCount = resolveRuleItemIds(target, catalog).length;
  return { categories, extraItemIds, totalCount };
}
