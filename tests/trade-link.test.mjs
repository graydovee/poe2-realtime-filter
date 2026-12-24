import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

// 集市链接的纯函数连同它的数据表打成一个包，在没有 DOM 的环境里执行。
async function load() {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [path.join(root, "lib", "trade-link.ts")],
    bundle: true, write: false, format: "iife", globalName: "trade", target: "es2021",
  });
  return runInNewContext(bundle.text + "\ntrade");
}
// 包是在 vm 里执行的，返回的对象先拷到本地再比较。
const plain = (value) => JSON.parse(JSON.stringify(value));
const buildQuery = async (item, server, conditions) => plain((await load()).buildTradeQuery(item, server, conditions));

const EMPTY = { thresholds: {}, roundToTen: false, match: "all", included: [], excluded: [] };

test("换界石的条件落在集市请求体的各个筛选组里，按价格升序", async () => {
  const { query, skipped } = await buildQuery("waystone", "international", {
    ...EMPTY,
    thresholds: { itemRarity: 100, packSize: 12 },
    tier: [15, 16],
    revives: [3, undefined],
    rarity: { selected: ["rare"], mode: "include" },
    corrupted: "exclude",
    price: { min: 1, max: 10, currencies: ["ex"] },
    included: [{ id: "MapMonsterAccuracy", min: 20, max: 30 }, { id: "MapPlayerEnfeeble" }],
    excluded: [{ id: "MapPlayerTemporalChains" }],
  });
  assert.deepEqual(query, {
    query: {
      status: { option: "securable" },
      filters: {
        type_filters: { filters: { category: { option: "map.waystone" }, rarity: { option: "rare" } } },
        map_filters: { filters: { map_iir: { min: 100 }, map_packsize: { min: 12 }, map_tier: { min: 15, max: 16 }, map_revives: { min: 3 } } },
        misc_filters: { filters: { corrupted: { option: "false" } } },
        trade_filters: { filters: { price: { min: 1, max: 10, option: "exalted" } } },
      },
      stats: [
        { type: "and", filters: [{ id: "explicit.stat_1588049749", value: { min: 20, max: 30 } }, { id: "explicit.stat_2029171424" }] },
        { type: "not", filters: [{ id: "explicit.stat_1629357380" }] },
      ],
    },
    sort: { price: "asc" },
    engine: "new",
  });
  assert.deepEqual(skipped, []);
});

test("词缀的数值范围：不限或就是全程时只要求词缀存在；一行两条词缀的是两条筛选；任一满足是 count 组", async () => {
  const { query } = await buildQuery("waystone", "international", {
    ...EMPTY,
    match: "any",
    included: [
      { id: "MapMonsterAccuracy", min: 10, max: 40 },
      { id: "MapMonsterLifeIncrease", min: 15 },
      { id: "MapMonsterCritIncrease" },
    ],
  });
  // 包是在 vm 里执行的，stat 筛选里的 value 是普通对象。
  assert.deepEqual(query.query.stats, [
    {
      type: "count",
      value: { min: 1 },
      filters: [
        { id: "explicit.stat_1588049749" },
        { id: "explicit.stat_95249895", value: { min: 15, max: 25 } },
        { id: "explicit.stat_2753083623" },
        { id: "explicit.stat_57326096" },
      ],
    },
  ]);
  // 一个端点超出词缀全程时收回到全程上。
  const clamped = await buildQuery("waystone", "international", { ...EMPTY, included: [{ id: "MapMonsterAccuracy", min: 5, max: 100 }] });
  assert.deepEqual(clamped.query.query.stats, [{ type: "and", filters: [{ id: "explicit.stat_1588049749" }] }]);
});

test("集市表达不了的条件不进请求体，列在 skipped 里：多选或排除的稀有度、多选的碑牌类型、剩余次数、集市没有的词缀", async () => {
  const { query, skipped } = await buildQuery("tablet", "tencent", {
    ...EMPTY,
    uses: [2, undefined],
    rarity: { selected: ["magic", "rare"], mode: "include" },
    type: { selected: ["type4", "type7"], mode: "include" },
    included: [{ id: "MapRareMonstersAdditionalModifierChance" }],
  });
  assert.deepEqual(query.query.filters, { type_filters: { filters: { category: { option: "map.tablet" } } } });
  assert.deepEqual(query.query.stats, []);
  assert.deepEqual(skipped, [
    { label: { tw: "稀有度", cn: "稀有度", us: "Rarity" } },
    { label: { tw: "剩餘次數", cn: "剩余次数", us: "Uses Remaining" } },
    { label: { tw: "碑牌類型", cn: "石板类型", us: "Tablet Type" } },
    { label: { tw: "地圖內的稀有怪物有#%滿溢機率獲得一條額外詞綴", cn: "地图中的稀有怪物有 #% 的溢出几率有一个额外词缀", us: "Rare Monsters in your Maps have #% overflow chance to have an additional Modifier" } },
  ]);
  // 排除的稀有度同样带不上。
  const excluded = await buildQuery("waystone", "international", { ...EMPTY, rarity: { selected: ["normal"], mode: "exclude" } });
  assert.deepEqual(excluded.skipped, [{ label: { tw: "換界石稀有度", cn: "引路石稀有度", us: "Waystone Rarity" } }]);
});

