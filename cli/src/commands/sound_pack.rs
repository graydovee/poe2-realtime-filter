use crate::commands::scheme;
use crate::io::{read_profile_arg, read_text_file, write_atomic, write_json_file, CliError, CliResult};
use clap::{Args, Subcommand, ValueEnum};
use poe2_filter_core::{
    base_filter_types, common, engine,
    sound_pack::{
        self, PackSoundFile, PackSoundInput, SoundPack, SoundPackEntry, SoundPackOrigin,
        SoundPackSource,
    },
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

#[derive(Args)]
pub struct SoundPackArgs {
    #[command(subcommand)]
    pub command: SoundPackCommand,
}

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum ApplyMode {
    /// 将音效包条目合并入当前自定义音效（重叠物品以音效包为准，其余保留）
    Merge,
    /// 用音效包条目整体替换当前自定义音效列表
    Replace,
    /// 仅解出音效包中的音频文件，不改动方案自定义音效映射
    LibraryOnly,
}

impl ApplyMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Merge => "merge",
            Self::Replace => "replace",
            Self::LibraryOnly => "library-only",
        }
    }
}

#[derive(Subcommand)]
pub enum SoundPackCommand {
    /// 校验并查看音效包清单、音频列表与自定义音效条目摘要
    Inspect {
        /// 音效包 .zip 文件路径
        pack: PathBuf,
    },
    /// 校验并解包音效包到指定目录（输出 sound-pack.json 与 sounds/<fileName>）
    Extract {
        /// 音效包 .zip 文件路径
        pack: PathBuf,
        /// 输出目录路径
        #[arg(long)]
        out_dir: PathBuf,
    },
    /// 将音频文件、方案自定义音效或基础过滤器音效打包为音效包 .zip
    Pack {
        /// 可选方案 JSON 文件路径（导出其自定义音效条目）
        #[arg(long)]
        scheme: Option<String>,
        /// 自定义音频文件路径（可重复）
        #[arg(long = "sound")]
        sounds: Vec<PathBuf>,
        /// 可选基础过滤器 .filter 文件路径（提取其中引用的音频文件）
        #[arg(long)]
        base: Option<PathBuf>,
        /// 提取基础过滤器音效时，一并导出其中的通货音效映射
        #[arg(long)]
        include_base_mappings: bool,
        /// 音效包标题
        #[arg(long)]
        title: Option<String>,
        /// 输出 .zip 路径
        #[arg(long)]
        out: PathBuf,
        /// 允许覆盖已存在的输出文件
        #[arg(long)]
        replace: bool,
    },
    /// 将音效包应用到方案 JSON（可选同时解出音频文件目录）
    Apply {
        /// 音效包 .zip 文件路径
        pack: PathBuf,
        /// 目标方案 JSON 文件路径（可用 - 从标准输入读取）
        #[arg(long)]
        scheme: String,
        /// 自定义音效合并方式：merge、replace 或 library-only
        #[arg(long, value_enum, default_value_t = ApplyMode::Merge)]
        mode: ApplyMode,
        /// 可选音频文件输出目录（将音效包内的音频按文件名解出到该目录）
        #[arg(long)]
        sounds_out_dir: Option<PathBuf>,
        /// 将更新后的方案 JSON 写入文件
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

pub fn run(args: SoundPackArgs, pretty: bool) -> CliResult<Value> {
    match args.command {
        SoundPackCommand::Inspect { pack } => {
            let opened = SoundPack::open(&pack).map_err(CliError::validation)?;
            let total_bytes = opened.total_bytes();
            let manifest = opened.manifest;
            Ok(json!({
                "verified": true,
                "format": manifest.format,
                "kind": manifest.kind,
                "title": manifest.title,
                "appVersion": manifest.app_version,
                "gameVersion": manifest.game_version,
                "source": manifest.source,
                "fileCount": manifest.files.len(),
                "totalBytes": total_bytes,
                "entryCount": manifest.entries.len(),
                "files": manifest.files,
                "entries": manifest.entries,
            }))
        }
        SoundPackCommand::Extract { pack, out_dir } => {
            let mut opened = SoundPack::open(&pack).map_err(CliError::validation)?;
            let blobs = opened.blobs().map_err(CliError::validation)?;
            let total_bytes = opened.total_bytes();
            fs::create_dir_all(&out_dir).map_err(|e| {
                CliError::io(format!("无法创建输出目录「{}」：{e}", out_dir.display()))
            })?;
            let sounds_dir = out_dir.join("sounds");
            fs::create_dir_all(&sounds_dir).map_err(|e| {
                CliError::io(format!("无法创建音效目录「{}」：{e}", sounds_dir.display()))
            })?;
            for meta in &opened.manifest.files {
                let bytes = blobs.get(&meta.sha256).ok_or_else(|| {
                    CliError::validation(format!("音效包缺少音频内容：{}", meta.file_name))
                })?;
                write_atomic(&sounds_dir.join(&meta.file_name), bytes, true)?;
            }
            let manifest_json = serde_json::to_value(&opened.manifest)
                .map_err(|e| CliError::io(format!("序列化音效包清单失败：{e}")))?;
            let manifest_path = out_dir.join("sound-pack.json");
            write_json_file(&manifest_path, &manifest_json, true)?;
            Ok(json!({
                "verified": true,
                "outDir": out_dir.display().to_string(),
                "manifestPath": manifest_path.display().to_string(),
                "soundsDir": sounds_dir.display().to_string(),
                "fileCount": opened.manifest.files.len(),
                "entryCount": opened.manifest.entries.len(),
                "totalBytes": total_bytes,
            }))
        }
        SoundPackCommand::Pack {
            scheme: scheme_arg,
            sounds,
            base,
            include_base_mappings,
            title,
            out,
            replace,
        } => {
            if scheme_arg.is_none() && sounds.is_empty() && base.is_none() {
                return Err(CliError::usage(
                    "请至少提供 --scheme、--sound 或 --base 之一来构建音效包",
                ));
            }
            let mut allocated = BTreeMap::<String, (String, String)>::new();
            let mut pack_files = Vec::<PackSoundFile>::new();
            let mut add_file = |desired: &str,
                                bytes: Vec<u8>,
                                origin: SoundPackOrigin,
                                original_path: Option<String>|
             -> String {
                let sha = format!("{:x}", Sha256::digest(&bytes));
                let final_name = sound_pack::allocate_sound_file_name(desired, &sha, &allocated);
                let lower = final_name.to_ascii_lowercase();
                if !allocated.contains_key(&lower) {
                    allocated.insert(lower, (final_name.clone(), sha));
                    pack_files.push(PackSoundFile {
                        file_name: final_name.clone(),
                        bytes,
                        origin,
                        original_path,
                    });
                }
                final_name
            };

            let mut provided_custom = BTreeMap::<String, String>::new();
            for path in &sounds {
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or_else(|| CliError::usage(format!("音效文件名无效：{}", path.display())))?
                    .to_owned();
                if !common::valid_audio(&name) {
                    return Err(CliError::validation(format!("音效文件名不合规：{name}")));
                }
                let bytes = fs::read(path).map_err(|e| {
                    CliError::io(format!("无法读取音效文件「{}」：{e}", path.display()))
                })?;
                let final_name = add_file(&name, bytes, SoundPackOrigin::Custom, None);
                provided_custom.insert(name, final_name);
            }

            let mut entries = Vec::<SoundPackEntry>::new();
            let mut covered_items = BTreeSet::<String>::new();
            let mut league_hint: Option<String> = None;
            let mut game_version: Option<String> = None;
            let mut scheme_name: Option<String> = None;

            if let Some(spec) = &scheme_arg {
                let raw_profile = read_profile_arg(spec)?;
                let validated = scheme::validate_profile(&raw_profile)?;
                league_hint = validated["league"].as_str().map(str::to_owned);
                game_version = validated["gameVersion"].as_str().map(str::to_owned);
                let scheme_dir = Path::new(spec.strip_prefix('@').unwrap_or(spec))
                    .parent()
                    .filter(|p| !p.as_os_str().is_empty())
                    .map(Path::to_path_buf);
                scheme_name = Path::new(spec.strip_prefix('@').unwrap_or(spec))
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .filter(|s| *s != "-")
                    .map(str::to_owned);

                if let Some(raw_entries) = validated
                    .get("unifiedSounds")
                    .and_then(|u| u.get("entries"))
                    .and_then(Value::as_array)
                {
                    for raw_entry in raw_entries {
                        let enabled = raw_entry["enabled"].as_bool().unwrap_or(true);
                        let item_ids: Vec<String> = raw_entry["itemIds"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|v| v.as_str().map(str::to_owned))
                                    .collect()
                            })
                            .unwrap_or_default();
                        if item_ids.is_empty() {
                            continue;
                        }
                        if raw_entry["muted"] == true {
                            for id in &item_ids {
                                covered_items.insert(id.clone());
                            }
                            entries.push(SoundPackEntry {
                                enabled,
                                item_ids,
                                muted: Some(true),
                                sound: None,
                            });
                            continue;
                        }
                        let Some(sound) = raw_entry.get("sound").filter(|v| v.is_object()) else {
                            continue;
                        };
                        let portable = match sound["type"].as_str() {
                            Some("builtin") => sound.clone(),
                            Some("custom") => {
                                let fname = sound["fileName"].as_str().ok_or_else(|| {
                                    CliError::validation("自定义音效缺少音频文件名")
                                })?;
                                let mapped = if let Some(existing) = provided_custom.get(fname) {
                                    existing.clone()
                                } else {
                                    let candidate = scheme_dir
                                        .as_ref()
                                        .map(|d| d.join(fname))
                                        .filter(|p| p.is_file())
                                        .ok_or_else(|| {
                                            CliError::io(format!(
                                                "自定义音效引用了音频「{fname}」，请通过 --sound 传入该音频文件"
                                            ))
                                        })?;
                                    let bytes = fs::read(&candidate).map_err(|e| {
                                        CliError::io(format!(
                                            "无法读取音频「{}」：{e}",
                                            candidate.display()
                                        ))
                                    })?;
                                    let final_name =
                                        add_file(fname, bytes, SoundPackOrigin::Custom, None);
                                    provided_custom.insert(fname.to_owned(), final_name.clone());
                                    final_name
                                };
                                let mut obj = sound.as_object().cloned().unwrap_or_default();
                                obj.insert("fileName".into(), json!(mapped));
                                Value::Object(obj)
                            }
                            Some("baseline" | "neversink") => {
                                let base_path = base.as_ref().ok_or_else(|| {
                                    CliError::usage(
                                        "自定义音效引用了基础过滤器音效，请通过 --base 指定基础过滤器 .filter 文件",
                                    )
                                })?;
                                let raw_file = sound["fileName"]
                                    .as_str()
                                    .and_then(|s| s.split(';').next())
                                    .filter(|s| !s.is_empty())
                                    .ok_or_else(|| {
                                        CliError::validation("基础过滤器音效路径无效")
                                    })?;
                                let base_dir = base_path.parent().unwrap_or_else(|| Path::new("."));
                                let resolved = resolve_base_sound_path(base_dir, raw_file)?;
                                let bytes = fs::read(&resolved).map_err(|e| {
                                    CliError::io(format!(
                                        "无法读取基础过滤器音效「{}」：{e}",
                                        resolved.display()
                                    ))
                                })?;
                                let flat = add_file(
                                    raw_file,
                                    bytes,
                                    SoundPackOrigin::Base,
                                    Some(raw_file.replace('\\', "/")),
                                );
                                portable_custom_sound(&flat, sound["volume"].as_f64())
                            }
                            _ => continue,
                        };
                        for id in &item_ids {
                            covered_items.insert(id.clone());
                        }
                        entries.push(SoundPackEntry {
                            enabled,
                            item_ids,
                            muted: None,
                            sound: Some(portable),
                        });
                    }
                }
            }

            let mut base_filter_name: Option<String> = None;
            if let Some(base_path) = &base {
                let raw_text = read_text_file(base_path)?;
                let text = base_filter_types::filter_text(
                    raw_text.as_bytes(),
                    &base_path.display().to_string(),
                )
                .map_err(CliError::validation)?;
                base_filter_name = base_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(str::to_owned);
                let base_dir = base_path.parent().unwrap_or_else(|| Path::new("."));
                let refs = collect_base_audio_refs(&text);
                let mut raw_to_flat = BTreeMap::<String, String>::new();
                for (raw_ref, required) in refs {
                    let resolved = match resolve_base_sound_path(base_dir, &raw_ref) {
                        Ok(p) => p,
                        Err(_) if !required => continue,
                        Err(err) => return Err(err),
                    };
                    let bytes = match fs::read(&resolved) {
                        Ok(b) => b,
                        Err(_) if !required => continue,
                        Err(e) => {
                            return Err(CliError::io(format!(
                                "无法读取基础过滤器音效「{}」：{e}",
                                resolved.display()
                            )))
                        }
                    };
                    let rel = raw_ref.replace('\\', "/");
                    let flat = add_file(&rel, bytes, SoundPackOrigin::Base, Some(rel.clone()));
                    raw_to_flat.insert(raw_ref, flat);
                }
                if include_base_mappings && !raw_to_flat.is_empty() {
                    let mappings: Vec<Value> = engine::call(
                        "baseSoundMappings",
                        json!({
                            "text": text,
                            "audio": raw_to_flat,
                            "league": league_hint,
                        }),
                    )
                    .map_err(CliError::engine)?;
                    for mapping in mappings {
                        let item_ids: Vec<String> = mapping["itemIds"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|v| v.as_str())
                                    .filter(|id| !covered_items.contains(*id))
                                    .map(str::to_owned)
                                    .collect()
                            })
                            .unwrap_or_default();
                        if item_ids.is_empty() {
                            continue;
                        }
                        let Some(fname) = mapping["fileName"].as_str() else {
                            continue;
                        };
                        for id in &item_ids {
                            covered_items.insert(id.clone());
                        }
                        entries.push(SoundPackEntry {
                            enabled: true,
                            item_ids,
                            muted: None,
                            sound: Some(portable_custom_sound(
                                fname,
                                mapping.get("volume").and_then(Value::as_f64),
                            )),
                        });
                    }
                }
            }

