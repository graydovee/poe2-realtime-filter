import fs from "node:fs";
import path from "node:path";
import { CURRENT_VERSION, versionDataDir } from "./item-data.mjs";

/**
 * 物品的分类：选择器里的分类树和「客户端记录 → 分类路径」的规则。
 * 按游戏大版本分别提供独立的分类树、ItemClass 表和 Tag 编号表（0.5.5 与 1.0.0 各自独立）。
 */

export const UNAVAILABLE = new Set([
  "Sun Artifact", "Order Artifact", "Exotic Coinage", "Broken Circle Artifact", "Black Scythe Artifact", "Petition Splinter", "Runic Splinter",
  "Idol of Estazunti", "Omen of Corruption", "Founders Verisium",
  "Voidborn Reliquary Key", "Visceral Reliquary Key", "Vaal Reliquary Key", "Timeworn Reliquary Key", "Shiny Reliquary Key", "Oubliette Reliquary Key",
  "Forgotten Reliquary Key", "Decaying Reliquary Key", "Cosmic Reliquary Key", "Archive Reliquary Key", "Ancient Reliquary Key",
]);

const ATTRIBUTE_TAG = { 38: "str", 39: "dex", 40: "int", 41: "str-dex", 42: "str-int", 43: "dex-int", 44: "str-dex-int" };
const ACCESSORY = { 4: "amulets", 5: "rings", 21: "belts", 42: "jewels" };
const ARMOUR = { 22: "gloves", 23: "boots", 24: "body-armour", 25: "helmets" };
const TIERED_ORB = /^Currency\/Currency(?:RerollRare|AddModToRare|UpgradeMagicToRare|AddModToMagic|UpgradeToMagic|AddSkillGemSocket)\d*$/;
const MAP_OMEN = /Map|LowLife|Death|Strongbox|Tormented|RogueExile|Shrine|SellVendor|Gamble/;
const CORRUPTED_ESSENCE = /^Essence of (?:the )?(?:Hysteria|Horror|Delirium|Breach|Abyss|Insanity)$/;

