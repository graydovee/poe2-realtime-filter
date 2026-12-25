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

type CategoryNode = {
  path: string[];
  key: string;
  members: readonly string[];
  directItems: string[];
  children: CategoryNode[];
};

type CategoryIndex = {
  byPath: ReadonlyMap<string, readonly string[]>;
  validPaths: ReadonlySet<string>;
  /** 按深度从深到浅排列的节点，便于自底向上迁移。 */
  bottomUpPaths: string[][];
  childrenByPath: Map<string, string[][]>;
  roots: CategoryNode[];
  prefixesByItemId: Map<string, readonly string[]>;
  pickerItemSet: Set<string>;
};

const INDEX_CACHE = new WeakMap<readonly ItemDefinition[], CategoryIndex>();

function getCategoryIndex(catalog: RuleTargetCatalog): CategoryIndex {
  const cached = INDEX_CACHE.get(catalog.pickerItems);
  if (cached) return cached;

  const byPath = new Map<string, string[]>();
  const pathList = new Map<string, string[]>();
  const childrenByPath = new Map<string, Map<string, string[]>>();
  const directItemsByPath = new Map<string, string[]>();
  const prefixesByItemId = new Map<string, string[]>();
  const pickerItemSet = new Set<string>();
  const rootPaths = new Map<string, string[]>();

  for (const item of catalog.pickerItems) {
    pickerItemSet.add(item.id);
    const full = item.categoryPath;
    if (!full.length) continue;

    const prefixes: string[] = [];
    for (let depth = 1; depth <= full.length; depth += 1) {
      const prefix = full.slice(0, depth);
      const key = pathKey(prefix);
      prefixes.push(key);
      let list = byPath.get(key);
      if (!list) {
        list = [];
        byPath.set(key, list);
        pathList.set(key, prefix);
      }
      list.push(item.id);
      if (depth === 1) {
        if (!rootPaths.has(key)) rootPaths.set(key, prefix);
      } else {
        const parentKey = pathKey(full.slice(0, depth - 1));
        let children = childrenByPath.get(parentKey);
        if (!children) {
          children = new Map();
          childrenByPath.set(parentKey, children);
        }
        if (!children.has(key)) children.set(key, prefix);
      }
    }
    prefixesByItemId.set(item.id, prefixes);

    const leafKey = prefixes[prefixes.length - 1];
    let direct = directItemsByPath.get(leafKey);
    if (!direct) {
      direct = [];
      directItemsByPath.set(leafKey, direct);
    }
    direct.push(item.id);
  }

  const bottomUpPaths = [...pathList.values()].sort(
    (a, b) => b.length - a.length || comparePaths(a, b),
  );
  const childrenMap = new Map<string, string[][]>();
  for (const [parent, kids] of childrenByPath) {
    childrenMap.set(parent, [...kids.values()].sort(comparePaths));
  }

  const resolvedByPath = catalog.pickerIdsByCategoryPath ?? byPath;
  const buildNode = (path: string[]): CategoryNode => {
    const key = pathKey(path);
    const childPaths = childrenMap.get(key) ?? [];
    return {
      path,
      key,
      members: resolvedByPath.get(key) ?? [],
      directItems: directItemsByPath.get(key) ?? [],
      children: childPaths.map(buildNode),
    };
  };
  const roots = [...rootPaths.values()].sort(comparePaths).map(buildNode);

  const index: CategoryIndex = {
    byPath: resolvedByPath,
    validPaths: catalog.validCategoryPaths ?? new Set(byPath.keys()),
    bottomUpPaths,
    childrenByPath: childrenMap,
    roots,
    prefixesByItemId,
    pickerItemSet,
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

type DpResult = {
  cost: number;
  excludedCount: number;
  usesCategory: boolean;
};

/**
 * 规范化规则目标的物品选择，基于分类树自底向上最小代价 DP 求全局最简表示：
 * 1. 先解析当前有效已选集合 `(⋃ categoryPaths \ excludedItemIds) ∪ itemIds`（非目录未知 ID 原样保留给校验层报错）。
 * 2. 对无 categoryPaths 的历史规则，若某分类剔除补丁新增物品后已全选，则自动并入补丁新增项。
 * 3. 自底向上比较「拆成子节点/散选（代价 = Σ 子节点最优代价）」与「整选分类 + 排除未选项（代价 = 1 + 未选数）」，
 *    取严格更小者；平局时优先不引入新排除项（仅单子节点父分类零新增排除时向上合并），使结果与点击顺序无关。
 */
export function normalizeRuleTargetSelection(
  target: RuleTarget,
  catalog: RuleTargetCatalog,
  options?: {
    /** 将已选集合按分类树最小代价自动折叠为 categoryPaths / itemIds / excludedItemIds。 */
    collapseFullCategories?: boolean;
    /** 针对无 categoryPaths 的历史规则，剔除这些小补丁新增物品后若恰好为旧全集则升级纳入新物品。 */
    patchAdditions?: readonly string[];
  },
): RuleTarget {
  const index = getCategoryIndex(catalog);
  const hadExplicitCategories = target.categoryPaths !== undefined || target.excludedItemIds !== undefined;
  const collapse = options?.collapseFullCategories ?? true;

  if (!collapse) {
    const categories = dedupeAndCollapsePaths(target.categoryPaths ?? [], index);
    const categoryKeys = new Set(categories.map(pathKey));
    const rawItemSet = new Set(target.itemIds);
    const rawExcluded = new Set<string>();
    for (const id of target.excludedItemIds ?? []) {
      if (rawItemSet.has(id)) {
        rawItemSet.delete(id);
        continue;
      }
      if (isCoveredByKeySet(id, categoryKeys, catalog)) {
        rawExcluded.add(id);
      }
    }
    const extraItems: string[] = [];
    for (const id of target.itemIds) {
      if (!rawItemSet.delete(id)) continue;
      if (isCoveredByKeySet(id, categoryKeys, catalog)) continue;
      extraItems.push(id);
    }
    const excludedList = categories.length > 0 && rawExcluded.size > 0
      ? [...rawExcluded].filter((id) => isCoveredByKeySet(id, categoryKeys, catalog))
      : [];
    return compactSelection(target, categories, extraItems, excludedList);
  }

  // 1. 还原当前有效已选集合（picker 内物品走集合规范化，目录外未知 ID 保序留给校验器报错）。
  const selectedIds = new Set<string>();
  const unknownItems: string[] = [];
  const seenUnknown = new Set<string>();

  for (const path of target.categoryPaths ?? []) {
    if (!Array.isArray(path) || !path.length) continue;
    const key = pathKey(path);
    const members = index.byPath.get(key);
    if (!members) continue;
    for (let i = 0; i < members.length; i += 1) {
      selectedIds.add(members[i]);
    }
  }
  for (const id of target.excludedItemIds ?? []) {
    selectedIds.delete(id);
  }
  for (const id of target.itemIds) {
    if (index.pickerItemSet.has(id)) {
      selectedIds.add(id);
    } else if (!seenUnknown.has(id)) {
      seenUnknown.add(id);
      unknownItems.push(id);
    }
  }

  // 2. 历史无 categoryPaths 规则的小补丁全集迁移：仅检查含补丁新增项的分类路径。
  if (!hadExplicitCategories && options?.patchAdditions?.length && selectedIds.size > 0) {
    const additionsSet = new Set(options.patchAdditions);
    const candidateKeys = new Set<string>();
    for (const id of additionsSet) {
      const prefixes = index.prefixesByItemId.get(id);
      if (!prefixes) continue;
      for (let i = 0; i < prefixes.length; i += 1) {
        candidateKeys.add(prefixes[i]);
      }
    }
    for (const path of index.bottomUpPaths) {
      const key = pathKey(path);
      if (!candidateKeys.has(key)) continue;
      const members = index.byPath.get(key);
      if (!members?.length) continue;
      let nonAddedCount = 0;
      let addedCount = 0;
      let allNonAddedSelected = true;
      for (let i = 0; i < members.length; i += 1) {
        const id = members[i];
        if (additionsSet.has(id)) {
          addedCount += 1;
        } else {
          nonAddedCount += 1;
          if (!selectedIds.has(id)) {
            allNonAddedSelected = false;
            break;
          }
        }
      }
      if (addedCount > 0 && nonAddedCount > 0 && allNonAddedSelected) {
        for (let i = 0; i < members.length; i += 1) {
          const id = members[i];
          if (additionsSet.has(id)) selectedIds.add(id);
        }
      }
    }
  }

  if (selectedIds.size === 0) {
    return compactSelection(target, [], unknownItems, []);
  }

  // 3. 统计各活跃分类节点下的已选数量（利用预计算前缀键，零字符串拼接）。
  const selectedCount = new Map<string, number>();
  for (const id of selectedIds) {
    const prefixes = index.prefixesByItemId.get(id);
    if (!prefixes) continue;
    for (let i = 0; i < prefixes.length; i += 1) {
      const key = prefixes[i];
      selectedCount.set(key, (selectedCount.get(key) ?? 0) + 1);
    }
  }

  // 4. 分类树自底向上最小代价 DP：代价 = |categoryPaths| + |itemIds| + |excludedItemIds|。
  const pickedKeys = new Set<string>();
  const solve = (node: CategoryNode): DpResult => {
    const sel = selectedCount.get(node.key) ?? 0;
    if (sel === 0) {
      return { cost: 0, excludedCount: 0, usesCategory: false };
    }
    let noPickCost = 0;
    let noPickExcluded = 0;
    let noPickUsesCategory = false;
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i];
      if (!selectedCount.has(child.key)) continue;
      const r = solve(child);
      noPickCost += r.cost;
      noPickExcluded += r.excludedCount;
      if (r.usesCategory) noPickUsesCategory = true;
    }
    for (let i = 0; i < node.directItems.length; i += 1) {
      if (selectedIds.has(node.directItems[i])) noPickCost += 1;
    }

    const unselected = node.members.length - sel;
    const pickCost = 1 + unselected;
    const shouldPick = pickCost < noPickCost
      || (pickCost === noPickCost && noPickUsesCategory && unselected <= noPickExcluded);

    if (shouldPick) {
      pickedKeys.add(node.key);
      return { cost: pickCost, excludedCount: unselected, usesCategory: true };
    }
    return { cost: noPickCost, excludedCount: noPickExcluded, usesCategory: noPickUsesCategory };
  };

  for (let i = 0; i < index.roots.length; i += 1) {
    const root = index.roots[i];
    if (selectedCount.has(root.key)) solve(root);
  }

  // 5. 自顶向下收集最优表示（整选分类、排除项、散选物品）。
  const categories: string[][] = [];
  const extraItems: string[] = [];
  const excludedItems: string[] = [];

  const collect = (node: CategoryNode) => {
    const sel = selectedCount.get(node.key) ?? 0;
    if (sel === 0) return;
    if (pickedKeys.has(node.key)) {
      categories.push([...node.path]);
      if (sel < node.members.length) {
        for (let i = 0; i < node.members.length; i += 1) {
          const id = node.members[i];
          if (!selectedIds.has(id)) excludedItems.push(id);
        }
      }
      return;
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i];
      if (selectedCount.has(child.key)) collect(child);
    }
    for (let i = 0; i < node.directItems.length; i += 1) {
      const id = node.directItems[i];
      if (selectedIds.has(id)) extraItems.push(id);
    }
  };

  for (let i = 0; i < index.roots.length; i += 1) {
    const root = index.roots[i];
    if (selectedCount.has(root.key)) collect(root);
  }
  for (let i = 0; i < unknownItems.length; i += 1) {
    extraItems.push(unknownItems[i]);
  }

  // 保留原 itemIds 中仍在散选列表里的顺序，新退化出来的项按目录顺序排在后面。
  let orderedExtra = extraItems;
  if (extraItems.length > 1 && target.itemIds.length > 0) {
    const extraSet = new Set(extraItems);
    const emitted = new Set<string>();
    orderedExtra = [];
    for (let i = 0; i < target.itemIds.length; i += 1) {
      const id = target.itemIds[i];
      if (extraSet.has(id) && !emitted.has(id)) {
        emitted.add(id);
        orderedExtra.push(id);
      }
    }
    for (let i = 0; i < extraItems.length; i += 1) {
      const id = extraItems[i];
      if (!emitted.has(id)) {
        emitted.add(id);
        orderedExtra.push(id);
      }
    }
  }

  return compactSelection(target, categories, orderedExtra, excludedItems);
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
