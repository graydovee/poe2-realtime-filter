import test from "node:test";
import assert from "node:assert/strict";
import {
  aiEngine, cleanup, data, dropConditions, effectLabels, generateOnBase, makeRule, overlays, pricing, ruleClipboard,
  savedConditions, snapshot, stashRegex, stashRegexData, tradeLink, validateProfile, DEFAULT_PROFILE,
} from "./helpers.mjs";

test.after(cleanup);

test("describeEffects 三种界面语言各自输出，默认 zh-CN 与旧行为一致", () => {
  const effects = { beam: "Red Temp", icon: "0 Blue Star", font: { fontSize: 40 }, sound: { type: "builtin", id: 3, volume: 100 } };
  assert.equal(effectLabels.describeEffects(effects), "红色光柱（临时） · 蓝色星形图标·大 · 字体 40号 / — / — / — · 音效 3");
  assert.equal(effectLabels.describeEffects(effects, "zh-TW"), "紅色光柱（臨時） · 藍色星形圖示·大 · 字體 40號 / — / — / — · 音效 3");
  assert.equal(effectLabels.describeEffects(effects, "en-US"), "Red Beam (Temp) · Blue Star Icon · Large · Font 40pt / — / — / — · Sound 3");
  assert.equal(effectLabels.describeEffects({}), "跟随基础过滤器");
  assert.equal(effectLabels.describeEffects({}, "zh-TW"), "跟隨基礎過濾器");
  assert.equal(effectLabels.describeEffects({}, "en-US"), "Follow Base Filter");
  assert.equal(effectLabels.describeIcon("1 Red Circle", "en-US"), "Red Circle · Medium");
});

test("颜色、图标形状、尺寸的名称按界面语言取", () => {
  assert.equal(effectLabels.beamColorName("Cyan", "zh-TW"), "青色");
  assert.equal(effectLabels.mapIconShapeName("Kite", "zh-TW"), "風箏");
  assert.equal(effectLabels.mapIconShapeName("Kite", "en-US"), "Kite");
  assert.equal(effectLabels.mapIconSizeName("2", "en-US"), "Small");
  assert.deepEqual(effectLabels.getMapIconSizes("en-US").map((entry) => entry.label), ["Large", "Medium", "Small"]);
  assert.equal(effectLabels.getBeamColors("en-US")[0].label, "Red");
});

test("describeSaved 与规则复制名三语", () => {
  const simple = { conditions: { mode: "simple", included: [{ id: "a" }, { id: "b" }], excluded: [{ id: "c" }], groups: [] } };
  const advanced = { conditions: { mode: "advanced", groups: [{}, {}] } };
  assert.equal(savedConditions.describeSaved(simple), "简单 · 3 条词缀");
  assert.equal(savedConditions.describeSaved(simple, "zh-TW"), "簡單 · 3 條詞綴");
  assert.equal(savedConditions.describeSaved(simple, "en-US"), "Simple · 3 mods");
  assert.equal(savedConditions.describeSaved(advanced, "en-US"), "Advanced · 2 groups");
  assert.equal(ruleClipboard.copiedRuleName("A", ["A"]), "A 副本");
  assert.equal(ruleClipboard.copiedRuleName("A", ["A"], "zh-TW"), "A 副本");
  assert.equal(ruleClipboard.copiedRuleName("A", ["A", "A Copy"], "en-US"), "A Copy 2");
});

test("集市交易方式与无法表达的条件按界面语言显示，服务器只决定站点", () => {
  assert.equal(tradeLink.getTradeStatusLabel("securable", "zh-CN"), "即时买断");
  assert.equal(tradeLink.getTradeStatusLabel("securable", "zh-TW"), "即時買斷");
  assert.equal(tradeLink.getTradeStatusLabel("any", "en-US"), "Any");
  assert.deepEqual(tradeLink.getTradeStatuses("en-US").map((entry) => entry.value), ["securable", "available", "onlineleague", "online", "any"]);
  const empty = { thresholds: {}, roundToTen: false, mode: "simple", match: "all", included: [], excluded: [], groups: [], activeGroup: "" };
  const { skipped } = tradeLink.buildTradeQuery("waystone", "international", { ...empty, rarity: { selected: ["normal"], mode: "exclude" } }, "securable", "en-US");
  assert.equal(tradeLink.getSkippedConditionLabel(skipped[0], "en-US"), "Waystone Rarity");
  assert.equal(tradeLink.getSkippedConditionLabel(skipped[0], "zh-TW"), "換界石稀有度");
  assert.equal(tradeLink.getSkippedConditionLabel(skipped[0], "zh-CN"), "引路石稀有度");
  assert.throws(() => tradeLink.tradeLeague([], undefined, "en-US"), /no leagues/);
  assert.throws(() => tradeLink.tradeLeague([], undefined, "zh-TW"), /沒有回傳/);
});

