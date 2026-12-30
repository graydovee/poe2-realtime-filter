import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

async function loadEngine() {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [path.join(root, "scripts", "desktop-engine.ts")],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "desktopEngine",
    target: "es2021",
  });
  return runInNewContext(bundle.text + "\ndesktopEngine");
}

const engine = await loadEngine();
const call = (method, payload = {}) => JSON.parse(engine.dispatch(method, JSON.stringify(payload)));

test("catalogSearch 与 catalogCategories 返回有效目录条目和分类计数", () => {
  const cats = call("catalogCategories", { locale: "cn" });
  assert.ok(Array.isArray(cats.categories) && cats.categories.length >= 5);
  assert.ok(cats.categories.some((cat) => cat.path === "currency" && cat.count > 0));

  const found = call("catalogSearch", { query: "神圣石", category: "currency", limit: 10 });
  assert.ok(found.total >= 1);
  assert.ok(found.items.some((item) => item.id === "divine-orb" && item.priceable));
});

test("marketQuery 按本地行情快照折算崇高石与神圣石价格", () => {
  const snapshot = {
    server: "international",
    league: "Standard",
    capturedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    source: "poe.ninja",
    rates: { divineToChaos: 100, divineToExalted: 1000, capturedAt: "2026-01-01T00:00:00.000Z", source: "poe.ninja" },
    prices: {
      "divine-orb": { itemId: "divine-orb", amount: 1, currency: "divine", confidence: 1, capturedAt: "2026-01-01T00:00:00.000Z", source: "poe.ninja" },
      "chaos-orb": { itemId: "chaos-orb", amount: 10, currency: "exalted", confidence: 1, capturedAt: "2026-01-01T00:00:00.000Z", source: "poe.ninja" },
    },
  };
  const queried = call("marketQuery", { snapshot, itemIds: ["divine-orb", "chaos-orb"] });
  assert.equal(queried.available, true);
  assert.equal(queried.items.length, 2);
  assert.equal(queried.items[0].id, "divine-orb");
  assert.equal(queried.items[0].exalted, 1000);
  assert.equal(queried.items[1].id, "chaos-orb");
  assert.equal(queried.items[1].exalted, 10);

  const missing = call("marketQuery", { snapshot: null });
  assert.equal(missing.available, false);
});

test("regexListMods 与 regexBuild 返回词缀表、仓库正则和集市链接", () => {
  const listed = call("regexListMods", { item: "waystone", server: "tencent", limit: 15 });
  assert.equal(listed.item, "waystone");
  assert.equal(listed.locale, "cn");
  assert.ok(listed.mods.length > 0);
  assert.ok(Array.isArray(listed.props.thresholds) && listed.props.thresholds.length > 0);

  const modId = listed.mods[0].id;
  const built = call("regexBuild", {
    item: "waystone",
    server: "tencent",
    league: "Standard",
    conditions: {
      tier: [15, null],
      thresholds: { itemRarity: 50 },
      included: [{ id: modId }, { id: "missing-mod-id" }],
    },
  });
  assert.equal(built.dropped, 1);
  assert.ok(built.regex.text.length > 0);
  assert.equal(built.regex.limit, 250);
  assert.ok(built.trade.url.startsWith("https://poe.game.qq.com/trade2/search/poe2/Standard?q="));
});

test("defaultProfile 生成可通过 validate 的标准方案配置", () => {
  const withDefaults = call("defaultProfile", { server: "tencent", league: "0.5.5", useDefaultRules: true });
  const validated = call("validate", withDefaults);
  assert.equal(validated.server, "tencent");
  assert.equal(validated.league, "0.5.5");
  assert.equal(validated.rules.length, 4);

  const empty = call("defaultProfile", { server: "international", league: "Standard", useDefaultRules: false });
  assert.equal(empty.rules.length, 0);
});

test("expandRuleCategories 展开装备分类并自动过滤不支持未鉴定阶级的基底", () => {
  const expanded = call("expandRuleCategories", {
    rule: {
      name: "81 级 5 阶以上装备",
      enabled: true,
      hidden: false,
      baselineEffectItemId: "divine-orb",
      target: {
        itemEnabled: true,
        categoryPaths: ["equipment"],
        priceEnabled: false,
        dropConditions: {
          itemLevel: { enabled: true, bounds: [{ op: ">=", value: 81 }] },
          unidentifiedTier: { enabled: true, bounds: [{ op: ">=", value: 5 }] },
        },
      },
      effects: {},
    },
  });
  assert.ok(expanded.expandedCount > 500 && expanded.expandedCount <= 2000);
  assert.ok(Array.isArray(expanded.rule.target.categoryPaths) && expanded.rule.target.categoryPaths.length > 0);
  // 展开后的规则应直接通过 validateProfile 校验
  const profile = call("defaultProfile", { server: "tencent", league: "1.0.0", useDefaultRules: false });
  profile.rules.push({ id: "eq-t5", ...expanded.rule });
  const validated = call("validate", profile);
  assert.equal(validated.rules.length, 1);

  // 兼容误把分类路径放进 itemIds 的情况
  const inferred = call("expandRuleCategories", {
    rule: {
      name: "胸甲隐藏",
      enabled: true,
      hidden: true,
      target: { itemEnabled: true, itemIds: ["equipment/body-armour"], priceEnabled: false },
      effects: {},
    },
  });
  assert.ok(inferred.expandedCount > 20);
  assert.ok(!inferred.rule.target.itemIds.includes("equipment/body-armour"));
});

test("expandCategoryPaths 支持多选稀有度与鉴定状态过滤兼容物品", () => {
  const mixed = call("expandCategoryPaths", {
    categoryPaths: ["currency", "uniques/accessories/belts"],
    dropConditions: {
      rarity: { enabled: true, values: ["Magic", "Unique"] },
      identified: { enabled: true, value: false },
    },
  });
  assert.ok(mixed.itemIds.length > 0);
  assert.ok(mixed.itemIds.every((id) => id.startsWith("unique:")));
  assert.ok(mixed.skippedUnsupportedCount > 0);
});