test("碑牌选了单一类型时按集市的基底名筛，两个服各用各的名字", async () => {
  const type = { selected: ["type4"], mode: "include" };
  assert.equal((await buildQuery("tablet", "international", { ...EMPTY, type })).query.query.type, "Breach Tablet");
  assert.equal((await buildQuery("tablet", "tencent", { ...EMPTY, type })).query.query.type, "裂隙石板");
});

test("价格的通货：一种直接写，崇高加神圣是集市的「崇高或神圣」，其余多选按崇高等价计", async () => {
  const price = async (currencies) => (await buildQuery("waystone", "international", { ...EMPTY, price: { max: 30, currencies } })).query.query.filters.trade_filters;
  assert.deepEqual(await price(["div"]), { filters: { price: { max: 30, option: "divine" } } });
  assert.deepEqual(await price(["div", "ex"]), { filters: { price: { max: 30, option: "exalted_divine" } } });
  assert.deepEqual(await price(["ch", "al", "va"]), { filters: { price: { max: 30 } } });
  const none = await buildQuery("waystone", "international", { ...EMPTY, price: { currencies: [] } });
  assert.equal(none.query.query.filters.trade_filters, undefined);
});

test("链接：两个服各自的站点，赛季和请求体都编码进地址", async () => {
  const { tradeSearchUrl } = await load();
  const query = { query: { status: { option: "securable" }, filters: { type_filters: { filters: { category: { option: "map.waystone" } } } }, stats: [] }, sort: { price: "asc" }, engine: "new" };
  const encoded = encodeURIComponent(JSON.stringify(query));
  assert.equal(tradeSearchUrl("international", "Forbidden Rites", query), "https://www.pathofexile.com/trade2/search/poe2/Forbidden%20Rites?q=" + encoded);
  assert.equal(tradeSearchUrl("tencent", "周年庆巅峰挑战（专家）", query), "https://poe.game.qq.com/trade2/search/poe2/" + encodeURIComponent("周年庆巅峰挑战（专家）") + "?q=" + encoded);
});

test("交易方式默认是即时买断，按集市自己的选项写", async () => {
  const { buildTradeQuery, TRADE_STATUSES } = await load();
  assert.deepEqual([...TRADE_STATUSES.map((entry) => entry.value)], ["securable", "available", "onlineleague", "online", "any"]);
  assert.equal(TRADE_STATUSES[0].label, "即时买断");
  assert.equal((await buildQuery("waystone", "international", EMPTY)).query.query.status.option, "securable");
  assert.equal(plain(buildTradeQuery("waystone", "international", EMPTY, "online")).query.query.status.option, "online");
});

test("高级模式：词缀组合按且、或、非落成集市的 stat 组，组与组之间全部满足", async () => {
  const { query, skipped } = await buildQuery("waystone", "international", {
    ...EMPTY,
    mode: "advanced",
    activeGroup: "3",
    groups: [
      { id: "1", type: "all", mods: [{ id: "MapMonsterAccuracy", min: 20, max: 30 }, { id: "MapPlayerEnfeeble" }] },
      { id: "2", type: "any", mods: [{ id: "MapMonsterPoisoning" }, { id: "MapMonsterBleeding", min: 10 }] },
      { id: "3", type: "not", mods: [{ id: "MapPlayerTemporalChains" }] },
      { id: "4", type: "any", mods: [] },
    ],
  });
  assert.deepEqual(query.query.stats, [
    { type: "and", filters: [{ id: "explicit.stat_1588049749", value: { min: 20, max: 30 } }, { id: "explicit.stat_2029171424" }] },
    { type: "count", value: { min: 1 }, filters: [{ id: "explicit.stat_95221307" }, { id: "explicit.stat_2506820610", value: { min: 10, max: 20 } }] },
    { type: "not", filters: [{ id: "explicit.stat_1629357380" }] },
  ]);
  assert.deepEqual(skipped, []);
  // 集市没有的词缀在组合里同样带不上，只列一次。
  const tablet = await buildQuery("tablet", "tencent", {
    ...EMPTY,
    mode: "advanced",
    groups: [{ id: "1", type: "any", mods: [{ id: "MapRareMonstersAdditionalModifierChance" }, { id: "MapRareMonstersAdditionalModifierChance" }] }],
  });
  assert.deepEqual(tablet.query.query.stats, []);
  assert.equal(tablet.skipped.length, 1);
});

test("集市赛季：选了的赛季还在集市的赛季表里就用它，否则用表里的第一个，也就是最新赛季", async () => {
  const { tradeLeague } = await load();
  const leagues = ["Forbidden Rites", "HC Forbidden Rites", "Runes of Aldur", "Standard", "Hardcore"];
  assert.equal(tradeLeague(leagues, undefined), "Forbidden Rites");
  assert.equal(tradeLeague(leagues, "Runes of Aldur"), "Runes of Aldur");
  assert.equal(tradeLeague(leagues, "HC Forbidden Rites"), "HC Forbidden Rites");
  // 上次选的赛季已经不在表里（新赛季开了）。
  assert.equal(tradeLeague(leagues, "Settlers of Kalguur"), "Forbidden Rites");
  assert.throws(() => tradeLeague([], "Standard"), /集市没有返回赛季/);
});
