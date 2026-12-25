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

test("分类树最小代价 DP：增选与排除路径无关，自动在散选与整选+排除间选最优", () => {
  const corrupted = [...catalog.pickerIdsByCategoryPath.get("essences/corrupted")];
  assert.equal(corrupted.length, 6);

  // 对 k = 0..6，分别从「逐件勾选」和「整选后逐件取消」两种操作路径构造相同集合，结果必须完全一致。
  for (let k = 0; k <= corrupted.length; k += 1) {
    let additive = { itemIds: [] };
    for (let i = 0; i < k; i += 1) {
      additive = toggleTargetItem(additive, corrupted[i], catalog);
    }

    let subtractive = toggleTargetCategory({ itemIds: [] }, ["essences", "corrupted"], true, catalog);
    for (let i = k; i < corrupted.length; i += 1) {
      subtractive = toggleTargetItem(subtractive, corrupted[i], catalog);
    }

    assert.deepEqual(additive, subtractive, `k=${k} 时增选与减选必须规范化为同一形态`);
    assert.equal(resolveRuleItemIds(additive, catalog).length, k);

    if (k === 0) {
      assert.equal(additive.categoryPaths, undefined);
      assert.deepEqual(additive.itemIds, []);
      assert.equal(additive.excludedItemIds, undefined);
    } else if (k <= 3) {
      // 1~3 项：散选代价 k < 1 + (6 - k)，不得出现「污染精髓 · 排除 5/4/3 项」。
      assert.equal(additive.categoryPaths, undefined);
      assert.equal(additive.itemIds.length, k);
      assert.equal(additive.excludedItemIds, undefined);
    } else if (k < 6) {
      // 4~5 项：整选+排除代价 1 + (6 - k) < k，自动折叠为「污染精髓 · 排除 2/1 项」。
      assert.deepEqual(additive.categoryPaths, [["essences", "corrupted"]]);
      assert.deepEqual(additive.itemIds, []);
      assert.equal(additive.excludedItemIds?.length, 6 - k);
    } else {
      assert.deepEqual(additive.categoryPaths, [["essences", "corrupted"]]);
      assert.deepEqual(additive.itemIds, []);
      assert.equal(additive.excludedItemIds, undefined);
    }
  }
});

test("分类树最小代价 DP：跨层级自动合并与防止大子类爆排除项", () => {
  // 1) 玩法共 195 项，散选其中 194 项 → 自动折叠为 ["gameplay"] + 排除 1 项（代价 2）。
  const gameplay = [...catalog.pickerIdsByCategoryPath.get("gameplay")];
  const dropOne = gameplay[0];
  const almostGameplay = ruleTarget.normalizeRuleTargetSelection(
    { itemIds: gameplay.filter((id) => id !== dropOne) },
    catalog,
  );
  assert.deepEqual(almostGameplay.categoryPaths, [["gameplay"]]);
  assert.deepEqual(almostGameplay.itemIds, []);
  assert.deepEqual(almostGameplay.excludedItemIds, [dropOne]);

  // 2) 精髓整选后取消整个「污染精髓」（6 项）→ 拆成其余子分类，不把 6 项塞进 excludedItemIds。
  let essencesWithoutCorrupted = toggleTargetCategory({ itemIds: [] }, ["essences"], true, catalog);
  essencesWithoutCorrupted = toggleTargetCategory(
    essencesWithoutCorrupted,
    ["essences", "corrupted"],
    false,
    catalog,
  );
  assert.equal(essencesWithoutCorrupted.excludedItemIds, undefined);
  assert.ok(
    essencesWithoutCorrupted.categoryPaths.every((p) => p.join("/") !== "essences/corrupted"),
    "不应再包含污染精髓",
  );

  // 3) 单物品叶分类不强行升为分类标签；单子分类父节点零新增排除时向上合并。
  const singleLeaf = toggleTargetItem({ itemIds: [] }, "kulemak-s-invitation", catalog);
  assert.equal(singleLeaf.categoryPaths, undefined);
  assert.deepEqual(singleLeaf.itemIds, ["kulemak-s-invitation"]);

  const conquerors = toggleTargetCategory({ itemIds: [] }, ["gameplay", "conquerors", "currency"], true, catalog);
  assert.deepEqual(conquerors.categoryPaths, [["gameplay", "conquerors"]]);
});
