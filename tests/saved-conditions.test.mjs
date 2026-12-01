import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

// 常用条件的纯函数连同词缀表和正则的拼装打成一个包，在没有 DOM 的环境里执行。
async function load(entry, name) {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [path.join(root, "lib", entry)],
    bundle: true, write: false, format: "iife", globalName: name, target: "es2021",
  });
  return runInNewContext(bundle.text + "\n" + name);
}
const saved = await load("saved-conditions.ts", "saved");
const regex = await load("stash-regex.ts", "regex");
const data = await load("stash-regex-data.ts", "data");

const plain = (value) => JSON.parse(JSON.stringify(value));
const conditions = (patch) => ({ thresholds: {}, roundToTen: false, mode: "simple", match: "all", included: [], excluded: [], groups: [], activeGroup: "", ...patch });
const [MOD, OTHER_MOD] = data.REGEX_ITEMS.waystone.mods.map((mod) => mod.id);

test("复原：文件里的条件经过 JSON 往返后，空端点还原成 undefined，缺的字段补齐，生成的正则和原来的一样", () => {
  const original = conditions({
    thresholds: { itemRarity: 30, packSize: undefined },
    roundToTen: true,
    tier: [15, undefined],
    revives: [undefined, 3],
    corrupted: "exclude",
    match: "any",
    included: [{ id: MOD, min: undefined, max: 20 }, { id: OTHER_MOD }],
  });
  const { conditions: restored, dropped } = saved.restoreConditions("waystone", plain(original));
  assert.equal(dropped, 0);
  assert.equal(restored.roundToTen, true);
  assert.equal(restored.match, "any");
  assert.equal(restored.corrupted, "exclude");
  assert.deepEqual(plain(restored.thresholds), { itemRarity: 30 });
  assert.deepEqual(plain(restored.tier), [15, null]);
  assert.equal(restored.tier[1], undefined);
  assert.equal(restored.revives[0], undefined);
  assert.equal(restored.revives[1], 3);
  assert.equal(restored.included[0].min, undefined);
  assert.equal(restored.included[0].max, 20);
  assert.equal(regex.buildRegex("waystone", "tw", restored).text, regex.buildRegex("waystone", "tw", original).text);
});

test("复原：早于条件模式的文件没有 mode、groups 这些字段，按简单模式补齐", () => {
  const { conditions: restored } = saved.restoreConditions("waystone", { included: [{ id: MOD }] });
  assert.equal(restored.mode, "simple");
  assert.equal(restored.match, "all");
  assert.deepEqual(plain(restored.groups), []);
  assert.equal(restored.activeGroup, "");
  assert.equal(restored.tier, undefined);
  assert.deepEqual(plain(restored.included), [{ id: MOD }]);
});

test("复原：丢掉词缀表里已经没有的词缀并计数，当前组指向不存在的组时改成最后一组", () => {
  const { conditions: restored, dropped } = saved.restoreConditions("waystone", {
    mode: "advanced",
    activeGroup: "9",
    included: [{ id: MOD }, { id: "Gone" }],
    excluded: [{ id: "Gone" }],
    groups: [{ id: "1", type: "all", mods: [{ id: MOD }, { id: "Gone" }] }, { id: "2", type: "not", mods: [] }],
  });
  assert.equal(dropped, 3);
  assert.deepEqual(plain(restored.included), [{ id: MOD }]);
  assert.deepEqual(plain(restored.excluded), []);
  assert.deepEqual(plain(restored.groups), [{ id: "1", type: "all", mods: [{ id: MOD }] }, { id: "2", type: "not", mods: [] }]);
  assert.equal(restored.activeGroup, "2");
});

test("复原：碑牌的词缀只认碑牌词缀表里的", () => {
  const tabletMod = data.REGEX_ITEMS.tablet.mods[0].id;
  const { conditions: restored, dropped } = saved.restoreConditions("tablet", { included: [{ id: tabletMod }, { id: MOD }] });
  assert.equal(dropped, 1);
  assert.deepEqual(plain(restored.included), [{ id: tabletMod }]);
});

test("摘要：简单模式写字缀数，高级模式写组数", () => {
  assert.equal(saved.describeSaved({ conditions: conditions({ included: [{ id: MOD }], excluded: [{ id: OTHER_MOD }] }) }), "简单 · 2 条词缀");
  assert.equal(saved.describeSaved({ conditions: conditions({ mode: "advanced", groups: [{ id: "1", type: "all", mods: [] }] }) }), "高级 · 1 组");
  assert.equal(saved.describeSaved({ conditions: {} }), "简单 · 0 条词缀");
});
