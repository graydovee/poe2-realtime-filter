import assert from "node:assert/strict";
import test from "node:test";

import { data, generateOnBase, normalizeProfile, ruleClipboard, ruleTarget, validateProfile } from "./helpers.mjs";

const { getCatalog, defaultRulesFor } = data;
const { copyRuleModule, pasteRuleModule } = ruleClipboard;
const {
  resolveRuleItemIds,
  toggleTargetCategory,
  toggleTargetItem,
  removeTargetCategory,
  summarizeRuleTarget,
} = ruleTarget;

const catalog = getCatalog("1.0.0");

test("默认四条价格档采用整选分类，自动包含 1.0.1 新增精髓与雕像", () => {
  const rules = defaultRulesFor("1.0.0");
  assert.equal(rules.length, 4);
  for (const rule of rules) {
    assert.deepEqual(rule.target.itemIds, []);
    assert.ok(Array.isArray(rule.target.categoryPaths) && rule.target.categoryPaths.length === 5);
    const resolved = new Set(resolveRuleItemIds(rule.target, catalog));
    assert.ok(resolved.has("bloodbound-essence"), "默认价格档应自动包含 Bloodbound Essence");
    assert.ok(resolved.has("essence-of-the-sanguar"), "默认价格档应自动包含 Essence of the Sanguar");
    assert.ok(resolved.has("bat-idol"), "默认价格档应自动包含 Bat Idol");
  }
});

test("整选分类、排除单件、恢复单件与移除分类保持最简规范形态", () => {
  let target = { itemIds: [] };
  target = toggleTargetCategory(target, ["essences"], true, catalog);
  assert.deepEqual(target.categoryPaths, [["essences"]]);
  assert.deepEqual(target.itemIds, []);
  assert.equal(target.excludedItemIds, undefined);

  // 在整选分类中取消 1 件物品 → 写入 excludedItemIds，分类不碎裂。
  target = toggleTargetItem(target, "bloodbound-essence", catalog);
  assert.deepEqual(target.categoryPaths, [["essences"]]);
  assert.deepEqual(target.excludedItemIds, ["bloodbound-essence"]);
  assert.equal(resolveRuleItemIds(target, catalog).includes("bloodbound-essence"), false);

  const summary = summarizeRuleTarget(target, catalog);
  assert.equal(summary.categories.length, 1);
  assert.equal(summary.categories[0].excludedCount, 1);

  // 重新勾选被排除的物品 → 排除项清空，恢复整选。
  target = toggleTargetItem(target, "bloodbound-essence", catalog);
  assert.deepEqual(target.categoryPaths, [["essences"]]);
  assert.equal(target.excludedItemIds, undefined);
  assert.equal(resolveRuleItemIds(target, catalog).includes("bloodbound-essence"), true);

  // 再散选 1 件分类外物品，然后移除整选分类 → 保留散选物品。
  target = toggleTargetItem(target, "divine-orb", catalog);
  assert.deepEqual(target.itemIds, ["divine-orb"]);
  target = removeTargetCategory(target, ["essences"], catalog);
  assert.equal(target.categoryPaths, undefined);
  assert.deepEqual(target.itemIds, ["divine-orb"]);
});

