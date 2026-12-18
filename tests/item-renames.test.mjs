import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_PROFILE, cleanup, data, itemRenames, normalizeProfile, searchCatalog, validateProfile } from "./helpers.mjs";

test.after(cleanup);

test("resolveBaseTypeRenames 支持单次改名、多次链式改名、回滚改名、合并与旧名复用", () => {
  // 1. 多次链式改名 A → B → C → D：历史按最近到最早排序 [C, B, A]
  const chained = itemRenames.resolveBaseTypeRenames(
    [
      { from: "Alpha Orb", to: "Beta Orb", since: "1.0.0c" },
      { from: "Beta Orb", to: "Gamma Orb", since: "1.0.0e" },
      { from: "Gamma Orb", to: "Delta Orb", since: "1.0.1" },
    ],
    new Set(["delta orb"]),
  );
  assert.deepEqual(chained.historyByCurrent.get("delta orb"), ["Gamma Orb", "Beta Orb", "Alpha Orb"]);
  assert.deepEqual(chained.deprecatedToCurrent, {
    "Gamma Orb": "Delta Orb",
    "Beta Orb": "Delta Orb",
    "Alpha Orb": "Delta Orb",
  });
  assert.deepEqual(chained.unresolvedTargets, []);

  // 2. 回滚改名 A → B → A：天然无环，A 恢复为现行名，B 成为历史旧名
  const reverted = itemRenames.resolveBaseTypeRenames(
    [
      { from: "Alpha Orb", to: "Beta Orb", since: "1.0.0c" },
      { from: "Beta Orb", to: "Alpha Orb", since: "1.0.0d" },
    ],
    new Set(["alpha orb"]),
  );
  assert.deepEqual(reverted.historyByCurrent.get("alpha orb"), ["Beta Orb"]);
  assert.deepEqual(reverted.deprecatedToCurrent, { "Beta Orb": "Alpha Orb" });
  assert.deepEqual(reverted.unresolvedTargets, []);

  // 3. 旧名被全新物品复用（A → B 后，新物品也叫 A）：不把 A 列入失效基底，也不挂到 B 的历史别名上
  const reused = itemRenames.resolveBaseTypeRenames(
    [
      { from: "Old Copper", to: "Sanguar Resin", since: "1.0.0c" },
      { from: "Sanguar Resin", to: "Blood Resin", since: "1.0.1" },
    ],
    new Set(["old copper", "blood resin"]),
  );
  assert.deepEqual(reused.historyByCurrent.get("blood resin"), ["Sanguar Resin"]);
  assert.deepEqual(reused.deprecatedToCurrent, { "Sanguar Resin": "Blood Resin" });

  // 4. 多旧名合并到同一现名
  const merged = itemRenames.resolveBaseTypeRenames(
    [
      { from: "Shard One", to: "Unified Shard", since: "1.0.0c" },
      { from: "Shard Two", to: "Unified Shard", since: "1.0.0d" },
    ],
    new Set(["unified shard"]),
  );
  assert.deepEqual(merged.historyByCurrent.get("unified shard"), ["Shard Two", "Shard One"]);

  // 5. 最终目标名不在当前目录时通过 unresolvedTargets 暴露给校验
  const missing = itemRenames.resolveBaseTypeRenames(
    [{ from: "Ghost Old", to: "Ghost New", since: "1.0.0c" }],
    new Set(["divine orb"]),
  );
  assert.deepEqual(missing.unresolvedTargets, ["Ghost New"]);
  assert.equal(missing.historyByCurrent.size, 0);
});

test("1.0.0 改名通货自动具备历史行情别名、旧名搜索与旧方案/分享码 ID 无损迁移", () => {
  const resin = data.FILTER_ITEMS_BY_ID.get("sanguar-resin");
  const thread = data.FILTER_ITEMS_BY_ID.get("sanguar-thread");
  const oil = data.FILTER_ITEMS_BY_ID.get("sanguar-oil");
  assert.ok(resin && thread && oil);
  assert.deepEqual(resin.marketAliases, ["Crimson Copper"]);
  assert.deepEqual(thread.marketAliases, ["Crimson Leather"]);
  assert.deepEqual(oil.marketAliases, ["Crimson Silver"]);
  assert.equal(data.LEGACY_ITEM_ALIASES.get("crimson-copper"), "sanguar-resin");
  assert.equal(data.LEGACY_ITEM_ALIASES.get("crimson-leather"), "sanguar-thread");
  assert.equal(data.LEGACY_ITEM_ALIASES.get("crimson-silver"), "sanguar-oil");

  // 搜索旧英文名可命中现行物品
  assert.ok(searchCatalog(data.PICKER_ITEMS, "Crimson Copper").some((item) => item.id === "sanguar-resin"));
  assert.ok(searchCatalog(data.PICKER_ITEMS, "Crimson Leather").some((item) => item.id === "sanguar-thread"));
  assert.ok(searchCatalog(data.PICKER_ITEMS, "Crimson Silver").some((item) => item.id === "sanguar-oil"));

  // 旧方案中含旧 ID（及新旧混用）时，读取后自动迁移为现行 ID 并去重
  const migrated = validateProfile(normalizeProfile({
    ...DEFAULT_PROFILE,
    gameVersion: "1.0.0",
    league: "Conquerors of Wraeclast",
    skippedItemIds: ["crimson-silver", "sanguar-oil"],
    rules: [{
      id: "conquerors",
      name: "征服者通货",
      enabled: true,
      hidden: false,
      baselineEffectItemId: "crimson-copper",
      target: { itemIds: ["crimson-copper", "sanguar-resin", "crimson-leather"] },
      effects: {},
    }],
  }));
  assert.deepEqual(migrated.rules[0].target.itemIds, ["sanguar-resin", "sanguar-thread"]);
  assert.equal(migrated.rules[0].baselineEffectItemId, "sanguar-resin");
  assert.deepEqual(migrated.skippedItemIds, ["sanguar-oil"]);

  // 分享码目录中旧槽位解码为现行 ID，且不计入 activeSlots
  const share = data.shareCatalog("1.0.0");
  assert.equal(share.current["crimson-copper"], undefined);
  assert.ok(share.current["sanguar-resin"]);
  const [groupId] = share.current["sanguar-resin"];
  const group = share.groups[groupId];
  assert.equal(group.slots[6], "sanguar-resin");
  assert.equal(group.slots[8], "sanguar-thread");
  assert.equal(group.slots[9], "sanguar-oil");
  assert.ok(!group.activeSlots.includes(6));
  assert.ok(!group.activeSlots.includes(8));
  assert.ok(!group.activeSlots.includes(9));
});
