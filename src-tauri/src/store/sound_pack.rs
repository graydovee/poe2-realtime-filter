//! Desktop store integration for standalone Sound Packs (`音效包`) and base filter sound extraction.

use super::*;
use poe2_filter_core::sound_pack::{
    self, PackSoundFile, PackSoundInput, SoundPack, SoundPackEntry, SoundPackOrigin,
    SoundPackSource,
};
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSoundPackInput {
    #[serde(default)]
    pub scheme_id: Option<String>,
    #[serde(default)]
    pub scheme_name: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub base: Option<BaseFilter>,
    #[serde(default)]
    pub league: Option<String>,
    #[serde(default)]
    pub include_scheme_sounds: bool,
    #[serde(default)]
    pub include_base_sounds: bool,
    #[serde(default)]
    pub include_base_mappings: bool,
    #[serde(default)]
    pub unified_sounds: Option<Value>,
    #[serde(default)]
    pub draft_sounds: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub scheme_sound_names: Option<Vec<String>>,
}

pub(crate) struct ExtractedBaseAudio {
    pub file_name: String,
    pub original_path: String,
    pub bytes: Vec<u8>,
}

pub(crate) struct BaseSoundsInspection {
    pub files: Vec<ExtractedBaseAudio>,
    pub total_bytes: u64,
    pub currency_mappings: Vec<Value>,
}

fn portable_sound_value(file_name: &str, volume: Option<f64>) -> Value {
    match volume {
        Some(v) if v.is_finite() && (v - 300.0).abs() > f64::EPSILON => {
            let vol = if (v.fract()).abs() < f64::EPSILON {
                json!(v as i64)
            } else {
                json!(v)
            };
            json!({ "type": "custom", "fileName": file_name, "volume": vol })
        }
        _ => json!({ "type": "custom", "fileName": file_name }),
    }
}