            if pack_files.is_empty() && entries.is_empty() {
                return Err(CliError::validation(
                    "没有找到可导出的音频文件或自定义音效条目",
                ));
            }

            let clean_title = title.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
            let source = if scheme_name.is_some() || base_filter_name.is_some() {
                Some(SoundPackSource {
                    scheme_name,
                    base_filter_name,
                })
            } else {
                None
            };
            let input = PackSoundInput {
                title: clean_title,
                app_version: Some(env!("CARGO_PKG_VERSION").into()),
                game_version,
                source,
                files: pack_files,
                entries,
            };
            let manifest = sound_pack::pack_sound_pack_file(&input, &out, replace)
                .map_err(CliError::validation)?;
            Ok(json!({
                "format": manifest.format,
                "kind": manifest.kind,
                "title": manifest.title,
                "fileCount": manifest.files.len(),
                "entryCount": manifest.entries.len(),
                "out": out.display().to_string(),
            }))
        }
        SoundPackCommand::Apply {
            pack,
            scheme: scheme_spec,
            mode,
            sounds_out_dir,
            out,
        } => {
            let mut opened = SoundPack::open(&pack).map_err(CliError::validation)?;
            let blobs = if sounds_out_dir.is_some() {
                Some(opened.blobs().map_err(CliError::validation)?)
            } else {
                None
            };
            let mut profile = read_profile_arg(&scheme_spec)?;

            if !matches!(mode, ApplyMode::LibraryOnly) {
                apply_pack_entries(&mut profile, &opened.manifest.entries, mode)?;
            }
            let validated = scheme::validate_profile(&profile)?;

            if let (Some(dir), Some(blobs)) = (&sounds_out_dir, &blobs) {
                fs::create_dir_all(dir).map_err(|e| {
                    CliError::io(format!("无法创建音效输出目录「{}」：{e}", dir.display()))
                })?;
                for meta in &opened.manifest.files {
                    if let Some(bytes) = blobs.get(&meta.sha256) {
                        write_atomic(&dir.join(&meta.file_name), bytes, true)?;
                    }
                }
            }

            let unified_count = validated["unifiedSounds"]["entries"]
                .as_array()
                .map_or(0, Vec::len);
            let mut body = json!({
                "appliedMode": mode.as_str(),
                "fileCount": opened.manifest.files.len(),
                "packEntryCount": opened.manifest.entries.len(),
                "unifiedSoundCount": unified_count,
                "profile": validated,
            });
            if let Some(dir) = sounds_out_dir {
                body["soundsOutDir"] = json!(dir.display().to_string());
            }
            if let Some(out_path) = out {
                write_json_file(&out_path, &validated, pretty)?;
                body["out"] = json!(out_path.display().to_string());
            }
            Ok(body)
        }
    }
}

