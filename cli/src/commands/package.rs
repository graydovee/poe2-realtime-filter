use crate::commands::scheme;
use crate::io::{read_json_path, write_atomic, write_json_file, CliError, CliResult};
use clap::{Args, Subcommand};
use poe2_filter_core::{
    base_filter_types::{self, BaseOrigin},
    common,
    scheme_package::{self, PackBase, PackInput, PackScheme, Package},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Args)]
pub struct PackageArgs {
    #[command(subcommand)]
    pub command: PackageCommand,
}

#[derive(Subcommand)]
pub enum PackageCommand {
    /// 校验并查看方案包清单、方案、基础过滤器与音效摘要
    Inspect {
        /// 方案包 .zip 文件路径
        package: PathBuf,
    },
    /// 校验并解包方案包到指定目录（输出 schemes/、bases/、sounds/ 与 index.json）
    Extract {
        /// 方案包 .zip 文件路径
        package: PathBuf,
        /// 输出目录路径
        #[arg(long)]
        out_dir: PathBuf,
    },
    /// 将方案 JSON、基础过滤器与自定义音效打包为 ZIP FORMAT=1 方案包
    Pack {
        /// 方案 JSON（支持 PackageScheme、Share 或纯 FilterProfile；可重复）
        #[arg(long = "scheme", required = true)]
        schemes: Vec<String>,
        /// 基础过滤器路径或 <32位hex-id>=<path>（支持单个 .filter 或目录；可重复）
        #[arg(long = "base")]
        bases: Vec<String>,
        /// 自定义音效文件路径（可重复）
        #[arg(long = "sound")]
        sounds: Vec<PathBuf>,
        /// 方案包标题
        #[arg(long)]
        title: Option<String>,
        /// 输出 .zip 路径
        #[arg(long)]
        out: PathBuf,
        /// 允许覆盖已存在的输出文件
        #[arg(long)]
        replace: bool,
    },
}

