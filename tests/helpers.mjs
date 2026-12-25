import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const output = mkdtempSync(path.join(tmpdir(), "poe2-engine-"));
execFileSync(
  process.execPath,
  [
    "node_modules/typescript/bin/tsc",
    "lib/filter-engine.ts",
    "lib/catalog.ts",
    "lib/default-profile.ts",
    "lib/profile-validation.ts",
    "lib/rule-clipboard.ts",
    "lib/rule-id.ts",
    "lib/effect-labels.ts",
    "lib/saved-conditions.ts",
    "lib/trade-link.ts",
    "lib/stash-regex.ts",
    "lib/i18n/domain.ts",
    "lib/ai-engine.ts",
    "worker/tencent-market.ts",
    "worker/international-market.ts",
    "worker/unique-market.ts",
    "--outDir", output,
    "--module", "commonjs",
    "--target", "es2021",
    "--esModuleInterop",
    "--resolveJsonModule",
    "--skipLibCheck",
  ],
  { stdio: "pipe" },
);
// 行情适配器是现成的 ESM 模块，编译出来的国际服行情要引用它。
copyFileSync("worker/market-adapter.mjs", path.join(output, "worker/market-adapter.mjs"));

const core = require(path.join(output, "lib/filter-engine.js"));
const versions = require(path.join(output, "lib/versions.js"));
export const engine = { ...core, generateFilter: (profile, snapshot, options) =>
  core.generateFilter(profile, readFileSync(path.join("vendor/neversink", versions.resolveGameVersion(profile.league), core.baselineFileFor(profile)), "utf8"), snapshot, options)
};
export const { inspectBaseStyles: baseStyles, inspectBaseFilter, hiddenByOverlays, extractBaseCurrencyMappings } = require(path.join(output, "lib/baseline-effects.js"));
export const blocks = require(path.join(output, "lib/filter-blocks.js"));
export const overlays = require(path.join(output, "lib/base-overlays.js"));
export const { normalizeProfile } = require(path.join(output, "lib/profile.js"));
export const generateOnBase = core.generateFilter;
export const { validateProfile } = require(path.join(output, "lib/profile-validation.js"));
export const { searchCatalog } = require(path.join(output, "lib/catalog.js"));
export const { catalogIcons, categoryIcon, groupName, groupOrder, itemLabel } = require(path.join(output, "lib/catalog.js"));
export const pricing = require(path.join(output, "lib/pricing.js"));
export const data = require(path.join(output, "lib/data.js"));
export const itemRenames = require(path.join(output, "lib/item-renames.js"));
export const catalogView = require(path.join(output, "lib/catalog-view.js"));
export const DEFAULT_PROFILE = require(path.join(output, "lib/default-profile.js")).DEFAULT_PROFILE;
export const { newRuleId } = require(path.join(output, "lib/rule-id.js"));
export const ruleClipboard = require(path.join(output, "lib/rule-clipboard.js"));
export const ruleTarget = require(path.join(output, "lib/rule-target.js"));
export const effectLabels = require(path.join(output, "lib/effect-labels.js"));
export const savedConditions = require(path.join(output, "lib/saved-conditions.js"));
export const tradeLink = require(path.join(output, "lib/trade-link.js"));
export const stashRegex = require(path.join(output, "lib/stash-regex.js"));
export const stashRegexData = require(path.join(output, "lib/stash-regex-data.js"));
export const aiEngine = require(path.join(output, "lib/ai-engine.js"));
export const dropConditions = require(path.join(output, "lib/drop-conditions.js"));
export const cleanup = () => rmSync(output, { recursive: true, force: true });

export const DIVINE = 1000; // 1D = 1000E
const now = new Date().toISOString();
export const snapshot = {
  league: "Standard",
  source: "poe.ninja",
  capturedAt: now,
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
  rates: { divineToChaos: 100, divineToExalted: DIVINE, capturedAt: now, source: "poe.ninja" },
  prices: Object.fromEntries(
    [["exalted-orb", 1 / DIVINE], ["chaos-orb", 1 / 100], ["orb-of-annulment", 1 / 10], ["divine-orb", 1]].map(([itemId, amount]) => [
      itemId,
      { itemId, amount, currency: "divine", confidence: 0.9, capturedAt: now, source: "poe.ninja" },
    ]),
  ),
};

export const withPrice = (market, itemId, amountInDivine) => ({
  ...market,
  prices: {
    ...market.prices,
    [itemId]: { itemId, amount: amountInDivine, currency: "divine", confidence: 0.9, capturedAt: market.capturedAt, source: "poe.ninja" },
  },
});
export const itemByName = (name) => data.ITEM_CATALOG.find((item) => item.name === name);
export const blockFor = (filter, needle) => filter.split(/\n\n/).find((block) => block.includes(needle));
export const ruleBlocks = (filter) => filter.split(/\n\n/).filter((block) => /^(?:Show|Hide) # poe2-filter rule:/.test(block));
export const makeRule = (overrides = {}) => ({
  id: "rule-test",
  name: "测试规则",
  enabled: true,
  hidden: false,
  effects: {},
  target: { itemIds: [] },
  ...overrides,
});

export const tencent = require(path.join(output, "worker/tencent-market.js"));
export const international = require(path.join(output, "worker/international-market.js"));
export const marketQuotes = require(path.join(output, "worker/market-quotes.js"));
export const uniqueMarket = require(path.join(output, "worker/unique-market.js"));
