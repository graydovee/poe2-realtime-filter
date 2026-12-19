import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanup, data, engine, pricing, makeRule, snapshot, blockFor, ruleBlocks, withPrice, validateProfile, DEFAULT_PROFILE } from "./helpers.mjs";

import { parseExchange } from "../worker/market-adapter.mjs";

test.after(cleanup);

const { generateFilter } = engine;
const profile = (patch) => ({ ...DEFAULT_PROFILE, ...patch });

test("默认 4 条价格档复刻基础过滤器里四枚通货的特效", () => {
  const generated = generateFilter(profile({ skippedItemIds: [] }), snapshot);
  assert.equal(generated.appliedRules.length, 4);
  const baseline = readFileSync("vendor/neversink/1.0.0/NeverSink's filter 2 - 2-SEMI-STRICT.filter", "utf8");
  const expectations = [
    ["default-exalted", "Exalted Orb", ["\tPlayEffect White", "\tMinimapIcon 1 Yellow Circle", "\tSetFontSize 42", "\tPlayAlertSound 2 300"]],
    ["default-chaos", "Chaos Orb", ["\tPlayEffect Yellow", "\tPlayAlertSound 2 300"]],
    ["default-annulment", "Orb of Annulment", ["\tPlayEffect Red", "\tMinimapIcon 0 Red Circle", "\tSetFontSize 45", "\tPlayAlertSound 1 300"]],
    ["default-divine", "Divine Orb", ["\tPlayEffect Red", "\tMinimapIcon 0 Red Star", "\tPlayAlertSound 6 300"]],
  ];
  for (const [ruleName, itemName, lines] of expectations) {
    const baselineBlock = baseline.split(/(?=^(?:Show|Hide)\b)/m).find((block) => /^\s*BaseType == /m.test(block) && block.includes('"' + itemName + '"'));
    assert.ok(baselineBlock, "基线条目缺失：" + itemName);
    const generatedBlock = blockFor(generated.filterFile, "# poe2-filter rule: " + ruleName);
    assert.ok(generatedBlock, "生成规则块缺失：" + ruleName);
    for (const line of lines) {
      assert.ok(baselineBlock.includes(line), itemName + " 基线里没有 " + line);
      assert.ok(generatedBlock.includes(line), ruleName + " 生成结果里没有 " + line);
    }
  }
});

test("没有填写的特效不生成动作，避免凭空出现的音效", () => {
  const generated = generateFilter(profile({ rules: [makeRule({ target: { itemIds: ["divine-orb"] } })] }), snapshot);
  const block = blockFor(generated.filterFile, "# poe2-filter rule: rule-test / Divine Orb");
  assert.ok(block, "规则块缺失");
  assert.ok(block.includes('BaseType == "Divine Orb"'));
  for (const action of ["PlayAlertSound", "CustomAlertSound", "MinimapIcon", "PlayEffect", "SetFontSize"]) {
    assert.ok(!block.includes(action), "不应写入 " + action);
  }
  assert.equal(generated.soundFiles.length, 0);
});

test("地图图标接受 GGG 文档里的 12 种形状", () => {
  const shapes = ["Circle", "Star", "Diamond", "Square", "Pentagon", "Hexagon", "Triangle", "Cross", "Kite", "UpsideDownHouse", "Moon", "Raindrop"];
  const withIcon = (icon) => validateProfile(profile({ rules: [makeRule({ target: { itemIds: ["divine-orb"] }, effects: { icon } })] }));
  for (const shape of shapes) assert.equal(withIcon("1 Red " + shape).rules[0].effects.icon, "1 Red " + shape);
  for (const icon of ["3 Red Star", "1 Red moon", "1 Red Starfish", "1 Red", "1 Red Star "]) {
    assert.throws(() => withIcon(icon), /无效地图图标/, icon + " 应判为无效");
  }
});

test("物品集合与价格区间同时使用时取交集", () => {
  const currency = data.ITEM_CATALOG.filter((item) => item.categoryPath.join("/") === "currency/currency").map((item) => item.id);
  const target = { itemIds: currency, range: { min: { amount: 1, currency: "exalted" }, max: { amount: 2, currency: "divine" } } };
  const priced = withPrice(withPrice(snapshot, "gnawed-jawbone", 0.5), "scroll-of-wisdom", 0.0001);
  const generated = generateFilter(profile({ rules: [makeRule({ target, effects: { beam: "Blue" } })] }), priced);
  const blocks = ruleBlocks(generated.filterFile);
  assert.ok(blocks.some((block) => block.includes("/ Divine Orb")), "区间内的基础通货应命中");
  assert.ok(!blocks.some((block) => block.includes("Scroll of Wisdom")), "低于下限的有报价通货不应命中");
  assert.ok(!blocks.some((block) => block.includes("Gnawed Jawbone")), "深渊骨骸不在物品集合里，不应命中");
  const unselected = generateFilter(profile({ rules: [makeRule({ target: { range: { min: { amount: 1, currency: "exalted" } } } })] }), priced);
  const all = ruleBlocks(unselected.filterFile);
  assert.ok(all.some((block) => block.includes("/ Gnawed Jawbone")), "只填价格时应对所有有价物品生效");
  assert.ok(!all.some((block) => block.includes("Scroll of Wisdom")), "只填价格时低于下限的不应命中");
});

