import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  blockFor,
  blocks,
  cleanup,
  data,
  DEFAULT_PROFILE,
  engine,
  extractBaseCurrencyMappings,
  generateOnBase,
  makeRule,
  normalizeProfile,
  ruleBlocks,
  snapshot,
  validateProfile,
} from "./helpers.mjs";

test.after(cleanup);

const { generateFilter } = engine;
const { parseFilterBlocks } = blocks;
const profile = (patch) => ({ ...DEFAULT_PROFILE, ...patch });

test("统一音效：启用时在顶部生成双槽 Continue 块，覆盖价格档与固定音效自定义规则", () => {
  const manualDivineRule = makeRule({
    id: "manual-divine",
    name: "手动神圣石规则",
    target: { itemIds: ["divine-orb"], itemEnabled: true },
    effects: { beam: "Red", sound: { type: "builtin", id: 1, volume: 250 } },
  });
  const p = validateProfile(profile({
    rules: [manualDivineRule, ...DEFAULT_PROFILE.rules],
    unifiedSounds: {
      enabled: true,
      entries: [
        { id: "us-divine", enabled: true, itemIds: ["divine-orb"], sound: { type: "custom", fileName: "divine.mp3", volume: 240 } },
        { id: "us-exalt", enabled: true, itemIds: ["exalted-orb"], sound: { type: "builtin", id: 6, volume: 280, positional: true } },
      ],
    },
  }));

  const generated = generateFilter(p, snapshot, { distinguishCustom: true });
  assert.equal(generated.safetyReport.passed, true);

  // 1. 顶部双槽 Continue 块
  const topCustom = blockFor(generated.filterFile, "# poe2-filter unified-sound: divine.mp3");
  assert.ok(topCustom, "缺少神圣石统一音效顶部 Continue 块");
  assert.match(topCustom, /\tBaseType == "Divine Orb"/);
  assert.match(topCustom, /\tPlayAlertSound None/);
  assert.match(topCustom, /\tCustomAlertSound "@poe2rf-custom\/divine\.mp3" 240/);
  assert.ok(topCustom.endsWith("\tContinue"));

  const topBuiltin = blockFor(generated.filterFile, "# poe2-filter unified-sound: builtin-6");
  assert.ok(topBuiltin, "缺少崇高石统一音效顶部 Continue 块");
  assert.match(topBuiltin, /\tBaseType == "Exalted Orb"/);
  assert.match(topBuiltin, /\tPlayAlertSoundPositional 6 280/);
  assert.match(topBuiltin, /\tCustomAlertSound "None"/);
  assert.ok(topBuiltin.endsWith("\tContinue"));

  // 2. 统一音效块必须排在自定义规则块之前
  assert.ok(
    generated.filterFile.indexOf("# poe2-filter unified-sound: divine.mp3")
      < generated.filterFile.indexOf("# poe2-filter rule: manual-divine"),
  );

  // 3. 命中统一音效的固定规则和价格档规则不再输出覆盖它的音效指令；未设置统一音效的混沌石仍保留价格档音效
  const divineRuleBlock = blockFor(generated.filterFile, "# poe2-filter rule: manual-divine / Divine Orb");
  assert.ok(divineRuleBlock.includes("\tPlayEffect Red"));
  assert.ok(!/AlertSound/.test(divineRuleBlock), "神圣石固定规则不应输出自身音效覆盖统一音效");

  const exaltTierBlock = blockFor(generated.filterFile, "# poe2-filter rule: default-exalted / Exalted Orb");
  assert.ok(exaltTierBlock.includes("\tPlayEffect White"));
  assert.ok(!/AlertSound/.test(exaltTierBlock), "崇高石价格档不应输出基础音效覆盖统一音效");

  const chaosTierBlock = blockFor(generated.filterFile, "# poe2-filter rule: default-chaos / Chaos Orb");
  assert.ok(chaosTierBlock.includes("\tPlayAlertSound 2 300"), "未配置统一音效的混沌石保持原有价格档音效");
  assert.ok(generated.soundFiles.includes("@poe2rf-custom/divine.mp3"));
});