test("老方案静态全集自动折叠为分类，且 1.0.0c 全选精髓/雕像无感升级纳入 1.0.1 新物品", () => {
  const pre101Essences = catalog.pickerIdsByCategoryPath
    .get("essences")
    .filter((id) => id !== "bloodbound-essence" && id !== "essence-of-the-sanguar");
  const pre101Idols = catalog.pickerIdsByCategoryPath
    .get("runes/idols")
    .filter((id) => id !== "bat-idol");

  const profile = validateProfile({
    schemaVersion: 3,
    gameVersion: "1.0.0",
    league: "Conquerors of Wraeclast",
    originalLeague: "Conquerors of Wraeclast",
    strictness: 2,
    style: "default",
    locale: "cn",
    skippedItemIds: [],
    overlays: [],
    editsEnabled: true,
    rules: [
      {
        id: "r1",
        name: "旧精髓全选",
        enabled: true,
        hidden: false,
        target: { itemIds: [...pre101Essences] },
        effects: {},
      },
      {
        id: "r2",
        name: "旧雕像全选",
        enabled: true,
        hidden: false,
        target: { itemIds: [...pre101Idols] },
        effects: {},
      },
      {
        id: "r3",
        name: "散选三件精髓",
        enabled: true,
        hidden: false,
        target: { itemIds: pre101Essences.slice(0, 3) },
        effects: {},
      },
      {
        id: "r4",
        name: "显式排除新精髓",
        enabled: true,
        hidden: false,
        target: {
          itemIds: [],
          categoryPaths: [["essences"]],
          excludedItemIds: ["bloodbound-essence"],
        },
        effects: {},
      },
    ],
  });

  // r1: 自动折叠为 ["essences"] 并包含 2 件 1.0.1 新精髓。
  assert.deepEqual(profile.rules[0].target.categoryPaths, [["essences"]]);
  assert.deepEqual(profile.rules[0].target.itemIds, []);
  const r1Resolved = new Set(resolveRuleItemIds(profile.rules[0].target, catalog));
  assert.ok(r1Resolved.has("bloodbound-essence") && r1Resolved.has("essence-of-the-sanguar"));

  // r2: 自动折叠为 ["runes", "idols"] 并包含 bat-idol。
  assert.deepEqual(profile.rules[1].target.categoryPaths, [["runes", "idols"]]);
  assert.ok(resolveRuleItemIds(profile.rules[1].target, catalog).includes("bat-idol"));

  // r3: 散选保持原样，不自动扩充。
  assert.equal(profile.rules[2].target.categoryPaths, undefined);
  assert.equal(profile.rules[2].target.itemIds.length, 3);

  // r4: 新格式显式排除项不被补丁迁移覆盖。
  assert.deepEqual(profile.rules[3].target.categoryPaths, [["essences"]]);
  assert.deepEqual(profile.rules[3].target.excludedItemIds, ["bloodbound-essence"]);
});

test("generateFilter 与内置粘贴板完整支持 categoryPaths 与 excludedItemIds", () => {
  const baseProfile = normalizeProfile({
    schemaVersion: 3,
    gameVersion: "1.0.0",
    league: "Conquerors of Wraeclast",
    originalLeague: "Conquerors of Wraeclast",
    strictness: 2,
    style: "default",
    locale: "cn",
    skippedItemIds: [],
    overlays: [],
    editsEnabled: true,
    rules: [
      {
        id: "r1",
        name: "精髓规则",
        enabled: true,
        hidden: false,
        target: {
          itemIds: ["divine-orb"],
          categoryPaths: [["essences"]],
          excludedItemIds: ["bloodbound-essence"],
        },
        effects: { beam: "Blue" },
      },
    ],
  });

  const out = generateOnBase(baseProfile, null, null);
  assert.ok(out.filterFile.includes('"Divine Orb"'));
  assert.ok(out.filterFile.includes('"Essence of the Sanguar"'));
  assert.ok(!out.filterFile.includes('"Bloodbound Essence"'));

  // 内置粘贴板复制/粘贴保留整选分类与排除项。
  const copied = copyRuleModule(baseProfile.rules[0], "item");
  const targetRule = {
    id: "r2",
    name: "目标规则",
    enabled: true,
    hidden: false,
    target: { itemIds: [] },
    effects: {},
  };
  const pasted = pasteRuleModule(targetRule, "item", copied);
  assert.deepEqual(pasted.target.categoryPaths, [["essences"]]);
  assert.deepEqual(pasted.target.excludedItemIds, ["bloodbound-essence"]);
  assert.deepEqual(pasted.target.itemIds, ["divine-orb"]);
});
