import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { blockFor, cleanup, data, DEFAULT_PROFILE, engine, makeRule, pricing, ruleBlocks, snapshot, validateProfile, withPrice } from "./helpers.mjs";

test.after(cleanup);

const { generateFilter } = engine;
const build = (rules, skippedItemIds = []) => validateProfile({ ...DEFAULT_PROFILE, rules, skippedItemIds });
const itemRule = (id, itemIds, overrides = {}) => makeRule({ id, name: id, target: { itemIds }, ...overrides });
const unpricedWarning = (generated) => generated.safetyReport.warnings.find((warning) => warning.includes("没有可靠当日价格"));
/** 行情里给几件传奇带上报价（单位神圣石）。 */
const withUniques = (market, prices) => ({ ...market, prices: { ...market.prices, ...prices } });
const uniquePrice = (id, amount) => ({ ...withPrice(snapshot, id, amount).prices[id], source: "poe.ninja PoE2 uniques" });

test("旧方案里选的按基底合并的传奇条目，读取时展开成这个基底上的全部传奇", () => {
  const diamond = data.UNIQUE_GROUPS.get("unique:diamond").map((item) => item.id);
  const silkRobe = data.UNIQUE_GROUPS.get("unique:silk-robe").map((item) => item.id);
  const profile = build([itemRule("uniques", ["unique:diamond", "unique:runic-fork", "class-waystones"])], ["unique:silk-robe", "exalted-orb"]);
  assert.deepEqual(profile.rules[0].target.itemIds, [...diamond, "unique:runic-fork", ...data.CLASS_MATCH_BY_ID.get("class-waystones").members.map((item) => item.id)]);
  assert.deepEqual(profile.skippedItemIds, [...silkRobe, "exalted-orb"]);
  // 再读一次结果不变。
  assert.deepEqual(validateProfile(profile), profile);
});

test("按基底合并的旧传奇条目的地址留给旧分享码的槽位列表，不在整选范围里", () => {
  const catalog = JSON.parse(readFileSync("data/versions/1.0.0/item-catalog.json", "utf8"));
  const share = data.shareCatalog();
  let addresses = 0;
  for (const [legacyId, members] of data.UNIQUE_GROUPS) {
    // 当前地址在选择器未展示的组里；这个分类里的旧地址照旧解析成它。
    const [hidden] = share.current[legacyId];
    assert.equal(catalog.shareGroups[hidden].path, null, legacyId);
    assert.equal(share.groups[hidden].path, null, legacyId);
    for (const [groupId, entry] of Object.entries(catalog.shareGroups)) {
      for (const [itemId, slot] of Object.entries(entry.slots)) {
        if (itemId !== legacyId) continue;
        addresses += 1;
        const group = Number(groupId);
        assert.equal(share.groups[group].slots[slot], legacyId);
        assert.ok(!share.groups[group].activeSlots.includes(slot), legacyId + " 不该参与整选");
      }
    }
    // 每件逐件传奇的当前地址在它那个分类的整选范围里。
    for (const member of members) {
      const [group, slot] = share.current[member.id];
      assert.equal(catalog.shareGroups[group].path?.join("/"), member.categoryPath.join("/"), member.id);
      assert.ok(share.groups[group].activeSlots.includes(slot), member.id);
    }
  }
  assert.ok(addresses >= data.UNIQUE_GROUPS.size);
});