fn portable_custom_sound(file_name: &str, volume: Option<f64>) -> Value {
    match volume {
        Some(v) if v.is_finite() && (v - 300.0).abs() > f64::EPSILON => {
            let vol = if v.fract().abs() < f64::EPSILON {
                json!(v as i64)
            } else {
                json!(v)
            };
            json!({ "type": "custom", "fileName": file_name, "volume": vol })
        }
        _ => json!({ "type": "custom", "fileName": file_name }),
    }
}

fn parse_custom_alert_sound_line(line: &str) -> Option<(bool, &str)> {
    let trimmed = line.trim_start();
    let (is_optional, rest) = if let Some(rest) = trimmed.strip_prefix("CustomAlertSoundOptional") {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix("CustomAlertSound") {
        (false, rest)
    } else {
        return None;
    };
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let after_kw = rest.trim_start();
    if let Some(quoted) = after_kw.strip_prefix('"') {
        let end = quoted.find('"')?;
        Some((is_optional, &quoted[..end]))
    } else {
        let end = after_kw
            .find(|c: char| c.is_whitespace() || matches!(c, '#' | '"' | '\''))
            .unwrap_or(after_kw.len());
        if end == 0 {
            None
        } else {
            Some((is_optional, &after_kw[..end]))
        }
    }
}

fn collect_base_audio_refs(text: &str) -> Vec<(String, bool)> {
    let mut order = Vec::new();
    let mut required = BTreeMap::<String, bool>::new();
    for line in text.lines() {
        let clean = line.trim_end_matches(['\r', '\n']);
        let Some((is_optional, reference)) = parse_custom_alert_sound_line(clean) else {
            continue;
        };
        for raw in reference.split(';') {
            if raw.eq_ignore_ascii_case("None") || !base_filter_types::audio_name(Path::new(raw)) {
                continue;
            }
            if !required.contains_key(raw) {
                order.push(raw.to_owned());
            }
            let entry = required.entry(raw.to_owned()).or_insert(false);
            if !is_optional {
                *entry = true;
            }
        }
    }
    order
        .into_iter()
        .map(|raw| {
            let req = required.get(&raw).copied().unwrap_or(false);
            (raw, req)
        })
        .collect()
}

fn resolve_base_sound_path(base_dir: &Path, raw: &str) -> CliResult<PathBuf> {
    let rel = Path::new(raw);
    if rel.is_absolute() {
        return Err(CliError::validation(format!(
            "不允许使用绝对音效路径：{raw}"
        )));
    }
    let root = base_dir
        .canonicalize()
        .map_err(|e| CliError::io(format!("无法定位基础过滤器目录：{e}")))?;
    let candidate = base_dir.join(rel);
    let canonical = candidate.canonicalize().map_err(|_| {
        CliError::io(format!("找不到基础过滤器引用的音效文件：{raw}"))
    })?;
    if !canonical.starts_with(&root) {
        return Err(CliError::validation(format!(
            "基础过滤器音效路径越界：{raw}"
        )));
    }
    Ok(canonical)
}

fn apply_pack_entries(
    profile: &mut Value,
    pack_entries: &[SoundPackEntry],
    mode: ApplyMode,
) -> CliResult<()> {
    let mut used = scheme::collect_scheme_ids(profile);
    let mut incoming_items = BTreeSet::<String>::new();
    for entry in pack_entries {
        for id in &entry.item_ids {
            incoming_items.insert(id.clone());
        }
    }

    let existing_enabled = profile
        .get("unifiedSounds")
        .and_then(|u| u.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let mut next_entries = Vec::<Value>::new();
    if matches!(mode, ApplyMode::Merge) {
        if let Some(existing) = profile
            .get("unifiedSounds")
            .and_then(|u| u.get("entries"))
            .and_then(Value::as_array)
        {
            for entry in existing {
                let kept_ids: Vec<Value> = entry["itemIds"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter(|v| {
                                v.as_str()
                                    .is_some_and(|id| !incoming_items.contains(id))
                            })
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                if kept_ids.is_empty() {
                    continue;
                }
                let mut cloned = entry.clone();
                if let Some(obj) = cloned.as_object_mut() {
                    obj.insert("itemIds".into(), Value::Array(kept_ids));
                }
                next_entries.push(cloned);
            }
        }
    }

    for pack_entry in pack_entries {
        if pack_entry.item_ids.is_empty() {
            continue;
        }
        let id = crate::io::new_rule_id(&used)?;
        used.insert(id.clone());
        let mut obj = serde_json::Map::new();
        obj.insert("id".into(), Value::String(id));
        obj.insert("enabled".into(), Value::Bool(pack_entry.enabled));
        obj.insert("itemIds".into(), json!(pack_entry.item_ids));
        if pack_entry.muted == Some(true) {
            obj.insert("muted".into(), Value::Bool(true));
        } else if let Some(sound) = &pack_entry.sound {
            obj.insert("sound".into(), sound.clone());
        } else {
            continue;
        }
        next_entries.push(Value::Object(obj));
    }

    let root = profile
        .as_object_mut()
        .ok_or_else(|| CliError::validation("方案必须是 JSON 对象"))?;
    root.insert(
        "unifiedSounds".into(),
        json!({
            "enabled": existing_enabled,
            "entries": next_entries,
        }),
    );
    Ok(())
}
