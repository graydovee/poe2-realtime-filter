import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

// 地图碑牌工具的纯函数连同它的数据表打成一个包，在没有 DOM 的环境里执行。
async function load(entry, name) {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [path.join(root, "lib", entry)],
    bundle: true, write: false, format: "iife", globalName: name, target: "es2021",
  });
  return runInNewContext(bundle.text + "\n" + name);
}
const loadRegex = () => load("stash-regex.ts", "regex");
const loadData = () => load("stash-regex-data.ts", "data");

const integers = (low, high) => Array.from({ length: high - low + 1 }, (_, index) => low + index);
const matching = (pattern, numbers) => numbers.filter((number) => new RegExp("^(?:" + pattern + ")$").test(String(number)));

test("数值区间：按十进制位拆成数字类，区间里的整数全部命中、区间外的不命中", async () => {
  const { rangeRegex } = await loadRegex();
  assert.equal(rangeRegex(15, 25), "(1[5-9]|2[0-5])");
  assert.equal(rangeRegex(70, 100), "(7\\d|[89]\\d|100)");
  assert.equal(rangeRegex(300, 600), "(30\\d|3[1-9]\\d|[45]\\d{2}|600)");
  assert.equal(rangeRegex(-30, -20), "(-2\\d|-30)");
  assert.equal(rangeRegex(-10, 10), "(-[1-9]|-?10|\\d)");
  assert.equal(rangeRegex(5, 5), "(5)");
  assert.equal(rangeRegex(1, 2), "(1|2)");
  for (const [low, high] of [[-60, -23], [-7, 30], [0, 37], [91, 128], [299, 600], [1234, 2345], [999, 1001], [-999, -990]]) {
    assert.deepEqual(matching(rangeRegex(low, high), integers(low - 50, high + 50)), integers(low, high), low + "~" + high);
  }
});

test("门槛：不小于门槛的数，取整到十位时正则更短", async () => {
  const { atLeastRegex } = await loadRegex();
  assert.equal(atLeastRegex(60), "([6-9].|\\d..)");
  assert.equal(atLeastRegex(65), "(6[5-9]|[7-9].|\\d..)");
  assert.equal(atLeastRegex(5), "([5-9]|\\d..?)");
  assert.equal(atLeastRegex(150), "(1[5-9].|[2-9]..|\\d...)");
  assert.equal(atLeastRegex(105), "(1(0[5-9]|[1-9].)|[2-9]..|\\d...)");
  assert.equal(atLeastRegex(900), "(9..|\\d...)");
  assert.equal(atLeastRegex(65, true), atLeastRegex(60));
  assert.equal(atLeastRegex(7, true), ".");
  for (const value of [1, 5, 7, 9, 10, 60, 65, 99, 100, 105, 150, 900]) {
    assert.deepEqual(matching(atLeastRegex(value), integers(Math.max(0, value - 20), value + 200)), integers(value, value + 200), "≥" + value);
  }
  assert.throws(() => atLeastRegex(0), /门槛要大于 0/);
});

test("小整数区间：跨十位时拆成个位段和十位段", async () => {
  const { spanRegex } = await loadRegex();
  // 包是在 vm 里执行的，返回的数组先拷到本地再比较。
  const spans = (...args) => [...spanRegex(...args)];
  assert.deepEqual(spans(3, 10, true), ["[3-9]", "10"]);
  assert.deepEqual(spans(14, 16, true), ["1[456]"]);
  assert.deepEqual(spans(5, 15, true), ["[5-9]", "1[012345]"]);
  assert.deepEqual(spans(10, 10, true), ["10"]);
  assert.deepEqual(spans(9, 10, true), ["9", "10"]);
  assert.deepEqual(spans(0, 4), ["[0-4]"]);
  assert.deepEqual(spans(3, 5), ["[3-5]"]);
  assert.deepEqual(spans(2, 2), ["2"]);
  assert.deepEqual(spans(4, 5), ["[45]"]);
  for (let low = 0; low <= 16; low += 1) {
    for (let high = low; high <= 16; high += 1) {
      const patterns = spanRegex(low, high, true).map((part) => new RegExp("^(?:" + part + ")$"));
      assert.deepEqual(integers(0, 19).filter((number) => patterns.some((pattern) => pattern.test(String(number)))), integers(low, high), low + "~" + high);
    }
  }
});

