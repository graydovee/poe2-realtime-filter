use super::*;
use crate::{
    engine,
    share_code::{decode, encode},
};
use serde_json::{json, Value};

#[test]
fn starter_scheme_encodes_as_compact_base62_poe2f3_and_round_trips() {
    let mut profile: Value = engine::call(
        "defaultProfile",
        json!({ "league": "Conquerors of Wraeclast" }),
    )
    .unwrap();
    profile["server"] = json!("international");
    profile["baseFilterHint"] = json!("NeverSink's filter 2 - 2-SEMI-STRICT.filter");
    let profile: Value = engine::call("validate", profile).unwrap();

    let share = Share {
        name: "新方案".into(),
        description: String::new(),
        profile: profile.clone(),
    };
    let code = encode(&share).unwrap();
    assert!(code.starts_with("POE2F3"));
    assert!(code.bytes().all(|b| b.is_ascii_alphanumeric()), "{code}");
    assert!(code.len() < 45, "starter code length: {} ({code})", code.len());

    let decoded = decode(&code).unwrap().into_import().unwrap();
    assert_eq!(decoded.name, "新方案");
    assert_eq!(decoded.profile["gameVersion"], "1.0.0");
    assert_eq!(decoded.profile["rules"].as_array().unwrap().len(), 4);
    for (orig, dec) in profile["rules"]
        .as_array()
        .unwrap()
        .iter()
        .zip(decoded.profile["rules"].as_array().unwrap())
    {
        assert_eq!(dec["id"].as_str().unwrap().len(), 8);
        assert_eq!(dec["name"], orig["name"]);
        assert_eq!(dec["baselineEffectItemId"], orig["baselineEffectItemId"]);
        assert_eq!(dec["target"]["range"], orig["target"]["range"]);
        assert_eq!(
            dec["target"]["itemIds"].as_array().unwrap().len(),
            orig["target"]["itemIds"].as_array().unwrap().len()
        );
    }
}

