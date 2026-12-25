import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { blockFor, cleanup, data, DEFAULT_PROFILE, engine, makeRule, pricing, ruleBlocks, ruleTarget, snapshot, validateProfile, withPrice } from "./helpers.mjs";

test.after(cleanup);

const { generateFilter } = engine;
const build = (rules, skippedItemIds = []) => validateProfile({ ...DEFAULT_PROFILE, rules, skippedItemIds });
const itemRule = (id, itemIds, overrides = {}) => makeRule({ id, name: id, target: { itemIds }, ...overrides });
const unpricedWarning = (generated) => generated.safetyReport.warnings.find((warning) => warning.includes("没有可靠当日价格"));
/** 行情里给几件传奇带上报价（单位神圣石）。 */
const withUniques = (market, prices) => ({ ...market, prices: { ...market.prices, ...prices } });
const uniquePrice = (id, amount) => ({ ...withPrice(snapshot, id, amount).prices[id], source: "poe.ninja PoE2 uniques" });

test("历史方案里按件拆分的传奇条目读取时归并到对应基底条目并去重", () => {
  const profile = build(
    [itemRule("uniques", ["unique:diamond:megalomaniac", "unique:diamond:from-nothing", "unique:runic-fork", "class-waystones"])],
    ["unique:silk-robe:temporalis", "unique:silk-robe:cloak-of-flame", "exalted-orb"],
  );
  assert.deepEqual(profile.rules[0].target.categoryPaths, [["endgame", "waystones"]]);
  assert.deepEqual(profile.rules[0].target.itemIds, ["unique:diamond", "unique:runic-fork"]);
  assert.deepEqual(
    [...ruleTarget.resolveRuleItemIds(profile.rules[0].target, data.getCatalog())].sort(),
    ["unique:diamond", "unique:runic-fork", ...data.CLASS_MATCH_BY_ID.get("class-waystones").members.map((item) => item.id)].sort(),
  );
  assert.deepEqual(profile.skippedItemIds, ["unique:silk-robe", "exalted-orb"]);
  // 再读一次结果不变。
  assert.deepEqual(validateProfile(profile), profile);
});

test("历史按件拆分的传奇槽位和改名物品槽位解码时映射到现行条目，不在整选范围里", () => {
  const catalog = JSON.parse(readFileSync("data/versions/1.0.0/item-catalog.json", "utf8"));
  const share = data.shareCatalog();
  let aliasSlots = 0;
  for (const [legacyId, canonicalId] of data.LEGACY_ITEM_ALIASES) {
    assert.equal(share.current[legacyId], undefined, legacyId);
    const [canonicalGroup, canonicalSlot] = share.current[canonicalId];
    assert.ok(share.groups[canonicalGroup].activeSlots.includes(canonicalSlot), canonicalId + " 应参与整选");
    for (const [groupId, entry] of Object.entries(catalog.shareGroups)) {
      for (const [itemId, slot] of Object.entries(entry.slots)) {
        if (itemId !== legacyId) continue;
        aliasSlots += 1;
        const group = Number(groupId);
        assert.equal(share.groups[group].slots[slot], canonicalId);
        assert.ok(!share.groups[group].activeSlots.includes(slot), legacyId + " 不该参与整选");
      }
    }
  }
  assert.ok(aliasSlots >= data.LEGACY_ITEM_ALIASES.size);
});