test("正则：英文 us 语言能生成与 cn/tw 同结构的搜索串", () => {
  const conditions = { ...stashRegex.EMPTY_CONDITIONS, tier: [10, 16], rarity: { selected: ["rare"], mode: "include" }, thresholds: { itemRarity: 60 } };
  const us = stashRegex.buildRegex("waystone", "us", conditions);
  assert.ok(us.text.includes("tier"), us.text);
  assert.ok(us.text.includes("y: r"), us.text);
  const cn = stashRegex.buildRegex("waystone", "cn", conditions);
  const tw = stashRegex.buildRegex("waystone", "tw", conditions);
  assert.equal(cn.blocks.length, us.blocks.length);
  assert.equal(tw.blocks.length, us.blocks.length);
  assert.equal(stashRegexData.defaultRegexLocale("en-US"), "us");
  assert.equal(stashRegexData.defaultRegexLocale("zh-TW"), "tw");
  assert.equal(stashRegexData.defaultRegexLocale("zh-CN"), "cn");
  assert.equal(stashRegexData.getRegexItemLabel("tablet", "en-US"), "Tablet");
  assert.equal(stashRegexData.getRegexItemLabel("waystone", "zh-TW"), "換界石");
  assert.equal(stashRegexData.getRegexLocaleLabel("us", "zh-CN"), "English");
  assert.throws(() => stashRegex.atLeastRegex(0, false, "en-US"), /greater than 0/);
});

test("regexListMods / regexBuild / defaultProfile 的语言不再绑死服务器", () => {
  const byUi = aiEngine.regexListMods({ item: "waystone", server: "tencent", uiLocale: "en-US", limit: 3 });
  assert.equal(byUi.locale, "us");
  assert.equal(byUi.label, "Waystone");
  assert.ok(byUi.mods[0].text.length > 0);
  const explicit = aiEngine.regexListMods({ item: "waystone", server: "tencent", locale: "tw", uiLocale: "en-US" });
  assert.equal(explicit.locale, "tw");
  assert.equal(aiEngine.regexListMods({ item: "tablet", server: "international" }).locale, "tw");
  assert.equal(aiEngine.regexBuild({ item: "tablet", server: "international", uiLocale: "zh-CN" }).locale, "cn");
  assert.equal(aiEngine.defaultProfile({ server: "tencent", uiLocale: "en-US" }).locale, "us");
  const localized = aiEngine.defaultProfile({ server: "international", uiLocale: "en-US" });
  assert.equal(localized.rules[0].name, "Exalted Tier");
  assert.equal(aiEngine.defaultProfile({ server: "international" }).rules[0].name, "崇高石价格档");
  assert.throws(() => aiEngine.regexBuild({ item: "bad", uiLocale: "en-US" }), /Unknown regex item/);
});

test("掉落条件、价格单位、强度的本地化标签", () => {
  assert.equal(data.getStrictnessLabel(3), "严格");
  assert.equal(data.getStrictnessLabel(3, "zh-TW"), "嚴格");
  assert.equal(data.getStrictnessLabel(3, "en-US"), "Strict");
  assert.equal(pricing.getPriceUnitName("divine", "en-US"), "Divine Orb");
  assert.equal(pricing.formatUnit({ amount: 2, currency: "annulment" }, "en-US"), "2 Orb of Annulment");
  assert.equal(pricing.formatUnit({ amount: 2, currency: "annulment" }), "2 剥离石");
  assert.deepEqual(dropConditions.summarizeDrop({ stackSize: { enabled: true, bounds: [{ op: ">=", value: 5 }] }, rarity: { enabled: true, value: "Rare" } }, "en-US"), ["Stack Size >= 5", "Rare"]);
});

test("filter-engine 警告、基础规则失效原因和校验错误三语", () => {
  const profile = (rules, extra = {}) => ({ ...DEFAULT_PROFILE, rules, ...extra });
  const expected = {
    "zh-CN": "当前未启用规则，所有物品使用游戏默认显示。",
    "zh-TW": "目前未啟用規則，所有物品使用遊戲預設顯示。",
    "en-US": "No rules are enabled; all items will use game default display.",
  };
  const standalone = (locale) => generateOnBase(profile([]), null, snapshot, { uiLocale: locale }).safetyReport.warnings[0];
  assert.equal(standalone("zh-CN"), expected["zh-CN"]);
  assert.equal(standalone("zh-TW"), expected["zh-TW"]);
  assert.equal(standalone("en-US"), expected["en-US"]);

  const overlay = { id: "o1", baseName: "A", conditions: ["Class == \"Foo\""], enabled: true, effects: {} };
  const state = { state: "invalid", reason: "noBase" };
  assert.equal(overlays.overlayWarnings([overlay], new Map([["o1", state]]), undefined)[0], "1 处对基础规则的修改不生效：方案没有选择基础过滤器。");
  assert.equal(overlays.overlayWarnings([overlay], new Map([["o1", state]]), undefined, "en-US")[0], "1 base rule edit is inactive: No base filter is selected for this scheme.");
  assert.equal(overlays.overlayWarnings([overlay], new Map([["o1", state]]), undefined, "zh-TW")[0], "1 處對基礎規則的修改不生效：方案沒有選擇基礎過濾器。");
  assert.equal(overlays.conditionLineIssue("", "en-US"), "Condition cannot be empty");
  assert.equal(overlays.conditionLineIssue("", "zh-TW"), "條件不能為空");

  const bad = { ...DEFAULT_PROFILE, rules: [makeRule({ name: "" })] };
  assert.throws(() => validateProfile(bad), /规则名称需要1–100个字符/);
  assert.throws(() => validateProfile(bad, "zh-TW"), /規則名稱需要/);
  assert.throws(() => validateProfile(bad, "en-US"), /Rule name must be 1–100 characters/);
});
