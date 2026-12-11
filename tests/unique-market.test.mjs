import test from "node:test";
import assert from "node:assert/strict";
import { cleanup, data, international, marketQuotes, pricing, snapshot, tencent, uniqueMarket } from "./helpers.mjs";

import { NINJA_TYPES } from "../worker/market-adapter.mjs";

test.after(cleanup);

const { parseStash, UNIQUE_SOURCE } = uniqueMarket;

const now = Date.parse("2026-11-29T04:00:00Z");
const capturedAt = "2026-11-29T03:00:00.000Z";
const quoteTime = "Fri, 27 Nov 2026 00:00:00 GMT";
const catalog = [...data.ITEM_CATALOG, ...data.UNIQUE_ITEMS];
const core = { primary: "divine", rates: { exalted: 500, chaos: 8 } };
const line = (name, baseType, primaryValue, listingCount, extra = {}) => ({ name, baseType, primaryValue, listingCount, corrupted: false, ...extra });
const quote = (id, amount, currency = "divine", at = capturedAt) => ({ itemId: id, amount, currency, confidence: 0.9, capturedAt: at, source: UNIQUE_SOURCE });

test("传奇挂牌：腐化、挂牌太少和停在最低挂单价的行不采用", () => {
  const parsed = parseStash({ core, lines: [
    line("Temporalis", "Silk Robe", 3485, 10),
    line("Mageblood", "Utility Belt", 200, 3798),
    // 最低挂单价是 1 枚崇高石，按响应里的汇率是 0.002 神圣石。
    line("Cloak of Flame", "Silk Robe", 0.002, 305),
    line("Redbeak", "Shortsword", 7245, 2),
    line("Voices", "Sapphire", 664.3, 106, { corrupted: true }),
    line("Winter's Bite", "Glass Shank", 46102000, 1),
  ] }, catalog, capturedAt);
  assert.deepEqual(Object.keys(parsed.prices).sort(), ["unique:silk-robe:temporalis", "unique:utility-belt:mageblood"]);
  assert.deepEqual(parsed.prices["unique:utility-belt:mageblood"], {
    itemId: "unique:utility-belt:mageblood", amount: 200, currency: "divine", confidence: 0.9, capturedAt, source: UNIQUE_SOURCE,
  });
  // 响应里出现过的传奇都在覆盖范围内，没有报价的也清掉原来的报价。
  assert.ok(parsed.covered.includes("unique:silk-robe:cloak-of-flame") && parsed.covered.includes("unique:sapphire:voices"));
  assert.ok(!parsed.covered.includes("unique:diamond:megalomaniac"));
  // 计价通货不认识、或者没有 lines 的响应不产出报价。
  assert.deepEqual(parseStash({ lines: [] }, catalog, capturedAt), { prices: {}, covered: [] });
  assert.deepEqual(parseStash({ core: { primary: "mirror" }, lines: [line("Mageblood", "Utility Belt", 1, 99)] }, catalog, capturedAt), { prices: {}, covered: [] });
  // 目录里没有的传奇（例如符文锻造出来的衍生基底）不产出报价。  assert.deepEqual(parseStash({ core, lines: [line("Temporalis", "Runemastered Silk Robe", 5360, 9)] }, catalog, capturedAt), { prices: {}, covered: [] });
});

test("传奇挂牌：目录里的基底名和 poe.ninja 对不上时，用同名其它基底里挂牌最多的一行", () => {
  const parsed = parseStash({ core, lines: [
    line("Tabula Rasa", "Runeforged Garment", 27.6, 23),
    line("Tabula Rasa", "Garment", 3, 302),
    line("Kalandra's Touch", "Some Other Base", 50, 20),
    line("Kalandra's Touch", "Another Base", 80, 5),
    // 自己的基底上有行就不借用别的基底：哪怕那一行已经掉到最低挂单价。
    line("Temporalis", "Runemastered Silk Robe", 5360, 9),
    line("Temporalis", "Silk Robe", 0.002, 4000),
  ] }, catalog, capturedAt);
  assert.equal(parsed.prices["unique:garment:tabula-rasa"].amount, 3);
  assert.ok(!parsed.covered.includes("unique:garment:skin-of-the-loyal"));
  assert.equal(parsed.prices["unique:ring:kalandra-s-touch"].amount, 50);
  // 同一基底上的其它传奇不受影响。
  assert.ok(!parsed.covered.includes("unique:ring:eshtera-s-path"));
  assert.equal(parsed.prices["unique:silk-robe:temporalis"], undefined);
  assert.ok(parsed.covered.includes("unique:silk-robe:temporalis"));
});

