import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { SUPPORTED_VERSIONS } from "../scripts/lib/item-data.mjs";
import { itemClassesFor, UNAVAILABLE } from "../scripts/lib/item-classes.mjs";

const record = ({ itemClass, tags, id, dropLevel }) => ({ ItemClass: itemClass, Tags: tags, Id: "Metadata/Items/" + id, DropLevel: dropLevel });

for (const version of SUPPORTED_VERSIONS) {
  const { LIST_LEAF_PATHS, CATEGORY_NODES, categoryPathFor, LEAF_PATHS, uniquePathFor } = itemClassesFor(version);
  const reference = JSON.parse(readFileSync(`data/versions/${version}/item-category-reference.json`, "utf8"));
  const pathOf = (item) => categoryPathFor(record(item), item.name)?.join("/");

  test(`[${version}] 分类规则 reproduce 物品列表的物品归属`, () => {
    assert.ok(reference.items.length > 1500 && reference.uniques.length > 400);
    const mismatches = reference.items.filter((item) => pathOf(item) !== item.path)
      .map((item) => item.name + "：" + (pathOf(item) ?? "未分类") + "，应为 " + item.path);
    assert.deepEqual(mismatches, []);
    for (const [leaf, p] of Object.entries(LIST_LEAF_PATHS)) assert.ok(LEAF_PATHS.includes(p), leaf + " → " + p);
  });

  test(`[${version}] 传奇跟着基底归到「传奇」下对应的叶子`, () => {
    const basePaths = new Map(reference.items.map((item) => [item.name, item.path]));
    for (const base of reference.uniqueBases) basePaths.set(base.name, categoryPathFor(record(base), base.name)?.join("/"));
    const mismatches = reference.uniques.filter((unique) => uniquePathFor((basePaths.get(unique.base) ?? "").split("/"))?.join("/") !== unique.path)
      .map((unique) => unique.name + "（" + unique.base + "）：" + basePaths.get(unique.base));
    assert.deepEqual(mismatches, []);
    assert.equal(uniquePathFor(["equipment", "accessories", "charms"]).join("/"), "uniques/accessories/charms");
    assert.equal(uniquePathFor(["endgame", "sekhema-trials"]).join("/"), "uniques/misc/relics");
    assert.equal(uniquePathFor(["equipment", "helmets", "str-dex"]).join("/"), "uniques/equipment/helmets");
    assert.equal(uniquePathFor(["equipment", "off-hand", "shields-str-int"]).join("/"), "uniques/off-hand/shields");
  });

  test(`[${version}] 分类树的每个叶子路径唯一，只有任务物品是我们自己的节点`, () => {
    assert.equal(new Set(LEAF_PATHS).size, LEAF_PATHS.length);
    assert.equal(new Set(CATEGORY_NODES.map((entry) => entry.path)).size, CATEGORY_NODES.length);
    assert.deepEqual(CATEGORY_NODES.filter((entry) => entry.node.own).map((entry) => entry.path), ["other/quest-items"]);
    assert.deepEqual(CATEGORY_NODES.filter((entry) => !entry.path.includes("/")).map((entry) => entry.node.name.cn), ["通货", "传奇", "玩法", "终局", "符文", "精髓", "技能", "装备", "其他"]);
    for (const entry of CATEGORY_NODES) {
      for (const language of ["cn", "tw", "us"]) assert.ok(entry.node.name[language], entry.path + " 缺 " + language + " 名字");
    }
  });
}

test("1.0.0 规则按客户端字段归类，含新武器、盾牌拆分与新赛季物品", () => {
  const { categoryPathFor } = itemClassesFor("1.0.0");
  assert.equal(UNAVAILABLE.size, 21);
  const cases = [
    [{ name: "Omen of Recombination", itemClass: 108, tags: [], id: "Currency/OmenRecombination" }, "gameplay/ritual/equipment-omens"],
    [{ name: "Sevira's First Signet", itemClass: 119, tags: [], id: "Currency/Conquerors/EzomyteKey" }, "endgame/keys"],
    [{ name: "Crimson Iron", itemClass: 30, tags: [], id: "Currency/ConquerorsReforgeWeaponLow" }, "gameplay/conquerors/currency"],
    [{ name: "Prospero's Coin", itemClass: 122, tags: [], id: "AssassinCoins/AssassinCoin1" }, "currency/currency"],
    [{ name: "Gothic Sword", itemClass: 9, tags: [], id: "Weapons/OneHandWeapons/OneHandSwords/FourOneHandSword14" }, "equipment/one-hand/one-hand-swords"],
    [{ name: "Bastard Sword", itemClass: 15, tags: [], id: "Weapons/TwoHandWeapons/TwoHandSwords/FourTwoHandSword2" }, "equipment/two-hand/two-hand-swords"],
    [{ name: "Glass Shank", itemClass: 7, tags: [], id: "Weapons/OneHandWeapons/Daggers/FourDagger1" }, "equipment/one-hand/daggers"],
    [{ name: "Basket Trap", itemClass: 98, tags: [], id: "Weapons/TwoHandWeapons/Traps/FourTrap1" }, "equipment/one-hand/traps"],
    [{ name: "Hardwood Targe", itemClass: 116, tags: [], id: "Armours/Shields/FourShieldStrDex1" }, "equipment/off-hand/shields-str-dex"],
    [{ name: "Blazon Crest Shield", itemClass: 117, tags: [], id: "Armours/Shields/FourShieldStrInt1" }, "equipment/off-hand/shields-str-int"],
    [{ name: "Lavish Wombgift", itemClass: 118, tags: [], id: "Brequel/FruitCurrency" }, "gameplay/breach/legacies"],
    [{ name: "Fist of Kalguur", itemClass: 19, tags: [1257], id: "Gem/SupportGemFistOfKalguur", dropLevel: 1 }, "gems/runic"],
    [{ name: "Sevira's Devotion", itemClass: 19, tags: [], id: "Gems/SupportGemSevirasDevotion", dropLevel: 65 }, "gems/lineage"],
    [{ name: "Legacy of Winter's Bite", itemClass: 106, tags: [1168], id: "SoulCores/RuneOlrothsLegacyWintersBite" }, "runes/special"],
    [{ name: "Bloodbound Essence", itemClass: 30, tags: [302], id: "Currency/CurrencyConquerorsBloodboundEssence" }, "essences/normal"],
    [{ name: "Bat Idol", itemClass: 106, tags: [304, 1146], id: "SoulCores/IdolBat" }, "runes/idols"],
  ];
  for (const [item, expected] of cases) assert.equal(categoryPathFor(record(item), item.name)?.join("/"), expected, item.name);
  assert.equal(categoryPathFor({ ItemClass: 6, Tags: [], Id: "Metadata/Items/Weapons/Claw1", Name: "Crude Claw" }), undefined);
  assert.equal(categoryPathFor({ ItemClass: 25, Tags: [33, 662], Id: "Metadata/Items/Armours/Helmets/HelmetDemigods1", Name: "Golden Visage" }), undefined);
});
