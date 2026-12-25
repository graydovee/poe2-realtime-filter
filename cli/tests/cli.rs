use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    process::Command,
};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_poe2rf")
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root")
        .to_path_buf()
}

fn run_ok(args: &[&str]) -> Value {
    let out = Command::new(bin())
        .args(args)
        .output()
        .expect("failed to execute poe2rf");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert!(
        out.status.success(),
        "poe2rf {:?} failed ({}):\nstdout: {}\nstderr: {}",
        args,
        out.status,
        stdout,
        stderr
    );
    let parsed: Value = serde_json::from_str(stdout.trim())
        .unwrap_or_else(|e| panic!("invalid JSON stdout for {:?}: {e}\n{stdout}", args));
    assert_eq!(parsed["ok"], Value::Bool(true), "expected ok=true: {parsed}");
    parsed
}

fn run_err(args: &[&str], expected_exit: i32) -> Value {
    let out = Command::new(bin())
        .args(args)
        .output()
        .expect("failed to execute poe2rf");
    assert_eq!(
        out.status.code(),
        Some(expected_exit),
        "expected exit {expected_exit} for {:?}, got {:?}\nstdout: {}",
        args,
        out.status.code(),
        String::from_utf8_lossy(&out.stdout)
    );
    let parsed: Value =
        serde_json::from_str(String::from_utf8_lossy(&out.stdout).trim()).expect("error JSON");
    assert_eq!(parsed["ok"], Value::Bool(false));
    parsed
}

fn minimal_base_filter() -> &'static str {
    "Show # Test base\nClass == \"Currency\"\nSetFontSize 40\n\nHide\nBaseType == \"Scroll of Wisdom\"\n"
}