test("Most Popular uses the reciprocal quote and converts D, C and E before matching", () => {
  const examples = [
    ["lesser-jeweller-s-orb", "divine", 100, 10],
    ["greater-jeweller-s-orb", "chaos", 20, 0.5],
    ["greater-regal-orb", "exalted", 0.25, 4],
  ];
  const items = examples.map(([id]) => ({ id, name: data.ITEM_CATALOG.find((item) => item.id === id).marketKey }));
  const lines = examples.map(([id, maxVolumeCurrency, maxVolumeRate]) => ({ id, maxVolumeCurrency, maxVolumeRate, primaryValue: 1 }));
  delete lines[2].primaryValue;
  const { prices, rates } = parseExchange({ core: { primary: "divine", rates: { exalted: 1000, chaos: 100 } }, items, lines }, data.ITEM_CATALOG, snapshot.capturedAt);
  for (const [id, currency, rate, exalted] of examples) {
    assert.equal(prices[id].currency, currency);
    assert.equal(prices[id].amount, 1 / rate);
    assert.equal(pricing.toExalted(prices[id], rates), exalted);
  }
  const generated = generateFilter(profile({ skippedItemIds: [], rules: [makeRule({
    hidden: true,
    target: { itemIds: examples.map(([id]) => id), range: { max: { amount: 1, currency: "exalted" } } },
  })] }), { ...snapshot, rates, prices });
  const blocks = ruleBlocks(generated.filterFile);
  assert.equal(blocks.length, 1);
  assert.match(blocks[0], /^Hide .*Greater Jeweller/);
});

test("generated filter bytes stay stable when only the market timestamp changes", () => {
  const nextMarket = { ...snapshot, capturedAt: new Date(Date.parse(snapshot.capturedAt) + 60_000).toISOString() };
  const config = profile({ skippedItemIds: [] });
  const options = { includeMarketTimestamp: false };
  const first = generateFilter(config, snapshot, options);
  const second = generateFilter(config, nextMarket, options);
  assert.equal(first.filterFile, second.filterFile);
  assert.deepEqual(first.soundFiles, second.soundFiles);
  assert.notEqual(generateFilter(config, snapshot).filterFile, generateFilter(config, nextMarket).filterFile);
});

test("规则按列表顺序首个命中，后面的规则不覆盖", () => {
  const generated = generateFilter(
    profile({
      rules: [
        makeRule({ id: "first", name: "先匹配", target: { itemIds: ["divine-orb"] }, effects: { beam: "Red" } }),
        makeRule({ id: "second", name: "后匹配", target: { itemIds: ["divine-orb"] }, effects: { beam: "Blue" } }),
      ],
    }),
    snapshot,
  );
  const block = blockFor(generated.filterFile, "/ Divine Orb");
  assert.ok(block.includes("PlayEffect Red"));
  assert.ok(!block.includes("PlayEffect Blue"));
  assert.deepEqual(generated.appliedRules.map((entry) => entry.ruleId), ["first"]);
});

test("物品条件与价格条件可以单独关闭，都关闭的规则按停用处理", () => {
  const priced = withPrice(snapshot, "gnawed-jawbone", 0.5);
  const target = { itemIds: ["gnawed-jawbone"], range: { min: { amount: 1, currency: "divine" } } };
  const both = generateFilter(profile({ rules: [makeRule({ target })] }), priced);
  assert.ok(!ruleBlocks(both.filterFile).some((block) => block.includes("Gnawed Jawbone")), "交集不满足时不应命中");
  const itemsOnly = generateFilter(profile({ rules: [makeRule({ target: { ...target, priceEnabled: false } })] }), priced);
  assert.ok(ruleBlocks(itemsOnly.filterFile).some((block) => block.includes("Gnawed Jawbone")), "关闭价格条件后应按物品命中");
  const priceOnly = generateFilter(profile({ rules: [makeRule({ target: { ...target, itemEnabled: false } })] }), priced);
  const blocks = ruleBlocks(priceOnly.filterFile);
  assert.ok(blocks.some((block) => block.includes("Divine Orb")), "关闭物品条件后应按价格命中 1D 以上物品");
  assert.ok(!blocks.some((block) => block.includes("Gnawed Jawbone")), "价格条件仍然生效（骨骸低于 1D）");
  const neitherRule = makeRule({ target: { ...target, itemEnabled: false, priceEnabled: false } });
  const neither = generateFilter(validateProfile(profile({ rules: [neitherRule] })), priced);
  assert.equal(ruleBlocks(neither.filterFile).length, 0, "两个条件都关闭时规则不命中任何物品");
  // 按停用处理：不算进文件头的规则数，不报「没有命中任何物品」，一条规则都没启用时照常提示。
  const warnings = neither.safetyReport.warnings;
  assert.deepEqual(neither.appliedRules, []);
  assert.ok(!warnings.some((warning) => warning.includes("没有命中任何物品")));
  assert.ok(warnings.some((warning) => warning.startsWith("当前未启用规则")));
  assert.ok(neither.filterFile.includes("# Rules: 0 enabled /"));

  const active = makeRule({ id: "active", target: { itemIds: ["gnawed-jawbone"] } });
  const mixed = generateFilter(validateProfile(profile({ rules: [neitherRule, active] })), priced);
  assert.deepEqual(mixed.appliedRules.map((entry) => entry.ruleId), ["active"]);
  assert.ok(mixed.filterFile.includes("# Rules: 1 enabled /"));
});

