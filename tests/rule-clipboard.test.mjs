import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, DEFAULT_PROFILE, makeRule, ruleClipboard, validateProfile } from "./helpers.mjs";

test.after(cleanup);

const { copyRuleModule, pasteRuleModule, copiedRuleName } = ruleClipboard;
const range = (min, max) => ({
  ...(min ? { min: { amount: min, currency: "exalted" } } : {}),
  ...(max ? { max: { amount: max, currency: "exalted" } } : {}),
});
const stack = (op, value) => ({ stackSize: { enabled: true, bounds: [{ op, value }] } });
const valid = (rule) => validateProfile({ ...DEFAULT_PROFILE, rules: [rule] }).rules[0];

test("复制只取本模块的内容，并且是独立的一份", () => {
  const drop = stack(">=", 5);
  const source = makeRule({
    target: { itemIds: ["exalted-orb", "chaos-orb"], itemEnabled: false, range: range(1, 10), priceEnabled: false, dropConditions: drop },
  });
  assert.deepEqual(copyRuleModule(source, "item"), { itemIds: ["exalted-orb", "chaos-orb"], itemEnabled: false });
  assert.deepEqual(copyRuleModule(source, "price"), { range: range(1, 10), priceEnabled: false });
  assert.deepEqual(copyRuleModule(source, "drop"), { dropConditions: drop });

  // 没写的启用状态、没有的价格区间和掉落条件不带键，和手工编辑得到的规则一个形状。
  const plain = makeRule({ target: { itemIds: ["gold"] } });
  assert.deepEqual(copyRuleModule(plain, "item"), { itemIds: ["gold"] });
  assert.deepEqual(copyRuleModule(plain, "price"), {});
  assert.deepEqual(copyRuleModule(plain, "drop"), {});

  // 复制出来的内容和原来的规则互不影响。
  const copiedItems = copyRuleModule(source, "item");
  const copiedDrop = copyRuleModule(source, "drop");
  const copiedRange = copyRuleModule(source, "price");
  source.target.itemIds.push("gold");
  source.target.dropConditions.stackSize.bounds[0].value = 99;
  source.target.range.max.amount = 500;
  assert.deepEqual(copiedItems.itemIds, ["exalted-orb", "chaos-orb"]);
  assert.equal(copiedDrop.dropConditions.stackSize.bounds[0].value, 5);
  assert.equal(copiedRange.range.max.amount, 10);
});

test("粘贴只改本模块，其余模块不动，也不改原来的规则", () => {
  const target = makeRule({ target: { itemIds: ["gold"], range: range(2), dropConditions: stack("<", 10) } });
  const before = structuredClone(target);
  const source = makeRule({ target: { itemIds: ["exalted-orb"], range: range(5, 50), dropConditions: stack(">=", 3) } });

  const items = pasteRuleModule(target, "item", copyRuleModule(source, "item"));
  assert.deepEqual(items.target, { itemIds: ["exalted-orb"], range: range(2), dropConditions: stack("<", 10) });
  const price = pasteRuleModule(target, "price", copyRuleModule(source, "price"));
  assert.deepEqual(price.target, { itemIds: ["gold"], range: range(5, 50), dropConditions: stack("<", 10) });
  const drop = pasteRuleModule(target, "drop", copyRuleModule(source, "drop"));
  assert.deepEqual(drop.target, { itemIds: ["gold"], range: range(2), dropConditions: stack(">=", 3) });
  for (const pasted of [items, price, drop]) {
    assert.notEqual(pasted, target);
    assert.equal(pasted.name, target.name);
    assert.equal(pasted.effects, target.effects);
  }
  assert.deepEqual(target, before);

  // 粘贴板里没有价格区间或掉落条件时，规则里的这一项被去掉，不留值为 undefined 的键。
  const bare = makeRule({ target: { itemIds: ["gold"] } });
  assert.deepEqual(pasteRuleModule(target, "price", copyRuleModule(bare, "price")).target, { itemIds: ["gold"], dropConditions: stack("<", 10) });
  assert.deepEqual(pasteRuleModule(target, "drop", copyRuleModule(bare, "drop")).target, { itemIds: ["gold"], range: range(2) });

  // 粘贴进去的物品列表和粘贴板里的不是同一个数组。
  const pastedItems = pasteRuleModule(target, "item", copyRuleModule(source, "item"));
  pastedItems.target.itemIds.push("gold");
  assert.deepEqual(copyRuleModule(source, "item").itemIds, ["exalted-orb"]);
});

test("启用状态原样写回，两个条件都关着的规则照样通过校验", () => {
  // 来源规则只按价格匹配：物品条件关着，但保留着物品。
  const source = makeRule({ target: { itemIds: ["exalted-orb"], itemEnabled: false, range: range(1), priceEnabled: false } });

  const itemsOnly = makeRule({ target: { itemIds: ["gold"], priceEnabled: false } });
  const pastedItems = pasteRuleModule(itemsOnly, "item", copyRuleModule(source, "item"));
  assert.deepEqual(pastedItems.target, { itemIds: ["exalted-orb"], itemEnabled: false, priceEnabled: false });
  assert.deepEqual(valid(pastedItems).target, { itemIds: ["exalted-orb"], itemEnabled: false, priceEnabled: false });

  const priceOnly = makeRule({ target: { itemIds: [], itemEnabled: false, range: range(1, 5) } });
  const pastedPrice = pasteRuleModule(priceOnly, "price", copyRuleModule(source, "price"));
  assert.deepEqual(pastedPrice.target, { itemIds: [], itemEnabled: false, range: range(1), priceEnabled: false });
  assert.deepEqual(valid(pastedPrice).target, { itemIds: [], itemEnabled: false, range: range(1), priceEnabled: false });
});

test("粘贴出来的规则沿用原名；重名时依次用「原名 副本」「原名 副本 2」……，取第一个没被占用的", () => {
  // 没有同名规则时用原名；粘贴回同一个方案时原规则还占着这个名字，才加「副本」。
  assert.equal(copiedRuleName("崇高石价格档", []), "崇高石价格档");
  assert.equal(copiedRuleName("崇高石价格档", ["崇高石价格档"]), "崇高石价格档 副本");
  // 连着粘贴几次，每一份的名字都不一样。
  assert.equal(copiedRuleName("崇高石价格档", ["崇高石价格档", "崇高石价格档 副本"]), "崇高石价格档 副本 2");
  assert.equal(copiedRuleName("崇高石价格档", ["崇高石价格档", "崇高石价格档 副本", "崇高石价格档 副本 2"]), "崇高石价格档 副本 3");
  // 中间空着的编号先用。
  assert.equal(copiedRuleName("崇高石价格档", ["崇高石价格档", "崇高石价格档 副本 2"]), "崇高石价格档 副本");
  // 别的规则的名字不算重名。
  assert.equal(copiedRuleName("崇高石价格档", ["混沌石价格档", "崇高石价格档 副本"]), "崇高石价格档");

  // 原名已经到长度上限：每个候选名字仍不超过 100 个字符，并且互不相同。
  const full = "x".repeat(100);
  const taken = [full];
  const copies = [];
  for (let count = 0; count < 3; count += 1) {
    const next = copiedRuleName(full, taken);
    assert.ok(next.length <= 100, "候选名字超过 100 个字符");
    assert.ok(!taken.includes(next), "候选名字和已有的规则重名");
    taken.push(next);
    copies.push(next);
  }
  assert.ok(copies[0].endsWith(" 副本"));
  assert.ok(copies[1].endsWith(" 副本 2"));
  assert.ok(copies[2].endsWith(" 副本 3"));
  assert.equal(new Set(copies).size, 3);
});