impl Store {
    pub(crate) fn extract_base_sounds_inner(
        &self,
        base: &BaseFilter,
        league: Option<&str>,
    ) -> Result<BaseSoundsInspection> {
        let baseline = self.load_baseline(base)?;
        let game = self.base_directory(&self.load()?);
        let parent = baseline
            .path
            .parent()
            .and_then(|p| p.canonicalize().ok());
        let parent_display = parent.as_deref().map(display_directory);

        // Preserve first-seen order across expanded baseline lines, tracking whether any line requires the file.
        let mut seen_order = Vec::<String>::new();
        let mut required_map = BTreeMap::<String, bool>::new();
        for line in baseline.text.lines() {
            let Some(captures) = audio_pattern().captures(line.trim_end_matches(['\r', '\n']))
            else {
                continue;
            };
            let optional = &captures[2] == "CustomAlertSoundOptional";
            let Some(reference) = captures.get(3).or_else(|| captures.get(4)) else {
                continue;
            };
            for raw in reference.as_str().split(';') {
                if raw.eq_ignore_ascii_case("None") || !base_filter::audio_name(Path::new(raw)) {
                    continue;
                }
                if !required_map.contains_key(raw) {
                    seen_order.push(raw.to_owned());
                }
                let entry = required_map.entry(raw.to_owned()).or_insert(false);
                if !optional {
                    *entry = true;
                }
            }
        }

        let mut allocated = BTreeMap::<String, (String, String)>::new();
        let mut raw_to_flat = BTreeMap::<String, String>::new();
        let mut files = Vec::<ExtractedBaseAudio>::new();
        let mut total_bytes = 0u64;

        for raw in seen_order {
            let is_required = required_map.get(&raw).copied().unwrap_or(false);
            let bytes = match self.base_audio(&baseline, &raw, &game) {
                Ok(bytes) => bytes,
                Err(_) if !is_required => continue,
                Err(err) => return Err(err),
            };
            let path = Path::new(&raw);
            let relative = if path.is_absolute() {
                parent_display
                    .as_ref()
                    .and_then(|dir| path.strip_prefix(dir).ok())
            } else {
                Some(path)
            };
            let original_path = relative
                .and_then(Path::to_str)
                .map(|s| s.replace('\\', "/"))
                .or_else(|| {
                    path.file_name()
                        .and_then(|n| n.to_str())
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| raw.clone());

            let sha = digest(&bytes);
            let flat_name =
                sound_pack::allocate_sound_file_name(&original_path, &sha, &allocated);
            let lower = flat_name.to_ascii_lowercase();
            raw_to_flat.insert(raw.clone(), flat_name.clone());
            if !allocated.contains_key(&lower) {
                total_bytes += bytes.len() as u64;
                allocated.insert(lower, (flat_name.clone(), sha));
                files.push(ExtractedBaseAudio {
                    file_name: flat_name,
                    original_path,
                    bytes,
                });
            }
        }

        let currency_mappings: Vec<Value> = if raw_to_flat.is_empty() {
            Vec::new()
        } else {
            engine::call(
                "baseSoundMappings",
                json!({
                    "text": baseline.text,
                    "audio": raw_to_flat,
                    "league": league,
                }),
            )?
        };

        Ok(BaseSoundsInspection {
            files,
            total_bytes,
            currency_mappings,
        })
    }

    pub fn inspect_base_sounds(
        &self,
        base: &BaseFilter,
        league: Option<&str>,
    ) -> Result<Value> {
        let details = self.extract_base_sounds_inner(base, league)?;
        let files: Vec<Value> = details
            .files
            .into_iter()
            .map(|f| {
                json!({
                    "fileName": f.file_name,
                    "size": f.bytes.len(),
                    "originalPath": f.original_path,
                })
            })
            .collect();
        Ok(json!({
            "files": files,
            "totalBytes": details.total_bytes,
            "currencyMappings": details.currency_mappings,
        }))
    }

    pub fn plan_sound_pack(
        &self,
        input: ExportSoundPackInput,
    ) -> Result<(PackSoundInput, String)> {
        if !input.include_scheme_sounds && !input.include_base_sounds {
            return Err("请至少勾选一项要导出的音效内容".into());
        }
        let library = self.load()?;
        let saved_scheme = input
            .scheme_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(|id| Store::get(&library, id))
            .transpose()?;
        let draft_bytes = decode_sounds(input.draft_sounds.unwrap_or_default())?;

        let effective_base: Option<BaseFilter> = input.base.or_else(|| {
            saved_scheme.and_then(|s| {
                serde_json::from_value::<BaseFilter>(s.profile["baseFilter"].clone()).ok()
            })
        });
        let effective_league: Option<String> = input
            .league
            .filter(|l| !l.trim().is_empty())
            .or_else(|| saved_scheme.map(|s| s.league().to_owned()));

        let mut allocated = BTreeMap::<String, (String, String)>::new();
        let mut pack_files = Vec::<PackSoundFile>::new();
        let mut add_file = |desired: &str,
                            bytes: Vec<u8>,
                            origin: SoundPackOrigin,
                            original_path: Option<String>|
         -> String {
            let sha = digest(&bytes);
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

        let mut entries = Vec::<SoundPackEntry>::new();
        let mut covered_items = BTreeSet::<String>::new();

        if input.include_scheme_sounds {
            let effective_unified = input
                .unified_sounds
                .as_ref()
                .filter(|v| !v.is_null())
                .or_else(|| saved_scheme.and_then(|s| s.profile.get("unifiedSounds")));

            let mut scheme_names = BTreeSet::<String>::new();
            if let Some(names) = &input.scheme_sound_names {
                for name in names {
                    if !name.trim().is_empty() {
                        scheme_names.insert(name.clone());
                    }
                }
            } else {
                scheme_names.extend(draft_bytes.keys().cloned());
                if let Some(s) = saved_scheme {
                    scheme_names.extend(s.sounds.keys().cloned());
                }
            }
            if let Some(raw_entries) = effective_unified
                .and_then(|u| u.get("entries"))
                .and_then(Value::as_array)
            {
                for entry in raw_entries {
                    if entry["muted"] != true && entry["sound"]["type"] == "custom" {
                        if let Some(fname) = entry["sound"]["fileName"].as_str() {
                            scheme_names.insert(fname.to_owned());
                        }
                    }
                }
            }

            let mut custom_name_map = BTreeMap::<String, String>::new();
            for name in scheme_names {
                let bytes = match draft_bytes.get(&name) {
                    Some(b) => b.clone(),
                    None => self.audio(saved_scheme, &name)?,
                };
                let final_name = add_file(&name, bytes, SoundPackOrigin::Custom, None);
                custom_name_map.insert(name, final_name);
            }

            if let Some(raw_entries) = effective_unified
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
                        Some("builtin") => {
                            let mut obj = serde_json::Map::new();
                            obj.insert("type".into(), json!("builtin"));
                            obj.insert("id".into(), sound["id"].clone());
                            obj.insert("volume".into(), sound["volume"].clone());
                            if let Some(pos) = sound.get("positional").and_then(Value::as_bool) {
                                if pos {
                                    obj.insert("positional".into(), json!(true));
                                }
                            }
                            Value::Object(obj)
                        }
                        Some("custom") => {
                            let fname = sound["fileName"]
                                .as_str()
                                .ok_or("自定义音效缺少音频文件名")?;
                            let mapped = custom_name_map
                                .get(fname)
                                .map(String::as_str)
                                .unwrap_or(fname);
                            portable_sound_value(mapped, sound["volume"].as_f64())
                        }
                        Some("baseline" | "neversink") => {
                            let base = effective_base.as_ref().ok_or(
                                "自定义音效引用了基础过滤器音效，请先选择基础过滤器",
                            )?;
                            let raw_file = sound["fileName"]
                                .as_str()
                                .and_then(|s| s.split(';').next())
                                .filter(|s| !s.is_empty())
                                .ok_or("基础过滤器音效路径无效")?;
                            let lookup = if sound["type"] == "baseline" {
                                format!("{BASE_SOUND_PREFIX}{raw_file}")
                            } else {
                                raw_file.to_owned()
                            };
                            let bytes = self.preview_base_audio(base.clone(), &lookup)?;
                            let flat = add_file(
                                raw_file,
                                bytes,
                                SoundPackOrigin::Base,
                                Some(raw_file.to_owned()),
                            );
                            portable_sound_value(&flat, sound["volume"].as_f64())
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

        if input.include_base_sounds {
            let base = effective_base
                .as_ref()
                .ok_or("当前方案未选择基础过滤器，无法导出基础过滤器音效")?;
            let details = self.extract_base_sounds_inner(base, effective_league.as_deref())?;
            let mut base_name_remap = BTreeMap::<String, String>::new();
            for item in details.files {
                let final_name = add_file(
                    &item.file_name,
                    item.bytes,
                    SoundPackOrigin::Base,
                    Some(item.original_path),
                );
                base_name_remap.insert(item.file_name, final_name);
            }
            if input.include_base_mappings {
                for mapping in details.currency_mappings {
                    let raw_ids = mapping["itemIds"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| v.as_str())
                                .filter(|id| !covered_items.contains(*id))
                                .map(str::to_owned)
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    if raw_ids.is_empty() {
                        continue;
                    }
                    let Some(fname) = mapping["fileName"].as_str() else {
                        continue;
                    };
                    let actual_name = base_name_remap
                        .get(fname)
                        .map(String::as_str)
                        .unwrap_or(fname);
                    for id in &raw_ids {
                        covered_items.insert(id.clone());
                    }
                    entries.push(SoundPackEntry {
                        enabled: true,
                        item_ids: raw_ids,
                        muted: None,
                        sound: Some(portable_sound_value(
                            actual_name,
                            mapping.get("volume").and_then(Value::as_f64),
                        )),
                    });
                }
            }
        }

        if pack_files.is_empty() && entries.is_empty() {
            return Err("当前方案没有可导出的音频文件或自定义音效配置".into());
        }

        let clean_title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_owned);
        if let Some(t) = &clean_title {
            scheme_name(t)?;
        }
        let scheme_display = {
            let trimmed = input.scheme_name.trim();
            if !trimmed.is_empty() {
                Some(trimmed.to_owned())
            } else {
                saved_scheme.map(|s| s.name.clone())
            }
        };
        let game_version: Option<String> = effective_league
            .as_deref()
            .and_then(|league| {
                engine::call::<String>("resolveGameVersion", json!({ "league": league })).ok()
            });

        let pack_input = PackSoundInput {
            title: clean_title.clone(),
            app_version: Some(env!("CARGO_PKG_VERSION").into()),
            game_version,
            source: Some(SoundPackSource {
                scheme_name: scheme_display.clone(),
                base_filter_name: effective_base.as_ref().map(|b| b.name().to_owned()),
            }),
            files: pack_files,
            entries,
        };

        let locale = i18n::current_locale();
        let suggested_name =
            i18n::sound_pack_zip_name(locale, clean_title.as_deref(), scheme_display.as_deref());
        Ok((pack_input, suggested_name))
    }

    /// Verifies and stages a picked Sound Pack's audio blobs into `<data_root>/sounds/<sha256>`,
    /// returning the inspection payload for the editor import dialog.
    pub fn stage_sound_pack(&self, path: &Path) -> Result<Value> {
        let mut pack = SoundPack::open(path)?;
        let blobs = pack.blobs()?;
        let sounds_dir = self.root.join("sounds");
        fs::create_dir_all(&sounds_dir).map_err(|e| e.to_string())?;
        for (hash, bytes) in &blobs {
            let dest = sounds_dir.join(hash);
            if !dest.exists() {
                write_file(&dest, bytes, false)?;
            }
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("sound-pack.zip");
        let total_bytes = pack.total_bytes();
        let files: Vec<Value> = pack
            .manifest
            .files
            .iter()
            .map(|f| {
                json!({
                    "fileName": f.file_name,
                    "sha256": f.sha256,
                    "size": f.size,
                    "origin": f.origin,
                })
            })
            .collect();
        Ok(json!({
            "fileName": file_name,
            "title": pack.manifest.title,
            "source": pack.manifest.source,
            "files": files,
            "totalBytes": total_bytes,
            "entries": pack.manifest.entries,
        }))
    }

    /// Reads a staged audio blob from `<data_root>/sounds/<sha256>` as base64.
    pub fn read_staged_sound(&self, sha256: &str) -> Result<String> {
        let hash = sha256.trim().to_ascii_lowercase();
        if !sound_pack::valid_sha256(&hash) {
            return Err("无效的音效校验值".into());
        }
        let bytes = base_filter::read_limited(&self.root.join("sounds").join(&hash), AUDIO_MAX)
            .map_err(|error| format!("无法读取已暂存的音效：{error}"))?;
        if bytes.is_empty() || digest(&bytes) != hash {
            return Err("已暂存的音效文件校验失败".into());
        }
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    }
}
