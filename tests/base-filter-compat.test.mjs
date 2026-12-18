import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { DEFAULT_PROFILE, cleanup, engine, generateOnBase, makeRule, snapshot, validateProfile } from "./helpers.mjs";

test.after(cleanup);

const build = (rules, league = "Standard", gameVersion = "1.0.0") => ({ ...DEFAULT_PROFILE, gameVersion, league, rules });
const rule = (id, itemIds) => makeRule({ id, name: id, target: { itemIds }, effects: { beam: "Blue" } });
const current = readFileSync("vendor/neversink/1.0.0/NeverSink's filter 2 - 2-SEMI-STRICT.filter", "utf8");
const legacy055 = readFileSync("vendor/neversink/0.5.5/NeverSink's filter 2 - 2-SEMI-STRICT.filter", "utf8");
const firstUseLine = (filter, className = "Socketable") =>
  filter.split("\n").findIndex((line) => new RegExp(`^\\s*Class\\b.*"${className}"`).test(line)) + 1;

test("各版本的参考版本号和各自内置 NeverSink 的文件头一致", () => {
  const header100 = current.match(/^#\s*VERSION:\s*(\S+)/m);
  assert.ok(header100, "内置 1.0.0 NeverSink 没有版本行");
  assert.equal(engine.NEVERSINK_REFERENCE_VERSION, header100[1]);
  assert.equal(engine.neversinkReferenceVersionFor("1.0.0"), header100[1]);

  const header055 = legacy055.match(/^#\s*VERSION:\s*(\S+)/m);
  assert.ok(header055, "内置 0.5.5 NeverSink 没有版本行");
  assert.equal(engine.neversinkReferenceVersionFor("0.5.5"), header055[1]);
});

test("1.0.0 和 0.5.5 内置的 NeverSink 里各自没有已改名或拆分的类别", () => {
  assert.deepEqual(Object.keys(engine.RENAMED_ITEM_CLASSES), ["Socketable", "Shields"]);
  assert.deepEqual(Object.keys(engine.renamedItemClassesFor("0.5.5")), ["Socketable"]);

  const out100 = generateOnBase(build([rule("orb", ["divine-orb"])], "Conquerors of Wraeclast"), current, { ...snapshot, league: "Conquerors of Wraeclast" });
  assert.deepEqual(out100.safetyReport.baselineIssues, []);
  assert.equal(out100.safetyReport.passed, true);
  assert.ok(!out100.safetyReport.warnings.some((line) => line.includes("NeverSink")), out100.safetyReport.warnings.join(" / "));

  const out055 = generateOnBase(build([rule("orb", ["divine-orb"])], "0.5.5", "0.5.5"), legacy055, { ...snapshot, league: "0.5.5" });
  assert.deepEqual(out055.safetyReport.baselineIssues, []);
  assert.equal(out055.safetyReport.passed, true);
  assert.ok(!out055.safetyReport.warnings.some((line) => line.includes("NeverSink")), out055.safetyReport.warnings.join(" / "));

  // 同名市场赛季 Standard 在 0.5.5 与 1.0.0 下按 gameVersion 独立隔离。
  const std055 = generateOnBase(build([rule("orb", ["rune-of-acrobatics"])], "Standard", "0.5.5"), legacy055, { ...snapshot, league: "Standard" });
  assert.deepEqual(std055.safetyReport.baselineIssues, []);
  assert.equal(std055.safetyReport.passed, true);
});

test("1.0.0 方案使用 0.5.5 旧基础过滤器（含 Shields）时：报出行号且不通过安全检查", () => {
  const out = generateOnBase(build([rule("orb", ["divine-orb"])], "Conquerors of Wraeclast"), legacy055, { ...snapshot, league: "Conquerors of Wraeclast" });
  assert.equal(out.safetyReport.passed, false);
  assert.ok(out.safetyReport.baselineIssues.some((msg) => msg.includes('"Shields"') && msg.includes("Tower Shields")), out.safetyReport.baselineIssues.join(" / "));
  assert.ok(out.safetyReport.warnings.some((entry) => entry.includes("NeverSink 0.10.4") && entry.includes(engine.neversinkReferenceVersionFor("1.0.0"))), out.safetyReport.warnings.join(" / "));
});

test("基础过滤器用了已改名的类别：报出行号，并且不通过安全检查", () => {
  const stale = [
    "# NeverSink's filter (fixture)", "# VERSION:  0.8.3", "",
    "Show # currency", "\tClass == \"Stackable Currency\"", "\tSetFontSize 40", "",
    "#\tClass == \"Socketable\"",
    "Show # runes", "\tClass == \"Socketable\"", "\tSetFontSize 40", "",
    "Show # more", "\tClass == \"Socketable\" \"Stackable Currency\"", "\tSetFontSize 42", "",
  ].join("\n");
  const output = generateOnBase(build([rule("orb", ["divine-orb"])]), stale, snapshot);
  const line = firstUseLine(output.filterFile);
  assert.ok(line > 1, "测试用的基础过滤器里应该有一条生效的 Socketable 条件");
  assert.deepEqual(output.safetyReport.baselineIssues, [
    `第 ${line} 行：物品类别 "Socketable" 已被游戏改名为 "Augment"，游戏会拒绝加载整份过滤器。基础过滤器需要更新到当前游戏版本。（共 2 行用了旧名字）`,
  ]);
  assert.equal(output.safetyReport.passed, false);
  assert.ok(output.safetyReport.warnings.some((entry) => entry.includes("NeverSink 0.8.3") && entry.includes(engine.NEVERSINK_REFERENCE_VERSION)), output.safetyReport.warnings.join(" / "));
});

test("报出的行号跟着最终文本走：规则越多，行号越大", () => {
  const stale = "Show # runes\n\tClass == \"Socketable\"\n\tSetFontSize 40\n";
  const short = generateOnBase(build([rule("orb", ["divine-orb"])]), stale, snapshot);
  const long = generateOnBase(build([rule("orb", ["divine-orb"]), rule("more", ["exalted-orb", "chaos-orb"])]), stale, snapshot);
  const shortLine = Number(/\d+/.exec(short.safetyReport.baselineIssues[0])[0]);
  const longLine = Number(/\d+/.exec(long.safetyReport.baselineIssues[0])[0]);
  assert.equal(shortLine, firstUseLine(short.filterFile));
  assert.equal(longLine, firstUseLine(long.filterFile));
  assert.ok(longLine > shortLine, `${longLine} 应该大于 ${shortLine}`);
});

test("不带引号、不带运算符的 Class 写法也能查出来；没有版本行的过滤器不提醒版本", () => {
  const other = "Show # runes\n\tClass Socketable\n\tSetFontSize 40\n";
  const output = generateOnBase(build([rule("orb", ["divine-orb"])]), other, snapshot);
  assert.equal(output.safetyReport.baselineIssues.length, 1);
  assert.ok(!output.safetyReport.warnings.some((entry) => entry.includes("NeverSink")), output.safetyReport.warnings.join(" / "));
});

test("没有基础过滤器时不会有基础过滤器的问题", () => {
  const output = generateOnBase(validateProfile(build([rule("orb", ["divine-orb"])])), null, snapshot);
  assert.deepEqual(output.safetyReport.baselineIssues, []);
});

test("1.0.0 基础过滤器用了已改名的 BaseType 时：报出行号并拦截；0.5.5 不受影响", () => {
  assert.deepEqual(engine.RENAMED_BASE_TYPES, {
    "Crimson Copper": "Sanguar Resin",
    "Crimson Leather": "Sanguar Thread",
    "Crimson Silver": "Sanguar Oil",
  });
  assert.deepEqual(engine.renamedBaseTypesFor("0.5.5"), {});

  const staleBase = [
    "# NeverSink's filter (fixture)", "# VERSION:  1.0.0", "",
    "#\tBaseType == \"Crimson Copper\"",
    "Show # old conquerors", "\tBaseType == \"Crimson Copper\" \"Crimson Leather\"", "\tSetFontSize 40", "",
    "Show # old conquerors 2", "\tBaseType == \"Crimson Copper\" \"Crimson Silver\"", "\tSetFontSize 38", "",
  ].join("\n");
  const out = generateOnBase(build([rule("orb", ["divine-orb"])], "Conquerors of Wraeclast"), staleBase, { ...snapshot, league: "Conquerors of Wraeclast" });
  assert.equal(out.safetyReport.passed, false);
  const copperLine = out.filterFile.split("\n").findIndex((line) => /^\s*BaseType\b.*"Crimson Copper"/.test(line)) + 1;
  assert.ok(copperLine > 1);
  assert.ok(out.safetyReport.baselineIssues.includes(
    `第 ${copperLine} 行：物品基底 "Crimson Copper" 已被游戏改名为 "Sanguar Resin"，游戏会拒绝加载整份过滤器。基础过滤器需要更新到当前游戏版本。（共 2 行用了旧名字）`,
  ), out.safetyReport.baselineIssues.join(" / "));
  assert.ok(out.safetyReport.baselineIssues.some((msg) => msg.includes('"Crimson Leather"') && msg.includes('"Sanguar Thread"')));
  assert.ok(out.safetyReport.baselineIssues.some((msg) => msg.includes('"Crimson Silver"') && msg.includes('"Sanguar Oil"')));
  assert.ok(out.safetyReport.warnings.some((entry) => entry.includes("NeverSink 1.0.0") && entry.includes("1.0.1a")));

  // 0.5.5 版本的改名基底表为空，不会误报
  const out055 = generateOnBase(build([rule("orb", ["divine-orb"])], "0.5.5", "0.5.5"), staleBase, { ...snapshot, league: "0.5.5" });
  assert.deepEqual(out055.safetyReport.baselineIssues, []);
});
