use crate::io::{
    block_key_from_value, collect_taken_ids, new_rule_id, parse_locale, parse_server,
    parse_string_list, read_json_input, read_json_path, read_profile_arg,
    server_name, write_json_file, write_text_file, CliError, CliResult,
};
use clap::{Args, Subcommand};
use poe2_filter_core::{engine, profile_ops, store};
use serde_json::{json, Map, Value};
use std::{collections::HashSet, path::PathBuf};

#[derive(Args)]
pub struct SchemeArgs {
    #[command(subcommand)]
    pub command: SchemeCommand,
}

#[derive(Subcommand)]
pub enum SchemeCommand {
    /// 创建新方案 JSON
    New {
        /// 方案名称
        #[arg(long, default_value = "新方案")]
        name: String,
        /// 方案描述
        #[arg(long, default_value = "")]
        description: String,
        /// 目标服务器：international 或 tencent
        #[arg(long, default_value = "international")]
        server: String,
        /// 目标赛季 ID
        #[arg(long, default_value = "Standard")]
        league: String,
        /// 游戏大版本（省略时按赛季推断）
        #[arg(long)]
        game_version: Option<String>,
        /// 基础过滤器严格度（0–6）
        #[arg(long)]
        strictness: Option<u8>,
        /// 基础过滤器配色风格
        #[arg(long)]
        style: Option<String>,
        /// 物品显示语言：cn、tw 或 us
        #[arg(long)]
        locale: Option<String>,
        /// 不预置默认 4 档价格规则
        #[arg(long)]
        no_default_rules: bool,
        /// 将方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 校验方案结构、规则合法性与字段约束
    Validate {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
    },
    /// 管理方案内的自定义规则
    Rule(RuleArgs),
    /// 管理方案内的跳过物品列表
    Skipped(SkippedArgs),
    /// 检索基础过滤器里的基础规则（返回 blockKey 与原始条件行）
    BaseRules {
        /// 基础过滤器 .filter 文件路径
        #[arg(long)]
        base: PathBuf,
        /// 可选方案 JSON 文件（用于标记已修改/失效的基础规则修改）
        #[arg(long)]
        profile: Option<String>,
        /// 按关键字过滤基础规则
        #[arg(long)]
        query: Option<String>,
        /// 按分节标题过滤
        #[arg(long)]
        section: Option<String>,
        /// 仅返回已被修改的基础规则
        #[arg(long)]
        modified_only: bool,
        /// 最多返回条数
        #[arg(long, default_value_t = 40)]
        limit: usize,
    },
    /// 管理方案内的基础规则修改（Overlay）
    Overlay(OverlayArgs),
    /// 管理方案内的自定义音效（覆盖全部自定义规则与基础过滤器音效）
    Sound(SoundArgs),
    /// 生成过滤器文本并返回安全检查报告与规则应用摘要
    Preview {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 基础过滤器 .filter 文件路径
        #[arg(long)]
        base: PathBuf,
        /// 可选行情快照 JSON 文件路径
        #[arg(long)]
        snapshot: Option<String>,
        /// 将生成的 .filter 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
        /// 在返回 JSON 中附带前若干行过滤文本摘要
        #[arg(long)]
        include_excerpt: bool,
    },
}

#[derive(Args)]
pub struct RuleArgs {
    #[command(subcommand)]
    pub command: RuleCommand,
}

#[derive(Subcommand)]
pub enum RuleCommand {
    /// 列出方案中的规则与顺序
    List {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
    },
    /// 新增一条规则（自动展开 categoryPaths 并生成 ID）
    Add {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 规则 JSON（内联字符串、@file 或 -）
        #[arg(long)]
        rule: String,
        /// 插入位置（0 为顶部；省略时追加到末尾）
        #[arg(long)]
        index: Option<usize>,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 按规则 ID 合并更新一条规则
    Update {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 目标规则 ID
        #[arg(long)]
        id: String,
        /// 要合并的规则字段 JSON（内联字符串、@file 或 -）
        #[arg(long)]
        patch: String,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 按规则 ID 删除一条规则
    Remove {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 目标规则 ID
        #[arg(long)]
        id: String,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 按给定 ID 顺序重排规则
    Reorder {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 完整规则 ID 列表（逗号分隔、JSON 数组、@file 或 -）
        #[arg(long)]
        ids: String,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

#[derive(Args)]
pub struct SkippedArgs {
    #[command(subcommand)]
    pub command: SkippedCommand,
}

#[derive(Subcommand)]
pub enum SkippedCommand {
    /// 设置跳过物品 ID 列表
    Set {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 物品 ID 列表（逗号分隔、JSON 数组、@file 或 -）
        #[arg(long)]
        ids: String,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

#[derive(Args)]
pub struct OverlayArgs {
    #[command(subcommand)]
    pub command: OverlayCommand,
}

#[derive(Subcommand)]
pub enum OverlayCommand {
    /// 列出方案中的基础规则修改
    List {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
    },
    /// 按 blockKey 新增或更新基础规则修改
    Upsert {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 基础规则修改 JSON（内联字符串、@file 或 -）
        #[arg(long)]
        overlay: String,
        /// 可选基础过滤器名称（未在 overlay JSON 中指定 baseName 时使用）
        #[arg(long)]
        base_name: Option<String>,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 按 ID 删除基础规则修改
    Remove {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 目标基础规则修改 ID
        #[arg(long)]
        id: String,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

#[derive(Args)]
pub struct SoundArgs {
    #[command(subcommand)]
    pub command: SoundCommand,
}

#[derive(Subcommand)]
pub enum SoundCommand {
    /// 列出方案中的自定义音效开关与条目
    List {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
    },
    /// 新增或更新自定义音效条目（或切换自定义音效总开关）
    Set {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 自定义音效条目 JSON（{ id?, enabled?, itemIds?, categoryPaths?, excludeCategoryPaths?, muted?, sound? }；内联、@file 或 -）
        #[arg(long)]
        entry: Option<String>,
        /// 自定义音效总开关（true 或 false）
        #[arg(long)]
        enabled: Option<bool>,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 按条目 ID 或物品 ID 移除自定义音效配置
    Remove {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 目标自定义音效条目 ID
        #[arg(long)]
        id: Option<String>,
        /// 要移除自定义音效的物品 ID 列表（逗号分隔、JSON 数组、@file 或 -）
        #[arg(long)]
        items: Option<String>,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 清空方案中的全部自定义音效条目
    Clear {
        /// 方案 JSON 文件路径（可用 - 从标准输入读取）
        profile: String,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

pub fn run(args: SchemeArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        SchemeCommand::New {
            name,
            description,
            server,
            league,
            game_version,
            strictness,
            style,
            locale,
            no_default_rules,
            out,
        } => {
            let server = parse_server(&server)?;
            let mut payload = json!({
                "server": server_name(server),
                "league": league.trim(),
                "useDefaultRules": !no_default_rules,
            });
            if let Some(gv) = game_version.filter(|s| !s.trim().is_empty()) {
                payload["gameVersion"] = Value::String(gv.trim().to_owned());
            }
            let mut profile: Value =
                engine::call("defaultProfile", payload).map_err(CliError::engine)?;
            apply_meta_fields(
                &mut profile,
                strictness,
                style.as_deref(),
                locale.as_deref(),
            )?;
            let validated = validate_profile(&profile)?;
            let rule_count = validated["rules"].as_array().map_or(0, Vec::len);
            let mut out_body = json!({
                "name": name.trim(),
                "description": description.trim(),
                "ruleCount": rule_count,
                "profile": validated,
            });
            if let Some(path) = out {
                write_json_file(&path, &validated, pretty)?;
                out_body["out"] = json!(path.display().to_string());
            }
            Ok(out_body)
        }
        SchemeCommand::Validate { profile } => {
            let raw = read_profile_arg(&profile)?;
            let validated = validate_profile(&raw)?;
            Ok(json!({
                "valid": true,
                "ruleCount": validated["rules"].as_array().map_or(0, Vec::len),
                "overlayCount": validated["overlays"].as_array().map_or(0, Vec::len),
                "unifiedSoundCount": validated["unifiedSounds"]["entries"].as_array().map_or(0, Vec::len),
                "skippedCount": validated["skippedItemIds"].as_array().map_or(0, Vec::len),
                "profile": validated,
            }))
        }
        SchemeCommand::Rule(rule_args) => run_rule(rule_args, pretty),
        SchemeCommand::Skipped(skipped_args) => run_skipped(skipped_args, pretty),
        SchemeCommand::BaseRules {
            base,
            profile,
            query,
            section,
            modified_only,
            limit,
        } => {
            let text = read_base_filter(&base)?;
            let base_name = base
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("base.filter")
                .to_owned();
            let overlays = match profile {
                Some(spec) => {
                    let loaded = read_profile_arg(&spec)?;
                    loaded
                        .get("overlays")
                        .cloned()
                        .unwrap_or_else(|| json!([]))
                }
                None => json!([]),
            };
            let overlays_list = overlays.as_array().cloned().unwrap_or_default();
            let result: Value = engine::call(
                "baseRules",
                json!({
                    "text": text,
                    "audio": {},
                    "baseName": base_name,
                    "overlays": overlays,
                }),
            )
            .map_err(CliError::engine)?;
            let status_map = result["overlays"].as_object();
            let mut overlay_by_key = Map::new();
            let mut invalid_overlays = Vec::new();
            for ov in &overlays_list {
                let ov_id = ov["id"].as_str().unwrap_or("");
                let status = status_map.and_then(|m| m.get(ov_id));
                if status.and_then(|s| s["state"].as_str()) == Some("invalid") {
                    invalid_overlays.push(json!({
                        "id": ov_id,
                        "baseName": ov["baseName"],
                        "reason": status.and_then(|s| s["reason"].as_str()).unwrap_or(""),
                    }));
                } else {
                    let key = block_key_from_value(&ov["conditions"]);
                    if !key.is_empty() {
                        overlay_by_key.insert(key, ov.clone());
                    }
                }
            }
            let q = query
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            let sec = section
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            let max_items = limit.clamp(1, 500);
            let blocks = result["rules"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|rule| {
                    let key = block_key_from_value(&rule["conditions"]);
                    let matched_overlay = overlay_by_key.get(&key).cloned();
                    if modified_only && matched_overlay.is_none() {
                        return None;
                    }
                    if let Some(sec_q) = sec.as_deref() {
                        let s = rule["section"].as_str().unwrap_or("").to_ascii_lowercase();
                        if !s.contains(sec_q) {
                            return None;
                        }
                    }
                    if let Some(text_q) = q.as_deref() {
                        let hay = format!(
                            "{}\n{}\n{}\n{}\n{}",
                            rule["label"].as_str().unwrap_or(""),
                            rule["detail"].as_str().unwrap_or(""),
                            rule["comment"].as_str().unwrap_or(""),
                            rule["section"].as_str().unwrap_or(""),
                            key,
                        )
                        .to_ascii_lowercase();
                        if !hay.contains(text_q) {
                            return None;
                        }
                    }
                    let mut entry = json!({
                        "index": rule["index"],
                        "blockKey": key,
                        "section": rule["section"],
                        "label": rule["label"],
                        "detail": rule["detail"],
                        "comment": rule["comment"],
                        "hidden": rule["hidden"],
                        "conditions": rule["conditions"],
                        "effects": rule["effects"],
                    });
                    if let Some(ov) = matched_overlay {
                        entry["overlay"] = ov;
                    }
                    Some(entry)
                })
                .collect::<Vec<_>>();
            let total = blocks.len();
            let truncated = total > max_items;
            Ok(json!({
                "baseName": base_name,
                "total": total,
                "truncated": truncated,
                "blocks": blocks.into_iter().take(max_items).collect::<Vec<_>>(),
                "invalidOverlays": invalid_overlays,
            }))
        }
        SchemeCommand::Overlay(overlay_args) => run_overlay(overlay_args, pretty),
        SchemeCommand::Sound(sound_args) => run_sound(sound_args, pretty),
        SchemeCommand::Preview {
            profile,
            base,
            snapshot,
            out,
            include_excerpt,
        } => {
            let loaded = read_profile_arg(&profile)?;
            let baseline = read_base_filter(&base)?;
            let baseline_name = base
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("base.filter")
                .to_owned();
            let market = match snapshot {
                Some(spec) => Some(read_json_path(&spec)?),
                None => None,
            };
            let mut payload = json!({
                "profile": loaded,
                "baseline": baseline,
                "baselineName": baseline_name,
                "distinguishCustom": false,
            });
            if let Some(m) = market {
                payload["market"] = m;
            }
            let generated: Value =
                engine::call("generate", payload).map_err(CliError::engine)?;
            let filter_text = generated["filterFile"].as_str().unwrap_or("");
            let line_count = filter_text.lines().count();
            let mut body = json!({
                "baselineName": baseline_name,
                "baselineFile": generated.get("baselineFile").cloned().unwrap_or(Value::Null),
                "bytes": filter_text.len(),
                "lines": line_count,
                "soundFiles": generated.get("soundFiles").cloned().unwrap_or_else(|| json!([])),
                "safetyReport": generated.get("safetyReport").cloned().unwrap_or(Value::Null),
                "appliedRules": generated.get("appliedRules").cloned().unwrap_or_else(|| json!([])),
                "marketIssue": generated.get("marketIssue").cloned().unwrap_or(Value::Null),
            });
            if let Some(out_path) = out {
                write_text_file(&out_path, filter_text)?;
                body["out"] = json!(out_path.display().to_string());
            }
            if include_excerpt {
                let excerpt = filter_text.lines().take(120).collect::<Vec<_>>().join("\n");
                body["filterExcerpt"] = Value::String(excerpt);
            }
            Ok(body)
        }
    }
}

fn run_rule(args: RuleArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        RuleCommand::List { profile } => {
            let loaded = read_profile_arg(&profile)?;
            let rules = loaded["rules"].as_array().cloned().unwrap_or_default();
            Ok(json!({
                "count": rules.len(),
                "rules": rules,
            }))
        }
        RuleCommand::Add {
            profile,
            rule,
            index,
            out,
        } => {
            let mut loaded = read_profile_arg(&profile)?;
            let rule_input = read_json_input(&rule)?;
            let (added_id, expanded) = add_rule(&mut loaded, rule_input, index)?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "ruleId": added_id,
                "ruleCount": validated["rules"].as_array().map_or(0, Vec::len),
                "expandedCount": expanded["expandedCount"],
                "skippedUnsupportedCount": expanded["skippedUnsupportedCount"],
                "skippedSample": expanded["skippedSample"],
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
        RuleCommand::Update {
            profile,
            id,
            patch,
            out,
        } => {
            let mut loaded = read_profile_arg(&profile)?;
            let patch_input = read_json_input(&patch)?;
            let expanded = update_rule(&mut loaded, &id, patch_input)?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "ruleId": id,
                "ruleCount": validated["rules"].as_array().map_or(0, Vec::len),
                "expandedCount": expanded["expandedCount"],
                "skippedUnsupportedCount": expanded["skippedUnsupportedCount"],
                "skippedSample": expanded["skippedSample"],
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
        RuleCommand::Remove { profile, id, out } => {
            let mut loaded = read_profile_arg(&profile)?;
            remove_rule(&mut loaded, &id)?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "ruleId": id,
                "ruleCount": validated["rules"].as_array().map_or(0, Vec::len),
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
        RuleCommand::Reorder { profile, ids, out } => {
            let mut loaded = read_profile_arg(&profile)?;
            let id_list = parse_string_list(&ids)?;
            reorder_rules(&mut loaded, &id_list)?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "ruleCount": validated["rules"].as_array().map_or(0, Vec::len),
                "order": id_list,
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
    }
}

fn run_skipped(args: SkippedArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        SkippedCommand::Set { profile, ids, out } => {
            let mut loaded = read_profile_arg(&profile)?;
            let id_list = parse_string_list(&ids)?;
            set_skipped(&mut loaded, id_list.clone())?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "skippedCount": validated["skippedItemIds"].as_array().map_or(0, Vec::len),
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
    }
}

fn run_overlay(args: OverlayArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        OverlayCommand::List { profile } => {
            let loaded = read_profile_arg(&profile)?;
            let overlays = loaded["overlays"].as_array().cloned().unwrap_or_default();
            Ok(json!({
                "count": overlays.len(),
                "overlays": overlays,
            }))
        }
        OverlayCommand::Upsert {
            profile,
            overlay,
            base_name,
            out,
        } => {
            let mut loaded = read_profile_arg(&profile)?;
            let mut overlay_input = read_json_input(&overlay)?;
            if let Some(bn) = base_name.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
                if let Some(obj) = overlay_input.as_object_mut() {
                    obj.entry("baseName".to_owned())
                        .or_insert_with(|| Value::String(bn));
                }
            }
            let overlay_id = upsert_overlay(&mut loaded, overlay_input)?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "overlayId": overlay_id,
                "overlayCount": validated["overlays"].as_array().map_or(0, Vec::len),
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
        OverlayCommand::Remove { profile, id, out } => {
            let mut loaded = read_profile_arg(&profile)?;
            remove_overlay(&mut loaded, &id)?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "overlayId": id,
                "overlayCount": validated["overlays"].as_array().map_or(0, Vec::len),
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
    }
}

pub fn validate_profile(profile: &Value) -> CliResult<Value> {
    engine::call("validate", profile).map_err(CliError::validation)
}

pub fn apply_meta_fields(
    profile: &mut Value,
    strictness: Option<u8>,
    style: Option<&str>,
    locale: Option<&str>,
) -> CliResult<()> {
    let obj = profile
        .as_object_mut()
        .ok_or_else(|| CliError::validation("方案必须是 JSON 对象"))?;
    if let Some(level) = strictness {
        if level > 6 {
            return Err(CliError::usage("strictness 必须在 0–6 之间"));
        }
        obj.insert("strictness".into(), json!(level));
    }
    if let Some(s) = style {
        obj.insert("style".into(), Value::String(s.trim().to_owned()));
    }
    if let Some(loc) = locale {
        obj.insert("locale".into(), Value::String(parse_locale(loc)?.to_owned()));
    }
    Ok(())
}

pub fn add_rule(
    profile: &mut Value,
    rule_input: Value,
    index: Option<usize>,
) -> CliResult<(String, Value)> {
    let mut op = json!({ "kind": "addRule", "rule": rule_input });
    if let Some(pos) = index {
        op["index"] = json!(pos);
    }
    let out = profile_ops::mutate(profile, op, false).map_err(CliError::validation)?;
    *profile = out["profile"].clone();
    let details = out["details"].clone();
    let assigned_id = details["ruleId"].as_str().unwrap_or_default().to_owned();
    Ok((assigned_id, details))
}

pub fn update_rule(profile: &mut Value, id: &str, patch_input: Value) -> CliResult<Value> {
    let out = profile_ops::mutate(
        profile,
        json!({ "kind": "updateRule", "ruleId": id, "patch": patch_input }),
        false,
    )
    .map_err(|err| {
        if err.contains("未找到规则") {
            CliError::not_found(err)
        } else {
            CliError::validation(err)
        }
    })?;
    *profile = out["profile"].clone();
    Ok(out["details"].clone())
}

pub fn remove_rule(profile: &mut Value, id: &str) -> CliResult<()> {
    let out = profile_ops::mutate(
        profile,
        json!({ "kind": "removeRule", "ruleId": id }),
        false,
    )
    .map_err(|err| {
        if err.contains("未找到规则") {
            CliError::not_found(err)
        } else {
            CliError::validation(err)
        }
    })?;
    *profile = out["profile"].clone();
    Ok(())
}

pub fn reorder_rules(profile: &mut Value, ids: &[String]) -> CliResult<()> {
    let out = profile_ops::mutate(
        profile,
        json!({ "kind": "reorderRules", "ruleIds": ids }),
        false,
    )
    .map_err(CliError::validation)?;
    *profile = out["profile"].clone();
    Ok(())
}

pub fn set_skipped(profile: &mut Value, ids: Vec<String>) -> CliResult<()> {
    let out = profile_ops::mutate(
        profile,
        json!({ "kind": "setSkippedItems", "itemIds": ids }),
        false,
    )
    .map_err(CliError::validation)?;
    *profile = out["profile"].clone();
    Ok(())
}

pub fn upsert_overlay(profile: &mut Value, mut overlay_input: Value) -> CliResult<String> {
    let used = collect_scheme_ids(profile);
    let fallback_base_name = profile["baseFilter"]["name"]
        .as_str()
        .or_else(|| profile["baseFilterHint"].as_str())
        .map(str::to_owned);
    let input_obj = overlay_input
        .as_object_mut()
        .ok_or_else(|| CliError::validation("overlay 必须是 JSON 对象"))?;
    if !input_obj.contains_key("conditions") {
        if let Some(matched) = input_obj.remove("match") {
            input_obj.insert("conditions".into(), matched);
        } else if let Some(raw_key) = input_obj.get("blockKey").and_then(Value::as_str) {
            let lines: Vec<String> = raw_key
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_owned)
                .collect();
            if !lines.is_empty() {
                input_obj.insert("conditions".into(), json!(lines));
            }
        }
    } else {
        input_obj.remove("match");
    }
    let key = input_obj
        .get("conditions")
        .map(block_key_from_value)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            input_obj
                .get("blockKey")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
        })
        .ok_or_else(|| CliError::validation("overlay 需要提供 conditions 或 blockKey"))?;
    input_obj.remove("blockKey");
    if input_obj
        .get("baseName")
        .and_then(Value::as_str)
        .is_none_or(|s| s.trim().is_empty())
    {
        if let Some(bn) = fallback_base_name {
            input_obj.insert("baseName".into(), Value::String(bn));
        }
    }
    let explicit_id = input_obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let overlays = profile
        .as_object_mut()
        .ok_or_else(|| CliError::validation("方案必须是 JSON 对象"))?
        .entry("overlays")
        .or_insert_with(|| json!([]));
    let list = overlays
        .as_array_mut()
        .ok_or_else(|| CliError::validation("overlays 必须是数组"))?;

    if let Some(existing) = list.iter_mut().find(|item| {
        if let Some(id) = explicit_id.as_deref() {
            if item["id"].as_str() == Some(id) {
                return true;
            }
        }
        item.get("conditions")
            .map(block_key_from_value)
            .as_deref()
            == Some(key.as_str())
    }) {
        let existing_id = existing["id"].as_str().unwrap_or("").to_owned();
        let existing_obj = existing
            .as_object_mut()
            .ok_or_else(|| CliError::validation("overlay 必须是 JSON 对象"))?;
        merge_json(existing_obj, input_obj);
        if !existing_id.is_empty() {
            existing_obj.insert("id".into(), Value::String(existing_id.clone()));
            return Ok(existing_id);
        }
        let id = new_rule_id(&used)?;
        existing_obj.insert("id".into(), Value::String(id.clone()));
        return Ok(id);
    }

    let id = match explicit_id {
        Some(id) => id,
        None => new_rule_id(&used)?,
    };
    input_obj.insert("id".into(), Value::String(id.clone()));
    if !input_obj.contains_key("enabled") {
        input_obj.insert("enabled".into(), Value::Bool(true));
    }
    if !input_obj.contains_key("effects") {
        input_obj.insert("effects".into(), json!({}));
    }
    list.push(overlay_input);
    Ok(id)
}

pub fn remove_overlay(profile: &mut Value, id: &str) -> CliResult<()> {
    let out = profile_ops::mutate(
        profile,
        json!({ "kind": "removeOverlay", "overlayId": id }),
        false,
    )
    .map_err(|err| {
        if err.contains("未找到") {
            CliError::not_found(err)
        } else {
            CliError::validation(err)
        }
    })?;
    *profile = out["profile"].clone();
    Ok(())
}

fn read_base_filter(path: &PathBuf) -> CliResult<String> {
    store::load_expanded_filter_file(path)
        .map(|baseline| baseline.text)
        .map_err(CliError::validation)
}

fn merge_json(target: &mut Map<String, Value>, patch: &Map<String, Value>) {
    for (key, value) in patch {
        if let Some(Value::Object(existing)) = target.get_mut(key) {
            if let Some(incoming) = value.as_object() {
                merge_json(existing, incoming);
                continue;
            }
        }
        target.insert(key.clone(), value.clone());
    }
}

pub fn collect_scheme_ids(profile: &Value) -> HashSet<String> {
    let mut ids = collect_taken_ids(profile);
    if let Some(entries) = profile
        .get("unifiedSounds")
        .and_then(|u| u.get("entries"))
        .and_then(Value::as_array)
    {
        for entry in entries {
            if let Some(id) = entry.get("id").and_then(Value::as_str) {
                if !id.is_empty() {
                    ids.insert(id.to_owned());
                }
            }
        }
    }
    ids
}

fn run_sound(args: SoundArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        SoundCommand::List { profile } => {
            let loaded = read_profile_arg(&profile)?;
            let enabled = loaded
                .get("unifiedSounds")
                .and_then(|u| u.get("enabled"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let entries = loaded
                .get("unifiedSounds")
                .and_then(|u| u.get("entries"))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            Ok(json!({
                "enabled": enabled,
                "count": entries.len(),
                "entries": entries,
            }))
        }
        SoundCommand::Set {
            profile,
            entry,
            enabled,
            out,
        } => {
            if entry.is_none() && enabled.is_none() {
                return Err(CliError::usage("请提供 --entry 或 --enabled 至少一项"));
            }
            let mut loaded = read_profile_arg(&profile)?;
            let mut entry_id = None;
            let mut expanded_count = 0usize;
            if let Some(raw_spec) = entry {
                let entry_input = read_json_input(&raw_spec)?;
                let (assigned, exp) = upsert_unified_sound(&mut loaded, entry_input)?;
                entry_id = Some(assigned);
                expanded_count = exp;
            }
            if let Some(flag) = enabled {
                set_unified_sounds_enabled(&mut loaded, flag)?;
            }
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "entryId": entry_id,
                "expandedCount": expanded_count,
                "enabled": validated["unifiedSounds"]["enabled"].as_bool().unwrap_or(true),
                "unifiedSoundCount": validated["unifiedSounds"]["entries"].as_array().map_or(0, Vec::len),
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
        SoundCommand::Remove {
            profile,
            id,
            items,
            out,
        } => {
            if id.is_none() && items.is_none() {
                return Err(CliError::usage("请提供 --id 或 --items 至少一项"));
            }
            let mut loaded = read_profile_arg(&profile)?;
            let item_list = match items {
                Some(spec) => parse_string_list(&spec)?,
                None => Vec::new(),
            };
            remove_unified_sound(&mut loaded, id.as_deref(), &item_list)?;
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "unifiedSoundCount": validated["unifiedSounds"]["entries"].as_array().map_or(0, Vec::len),
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
        SoundCommand::Clear { profile, out } => {
            let mut loaded = read_profile_arg(&profile)?;
            if let Some(u) = loaded
                .as_object_mut()
                .and_then(|o| o.get_mut("unifiedSounds"))
                .and_then(Value::as_object_mut)
            {
                u.insert("entries".into(), json!([]));
            }
            let validated = validate_profile(&loaded)?;
            let mut body = json!({
                "unifiedSoundCount": 0,
                "profile": validated,
            });
            write_profile_out(out, &validated, pretty, &mut body)?;
            Ok(body)
        }
    }
}

pub fn set_unified_sounds_enabled(profile: &mut Value, enabled: bool) -> CliResult<()> {
    let out = profile_ops::mutate(
        profile,
        json!({ "kind": "setUnifiedSoundsEnabled", "enabled": enabled }),
        false,
    )
    .map_err(CliError::validation)?;
    *profile = out["profile"].clone();
    Ok(())
}

pub fn upsert_unified_sound(profile: &mut Value, entry_input: Value) -> CliResult<(String, usize)> {
    let out = profile_ops::mutate(
        profile,
        json!({ "kind": "upsertUnifiedSound", "entry": entry_input }),
        false,
    )
    .map_err(CliError::validation)?;
    *profile = out["profile"].clone();
    let entry_id = out["details"]["entryId"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let expanded_count = out["details"]["expandedCount"].as_u64().unwrap_or(0) as usize;
    Ok((entry_id, expanded_count))
}

pub fn remove_unified_sound(
    profile: &mut Value,
    entry_id: Option<&str>,
    remove_items: &[String],
) -> CliResult<()> {
    let out = profile_ops::mutate(
        profile,
        json!({
            "kind": "removeUnifiedSound",
            "entryId": entry_id,
            "removeItems": remove_items,
        }),
        false,
    )
    .map_err(|err| {
        if err.contains("未找到") {
            CliError::not_found(err)
        } else {
            CliError::validation(err)
        }
    })?;
    *profile = out["profile"].clone();
    Ok(())
}

fn write_profile_out(
    out: Option<PathBuf>,
    profile: &Value,
    pretty: bool,
    body: &mut Value,
) -> CliResult<()> {
    if let Some(path) = out {
        write_json_file(&path, profile, pretty)?;
        body["out"] = json!(path.display().to_string());
    }
    Ok(())
}