test("新的传奇挂牌替换上一次的：掉到最低挂单价的传奇不再带着旧价，其它类型和通货不受影响", () => {
  const old = {
    prices: {
      "unique:utility-belt:mageblood": quote("unique:utility-belt:mageblood", 200, "divine", "2026-11-28T00:00:00.000Z"),
      "unique:silk-robe:temporalis": quote("unique:silk-robe:temporalis", 3485, "divine", "2026-11-28T00:00:00.000Z"),
      "divine-orb": snapshot.prices["divine-orb"],
    },
    rates: snapshot.rates,
  };
  const parsed = marketQuotes.stashQuotes({
    UniqueAccessories: { body: { core, lines: [line("Mageblood", "Utility Belt", 0.002, 9000)] }, quoteTime },
  }, catalog, now);
  const next = marketQuotes.mergeStashQuotes(old, parsed);
  assert.equal(next.prices["unique:utility-belt:mageblood"], undefined);
  assert.equal(next.prices["unique:silk-robe:temporalis"].amount, 3485);
  assert.equal(next.prices["divine-orb"], old.prices["divine-orb"]);
  assert.equal(next.rates, old.rates);
  // 没有可用报价时间的类型跳过，原来的报价留着。
  const broken = marketQuotes.stashQuotes({ UniqueArmours: { body: { core, lines: [line("Temporalis", "Silk Robe", 1, 9000)] } } }, catalog, now);
  assert.deepEqual(broken, []);
  const fresh = marketQuotes.mergeStashQuotes(old, marketQuotes.stashQuotes({
    UniqueAccessories: { body: { core, lines: [line("Mageblood", "Utility Belt", 180, 3798)] }, quoteTime },
  }, catalog, now));
  assert.equal(fresh.prices["unique:utility-belt:mageblood"].amount, 180);
});

test("国服赛季对应国际服赛季：名字对得上的用它，其余用国际服当前赛季", () => {
  const leagues = {
    leagues: [
      { id: "Forbidden Rites", label: "Forbidden Rites", hardcore: false, permanent: false },
      { id: "Runes of Aldur", label: "Runes of Aldur", hardcore: false, permanent: false },
      { id: "Standard", label: "Standard", hardcore: false, permanent: true },
    ],
    defaultLeague: "Forbidden Rites", capturedAt, expiresAt: capturedAt,
  };
  assert.equal(tencent.referenceLeague("RunesofAldur", leagues), "Runes of Aldur");
  assert.equal(tencent.referenceLeague("standard", leagues), "Standard");
  // 0.5.5 在 versions.json 里登记了对应的国际服赛季别名 Runes of Aldur；未知赛季退回国际服当前赛季。
  assert.equal(tencent.referenceLeague("0.5.5", leagues), "Runes of Aldur");
  assert.equal(tencent.referenceLeague("", leagues), "Forbidden Rites");
});

