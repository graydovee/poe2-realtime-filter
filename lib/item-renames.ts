/** 单次游戏补丁中的物品基底改名记录（按补丁时间顺序追加）。 */
export type BaseTypeRenameStep = {
  from: string;
  to: string;
  since: string;
};

/** 单个游戏大版本目录下的改名演进日志文件结构。 */
export type ItemRenamesFile = {
  baseTypes: BaseTypeRenameStep[];
};

export type ResolvedBaseTypeRenames = {
  /** 现行基底英文名（小写）→ 按最近到最早排序的非现行曾用名列表（原始大小写）。 */
  historyByCurrent: Map<string, string[]>;
  /** 已失效的旧基底英文名（原始大小写）→ 当前正式基底英文名（不含被新物品复用的现行名）。 */
  deprecatedToCurrent: Record<string, string>;
  /** Replay 结束后的最终目标名中，未出现在当前目录有效集合里的条目（用于数据校验）。 */
  unresolvedTargets: string[];
};

/**
 * 按时间顺序 replay 改名记录，并与当前目录有效基底集合交叉过滤：
 * - 连续多次改名（A → B → C）自动折叠为 C 的有序历史 [B, A]（索引越小越近）；
 * - 回滚改名（A → B → A）自动剔除目标自身，天然无环；
 * - 多旧名合并（A1 → B, A2 → B）自动归并去重；
 * - 若历史旧名被当前目录里的另一件新物品复用，跳过将其标为失效名或别名，避免误拦与误抢行情。
 */
export function resolveBaseTypeRenames(
  steps: readonly BaseTypeRenameStep[],
  activeNames: ReadonlySet<string>,
): ResolvedBaseTypeRenames {
  const lineage = new Map<string, { current: string; history: string[] }>();

  for (const step of steps) {
    const from = step.from.trim();
    const to = step.to.trim();
    const fromKey = from.toLowerCase();
    const toKey = to.toLowerCase();
    if (!fromKey || !toKey || fromKey === toKey) continue;

    const prior = lineage.get(fromKey);
    lineage.delete(fromKey);
    const carried = [from, ...(prior ? prior.history : [])];

    const existing = lineage.get(toKey);
    const merged: string[] = [];
    const seen = new Set<string>([toKey]);
    for (const candidate of [...carried, ...(existing ? existing.history : [])]) {
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(candidate);
    }
    lineage.set(toKey, { current: to, history: merged });
  }

  const historyByCurrent = new Map<string, string[]>();
  const deprecatedToCurrent: Record<string, string> = {};
  const unresolvedTargets: string[] = [];

  for (const [toKey, { current, history }] of lineage) {
    if (!activeNames.has(toKey)) {
      unresolvedTargets.push(current);
      continue;
    }
    const inactiveHistory = history.filter((oldName) => !activeNames.has(oldName.toLowerCase()));
    if (!inactiveHistory.length) continue;
    historyByCurrent.set(toKey, inactiveHistory);
    for (const oldName of inactiveHistory) {
      deprecatedToCurrent[oldName] = current;
    }
  }

  return { historyByCurrent, deprecatedToCurrent, unresolvedTargets };
}