test("隐藏是规则选项，隐藏块仍可带特效", () => {
  const generated = generateFilter(
    profile({ rules: [makeRule({ hidden: true, target: { itemIds: ["scroll-of-wisdom"] }, effects: { sound: { type: "builtin", id: 6, volume: 300 }, beam: "White" } })] }),
    snapshot,
  );
  const block = blockFor(generated.filterFile, "Hide # poe2-filter rule: rule-test / Scroll of Wisdom");
  assert.ok(block, "隐藏块缺失");
  assert.ok(block.includes("PlayAlertSound 6 300"));
  assert.ok(block.includes("PlayEffect White"));
});

test("跳过物品里的物品不参与任何规则", () => {
  const generated = generateFilter(
    profile({ skippedItemIds: ["divine-orb"], rules: [makeRule({ hidden: true, target: { range: { min: { amount: 1, currency: "exalted" } } } })] }),
    snapshot,
  );
  const blocks = ruleBlocks(generated.filterFile);
  assert.ok(!blocks.some((block) => block.includes("Divine Orb")), "跳过物品物品不应被规则命中");
  assert.ok(blocks.some((block) => block.includes("Chaos Orb")), "其他物品仍应被隐藏规则命中");
  assert.equal(generated.safetyReport.exclusionViolations.length, 0);
  assert.ok(generated.safetyReport.warnings.some((warning) => warning.includes("跳过物品")));
});

test("隐藏高价值物品会记录提醒列表供保存弹窗确认，但不阻断生成安装", () => {
  const generated = generateFilter(
    profile({ rules: [makeRule({ hidden: true, target: { itemIds: ["divine-orb"] } })] }),
    snapshot,
  );
  assert.equal(generated.safetyReport.passed, true);
  assert.deepEqual(generated.safetyReport.hiddenHighValueItems, ["Divine Orb"]);
});

test("缺少汇率时带价格条件的规则不生效，未匹配物品交由基础过滤器兜底", () => {
  const priceOnly = makeRule({ id: "price-only", target: { itemEnabled: false, range: { min: { amount: 1, currency: "exalted" } } } });
  const emptyMarket = { ...snapshot, rates: undefined, prices: {} };
  const only = generateFilter(profile({ rules: [priceOnly] }), emptyMarket);
  assert.equal(only.appliedRules.length, 0);
  assert.ok(only.safetyReport.warnings.some((warning) => warning.includes("缺少有效报价或汇率")));
  const withItems = generateFilter(profile({}), emptyMarket);
  assert.equal(withItems.appliedRules.length, 0);
});

test("快照赛季不一致时价格条件按关闭处理，纯价格规则不生效", () => {
  const priceOnly = makeRule({ id: "price-only", target: { itemEnabled: false, range: { min: { amount: 1, currency: "exalted" } } } });
  const generated = generateFilter(profile({ league: "Season A", rules: [priceOnly] }), snapshot);
  assert.equal(generated.appliedRules.length, 0);
  assert.ok(generated.filterFile.includes("# League: Season A"));
  assert.ok(generated.fileName.includes("season-a"));
  const right = generateFilter(profile({ league: "Standard" }), snapshot);
  assert.equal(right.appliedRules.length, 4);
});