test("腾讯服的快照带上国际服的传奇报价，按国服的神圣石汇率折算成崇高石", () => {
  const at = "2026-11-23 11:00:00";
  const row = (engname, latest_buy1, currency_unit) => ({ engname, latest_buy1, latest_sell1: 0, currency_unit, latest_datetime: at, error: false });
  const body = [{ items: [row("Divine Orb", 100, "e"), row("Chaos Orb", 2, "e"), row("Lesser Jeweller's Orb", 0.15, "e")] }];
  const input = { league: "0.5.5", body, lifetime: 3600000 };
  const tencentNow = Date.parse("2026-11-23T04:00:00Z");
  const plain = tencent.tencentSnapshot(input, catalog, tencentNow).snapshot;
  assert.equal(plain.uniqueLeague, undefined);
  const { snapshot: result, quotes } = tencent.tencentSnapshot({
    ...input,
    stash: { UniqueAccessories: { body: { core, lines: [line("Mageblood", "Utility Belt", 2, 3798)] }, quoteTime: "Fri, 20 Nov 2026 00:00:00 GMT" } },
    stashLeague: "Forbidden Rites",
  }, catalog, tencentNow);
  // 2 神圣石，国服 1 神圣石 = 100 崇高石。
  assert.equal(result.prices["unique:utility-belt:mageblood"].amount, 200);
  assert.equal(result.prices["unique:utility-belt:mageblood"].currency, "exalted");
  assert.equal(result.uniqueLeague, "Forbidden Rites");
  assert.equal(result.source, "poecurrency.top PoE2");
  // 缓存里留着换算前的报价和它的来源。
  assert.equal(quotes.prices["unique:utility-belt:mageblood"].amount, 2);
  assert.equal(quotes.prices["unique:utility-belt:mageblood"].currency, "divine");
  assert.equal(result.rates.divineToChaos, 50);
  // 传奇报价一个都没有时不记参考赛季。
  const empty = tencent.tencentSnapshot({ ...input, stash: { UniqueAccessories: { body: { lines: [] }, quoteTime } }, stashLeague: "Forbidden Rites" }, catalog, tencentNow);
  assert.equal(empty.snapshot.uniqueLeague, undefined);
  assert.equal(empty.snapshot.prices["unique:utility-belt:mageblood"], undefined);
});

test("国际服的快照合并传奇挂牌；取自别的赛季时记下那个赛季，来源的显示文字跟着变", () => {
  const payload = (kind) => ({
    quoteTime,
    body: {
      core: { primary: "divine", rates: { exalted: 1000, chaos: 25 } },
      items: kind === "Currency" ? [{ id: "d", name: "Divine Orb" }] : [],
      lines: kind === "Currency" ? [{ id: "d", primaryValue: 1 }] : [],
    },
  });
  const payloads = Object.fromEntries(NINJA_TYPES.map((kind) => [kind, payload(kind)]));
  const stash = { UniqueArmours: { body: { core, lines: [line("Temporalis", "Silk Robe", 3485, 10)] }, quoteTime } };
  const input = { payloads, stash, lifetime: 3600000 };
  const same = international.internationalSnapshot({ ...input, league: "Runes of Aldur", stashLeague: "Runes of Aldur" }, catalog, now).snapshot;
  assert.equal(same.prices["unique:silk-robe:temporalis"].amount, 3485);
  assert.equal(same.uniqueLeague, undefined);
  assert.equal(pricing.marketSource(same), "poe.ninja PoE2 exchange (Most Popular)");
  const fallback = international.internationalSnapshot({ ...input, league: "Standard", stashLeague: "Forbidden Rites" }, catalog, now).snapshot;
  assert.equal(fallback.uniqueLeague, "Forbidden Rites");
  assert.equal(pricing.marketSource(fallback), "poe.ninja PoE2 exchange (Most Popular)，传奇报价来自 poe.ninja Forbidden Rites");
  // 传奇类型没有可用的报价时间时只缺传奇报价，通货的快照照常生成。
  const broken = international.internationalSnapshot({
    ...input, league: "Standard", stash: { UniqueArmours: { body: { core, lines: [line("Temporalis", "Silk Robe", 3485, 10)] } } }, stashLeague: "Forbidden Rites",
  }, catalog, now).snapshot;
  assert.equal(broken.prices["unique:silk-robe:temporalis"], undefined);
  assert.equal(broken.uniqueLeague, undefined);
  assert.equal(broken.prices["divine-orb"].amount, 1);
});