pub fn run(args: PackageArgs) -> CliResult<Value> {
    match args.command {
        PackageCommand::Inspect { package } => {
            let mut pkg = Package::open(&package).map_err(CliError::validation)?;
            pkg.verify().map_err(CliError::validation)?;
            let manifest = &pkg.manifest;
            let schemes = manifest
                .schemes
                .iter()
                .map(|s| {
                    json!({
                        "id": s.id,
                        "name": s.name,
                        "description": s.description,
                        "base": s.base,
                        "server": s.profile["server"],
                        "league": s.profile["league"],
                        "gameVersion": s.profile["gameVersion"],
                        "ruleCount": s.profile["rules"].as_array().map_or(0, Vec::len),
                        "overlayCount": s.profile["overlays"].as_array().map_or(0, Vec::len),
                        "unifiedSoundCount": s.profile["unifiedSounds"]["entries"].as_array().map_or(0, Vec::len),
                        "soundCount": s.sounds.len(),
                    })
                })
                .collect::<Vec<_>>();
            let bases = manifest
                .bases
                .iter()
                .map(|b| {
                    json!({
                        "id": b.id,
                        "name": b.name,
                        "origin": b.origin,
                        "entry": b.entry,
                        "fileCount": b.files.len(),
                        "entrySha256": b.entry_hash(),
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({
                "verified": true,
                "format": manifest.format,
                "title": manifest.title,
                "appVersion": manifest.app_version,
                "server": pkg.server(),
                "schemes": schemes,
                "bases": bases,
            }))
        }
        PackageCommand::Extract { package, out_dir } => {
            let mut pkg = Package::open(&package).map_err(CliError::validation)?;
            pkg.verify().map_err(CliError::validation)?;
            pkg.new_pass();
            fs::create_dir_all(&out_dir)
                .map_err(|e| CliError::io(format!("无法创建输出目录「{}」：{e}", out_dir.display())))?;

            let mut extracted_bases = Vec::new();
            let base_count = pkg.manifest.bases.len();
            for index in 0..base_count {
                let base_id = pkg.manifest.bases[index].id.clone();
                let base_name = pkg.manifest.bases[index].name.clone();
                let base_entry = pkg.manifest.bases[index].entry.clone();
                let target = out_dir.join("bases").join(&base_id);
                pkg.extract(index, &target).map_err(CliError::io)?;
                extracted_bases.push(json!({
                    "id": base_id,
                    "name": base_name,
                    "entry": base_entry,
                    "dir": target.display().to_string(),
                    "entryPath": target.join(&base_entry).display().to_string(),
                }));
            }

            let mut extracted_schemes = Vec::new();
            let mut sound_files = BTreeMap::new();
            let scheme_count = pkg.manifest.schemes.len();
            for index in 0..scheme_count {
                let scheme_id = pkg.manifest.schemes[index].id.clone();
                let scheme_name = pkg.manifest.schemes[index].name.clone();
                let scheme_base = pkg.manifest.schemes[index].base.clone();
                let scheme_sounds = pkg.manifest.schemes[index].sounds.clone();
                let scheme_path = out_dir.join("schemes").join(format!("{scheme_id}.json"));
                let scheme_json = serde_json::to_value(&pkg.manifest.schemes[index])
                    .map_err(|e| CliError::io(format!("序列化方案失败：{e}")))?;
                write_json_file(&scheme_path, &scheme_json, true)?;

                let sounds = pkg.sounds(index).map_err(CliError::validation)?;
                for (name, bytes) in sounds {
                    if let Some(hash) = scheme_sounds.get(&name) {
                        let sound_path = out_dir.join("sounds").join(hash);
                        if !sound_files.contains_key(hash) {
                            write_atomic(&sound_path, &bytes, true)?;
                            sound_files.insert(hash.clone(), sound_path.display().to_string());
                        }
                    }
                }
                extracted_schemes.push(json!({
                    "id": scheme_id,
                    "name": scheme_name,
                    "base": scheme_base,
                    "path": scheme_path.display().to_string(),
                    "sounds": scheme_sounds,
                }));
            }

            let index_doc = json!({
                "format": pkg.manifest.format,
                "title": pkg.manifest.title,
                "appVersion": pkg.manifest.app_version,
                "server": pkg.server(),
                "bases": extracted_bases,
                "schemes": extracted_schemes,
                "sounds": sound_files,
            });
            let index_path = out_dir.join("index.json");
            write_json_file(&index_path, &index_doc, true)?;
            Ok(json!({
                "verified": true,
                "outDir": out_dir.display().to_string(),
                "indexPath": index_path.display().to_string(),
                "baseCount": pkg.manifest.bases.len(),
                "schemeCount": pkg.manifest.schemes.len(),
                "soundCount": sound_files.len(),
            }))
        }
        PackageCommand::Pack {
            schemes,
            bases,
            sounds,
            title,
            out,
            replace,
        } => {
            let pack_bases = load_pack_bases(&bases)?;
            let (sound_paths, sound_name_to_hash) = load_pack_sounds(&sounds)?;
            let pack_schemes =
                load_pack_schemes(&schemes, &pack_bases, &sound_name_to_hash)?;

            let input = PackInput {
                title: title.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()),
                app_version: Some(env!("CARGO_PKG_VERSION").into()),
                bases: pack_bases,
                sounds: sound_paths,
                schemes: pack_schemes,
            };
            let manifest = scheme_package::pack_package_file(&input, &out, replace)
                .map_err(CliError::validation)?;
            Ok(json!({
                "format": manifest.format,
                "title": manifest.title,
                "baseCount": manifest.bases.len(),
                "schemeCount": manifest.schemes.len(),
                "out": out.display().to_string(),
            }))
        }
    }
}

fn load_pack_bases(specs: &[String]) -> CliResult<Vec<PackBase>> {
    let mut result = Vec::with_capacity(specs.len());
    for spec in specs {
        let (id, path) = match spec.split_once('=') {
            Some((raw_id, raw_path)) if base_filter_types::valid_base_id(raw_id.trim()) => {
                (raw_id.trim().to_owned(), PathBuf::from(raw_path.trim()))
            }
            _ => (
                Uuid::new_v4().simple().to_string(),
                PathBuf::from(spec.trim()),
            ),
        };
        if !path.exists() {
            return Err(CliError::io(format!(
                "基础过滤器路径不存在：{}",
                path.display()
            )));
        }
        let (name, entry, files) = if path.is_file() {
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| CliError::usage("基础过滤器文件名无效"))?
                .to_owned();
            let mut map = BTreeMap::new();
            map.insert(file_name.clone(), path.clone());
            (file_name.clone(), file_name, map)
        } else {
            let mut map = BTreeMap::new();
            collect_base_dir(&path, &path, &mut map)?;
            let entry = map
                .keys()
                .find(|rel| rel.to_ascii_lowercase().ends_with(".filter"))
                .cloned()
                .ok_or_else(|| {
                    CliError::validation(format!("目录中没有找到 .filter 文件：{}", path.display()))
                })?;
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&entry)
                .to_owned();
            (name, entry, map)
        };
        result.push(PackBase {
            id,
            name,
            origin: BaseOrigin::Local {},
            entry,
            files,
        });
    }
    Ok(result)
}

fn collect_base_dir(
    root: &Path,
    current: &Path,
    out: &mut BTreeMap<String, PathBuf>,
) -> CliResult<()> {
    let entries = fs::read_dir(current)
        .map_err(|e| CliError::io(format!("无法读取目录「{}」：{e}", current.display())))?;
    for entry in entries {
        let entry = entry.map_err(|e| CliError::io(e.to_string()))?;
        let path = entry.path();
        if path.is_dir() {
            collect_base_dir(root, &path, out)?;
        } else if path.is_file() {
            let is_filter = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("filter"));
            if is_filter || base_filter_types::audio_name(&path) {
                let rel = path
                    .strip_prefix(root)
                    .map_err(|e| CliError::io(e.to_string()))?
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/");
                out.insert(rel, path);
            }
        }
    }
    Ok(())
}