test("多选项的块：全选或不选为空，排除时块首加 !", async () => {
  const { enumBlock } = await loadRegex();
  const options = ["普", "魔", "稀"];
  assert.equal(enumBlock(options, ["魔", "稀"]), "(魔|稀)");
  assert.equal(enumBlock(options, ["魔"]), "魔");
  assert.equal(enumBlock(options, []), "");
  assert.equal(enumBlock(options, options), "");
  assert.equal(enumBlock(options, ["魔"], "exclude"), "!魔");
  assert.equal(enumBlock(options, [], "exclude"), "");
  assert.equal(enumBlock(options, options, "exclude"), "!(普|魔|稀)");
});

test("词缀块：不限数值时只有片段，限了数值时区间正则后面接区间注释，再按数值位置拼", async () => {
  const { modPattern, modRange } = await loadRegex();
  const { regexMod } = await loadData();
  assert.equal(modPattern(regexMod("tablet", "MapBossAdditionalEssence"), "tw"), "個精");
  assert.equal(modPattern(regexMod("tablet", "MapBossAdditionalEssence"), "cn"), "个额外的精");
  // 取满词缀自己的全程时和不限数值一样；超出全程的端点收回到全程上。
  assert.equal(modPattern(regexMod("tablet", "MapBossAdditionalEssence"), "tw", { min: 1, max: 2 }), "個精");
  assert.equal(modPattern(regexMod("tablet", "MapBossAdditionalEssence"), "tw", { min: 1, max: 50 }), "個精");
  assert.equal(modPattern(regexMod("tablet", "MapBossAdditionalEssence"), "tw", { min: 5, max: 100 }), "(2)\\s*\\(.*個精");
  // 数值在片段前。
  assert.equal(modPattern(regexMod("tablet", "MapBossAdditionalEssence"), "tw", { min: 2, max: 2 }), "(2)\\s*\\(.*個精");
  assert.equal(modPattern(regexMod("tablet", "BreachAdditionalRares"), "cn", { min: 2 }), "隙在.*(2)\\s*\\(");
  // 数值在片段后。
  assert.equal(modPattern(regexMod("waystone", "MapMonsterStunBuildup"), "cn", { min: 90, max: 100 }), "眩积.*(9\\d|100)\\s*\\(");
  // 只给下限或只给上限，另一个端点取词缀自己的。
  assert.equal(modPattern(regexMod("waystone", "MapMonsterAccuracy"), "tw", { min: 20 }), "(2\\d|3\\d|40)\\s*\\(.*命中");
  assert.equal(modPattern(regexMod("waystone", "MapMonsterAccuracy"), "tw", { max: 19 }), "(1\\d)\\s*\\(.*命中");
  // 数值位置是带 ## 的模板。
  assert.equal(modPattern(regexMod("tablet", "MapMonsterEffectiveness"), "cn", { min: 12 }), "^怪物.*(1[2-5])\\s*\\(");
  assert.equal(modPattern(regexMod("waystone", "MapMonsterDamageIncrease"), "tw", { min: 15 }), "(1[5-9])\\s*\\(.*物傷害$");
  // 没有档位的词缀只按片段匹配。
  assert.equal(modPattern(regexMod("waystone", "MapPlayerTemporalChains"), "cn", { min: 1 }), "到时");
  assert.deepEqual({ ...modRange(regexMod("waystone", "MapMonsterAccuracy")) }, { 0: 10, 1: 40 });
  assert.equal(modRange(regexMod("waystone", "MapPlayerTemporalChains")), undefined);
});

const conditions = (patch) => ({ thresholds: {}, roundToTen: false, mode: "simple", match: "all", included: [], excluded: [], groups: [], activeGroup: "", ...patch });
const selection = (id, min, max) => ({ id, min, max });

