import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

async function loadLocale() {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [path.join(root, "lib", "locale.ts")],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "localeMod",
    target: "es2021",
  });
  return runInNewContext(bundle.text + "\nlocaleMod");
}

test("toTraditionalText 转换简体文案与 PoE2 繁体术语并保留英文代码", async () => {
  const { toTraditionalText } = await loadLocale();
  assert.equal(toTraditionalText("过滤器方案"), "過濾器方案");
  assert.equal(toTraditionalText("剥离石价格档"), "無效石價格檔");
  assert.equal(toTraditionalText("腾讯服集市词缀"), "騰訊服市集詞綴");
  assert.equal(toTraditionalText('Show BaseType == "Orb of Annulment"'), 'Show BaseType == "Orb of Annulment"');
  assert.equal(toTraditionalText("無效石"), "無效石");
});

test("toSimplifiedText 将繁体查询词还原为简体以支援搜寻", async () => {
  const { toSimplifiedText } = await loadLocale();
  assert.equal(toSimplifiedText("無效石"), "剥离石");
  assert.equal(toSimplifiedText("神聖石"), "神圣石");
  assert.equal(toSimplifiedText("Divine Orb"), "Divine Orb");
});

test("formatUiText 与 toCatalogLocale 依语系返回对应结果", async () => {
  const { formatUiText, toCatalogLocale } = await loadLocale();
  assert.equal(formatUiText("过滤器方案", "zh-CN"), "过滤器方案");
  assert.equal(formatUiText("过滤器方案", "zh-TW"), "過濾器方案");
  assert.equal(toCatalogLocale("zh-CN"), "cn");
  assert.equal(toCatalogLocale("zh-TW"), "tw");
});