fn load_pack_sounds(paths: &[PathBuf]) -> CliResult<(BTreeMap<String, PathBuf>, BTreeMap<String, String>)> {
    let mut by_hash = BTreeMap::new();
    let mut name_to_hash = BTreeMap::new();
    for path in paths {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| CliError::usage(format!("音效文件名无效：{}", path.display())))?
            .to_owned();
        if !common::valid_audio(&name) {
            return Err(CliError::validation(format!("音效文件名不合规：{name}")));
        }
        let bytes = fs::read(path)
            .map_err(|e| CliError::io(format!("无法读取音效文件「{}」：{e}", path.display())))?;
        let hash = format!("{:x}", Sha256::digest(&bytes));
        by_hash.entry(hash.clone()).or_insert_with(|| path.clone());
        name_to_hash.insert(name, hash);
    }
    Ok((by_hash, name_to_hash))
}

fn load_pack_schemes(
    specs: &[String],
    bases: &[PackBase],
    sound_name_to_hash: &BTreeMap<String, String>,
) -> CliResult<Vec<PackScheme>> {
    let base_ids: BTreeSet<&str> = bases.iter().map(|b| b.id.as_str()).collect();
    let default_base = if bases.len() == 1 {
        Some(bases[0].id.clone())
    } else {
        None
    };

    let mut result = Vec::with_capacity(specs.len());
    for spec in specs {
        let raw = read_json_path(spec)?;
        let fallback_name = Path::new(spec.strip_prefix('@').unwrap_or(spec))
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("新方案")
            .to_owned();

        let (id, name, description, explicit_base, mut sounds, raw_profile) = match raw {
            Value::Object(mut obj) if obj.contains_key("profile") && !obj.contains_key("rules") => {
                let id = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| Uuid::parse_str(s).is_ok())
                    .map(str::to_owned)
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                let name = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or(fallback_name);
                let description = obj
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let base = obj
                    .get("base")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let sounds = obj
                    .get("sounds")
                    .and_then(Value::as_object)
                    .map(|map| {
                        map.iter()
                            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_owned())))
                            .collect::<BTreeMap<_, _>>()
                    })
                    .unwrap_or_default();
                let profile = obj.remove("profile").unwrap_or(Value::Null);
                (id, name, description, base, sounds, profile)
            }
            other => (
                Uuid::new_v4().to_string(),
                fallback_name,
                String::new(),
                None,
                BTreeMap::new(),
                other,
            ),
        };

        let mut profile = scheme::validate_profile(&raw_profile)?;
        let base = explicit_base
            .filter(|id| base_ids.contains(id.as_str()))
            .or_else(|| default_base.clone());
        if let Some(base_id) = base.as_deref() {
            if let Some(found) = bases.iter().find(|b| b.id == base_id) {
                if let Some(obj) = profile.as_object_mut() {
                    obj.remove("baseFilter");
                    obj.insert("baseFilterHint".into(), Value::String(found.name.clone()));
                }
            }
        }
        // Attach provided sound files referenced by the scheme or not already mapped.
        if !sound_name_to_hash.is_empty() {
            let referenced = collect_referenced_sounds(&profile);
            for (sound_name, hash) in sound_name_to_hash {
                if referenced.contains(sound_name) {
                    sounds.entry(sound_name.clone()).or_insert_with(|| hash.clone());
                }
            }
        }

        result.push(PackScheme {
            id,
            name,
            description,
            base,
            sounds,
            profile,
        });
    }
    Ok(result)
}

fn collect_referenced_sounds(profile: &Value) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for list_key in ["rules", "overlays"] {
        if let Some(entries) = profile.get(list_key).and_then(Value::as_array) {
            for entry in entries {
                let sound = entry.get("effects").and_then(|e| e.get("sound"));
                if sound.and_then(|s| s.get("type")).and_then(Value::as_str) == Some("custom") {
                    if let Some(file) = sound
                        .and_then(|s| s.get("fileName"))
                        .and_then(Value::as_str)
                        .filter(|f| !f.is_empty())
                    {
                        names.insert(file.to_owned());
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
            if entry.get("muted").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let sound = entry.get("sound");
            if sound.and_then(|s| s.get("type")).and_then(Value::as_str) == Some("custom") {
                if let Some(file) = sound
                    .and_then(|s| s.get("fileName"))
                    .and_then(Value::as_str)
                    .filter(|f| !f.is_empty())
                {
                    names.insert(file.to_owned());
                }
            }
        }
    }
    names
}