test("换界石的固定条件块，两种语言各一套写法", async () => {
  const { buildRegex } = await loadRegex();
  const waystone = (locale, patch) => buildRegex("waystone", locale, conditions(patch)).text;
  // 数值门槛：片段 + ≥N 的正则 + %。
  assert.equal(waystone("tw", { thresholds: { itemRarity: 60 } }), '"品稀.*([6-9].|\\d..)%"');
  assert.equal(waystone("cn", { thresholds: { dropChance: 65 } }), '"落几率.*(6[5-9]|[7-9].|\\d..)%"');
  assert.equal(waystone("cn", { thresholds: { dropChance: 65 }, roundToTen: true }), '"落几率.*([6-9].|\\d..)%"');
  assert.equal(waystone("cn", { thresholds: { packSize: 20 }, roundToTen: true }), '"群规.*([2-9].|\\d..)%"');
  // 阶级：繁中数字在「階級」后面，简中数字在「阶」前面；取满全程时没有这一块。
  assert.equal(waystone("tw", { tier: [14, 16] }), '"階級 1[456]）"');
  assert.equal(waystone("cn", { tier: [14, 16] }), '"1[456] 阶）"');
  assert.equal(waystone("cn", { tier: [5, 15] }), '"[5-9] 阶）|1[012345] 阶）"');
  assert.equal(waystone("tw", { tier: [1, 16] }), "");
  assert.equal(waystone("tw", { revives: [3, 5] }), '"活數: [3-5]"');
  assert.equal(waystone("cn", { revives: [0, 4] }), '"次数: [0-4]"');
  // 稀有度、腐化。
  assert.equal(waystone("tw", { rarity: { selected: ["magic", "rare"], mode: "include" } }), '"(魔|稀)"');
  assert.equal(waystone("cn", { rarity: { selected: ["rare"], mode: "include" } }), '"稀"');
  assert.equal(waystone("cn", { corrupted: "include" }), '"已腐"');
  assert.equal(waystone("tw", { corrupted: "exclude" }), '"!已汙"');
  // 价格备注：一种通货不带括号。
  assert.equal(waystone("tw", { price: { min: 150, max: 200, currencies: ["ex", "div"] } }), '"~b/o (15\\d|1[6-9]\\d|200) (ex|div)"');
  assert.equal(waystone("tw", { price: { min: 150, max: 200, currencies: ["ex"] } }), '"~b/o (15\\d|1[6-9]\\d|200) ex"');
  assert.equal(waystone("tw", { price: { min: 150, max: 200, currencies: [] } }), "");
});

test("碑牌的固定条件块", async () => {
  const { buildRegex } = await loadRegex();
  const tablet = (locale, patch) => buildRegex("tablet", locale, conditions(patch)).text;
  assert.equal(tablet("tw", { uses: [3, 10] }), '"剩餘([3-9]|10)"');
  assert.equal(tablet("cn", { uses: [5, 5] }), '"剩余(5)"');
  assert.equal(tablet("tw", { uses: [1, 10] }), "");
  assert.equal(tablet("tw", { rarity: { selected: ["magic", "rare"], mode: "include" } }), '"(魔|稀)"');
  assert.equal(tablet("tw", { type: { selected: ["type4", "type5"], mode: "exclude" } }), '"!(個裂|個深)"');
  assert.equal(tablet("cn", { type: { selected: ["type3", "type4"], mode: "include" } }), '"(個譫|個裂)"');
});