#[test]
fn scheme_lifecycle_overlay_and_preview() {
    let tmp = tempfile::tempdir().unwrap();
    let profile_path = tmp.path().join("profile.json");
    let base_path = tmp.path().join("base.filter");
    let out_filter = tmp.path().join("out.filter");
    fs::write(&base_path, minimal_base_filter()).unwrap();

    let created = run_ok(&[
        "scheme",
        "new",
        "--name",
        "测试方案",
        "--server",
        "tencent",
        "--league",
        "Standard",
        "--no-default-rules",
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    assert_eq!(created["ruleCount"], json!(0));

    let rule = json!({
        "name": "高亮通货",
        "enabled": true,
        "hidden": false,
        "target": {
            "itemEnabled": true,
            "itemIds": [],
            "categoryPaths": ["currency"],
            "priceEnabled": false
        },
        "effects": {
            "beam": "White",
            "icon": "1 Yellow Circle",
            "font": {
                "fontSize": 42,
                "textColor": "0 0 0 255",
                "borderColor": "0 0 0 255",
                "backgroundColor": "245 139 87 255"
            }
        }
    });
    let rule_path = tmp.path().join("rule.json");
    fs::write(&rule_path, serde_json::to_string(&rule).unwrap()).unwrap();

    let added = run_ok(&[
        "scheme",
        "rule",
        "add",
        profile_path.to_str().unwrap(),
        "--rule",
        &format!("@{}", rule_path.display()),
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    let rule_id = added["ruleId"].as_str().unwrap().to_owned();
    assert_eq!(added["ruleCount"], json!(1));
    assert!(added["expandedCount"].as_u64().unwrap() > 0);

    let updated = run_ok(&[
        "scheme",
        "rule",
        "update",
        profile_path.to_str().unwrap(),
        "--id",
        &rule_id,
        "--patch",
        r#"{"name":"高亮通货-修改"}"#,
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    assert_eq!(updated["profile"]["rules"][0]["name"], json!("高亮通货-修改"));

    let base_rules = run_ok(&[
        "scheme",
        "base-rules",
        "--base",
        base_path.to_str().unwrap(),
    ]);
    let conditions = base_rules["blocks"][0]["conditions"].clone();
    let overlay_json = json!({
        "baseName": "base.filter",
        "conditions": conditions,
        "hidden": false,
        "enabled": true,
        "effects": {},
    });
    let overlay_path = tmp.path().join("overlay.json");
    fs::write(&overlay_path, serde_json::to_string(&overlay_json).unwrap()).unwrap();

    let upserted = run_ok(&[
        "scheme",
        "overlay",
        "upsert",
        profile_path.to_str().unwrap(),
        "--overlay",
        &format!("@{}", overlay_path.display()),
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    let overlay_id = upserted["overlayId"].as_str().unwrap().to_owned();

    let base_rules_after = run_ok(&[
        "scheme",
        "base-rules",
        "--base",
        base_path.to_str().unwrap(),
        "--profile",
        profile_path.to_str().unwrap(),
        "--modified-only",
    ]);
    assert_eq!(base_rules_after["total"], json!(1));
    assert_eq!(base_rules_after["blocks"][0]["overlay"]["id"], json!(overlay_id));

    let preview = run_ok(&[
        "scheme",
        "preview",
        profile_path.to_str().unwrap(),
        "--base",
        base_path.to_str().unwrap(),
        "--out",
        out_filter.to_str().unwrap(),
        "--include-excerpt",
    ]);
    assert_eq!(preview["safetyReport"]["passed"], Value::Bool(true));
    assert!(preview["bytes"].as_u64().unwrap() > 0);
    assert!(out_filter.exists());
    let written = fs::read_to_string(&out_filter).unwrap();
    assert!(written.contains("Show"));
    assert!(preview["filterExcerpt"].as_str().unwrap().contains("Show"));

    let removed_overlay = run_ok(&[
        "scheme",
        "overlay",
        "remove",
        profile_path.to_str().unwrap(),
        "--id",
        &overlay_id,
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    assert_eq!(removed_overlay["overlayCount"], json!(0));

    let skipped = run_ok(&[
        "scheme",
        "skipped",
        "set",
        profile_path.to_str().unwrap(),
        "--ids",
        "scroll-of-wisdom",
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    assert_eq!(skipped["skippedCount"], json!(1));

    let removed_rule = run_ok(&[
        "scheme",
        "rule",
        "remove",
        profile_path.to_str().unwrap(),
        "--id",
        &rule_id,
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    assert_eq!(removed_rule["ruleCount"], json!(0));
}

#[test]
fn share_encode_decode_and_patch_round_trip() {
    let tmp = tempfile::tempdir().unwrap();
    let profile_path = tmp.path().join("profile.json");
    let code_path = tmp.path().join("code.txt");

    run_ok(&[
        "scheme",
        "new",
        "--server",
        "international",
        "--league",
        "Standard",
        "--out",
        profile_path.to_str().unwrap(),
    ]);

    let encoded = run_ok(&[
        "share",
        "encode",
        profile_path.to_str().unwrap(),
        "--name",
        "RoundTrip",
        "--description",
        "initial share",
        "--out",
        code_path.to_str().unwrap(),
    ]);
    let code = encoded["code"].as_str().unwrap();
    assert!(code.starts_with("POE2F3"));
    assert!(code.bytes().all(|b| b.is_ascii_alphanumeric()));

    let decoded = run_ok(&[
        "share",
        "decode",
        &format!("@{}", code_path.display()),
        "--assign-ids",
    ]);
    assert_eq!(decoded["format"], json!("POE2F3"));
    assert_eq!(decoded["name"], json!("RoundTrip"));
    assert_eq!(decoded["ruleCount"], json!(4));

    let patched = run_ok(&[
        "share",
        "patch",
        code,
        "--name",
        "RoundTripPatched",
        "--strictness",
        "4",
        "--set-skipped",
        "scroll-of-wisdom",
    ]);
    assert_eq!(patched["name"], json!("RoundTripPatched"));
    assert_eq!(patched["share"]["profile"]["strictness"], json!(4));
    assert!(patched["code"].as_str().unwrap().starts_with("POE2F3"));

    // Decode a legacy POE2F1 share code and re-encode it via patch as POE2F3.
    let v1_code = "POE2F1.eyJuYW1lIjoi5omT5a6dIiwicHJvZmlsZSI6eyJzY2hlbWFWZXJzaW9uIjoyLCJsZWFndWUiOiJTdGFuZGFyZCIsInJ1bGVzIjpbXSwic2tpcHBlZEl0ZW1JZHMiOlsiYWxiaW5vLXJob2EtZmVhdGhlciJdfX0";
    let decoded_v1 = run_ok(&["share", "decode", v1_code, "--assign-ids"]);
    assert_eq!(decoded_v1["format"], json!("POE2F1"));
    let upgraded = run_ok(&["share", "patch", v1_code, "--strictness", "2"]);
    assert_eq!(upgraded["sourceFormat"], json!("POE2F1"));
    assert_eq!(upgraded["format"], json!("POE2F3"));
    assert!(upgraded["code"].as_str().unwrap().starts_with("POE2F3"));
}

#[test]
fn package_pack_inspect_and_extract_round_trip() {
    let tmp = tempfile::tempdir().unwrap();
    let profile_path = tmp.path().join("profile.json");
    let base_path = tmp.path().join("Example.filter");
    let pkg_path = tmp.path().join("test.zip");
    let extract_dir = tmp.path().join("extracted");

    fs::write(&base_path, minimal_base_filter()).unwrap();
    run_ok(&[
        "scheme",
        "new",
        "--server",
        "international",
        "--league",
        "Standard",
        "--out",
        profile_path.to_str().unwrap(),
    ]);

    run_ok(&[
        "package",
        "pack",
        "--scheme",
        profile_path.to_str().unwrap(),
        "--base",
        base_path.to_str().unwrap(),
        "--title",
        "TestBundle",
        "--out",
        pkg_path.to_str().unwrap(),
        "--replace",
    ]);

    let inspected = run_ok(&["package", "inspect", pkg_path.to_str().unwrap()]);
    assert_eq!(inspected["verified"], Value::Bool(true));
    assert_eq!(inspected["format"], json!(1));
    assert_eq!(inspected["title"], json!("TestBundle"));
    assert_eq!(inspected["schemes"].as_array().unwrap().len(), 1);
    assert_eq!(inspected["bases"].as_array().unwrap().len(), 1);

    let extracted = run_ok(&[
        "package",
        "extract",
        pkg_path.to_str().unwrap(),
        "--out-dir",
        extract_dir.to_str().unwrap(),
    ]);
    assert_eq!(extracted["verified"], Value::Bool(true));
    assert!(extract_dir.join("index.json").exists());
}

#[test]
fn catalog_market_regex_trade_and_skills() {
    let cats = run_ok(&["catalog", "categories", "--locale", "cn"]);
    assert!(!cats["categories"].as_array().unwrap().is_empty());

    let search = run_ok(&[
        "catalog",
        "search",
        "--query",
        "Divine",
        "--priceable-only",
        "--limit",
        "5",
    ]);
    assert!(!search["items"].as_array().unwrap().is_empty());

    let snapshot = repo_root().join("data/market-snapshot.example.json");
    let mkt = run_ok(&[
        "market",
        "query",
        "--snapshot",
        snapshot.to_str().unwrap(),
        "--limit",
        "10",
    ]);
    assert_eq!(mkt["available"], Value::Bool(true));

    let mods = run_ok(&[
        "regex",
        "mods",
        "--item",
        "waystone",
        "--server",
        "tencent",
        "--limit",
        "5",
    ]);
    let mod_id = mods["mods"][0]["id"].as_str().unwrap().to_owned();

    let cond = json!({
        "tier": [15, null],
        "thresholds": { "itemRarity": 50 },
        "included": [{ "id": mod_id }]
    })
    .to_string();

    let built = run_ok(&[
        "regex",
        "build",
        "--item",
        "waystone",
        "--conditions",
        &cond,
        "--server",
        "tencent",
        "--league",
        "Standard",
    ]);
    assert_eq!(built["regex"]["limit"], json!(250));
    assert!(built["regex"]["text"].as_str().unwrap().len() > 0);

    let trade_cn = run_ok(&[
        "trade",
        "link",
        "--item",
        "waystone",
        "--conditions",
        &cond,
        "--server",
        "tencent",
        "--league",
        "Standard",
    ]);
    assert!(trade_cn["url"]
        .as_str()
        .unwrap()
        .starts_with("https://poe.game.qq.com/trade2/search/poe2/Standard?q="));
    assert!(trade_cn["query"].is_object());

    let trade_intl = run_ok(&[
        "trade",
        "link",
        "--item",
        "tablet",
        "--conditions",
        r#"{"uses":[3,null],"rarity":{"selected":["magic","rare"],"mode":"include"}}"#,
        "--server",
        "international",
        "--league",
        "Standard",
    ]);
    assert!(trade_intl["url"]
        .as_str()
        .unwrap()
        .starts_with("https://www.pathofexile.com/trade2/search/poe2/Standard?q="));
    assert!(!trade_intl["skipped"].as_array().unwrap().is_empty());

    let tmp = tempfile::tempdir().unwrap();
    let saved_file = tmp.path().join("saved-conditions.json");
    let saved = run_ok(&[
        "regex",
        "saved",
        "save",
        "--file",
        saved_file.to_str().unwrap(),
        "--name",
        "T15 高稀有",
        "--item",
        "waystone",
        "--conditions",
        &cond,
    ]);
    let saved_id = saved["saved"]["id"].as_str().unwrap().to_owned();
    let listed = run_ok(&[
        "regex",
        "saved",
        "list",
        "--file",
        saved_file.to_str().unwrap(),
        "--item",
        "waystone",
    ]);
    assert_eq!(listed["count"], json!(1));
    let removed = run_ok(&[
        "regex",
        "saved",
        "remove",
        "--file",
        saved_file.to_str().unwrap(),
        "--id",
        &saved_id,
    ]);
    assert_eq!(removed["removed"], Value::Bool(true));

    let skills = run_ok(&["skills", "list"]);
    assert_eq!(skills["skills"][0]["name"], json!("poe2rf"));
    assert!(!skills["skills"][0]["description"].as_str().unwrap().is_empty());
    assert_eq!(skills["skills"][0]["references"].as_array().unwrap().len(), 3);
    let shown = run_ok(&["skills", "show", "poe2rf"]);
    assert!(shown["content"].as_str().unwrap().contains("name: poe2rf"));
    let shown_ref = run_ok(&["skills", "show", "poe2rf", "--ref", "scheme-schema.md"]);
    assert!(shown_ref["content"].as_str().unwrap().contains("baselineEffectItemId"));
    let skill_dir = tmp.path().join("agent-skills");
    let installed = run_ok(&[
        "skills",
        "install",
        "--target",
        skill_dir.to_str().unwrap(),
    ]);
    assert!(PathBuf::from(installed["path"].as_str().unwrap()).exists());
    assert!(skill_dir.join("poe2rf/references/commands.md").exists());
    assert!(skill_dir.join("poe2rf/references/scheme-schema.md").exists());
    assert!(skill_dir.join("poe2rf/references/regex-trade-schema.md").exists());

    // Usage error returns exit code 2.
    let err = run_err(&["catalog", "search", "--locale", "invalid"], 2);
    assert_eq!(err["code"], json!("usage"));
}

#[test]
fn rule_code_unified_sounds_and_sound_pack_round_trip() {
    let tmp = tempfile::tempdir().unwrap();
    let profile_path = tmp.path().join("profile.json");
    let recv_profile_path = tmp.path().join("recv.json");
    let base_path = tmp.path().join("SoundsBase.filter");
    let custom_sound_path = tmp.path().join("divine_chime.mp3");
    let base_sound_path = tmp.path().join("exalt_base.mp3");
    let pack_path = tmp.path().join("sounds.zip");
    let extract_dir = tmp.path().join("pack_extracted");
    let apply_sounds_dir = tmp.path().join("applied_sounds");
    let out_filter_path = tmp.path().join("out.filter");

    fs::write(&custom_sound_path, b"custom divine chime").unwrap();
    fs::write(&base_sound_path, b"base exalt sound").unwrap();
    fs::write(
        &base_path,
        "Show\n\tClass == \"Stackable Currency\"\n\tBaseType == \"Divine Orb\" \"Exalted Orb\"\n\tSetFontSize 42\n\tCustomAlertSound \"exalt_base.mp3\" 210\n",
    )
    .unwrap();

    run_ok(&[
        "scheme",
        "new",
        "--server",
        "international",
        "--league",
        "Standard",
        "--no-default-rules",
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    run_ok(&[
        "scheme",
        "new",
        "--server",
        "international",
        "--league",
        "Standard",
        "--no-default-rules",
        "--out",
        recv_profile_path.to_str().unwrap(),
    ]);

    // 1. POE2R1 rule encode & decode
    let rule_json = json!({
        "name": "高亮神圣石",
        "enabled": true,
        "hidden": false,
        "target": { "itemEnabled": true, "itemIds": ["divine-orb"], "priceEnabled": false },
        "effects": { "beam": "Red", "sound": { "type": "builtin", "id": 6, "volume": 300 } }
    })
    .to_string();
    let encoded_rule = run_ok(&["rule", "encode", &rule_json, "--league", "Standard"]);
    let rcode = encoded_rule["code"].as_str().unwrap();
    assert!(rcode.starts_with("POE2R1"));
    assert!(rcode.bytes().all(|b| b.is_ascii_alphanumeric()));

    let decoded_rule = run_ok(&["rule", "decode", rcode, "--league", "Standard"]);
    assert_eq!(decoded_rule["ruleCount"], json!(1));
    assert_eq!(decoded_rule["items"][0]["rule"]["name"], json!("高亮神圣石"));

    run_ok(&[
        "rule",
        "import",
        profile_path.to_str().unwrap(),
        "--code",
        rcode,
        "--out",
        profile_path.to_str().unwrap(),
    ]);

    // 2. Unified sounds (`scheme sound set/list`) + preview conflict resolution
    let us_entry = json!({
        "itemIds": ["divine-orb"],
        "sound": { "type": "custom", "fileName": "divine_chime.mp3", "volume": 250 }
    })
    .to_string();
    let set_res = run_ok(&[
        "scheme",
        "sound",
        "set",
        profile_path.to_str().unwrap(),
        "--entry",
        &us_entry,
        "--out",
        profile_path.to_str().unwrap(),
    ]);
    assert_eq!(set_res["unifiedSoundCount"], json!(1));
    let listed_us = run_ok(&["scheme", "sound", "list", profile_path.to_str().unwrap()]);
    assert_eq!(listed_us["count"], json!(1));

    run_ok(&[
        "scheme",
        "preview",
        profile_path.to_str().unwrap(),
        "--base",
        base_path.to_str().unwrap(),
        "--out",
        out_filter_path.to_str().unwrap(),
    ]);
    let generated_filter = fs::read_to_string(&out_filter_path).unwrap();
    assert!(generated_filter.contains("Show # poe2-filter unified-sound"));
    assert!(generated_filter.contains("CustomAlertSound \"divine_chime.mp3\" 250"));
    assert!(generated_filter.contains("\tContinue"));

    // 3. Sound pack (`sound-pack pack/inspect/extract/apply`)
    let packed = run_ok(&[
        "sound-pack",
        "pack",
        "--scheme",
        profile_path.to_str().unwrap(),
        "--sound",
        custom_sound_path.to_str().unwrap(),
        "--base",
        base_path.to_str().unwrap(),
        "--include-base-mappings",
        "--title",
        "CurrencyChimes",
        "--out",
        pack_path.to_str().unwrap(),
    ]);
    assert_eq!(packed["fileCount"], json!(2));
    assert_eq!(packed["entryCount"], json!(2));

    let inspected = run_ok(&["sound-pack", "inspect", pack_path.to_str().unwrap()]);
    assert_eq!(inspected["verified"], json!(true));
    assert_eq!(inspected["title"], json!("CurrencyChimes"));

    let extracted = run_ok(&[
        "sound-pack",
        "extract",
        pack_path.to_str().unwrap(),
        "--out-dir",
        extract_dir.to_str().unwrap(),
    ]);
    assert_eq!(extracted["fileCount"], json!(2));
    assert!(extract_dir.join("sound-pack.json").is_file());
    assert!(extract_dir.join("sounds/divine_chime.mp3").is_file());
    assert!(extract_dir.join("sounds/exalt_base.mp3").is_file());

    let applied = run_ok(&[
        "sound-pack",
        "apply",
        pack_path.to_str().unwrap(),
        "--scheme",
        recv_profile_path.to_str().unwrap(),
        "--mode",
        "merge",
        "--sounds-out-dir",
        apply_sounds_dir.to_str().unwrap(),
        "--out",
        recv_profile_path.to_str().unwrap(),
    ]);
    assert_eq!(applied["unifiedSoundCount"], json!(2));
    assert!(apply_sounds_dir.join("divine_chime.mp3").is_file());
}