test("统一音效：与基础过滤器多基底块、宽泛 Class 块、AreaLevel 分支及 Hide 规则的无损冲突消解", () => {
  const baseText = [
    "# Custom Base",
    "Show # leveling currency",
    '\tClass == "Stackable Currency"',
    '\tBaseType == "Artificer\'s Orb" "Regal Orb"',
    "\tAreaLevel <= 64",
    "\tSetFontSize 42",
    "\tPlayAlertSound 2 300",
    "",
    "Show # shared endgame tier",
    '\tClass == "Stackable Currency"',
    '\tBaseType == "Chaos Orb" "Orb of Chance" "Vaal Orb"',
    "\tSetFontSize 42",
    "\tPlayEffect Yellow",
    '\tCustomAlertSound "2currency.mp3" 300',
    "",
    "Hide # strictness hide without sound reset",
    '\tClass == "Stackable Currency"',
    '\tBaseType == "Orb of Alchemy" "Regal Orb" "Artificer\'s Orb"',
    "\tSetFontSize 35",
    "",
    "Show # gold stack",
    "\tStackSize >= 1000",
    '\tBaseType == "Gold"',
    "\tSetFontSize 40",
    "\tEnableDropSound True",
    "",
    "Show # catch-all currency",
    '\tClass == "Stackable Currency"',
    "\tSetFontSize 45",
    "\tPlayAlertSound 3 300",
  ].join("\r\n");

  const p = validateProfile(profile({
    rules: [],
    unifiedSounds: {
      enabled: true,
      entries: [
        { id: "u-chaos", enabled: true, itemIds: ["chaos-orb"], sound: { type: "custom", fileName: "chaos.mp3" } },
        { id: "u-artificer", enabled: true, itemIds: ["artificer-s-orb"], sound: { type: "custom", fileName: "artificer.mp3" } },
        { id: "u-alch", enabled: true, itemIds: ["orb-of-alchemy"], sound: { type: "builtin", id: 5, volume: 300 } },
        { id: "u-gold", enabled: true, itemIds: ["gold"], muted: true },
        { id: "u-mirror", enabled: true, itemIds: ["mirror-of-kalandra"], sound: { type: "custom", fileName: "mirror.mp3" } },
      ],
    },
  }));

  const out = generateOnBase(p, baseText, snapshot, { distinguishCustom: true, baselineName: "Custom.filter" });
  assert.equal(out.safetyReport.passed, true);
  assert.ok(out.baseText.includes("\r\n"), "应保留基础过滤器的 CRLF 换行风格");

  const parsed = parseFilterBlocks(out.baseText);

  // 1. Artificer's Orb 在 AreaLevel <= 64 分支前生成窄化前置块（去掉 PlayAlertSound 2 300，保留 AreaLevel <= 64），原块保留给 Regal Orb
  const artificerPre = parsed.blocks.find(
    (b) => b.comment.includes("unified-sound override") && b.conditions.includes("AreaLevel <= 64"),
  );
  assert.ok(artificerPre, "应为带 AreaLevel 条件的共享块生成窄化前置块");
  assert.ok(artificerPre.conditions.some((c) => c === 'BaseType == "Artificer\'s Orb"'));
  assert.ok(!artificerPre.actions.some((a) => a.key === "builtinSound" || a.key === "customSound"));

  // 2. Chaos Orb 在共享三基底块前生成窄化前置块（去掉 2currency.mp3，保留 PlayEffect Yellow），原块原封不动保留给 Orb of Chance 和 Vaal Orb
  const chaosPre = parsed.blocks.find(
    (b) => b.comment.includes("unified-sound override") && b.conditions.includes('BaseType == "Chaos Orb"'),
  );
  assert.ok(chaosPre, "应为 Chaos Orb 生成窄化前置块");
  assert.ok(chaosPre.actions.some((a) => a.command === "PlayEffect" && a.value === "Yellow"));
  assert.ok(!chaosPre.actions.some((a) => a.key === "customSound"));
  const originalShared = parsed.blocks.find((b) => b.comment === "shared endgame tier");
  assert.ok(originalShared.actions.some((a) => a.command === "CustomAlertSound"), "原共享块的音效必须保留给其余通货");

  // 3. 基础过滤器的 Hide 块必须补齐双槽静音，杜绝被隐藏通货（Orb of Alchemy / Artificer's Orb 终局）播放幽灵音效
  const hideBlock = parsed.blocks.find((b) => !b.show && b.comment.includes("strictness hide"));
  assert.ok(hideBlock);
  assert.ok(hideBlock.actions.some((a) => a.command === "PlayAlertSound" && a.value === "None"));
  assert.ok(hideBlock.actions.some((a) => a.command === "CustomAlertSound" && a.value === '"None"'));

  // 4. 静音条目（Gold）：顶部写出 DisableDropSound True，基础块里的 EnableDropSound True 被单基底原地剥离
  const topMute = blockFor(out.filterFile, "# poe2-filter unified-sound: muted");
  assert.match(topMute, /\tPlayAlertSound None\n\tCustomAlertSound "None"\n\tDisableDropSound True\n\tContinue$/);
  const goldBlock = parsed.blocks.find((b) => b.comment === "gold stack");
  assert.ok(!goldBlock.actions.some((a) => a.command === "EnableDropSound"), "静音物品不应被基础块重新开启掉落原声");

  // 5. 未在前面精确块终结的 Mirror of Kalandra 在宽泛 Class == "Stackable Currency" 兜底块前生成窄化前置块，而前面已必中终结的 Chaos Orb 不会重复污染兜底块
  const catchAllIdx = parsed.blocks.findIndex((b) => b.comment === "catch-all currency");
  const mirrorPre = parsed.blocks[catchAllIdx - 1];
  assert.ok(mirrorPre.comment.includes("unified-sound override"));
  assert.deepEqual(mirrorPre.conditions, ['Class == "Stackable Currency"', 'BaseType == "Mirror of Kalandra"']);
});