test("整串：引号块之间用空格连接，包含的词缀按匹配方式组合，排除的词缀合成一块，顺序照站点", async () => {
  const { buildRegex, hasConditions, EMPTY_CONDITIONS, STASH_SEARCH_LIMIT } = await loadRegex();
  const { REGEX_ITEMS } = await loadData();
  const tablet = buildRegex("tablet", "tw", conditions({
    uses: [3, 10], rarity: { selected: ["magic", "rare"], mode: "include" }, type: { selected: ["type4", "type5"], mode: "exclude" },
    included: [selection("MapBossAdditionalEssence")], excluded: [selection("DeliriumDifficultyIncrease"), selection("DeliriumFogPersistence")],
    price: { min: 150, max: 200, currencies: ["ex", "div"] },
  }));
  assert.equal(tablet.text, '"剩餘([3-9]|10)" "(魔|稀)" "!(個裂|個深)" "個精" "!妄會|霧消" "~b/o (15\\d|1[6-9]\\d|200) (ex|div)"');
  // 腾讯服（简中）和国际服（繁中）用同一组条件，各块的写法跟着语言走。
  const picked = {
    thresholds: { itemRarity: 60 }, tier: [14, 16], revives: [3, 5], rarity: { selected: ["rare"], mode: "include" }, corrupted: "exclude",
    excluded: [selection("MapPlayerTemporalChains")],
  };
  assert.equal(buildRegex("waystone", "cn", conditions(picked)).text, '"品稀.*([6-9].|\\d..)%" "1[456] 阶）" "次数: [3-5]" "稀" "!已腐" "!到时"');
  assert.equal(buildRegex("waystone", "tw", conditions(picked)).text, '"品稀.*([6-9].|\\d..)%" "階級 1[456]）" "活數: [3-5]" "稀" "!已汙" "!被時"');
  // 任一满足：包含的词缀合成一块；全部满足：各自成块。
  const included = [selection("MapMonsterStunBuildup", 90), selection("MapMonsterLifeIncrease", 20)];
  assert.equal(buildRegex("waystone", "cn", conditions({ included, match: "any" })).text, '"眩积.*(9\\d|100)\\s*\\(|物生.*(2[0-5])\\s*\\("');
  assert.equal(buildRegex("waystone", "cn", conditions({ included, match: "all" })).text, '"眩积.*(9\\d|100)\\s*\\(" "物生.*(2[0-5])\\s*\\("');
  // 超出搜索框上限（250 个字符）时标记出来。
  const everything = REGEX_ITEMS.waystone.mods.map((mod) => selection(mod.id, mod.tiers.length > 1 ? mod.tiers[0][0] + 1 : undefined));
  const long = buildRegex("waystone", "tw", conditions({ included: everything }));
  assert.ok(long.length > STASH_SEARCH_LIMIT);
  assert.equal(long.tooLong, true);
  assert.equal(long.length, long.text.length);
  assert.equal(buildRegex("waystone", "tw", conditions({ included: included.slice(0, 1) })).tooLong, false);
  // 空条件。
  assert.equal(hasConditions(EMPTY_CONDITIONS), false);
  assert.equal(hasConditions(conditions({ roundToTen: true })), false);
  assert.equal(hasConditions(conditions({ tier: [1, 16] })), true);
  assert.equal(buildRegex("waystone", "tw", EMPTY_CONDITIONS).text, "");
  // 数据更新后不在表里的词缀跳过。
  assert.equal(buildRegex("waystone", "tw", conditions({ included: [selection("no-such-mod")] })).text, "");
});

test("服务器决定语言：腾讯服是简中，国际服是繁中；数据表两种语言都齐全", async () => {
  const { regexLocale, REGEX_ITEMS } = await loadData();
  assert.equal(regexLocale("tencent"), "cn");
  assert.equal(regexLocale("international"), "tw");
  assert.equal(regexLocale(undefined), "tw");
  for (const item of ["waystone", "tablet"]) {
    assert.ok(REGEX_ITEMS[item].mods.length > 0);
    for (const mod of REGEX_ITEMS[item].mods) {
      for (const locale of ["tw", "cn"]) assert.ok(mod.text[locale] && mod.fragment[locale], mod.id + " " + locale);
      for (const [low, high] of mod.tiers) assert.ok(Number.isInteger(low) && Number.isInteger(high) && low <= high, mod.id);
    }
  }
});

test("高级模式：词缀组合按且、或、非成块，组与组之间全部满足；简单模式是只有两组的特例", async () => {
  const { buildRegex } = await loadRegex();
  const groups = [
    { id: "1", type: "all", mods: [selection("MapMonsterAccuracy", 20, 30), selection("MapPlayerEnfeeble")] },
    { id: "2", type: "any", mods: [selection("MapMonsterPoisoning"), selection("MapMonsterBleeding")] },
    { id: "3", type: "not", mods: [selection("MapPlayerTemporalChains"), selection("MapMonsterDamageIncrease")] },
    // 空组没有块。
    { id: "4", type: "any", mods: [] },
  ];
  assert.equal(buildRegex("waystone", "tw", conditions({ mode: "advanced", groups })).text,
    '"(2\\d|30)\\s*\\(.*命中" "被衰" "成中|時引" "!被時|物傷害$"');
  // 同样的条件在简单模式里：包含的词缀一组、排除的词缀一组。
  const simple = conditions({ match: "any", included: [selection("MapMonsterPoisoning"), selection("MapMonsterBleeding")], excluded: [selection("MapPlayerTemporalChains")] });
  assert.equal(buildRegex("waystone", "tw", simple).text, '"成中|時引" "!被時"');
  assert.equal(buildRegex("waystone", "tw", conditions({ ...simple, mode: "advanced", groups: [{ id: "1", type: "any", mods: simple.included }, { id: "2", type: "not", mods: simple.excluded }] })).text,
    '"成中|時引" "!被時"');
});