test("默认价格档是普通的相邻区间，每件有报价的通货与材料只落进一档", () => {
  assert.deepEqual(DEFAULT_PROFILE.rules.map((rule) => [rule.target.range.min, rule.target.range.max ?? null]), [
    [{ amount: 1, currency: "exalted" }, { amount: 1, currency: "chaos" }],
    [{ amount: 1, currency: "chaos" }, { amount: 1, currency: "annulment" }],
    [{ amount: 1, currency: "annulment" }, { amount: 1, currency: "divine" }],
    [{ amount: 1, currency: "divine" }, null],
  ]);
  const blocks = ruleBlocks(generateFilter(profile({ skippedItemIds: [] }), snapshot).filterFile);
  const tierOf = new Map();
  for (const block of blocks) {
    const [, ruleId, itemName] = /^Show # poe2-filter rule: (\S+) \/ (.+)$/.exec(block.split("\n")[0]);
    assert.ok(!tierOf.has(itemName), itemName + " 落进了两档");
    tierOf.set(itemName, ruleId);
  }
  assert.equal(tierOf.get("Exalted Orb"), "default-exalted");
  assert.equal(tierOf.get("Chaos Orb"), "default-chaos");
  assert.equal(tierOf.get("Orb of Annulment"), "default-annulment");
  assert.equal(tierOf.get("Divine Orb"), "default-divine");
  // 区间是普通数值：把「混沌石价格档」的上限放宽到 1D，1 枚剥离石（100E）就归到它。
  const widened = DEFAULT_PROFILE.rules.map((rule) => (rule.id === "default-chaos" ? { ...rule, target: { ...rule.target, range: { min: rule.target.range.min, max: { amount: 1, currency: "divine" } } } } : rule));
  const edited = ruleBlocks(generateFilter(profile({ skippedItemIds: [], rules: widened }), snapshot).filterFile);
  assert.ok(edited.some((block) => block.startsWith("Show # poe2-filter rule: default-chaos / Orb of Annulment")));
  assert.ok(!edited.some((block) => block.includes("rule: default-annulment / Orb of Annulment")));
});

test("剥离石作为计价单位时按它的行情报价折算", () => {
  const point = { amount: 2, currency: "annulment" };
  assert.equal(pricing.toExalted(point, snapshot.rates, snapshot.prices), 200);
  assert.equal(pricing.toDivines(point, snapshot.rates, snapshot.prices), 0.2);
  assert.equal(pricing.toExalted(point, snapshot.rates, {}), undefined, "没有剥离石报价时无法换算");
  assert.equal(pricing.formatPrice(point, snapshot), "2 剥离石 ≈ 200 E");
  assert.equal(pricing.formatPrice({ amount: 1, currency: "annulment" }), "1 剥离石（等待行情）");
  assert.equal(pricing.formatPrice({ amount: 1.5, currency: "chaos" }), "1.5 C");
  const target = { range: { min: { amount: 1, currency: "annulment" }, max: { amount: 1, currency: "divine" } } };
  const blocks = ruleBlocks(generateFilter(profile({ rules: [makeRule({ target })] }), snapshot).filterFile);
  assert.ok(blocks.some((block) => block.includes("/ Orb of Annulment")));
  assert.ok(!blocks.some((block) => block.includes("/ Chaos Orb")), "1 枚混沌石（10E）低于 1 枚剥离石（100E）");
  assert.ok(!blocks.some((block) => block.includes("/ Divine Orb")), "上限不含 1D");
});

test("物品的单件价格按价值挑一种通货计价", () => {
  const quote = (itemId, amount, currency = "divine") => ({ itemId, amount, currency, confidence: 0.9, capturedAt: snapshot.capturedAt, source: "poe.ninja" });
  const market = { ...snapshot, prices: {
    "one-divine": quote("one-divine", 1),
    "half-divine": quote("half-divine", 0.5),
    "one-chaos": quote("one-chaos", 1 / 100),
    "half-chaos": quote("half-chaos", 1 / 200),
    "quoted-in-chaos": quote("quoted-in-chaos", 50, "chaos"),
    "quoted-in-exalted": quote("quoted-in-exalted", 3000, "exalted"),
  } };
  assert.deepEqual(pricing.itemPrice("one-divine", market), { amount: 1, currency: "divine" }, "1 D 起用神圣石");
  assert.deepEqual(pricing.itemPrice("half-divine", market), { amount: 50, currency: "chaos" }, "不到 1 D 用混沌石");
  assert.deepEqual(pricing.itemPrice("one-chaos", market), { amount: 1, currency: "chaos" }, "1 C 起用混沌石");
  assert.deepEqual(pricing.itemPrice("half-chaos", market), { amount: 5, currency: "exalted" }, "不到 1 C 用崇高石");
  assert.deepEqual(pricing.itemPrice("quoted-in-chaos", market), { amount: 50, currency: "chaos" }, "混沌石报价先折算成神圣石再挑通货");
  assert.deepEqual(pricing.itemPrice("quoted-in-exalted", market), { amount: 3, currency: "divine" }, "崇高石报价先折算成神圣石再挑通货");
  assert.deepEqual(pricing.itemPrice("third-divine", { ...market, prices: { "third-divine": quote("third-divine", 1 / 3) } }), { amount: 33.3, currency: "chaos" }, "折算出的数值保留三位有效数字");
  assert.equal(pricing.itemPrice("unquoted", market), undefined, "没有报价的物品没有价格");
  assert.equal(pricing.itemPrice("one-divine", { ...market, rates: undefined }), undefined, "没有汇率时不折算");
  for (const [currency, itemId] of Object.entries(pricing.CURRENCY_ITEMS)) {
    assert.ok(data.FILTER_ITEMS_BY_ID.get(itemId)?.iconUrl, `${currency} 的图标取自目录条目 ${itemId}`);
  }
});