test("带报价的传奇按价格档命中，统一按基底精确匹配", () => {
  const market = withUniques(snapshot, {
    "unique:runic-fork": uniquePrice("unique:runic-fork", 2),
    "unique:silk-robe": uniquePrice("unique:silk-robe", 3485),
    "unique:gold-ring": uniquePrice("unique:gold-ring", 0.5),
  });
  const plain = generateFilter({ ...DEFAULT_PROFILE, skippedItemIds: [] }, snapshot);
  const generated = generateFilter({ ...DEFAULT_PROFILE, skippedItemIds: [] }, market);
  const silkRobe = blockFor(generated.filterFile, "/ Cloak of Flame / Temporalis");
  assert.match(silkRobe, /^Show # poe2-filter rule: default-divine \/ Cloak of Flame \/ Temporalis\n\tBaseType == "Silk Robe"\n\tRarity Unique\n/);
  const runelord = data.FILTER_ITEMS_BY_ID.get("unique:runic-fork");
  assert.equal(runelord.name, "Runeseeker's Call");
  assert.match(blockFor(generated.filterFile, "rule: default-divine / " + runelord.name), /^Show # poe2-filter rule: default-divine \/ Runeseeker's Call\n\tBaseType == "Runic Fork"\n\tRarity Unique\n/);
  // 半个神圣石落在剥离石价格档。
  const goldRing = blockFor(generated.filterFile, 'BaseType == "Gold Ring"');
  assert.match(goldRing, /^Show # poe2-filter rule: default-annulment \/ .+\n\tBaseType == "Gold Ring"\n\tRarity Unique\n/);
  // 没有报价的传奇不被价格档命中。
  assert.ok(!generated.filterFile.includes('BaseType == "Diamond"'));
  // 「没有可靠当日价格」的警告只按原目录计数，没有参考价的传奇不算；未定价的统计包含它们。
  assert.equal(unpricedWarning(generated), unpricedWarning(plain));
  assert.equal(generated.safetyReport.unpricedItems, plain.safetyReport.unpricedItems - 3);
  assert.equal(plain.safetyReport.unpricedItems - data.UNIQUE_ITEMS.length, unpricedWarning(plain).split(" ")[0] - 0);
  assert.equal(generated.safetyReport.passed, true);
});

test("只填价格区间、作用于整个目录的规则也命中有报价的传奇基底", () => {
  const market = withUniques(snapshot, { "unique:silk-robe": uniquePrice("unique:silk-robe", 3485) });
  const generated = generateFilter(build([makeRule({ id: "valuable", target: { itemIds: [], itemEnabled: false, range: { min: { amount: 1, currency: "divine" } } } })]), market);
  const blocks = ruleBlocks(generated.filterFile);
  assert.ok(blocks.some((block) => block.includes("/ Cloak of Flame / Temporalis") && block.includes('BaseType == "Silk Robe"')));
  assert.ok(blocks.some((block) => block.includes("/ Divine Orb")));
  assert.ok(!blocks.some((block) => block.includes('BaseType == "Diamond"')));
});

test("同一传奇基底由先命中的规则生效，跳过时整条基底不生成自定义规则", () => {
  const generated = generateFilter(build([
    itemRule("first", ["unique:silk-robe"], { effects: { beam: "Red" } }),
    itemRule("second", ["unique:silk-robe"], { effects: { beam: "Blue" } }),
    itemRule("ring", ["unique:gold-ring"], { effects: { beam: "Green" } }),
  ], ["unique:gold-ring"]), snapshot);
  const blocks = ruleBlocks(generated.filterFile);
  const first = blocks.find((block) => block.includes("rule: first /"));
  assert.match(first, /\n\tBaseType == "Silk Robe"\n\tRarity Unique\n\tPlayEffect Red$/);
  assert.equal(blocks.find((block) => block.includes("rule: second /")), undefined);
  assert.deepEqual(generated.safetyReport.coveredRules.map((entry) => entry.ruleId), ["second"]);
  assert.ok(!generated.filterFile.includes('BaseType == "Gold Ring"'));
  assert.equal(generated.safetyReport.exclusionViolations.length, 0);
});

test("整类传奇的规则覆盖这个类别里的每一条传奇基底", () => {
  const bows = data.CLASS_MATCHES.find((entry) => entry.item.id === "unique:class-bows").members;
  assert.ok(bows.length > 1 && bows.every((item) => item.category === "unique"));
  // 逐件选中时合并成一条整类块，计数是传奇基底的数量。
  const generated = generateFilter(build([itemRule("bows", bows.map((item) => item.id))]), snapshot);
  assert.ok(generated.filterFile.includes('rule: bows / Bows\n\tClass == "Bows"\n\tRarity Unique'));
  assert.equal(generated.appliedRules[0].itemCount, bows.length);
  // 前面的整类块盖住后面的逐件规则。
  const covered = generateFilter(build([itemRule("bows", bows.map((item) => item.id)), itemRule("one", [bows[0].id])]), snapshot);
  assert.deepEqual(covered.safetyReport.coveredRules.map((entry) => entry.ruleId), ["one"]);
});

test("隐藏带报价的传奇时，高价值提醒按同基底最高报价判断且不阻断生成", () => {
  const market = withUniques(snapshot, { "unique:silk-robe": uniquePrice("unique:silk-robe", 3485) });
  const hidden = generateFilter(build([itemRule("hide", ["unique:silk-robe"], { hidden: true })]), market);
  assert.equal(hidden.safetyReport.passed, true);
  assert.deepEqual(hidden.safetyReport.hiddenHighValueItems, ["Cloak of Flame / Temporalis"]);
  const cheap = generateFilter(build([itemRule("hide", ["unique:gold-ring"], { hidden: true })]), market);
  assert.equal(cheap.safetyReport.passed, true);
  assert.deepEqual(cheap.safetyReport.hiddenHighValueItems, []);
});

test("过滤器的行情一行写明传奇报价来自的赛季", () => {
  const market = { ...snapshot, uniqueLeague: "Forbidden Rites" };
  const generated = generateFilter({ ...DEFAULT_PROFILE, skippedItemIds: [] }, market);
  assert.ok(generated.filterFile.includes("# Market: " + pricing.marketSource(market) + " @ " + market.capturedAt));
});