test("统一音效：自定义隐藏规则与整类合并规则的音效消解，总开关关闭时完全不介入生成", () => {
  const hideLow = makeRule({
    id: "hide-alch",
    hidden: true,
    target: { itemIds: ["orb-of-alchemy"], itemEnabled: true },
    effects: { sound: { type: "builtin", id: 3, volume: 300 } },
  });
  const waystones = data.CLASS_MATCH_BY_ID.get("class-waystones").members.map((item) => item.id);
  const waystoneRule = makeRule({
    id: "all-ws",
    target: { itemIds: waystones, itemEnabled: true },
    effects: { beam: "Orange", sound: { type: "builtin", id: 4, volume: 300 } },
  });

  // 仅给 16 阶换界石配置统一音效时，整类规则自动拆回逐阶块，避免 1-15 阶丢失规则原有的内置音效 4
  const active = validateProfile(profile({
    rules: [hideLow, waystoneRule],
    unifiedSounds: {
      enabled: true,
      entries: [
        { id: "u-alch", enabled: true, itemIds: ["orb-of-alchemy"], sound: { type: "custom", fileName: "alch.mp3" } },
        { id: "u-t16", enabled: true, itemIds: ["waystone-tier-16"], sound: { type: "custom", fileName: "t16.mp3" } },
      ],
    },
  }));
  const generated = generateOnBase(active, null, snapshot, { distinguishCustom: true });

  const hideAlchBlock = blockFor(generated.filterFile, "Hide # poe2-filter rule: hide-alch / Orb of Alchemy");
  assert.ok(hideAlchBlock.includes("\tPlayAlertSound None"));
  assert.ok(hideAlchBlock.includes('\tCustomAlertSound "None"'));
  assert.ok(!hideAlchBlock.includes("PlayAlertSound 3 300"));

  const t16RuleBlock = blockFor(generated.filterFile, "Show # poe2-filter rule: all-ws / Waystone (Tier 16)");
  assert.ok(t16RuleBlock && !/AlertSound/.test(t16RuleBlock));
  const t15RuleBlock = blockFor(generated.filterFile, "Show # poe2-filter rule: all-ws / Waystone (Tier 15)");
  assert.ok(t15RuleBlock && t15RuleBlock.includes("\tPlayAlertSound 4 300"));

  // 总开关关闭时输出与无统一音效完全一致
  const disabled = validateProfile({ ...active, unifiedSounds: { ...active.unifiedSounds, enabled: false } });
  const without = validateProfile(profile({ rules: [hideLow, waystoneRule] }));
  assert.equal(
    generateOnBase(disabled, null, snapshot, { includeMarketTimestamp: false }).filterFile,
    generateOnBase(without, null, snapshot, { includeMarketTimestamp: false }).filterFile,
  );
});