const has = (record, tag) => record.Tags?.includes(tag) ?? false;
const shortId = (record) => String(record.Id ?? "").replace(/^Metadata\/Items\//, "");

const attributeLeaves = (theirPrefix, group) => Object.fromEntries(
  [["str", "str"], ["dex", "dex"], ["int", "int"], ["str_dex", "str-dex"], ["str_int", "str-int"], ["dex_int", "dex-int"], ["str_dex_int", "str-dex-int"]]
    .map(([their, mine]) => [theirPrefix + "/" + theirPrefix + "_" + their, ["equipment", group, mine]]),
);
const typeLeaves = (theirPrefix, group, types) => Object.fromEntries(types.map(([their, mine]) => [theirPrefix + their, ["equipment", group, mine]]));

const VERSION_SPECS = {
  "0.5.5": {
    tags: {
      rune: 1165, runicGem: 1252, idol: 305, soulCore: 1104,
      greaterSoulCore1: 1107, greaterSoulCore2: 1108, templeCore: 1109,
      normalRune1: 1152, normalRune2: 1153, normalRune3: 1154, perfectRune: 1155,
      abyssRune: 1189, essence: 303, catalyst: 621, refinedCatalyst: 1244,
      oil: 463, shard: 232, quality: 350, temple: 1322,
    },
    oneHand: { 8: "wands", 12: "one-hand-maces", 32: "sceptres", 79: "spears" },
    twoHand: { 13: "bows", 14: "staves", 17: "two-hand-maces", 58: "quarterstaves", 80: "crossbows", 110: "talismans" },
    splitShields: false,
    wombgiftClass: 116,
    pinnacleClasses: [38, 39, 88, 109, 117],
    coinClass: null,
    itemClassNames: {
      0: "Life Flasks", 1: "Mana Flasks", 4: "Amulets", 5: "Rings", 8: "Wands", 12: "One Hand Maces", 13: "Bows",
      14: "Staves", 17: "Two Hand Maces", 18: "Skill Gems", 19: "Support Gems", 20: "Quivers", 21: "Belts", 22: "Gloves",
      23: "Boots", 24: "Body Armours", 25: "Helmets", 26: "Shields", 30: "Stackable Currency", 31: "Quest Items", 32: "Sceptres", 33: "Charms",
      35: "Waystones", 38: "Map Fragments", 39: "Map Fragments", 42: "Jewels", 47: "Inscribed Ultimatum", 58: "Quarterstaves", 74: "Expedition Logbook", 75: "Expedition Logbook",
      76: "Incubators", 78: "Skill Gems", 79: "Spears", 80: "Crossbows", 81: "Foci", 86: "Relics", 88: "Map Fragments", 90: "Vault Keys",
      91: "Trial Coins", 94: "Bucklers", 106: "Augment", 107: "Tablet", 108: "Omen", 109: "Pinnacle Keys", 110: "Talismans",
      111: "Skill Gems", 112: "Support Gems", 113: "Spirit Gems", 116: "Wombgifts", 117: "Pinnacle Keys",
    },
    extraClassPaths: {
      Shields: ["equipment", "off-hand"],
    },
    extraListLeaves: {},
  },
  "1.0.0": {
    tags: {
      rune: 1169, runicGem: 1258, idol: 305, soulCore: 1106,
      greaterSoulCore1: 1109, greaterSoulCore2: 1110, templeCore: 1111,
      normalRune1: 1155, normalRune2: 1156, normalRune3: 1157, perfectRune: 1158,
      abyssRune: 1195, essence: 303, catalyst: 621, refinedCatalyst: 1250,
      oil: 463, shard: 232, quality: 350, temple: 1330,
    },
    oneHand: { 7: "daggers", 8: "wands", 9: "one-hand-swords", 12: "one-hand-maces", 32: "sceptres", 79: "spears", 98: "traps" },
    twoHand: { 13: "bows", 14: "staves", 15: "two-hand-swords", 17: "two-hand-maces", 58: "quarterstaves", 80: "crossbows", 110: "talismans" },
    splitShields: true,
    wombgiftClass: 118,
    pinnacleClasses: [38, 39, 88, 109, 119],
    coinClass: 122,
    itemClassNames: {
      0: "Life Flasks", 1: "Mana Flasks", 4: "Amulets", 5: "Rings", 7: "Daggers", 8: "Wands", 9: "One Hand Swords", 12: "One Hand Maces", 13: "Bows",
      14: "Staves", 15: "Two Hand Swords", 17: "Two Hand Maces", 18: "Skill Gems", 19: "Support Gems", 20: "Quivers", 21: "Belts", 22: "Gloves",
      23: "Boots", 24: "Body Armours", 25: "Helmets", 26: "Tower Shields", 30: "Stackable Currency", 31: "Quest Items", 32: "Sceptres", 33: "Charms",
      35: "Waystones", 38: "Map Fragments", 39: "Map Fragments", 42: "Jewels", 47: "Inscribed Ultimatum", 58: "Quarterstaves", 74: "Expedition Logbook", 75: "Expedition Logbook",
      76: "Incubators", 78: "Skill Gems", 79: "Spears", 80: "Crossbows", 81: "Foci", 86: "Relics", 88: "Map Fragments", 90: "Vault Keys",
      91: "Trial Coins", 94: "Bucklers", 98: "Traps", 106: "Augment", 107: "Tablet", 108: "Omen", 109: "Pinnacle Keys", 110: "Talismans",
      111: "Skill Gems", 112: "Support Gems", 113: "Spirit Gems", 116: "Targes", 117: "Crest Shields", 118: "Wombgifts", 119: "Pinnacle Keys", 122: "Coin",
    },
    extraClassPaths: {
      "Tower Shields": ["equipment", "off-hand", "shields-str"],
      Targes: ["equipment", "off-hand", "shields-str-dex"],
      "Crest Shields": ["equipment", "off-hand", "shields-str-int"],
      Daggers: ["equipment", "one-hand", "daggers"],
      "One Hand Swords": ["equipment", "one-hand", "one-hand-swords"],
      "Two Hand Swords": ["equipment", "two-hand", "two-hand-swords"],
      Traps: ["equipment", "one-hand", "traps"],
      Wombgifts: ["gameplay", "breach", "legacies"],
      Coin: ["currency", "currency"],
    },
    extraListLeaves: {
      "one_hand_weapons/one_hand_swords": ["equipment", "one-hand", "one-hand-swords"],
      "one_hand_weapons/daggers": ["equipment", "one-hand", "daggers"],
      "one_hand_weapons/traps": ["equipment", "one-hand", "traps"],
      "two_hand_weapons/two_hand_swords": ["equipment", "two-hand", "two-hand-swords"],
      "unique_one_hand_weapons/unique_one_hand_swords": ["uniques", "one-hand", "one-hand-swords"],
      "unique_one_hand_weapons/unique_daggers": ["uniques", "one-hand", "daggers"],
      "unique_two_hand_weapons/unique_two_hand_swords": ["uniques", "two-hand", "two-hand-swords"],
      "conquerors/conquerors_currency": ["gameplay", "conquerors", "currency"],
    },
  },
};

const BASE_CLASS_ENTRY_PATHS = {
  "Body Armours": ["equipment", "body-armour"], Boots: ["equipment", "boots"], Gloves: ["equipment", "gloves"], Helmets: ["equipment", "helmets"],
  Bows: ["equipment", "two-hand", "bows"], Crossbows: ["equipment", "two-hand", "crossbows"], Wands: ["equipment", "one-hand", "wands"],
  Staves: ["equipment", "two-hand", "staves"], "One Hand Maces": ["equipment", "one-hand", "one-hand-maces"],
  "Two Hand Maces": ["equipment", "two-hand", "two-hand-maces"], Quarterstaves: ["equipment", "two-hand", "quarterstaves"],
  Sceptres: ["equipment", "one-hand", "sceptres"], Spears: ["equipment", "one-hand", "spears"], Talismans: ["equipment", "two-hand", "talismans"],
  Amulets: ["equipment", "accessories", "amulets"], Rings: ["equipment", "accessories", "rings"], Belts: ["equipment", "accessories", "belts"],
  Jewels: ["equipment", "accessories", "jewels"], Foci: ["equipment", "off-hand", "foci"],
  Quivers: ["equipment", "off-hand", "quivers"], Bucklers: ["equipment", "off-hand", "bucklers"],
  "Life Flasks": ["equipment", "accessories", "flasks"], "Mana Flasks": ["equipment", "accessories", "flasks"], Charms: ["equipment", "accessories", "charms"],
  "Skill Gems": ["gems", "runic"], "Support Gems": ["gems", "lineage"],
  "Quest Items": ["other", "quest-items"], "Instance Local Items": ["other", "quest-items"],
  "Expedition Logbook": ["gameplay", "expedition", "fragments"], "Vault Keys": ["endgame", "vault-keys"], "Pinnacle Keys": ["endgame", "keys"],
  Waystones: ["endgame", "waystones"], Omen: ["gameplay", "ritual", "equipment-omens"], Augment: ["runes", "normal"],
  Incubators: ["gameplay", "temple", "currency"], "Stackable Currency": ["currency", "currency"],
  "Map Fragments": ["gameplay", "ritual", "fragments"], Tablet: ["endgame", "tablets"], "Fishing Rods": ["other", "quest-items"],
};

const BASE_LIST_LEAVES = {
  "currency/currency_items": ["currency", "currency"], "currency/tiered_currency": ["currency", "tiered"],
  "currency/quality_currency": ["currency", "quality"], "currency/currency_shards": ["currency", "shards"],
  "unique_one_hand_weapons/unique_one_hand_maces": ["uniques", "one-hand", "one-hand-maces"], "unique_one_hand_weapons/unique_wands": ["uniques", "one-hand", "wands"],
  "unique_one_hand_weapons/unique_sceptres": ["uniques", "one-hand", "sceptres"], "unique_one_hand_weapons/unique_spears": ["uniques", "one-hand", "spears"],
  "unique_two_hand_weapons/unique_bows": ["uniques", "two-hand", "bows"], "unique_two_hand_weapons/unique_talismans": ["uniques", "two-hand", "talismans"],
  "unique_two_hand_weapons/unique_crossbows": ["uniques", "two-hand", "crossbows"], "unique_two_hand_weapons/unique_two_hand_maces": ["uniques", "two-hand", "two-hand-maces"],
  "unique_two_hand_weapons/unique_quarterstaves": ["uniques", "two-hand", "quarterstaves"], "unique_two_hand_weapons/unique_staves": ["uniques", "two-hand", "staves"],
  "unique_off_hand/unique_shields": ["uniques", "off-hand", "shields"], "unique_off_hand/unique_foci": ["uniques", "off-hand", "foci"],
  "unique_off_hand/unique_quivers": ["uniques", "off-hand", "quivers"], "unique_off_hand/unique_bucklers": ["uniques", "off-hand", "bucklers"],
  "unique_equipment/unique_body_armours": ["uniques", "equipment", "body-armour"], "unique_equipment/unique_gloves": ["uniques", "equipment", "gloves"],
  "unique_equipment/unique_helmets": ["uniques", "equipment", "helmets"], "unique_equipment/unique_boots": ["uniques", "equipment", "boots"],
  "unique_accessories/unique_rings": ["uniques", "accessories", "rings"], "unique_accessories/unique_amulets": ["uniques", "accessories", "amulets"],
  "unique_accessories/unique_belts": ["uniques", "accessories", "belts"], "unique_accessories/unique_charms": ["uniques", "accessories", "charms"],
  "unique_accessories/unique_flasks": ["uniques", "accessories", "flasks"], "unique_accessories/unique_jewels": ["uniques", "accessories", "jewels"],
  "unique_misc/unique_tablet": ["uniques", "misc", "tablets"], "unique_misc/relics": ["uniques", "misc", "relics"],
  "breach/catalysts": ["gameplay", "breach", "catalysts"], "breach/refined_catalysts": ["gameplay", "breach", "refined-catalysts"],
  "breach/breach_legacies": ["gameplay", "breach", "legacies"], "breach/breach_fragments": ["gameplay", "breach", "fragments"],
  "delirium/time_lost_jewels": ["gameplay", "delirium", "ancient-oils"], "delirium/delirium_jewels": ["gameplay", "delirium", "oils"],
  "delirium/delirium_fragments": ["gameplay", "delirium", "fragments"],
  "ritual/equipment_omens": ["gameplay", "ritual", "equipment-omens"], "ritual/map_omens": ["gameplay", "ritual", "map-omens"],
  "ritual/ritual_fragments": ["gameplay", "ritual", "fragments"],
  "expedition/alloys": ["gameplay", "expedition", "alloys"], "expedition/anvils": ["gameplay", "expedition", "anvils"],
  "expedition/solvents": ["gameplay", "expedition", "solvents"], "expedition/expedition_omens": ["gameplay", "expedition", "omens"],
  "expedition/expedition_fragments": ["gameplay", "expedition", "fragments"],
  "abyss/abyss_bones": ["gameplay", "abyss", "bones"], "abyss/abyss_omens": ["gameplay", "abyss", "omens"],
  "abyss/abyss_runes": ["gameplay", "abyss", "runes"], "abyss/abyss_fragments": ["gameplay", "abyss", "fragments"],
  "temple/temple_currency": ["gameplay", "temple", "currency"], "temple/temple_cores": ["gameplay", "temple", "cores"],
  "endgame/endgame_keys": ["endgame", "keys"], "endgame/waystones": ["endgame", "waystones"], "endgame/tablets": ["endgame", "tablets"],
  "endgame/vault_keys": ["endgame", "vault-keys"], "endgame/sekhema_trials": ["endgame", "sekhema-trials"], "endgame/chaos_trials": ["endgame", "chaos-trials"],
  "runes/special_runes": ["runes", "special"], "runes/greater_runes": ["runes", "greater"], "runes/soul_cores": ["runes", "soul-cores"],
  "runes/greater_soul_cores": ["runes", "greater-soul-cores"], "runes/idols": ["runes", "idols"], "runes/greater_idols": ["runes", "greater-idols"],
  "runes/normal_runes": ["runes", "normal"], "runes/perfect_runes": ["runes", "perfect"],
  "essences/corrupted_essences": ["essences", "corrupted"], "essences/perfect_essences": ["essences", "perfect"],
  "essences/greater_essences": ["essences", "greater"], "essences/normal_essences": ["essences", "normal"],
  "skills_gem/lineage_gem": ["gems", "lineage"], "skills_gem/skill_gems": ["gems", "skill"], "skills_gem/spirit_gems": ["gems", "spirit"],
  "skills_gem/support_gems": ["gems", "support"], "skills_gem/runic_skills": ["gems", "runic"],
  ...typeLeaves("accessories/", "accessories", [["rings", "rings"], ["amulets", "amulets"], ["belts", "belts"], ["charms", "charms"], ["flasks", "flasks"], ["jewels", "jewels"]]),
  ...typeLeaves("one_hand_weapons/", "one-hand", [["one_hand_maces", "one-hand-maces"], ["wands", "wands"], ["sceptres", "sceptres"], ["spears", "spears"]]),
  ...typeLeaves("two_hand_weapons/", "two-hand", [["bows", "bows"], ["talismans", "talismans"], ["crossbows", "crossbows"], ["two_hand_maces", "two-hand-maces"], ["quarterstaves", "quarterstaves"], ["staves", "staves"]]),
  ...typeLeaves("off_hand/", "off-hand", [["shields_str", "shields-str"], ["shields_str_dex", "shields-str-dex"], ["shields_str_int", "shields-str-int"], ["foci", "foci"], ["quivers", "quivers"], ["bucklers", "bucklers"]]),
  ...attributeLeaves("helmets", "helmets"), ...attributeLeaves("gloves", "gloves"), ...attributeLeaves("body_armours", "body-armour"), ...attributeLeaves("boots", "boots"),
  "misc/unavailable_items": ["other", "unavailable"],
};

const CACHE = new Map();

export function itemClassesFor(version = CURRENT_VERSION) {
  if (CACHE.has(version)) return CACHE.get(version);
  const spec = VERSION_SPECS[version];
  if (!spec) throw new Error("未知的游戏大版本分类规则：" + version);
  const { tags } = spec;
  const CATEGORY_TREE = JSON.parse(fs.readFileSync(path.join(versionDataDir(version), "item-categories.json"), "utf8"));

  const CATEGORY_NODES = [];
  const walk = (children, prefix) => {
    for (const node of children) {
      const nodePath = [...prefix, node.key].join("/");
      CATEGORY_NODES.push({ path: nodePath, node, leaf: !node.children?.length });
      if (node.children) walk(node.children, [...prefix, node.key]);
    }
  };
  walk(CATEGORY_TREE.roots, []);

  const LEAF_PATHS = CATEGORY_NODES.filter((entry) => entry.leaf).map((entry) => entry.path);
  const NODE_BY_PATH = new Map(CATEGORY_NODES.map((entry) => [entry.path, entry.node]));
  const uniquePathFor = (p) => NODE_BY_PATH.get(p.join("/"))?.uniques?.split("/") ?? undefined;

  const EQUIPMENT_CLASSES = new Set(CATEGORY_TREE.itemClasses.equipment);
  const UNIQUE_BASE_CLASSES = new Set([...EQUIPMENT_CLASSES, ...CATEGORY_TREE.itemClasses.uniqueBases]);
  const ITEM_CLASS_NAMES = spec.itemClassNames;
  const CLASS_ENTRY_PATHS = { ...BASE_CLASS_ENTRY_PATHS, ...spec.extraClassPaths };
  const LIST_LEAF_PATHS = Object.fromEntries(
    Object.entries({ ...BASE_LIST_LEAVES, ...spec.extraListLeaves }).map(([leaf, p]) => [leaf, p.join("/")]),
  );

  function fragmentPath(record) {
    const id = shortId(record);
    if (/^Ultimatum\//.test(id)) return ["endgame", "chaos-trials"];
    if (/^Pinnacle\/(?:PinnacleKey|BurningMonolithKey|Mothersoul)/.test(id)) return ["endgame", "keys"];
    if (/^Currency\/Conquerors\//.test(id)) return ["endgame", "keys"];
    if (/Breach/.test(id)) return ["gameplay", "breach", "fragments"];
    if (/Affliction|Delirium/.test(id)) return ["gameplay", "delirium", "fragments"];
    if (/Expedition/.test(id)) return ["gameplay", "expedition", "fragments"];
    if (/Abyss/.test(id)) return ["gameplay", "abyss", "fragments"];
    if (/Ritual|Wildwood/.test(id)) return ["gameplay", "ritual", "fragments"];
    return undefined;
  }

  function augmentPath(record) {
    const id = shortId(record);
    if (has(record, tags.abyssRune)) return ["gameplay", "abyss", "runes"];
    if (has(record, tags.templeCore)) return ["gameplay", "temple", "cores"];
    if (has(record, tags.soulCore)) {
      return ["runes", has(record, tags.greaterSoulCore1) || has(record, tags.greaterSoulCore2) || id === "SoulCores/SoulCoreVision" ? "greater-soul-cores" : "soul-cores"];
    }
    if (has(record, tags.idol) || /^SoulCores\/Carved/.test(id)) {
      return ["runes", /^SoulCores\/(?:TalismanSpecial|IdolSpecial|IdolCorrupted|IdolHawk|Carved)/.test(id) ? "greater-idols" : "idols"];
    }
    if (has(record, tags.rune)) {
      if (has(record, tags.normalRune1) || has(record, tags.normalRune2) || has(record, tags.normalRune3)) return ["runes", "normal"];
      if (has(record, tags.perfectRune)) return ["runes", "perfect"];
      return ["runes", /^SoulCores\/Rune(?:OfTheAncients|Special|WardSpecial)/.test(id) ? "greater" : "special"];
    }
    return undefined;
  }

  function currencyPath(record, name) {
    const id = shortId(record);
    if (/^Currency\/Conquerors/.test(id)) return ["gameplay", "conquerors", "currency"];
    if (has(record, tags.essence)) {
      if (CORRUPTED_ESSENCE.test(name)) return ["essences", "corrupted"];
      if (/^Perfect Essence/.test(name)) return ["essences", "perfect"];
      if (/^Greater Essence/.test(name)) return ["essences", "greater"];
      return ["essences", "normal"];
    }
    if (has(record, tags.refinedCatalyst)) return ["gameplay", "breach", "refined-catalysts"];
    if (has(record, tags.catalyst)) return ["gameplay", "breach", "catalysts"];
    if (has(record, tags.oil)) return ["gameplay", "delirium", /^Ancient /.test(name) ? "ancient-oils" : "oils"];
    if (/AbyssalBenchTicket/.test(id)) return ["gameplay", "abyss", "bones"];
    if (/CurrencyBreachShard$/.test(id)) return ["gameplay", "breach", "fragments"];
    if (/CurrencyAfflictionShard$/.test(id)) return ["gameplay", "delirium", "fragments"];
    if (/^Currency\/Expedition\/ExpeditionPinnacleKeyShard$/.test(id)) return ["gameplay", "expedition", "fragments"];
    if (/^Currency\/CurrencyVerisiumAlloy/.test(id)) return ["gameplay", "expedition", "alloys"];
    if (/^Currency\/CurrencyVerisium(?:Metal|Ore)/.test(id) || id === "Currency/CurrencyRerollRemnant") return ["gameplay", "expedition", "anvils"];
    if (/ Flux$/.test(name) || id === "Currency/CurrencyUpgradeInherentTo20") return ["gameplay", "expedition", "solvents"];
    if (/^Sanctum\//.test(id)) return ["endgame", "sekhema-trials"];
    if (has(record, tags.temple)) return ["gameplay", "temple", "currency"];
    if (has(record, tags.quality)) return ["currency", "quality"];
    if (TIERED_ORB.test(id)) return ["currency", "tiered"];
    if (has(record, tags.shard) || /^Currency\/(?:GoldCoin|CurrencyIdentification|CurrencyAddEquipmentSocket)$/.test(id)) return ["currency", "shards"];
    return ["currency", "currency"];
  }

  const pinnacleSet = new Set(spec.pinnacleClasses);

  function categoryPathFor(record, name = record.Name) {
    const uncut = /^Uncut (Skill|Spirit|Support) Gem \(Level \d+\)$/.exec(name);
    if (uncut) return ["gems", uncut[1].toLowerCase()];
    if (UNAVAILABLE.has(name)) return ["other", "unavailable"];
    const attribute = ATTRIBUTE_TAG[record.Tags?.find((tag) => tag in ATTRIBUTE_TAG) ?? ""];
    const cls = record.ItemClass;
    if (cls === 0 || cls === 1) return ["equipment", "accessories", "flasks"];
    if (cls === 33) return ["equipment", "accessories", "charms"];
    if (cls in ACCESSORY) return ["equipment", "accessories", ACCESSORY[cls]];
    if (cls in spec.oneHand) return ["equipment", "one-hand", spec.oneHand[cls]];
    if (cls in spec.twoHand) return ["equipment", "two-hand", spec.twoHand[cls]];
    if (cls === 20) return ["equipment", "off-hand", "quivers"];
    if (cls === 81) return ["equipment", "off-hand", "foci"];
    if (cls === 94) return ["equipment", "off-hand", "bucklers"];
    if (spec.splitShields) {
      if (cls === 26) return ["equipment", "off-hand", "shields-str"];
      if (cls === 116) return ["equipment", "off-hand", "shields-str-dex"];
      if (cls === 117) return ["equipment", "off-hand", "shields-str-int"];
    } else if (cls === 26) {
      return attribute ? ["equipment", "off-hand", "shields-" + attribute] : undefined;
    }
    if (cls in ARMOUR) return attribute ? ["equipment", ARMOUR[cls], attribute] : undefined;
    if (cls === 86 || cls === 91) return ["endgame", "sekhema-trials"];
    if (cls === 18 || cls === 78) return ["gems", "runic"];
    if (cls === 19) return has(record, tags.runicGem) && record.DropLevel === 1 ? ["gems", "runic"] : ["gems", "lineage"];
    if (cls === 111) return ["gems", "skill"];
    if (cls === 113) return ["gems", "spirit"];
    if (cls === 112) return ["gems", "support"];
    if (cls === 106) return augmentPath(record);
    if (cls === spec.wombgiftClass) return ["gameplay", "breach", "legacies"];
    if (cls === 108) {
      const id = shortId(record);
      if (/^Expedition\//.test(id)) return ["gameplay", "expedition", "omens"];
      if (/Abyss/.test(id)) return ["gameplay", "abyss", "omens"];
      return ["gameplay", "ritual", MAP_OMEN.test(id) ? "map-omens" : "equipment-omens"];
    }
    if (cls === 107) return ["endgame", "tablets"];
    if (cls === 76) return /^Currency\/CurrencyIncursion/.test(shortId(record)) ? ["gameplay", "temple", "currency"] : undefined;
    if (cls === 35) return ["endgame", "waystones"];
    if (cls === 90) return ["endgame", "vault-keys"];
    if (cls === 74 || cls === 75) return ["gameplay", "expedition", "fragments"];
    if (cls === 47) return ["endgame", "chaos-trials"];
    if (pinnacleSet.has(cls)) return fragmentPath(record);
    if (spec.coinClass !== null && cls === spec.coinClass) return ["currency", "currency"];
    if (cls === 30) return /^Currency\/CurrencySetKalguuranSkillGemLevel\d+$/.test(shortId(record)) ? ["gems", "runic"] : currencyPath(record, name);
    return undefined;
  }

  const classifiedRecord = (entry, name = entry.name) => entry?.records.find((record) => categoryPathFor(record, name));

  function categorizeCatalog(catalog, client) {
    const unclassified = [];
    for (const item of catalog.items) {
      if (item.matcher.class) {
        item.categoryPath = [...(CLASS_ENTRY_PATHS[item.matcher.class] ?? ["other"]), "class-selection"];
        continue;
      }
      const record = classifiedRecord(client.byLowerName.get(item.name.toLowerCase()), item.name);
      if (record) item.categoryPath = categoryPathFor(record, item.name);
      else {
        item.categoryPath = ["other", "other-items"];
        unclassified.push(item.name);
      }
    }
    return unclassified;
  }

  const api = {
    version,
    RUNIC_GEM_TAG: tags.runicGem,
    CATEGORY_TREE,
    CATEGORY_NODES,
    LEAF_PATHS,
    uniquePathFor,
    UNAVAILABLE,
    EQUIPMENT_CLASSES,
    UNIQUE_BASE_CLASSES,
    ITEM_CLASS_NAMES,
    CLASS_ENTRY_PATHS,
    categoryPathFor,
    classifiedRecord,
    categorizeCatalog,
    LIST_LEAF_PATHS,
  };
  CACHE.set(version, api);
  return api;
}

const DEFAULT_API = itemClassesFor(CURRENT_VERSION);
export const {
  CATEGORY_TREE,
  CATEGORY_NODES,
  LEAF_PATHS,
  uniquePathFor,
  EQUIPMENT_CLASSES,
  UNIQUE_BASE_CLASSES,
  ITEM_CLASS_NAMES,
  CLASS_ENTRY_PATHS,
  categoryPathFor,
  classifiedRecord,
  categorizeCatalog,
  LIST_LEAF_PATHS,
} = DEFAULT_API;
