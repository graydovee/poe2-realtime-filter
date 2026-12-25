//! Sound packs (`音效包`): a standalone ZIP holding `sound-pack.json` and SHA-256 deduplicated
//! audio blobs below `sounds/<sha256>`. Sound packs carry only audio files and optional unified
//! sound item mappings, independent of visual rules, base filters, or server bindings.

use crate::{
    common::{valid_audio, AUDIO_MAX},
    engine::Result,
    i18n,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read, Seek, Write},
    path::Path,
};

pub const KIND: &str = "poe2rf-sound-pack";
pub const FORMAT: u32 = 1;
pub const MANIFEST: &str = "sound-pack.json";
pub const MAX_ENTRIES: usize = 200;
pub const MAX_ITEMS_PER_ENTRY: usize = 2000;
const MAX_TOTAL: u64 = 256 * 1024 * 1024;
const TOO_LARGE: &str = "音效包解压后过大";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SoundPackOrigin {
    Custom,
    Base,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoundPackSource {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheme_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_filter_name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoundPackFile {
    pub file_name: String,
    pub sha256: String,
    pub size: u64,
    pub origin: SoundPackOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoundPackEntry {
    pub enabled: bool,
    pub item_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoundPackManifest {
    pub kind: String,
    pub format: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SoundPackSource>,
    #[serde(default)]
    pub files: Vec<SoundPackFile>,
    #[serde(default)]
    pub entries: Vec<SoundPackEntry>,
}

pub fn valid_sha256(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_text(value: &str, max_chars: usize) -> bool {
    !value.is_empty()
        && value.encode_utf16().count() <= max_chars
        && !value.chars().any(char::is_control)
}

/// Sanitizes an arbitrary audio filename into the subset accepted by filter rules (`[a-zA-Z0-9._-]`).
pub fn safe_sound_name(raw: &str) -> String {
    let sanitized: String = raw
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if valid_audio(&sanitized) {
        sanitized
    } else {
        "sound.mp3".to_owned()
    }
}

/// Allocates a collision-free portable audio filename against `existing` (`lower_name -> (canonical, sha256)`).
/// Extracts the file's basename first; identical SHA-256 reuses the existing filename, distinct SHA-256 appends `-2`, `-3`, etc.
pub fn allocate_sound_file_name(
    desired: &str,
    sha256: &str,
    existing: &BTreeMap<String, (String, String)>,
) -> String {
    let base_part = Path::new(desired)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(desired);
    let base = safe_sound_name(base_part);
    let lower = base.to_ascii_lowercase();
    if let Some((canonical, prev_sha)) = existing.get(&lower) {
        if prev_sha == sha256 {
            return canonical.clone();
        }
    } else {
        return base;
    }
    let (stem, ext) = base.rsplit_once('.').unwrap_or((&base, "mp3"));
    let mut index = 2u32;
    loop {
        let candidate = format!("{stem}-{index}.{ext}");
        let cand_lower = candidate.to_ascii_lowercase();
        match existing.get(&cand_lower) {
            Some((canonical, prev_sha)) if prev_sha == sha256 => return canonical.clone(),
            None => return candidate,
            _ => index += 1,
        }
    }
}

fn validate_portable_sound(sound: &Value, known_files: &BTreeSet<String>) -> Result<()> {
    let obj = sound.as_object().ok_or("音效包里的音效配置格式无效")?;
    let kind = obj
        .get("type")
        .and_then(Value::as_str)
        .ok_or("音效包里的音效缺少类型")?;
    match kind {
        "builtin" => {
            if obj.keys().any(|k| !matches!(k.as_str(), "type" | "id" | "volume" | "positional")) {
                return Err("音效包里的内置音效包含未知字段".into());
            }
            let id = obj
                .get("id")
                .and_then(Value::as_u64)
                .ok_or("音效包里的内置音效编号无效")?;
            if !(1..=16).contains(&id) {
                return Err("音效包里的内置音效编号超出 1–16 范围".into());
            }
            let vol = obj
                .get("volume")
                .and_then(Value::as_f64)
                .ok_or("音效包里的内置音效音量无效")?;
            if !vol.is_finite() || !(0.0..=300.0).contains(&vol) {
                return Err("音效包里的内置音效音量超出 0–300 范围".into());
            }
            if let Some(pos) = obj.get("positional") {
                if !pos.is_boolean() {
                    return Err("音效包里的内置音效空间定位标记无效".into());
                }
            }
            Ok(())
        }
        "custom" => {
            if obj.keys().any(|k| !matches!(k.as_str(), "type" | "fileName" | "volume")) {
                return Err("音效包里的自定义音效包含未知字段".into());
            }
            let file_name = obj
                .get("fileName")
                .and_then(Value::as_str)
                .ok_or("音效包里的自定义音效缺少文件名")?;
            if !valid_audio(file_name)
                || file_name
                    .chars()
                    .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')))
            {
                return Err(format!("音效包里的音效文件名「{file_name}」无效"));
            }
            if !known_files.contains(file_name) {
                return Err(format!("音效包缺少条目引用的音频文件「{file_name}」"));
            }
            if let Some(vol_val) = obj.get("volume") {
                let vol = vol_val
                    .as_f64()
                    .ok_or("音效包里的自定义音效音量无效")?;
                if !vol.is_finite() || !(0.0..=300.0).contains(&vol) {
                    return Err("音效包里的自定义音效音量超出 0–300 范围".into());
                }
            }
            Ok(())
        }
        _ => Err(format!("音效包不支持音效类型「{kind}」")),
    }
}

pub fn parse_manifest(bytes: &[u8]) -> Result<SoundPackManifest> {
    #[derive(Deserialize)]
    struct Header {
        kind: Option<String>,
        format: u32,
    }
    let header: Header = serde_json::from_slice(bytes).map_err(|_| "音效包清单无效")?;
    if header.kind.as_deref() != Some(KIND) {
        return Err("音效包清单标识无效".into());
    }
    if header.format != FORMAT {
        return Err(format!(
            "音效包格式版本 {} 需要更新的客户端",
            header.format
        ));
    }
    let manifest: SoundPackManifest =
        serde_json::from_slice(bytes).map_err(|error| format!("音效包清单无效：{error}"))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

pub fn validate_manifest(manifest: &SoundPackManifest) -> Result<()> {
    if manifest.kind != KIND {
        return Err("音效包清单标识无效".into());
    }
    if manifest.format != FORMAT {
        return Err(format!(
            "音效包格式版本 {} 需要更新的客户端",
            manifest.format
        ));
    }
    if manifest
        .title
        .as_ref()
        .is_some_and(|title| !valid_text(title, 80))
    {
        return Err("音效包名称无效".into());
    }
    if let Some(source) = &manifest.source {
        if source
            .scheme_name
            .as_ref()
            .is_some_and(|s| !valid_text(s, 120))
            || source
                .base_filter_name
                .as_ref()
                .is_some_and(|b| !valid_text(b, 260))
        {
            return Err("音效包来源信息无效".into());
        }
    }
    if manifest.files.is_empty() && manifest.entries.is_empty() {
        return Err("音效包里没有任何音频文件或自定义音效配置".into());
    }
    let mut seen_lower = BTreeSet::new();
    let mut known_exact = BTreeSet::new();
    let mut size_by_hash = BTreeMap::<&str, u64>::new();
    for file in &manifest.files {
        if !valid_audio(&file.file_name)
            || file
                .file_name
                .chars()
                .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')))
        {
            return Err(format!("音效包里的音频文件名「{}」无效", file.file_name));
        }
        if !seen_lower.insert(file.file_name.to_ascii_lowercase()) {
            return Err(format!("音效包里有重复的音频文件名「{}」", file.file_name));
        }
        known_exact.insert(file.file_name.clone());
        if !valid_sha256(&file.sha256) {
            return Err(format!("音效包里的音频「{}」校验值无效", file.file_name));
        }
        if file.size == 0 || file.size > AUDIO_MAX as u64 {
            return Err(format!(
                "音效包里的音频「{}」大小无效或超过 8 MB",
                file.file_name
            ));
        }
        if let Some(&prev_size) = size_by_hash.get(file.sha256.as_str()) {
            if prev_size != file.size {
                return Err(format!("音效包里的音频「{}」长度不一致", file.file_name));
            }
        } else {
            size_by_hash.insert(file.sha256.as_str(), file.size);
        }
        if file
            .original_path
            .as_ref()
            .is_some_and(|p| !valid_text(p, 512))
        {
            return Err("音效包里的原始路径信息无效".into());
        }
    }
    if manifest.entries.len() > MAX_ENTRIES {
        return Err("音效包里的自定义音效条目过多".into());
    }
    for entry in &manifest.entries {
        if entry.item_ids.is_empty() || entry.item_ids.len() > MAX_ITEMS_PER_ENTRY {
            return Err("音效包里的自定义音效物品列表无效".into());
        }
        if entry
            .item_ids
            .iter()
            .any(|id| !valid_text(id, 120) || id.chars().any(char::is_whitespace))
        {
            return Err("音效包里的自定义音效物品 ID 无效".into());
        }
        if entry.muted == Some(true) {
            if entry.sound.is_some() {
                return Err("音效包里的静音条目不应同时携带音效".into());
            }
        } else {
            let sound = entry
                .sound
                .as_ref()
                .ok_or("音效包里的自定义音效条目缺少音效配置")?;
            validate_portable_sound(sound, &known_exact)?;
        }
    }
    Ok(())
}

struct Checked<'a> {
    entry: zip::read::ZipFile<'a, File>,
    hash: Sha256,
    left: u64,
}

impl Read for Checked<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = self.entry.read(buf)?;
        if read as u64 > self.left {
            return Err(io::Error::new(io::ErrorKind::FileTooLarge, TOO_LARGE));
        }
        self.left -= read as u64;
        self.hash.update(&buf[..read]);
        Ok(read)
    }
}

struct Archive {
    zip: zip::ZipArchive<File>,
    entries: BTreeMap<String, usize>,
    total: u64,
}

impl Archive {
    fn open(file: File) -> Result<Self> {
        let mut zip = zip::ZipArchive::new(file).map_err(|_| "这个文件不是有效的音效包")?;
        let mut entries = BTreeMap::new();
        for index in 0..zip.len() {
            let entry = zip.by_index(index).map_err(|_| "这个文件不是有效的音效包")?;
            if entry.is_symlink() {
                return Err("音效包里有不安全的文件".into());
            }
            if entry.is_dir() {
                continue;
            }
            if entries.insert(entry.name().to_owned(), index).is_some() {
                return Err("音效包里有重复的文件".into());
            }
        }
        Ok(Self {
            zip,
            entries,
            total: 0,
        })
    }

    fn stream(&mut self, name: &str, limit: u64, output: &mut impl Write) -> Result<(String, u64)> {
        let index = self
            .entries
            .get(name)
            .copied()
            .ok_or_else(|| format!("音效包缺少文件「{name}」"))?;
        let entry = self
            .zip
            .by_index(index)
            .map_err(|error| format!("无法读取音效包里的「{name}」：{error}"))?;
        let mut checked = Checked {
            entry,
            hash: Sha256::new(),
            left: limit.min(MAX_TOTAL.saturating_sub(self.total)),
        };
        let copied = io::copy(&mut checked, output).map_err(|error| {
            if error.kind() == io::ErrorKind::FileTooLarge {
                TOO_LARGE.to_owned()
            } else {
                format!("无法解压「{name}」：{error}")
            }
        })?;
        self.total += copied;
        Ok((format!("{:x}", checked.hash.finalize()), copied))
    }
}

pub struct SoundPack {
    pub manifest: SoundPackManifest,
    files: Archive,
}

fn expected_names(manifest: &SoundPackManifest) -> BTreeSet<String> {
    std::iter::once(MANIFEST.to_owned())
        .chain(
            manifest
                .files
                .iter()
                .map(|file| format!("sounds/{}", file.sha256)),
        )
        .collect()
}

impl SoundPack {
    pub fn open(path: &Path) -> Result<Self> {
        let file = File::open(path).map_err(|_| "无法打开音效包文件")?;
        let mut files = Archive::open(file)?;
        if !files.entries.contains_key(MANIFEST) {
            if files.entries.contains_key("manifest.json") {
                return Err(i18n::err_zip_is_scheme_package(i18n::current_locale()).into());
            }
            return Err("这个压缩包不是音效包".into());
        }
        let mut bytes = Vec::new();
        files.stream(MANIFEST, 4 * 1024 * 1024, &mut bytes)?;
        let manifest = parse_manifest(&bytes)?;
        let expected = expected_names(&manifest);
        if !files.entries.keys().eq(expected.iter()) {
            return Err("音效包里的文件与清单不一致".into());
        }
        Ok(Self { manifest, files })
    }

    pub fn new_pass(&mut self) {
        self.files.total = 0;
    }

    /// Verifies every deduplicated `sounds/<sha256>` blob against its recorded hash and size.
    pub fn verify(&mut self) -> Result<()> {
        self.new_pass();
        let mut unique = BTreeMap::<String, u64>::new();
        for file in &self.manifest.files {
            unique.insert(file.sha256.clone(), file.size);
        }
        for (hash, expected_size) in unique {
            let entry = format!("sounds/{hash}");
            let (actual_hash, length) =
                self.files
                    .stream(&entry, AUDIO_MAX as u64, &mut io::sink())?;
            if actual_hash != hash || length != expected_size || length == 0 {
                return Err(format!("音效包里的「{entry}」校验失败"));
            }
        }
        Ok(())
    }

    /// Reads and verifies all unique audio blobs (`sha256 -> bytes`).
    pub fn blobs(&mut self) -> Result<BTreeMap<String, Vec<u8>>> {
        self.new_pass();
        let mut unique = BTreeMap::<String, u64>::new();
        for file in &self.manifest.files {
            unique.insert(file.sha256.clone(), file.size);
        }
        let mut out = BTreeMap::new();
        for (hash, expected_size) in unique {
            let entry = format!("sounds/{hash}");
            let mut bytes = Vec::with_capacity(expected_size as usize);
            let (actual_hash, length) = self.files.stream(&entry, AUDIO_MAX as u64, &mut bytes)?;
            if actual_hash != hash || length != expected_size || length == 0 {
                return Err(format!("音效包里的「{entry}」校验失败"));
            }
            out.insert(hash, bytes);
        }
        Ok(out)
    }

    /// Total byte size across all logical files in the manifest.
    pub fn total_bytes(&self) -> u64 {
        self.manifest.files.iter().map(|f| f.size).sum()
    }
}

#[derive(Clone, Debug)]
pub struct PackSoundFile {
    pub file_name: String,
    pub bytes: Vec<u8>,
    pub origin: SoundPackOrigin,
    pub original_path: Option<String>,
}

#[derive(Clone, Debug)]
pub struct PackSoundInput {
    pub title: Option<String>,
    pub app_version: Option<String>,
    pub game_version: Option<String>,
    pub source: Option<SoundPackSource>,
    pub files: Vec<PackSoundFile>,
    pub entries: Vec<SoundPackEntry>,
}

fn write_zip_entry<W: Write + Seek>(
    archive: &mut zip::ZipWriter<W>,
    name: &str,
    bytes: &[u8],
) -> Result<()> {
    archive
        .start_file(
            name,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .map_err(|error| format!("无法写入音效包：{error}"))?;
    archive
        .write_all(bytes)
        .map_err(|error| format!("无法写入音效包：{error}"))
}

pub fn pack_sound_pack<W: Write + Seek>(
    input: &PackSoundInput,
    archive: &mut zip::ZipWriter<W>,
) -> Result<SoundPackManifest> {
    let mut written_hashes = BTreeSet::new();
    let mut manifest_files = Vec::with_capacity(input.files.len());
    for item in &input.files {
        if item.bytes.is_empty() || item.bytes.len() > AUDIO_MAX {
            return Err(format!(
                "音频文件「{}」无效或超过 8 MB",
                item.file_name
            ));
        }
        let sha256 = format!("{:x}", Sha256::digest(&item.bytes));
        if written_hashes.insert(sha256.clone()) {
            write_zip_entry(archive, &format!("sounds/{sha256}"), &item.bytes)?;
        }
        manifest_files.push(SoundPackFile {
            file_name: item.file_name.clone(),
            sha256,
            size: item.bytes.len() as u64,
            origin: item.origin,
            original_path: item.original_path.clone(),
        });
    }
    let source = input.source.clone().filter(|s| {
        s.scheme_name.as_ref().is_some_and(|v| !v.is_empty())
            || s.base_filter_name.as_ref().is_some_and(|v| !v.is_empty())
    });
    let manifest = SoundPackManifest {
        kind: KIND.to_owned(),
        format: FORMAT,
        title: input
            .title
            .as_ref()
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty()),
        app_version: input.app_version.clone(),
        game_version: input.game_version.clone(),
        source,
        files: manifest_files,
        entries: input.entries.clone(),
    };
    validate_manifest(&manifest)?;
    let manifest_bytes =
        serde_json::to_vec_pretty(&manifest).map_err(|error| error.to_string())?;
    write_zip_entry(archive, MANIFEST, &manifest_bytes)?;
    Ok(manifest)
}

pub fn pack_sound_pack_file(
    input: &PackSoundInput,
    path: &Path,
    replace: bool,
) -> Result<SoundPackManifest> {
    let parent = path.parent().ok_or("无效文件路径")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    let mut archive = zip::ZipWriter::new(&mut file);
    let manifest = pack_sound_pack(input, &mut archive)?;
    archive.finish().map_err(|error| error.to_string())?;
    file.as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    let result = if replace {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    };
    result
        .map(|_| manifest)
        .map_err(|error| format!("{}: {}", path.display(), error.error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sound_pack_round_trips_deduplicates_blobs_and_detects_cross_archives() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("pack.zip");
        let input = PackSoundInput {
            title: Some("测试语音包".into()),
            app_version: Some("0.7.6".into()),
            game_version: Some("1.0.0".into()),
            source: Some(SoundPackSource {
                scheme_name: Some("终局方案".into()),
                base_filter_name: Some("NeverSink.filter".into()),
            }),
            files: vec![
                PackSoundFile {
                    file_name: "divine.mp3".into(),
                    bytes: b"same-audio-bytes".to_vec(),
                    origin: SoundPackOrigin::Custom,
                    original_path: None,
                },
                PackSoundFile {
                    file_name: "mirror.mp3".into(),
                    bytes: b"same-audio-bytes".to_vec(),
                    origin: SoundPackOrigin::Base,
                    original_path: Some("sub/mirror.mp3".into()),
                },
            ],
            entries: vec![
                SoundPackEntry {
                    enabled: true,
                    item_ids: vec!["divine-orb".into()],
                    muted: None,
                    sound: Some(json!({ "type": "custom", "fileName": "divine.mp3", "volume": 260 })),
                },
                SoundPackEntry {
                    enabled: true,
                    item_ids: vec!["scroll-of-wisdom".into()],
                    muted: Some(true),
                    sound: None,
                },
            ],
        };

        let manifest = pack_sound_pack_file(&input, &zip_path, true).unwrap();
        assert_eq!(manifest.files.len(), 2);
        assert_eq!(manifest.files[0].sha256, manifest.files[1].sha256);

        let mut opened = SoundPack::open(&zip_path).unwrap();
        opened.verify().unwrap();
        let blobs = opened.blobs().unwrap();
        assert_eq!(blobs.len(), 1, "identical audio bytes must share a single sounds/<sha256> entry");
        assert_eq!(opened.manifest, manifest);

        // Opening a Sound Pack via Scheme Package reader gives a dedicated redirect error.
        let scheme_err = crate::scheme_package::Package::open(&zip_path)
            .err()
            .unwrap();
        assert!(scheme_err.contains("音效包"), "{scheme_err}");
    }

    #[test]
    fn allocate_sound_file_name_reuses_same_hash_and_suffixes_collisions() {
        let mut existing = BTreeMap::new();
        let n1 = allocate_sound_file_name("folder/Alert Sound!.mp3", "aaaa", &existing);
        assert_eq!(n1, "Alert_Sound_.mp3");
        existing.insert(n1.to_ascii_lowercase(), (n1.clone(), "aaaa".into()));

        // Same hash reuses name
        assert_eq!(
            allocate_sound_file_name("other/Alert Sound!.mp3", "aaaa", &existing),
            "Alert_Sound_.mp3"
        );
        // Different hash suffixes -2
        let n2 = allocate_sound_file_name("other/Alert Sound!.mp3", "bbbb", &existing);
        assert_eq!(n2, "Alert_Sound_-2.mp3");
    }
}