test("带报价的传奇按价格档命中：单件传奇的基底按基底匹配，多件传奇的基底按传奇名和基底匹配", () => {
  const market = withUniques(snapshot, {
    "unique:runic-fork": uniquePrice("unique:runic-fork", 2),
    "unique:silk-robe:temporalis": uniquePrice("unique:silk-robe:temporalis", 3485),
    "unique:gold-ring:ventor-s-gamble": uniquePrice("unique:gold-ring:ventor-s-gamble", 0.5),
  });
  const plain = generateFilter({ ...DEFAULT_PROFILE, skippedItemIds: [] }, snapshot);
  const generated = generateFilter({ ...DEFAULT_PROFILE, skippedItemIds: [] }, market);
  const temporalis = blockFor(generated.filterFile, "/ Temporalis");
  assert.match(temporalis, /^Show # poe2-filter rule: default-divine \/ Temporalis\n\tBaseType "Temporalis Silk Robe"\n\tRarity Unique\n/);
  // 符文之叉上只有一件传奇，条目 ID 沿用基底的，按基底精确匹配。
  const runelord = data.FILTER_ITEMS_BY_ID.get("unique:runic-fork");
  assert.equal(runelord.name, "Runeseeker's Call");
  assert.match(blockFor(generated.filterFile, "rule: default-divine / " + runelord.name), /^Show # poe2-filter rule: default-divine \/ Runeseeker's Call\n\tBaseType == "Runic Fork"\n\tRarity Unique\n/);
  // 半个神圣石落在剥离石价格档。
  const ventor = blockFor(generated.filterFile, "/ Ventor's Gamble");
  assert.match(ventor, /^Show # poe2-filter rule: default-annulment \/ Ventor's Gamble\n\tBaseType "Ventor's Gamble Gold Ring"\n\tRarity Unique\n/);
  // 没有报价的传奇不被价格档命中。
  assert.ok(!generated.filterFile.includes("/ Cloak of Flame") && !generated.filterFile.includes("/ Megalomaniac"));
  // 「没有可靠当日价格」的警告只按原目录计数，没有参考价的传奇不算；未定价的统计包含它们。
  assert.equal(unpricedWarning(generated), unpricedWarning(plain));
  assert.equal(generated.safetyReport.unpricedItems, plain.safetyReport.unpricedItems - 3);
  assert.equal(plain.safetyReport.unpricedItems - data.UNIQUE_ITEMS.length, unpricedWarning(plain).split(" ")[0] - 0);
  assert.equal(generated.safetyReport.passed, true);
});

test("只填价格区间、作用于整个目录的规则也命中有报价的传奇", () => {
  const market = withUniques(snapshot, { "unique:silk-robe:temporalis": uniquePrice("unique:silk-robe:temporalis", 3485) });
  const generated = generateFilter(build([makeRule({ id: "valuable", target: { itemIds: [], itemEnabled: false, range: { min: { amount: 1, currency: "divine" } } } })]), market);
  const blocks = ruleBlocks(generated.filterFile);
  assert.ok(blocks.some((block) => block.includes("/ Temporalis") && block.includes('BaseType "Temporalis Silk Robe"')));
  assert.ok(blocks.some((block) => block.includes("/ Divine Orb")));
  assert.ok(!blocks.some((block) => block.includes("/ Cloak of Flame")));
});

test("同一基底上的几件传奇互不覆盖，跳过其中一件不影响其它", () => {
  const generated = generateFilter(build([
    itemRule("temporalis", ["unique:silk-robe:temporalis"], { effects: { beam: "Red" } }),
    itemRule("cloak", ["unique:silk-robe:cloak-of-flame"], { effects: { beam: "Blue" } }),
    itemRule("andvarius", ["unique:gold-ring:andvarius"], { effects: { beam: "Green" } }),
  ], ["unique:gold-ring:ventor-s-gamble"]), snapshot);
  const blocks = ruleBlocks(generated.filterFile);
  const temporalis = blocks.find((block) => block.includes("rule: temporalis /"));
  const cloak = blocks.find((block) => block.includes("rule: cloak /"));
  assert.match(temporalis, /\n\tBaseType "Temporalis Silk Robe"\n\tRarity Unique\n\tPlayEffect Red$/);
  assert.match(cloak, /\n\tBaseType "Cloak of Flame Silk Robe"\n\tRarity Unique\n\tPlayEffect Blue$/);
  assert.ok(blocks.some((block) => block.includes("rule: andvarius /") && block.includes('BaseType "Andvarius Gold Ring"')));
  assert.ok(!generated.filterFile.includes("Ventor's Gamble"));
  assert.equal(generated.safetyReport.exclusionViolations.length, 0);
});

test("整类传奇的规则覆盖这个类别里的每一件传奇", () => {
  const bows = data.CLASS_MATCHES.find((entry) => entry.item.id === "unique:class-bows").members;
  assert.ok(bows.length > 1 && bows.every((item) => item.category === "unique"));
  // 逐件选中时合并成一条整类块，计数是传奇的件数。
  const generated = generateFilter(build([itemRule("bows", bows.map((item) => item.id))]), snapshot);
  assert.ok(generated.filterFile.includes('rule: bows / Bows\n\tClass == "Bows"\n\tRarity Unique'));
  assert.equal(generated.appliedRules[0].itemCount, bows.length);
  // 前面的整类块盖住后面的逐件规则。
  const covered = generateFilter(build([itemRule("bows", bows.map((item) => item.id)), itemRule("one", [bows[0].id])]), snapshot);
  assert.deepEqual(covered.safetyReport.coveredRules.map((entry) => entry.ruleId), ["one"]);
});

test("隐藏带报价的传奇时，安全检查按它的价格判断", () => {
  const market = withUniques(snapshot, { "unique:silk-robe:temporalis": uniquePrice("unique:silk-robe:temporalis", 3485) });
  const hidden = generateFilter(build([itemRule("hide", ["unique:silk-robe:temporalis"], { hidden: true })]), market);
  assert.equal(hidden.safetyReport.passed, false);
  assert.deepEqual(hidden.safetyReport.hiddenHighValueItems, ["Temporalis"]);
  const cheap = generateFilter(build([itemRule("hide", ["unique:gold-ring:ventor-s-gamble"], { hidden: true })]), market);
  assert.equal(cheap.safetyReport.passed, true);
});

test("过滤器的行情一行写明传奇报价来自的赛季", () => {
  const market = { ...snapshot, uniqueLeague: "Forbidden Rites" };
  const generated = generateFilter({ ...DEFAULT_PROFILE, skippedItemIds: [] }, market);
  assert.ok(generated.filterFile.includes("# Market: " + pricing.marketSource(market) + " @ " + market.capturedAt));
});
