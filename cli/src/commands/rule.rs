use crate::commands::scheme;
use crate::io::{
    read_json_input, read_profile_arg, read_text_input, write_json_file, write_text_file, CliError,
    CliResult,
};
use clap::{Args, Subcommand};
use poe2_filter_core::{
    i18n::{self, current_locale},
    rule_code,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    path::PathBuf,
};

pub type RuleArgs = RuleCodeArgs;

#[derive(Args)]
pub struct RuleCodeArgs {
    #[command(subcommand)]
    pub command: RuleCodeCommand,
}

#[derive(Subcommand)]
pub enum RuleCodeCommand {
    /// 将单条或多条规则（或方案中选定的规则）编码为 POE2R1 规则码
    Encode {
        /// 规则 JSON、规则数组 JSON，或方案 JSON（支持内联 JSON、@file 或 -）
        input: String,
        /// 当输入为方案 JSON 时，只导出指定规则 ID（可重复；省略时导出全部自定义规则）
        #[arg(long = "id")]
        ids: Vec<String>,
        /// 指定赛季（用于推断物品目录版本）
        #[arg(long)]
        league: Option<String>,
        /// 指定游戏大版本（如 1.0.0 或 0.5.5）
        #[arg(long)]
        game_version: Option<String>,
        /// 将规则码写入指定文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 解码一段文本中的一个或多个 POE2R1 规则码
    Decode {
        /// 规则码字符串、包含规则码的文本、@file 或 -
        code: String,
        /// 按目标赛季校验物品目录版本
        #[arg(long)]
        league: Option<String>,
        /// 按目标游戏大版本校验物品目录版本
        #[arg(long)]
        game_version: Option<String>,
        /// 将缺失的自定义音效自动替换为内置回退音效
        #[arg(long)]
        apply_fallback: bool,
        /// 将解码后的规则数组 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 将 POE2R1 规则码导入到方案 JSON 文件
    Import {
        /// 目标方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 规则码字符串、@file 或 -
        #[arg(long)]
        code: String,
        /// 插入位置（0 为顶部；省略时追加到末尾）
        #[arg(long)]
        index: Option<usize>,
        /// 缺失自定义音效时保留原文件名（默认回退为内置音效）
        #[arg(long)]
        keep_missing_sounds: bool,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

pub fn run(args: RuleCodeArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        RuleCodeCommand::Encode {
            input,
            ids,
            league,
            game_version,
            out,
        } => {
            let raw = read_rule_encode_source(&input)?;
            let (rules, inferred_league, inferred_gv) = extract_rules_for_encode(raw, &ids)?;
            let eff_league = league.as_deref().or(inferred_league.as_deref());
            let eff_gv = game_version.as_deref().or(inferred_gv.as_deref());
            let code = rule_code::encode(&rules, eff_league, eff_gv, &BTreeMap::new())
                .map_err(CliError::validation)?;
            let mut body = json!({
                "format": rule_code::PREFIX,
                "ruleCount": rules.len(),
                "length": code.len(),
                "code": code,
            });
            if let Some(path) = out {
                write_text_file(&path, &code)?;
                body["out"] = json!(path.display().to_string());
            }
            Ok(body)
        }
        RuleCodeCommand::Decode {
            code,
            league,
            game_version,
            apply_fallback,
            out,
        } => {
            let raw_text = read_text_input(&code)?;
            let inspection = rule_code::inspect(
                &raw_text,
                league.as_deref(),
                game_version.as_deref(),
                &HashSet::new(),
                &BTreeMap::new(),
                &BTreeSet::new(),
            )
            .map_err(CliError::parse)?;
            let rules: Vec<Value> = inspection
                .items
                .iter()
                .map(|item| {
                    let mut rule = item.rule.clone();
                    if apply_fallback {
                        if let Some(missing) = &item.missing_sound {
                            if let Some(eff) =
                                rule.get_mut("effects").and_then(Value::as_object_mut)
                            {
                                eff.insert(
                                    "sound".into(),
                                    serde_json::to_value(&missing.fallback).unwrap_or(Value::Null),
                                );
                            }
                        }
                    }
                    rule
                })
                .collect();
            let rules_json = Value::Array(rules);
            let mut body = json!({
                "format": rule_code::PREFIX,
                "catalogVersion": inspection.catalog_version,
                "gameVersion": inspection.game_version,
                "ignored": inspection.ignored,
                "ruleCount": inspection.items.len(),
                "rules": rules_json,
                "items": inspection.items,
            });
            if let Some(path) = out {
                write_json_file(&path, &body["rules"], pretty)?;
                body["out"] = json!(path.display().to_string());
            }
            Ok(body)
        }
        RuleCodeCommand::Import {
            profile,
            code,
            index,
            keep_missing_sounds,
            out,
        } => {
            let mut prof = read_profile_arg(&profile)?;
            let raw_code = read_text_input(&code)?;
            let prof_league = prof
                .get("league")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let prof_gv = prof
                .get("gameVersion")
                .and_then(Value::as_str)
                .map(str::to_owned);

            let known_sounds = collect_profile_custom_sounds(&prof);
            let inspection = rule_code::inspect(
                &raw_code,
                prof_league.as_deref(),
                prof_gv.as_deref(),
                &known_sounds,
                &BTreeMap::new(),
                &BTreeSet::new(),
            )
            .map_err(CliError::parse)?;

            let mut taken_names: HashSet<String> = prof
                .get("rules")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|r| r.get("name").and_then(Value::as_str).map(str::to_owned))
                .collect();

            let mut insert_at = index;
            let mut imported_ids = Vec::with_capacity(inspection.items.len());
            let mut fallback_applied = 0usize;

            for item in inspection.items {
                let mut rule = item.rule;
                if !keep_missing_sounds {
                    if let Some(missing) = &item.missing_sound {
                        if let Some(eff) = rule.get_mut("effects").and_then(Value::as_object_mut) {
                            eff.insert(
                                "sound".into(),
                                serde_json::to_value(&missing.fallback).unwrap_or(Value::Null),
                            );
                            fallback_applied += 1;
                        }
                    }
                }
                if let Some(obj) = rule.as_object_mut() {
                    if let Some(raw_name) = obj.get("name").and_then(Value::as_str) {
                        let unique_name = deduplicate_rule_name(raw_name, &taken_names);
                        taken_names.insert(unique_name.clone());
                        obj.insert("name".into(), Value::String(unique_name));
                    }
                    obj.remove("id");
                }
                let new_id = scheme::add_rule(&mut prof, rule, insert_at)?;
                imported_ids.push(new_id);
                if let Some(pos) = &mut insert_at {
                    *pos += 1;
                }
            }

            let validated = scheme::validate_profile(&prof)?;
            let mut body = json!({
                "importedCount": imported_ids.len(),
                "importedIds": imported_ids,
                "fallbackApplied": fallback_applied,
                "ruleCount": validated["rules"].as_array().map_or(0, Vec::len),
                "profile": validated,
            });
            if let Some(path) = out {
                write_json_file(&path, &body["profile"], pretty)?;
                body["out"] = json!(path.display().to_string());
            }
            Ok(body)
        }
    }
}

fn read_rule_encode_source(spec: &str) -> CliResult<Value> {
    let trimmed = spec.trim();
    if trimmed == "-" || trimmed.starts_with('@') || trimmed.starts_with('{') || trimmed.starts_with('[') {
        read_json_input(trimmed)
    } else {
        read_json_input(&format!("@{trimmed}"))
    }
}

fn extract_rules_for_encode(
    raw: Value,
    ids: &[String],
) -> CliResult<(Vec<Value>, Option<String>, Option<String>)> {
    match raw {
        Value::Array(arr) => {
            if !ids.is_empty() {
                return Err(CliError::usage("输入为规则数组时不支持 --id 筛选"));
            }
            Ok((arr, None, None))
        }
        Value::Object(mut obj) => {
            let inner_prof = if obj.contains_key("profile") && !obj.contains_key("rules") {
                obj.remove("profile")
            } else if obj.contains_key("rules") {
                Some(Value::Object(std::mem::take(&mut obj)))
            } else {
                None
            };

            if let Some(prof) = inner_prof {
                let p_obj = prof
                    .as_object()
                    .ok_or_else(|| CliError::validation("方案必须是 JSON 对象"))?;
                let league = p_obj.get("league").and_then(Value::as_str).map(str::to_owned);
                let gv = p_obj
                    .get("gameVersion")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let all_rules = p_obj
                    .get("rules")
                    .and_then(Value::as_array)
                    .ok_or_else(|| CliError::validation("方案缺少 rules 数组"))?;
                if ids.is_empty() {
                    return Ok((all_rules.clone(), league, gv));
                }
                let mut picked = Vec::with_capacity(ids.len());
                for target_id in ids {
                    let wanted = target_id.trim();
                    let found = all_rules
                        .iter()
                        .find(|r| r.get("id").and_then(Value::as_str) == Some(wanted))
                        .ok_or_else(|| CliError::not_found(format!("找不到规则 ID「{wanted}」")))?;
                    picked.push(found.clone());
                }
                Ok((picked, league, gv))
            } else {
                if !ids.is_empty() {
                    return Err(CliError::usage("输入为单条规则对象时不支持 --id 筛选"));
                }
                Ok((vec![Value::Object(obj)], None, None))
            }
        }
        _ => Err(CliError::validation("输入必须是规则对象、规则数组或方案对象")),
    }
}

fn collect_profile_custom_sounds(profile: &Value) -> HashSet<String> {
    let mut out = HashSet::new();
    for key in ["rules", "overlays"] {
        if let Some(arr) = profile.get(key).and_then(Value::as_array) {
            for item in arr {
                if key == "rules" && item.get("baselineEffectItemId").is_some() {
                    continue;
                }
                if let Some(snd) = item
                    .get("effects")
                    .and_then(|e| e.get("sound"))
                    .and_then(Value::as_object)
                {
                    if snd.get("type").and_then(Value::as_str) == Some("custom") {
                        if let Some(name) = snd.get("fileName").and_then(Value::as_str) {
                            out.insert(name.to_owned());
                        }
                    }
                }
            }
        }
    }
    if let Some(entries) = profile
        .get("unifiedSounds")
        .and_then(|u| u.get("entries"))
        .and_then(Value::as_array)
    {
        for entry in entries {
            if let Some(snd) = entry.get("sound").and_then(Value::as_object) {
                if snd.get("type").and_then(Value::as_str) == Some("custom") {
                    if let Some(name) = snd.get("fileName").and_then(Value::as_str) {
                        out.insert(name.to_owned());
                    }
                }
            }
        }
    }
    out
}

fn deduplicate_rule_name(name: &str, taken: &HashSet<String>) -> String {
    if !taken.contains(name) {
        return name.to_owned();
    }
    let locale = current_locale();
    for n in 1u32.. {
        let candidate = i18n::duplicate_name(locale, name, (n > 1).then_some(n));
        let trimmed_candidate: String = if candidate.chars().count() > 100 {
            let suffix = i18n::duplicate_name(locale, "", (n > 1).then_some(n));
            let suffix_len = suffix.chars().count();
            let prefix: String = name.chars().take(100usize.saturating_sub(suffix_len)).collect();
            format!("{}{}", prefix.trim_end(), suffix)
        } else {
            candidate
        };
        if !taken.contains(&trimmed_candidate) {
            return trimmed_candidate;
        }
    }
    name.to_owned()
}
