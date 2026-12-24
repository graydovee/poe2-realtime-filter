use crate::commands::scheme;
use crate::io::{
    parse_string_list, read_json_input, read_json_path, read_text_input, write_json_file,
    write_text_file, CliError, CliResult,
};
use clap::{Args, Subcommand};
use poe2_filter_core::{
    engine,
    share_code::{self, Share},
};
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Args)]
pub struct ShareArgs {
    #[command(subcommand)]
    pub command: ShareCommand,
}

#[derive(Subcommand)]
pub enum ShareCommand {
    /// 将方案或分享对象 JSON 编码为 POE2F2 分享码
    Encode {
        /// 方案 JSON 或 {name,description,profile} JSON 文件路径（可用 - 从标准输入读取）
        input: String,
        /// 覆盖方案名称
        #[arg(long)]
        name: Option<String>,
        /// 覆盖方案描述
        #[arg(long)]
        description: Option<String>,
        /// 将分享码写入指定文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 解码 POE2F1 或 POE2F2 分享码
    Decode {
        /// 分享码字符串、@file 或 -
        code: String,
        /// 为规则和基础规则修改生成 8 位 base62 ID
        #[arg(long)]
        assign_ids: bool,
        /// 可选的线上赛季列表，用于计算 needsLeagueChoice
        #[arg(long)]
        leagues: Option<String>,
        /// 将解码结果写入 JSON 文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 解码分享码、应用改动、校验并重新编码为 POE2F2
    Patch {
        /// 分享码字符串、@file 或 -
        code: String,
        /// 修改方案名称
        #[arg(long)]
        name: Option<String>,
        /// 修改方案描述
        #[arg(long)]
        description: Option<String>,
        /// 修改赛季
        #[arg(long)]
        league: Option<String>,
        /// 修改严格度（0–6）
        #[arg(long)]
        strictness: Option<u8>,
        /// 修改配色风格
        #[arg(long)]
        style: Option<String>,
        /// 修改物品显示语言：cn、tw 或 us
        #[arg(long)]
        locale: Option<String>,
        /// 新增规则 JSON（可重复）
        #[arg(long = "add-rule")]
        add_rules: Vec<String>,
        /// 更新规则，格式为 <id>=<json|@file>（可重复）
        #[arg(long = "update-rule")]
        update_rules: Vec<String>,
        /// 删除规则 ID（可重复）
        #[arg(long = "remove-rule")]
        remove_rules: Vec<String>,
        /// 设置跳过物品 ID 列表
        #[arg(long)]
        set_skipped: Option<String>,
        /// 新增或更新基础规则修改 JSON（可重复）
        #[arg(long = "upsert-overlay")]
        upsert_overlays: Vec<String>,
        /// 删除基础规则修改 ID（可重复）
        #[arg(long = "remove-overlay")]
        remove_overlays: Vec<String>,
        /// 将新分享码写入文件
        #[arg(long)]
        out_code: Option<PathBuf>,
        /// 将修改后的完整 share JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

pub fn run(args: ShareArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        ShareCommand::Encode {
            input,
            name,
            description,
            out,
        } => {
            let raw = read_json_path(&input)?;
            let share = build_share(raw, name, description)?;
            let code = share_code::encode(&share).map_err(CliError::validation)?;
            let mut body = json!({
                "format": "POE2F2",
                "name": share.name,
                "length": code.len(),
                "code": code,
            });
            if let Some(path) = out {
                write_text_file(&path, &code)?;
                body["out"] = json!(path.display().to_string());
            }
            Ok(body)
        }
        ShareCommand::Decode {
            code,
            assign_ids,
            leagues,
            out,
        } => {
            let raw_code = read_text_input(&code)?;
            let trimmed = raw_code.trim();
            let format = detect_format(trimmed);
            let decoded = share_code::decode(trimmed).map_err(CliError::parse)?;
            let ignored = decoded.ignored;
            let share = if assign_ids {
                decoded.into_import().map_err(CliError::parse)?
            } else {
                decoded.share
            };
            let game_version = share.profile["gameVersion"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_default();
            let needs_league_choice = match leagues {
                Some(spec) => {
                    let live = parse_string_list(&spec)?;
                    compute_needs_league_choice(&share.profile, &live)?
                }
                None => false,
            };
            let share_json = serde_json::to_value(&share)
                .map_err(|e| CliError::io(format!("序列化分享内容失败：{e}")))?;
            let mut body = json!({
                "format": format,
                "ignored": ignored,
                "gameVersion": game_version,
                "needsLeagueChoice": needs_league_choice,
                "name": share.name,
                "description": share.description,
                "ruleCount": share.profile["rules"].as_array().map_or(0, Vec::len),
                "overlayCount": share.profile["overlays"].as_array().map_or(0, Vec::len),
                "share": share_json,
            });
            if let Some(path) = out {
                write_json_file(&path, &share_json, pretty)?;
                body["out"] = json!(path.display().to_string());
            }
            Ok(body)
        }
        ShareCommand::Patch {
            code,
            name,
            description,
            league,
            strictness,
            style,
            locale,
            add_rules,
            update_rules,
            remove_rules,
            set_skipped,
            upsert_overlays,
            remove_overlays,
            out_code,
            out,
        } => {
            let raw_code = read_text_input(&code)?;
            let trimmed = raw_code.trim();
            let source_format = detect_format(trimmed);
            let mut share = share_code::decode(trimmed)
                .map_err(CliError::parse)?
                .into_import()
                .map_err(CliError::parse)?;

            if let Some(new_name) = name {
                share.name = new_name.trim().to_owned();
            }
            if let Some(new_desc) = description {
                share.description = new_desc.trim().to_owned();
            }
            if let Some(new_league) = league {
                let obj = share
                    .profile
                    .as_object_mut()
                    .ok_or_else(|| CliError::validation("方案必须是 JSON 对象"))?;
                obj.insert("league".into(), Value::String(new_league.trim().to_owned()));
            }
            scheme::apply_meta_fields(
                &mut share.profile,
                strictness,
                style.as_deref(),
                locale.as_deref(),
            )?;

            for rule_spec in add_rules {
                let rule_val = read_json_input(&rule_spec)?;
                scheme::add_rule(&mut share.profile, rule_val, None)?;
            }
            for update_spec in update_rules {
                let (id, patch_spec) = update_spec
                    .split_once('=')
                    .ok_or_else(|| CliError::usage("--update-rule 格式必须为 <id>=<json|@file>"))?;
                let patch_val = read_json_input(patch_spec)?;
                scheme::update_rule(&mut share.profile, id.trim(), patch_val)?;
            }
            for rule_id in remove_rules {
                scheme::remove_rule(&mut share.profile, rule_id.trim())?;
            }
            if let Some(ids_spec) = set_skipped {
                let ids = parse_string_list(&ids_spec)?;
                scheme::set_skipped(&mut share.profile, ids)?;
            }
            for overlay_spec in upsert_overlays {
                let overlay_val = read_json_input(&overlay_spec)?;
                scheme::upsert_overlay(&mut share.profile, overlay_val)?;
            }
            for overlay_id in remove_overlays {
                scheme::remove_overlay(&mut share.profile, overlay_id.trim())?;
            }

            share.profile = scheme::validate_profile(&share.profile)?;
            let new_code = share_code::encode(&share).map_err(CliError::validation)?;
            let share_json = serde_json::to_value(&share)
                .map_err(|e| CliError::io(format!("序列化分享内容失败：{e}")))?;

            let mut body = json!({
                "sourceFormat": source_format,
                "format": "POE2F2",
                "name": share.name,
                "ruleCount": share.profile["rules"].as_array().map_or(0, Vec::len),
                "overlayCount": share.profile["overlays"].as_array().map_or(0, Vec::len),
                "length": new_code.len(),
                "code": new_code,
                "share": share_json,
            });
            if let Some(path) = out_code {
                write_text_file(&path, &new_code)?;
                body["outCode"] = json!(path.display().to_string());
            }
            if let Some(path) = out {
                write_json_file(&path, &share_json, pretty)?;
                body["out"] = json!(path.display().to_string());
            }
            Ok(body)
        }
    }
}

fn build_share(
    raw: Value,
    name_override: Option<String>,
    description_override: Option<String>,
) -> CliResult<Share> {
    let (default_name, default_desc, raw_profile) = match raw {
        Value::Object(mut obj) if obj.contains_key("profile") && !obj.contains_key("rules") => {
            let n = obj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("新方案")
                .to_owned();
            let d = obj
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let p = obj.remove("profile").unwrap_or(Value::Null);
            (n, d, p)
        }
        other => ("新方案".to_owned(), String::new(), other),
    };
    let name = name_override
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or(default_name);
    let description = description_override
        .map(|s| s.trim().to_owned())
        .unwrap_or(default_desc);
    let profile = scheme::validate_profile(&raw_profile)?;
    Ok(Share {
        name,
        description,
        profile,
    })
}

fn detect_format(code: &str) -> &'static str {
    code.split_once('.')
        .map_or("unknown", |(prefix, _)| match prefix {
            "POE2F1" => "POE2F1",
            "POE2F2" => "POE2F2",
            _ => "unknown",
        })
}

fn compute_needs_league_choice(profile: &Value, live_leagues: &[String]) -> CliResult<bool> {
    if live_leagues.is_empty() {
        return Ok(false);
    }
    let league = profile["league"].as_str().unwrap_or_default();
    if league.is_empty() {
        return Ok(false);
    }
    let version = profile["gameVersion"].as_str().unwrap_or_default();
    let current: String = engine::call("currentGameVersion", ()).map_err(CliError::engine)?;
    if !version.is_empty() && version != current {
        return Ok(false);
    }
    Ok(!live_leagues.iter().any(|known| known == league))
}