#[test]
fn unified_sounds_custom_volume_overlays_and_continue_round_trip() {
    let share = Share {
        name: "终局全量测试".into(),
        description: "包含统一音效、自定义音量、基础规则修改与掉落条件".into(),
        profile: json!({
            "server": "international",
            "gameVersion": "1.0.0",
            "baseFilterHint": "NeverSink's filter 2 - 4-VERY-STRICT (darkmode).filter",
            "schemaVersion": 3,
            "league": "Conquerors of Wraeclast",
            "originalLeague": "Conquerors of Wraeclast",
            "strictness": 4,
            "style": "darkmode",
            "locale": "cn",
            "rules": [
                {
                    "id": "r-custom",
                    "name": "顶级通货",
                    "enabled": true,
                    "hidden": false,
                    "continue": true,
                    "effectPresetId": "look-darkmode-04",
                    "target": {
                        "itemIds": ["divine-orb", "exalted-orb"],
                        "priceEnabled": false,
                        "dropConditions": {
                            "stackSize": {
                                "enabled": true,
                                "bounds": [{ "op": ">=", "value": 5 }]
                            }
                        }
                    },
                    "effects": {
                        "beam": "Red Temp",
                        "icon": "0 Red Star",
                        "font": {
                            "fontSize": 45,
                            "textColor": "255 0 0 255",
                            "borderColor": "255 0 0 255",
                            "backgroundColor": "20 20 20 235"
                        },
                        "sound": {
                            "type": "custom",
                            "fileName": "divine.mp3",
                            "volume": 240
                        }
                    }
                }
            ],
            "skippedItemIds": ["scroll-of-wisdom"],
            "overlays": [
                {
                    "id": "ov-1",
                    "baseName": "NeverSink's filter 2 - 4-VERY-STRICT (darkmode).filter",
                    "conditions": ["Class == \"Stackable Currency\"", "BaseType == \"Gold\""],
                    "conditionLines": ["Class == \"Stackable Currency\"", "BaseType == \"Gold\"", "StackSize >= 1000"],
                    "hidden": true,
                    "enabled": true,
                    "effects": {
                        "beam": "None"
                    }
                }
            ],
            "editsEnabled": true,
            "unifiedSounds": {
                "enabled": true,
                "entries": [
                    {
                        "id": "us-1",
                        "enabled": true,
                        "itemIds": ["divine-orb"],
                        "sound": { "type": "custom", "fileName": "divine.mp3", "volume": 280 }
                    },
                    {
                        "id": "us-2",
                        "enabled": true,
                        "itemIds": ["scroll-of-wisdom"],
                        "muted": true
                    }
                ]
            }
        }),
    };

    let code = encode(&share).unwrap();
    assert!(code.starts_with("POE2F3"));
    assert!(code.bytes().all(|b| b.is_ascii_alphanumeric()));

    let imported = decode(&code).unwrap().into_import().unwrap();
    assert_eq!(imported.name, share.name);
    assert_eq!(imported.description, share.description);
    let r0 = &imported.profile["rules"][0];
    assert_eq!(r0["continue"], json!(true));
    assert_eq!(r0["effectPresetId"], json!("look-darkmode-04"));
    assert_eq!(
        r0["effects"]["sound"],
        json!({ "type": "custom", "fileName": "divine.mp3", "volume": 240 })
    );
    let us = &imported.profile["unifiedSounds"];
    assert_eq!(us["enabled"], json!(true));
    let entries = us["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["id"].as_str().unwrap().len(), 8);
    assert_eq!(entries[1]["id"].as_str().unwrap().len(), 8);
    assert_ne!(entries[0]["id"], entries[1]["id"]);
    assert_eq!(
        entries[0]["sound"],
        json!({ "type": "custom", "fileName": "divine.mp3", "volume": 280 })
    );
    assert_eq!(entries[1]["muted"], json!(true));
}

#[test]
fn real_reported_poe2f2_decodes_and_upgrades_to_over_70_percent_shorter_poe2f3() {
    let v2_reported = "POE2F2.CAgCEAIYAiACZTZHbKI0AJDjwI3VeAUeuJPTH_fzxa-trc-LBjzC3YCnXRqZpj9ooDuY11zytSUxgy_kASiJKctbvfhRSXr4EDVFIQnJEMzMZkQ5SSaxywUIRfKcYG3Otv7Iqn6TRq29ACUt4Q_hS035XfUNPSsoRGAC07760nxevvlhHRF3RYe-nY_DvMCQw3-OsqTyLX5hAFKCMnJH9TlHkOuvGUkhwGbqALVRu8QDNh5EmUgwBlFREOYdxcjaQTteSdBnQbBERB54gGeOei18YM4NLif1XxtNECzxM2rXLGWGOcaYCZgIydAeD-1c7UyxMhoWBYEZammmzz_aiZiZIWeivt_a-ShFYCBDn_XV7sSYX3Fq-ywvsESwZ9Potx-2o5M66JfkIhSxSMUMMBB8EYpCUSxKJnMxQzaO8DabDQ";
    let from_v2 = decode(v2_reported).unwrap();
    let v3_code = encode(&from_v2.share).unwrap();
    assert!(v3_code.starts_with("POE2F3"));
    assert!(v3_code.bytes().all(|b| b.is_ascii_alphanumeric()), "{v3_code}");
    assert!(
        v3_code.len() <= 125,
        "expected <= 125 chars, got {} ({v3_code})",
        v3_code.len()
    );
    let from_v3 = decode(&v3_code).unwrap();
    // 真实用户的 4 条价格档从 953 项自动还原为 5 大整选分类 + 1 项排除。
    let r2 = &from_v3.share.profile["rules"][2]["target"];
    assert!(r2["categoryPaths"].as_array().is_some_and(|a| !a.is_empty()));
    assert_eq!(r2["excludedItemIds"].as_array().map(Vec::len), Some(1));

    // 两份方案经同一 validate 管线规范化后，规则结构与生成的过滤器完全一致。
    let mut norm_v2: Value =
        crate::engine::call("validate", &from_v2.into_import().unwrap().profile).unwrap();
    let mut norm_v3: Value =
        crate::engine::call("validate", &from_v3.into_import().unwrap().profile).unwrap();
    for p in [&mut norm_v2, &mut norm_v3] {
        for (i, r) in p["rules"].as_array_mut().unwrap().iter_mut().enumerate() {
            r["id"] = json!(format!("rule-{i}"));
        }
    }
    let gen_v2: Value = crate::engine::call(
        "generate",
        &json!({ "profile": norm_v2, "baseline": null, "snapshot": null }),
    )
    .unwrap();
    let gen_v3: Value = crate::engine::call(
        "generate",
        &json!({ "profile": norm_v3, "baseline": null, "snapshot": null }),
    )
    .unwrap();
    assert_eq!(gen_v3["filterFile"], gen_v2["filterFile"]);
}

#[test]
fn structured_category_paths_and_exclusions_round_trip_in_poe2f3() {
    let share = Share {
        name: "分类整选方案".into(),
        description: String::new(),
        profile: json!({
            "schemaVersion": 3,
            "gameVersion": "1.0.0",
            "league": "Conquerors of Wraeclast",
            "originalLeague": "Conquerors of Wraeclast",
            "strictness": 2,
            "style": "default",
            "locale": "cn",
            "rules": [{
                "id": "r0000001",
                "name": "精髓与雕像",
                "enabled": true,
                "hidden": false,
                "target": {
                    "itemIds": ["divine-orb"],
                    "categoryPaths": [["essences"], ["runes", "idols"]],
                    "excludedItemIds": ["bloodbound-essence"]
                },
                "effects": {}
            }],
            "skippedItemIds": [],
            "overlays": [],
            "editsEnabled": true
        }),
    };
    let code = encode(&share).unwrap();
    assert!(code.starts_with("POE2F3"));
    let decoded = decode(&code).unwrap().share;
    let target = &decoded.profile["rules"][0]["target"];
    assert_eq!(target["categoryPaths"], json!([["runes", "idols"], ["essences"]]));
    assert_eq!(target["itemIds"], json!(["divine-orb"]));
    assert_eq!(target["excludedItemIds"], json!(["bloodbound-essence"]));
}

#[test]
fn rejects_dot_separator_unknown_fields_and_rule_code_cross_paste() {
    assert!(decode("POE2F3.AAAAA").is_err());
    assert!(decode("POE2F3").is_err());

    let err = decode("POE2R1abc123").unwrap_err();
    assert!(err.contains("POE2R1") && err.contains("规则码"), "{err}");

    let bad = Share {
        name: "N".into(),
        description: String::new(),
        profile: json!({
            "schemaVersion": 3,
            "league": "Standard",
            "rules": [{
                "name": "R",
                "enabled": true,
                "hidden": false,
                "target": { "itemIds": [] },
                "effects": { "laterField": true }
            }],
            "skippedItemIds": []
        }),
    };
    assert_eq!(
        encode(&bad).unwrap_err(),
        "当前分享码格式不支持方案字段「laterField」"
    );
}