test("锚点价格点读成计价单位", () => {
  const saved = {
    ...DEFAULT_PROFILE,
    rules: [{
      id: "default-chaos",
      name: "混沌石价格档",
      enabled: true,
      hidden: false,
      autoRange: true,
      followBaseline: true,
      target: {
        itemIds: [],
        range: {
          min: { amount: 1, currency: "exalted", referenceItemId: "chaos-orb" },
          max: { amount: 1, currency: "exalted", referenceItemId: "orb-of-annulment" },
        },
      },
      effects: {},
    }],
  };
  const [rule] = validateProfile(saved).rules;
  assert.deepEqual(rule.target.range, { min: { amount: 1, currency: "chaos" }, max: { amount: 1, currency: "annulment" } });
  assert.equal(rule.autoRange, undefined);
  assert.equal(rule.baselineEffectItemId, "chaos-orb", "默认价格档沿用基础过滤器里对应通货的样式");
  assert.equal(rule.followBaseline, undefined);
  // 单位必须是四种之一；没见过的单位直接报错。
  const bad = { ...DEFAULT_PROFILE, rules: [{ ...makeRule(), target: { range: { min: { amount: 1, currency: "annulment-orb" } } } }] };
  assert.throws(() => validateProfile(bad), /价格下限无效/);
});