test("自定义音效音量规范化（300 自动省略）与统一音效字段校验", () => {
  const normalized = normalizeProfile({
    ...DEFAULT_PROFILE,
    rules: [makeRule({ target: { itemIds: ["divine-orb"] }, effects: { sound: { type: "custom", fileName: "a.mp3", volume: 300 } } })],
    unifiedSounds: {
      enabled: true,
      entries: [
        { id: "u1", enabled: true, itemIds: ["crimson-copper"], sound: { type: "custom", fileName: "a.mp3", volume: 300 } },
        { id: "u2", enabled: true, itemIds: ["chaos-orb"], sound: { type: "custom", fileName: "b.mp3", volume: 185 } },
        { id: "u3", enabled: true, itemIds: ["gold"], muted: true, sound: { type: "builtin", id: 1, volume: 100 } },
      ],
    },
  });
  assert.equal(normalized.rules[0].effects.sound.volume, undefined, "音量 300 应自动省略以保持向后兼容");
  assert.deepEqual(normalized.unifiedSounds.entries[0].itemIds, ["sanguar-resin"], "历史改名物品 ID 应自动迁移到现名");
  assert.equal(normalized.unifiedSounds.entries[0].sound.volume, undefined);
  assert.equal(normalized.unifiedSounds.entries[1].sound.volume, 185);
  assert.equal(normalized.unifiedSounds.entries[2].sound, undefined, "静音条目应自动省略 sound");
  assert.equal(normalized.schemaVersion, 3);

  const valid = validateProfile(normalized);
  const out = generateOnBase(valid, null, snapshot, { distinguishCustom: true });
  assert.match(out.filterFile, /CustomAlertSound "@poe2rf-custom\/b\.mp3" 185/);

  // 非法字段拒绝
  assert.throws(
    () => validateProfile({ ...normalized, unifiedSounds: { enabled: "yes", entries: [] } }),
    /无效的自定义音效设置/,
  );
  assert.throws(
    () => validateProfile({
      ...DEFAULT_PROFILE,
      rules: [makeRule({ id: "dup-id", target: { itemIds: ["divine-orb"] } })],
      unifiedSounds: { enabled: true, entries: [{ id: "dup-id", enabled: true, itemIds: ["chaos-orb"], muted: true }] },
    }),
    /无效的自定义音效条目/,
  );
  assert.throws(
    () => validateProfile({
      ...DEFAULT_PROFILE,
      unifiedSounds: { enabled: true, entries: [{ id: "bad-vol", enabled: true, itemIds: ["chaos-orb"], sound: { type: "custom", fileName: "a.mp3", volume: 301 } }] },
    }),
    /无效音效/,
  );
});

test("extractBaseCurrencyMappings 能从 NeverSink CUSTOMSOUNDS 提取通货音效映射", () => {
  const filterPath = "vendor/neversink/(STYLE) CUSTOMSOUNDS/NeverSink's filter 2 - 2-SEMI-STRICT (customsounds) .filter";
  const text = readFileSync(filterPath, "utf8");
  const audio = Object.fromEntries(
    ["12leveling.mp3", "1maybevaluable.mp3", "2currency.mp3", "3uniques.mp3", "4maps.mp3", "5highmaps.mp3", "6veryvaluable.mp3", "7chancing.mp3"]
      .map((name) => [name, name]),
  );
  const mappings = extractBaseCurrencyMappings(text, audio, "0.5.5");
  assert.ok(mappings.length >= 3, "应提取出多档通货音效分组");
  const topTier = mappings.find((m) => m.fileName === "6veryvaluable.mp3");
  assert.ok(topTier && topTier.itemIds.includes("divine-orb") && topTier.itemIds.includes("mirror-of-kalandra"));
  assert.equal(topTier.volume, 300);
  const midTier = mappings.find((m) => m.fileName === "2currency.mp3");
  assert.ok(midTier && midTier.itemIds.includes("exalted-orb"));
});
