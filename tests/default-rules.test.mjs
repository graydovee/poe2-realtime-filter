import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanup, data, ruleTarget } from "./helpers.mjs";

test.after(cleanup);

const rules = JSON.parse(readFileSync("data/default-rules.json", "utf8")).rules;
const baseline = readFileSync("vendor/neversink/1.0.0/NeverSink's filter 2 - 2-SEMI-STRICT.filter", "utf8");

test("默认 4 条规则各自带着一套完整的特效和它的预设 ID", () => {
  assert.equal(rules.length, 4);
  // 价格档从低到高：崇高石、混沌石、剥离石、神圣石；区间端点是普通的计价单位。
  assert.deepEqual(rules.map((rule) => rule.target.range.min.currency), ["exalted", "chaos", "annulment", "divine"]);
  assert.deepEqual(rules.map((rule) => rule.target.range.max?.currency ?? null), ["chaos", "annulment", "divine", null]);
  for (const rule of rules) {
    assert.ok(rule.effectPresetId, rule.id + " 缺少预设 ID");
    assert.ok(rule.effects.beam && rule.effects.icon && rule.effects.font, rule.id + " 的特效不完整");
    assert.equal(rule.autoRange, undefined, "价格档是普通规则，没有跟随市价的特殊开关");
    assert.deepEqual(rule.target.itemIds, []);
  }
});

test("默认规则的特效确实来自基础过滤器原文", () => {
  const expectations = [
    ["Exalted Orb", "White", "1 Yellow Circle"],
    ["Chaos Orb", "Yellow", "1 Yellow Circle"],
    ["Orb of Annulment", "Red", "0 Red Circle"],
    ["Divine Orb", "Red", "0 Red Star"],
  ];
  for (const [itemName, beam, icon] of expectations) {
    const block = baseline.split(/(?=^(?:Show|Hide)\b)/m).find((candidate) => /^\s*BaseType == /m.test(candidate) && candidate.includes('"' + itemName + '"'));
    assert.ok(block, "基线里找不到 " + itemName);
    assert.ok(block.includes("\tPlayEffect " + beam), itemName + " 的光柱应为 " + beam);
    assert.ok(block.includes("\tMinimapIcon " + icon), itemName + " 的图标应为 " + icon);
  }
});

test("默认价格档覆盖通货、传奇、玩法、符文、精髓五个分类的全部可选物品（含探险日志）", () => {
  const roots = new Set(["currency", "uniques", "gameplay", "runes", "essences"]);
  for (const version of ["0.5.5", "1.0.0"]) {
    const bundle = data.getCatalog(version);
    const expected = bundle.pickerItems.filter((item) => roots.has(item.categoryPath[0])).map((item) => item.id);
    assert.ok(expected.includes("class-expedition-logbook"), `${version} 玩法分类应包含探险日志`);
    for (const rule of bundle.defaultRules) {
      assert.deepEqual(
        [...ruleTarget.resolveRuleItemIds(rule.target, bundle)].sort(),
        [...expected].sort(),
        `${version} ${rule.id} 应完整勾选默认五个分类`,
      );
    }
  }
});