test("词缀组合的编辑：进高级模式时按简单模式起组，加组、删组、改组合方式、点词缀进出当前组", async () => {
  const { EMPTY_CONDITIONS, hasConditions, setConditionMode, addGroup, removeGroup, setGroupType, setActiveGroup, toggleGroupMod, removeGroupMod, setGroupModBounds } = await loadRegex();
  // 包是在 vm 里执行的，返回的组合先拷到本地再比较。
  const plain = (value) => JSON.parse(JSON.stringify(value));
  // 简单模式里有条件：包含的一组按匹配方式，排除的一组是非，最后一组是当前组。
  const simple = conditions({ match: "any", included: [selection("MapMonsterAccuracy", 20)], excluded: [selection("MapPlayerEnfeeble")] });
  const seeded = setConditionMode(simple, "advanced");
  assert.equal(seeded.mode, "advanced");
  assert.deepEqual(plain(seeded.groups), [{ id: "1", type: "any", mods: [{ id: "MapMonsterAccuracy", min: 20 }] }, { id: "2", type: "not", mods: [{ id: "MapPlayerEnfeeble" }] }]);
  assert.equal(seeded.activeGroup, "2");
  // 回到简单模式时组合留着，再进来还是那几组、同一个当前组。
  const back = setConditionMode({ ...seeded, activeGroup: "1" }, "simple");
  assert.equal(back.mode, "simple");
  assert.deepEqual(plain(back.groups), plain(seeded.groups));
  assert.equal(setConditionMode(back, "advanced").activeGroup, "1");
  // 简单模式里什么都没选：一组空的「且」。
  const empty = setConditionMode(EMPTY_CONDITIONS, "advanced");
  assert.deepEqual(plain(empty.groups), [{ id: "1", type: "all", mods: [] }]);
  assert.equal(empty.activeGroup, "1");
  assert.equal(hasConditions(empty), false);
  assert.equal(hasConditions(conditions({ mode: "advanced", groups: [{ id: "1", type: "all", mods: [selection("MapMonsterAccuracy")] }], activeGroup: "1" })), true);
  // 加组：id 递增，新组是当前组。
  const added = addGroup(empty);
  assert.deepEqual(plain(added.groups.at(-1)), { id: "2", type: "all", mods: [] });
  assert.equal(added.activeGroup, "2");
  // 点词缀文字：加入当前组，再点移出；限数值只改当前组里的那一条。
  const withMod = setGroupModBounds(toggleGroupMod(added, "MapMonsterAccuracy"), "MapMonsterAccuracy", 20, 30);
  assert.deepEqual(plain(withMod.groups.at(-1).mods), [{ id: "MapMonsterAccuracy", min: 20, max: 30 }]);
  assert.deepEqual(plain(toggleGroupMod(withMod, "MapMonsterAccuracy").groups.at(-1).mods), []);
  // 同一条词缀可以在几组里，各自记各自的数值。
  const first = setActiveGroup(withMod, "1");
  const inBoth = setGroupModBounds(toggleGroupMod(first, "MapMonsterAccuracy"), "MapMonsterAccuracy", undefined, 20);
  assert.deepEqual(plain(inBoth.groups.map((group) => group.mods)), [[{ id: "MapMonsterAccuracy", max: 20 }], [{ id: "MapMonsterAccuracy", min: 20, max: 30 }]]);
  assert.deepEqual(plain(removeGroupMod(inBoth, "1", "MapMonsterAccuracy").groups[0].mods), []);
  // 改组合方式、设当前组、删组（删的是当前组时最后一组成为当前组）。
  assert.equal(setGroupType(inBoth, "1", "not").groups[0].type, "not");
  assert.equal(setActiveGroup(inBoth, "1").activeGroup, "1");
  const removed = removeGroup(setActiveGroup(inBoth, "2"), "2");
  assert.deepEqual(plain(removed.groups.map((group) => group.id)), ["1"]);
  assert.equal(removed.activeGroup, "1");
  assert.deepEqual(plain(removeGroup(removed, "1").groups), []);
  assert.equal(removeGroup(removed, "1").activeGroup, "");
  // 没有当前组时点词缀文字，先加一组再加进去。
  const recreated = toggleGroupMod(removeGroup(removed, "1"), "MapMonsterAccuracy");
  assert.deepEqual(plain(recreated.groups), [{ id: "1", type: "all", mods: [{ id: "MapMonsterAccuracy" }] }]);
  assert.equal(recreated.activeGroup, "1");
});