test("未切割宝石按等级各自匹配、覆盖和跳过", () => {
  const levels = (ids) => ({ itemIds: ids, itemEnabled: true });
  const high = makeRule({ id: "high", name: "二十级", target: levels(["uncut-skill-gem-20"]), effects: { beam: "Red" } });
  const low = makeRule({ id: "low", name: "十九级", target: levels(["uncut-skill-gem-19"]), effects: { beam: "Blue" } });
  const separate = ruleBlocks(generateFilter(profile({ rules: [high, low] }), snapshot).filterFile);
  assert.equal(separate.length, 2);
  assert.match(separate[0], /^Show # poe2-filter rule: high \/ Uncut Skill Gem \(Level 20\)\n\tBaseType == "Uncut Skill Gem"\n\tGemLevel = 20\n\tPlayEffect Red$/);
  assert.match(separate[1], /BaseType == "Uncut Skill Gem"\n\tGemLevel = 19\n\tPlayEffect Blue$/);
  // 同一个等级被前面的规则覆盖；别的等级不受影响。
  const again = makeRule({ id: "again", name: "二十级", target: levels(["uncut-skill-gem-20"]), effects: { beam: "Green" } });
  const other = makeRule({ id: "other", name: "十九级", target: levels(["uncut-skill-gem-19"]), effects: { beam: "Green" } });
  const covered = generateFilter(profile({ rules: [high, again, other] }), snapshot);
  assert.deepEqual(covered.safetyReport.coveredRules, [{ ruleId: "again", ruleName: "二十级" }]);
  assert.deepEqual(covered.appliedRules.map((entry) => entry.ruleId), ["high", "other"]);
  assert.equal(ruleBlocks(covered.filterFile).length, 2);
  // 跳过物品只排除选中的那个等级。
  const all = ["uncut-skill-gem-20", "uncut-skill-gem-19", "uncut-skill-gem-1"];
  const skipped = ruleBlocks(generateFilter(profile({ skippedItemIds: ["uncut-skill-gem-20"], rules: [makeRule({ target: levels(all) })] }), snapshot).filterFile);
  assert.deepEqual(skipped.map((block) => block.match(/GemLevel = (\d+)/)[1]), ["19", "1"]);
  // 各等级有各自的报价：20 级够贵命中，19 级不够贵不命中，1 级没有报价不命中带价格条件的规则（交由基础过滤器兜底）。
  const market = withPrice(withPrice(snapshot, "uncut-skill-gem-20", 4), "uncut-skill-gem-19", 0.001);
  const priced = ruleBlocks(generateFilter(profile({ rules: [makeRule({ target: { ...levels(all), range: { min: { amount: 1, currency: "divine" } } } })] }), market).filterFile);
  assert.deepEqual(priced.map((block) => block.match(/GemLevel = (\d+)/)[1]), ["20"]);
  // 只填价格时同样逐级生成。
  const byPrice = ruleBlocks(generateFilter(profile({ rules: [makeRule({ target: { range: { min: { amount: 1, currency: "divine" } } } })] }), market).filterFile);
  assert.equal(byPrice.filter((block) => /Uncut Skill Gem \(Level 20\)/.test(block) && block.includes("GemLevel = 20")).length, 1);
  assert.ok(!byPrice.some((block) => /Uncut Skill Gem \(Level 1\)/.test(block)));
});

test("poe.ninja 的逐级未切割宝石报价按名字对上对应等级", () => {
  const names = ["Uncut Skill Gem (Level 19)", "Uncut Spirit Gem (Level 18)", "Uncut Support Gem (Level 3)"];
  const items = names.map((name) => ({ id: "ninja-" + name, name }));
  const lines = names.map((name, index) => ({ id: "ninja-" + name, maxVolumeCurrency: "exalted", maxVolumeRate: 1 / (index + 2), primaryValue: 1 }));
  const { prices } = parseExchange({ core: { primary: "divine", rates: { exalted: 1000, chaos: 100 } }, items, lines }, data.ITEM_CATALOG, snapshot.capturedAt);
  assert.deepEqual(Object.keys(prices).filter((id) => id.startsWith("uncut-")).sort(), ["uncut-skill-gem-19", "uncut-spirit-gem-18", "uncut-support-gem-3"]);
  assert.equal(prices["uncut-skill-gem-19"].amount, 2);
  assert.equal(prices["uncut-support-gem-3"].amount, 4);
});

test("自定义规则开启 Continue 时输出 Continue 且不覆盖后续规则", () => {
  const first = makeRule({ id: "first", name: "继续匹配", continue: true, target: { itemIds: ["divine-orb"] }, effects: { font: { fontSize: 45 } } });
  const second = makeRule({ id: "second", name: "后续高亮", target: { itemIds: ["divine-orb"] }, effects: { beam: "Red" } });
  const generated = generateFilter(validateProfile(profile({ rules: [first, second] })), snapshot);
  const blocks = ruleBlocks(generated.filterFile);
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^Show # poe2-filter rule: first \/ Divine Orb\n\tBaseType == "Divine Orb"\n\tSetFontSize 45\n\tContinue$/);
  assert.match(blocks[1], /^Show # poe2-filter rule: second \/ Divine Orb\n\tBaseType == "Divine Orb"\n\tPlayEffect Red$/);
  assert.deepEqual(generated.appliedRules.map((entry) => entry.ruleId), ["first", "second"]);
  assert.deepEqual(generated.safetyReport.coveredRules, []);

  // 整类合并 + Continue：自身成员不重复展开，但后续规则仍可继续生成。
  const amulets = data.CLASS_MATCH_BY_ID.get("base:class-amulets").members.map((item) => item.id);
  const whole = makeRule({ id: "whole", name: "全部项链", continue: true, target: { itemIds: amulets }, effects: { font: { fontSize: 40 } } });
  const single = makeRule({ id: "single", name: "单条项链", target: { itemIds: [amulets[0]] }, effects: { beam: "Blue" } });
  const chained = generateFilter(validateProfile(profile({ rules: [whole, single] })), snapshot);
  const chainedBlocks = ruleBlocks(chained.filterFile);
  assert.equal(chainedBlocks.length, 2);
  assert.ok(chainedBlocks[0].includes('Class == "Amulets"') && chainedBlocks[0].endsWith("\n\tContinue"));
  assert.ok(chainedBlocks[1].includes("# poe2-filter rule: single /") && !chainedBlocks[1].includes("\tContinue"));
  assert.deepEqual(chained.safetyReport.coveredRules, []);

  // continue: false 规范化时省略；非布尔值校验报错。
  const normalized = validateProfile(profile({ rules: [makeRule({ continue: false, target: { itemIds: ["divine-orb"] } })] }));
  assert.equal(normalized.rules[0].continue, undefined);
  assert.throws(() => validateProfile(profile({ rules: [makeRule({ continue: "yes", target: { itemIds: ["divine-orb"] } })] })), /无效规则/);
});

test("开启价格条件时，无行情报价物品不被价格规则命中，交由后续无价格规则或基础过滤器兜底", () => {
  const amulets = data.CLASS_MATCH_BY_ID.get("base:class-amulets").members.map((item) => item.id);
  const lowRange = { min: { amount: 0, currency: "exalted" }, max: { amount: 1.99, currency: "exalted" } };
  // 隐藏规则同时选中无报价装备基底、无报价通货、低价通货（1E）和高价通货（1000E），并开启 0 ~ 1.99 E 价格条件。
  const mixed = makeRule({
    id: "mixed-hide",
    hidden: true,
    target: { itemIds: [...amulets, "sanguar-resin", "exalted-orb", "divine-orb"], itemEnabled: true, priceEnabled: true, range: lowRange },
  });
  const generated = generateFilter(profile({ skippedItemIds: [], rules: [mixed] }), snapshot);
  const blocks = ruleBlocks(generated.filterFile);
  assert.ok(!blocks.some((block) => block.includes('Class == "Amulets"')), "无报价装备不应被带价格条件的隐藏规则命中");
  assert.ok(!blocks.some((block) => block.includes("/ Sanguar Resin")), "无报价通货不应被带价格条件的隐藏规则误隐藏");
  assert.ok(blocks.some((block) => block.includes("/ Exalted Orb")), "区间内的有报价通货命中");
  assert.ok(!blocks.some((block) => block.includes("/ Divine Orb")), "超出区间的有报价通货不命中");

  // 仅开启价格条件（物品条件关闭）时，同样只命中区间内有报价物品。
  const priceOnly = makeRule({
    id: "price-only-hide",
    hidden: true,
    target: { itemIds: amulets, itemEnabled: false, priceEnabled: true, range: lowRange },
  });
  const onlyBlocks = ruleBlocks(generateFilter(profile({ skippedItemIds: [], rules: [priceOnly] }), snapshot).filterFile);
  assert.ok(onlyBlocks.some((block) => block.includes("/ Exalted Orb")));
  assert.ok(!onlyBlocks.some((block) => block.includes('Class == "Amulets"')));
  assert.ok(!onlyBlocks.some((block) => block.includes(data.FILTER_ITEMS_BY_ID.get(amulets[0]).name)));
});

test("poe.ninja 行情兼容历史改名：旧名可定价到新物品，新旧同返及多次改名严格按最新名称优先", () => {
  const core = { primary: "divine", rates: { exalted: 1000, chaos: 100 } };
  // 1. 接口仅返回旧名 → 自动映射到新物品 ID，并在过滤器中生成最新 BaseType
  const oldOnly = parseExchange({
    core,
    items: [
      { id: "cc", name: "Crimson Copper" },
      { id: "cl", name: "Crimson Leather" },
      { id: "cs", name: "Crimson Silver" },
    ],
    lines: [
      { id: "cc", maxVolumeCurrency: "exalted", maxVolumeRate: 1 / 25, primaryValue: 0.025 },
      { id: "cl", maxVolumeCurrency: "exalted", maxVolumeRate: 1 / 5, primaryValue: 0.005 },
      { id: "cs", maxVolumeCurrency: "exalted", maxVolumeRate: 1 / 12, primaryValue: 0.012 },
    ],
  }, data.ITEM_CATALOG, snapshot.capturedAt);
  assert.equal(oldOnly.prices["sanguar-resin"]?.amount, 25);
  assert.equal(oldOnly.prices["sanguar-thread"]?.amount, 5);
  assert.equal(oldOnly.prices["sanguar-oil"]?.amount, 12);
  assert.equal(oldOnly.prices["crimson-copper"], undefined);

  const market = { ...snapshot, prices: { ...snapshot.prices, ...oldOnly.prices } };
  const rule = makeRule({
    id: "high-conquerors",
    target: { itemIds: ["sanguar-resin", "sanguar-thread", "sanguar-oil"], range: { min: { amount: 10, currency: "exalted" } } },
    effects: { beam: "Red" },
  });
  const blocks = ruleBlocks(generateFilter(profile({ skippedItemIds: [], rules: [rule] }), market).filterFile);
  assert.ok(blocks.some((block) => block.includes('BaseType == "Sanguar Resin"')));
  assert.ok(blocks.some((block) => block.includes('BaseType == "Sanguar Oil"')));
  assert.ok(!blocks.some((block) => block.includes('BaseType == "Sanguar Thread"')));
  assert.ok(!blocks.some((block) => block.includes("Crimson Copper")));

  // 2. 接口新旧同返（无论旧名在前还是在后）→ 严格取现名报价
  const bothOrders = [
    [
      { id: "new", name: "Sanguar Resin", rate: 1 / 30 },
      { id: "old", name: "Crimson Copper", rate: 1 / 99 },
    ],
    [
      { id: "old", name: "Crimson Copper", rate: 1 / 99 },
      { id: "new", name: "Sanguar Resin", rate: 1 / 30 },
    ],
  ];
  for (const entries of bothOrders) {
    const parsed = parseExchange({
      core,
      items: entries.map(({ id, name }) => ({ id, name })),
      lines: entries.map(({ id, rate }) => ({ id, maxVolumeCurrency: "exalted", maxVolumeRate: rate, primaryValue: 0.01 })),
    }, data.ITEM_CATALOG, snapshot.capturedAt);
    assert.equal(parsed.prices["sanguar-resin"]?.amount, 30);
  }

  // 3. 多次改名（C ← [B, A]）：同时返回 A 与 B 时，优先采用更近的 B；三者同返时采用 C
  const syntheticCatalog = [{
    id: "gamma-orb",
    name: "Gamma Orb",
    marketKey: "Gamma Orb",
    marketAliases: ["Beta Orb", "Alpha Orb"],
    priceable: true,
    ambiguous: false,
  }];
  const ab = parseExchange({
    core,
    items: [{ id: "b", name: "Beta Orb" }, { id: "a", name: "Alpha Orb" }],
    lines: [
      { id: "b", maxVolumeCurrency: "exalted", maxVolumeRate: 1 / 20, primaryValue: 0.02 },
      { id: "a", maxVolumeCurrency: "exalted", maxVolumeRate: 1 / 80, primaryValue: 0.08 },
    ],
  }, syntheticCatalog, snapshot.capturedAt, false);
  assert.equal(ab.prices["gamma-orb"]?.amount, 20);
});

test("基准通货与半开价格区间不受浮点往返误差影响（如 1 / 258.3 * 258.3 = 0.9999999999999999）", () => {
  // 真实触发 (1 / 258.3) * 258.3 < 1 的汇率组合
  const rates = { divineToChaos: 19.65, divineToExalted: 258.3, capturedAt: snapshot.capturedAt, source: "poe.ninja" };
  const parsed = parseExchange(
    { core: { primary: "divine", rates: { chaos: 19.65, exalted: 258.3 } }, items: [], lines: [] },
    data.ITEM_CATALOG,
    snapshot.capturedAt,
  );
  assert.deepEqual(
    ["exalted-orb", "chaos-orb", "divine-orb"].map((id) => [parsed.prices[id]?.amount, parsed.prices[id]?.currency]),
    [[1, "exalted"], [1, "chaos"], [1, "divine"]],
  );

  const lowRule = makeRule({
    id: "low",
    name: "低价",
    target: { itemIds: ["exalted-orb", "chaos-orb", "divine-orb"], range: { min: { amount: 0, currency: "exalted" }, max: { amount: 1, currency: "exalted" } } },
    effects: {},
  });
  const exaltedRule = makeRule({
    id: "default-exalted",
    name: "崇高石价格档",
    target: { itemIds: ["exalted-orb", "chaos-orb", "divine-orb"], range: { min: { amount: 1, currency: "exalted" }, max: { amount: 1, currency: "chaos" } } },
    effects: { beam: "White" },
  });
  const chaosRule = makeRule({
    id: "default-chaos",
    name: "混沌石价格档",
    target: { itemIds: ["exalted-orb", "chaos-orb", "divine-orb"], range: { min: { amount: 1, currency: "chaos" }, max: { amount: 1, currency: "divine" } } },
    effects: { beam: "Yellow" },
  });
  const divineRule = makeRule({
    id: "default-divine",
    name: "神圣石价格档",
    target: { itemIds: ["exalted-orb", "chaos-orb", "divine-orb"], range: { min: { amount: 1, currency: "divine" } } },
    effects: { beam: "Red" },
  });

  // 1. 新快照（本位币 1 E / 1 C / 1 D）
  const freshMarket = { ...snapshot, rates, prices: parsed.prices };
  // 2. 旧缓存快照（按神圣石 1 / 258.3 存，换算回崇高石会产生 0.9999999999999999）
  const legacyCachedMarket = {
    ...snapshot,
    rates,
    prices: {
      "exalted-orb": { itemId: "exalted-orb", amount: 1 / 258.3, currency: "divine", confidence: 0.9, capturedAt: snapshot.capturedAt, source: "poe.ninja" },
      "chaos-orb": { itemId: "chaos-orb", amount: 1 / 19.65, currency: "divine", confidence: 0.9, capturedAt: snapshot.capturedAt, source: "poe.ninja" },
      "divine-orb": { itemId: "divine-orb", amount: 1, currency: "divine", confidence: 0.9, capturedAt: snapshot.capturedAt, source: "poe.ninja" },
    },
  };

  for (const market of [freshMarket, legacyCachedMarket]) {
    const blocks = ruleBlocks(generateFilter(profile({ skippedItemIds: [], rules: [lowRule, exaltedRule, chaosRule, divineRule] }), market).filterFile);
    assert.ok(!blocks.some((block) => block.includes("rule: low / Exalted Orb")), "崇高石不应落入 < 1 E 低价规则");
    assert.ok(blocks.some((block) => block.includes("rule: default-exalted / Exalted Orb")), "崇高石应命中崇高石价格档");
    assert.ok(blocks.some((block) => block.includes("rule: default-chaos / Chaos Orb")), "混沌石应命中混沌石价格档");
    assert.ok(blocks.some((block) => block.includes("rule: default-divine / Divine Orb")), "神圣石应命中神圣石价格档");
  }
});