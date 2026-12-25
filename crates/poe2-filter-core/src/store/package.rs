//! Scheme package export and import. The format lives in `scheme_package`; base filter
//! identities live in the registry.

use super::*;
use crate::{
    base_filter::{self, BaseOrigin, BaseRecord, Registry, IMPORTED},
    scheme_package::{self, Manifest, Package, PackageBase, PackageFile, PackageScheme},
};
use serde::{Deserialize, Serialize};
use std::{fs::File, io::Seek};

/// A package ready to be written. File hashes are taken while the archive streams.
#[derive(Debug)]
pub struct PlannedPackage {
    title: Option<String>,
    bases: Vec<PlannedBase>,
    /// Content hash -> file below `sounds/`.
    sounds: BTreeMap<String, PathBuf>,
    schemes: Vec<PackageScheme>,
}

#[derive(Debug)]
struct PlannedBase {
    /// How this machine provides the filter. Schemes sharing it share the package entry.
    source: BaseFilter,
    id: String,
    name: String,
    origin: BaseOrigin,
    entry: String,
    /// Package path -> file on this machine.
    files: BTreeMap<String, PathBuf>,
}

impl PlannedPackage {
    /// The suggested file name of the archive.
    pub fn file_name(&self) -> String {
        let single = match self.schemes.as_slice() {
            [only] => Some(only.name.as_str()),
            _ => None,
        };
        i18n::package_zip_name(i18n::current_locale(), self.title.as_deref(), single)
    }
}

/// What importing a package would do to one scheme. Indices point into the manifest.
#[derive(Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SchemeAction {
    New {
        index: usize,
        name: String,
        rules: usize,
        /// A free name to offer, when another scheme already uses this one.
        conflict: Option<String>,
    },
    Latest {
        index: usize,
        name: String,
    },
    /// Replaces the local scheme with the package's version. `blocked` when a different
    /// local scheme already uses the package's name.
    Update {
        index: usize,
        name: String,
        local_name: String,
        blocked: bool,
    },
    /// The same ID exists on the other server. Only skipping or a copy makes sense.
    Foreign {
        index: usize,
        name: String,
        local_name: String,
    },
}

fn scheme_index(action: &SchemeAction) -> usize {
    match action {
        SchemeAction::New { index, .. }
        | SchemeAction::Latest { index, .. }
        | SchemeAction::Update { index, .. }
        | SchemeAction::Foreign { index, .. } => *index,
    }
}

/// What importing a package would do to one base filter.
#[derive(Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BaseAction {
    /// The registry already says how this machine provides the filter.
    Bound {
        index: usize,
        name: String,
        source: String,
        base: BaseFilter,
    },
    /// The stored copy already has this content.
    Current {
        index: usize,
        name: String,
    },
    /// A local filter is reused directly (identical content, or local downloaded version for a download-origin filter).
    Same {
        index: usize,
        name: String,
        source: String,
        base: BaseFilter,
    },
    /// A downloaded-origin base filter is not cached locally yet and will be seeded into the download directory.
    SeedDownload {
        index: usize,
        name: String,
        source: String,
        version: String,
    },
    /// A non-download base filter collides by name (or registered copy) with different local content.
    Conflict {
        index: usize,
        name: String,
        source: String,
        can_overwrite: bool,
        suggested_name: String,
        base: BaseFilter,
    },
    Copy {
        index: usize,
        name: String,
    },
}

fn base_index(action: &BaseAction) -> usize {
    match action {
        BaseAction::Bound { index, .. }
        | BaseAction::Current { index, .. }
        | BaseAction::Same { index, .. }
        | BaseAction::SeedDownload { index, .. }
        | BaseAction::Conflict { index, .. }
        | BaseAction::Copy { index, .. } => *index,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPlan {
    pub server: Server,
    pub schemes: Vec<SchemeAction>,
    pub bases: Vec<BaseAction>,
    /// Custom sound files in the package.
    pub sounds: usize,
    /// Something needs a decision or a confirmation.
    pub review: bool,
    /// A scheme's league is missing from the server.
    pub needs_league: bool,
}

/// How to handle one conflicting non-download base filter during package import.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BaseDecision {
    #[default]
    Local,
    Overwrite,
    Rename {
        name: String,
    },
}

/// The user's answers in the import dialog. Indices point into the manifest.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageDecisions {
    #[serde(default)]
    pub league: Option<String>,
    /// New names, for new schemes and for copies.
    #[serde(default)]
    pub names: BTreeMap<usize, String>,
    #[serde(default)]
    pub scheme_skips: BTreeSet<usize>,
    #[serde(default)]
    pub scheme_copies: BTreeSet<usize>,
    /// Decisions for conflicting non-download base filters, keyed by package base index.
    #[serde(default)]
    pub base_decisions: BTreeMap<usize, BaseDecision>,
}

impl Store {
    /// Resolves the base filter identities, registering new ones. The caller saves `registry`.
    pub fn plan_package(
        &self,
        registry: &mut Registry,
        schemes: &[&Scheme],
        title: Option<String>,
    ) -> Result<PlannedPackage> {
        if schemes.is_empty() {
            return Err("请选择要打包的方案".into());
        }
        if schemes
            .iter()
            .any(|scheme| scheme.server() != schemes[0].server())
        {
            return Err("一个方案包里的方案需要属于同一个服务器".into());
        }
        let title = title
            .map(|title| title.trim().to_owned())
            .filter(|title| !title.is_empty());
        if let Some(title) = &title {
            scheme_name(title)?;
        }
        let library = self.load()?;
        let game = self.base_directory(&library);
        let mut bases = Vec::<PlannedBase>::new();
        let mut sounds = BTreeMap::new();
        let mut planned = Vec::with_capacity(schemes.len());
        for scheme in schemes {
            if uuid::Uuid::parse_str(&scheme.id).is_err() {
                return Err(format!("方案「{}」的 ID 无效，无法打包", scheme.name));
            }
            let descriptor: Option<BaseFilter> =
                serde_json::from_value(scheme.profile["baseFilter"].clone()).ok();
            let base = match &descriptor {
                None => None,
                Some(source) => {
                    let position = match bases.iter().position(|base| &base.source == source) {
                        Some(position) => position,
                        None => {
                            let (entry, files) = self.base_files(source, &game)?;
                            let record = registry.record_for(source);
                            let (mut id, name) = (record.id.clone(), record.name.clone());
                            if bases.iter().any(|base| base.id == id) {
                                // One identity at two versions: the later one gets its own.
                                let record = registry.register(source);
                                id = record.id.clone();
                            }
                            bases.push(PlannedBase {
                                source: source.clone(),
                                id,
                                name,
                                origin: base_filter::origin_of(source),
                                entry,
                                files,
                            });
                            bases.len() - 1
                        }
                    };
                    Some(bases[position].id.clone())
                }
            };
            let profile = Self::share_payload(scheme)?.profile;
            let mut entry_sounds = BTreeMap::new();
            for name in sound_names(&scheme.profile) {
                // Reading the sound also checks it against its recorded hash.
                self.audio(Some(scheme), &name).map_err(|_| {
                    format!(
                        "方案「{}」缺少自定义音效「{name}」，请先补齐或移除",
                        scheme.name
                    )
                })?;
                let hash = scheme.sounds[&name].clone();
                sounds
                    .entry(hash.clone())
                    .or_insert_with(|| self.root.join("sounds").join(&hash));
                entry_sounds.insert(name, hash);
            }
            for (name, hash) in &scheme.sounds {
                if !entry_sounds.contains_key(name) && self.audio(Some(scheme), name).is_ok() {
                    sounds
                        .entry(hash.clone())
                        .or_insert_with(|| self.root.join("sounds").join(hash));
                    entry_sounds.insert(name.clone(), hash.clone());
                }
            }
            planned.push(PackageScheme {
                id: scheme.id.clone(),
                name: scheme.name.clone(),
                description: scheme.description.clone(),
                base,
                sounds: entry_sounds,
                profile,
            });
        }
        Ok(PlannedPackage {
            title,
            bases,
            sounds,
            schemes: planned,
        })
    }

    /// Streams the package into `archive`. The caller finishes the archive.
    pub fn write_package<W: Write + Seek>(
        &self,
        planned: PlannedPackage,
        archive: &mut zip::ZipWriter<W>,
    ) -> Result<()> {
        let PlannedPackage {
            title,
            bases,
            sounds,
            schemes,
        } = planned;
        let mut entries = Vec::with_capacity(bases.len());
        for base in bases {
            let mut files = Vec::with_capacity(base.files.len());
            for (path, source) in &base.files {
                let mut file = File::open(source).map_err(|error| {
                    format!(
                        "无法读取基础过滤器「{}」的文件「{path}」：{error}",
                        base.name
                    )
                })?;
                let hash = scheme_package::copy_entry(
                    archive,
                    &format!("bases/{}/{}", base.id, path),
                    &mut file,
                )?;
                files.push(PackageFile {
                    path: path.clone(),
                    sha256: hash,
                });
            }
            entries.push(PackageBase {
                id: base.id,
                name: base.name,
                origin: base.origin,
                entry: base.entry,
                files,
            });
        }
        for (hash, source) in &sounds {
            let mut file = File::open(source).map_err(|_| "自定义音效文件已丢失，请重新上传")?;
            if scheme_package::copy_entry(archive, &format!("sounds/{hash}"), &mut file)? != *hash {
                return Err("自定义音效文件已损坏，请重新上传".into());
            }
        }
        let manifest = Manifest {
            format: scheme_package::FORMAT,
            title,
            app_version: Some(env!("CARGO_PKG_VERSION").into()),
            bases: entries,
            schemes,
        };
        scheme_package::write_entry(
            archive,
            "manifest.json",
            &serde_json::to_vec_pretty(&manifest).map_err(|error| error.to_string())?,
        )
    }

    /// Streams the package into a temporary file next to `path`, then moves it into place.
    pub fn write_package_file(
        &self,
        planned: PlannedPackage,
        path: &Path,
        replace: bool,
    ) -> Result<()> {
        let parent = path.parent().ok_or("无效文件路径")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let mut file =
            tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
        let mut archive = zip::ZipWriter::new(&mut file);
        self.write_package(planned, &mut archive)?;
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
            .map(|_| ())
            .map_err(|error| format!("{}: {}", path.display(), error.error))
    }

    /// The entry file, imports and referenced sounds of a base filter, keyed by their path
    /// below the filter's root. The root is the version directory for downloads, the game
    /// directory for subscriptions and the entry's directory for local files.
    fn base_files(
        &self,
        base: &BaseFilter,
        game: &Path,
    ) -> Result<(String, BTreeMap<String, PathBuf>)> {
        let (baseline, imports) = self.load_baseline_parts(base)?;
        let root = fs::canonicalize(
            baseline
                .cache_root
                .as_deref()
                .or(baseline.path.parent())
                .ok_or("无法确定基础过滤器目录")?,
        )
        .map_err(|error| error.to_string())?;
        let outside = || {
            format!(
                "基础过滤器「{}」引用了所在目录之外的文件，无法打包",
                baseline.name
            )
        };
        let mut files = BTreeMap::new();
        // A local entry loses the verbatim prefix on its way into the library; the root keeps it.
        let entry = fs::canonicalize(&baseline.path)
            .ok()
            .and_then(|path| path.strip_prefix(&root).ok().map(Path::to_path_buf))
            .as_deref()
            .and_then(scheme_package::relative_path)
            .ok_or_else(outside)?;
        files.insert(entry.clone(), baseline.path.clone());
        for imported in imports {
            let path =
                scheme_package::relative_path(imported.strip_prefix(&root).map_err(|_| outside())?)
                    .ok_or_else(outside)?;
            files.insert(path, imported);
        }
        // Stored files keep their relative sound references, so read them where they are written.
        let filters: Vec<PathBuf> = files.values().cloned().collect();
        let entry_directory = baseline.path.parent().ok_or("无法确定基础过滤器目录")?;
        for filter in filters {
            let directory = filter.parent().ok_or("无法确定基础过滤器目录")?;
            let text = fs::read_to_string(&filter).map_err(|error| {
                format!("无法读取基础过滤器「{}」的文件：{error}", baseline.name)
            })?;
            for line in text.lines() {
                let Some(captures) = audio_pattern().captures(line.trim_end_matches(['\r', '\n']))
                else {
                    continue;
                };
                let optional = &captures[2] == "CustomAlertSoundOptional";
                let Some(reference) = captures.get(3).or_else(|| captures.get(4)) else {
                    continue;
                };
                for raw in reference.as_str().split(';') {
                    let reference = Path::new(raw);
                    if raw.eq_ignore_ascii_case("None") || !base_filter::audio_name(reference) {
                        continue;
                    }
                    if reference.is_absolute() {
                        return Err(format!(
                            "基础过滤器「{}」引用了本机绝对路径的音效，无法打包",
                            baseline.name
                        ));
                    }
                    // The same order `base_audio` tries: next to the file that names the sound,
                    // then next to the entry, then from the game directory.
                    let mut candidates = Vec::new();
                    if directory != entry_directory {
                        candidates.push(directory.join(reference));
                    }
                    candidates.push(entry_directory.join(reference));
                    if let Some(root) = &baseline.game_root {
                        candidates.push(root.join(reference));
                    } else if baseline.cache_root.is_none() {
                        candidates.push(game.join(reference));
                    }
                    let Some(source) = candidates
                        .into_iter()
                        .find(|candidate| candidate.is_file())
                        .and_then(|candidate| candidate.canonicalize().ok())
                    else {
                        if optional {
                            continue;
                        }
                        return Err(format!(
                            "缺少基础过滤器「{}」引用的音效「{raw}」",
                            baseline.name
                        ));
                    };
                    // A sound from the game directory keeps its written path: the copy's root
                    // answers it after the import.
                    let path = source
                        .strip_prefix(&root)
                        .ok()
                        .and_then(scheme_package::relative_path)
                        .or_else(|| scheme_package::relative_path(Path::new(raw)))
                        .ok_or_else(outside)?;
                    if files
                        .insert(path.clone(), source.clone())
                        .is_some_and(|previous| previous != source)
                    {
                        return Err(format!(
                            "基础过滤器「{}」的音效路径「{path}」冲突，无法打包",
                            baseline.name
                        ));
                    }
                }
            }
        }
        Ok((entry, files))
    }

    /// Reads and verifies a package. Pass it to `plan_import` once the server's leagues are known.
    pub fn open_package(&self, path: &Path) -> Result<Package> {
        let mut package = Package::open(path)?;
        package.verify()?;
        Ok(package)
    }

    /// What importing an opened package would do.
    pub fn plan_import(
        &self,
        package: &Package,
        library: &Library,
        registry: &Registry,
        leagues: &[String],
    ) -> Result<ImportPlan> {
        self.plan(&package.manifest, library, registry, leagues)
    }

    fn plan(
        &self,
        manifest: &Manifest,
        library: &Library,
        registry: &Registry,
        leagues: &[String],
    ) -> Result<ImportPlan> {
        let server = Server::from_profile(&manifest.schemes[0].profile);
        let game = self.base_directory(library);
        let mut local = base_filter::scan(&game).unwrap_or_default();
        local.extend(base_filter::all_cached(&self.root));
        local.extend(registry.imported(&self.root));
        let mut taken_base_names: BTreeSet<String> = local
            .iter()
            .map(|candidate| candidate.name().to_lowercase())
            .collect();
        // Entry file hashes of local filters, and base digests of local schemes.
        let mut known: Vec<(BaseFilter, Option<String>)> = Vec::new();
        let mut bases = Vec::with_capacity(manifest.bases.len());
        for (index, base) in manifest.bases.iter().enumerate() {
            let action = match &base.origin {
                BaseOrigin::Downloaded { source, version }
                    if base_filter::is_known_source(source) =>
                {
                    let cached = base_filter::cached_source(&self.root, source).unwrap_or_default();
                    match base_filter::matching_download(&cached, &base.name, Some(&base.entry)) {
                        Some(candidate) => BaseAction::Same {
                            index,
                            name: base.name.clone(),
                            source: base_filter::source_label(&candidate),
                            base: candidate,
                        },
                        None => BaseAction::SeedDownload {
                            index,
                            name: base.name.clone(),
                            source: source.clone(),
                            version: version.clone(),
                        },
                    }
                }
                _ => {
                    let digest = base.digest();
                    let stored = self.root.join("base-filters").join(IMPORTED).join(&base.id);
                    // A record whose source or copy is gone counts as no record.
                    match registry.get(&base.id) {
                        Some(record)
                            if matches!(record.base, BaseFilter::Imported { .. })
                                && stored.is_dir() =>
                        {
                            if record.content.as_deref() == Some(digest.as_str()) {
                                BaseAction::Current {
                                    index,
                                    name: record.name.clone(),
                                }
                            } else {
                                BaseAction::Conflict {
                                    index,
                                    name: record.name.clone(),
                                    source: base_filter::source_label(&record.base),
                                    can_overwrite: true,
                                    suggested_name: free_base_name(
                                        &record.name,
                                        &mut taken_base_names,
                                    ),
                                    base: record.base.clone(),
                                }
                            }
                        }
                        Some(record) if record.base.load(&self.root).is_ok() => BaseAction::Bound {
                            index,
                            name: record.name.clone(),
                            source: base_filter::source_label(&record.base),
                            base: record.base.clone(),
                        },
                        _ => self.match_base(
                            index,
                            base,
                            &local,
                            &mut known,
                            &mut taken_base_names,
                        )?,
                    }
                }
            };
            bases.push(action);
        }
        let digests: BTreeMap<&str, String> = manifest
            .bases
            .iter()
            .map(|base| (base.id.as_str(), base.digest()))
            .collect();
        let mut schemes = Vec::with_capacity(manifest.schemes.len());
        let mut taken: BTreeSet<String> = library
            .schemes
            .iter()
            .filter(|scheme| scheme.server() == server)
            .map(|scheme| scheme.name.to_lowercase())
            .collect();
        let mut needs_league = false;
        for (index, entry) in manifest.schemes.iter().enumerate() {
            let profile: Value = engine::call("validate", entry.profile.clone())?;
            let missing_league = import::needs_league_choice(&profile, leagues)?;
            let action = match library.schemes.iter().find(|scheme| scheme.id == entry.id) {
                None => {
                    let (suggested, conflict) =
                        self.suggest_scheme_name(library, server, &entry.name, &taken);
                    taken.insert(suggested.to_lowercase());
                    SchemeAction::New {
                        index,
                        name: entry.name.clone(),
                        rules: profile["rules"].as_array().map(Vec::len).unwrap_or(0),
                        conflict: conflict.then_some(suggested),
                    }
                }
                Some(current) if current.server() != server => SchemeAction::Foreign {
                    index,
                    name: entry.name.clone(),
                    local_name: current.name.clone(),
                },
                Some(current) => {
                    // A scheme without filter content carries only a name, so there is nothing to compare.
                    let local = self.scheme_digest(current, &game)?;
                    let package = entry.base.as_ref().and_then(|id| digests.get(id.as_str()));
                    let same_base = entry.base.is_none() || local == package.cloned();
                    // The base filter is compared by content: locally it is a source, in the package a name.
                    let current_profile =
                        without_base(engine::call("validate", current.profile.clone())?);
                    if current.name == entry.name
                        && current.description == entry.description
                        && current_profile == without_base(profile.clone())
                        && current.sounds == entry.sounds
                        && same_base
                    {
                        SchemeAction::Latest {
                            index,
                            name: entry.name.clone(),
                        }
                    } else {
                        let blocked = self
                            .check_unique(library, server, &entry.name, Some(&entry.id))
                            .is_err();
                        needs_league |= missing_league;
                        SchemeAction::Update {
                            index,
                            name: entry.name.clone(),
                            local_name: current.name.clone(),
                            blocked,
                        }
                    }
                }
            };
            if matches!(
                action,
                SchemeAction::New { .. } | SchemeAction::Foreign { .. }
            ) {
                needs_league |= missing_league;
            }
            schemes.push(action);
        }
        let review = needs_league
            || schemes.iter().any(|action| match action {
                SchemeAction::New { conflict, .. } => conflict.is_some(),
                SchemeAction::Latest { .. } => false,
                SchemeAction::Update { .. } | SchemeAction::Foreign { .. } => true,
            })
            || bases
                .iter()
                .any(|action| matches!(action, BaseAction::Conflict { .. }));
        Ok(ImportPlan {
            server,
            schemes,
            bases,
            sounds: manifest
                .schemes
                .iter()
                .flat_map(|scheme| scheme.sounds.values())
                .collect::<BTreeSet<_>>()
                .len(),
            review,
            needs_league,
        })
    }

    /// Matches a non-download package base against local filters by content first, then by name.
    fn match_base(
        &self,
        index: usize,
        base: &PackageBase,
        local: &[BaseFilter],
        known: &mut Vec<(BaseFilter, Option<String>)>,
        taken_base_names: &mut BTreeSet<String>,
    ) -> Result<BaseAction> {
        let rank = |base: &BaseFilter| match base {
            BaseFilter::Subscribed { .. } => 0,
            BaseFilter::Downloaded { .. } => 1,
            BaseFilter::Imported { .. } => 2,
            BaseFilter::Local { .. } => 3,
        };
        let entry_hash = base.entry_hash().unwrap_or_default();
        let mut same = Vec::new();
        for candidate in local {
            if self.entry_hash(candidate, known)?.as_deref() == Some(entry_hash) {
                same.push(candidate);
            }
        }
        if let Some(candidate) = same.into_iter().min_by_key(|candidate| rank(candidate)) {
            return Ok(BaseAction::Same {
                index,
                name: base.name.clone(),
                source: base_filter::source_label(candidate),
                base: candidate.clone(),
            });
        }
        let name = base.name.to_lowercase();
        let mut named: Vec<&BaseFilter> = local
            .iter()
            .filter(|candidate| candidate.name().to_lowercase() == name)
            .collect();
        named.sort_by_key(|candidate| rank(candidate));
        Ok(match named.first().copied() {
            Some(candidate) => BaseAction::Conflict {
                index,
                name: base.name.clone(),
                source: base_filter::source_label(candidate),
                can_overwrite: matches!(
                    candidate,
                    BaseFilter::Local { .. } | BaseFilter::Imported { .. }
                ),
                suggested_name: free_base_name(&base.name, taken_base_names),
                base: candidate.clone(),
            },
            None => BaseAction::Copy {
                index,
                name: base.name.clone(),
            },
        })
    }

    /// The hash of a filter's entry file, or `None` when it cannot be read.
    fn entry_hash(
        &self,
        base: &BaseFilter,
        known: &mut Vec<(BaseFilter, Option<String>)>,
    ) -> Result<Option<String>> {
        if let Some((_, hash)) = known.iter().find(|(seen, _)| seen == base) {
            return Ok(hash.clone());
        }
        let hash = base
            .load(&self.root)
            .ok()
            .and_then(|baseline| {
                base_filter::read_limited(&baseline.path, base_filter::MAX_FILTER).ok()
            })
            .map(|bytes| digest(&bytes));
        known.push((base.clone(), hash.clone()));
        Ok(hash)
    }

    /// Content digest of the base filter a local scheme uses. `None` when it has none or
    /// its files cannot be read.
    fn scheme_digest(&self, scheme: &Scheme, game: &Path) -> Result<Option<String>> {
        let Ok(base) = serde_json::from_value::<BaseFilter>(scheme.profile["baseFilter"].clone())
        else {
            return Ok(None);
        };
        let Ok((_, files)) = self.base_files(&base, game) else {
            return Ok(None);
        };
        let hashes: Vec<(String, String)> = files
            .iter()
            .filter_map(|(path, source)| {
                let bytes = base_filter::read_limited(source, AUDIO_MAX).ok()?;
                Some((path.clone(), digest(&bytes)))
            })
            .collect();
        Ok((hashes.len() == files.len()).then(|| {
            scheme_package::files_digest(
                hashes
                    .iter()
                    .map(|(path, hash)| (path.as_str(), hash.as_str())),
            )
        }))
    }

    /// Applies the decisions to an opened package, working the plan out again so that
    /// nothing rests on what the dialog was told. The caller writes `library` and `registry`.
    pub fn import_package(
        &self,
        library: &mut Library,
        registry: &mut Registry,
        package: &mut Package,
        decisions: &PackageDecisions,
        leagues: &[String],
    ) -> Result<Vec<String>> {
        if let Some(league) = decisions.league.as_deref() {
            import::validate_replacement_league(league, leagues)?;
        }
        package.new_pass();
        let plan = self.plan(&package.manifest, library, registry, leagues)?;
        self.apply_package(library, registry, package, &plan, decisions, leagues)
    }

    fn apply_package(
        &self,
        library: &mut Library,
        registry: &mut Registry,
        package: &mut Package,
        plan: &ImportPlan,
        decisions: &PackageDecisions,
        leagues: &[String],
    ) -> Result<Vec<String>> {
        // Bases first: schemes need to know how theirs are provided.
        let game = self.base_directory(library);
        let mut taken_base_names: BTreeSet<String> = base_filter::scan(&game)
            .unwrap_or_default()
            .into_iter()
            .chain(base_filter::all_cached(&self.root))
            .chain(registry.imported(&self.root))
            .map(|candidate| candidate.name().to_lowercase())
            .collect();
        let mut provided = Vec::with_capacity(plan.bases.len());
        let mut renames: Vec<Option<(String, String)>> = Vec::with_capacity(plan.bases.len());
        for action in &plan.bases {
            let index = base_index(action);
            let base = &package.manifest.bases[index];
            let (id, name, entry, origin) = (
                base.id.clone(),
                base.name.clone(),
                base.entry.clone(),
                base.origin.clone(),
            );
            let digest = base.digest();
            let stored = || BaseFilter::Imported {
                id: id.clone(),
                entry: entry.clone(),
                name: name.clone(),
            };
            let record = |base: BaseFilter, content: Option<String>| BaseRecord {
                id: id.clone(),
                name: name.clone(),
                base,
                origin: Some(origin.clone()),
                content,
                registered_at: base_filter::unix_now(),
            };
            let mut rename = None;
            let base = match action {
                BaseAction::Bound { base, .. } => base.clone(),
                BaseAction::Current { .. } => registry
                    .get(&id)
                    .map(|record| record.base.clone())
                    .unwrap_or_else(&stored),
                BaseAction::Same { base, .. } => {
                    registry.insert(record(base.clone(), None));
                    base.clone()
                }
                BaseAction::SeedDownload {
                    source, version, ..
                } => {
                    let seeded = base_filter::seed_downloaded(
                        &self.root,
                        source,
                        version,
                        &entry,
                        |directory| package.extract(index, directory),
                    )?;
                    registry.insert(record(seeded.clone(), None));
                    seeded
                }
                BaseAction::Copy { .. } => {
                    self.store_copy(&id, |directory| package.extract(index, directory))?;
                    registry.insert(record(stored(), Some(digest)));
                    stored()
                }
                BaseAction::Conflict {
                    base: local_base,
                    can_overwrite,
                    ..
                } => {
                    let decision = decisions
                        .base_decisions
                        .get(&index)
                        .cloned()
                        .unwrap_or(BaseDecision::Local);
                    match decision {
                        BaseDecision::Local => {
                            if !matches!(local_base, BaseFilter::Imported { .. }) {
                                registry.insert(record(local_base.clone(), None));
                            }
                            local_base.clone()
                        }
                        BaseDecision::Overwrite => {
                            if !*can_overwrite {
                                return Err(format!(
                                    "「{name}」由游戏托管，不能覆盖，请改选使用本机过滤器或重命名"
                                ));
                            }
                            match local_base {
                                BaseFilter::Imported {
                                    id: target_id,
                                    name: target_name,
                                    ..
                                } => {
                                    self.store_copy(target_id, |directory| {
                                        package.extract(index, directory)
                                    })?;
                                    let updated = BaseFilter::Imported {
                                        id: target_id.clone(),
                                        entry: entry.clone(),
                                        name: target_name.clone(),
                                    };
                                    registry.insert(BaseRecord {
                                        id: target_id.clone(),
                                        name: target_name.clone(),
                                        base: updated.clone(),
                                        origin: Some(origin.clone()),
                                        content: Some(digest),
                                        registered_at: base_filter::unix_now(),
                                    });
                                    updated
                                }
                                BaseFilter::Local { path, .. } => {
                                    self.overwrite_local_base(path, &entry, |directory| {
                                        package.extract(index, directory)
                                    })?;
                                    registry.insert(record(local_base.clone(), None));
                                    local_base.clone()
                                }
                                _ => {
                                    return Err(format!(
                                        "「{name}」不支持覆盖，请改选使用本机过滤器或重命名"
                                    ));
                                }
                            }
                        }
                        BaseDecision::Rename { name: raw_name } => {
                            let new_name = validate_base_name(&raw_name, &taken_base_names)?;
                            taken_base_names.insert(new_name.to_lowercase());
                            let new_id = base_filter::new_base_id();
                            self.store_copy(&new_id, |directory| {
                                package.extract(index, directory)
                            })?;
                            let renamed = BaseFilter::Imported {
                                id: new_id.clone(),
                                entry: entry.clone(),
                                name: new_name.clone(),
                            };
                            registry.insert(BaseRecord {
                                id: new_id,
                                name: new_name.clone(),
                                base: renamed.clone(),
                                origin: Some(origin.clone()),
                                content: Some(digest),
                                registered_at: base_filter::unix_now(),
                            });
                            rename = Some((name, new_name));
                            renamed
                        }
                    }
                }
            };
            provided.push(base);
            renames.push(rename);
        }
        let league = decisions.league.as_deref();
        let mut ids = Vec::new();
        let mut taken: BTreeSet<String> = library
            .schemes
            .iter()
            .filter(|scheme| scheme.server() == plan.server)
            .map(|scheme| scheme.name.to_lowercase())
            .collect();
        for action in &plan.schemes {
            let index = scheme_index(action);
            if matches!(action, SchemeAction::Latest { .. }) {
                continue;
            }
            let copy = decisions.scheme_copies.contains(&index);
            match action {
                SchemeAction::Update { .. } | SchemeAction::Foreign { .. } if !copy => {
                    if matches!(action, SchemeAction::Update { blocked: false, .. })
                        && !decisions.scheme_skips.contains(&index)
                    {
                        self.apply_update(
                            library,
                            package,
                            index,
                            &provided,
                            &renames,
                            league,
                            leagues,
                        )?;
                        ids.push(package.manifest.schemes[index].id.clone());
                    }
                    continue;
                }
                _ => {}
            }
            let (id, default, with_content) = {
                let entry = &package.manifest.schemes[index];
                let (default, _) =
                    self.suggest_scheme_name(library, plan.server, &entry.name, &taken);
                match action {
                    SchemeAction::New { .. } => (entry.id.clone(), default, entry.base.is_some()),
                    _ => (
                        Uuid::new_v4().to_string(),
                        self.free_scheme_name(library, plan.server, &entry.name, &taken),
                        entry.base.is_some(),
                    ),
                }
            };
            let name = decisions.names.get(&index).unwrap_or(&default);
            let description = package.manifest.schemes[index].description.clone();
            let mut profile =
                package_profile(package, index, &provided, &renames, league, leagues)?;
            if !with_content {
                self.bind_hint(library, &mut profile);
            }
            let sounds = package.sounds(index)?;
            let scheme = self.prepare_scheme(library, id, name, &description, profile, sounds)?;
            taken.insert(scheme.name.to_lowercase());
            ids.push(scheme.id.clone());
            library.schemes.push(scheme);
        }
        Ok(ids)
    }

    /// Replaces the content of a local scheme with the package's version. The ID, the
    /// automatic refresh setting and the installation stay.
    #[allow(clippy::too_many_arguments)]
    fn apply_update(
        &self,
        library: &mut Library,
        package: &mut Package,
        index: usize,
        provided: &[BaseFilter],
        renames: &[Option<(String, String)>],
        league: Option<&str>,
        leagues: &[String],
    ) -> Result<()> {
        let (id, name, description, with_content) = {
            let entry = &package.manifest.schemes[index];
            (
                entry.id.clone(),
                entry.name.clone(),
                entry.description.clone(),
                entry.base.is_some(),
            )
        };
        let mut profile = package_profile(package, index, provided, renames, league, leagues)?;
        if !with_content {
            self.bind_hint(library, &mut profile);
        }
        let sounds = package.sounds(index)?;
        let retained: Vec<String> = sounds.keys().cloned().collect();
        let mut updated = Store::get(library, &id)?.clone();
        updated.profile = profile;
        self.store_sound_bytes_with_retained(
            &mut updated,
            sounds,
            if retained.is_empty() { None } else { Some(&retained) },
        )?;
        self.check_unique(library, updated.server(), &name, Some(&id))?;
        // A changed name moves the installed filter too. It is the only step that may write early.
        self.set_info(library, &id, &name, &description)?;
        let scheme = Store::get_mut(library, &id)?;
        scheme.profile = updated.profile;
        scheme.sounds = updated.sounds;
        if scheme.installed.is_some() {
            scheme.set_status(
                Some(SchemeStatusKind::Stale),
                i18n::status_scheme_updated_regen(i18n::current_locale()),
            );
        }
        Ok(())
    }

    /// Replaces the stored copy `id` with what `extract` writes, in one step.
    fn store_copy(&self, id: &str, extract: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
        let parent = self.root.join("base-filters");
        let copies = parent.join(IMPORTED);
        fs::create_dir_all(&copies).map_err(|error| error.to_string())?;
        let staging = tempfile::tempdir_in(&parent).map_err(|error| error.to_string())?;
        extract(staging.path())?;
        let target = copies.join(id);
        let previous = if target.exists() {
            let moved = parent.join(format!(".replaced-{}", Uuid::new_v4()));
            fs::rename(&target, &moved)
                .map_err(|error| format!("无法替换已导入的基础过滤器：{error}"))?;
            Some(moved)
        } else {
            None
        };
        if let Err(error) = fs::rename(staging.path(), &target) {
            if let Some(moved) = &previous {
                let _ = fs::rename(moved, &target);
            }
            return Err(format!("无法写入已导入的基础过滤器：{error}"));
        }
        if let Some(moved) = previous {
            let _ = fs::remove_dir_all(moved);
        }
        Ok(())
    }

    /// Overwrites an existing local base filter file (and any relative assets alongside it).
    fn overwrite_local_base(
        &self,
        local_path: &Path,
        entry: &str,
        extract: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<()> {
        let parent = self.root.join("base-filters");
        fs::create_dir_all(&parent).map_err(|error| error.to_string())?;
        let staging = tempfile::tempdir_in(&parent).map_err(|error| error.to_string())?;
        extract(staging.path())?;
        let entry_file = staging.path().join(entry);
        base_filter::read_filter(&entry_file)?;
        let target_dir = local_path
            .parent()
            .ok_or("本地基础过滤器路径无效，无法覆盖")?;
        let entry_bytes = fs::read(&entry_file)
            .map_err(|error| format!("无法读取方案包里的基础过滤器：{error}"))?;
        write_file(local_path, &entry_bytes, true)?;

        let entry_root = entry_file.parent().unwrap_or(staging.path());
        copy_companion_files(entry_root, &entry_file, target_dir)?;
        Ok(())
    }
}

fn copy_companion_files(source_root: &Path, entry_file: &Path, target_root: &Path) -> Result<()> {
    fn walk(
        root: &Path,
        dir: &Path,
        entry_file: &Path,
        target_root: &Path,
    ) -> Result<()> {
        for item in fs::read_dir(dir).map_err(|error| error.to_string())? {
            let item = item.map_err(|error| error.to_string())?;
            let path = item.path();
            let file_type = item.file_type().map_err(|error| error.to_string())?;
            if file_type.is_dir() {
                walk(root, &path, entry_file, target_root)?;
            } else if file_type.is_file() && path != entry_file {
                let Ok(rel) = path.strip_prefix(root) else {
                    continue;
                };
                if !base_filter::safe_relative(rel) {
                    continue;
                }
                let bytes = fs::read(&path).map_err(|error| error.to_string())?;
                write_file(&target_root.join(rel), &bytes, true)?;
            }
        }
        Ok(())
    }
    walk(source_root, source_root, entry_file, target_root)
}

/// Generates a free display name around `name` (preserving a `.filter` suffix if present).
fn free_base_name(name: &str, taken: &mut BTreeSet<String>) -> String {
    let trimmed = name.trim();
    let (stem, ext) = if trimmed.len() > 7 && trimmed[trimmed.len() - 7..].eq_ignore_ascii_case(".filter") {
        (&trimmed[..trimmed.len() - 7], &trimmed[trimmed.len() - 7..])
    } else {
        (trimmed, "")
    };
    let stem: String = stem.chars().take(60).collect();
    let candidate = (1..)
        .map(|number| {
            if number == 1 {
                format!("{stem} 副本{ext}")
            } else {
                format!("{stem} 副本 {number}{ext}")
            }
        })
        .find(|candidate| !taken.contains(&candidate.to_lowercase()))
        .unwrap_or_else(|| format!("{stem} 副本{ext}"));
    taken.insert(candidate.to_lowercase());
    candidate
}

fn validate_base_name(raw: &str, taken: &BTreeSet<String>) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 80 {
        return Err("基础过滤器名称需要 1–80 个字符".into());
    }
    if !valid_windows_name(trimmed) {
        return Err("基础过滤器名称包含不支持的字符".into());
    }
    if taken.contains(&trimmed.to_lowercase()) {
        return Err(format!("已有同名基础过滤器「{trimmed}」，请换一个名称"));
    }
    Ok(trimmed.to_owned())
}

/// The scheme settings without the base filter reference.
fn without_base(mut profile: Value) -> Value {
    if let Some(fields) = profile.as_object_mut() {
        fields.remove("baseFilter");
        fields.remove("baseFilterHint");
    }
    profile
}

/// The profile of a package scheme as it will be stored: validated, bound to the base filter
/// the import chose and moved to the chosen league when its own is missing.
fn package_profile(
    package: &Package,
    index: usize,
    provided: &[BaseFilter],
    renames: &[Option<(String, String)>],
    league: Option<&str>,
    leagues: &[String],
) -> Result<Value> {
    let entry = &package.manifest.schemes[index];
    let mut profile: Value = engine::call("validate", entry.profile.clone())?;
    let moved = import::needs_league_choice(&profile, leagues)?;
    let Some(fields) = profile.as_object_mut() else {
        return Err("方案包里的方案格式无效".into());
    };
    // A package may name a base filter but never a path on this machine.
    fields.remove("baseFilter");
    if let Some(id) = &entry.base {
        let position = package
            .manifest
            .bases
            .iter()
            .position(|base| &base.id == id)
            .ok_or("方案包里的方案引用了不存在的基础过滤器")?;
        fields.insert("baseFilter".into(), json!(provided[position]));
        fields.remove("baseFilterHint");
        if let Some((old_name, new_name)) = &renames[position] {
            if let Some(overlays) = fields.get_mut("overlays").and_then(Value::as_array_mut) {
                for overlay in overlays {
                    if overlay.get("baseName").and_then(Value::as_str) == Some(old_name.as_str()) {
                        overlay["baseName"] = json!(new_name);
                    }
                }
            }
        }
    }
    if moved {
        fields.insert(
            "league".into(),
            json!(league.ok_or("请选择目标服务器上的赛季")?),
        );
    }
    Ok(profile)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base_filter::SubscriptionSource;
    use serde_json::json;

    const PING: &[u8] = b"fixture audio";

    fn leagues() -> Vec<String> {
        vec!["Standard".into()]
    }

    fn ping() -> BTreeMap<String, String> {
        BTreeMap::from([(
            "ping.ogg".into(),
            base64::engine::general_purpose::STANDARD.encode(PING),
        )])
    }

    fn profile(base: Option<&BaseFilter>, rules: Value) -> Value {
        let mut profile = json!({
            "schemaVersion": 3, "server": "international", "league": "Standard",
            "originalLeague": "Standard", "locale": "cn", "rules": rules, "skippedItemIds": []
        });
        if let Some(base) = base {
            profile["baseFilter"] = json!(base);
        }
        profile
    }

    fn rule(id: &str, font: u32) -> Value {
        json!({"id": id, "name": "显示", "enabled": true, "hidden": false,
            "target": {"itemIds": ["divine-orb"]}, "effects": {"font": {"fontSize": font}}})
    }

    fn sounding(id: &str, font: u32) -> Value {
        let mut rule = rule(id, font);
        rule["effects"]["sound"] = json!({"type": "custom", "fileName": "ping.ogg"});
        rule
    }

    /// One installation: its own data directory, game directory, library and registry.
    struct World {
        temp: tempfile::TempDir,
        store: Store,
        library: Library,
        registry: Registry,
        game: PathBuf,
    }

    impl World {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let game = temp.path().join("game");
            let store = Store::new(temp.path().join("local"), game.clone());
            let mut library = store.load().unwrap();
            library.settings.filter_directory = Some(game.clone());
            Self {
                temp,
                store,
                library,
                registry: Registry::default(),
                game,
            }
        }

        /// Writes an international subscription the game would have cached.
        fn subscription(&self, body: &str) -> BaseFilter {
            let directory = self.game.join("OnlineFilters");
            fs::create_dir_all(&directory).unwrap();
            fs::write(
                directory.join("AbCd1234"),
                format!("#Online Item Filter\n#name:Subscribed Example\n{body}"),
            )
            .unwrap();
            base_filter::scan(&self.game)
                .unwrap()
                .into_iter()
                .find(|base| matches!(base, BaseFilter::Subscribed { .. }))
                .unwrap()
        }

        fn add(&mut self, name: &str, profile: Value, sounds: BTreeMap<String, String>) -> String {
            let id = self
                .store
                .add(&mut self.library, name, "", profile, sounds)
                .unwrap();
            self.store.persist(&self.library).unwrap();
            id
        }

        fn export(&mut self, names: &[&str], title: Option<&str>) -> PathBuf {
            let schemes: Vec<&Scheme> = names
                .iter()
                .map(|name| {
                    self.library
                        .schemes
                        .iter()
                        .find(|scheme| scheme.name == *name)
                        .unwrap()
                })
                .collect();
            let planned = self
                .store
                .plan_package(&mut self.registry, &schemes, title.map(str::to_owned))
                .unwrap();
            self.store.save_registry(&self.registry).unwrap();
            let path = self.temp.path().join(format!("{}.zip", names.join("-")));
            self.store.write_package_file(planned, &path, true).unwrap();
            path
        }

        fn plan(&self, path: &Path) -> ImportPlan {
            let package = self.store.open_package(path).unwrap();
            self.store
                .plan_import(&package, &self.library, &self.registry, &leagues())
                .unwrap()
        }

        fn apply(&mut self, path: &Path, decisions: PackageDecisions) -> Vec<String> {
            let mut package = self.store.open_package(path).unwrap();
            let ids = self
                .store
                .import_package(
                    &mut self.library,
                    &mut self.registry,
                    &mut package,
                    &decisions,
                    &leagues(),
                )
                .unwrap();
            self.store.save_registry(&self.registry).unwrap();
            self.store.persist(&self.library).unwrap();
            ids
        }

        fn scheme(&self, id: &str) -> &Scheme {
            Store::get(&self.library, id).unwrap()
        }

        fn named(&self, name: &str) -> Option<&Scheme> {
            self.library
                .schemes
                .iter()
                .find(|scheme| scheme.name == name)
        }

        fn copy_of(&self, id: &str) -> PathBuf {
            self.store
                .root
                .join("base-filters")
                .join(IMPORTED)
                .join(id)
                .join("OnlineFilters")
                .join("AbCd1234")
        }
    }

    fn manifest(path: &Path) -> Manifest {
        Package::open(path).unwrap().manifest
    }

    #[test]
    fn export_registers_filters_once_and_import_adopts_their_ids() {
        let mut sender = World::new();
        let subscribed = sender.subscription("Show\n\tSetFontSize 31\n");
        sender.add(
            "开荒",
            profile(Some(&subscribed), json!([rule("league-start", 36)])),
            BTreeMap::new(),
        );
        sender.add(
            "终局",
            profile(Some(&subscribed), json!([sounding("endgame", 40)])),
            ping(),
        );
        let path = sender.export(&["开荒", "终局"], Some("开荒到终局"));

        let package = manifest(&path);
        assert_eq!(package.title.as_deref(), Some("开荒到终局"));
        let [base] = package.bases.as_slice() else {
            panic!("one filter serves both schemes")
        };
        assert!(base_filter::valid_base_id(&base.id));
        assert_eq!(
            (base.name.as_str(), base.entry.as_str()),
            ("Subscribed Example", "OnlineFilters/AbCd1234")
        );
        assert!(matches!(
            base.origin,
            BaseOrigin::Subscribed {
                source: SubscriptionSource::Online
            }
        ));
        let shared = [Some(base.id.as_str()); 2];
        assert_eq!(
            package
                .schemes
                .iter()
                .map(|scheme| scheme.base.as_deref())
                .collect::<Vec<_>>(),
            shared
        );
        // Rule IDs survive, and the filter travels as a name plus the shared entry.
        assert_eq!(package.schemes[0].profile["rules"][0]["id"], "league-start");
        assert!(package.schemes[0].profile["baseFilter"].is_null());
        assert_eq!(
            package.schemes[0].profile["baseFilterHint"],
            "Subscribed Example"
        );
        assert_eq!(package.schemes[1].sounds["ping.ogg"], digest(PING));
        assert_eq!(sender.registry.filters.len(), 1);
        assert_eq!(sender.registry.filters[0].id, base.id);
        // A second export keeps the identity.
        let again = sender.export(&["开荒", "终局"], None);
        assert_eq!(manifest(&again).bases[0].id, base.id);

        let mut receiver = World::new();
        let plan = receiver.plan(&path);
        assert!(!plan.review);
        assert!(matches!(
            plan.schemes.as_slice(),
            [SchemeAction::New { .. }, SchemeAction::New { .. }]
        ));
        assert!(matches!(plan.bases.as_slice(), [BaseAction::Copy { .. }]));
        let ids = receiver.apply(&path, PackageDecisions::default());
        let imported = receiver.scheme(&ids[1]);
        assert_eq!(imported.name, "终局");
        assert_eq!(imported.profile["rules"][0]["id"], "endgame");
        assert_eq!(imported.profile["baseFilter"]["kind"], "imported");
        assert_eq!(imported.profile["baseFilter"]["id"], base.id);
        assert!(receiver.scheme(&ids[0]).profile["baseFilter"].is_object());
        let [record] = receiver.registry.filters.as_slice() else {
            panic!("the copy is registered")
        };
        assert_eq!(
            (record.id.as_str(), record.name.as_str()),
            (base.id.as_str(), "Subscribed Example")
        );
        assert_eq!(record.content.as_deref(), Some(base.digest().as_str()));
        assert!(receiver.copy_of(&base.id).is_file());
        assert!(receiver.store.missing(imported).is_empty());
        let (text, sounds) = receiver.store.prepare_filter(imported, None).unwrap();
        assert!(text.contains("SetFontSize 40"));
        assert_eq!(sounds.len(), 1);
        // The picker lists the copy under the name it was shared with.
        let listed: Vec<BaseFilter> = receiver
            .store
            .stored_filters()
            .unwrap()
            .into_iter()
            .map(|(base, _)| base)
            .collect();
        assert!(matches!(
            listed.as_slice(),
            [BaseFilter::Imported { name, .. }] if name == "Subscribed Example"
        ));

        // Importing the same package again changes nothing and asks nothing.
        let library = serde_json::to_vec(&receiver.library).unwrap();
        let registry = serde_json::to_vec(&receiver.registry).unwrap();
        let plan = receiver.plan(&path);
        assert!(!plan.review);
        assert!(plan
            .schemes
            .iter()
            .all(|action| matches!(action, SchemeAction::Latest { .. })));
        assert!(matches!(
            plan.bases.as_slice(),
            [BaseAction::Current { .. }]
        ));
        assert!(receiver
            .apply(&path, PackageDecisions::default())
            .is_empty());
        assert_eq!(serde_json::to_vec(&receiver.library).unwrap(), library);
        assert_eq!(serde_json::to_vec(&receiver.registry).unwrap(), registry);
    }

    /// An author with one published scheme, and the package of its first version.
    fn published() -> (World, PathBuf, String) {
        let mut sender = World::new();
        let subscribed = sender.subscription("Show\n\tSetFontSize 31\n");
        let id = sender.add(
            "终局",
            profile(Some(&subscribed), json!([rule("endgame", 40)])),
            BTreeMap::new(),
        );
        let path = sender.export(&["终局"], None);
        (sender, path, id)
    }

    /// The author renames the scheme, changes a rule and the subscription moves on.
    fn revised(sender: &mut World, id: &str) -> PathBuf {
        let subscribed = sender.subscription("Show\n\tSetFontSize 32\n");
        let scheme = Store::get_mut(&mut sender.library, id).unwrap();
        scheme.name = "终局打法".into();
        scheme.profile["baseFilter"] = json!(subscribed);
        scheme.profile["rules"][0]["effects"]["font"]["fontSize"] = json!(45);
        sender.export(&["终局打法"], None)
    }

    /// A receiver that imported the first version, installed it and switched automatic refresh off.
    fn subscriber(path: &Path) -> (World, String, PathBuf) {
        let mut receiver = World::new();
        let imported = receiver.apply(path, PackageDecisions::default())[0].clone();
        let scheme = Store::get_mut(&mut receiver.library, &imported).unwrap();
        scheme.auto_refresh = false;
        receiver.store.install(scheme, None, None).unwrap();
        receiver.store.persist(&receiver.library).unwrap();
        let installed = receiver.game.join("终局.filter");
        assert!(installed.is_file());
        (receiver, imported, installed)
    }

    #[test]
    fn an_updated_package_replaces_schemes_and_copies_by_id() {
        let (mut sender, first, id) = published();
        let (mut receiver, imported, installed) = subscriber(&first);
        assert_eq!(imported, id);
        let second = revised(&mut sender, &id);
        let identity = sender.registry.filters[0].id.clone();

        let plan = receiver.plan(&second);
        assert!(plan.review);
        let SchemeAction::Update {
            name,
            local_name,
            blocked,
            ..
        } = &plan.schemes[0]
        else {
            panic!("the same ID means an update")
        };
        assert_eq!(
            (name.as_str(), local_name.as_str(), *blocked),
            ("终局打法", "终局", false)
        );
        assert!(matches!(
            plan.bases.as_slice(),
            [BaseAction::Conflict { can_overwrite: true, .. }]
        ));

        let mut decisions = PackageDecisions::default();
        decisions.base_decisions.insert(0, BaseDecision::Overwrite);
        let ids = receiver.apply(&second, decisions);
        assert_eq!(ids, [imported.clone()]);
        let scheme = receiver.scheme(&imported);
        assert_eq!(scheme.name, "终局打法");
        assert_eq!(
            scheme.profile["rules"][0]["effects"]["font"]["fontSize"],
            45
        );
        assert!(!scheme.auto_refresh);
        assert_eq!(scheme.status, "方案已更新，请重新生成");
        assert_eq!(
            scheme
                .installed
                .as_ref()
                .map(|installed| installed.name.as_str()),
            Some("终局打法.filter")
        );
        assert!(!installed.exists());
        assert!(receiver.game.join("终局打法.filter").is_file());
        let content = manifest(&second).bases[0].digest();
        assert_eq!(
            receiver.registry.filters[0].content.as_deref(),
            Some(content.as_str())
        );
        assert!(fs::read_to_string(receiver.copy_of(&identity))
            .unwrap()
            .contains("SetFontSize 32"));
    }

    #[test]
    fn a_description_travels_with_the_package_and_a_changed_one_updates() {
        let mut sender = World::new();
        let id = sender.add("开荒", profile(None, json!([])), BTreeMap::new());
        let bare = sender.export(&["开荒"], None);
        assert_eq!(manifest(&bare).schemes[0].description, "");

        sender
            .store
            .set_info(&mut sender.library, &id, "开荒", "开荒期，保留崇高石光柱")
            .unwrap();
        let first = sender.export(&["开荒"], None);
        assert_eq!(
            manifest(&first).schemes[0].description,
            "开荒期，保留崇高石光柱"
        );
        let mut receiver = World::new();
        let imported = receiver.apply(&first, PackageDecisions::default())[0].clone();
        assert_eq!(
            receiver.scheme(&imported).description,
            "开荒期，保留崇高石光柱"
        );
        assert!(matches!(
            receiver.plan(&first).schemes[0],
            SchemeAction::Latest { .. }
        ));

        // The author changes only the description.
        sender
            .store
            .set_info(&mut sender.library, &id, "开荒", "开荒到终局")
            .unwrap();
        let second = sender.export(&["开荒"], None);
        assert!(matches!(
            receiver.plan(&second).schemes[0],
            SchemeAction::Update { blocked: false, .. }
        ));
        let ids = receiver.apply(&second, PackageDecisions::default());
        assert_eq!(ids, vec![imported.clone()]);
        assert_eq!(receiver.scheme(&imported).description, "开荒到终局");
    }

    #[test]
    fn edits_travel_with_the_package_and_keep_their_ids() {
        let mut sender = World::new();
        let id = sender.add("改基础规则", profile(None, json!([])), BTreeMap::new());
        let first = sender.export(&["改基础规则"], None);
        let mut receiver = World::new();
        let imported = receiver.apply(&first, PackageDecisions::default())[0].clone();
        assert_eq!(receiver.scheme(&imported).profile["overlays"], json!([]));

        // The author edits a rule of the base filter.
        let edit = json!([{
            "id": "edit-gold", "baseName": "fixture.filter", "conditions": ["BaseType == \"Gold\""],
            "conditionLines": ["BaseType == \"Gold\"", "StackSize >= 5"], "hidden": true, "enabled": true,
            "effects": {"beam": "None", "font": {"fontSize": 40}}
        }]);
        sender
            .library
            .schemes
            .iter_mut()
            .find(|scheme| scheme.id == id)
            .unwrap()
            .profile["overlays"] = edit.clone();
        let second = sender.export(&["改基础规则"], None);
        assert!(matches!(
            receiver.plan(&second).schemes[0],
            SchemeAction::Update { blocked: false, .. }
        ));
        let ids = receiver.apply(&second, PackageDecisions::default());
        assert_eq!(ids, vec![imported.clone()]);
        // The edit arrives with the ID it was written with.
        assert_eq!(receiver.scheme(&imported).profile["overlays"], edit);
        assert!(matches!(
            receiver.plan(&second).schemes[0],
            SchemeAction::Latest { .. }
        ));
    }

    #[test]
    fn update_decisions_skip_copy_or_keep_the_local_filter() {
        let (mut sender, first, id) = published();
        let second = revised(&mut sender, &id);
        let identity = sender.registry.filters[0].id.clone();
        let content = manifest(&second).bases[0].digest();

        // Skipping keeps the scheme as it is.
        let (mut receiver, imported, _) = subscriber(&first);
        let before = serde_json::to_vec(&receiver.scheme(&imported).profile).unwrap();
        let mut decisions = PackageDecisions::default();
        decisions.scheme_skips.insert(0);
        assert!(receiver.apply(&second, decisions).is_empty());
        assert_eq!(receiver.scheme(&imported).name, "终局");
        assert_eq!(
            serde_json::to_vec(&receiver.scheme(&imported).profile).unwrap(),
            before
        );
        assert_eq!(receiver.library.schemes.len(), 1);

        // A copy keeps the local scheme and adds the package's version next to it.
        let (mut receiver, imported, _) = subscriber(&first);
        let mut decisions = PackageDecisions::default();
        decisions.scheme_copies.insert(0);
        decisions.names.insert(0, "终局（作者新版）".into());
        let ids = receiver.apply(&second, decisions);
        assert_eq!(ids.len(), 1);
        assert_ne!(ids[0], imported);
        assert_eq!(receiver.scheme(&ids[0]).name, "终局（作者新版）");
        assert_eq!(receiver.scheme(&imported).name, "终局");
        assert_eq!(receiver.library.schemes.len(), 2);

        // Keeping the local copy (default `Local` decision) leaves its files alone.
        let (mut receiver, _, _) = subscriber(&first);
        receiver.apply(&second, PackageDecisions::default());
        assert_ne!(
            receiver.registry.filters[0].content.as_deref(),
            Some(content.as_str())
        );
        assert!(fs::read_to_string(receiver.copy_of(&identity))
            .unwrap()
            .contains("SetFontSize 31"));
    }

    #[test]
    fn an_update_yields_to_an_existing_name_or_another_server() {
        let (mut sender, first, id) = published();
        let second = revised(&mut sender, &id);

        // Another local scheme already is called what the package renames this one to.
        let (mut receiver, imported, _) = subscriber(&first);
        let own = receiver.add("终局打法", profile(None, json!([])), BTreeMap::new());
        let plan = receiver.plan(&second);
        assert!(matches!(
            &plan.schemes[0],
            SchemeAction::Update { blocked: true, .. }
        ));
        assert!(receiver
            .apply(&second, PackageDecisions::default())
            .is_empty());
        assert_eq!(receiver.scheme(&imported).name, "终局");
        assert_eq!(receiver.named("终局打法").unwrap().id, own);
        let mut decisions = PackageDecisions::default();
        decisions.scheme_copies.insert(0);
        let copy = receiver.apply(&second, decisions)[0].clone();
        assert_eq!(receiver.scheme(&copy).name, "终局打法 副本");

        // The same ID on the other server is a different scheme to this receiver.
        let (mut receiver, imported, _) = subscriber(&first);
        Store::get_mut(&mut receiver.library, &imported)
            .unwrap()
            .profile["server"] = json!("tencent");
        receiver.store.persist(&receiver.library).unwrap();
        let plan = receiver.plan(&second);
        assert!(matches!(&plan.schemes[0], SchemeAction::Foreign { .. }));
        assert!(receiver
            .apply(&second, PackageDecisions::default())
            .is_empty());
        assert_eq!(receiver.scheme(&imported).name, "终局");
        let mut decisions = PackageDecisions::default();
        decisions.scheme_copies.insert(0);
        let copy = receiver.apply(&second, decisions)[0].clone();
        assert_eq!(receiver.scheme(&copy).name, "终局打法 副本");
        assert_eq!(receiver.scheme(&copy).server(), Server::International);
        assert_eq!(receiver.scheme(&imported).server(), Server::Tencent);
    }

    #[test]
    fn a_local_filter_with_the_same_content_is_used_without_a_copy() {
        let (_sender, first, _) = published();
        let mut receiver = World::new();
        let subscribed = receiver.subscription("Show\n\tSetFontSize 31\n");
        let plan = receiver.plan(&first);
        assert!(!plan.review);
        assert!(matches!(
            &plan.bases[0],
            BaseAction::Same { base, .. } if *base == subscribed
        ));
        let ids = receiver.apply(&first, PackageDecisions::default());
        assert_eq!(
            receiver.scheme(&ids[0]).profile["baseFilter"],
            json!(subscribed)
        );
        assert!(!receiver.copy_of(&manifest(&first).bases[0].id).exists());
        assert_eq!(receiver.registry.filters[0].base, subscribed);
    }

    #[test]
    fn a_same_named_local_filter_is_chosen_once() {
        let (mut sender, first, id) = published();
        let mut receiver = World::new();
        // The receiver's own subscription is at another version.
        let subscribed = receiver.subscription("Show\n\tSetFontSize 30\n");
        let plan = receiver.plan(&first);
        assert!(plan.review);
        assert!(matches!(
            &plan.bases[0],
            BaseAction::Conflict { source, base, can_overwrite: false, suggested_name, .. }
                if source == "国际服订阅" && *base == subscribed && suggested_name == "Subscribed Example 副本"
        ));
        let imported = receiver.apply(&first, PackageDecisions::default())[0].clone();
        assert_eq!(
            receiver.scheme(&imported).profile["baseFilter"],
            json!(subscribed)
        );
        assert_eq!(receiver.registry.filters[0].base, subscribed);

        // The choice is remembered: the package's next version asks nothing.
        let second = revised(&mut sender, &id);
        let plan = receiver.plan(&second);
        // Only the scheme asks to be updated.
        assert!(matches!(&plan.bases[0], BaseAction::Bound { .. }));
        assert_eq!(
            receiver.apply(&second, PackageDecisions::default()),
            [imported.clone()]
        );
        assert_eq!(
            receiver.scheme(&imported).profile["baseFilter"],
            json!(subscribed)
        );

        // Once the subscription is gone, the package's copy takes over.
        fs::remove_file(receiver.game.join("OnlineFilters").join("AbCd1234")).unwrap();
        let plan = receiver.plan(&second);
        assert!(matches!(&plan.bases[0], BaseAction::Copy { .. }));
        receiver.apply(&second, PackageDecisions::default());
        assert_eq!(
            receiver.scheme(&imported).profile["baseFilter"]["kind"],
            "imported"
        );
        assert!(matches!(
            receiver.registry.filters[0].base,
            BaseFilter::Imported { .. }
        ));

        // Renaming stores a separate imported copy beside the subscription; overwriting a subscription is refused.
        let mut receiver = World::new();
        receiver.subscription("Show\n\tSetFontSize 30\n");
        let mut bad = PackageDecisions::default();
        bad.base_decisions.insert(0, BaseDecision::Overwrite);
        let mut package = receiver.store.open_package(&first).unwrap();
        let err = receiver
            .store
            .import_package(
                &mut receiver.library,
                &mut receiver.registry,
                &mut package,
                &bad,
                &leagues(),
            )
            .unwrap_err();
        assert!(err.contains("不能覆盖"), "{err}");

        let mut decisions = PackageDecisions::default();
        decisions.base_decisions.insert(
            0,
            BaseDecision::Rename {
                name: "朋友的订阅底板".into(),
            },
        );
        let imported = receiver.apply(&first, decisions)[0].clone();
        assert_eq!(
            receiver.scheme(&imported).profile["baseFilter"]["kind"],
            "imported"
        );
        assert_eq!(
            receiver.scheme(&imported).profile["baseFilter"]["name"],
            "朋友的订阅底板"
        );
    }

    #[test]
    fn local_base_conflict_supports_local_overwrite_and_rename_with_overlay_update() {
        let mut sender = World::new();
        fs::create_dir_all(&sender.game).unwrap();
        let sender_file = sender.game.join("MyBase.filter");
        fs::write(&sender_file, "Show\n\tBaseType == \"Gold\"\n\tSetFontSize 44\n").unwrap();
        let sender_base = BaseFilter::from_file(&sender_file).unwrap();
        let mut sender_profile = profile(Some(&sender_base), json!([]));
        sender_profile["overlays"] = json!([{
            "id": "edit-gold",
            "baseName": "MyBase.filter",
            "conditions": ["BaseType == \"Gold\""],
            "hidden": true,
            "enabled": true,
            "effects": {}
        }]);
        sender.add("自定义方案", sender_profile, BTreeMap::new());
        let path = sender.export(&["自定义方案"], None);

        // 1. Default `Local` uses receiver's own local file untouched.
        let mut receiver = World::new();
        fs::create_dir_all(&receiver.game).unwrap();
        let local_file = receiver.game.join("MyBase.filter");
        fs::write(&local_file, "Show\n\tBaseType == \"Gold\"\n\tSetFontSize 30\n").unwrap();
        let plan = receiver.plan(&path);
        assert!(plan.review);
        assert!(matches!(
            &plan.bases[0],
            BaseAction::Conflict { source, can_overwrite: true, suggested_name, .. }
                if source == "本地文件" && suggested_name == "MyBase 副本.filter"
        ));
        let imported = receiver.apply(&path, PackageDecisions::default())[0].clone();
        assert_eq!(receiver.scheme(&imported).profile["baseFilter"]["kind"], "local");
        assert!(fs::read_to_string(&local_file).unwrap().contains("SetFontSize 30"));

        // 2. `Overwrite` replaces the receiver's local file content in place.
        let mut receiver = World::new();
        fs::create_dir_all(&receiver.game).unwrap();
        let local_file = receiver.game.join("MyBase.filter");
        fs::write(&local_file, "Show\n\tBaseType == \"Gold\"\n\tSetFontSize 30\n").unwrap();
        let mut decisions = PackageDecisions::default();
        decisions.base_decisions.insert(0, BaseDecision::Overwrite);
        let imported = receiver.apply(&path, decisions)[0].clone();
        assert_eq!(receiver.scheme(&imported).profile["baseFilter"]["kind"], "local");
        assert!(fs::read_to_string(&local_file).unwrap().contains("SetFontSize 44"));

        // 3. `Rename` keeps the receiver's local file untouched and rewrites matching overlay baseName.
        let mut receiver = World::new();
        fs::create_dir_all(&receiver.game).unwrap();
        let local_file = receiver.game.join("MyBase.filter");
        fs::write(&local_file, "Show\n\tBaseType == \"Gold\"\n\tSetFontSize 30\n").unwrap();
        let mut decisions = PackageDecisions::default();
        decisions.base_decisions.insert(
            0,
            BaseDecision::Rename {
                name: "MyBase 副本.filter".into(),
            },
        );
        let imported = receiver.apply(&path, decisions)[0].clone();
        assert!(fs::read_to_string(&local_file).unwrap().contains("SetFontSize 30"));
        assert_eq!(receiver.scheme(&imported).profile["baseFilter"]["kind"], "imported");
        assert_eq!(
            receiver.scheme(&imported).profile["baseFilter"]["name"],
            "MyBase 副本.filter"
        );
        assert_eq!(
            receiver.scheme(&imported).profile["overlays"][0]["baseName"],
            "MyBase 副本.filter"
        );
    }

    #[test]
    fn a_new_scheme_with_a_taken_name_gets_a_free_one() {
        let (_sender, first, id) = published();
        let mut receiver = World::new();
        let own = receiver.add("终局", profile(None, json!([])), BTreeMap::new());
        let plan = receiver.plan(&first);
        assert!(matches!(
            &plan.schemes[0],
            SchemeAction::New { conflict: Some(suggestion), .. } if suggestion == "终局 副本"
        ));
        let imported = receiver.apply(&first, PackageDecisions::default())[0].clone();
        assert_eq!(imported, id);
        assert_eq!(receiver.scheme(&imported).name, "终局 副本");
        assert_ne!(own, imported);

        let mut receiver = World::new();
        receiver.add("终局", profile(None, json!([])), BTreeMap::new());
        let mut decisions = PackageDecisions::default();
        decisions.names.insert(0, "作者的终局".into());
        let imported = receiver.apply(&first, decisions)[0].clone();
        assert_eq!(receiver.scheme(&imported).name, "作者的终局");
    }

    #[test]
    fn a_league_that_no_longer_exists_has_to_be_replaced() {
        let mut sender = World::new();
        let mut outdated = profile(None, json!([]));
        outdated["league"] = json!("Settlers");
        sender.add("过期赛季", outdated, BTreeMap::new());
        let path = sender.export(&["过期赛季"], None);
        let mut receiver = World::new();
        let plan = receiver.plan(&path);
        assert!(plan.review && plan.needs_league);
        let mut package = receiver.store.open_package(&path).unwrap();
        let error = receiver
            .store
            .import_package(
                &mut receiver.library,
                &mut receiver.registry,
                &mut package,
                &PackageDecisions::default(),
                &leagues(),
            )
            .unwrap_err();
        assert!(error.contains("赛季"), "{error}");
        assert!(receiver.library.schemes.is_empty());
        let mut decisions = PackageDecisions::default();
        decisions.league = Some("Standard".into());
        let imported = receiver.apply(&path, decisions)[0].clone();
        assert_eq!(receiver.scheme(&imported).profile["league"], "Standard");
    }

    #[test]
    fn export_refuses_a_scheme_whose_sound_is_missing() {
        let mut sender = World::new();
        sender.add(
            "缺音效",
            profile(None, json!([sounding("ping", 40)])),
            ping(),
        );
        fs::remove_file(sender.store.root.join("sounds").join(digest(PING))).unwrap();
        let error = sender
            .store
            .plan_package(&mut sender.registry, &[&sender.library.schemes[0]], None)
            .unwrap_err();
        assert!(error.contains("缺少自定义音效"), "{error}");
    }

    #[test]
    fn local_filters_carry_their_imports_and_sounds() {
        let mut sender = World::new();
        let filters = sender.temp.path().join("filters");
        for directory in ["parts", "audio"] {
            fs::create_dir_all(filters.join(directory)).unwrap();
        }
        fs::write(
            filters.join("Custom.filter"),
            "Import \"parts/tiers.filter\"\nShow\n\tCustomAlertSound \"audio/trade.mp3\"\n",
        )
        .unwrap();
        fs::write(
            filters.join("parts/tiers.filter"),
            "Hide\n\tSetFontSize 20\n",
        )
        .unwrap();
        fs::write(filters.join("audio/trade.mp3"), b"trade sound").unwrap();
        let base = BaseFilter::from_file(&filters.join("Custom.filter")).unwrap();
        sender.add("自定义", profile(Some(&base), json!([])), BTreeMap::new());
        let path = sender.export(&["自定义"], None);
        let files = manifest(&path);
        let paths: Vec<&str> = files.bases[0]
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        assert_eq!(
            paths,
            ["Custom.filter", "audio/trade.mp3", "parts/tiers.filter"]
        );

        let mut receiver = World::new();
        receiver.apply(&path, PackageDecisions::default());
        let scheme = &receiver.library.schemes[0];
        assert_eq!(scheme.profile["baseFilter"]["kind"], "imported");
        let (text, sounds) = receiver.store.prepare_filter(scheme, None).unwrap();
        assert!(text.contains("SetFontSize 20"));
        assert_eq!(sounds.len(), 1);
    }

    #[test]
    fn downloaded_filters_keep_their_identity_across_versions() {
        let mut sender = World::new();
        let cache = sender.store.root.join("base-filters").join("neversink");
        let download = |version: &str| {
            let root = cache.join(version);
            fs::create_dir_all(&root).unwrap();
            fs::write(root.join("Strict.filter"), format!("Show\n# {version}\n")).unwrap();
            fs::write(root.join("entries.json"), "[\"Strict.filter\"]").unwrap();
            BaseFilter::Downloaded {
                source: "neversink".into(),
                version: version.into(),
                entry: "Strict.filter".into(),
                name: "Strict.filter".into(),
            }
        };
        let id = sender.add(
            "下载",
            profile(Some(&download("0.1.0")), json!([])),
            BTreeMap::new(),
        );
        let path = sender.export(&["下载"], None);
        let identity = manifest(&path).bases[0].id.clone();
        assert!(matches!(
            manifest(&path).bases[0].origin,
            BaseOrigin::Downloaded { ref source, ref version } if source == "neversink" && version == "0.1.0"
        ));

        // The tray moved the scheme to a newer version of the same download.
        Store::get_mut(&mut sender.library, &id).unwrap().profile["baseFilter"] =
            json!(download("0.2.0"));
        let path = sender.export(&["下载"], None);
        assert_eq!(manifest(&path).bases[0].id, identity);
        assert_eq!(sender.registry.filters.len(), 1);

        // 1. A receiver who already downloaded another version uses their local downloaded filter with no prompt.
        let mut receiver = World::new();
        let cached_root = receiver
            .store
            .root
            .join("base-filters")
            .join("neversink")
            .join("0.3.0");
        fs::create_dir_all(&cached_root).unwrap();
        fs::write(cached_root.join("Strict.filter"), "Show\n# 0.3.0\n").unwrap();
        fs::write(cached_root.join("entries.json"), "[\"Strict.filter\"]").unwrap();
        let plan = receiver.plan(&path);
        assert!(!plan.review);
        assert!(matches!(
            &plan.bases[0],
            BaseAction::Same { source, .. } if source == "NeverSink · 0.3.0"
        ));
        receiver.apply(&path, PackageDecisions::default());
        assert_eq!(
            receiver.library.schemes[0].profile["baseFilter"]["kind"],
            "downloaded"
        );
        assert_eq!(
            receiver.library.schemes[0].profile["baseFilter"]["version"],
            "0.3.0"
        );

        // 2. A receiver with no local download seeds the package filter directly into the download directory
        //    and binds it as `BaseFilter::Downloaded` for immediate use and subsequent automatic updates.
        let mut fresh = World::new();
        let plan = fresh.plan(&path);
        assert!(!plan.review);
        assert!(matches!(
            &plan.bases[0],
            BaseAction::SeedDownload { source, version, .. } if source == "neversink" && version == "0.2.0"
        ));
        fresh.apply(&path, PackageDecisions::default());
        let scheme = &fresh.library.schemes[0];
        assert!(matches!(
            Store::downloaded_base(scheme),
            Some(BaseFilter::Downloaded { source, version, entry, .. })
                if source == "neversink" && version == "0.2.0" && entry == "Strict.filter"
        ));
        let (text, _) = fresh.store.prepare_filter(scheme, None).unwrap();
        assert!(text.contains("# 0.2.0"));
        assert!(fresh
            .store
            .root
            .join("base-filters")
            .join("neversink")
            .join("0.2.0")
            .join(".partial")
            .is_file());
    }

    #[test]
    #[ignore = "reads an installed library; set POE2_PACKAGE_TEST_LIBRARY to its library.json"]
    fn installed_scheme_exports_and_reimports_as_a_package() {
        let Ok(installed) = std::env::var("POE2_PACKAGE_TEST_LIBRARY") else {
            return;
        };
        let name = std::env::var("POE2_PACKAGE_TEST_SCHEME")
            .unwrap_or_else(|_| "终极打宝-自动更新物价".into());
        let temp = tempfile::tempdir().unwrap();
        let sender = Store::new(temp.path().join("sender"), temp.path().join("game"));
        // A copy of the library keeps the installation itself untouched.
        fs::create_dir_all(&sender.root).unwrap();
        fs::copy(&installed, sender.root.join("library.json")).unwrap();
        let library = sender.load().unwrap();
        let scheme = library
            .schemes
            .iter()
            .find(|scheme| scheme.name == name)
            .unwrap();
        let mut registry = sender.registry().unwrap();
        let started = std::time::Instant::now();
        let planned = sender
            .plan_package(&mut registry, std::slice::from_ref(&scheme), None)
            .unwrap();
        let path = temp.path().join("package.zip");
        sender.write_package_file(planned, &path, true).unwrap();
        let elapsed = started.elapsed();
        let package = Package::open(&path).unwrap();
        let files: Vec<_> = package
            .manifest
            .bases
            .iter()
            .map(|base| base.files.len())
            .collect();
        println!(
            "{name}: {} bytes, {elapsed:?}, filter files {files:?}",
            fs::metadata(&path).unwrap().len()
        );

        let receiver = Store::new(temp.path().join("receiver"), temp.path().join("game"));
        let mut received = receiver.load().unwrap();
        let mut registry = receiver.registry().unwrap();
        let leagues = ["Forbidden Rites".to_owned()];
        let plan = receiver
            .plan_import(&package, &received, &registry, &leagues)
            .unwrap();
        assert!(!plan.review);
        let mut package = Package::open(&path).unwrap();
        let ids = receiver
            .import_package(
                &mut received,
                &mut registry,
                &mut package,
                &PackageDecisions::default(),
                &leagues,
            )
            .unwrap();
        let imported = Store::get(&received, &ids[0]).unwrap();
        assert!(receiver.missing(imported).is_empty());
        assert_eq!(
            imported.profile["rules"].as_array().unwrap().len(),
            scheme.profile["rules"].as_array().unwrap().len()
        );
        let base = serde_json::from_value(imported.profile["baseFilter"].clone()).unwrap();
        let styles = receiver.base_styles(base).unwrap();
        assert!(!styles["styles"].as_object().unwrap().is_empty());
    }

    #[test]
    fn plans_and_decisions_match_the_dialogs_on_the_wire() {
        let (mut sender, first, id) = published();
        let (receiver, _, _) = subscriber(&first);
        let second = revised(&mut sender, &id);
        let wire = serde_json::to_value(receiver.plan(&second)).unwrap();
        assert_eq!(wire["schemes"][0]["state"], "update");
        assert_eq!(wire["schemes"][0]["localName"], "终局");
        assert_eq!(wire["schemes"][0]["blocked"], false);
        assert_eq!(wire["bases"][0]["state"], "conflict");
        assert_eq!(wire["bases"][0]["canOverwrite"], true);
        assert_eq!(wire["bases"][0]["suggestedName"], "Subscribed Example 副本");
        assert_eq!(wire["needsLeague"], false);
        assert_eq!(wire["needs_league"], Value::Null);
        assert_eq!(wire["server"], "international");

        let decisions: PackageDecisions = serde_json::from_value(json!({
            "league": "Standard",
            "names": {"1": "另起的名称"},
            "schemeSkips": [3],
            "schemeCopies": [5],
            "baseDecisions": {
                "0": { "mode": "overwrite" },
                "1": { "mode": "rename", "name": "底板 副本" }
            }
        }))
        .unwrap();
        assert_eq!(decisions.league.as_deref(), Some("Standard"));
        assert_eq!(decisions.names[&1], "另起的名称");
        assert_eq!(decisions.scheme_skips.into_iter().collect::<Vec<_>>(), [3]);
        assert_eq!(decisions.scheme_copies.into_iter().collect::<Vec<_>>(), [5]);
        assert_eq!(decisions.base_decisions[&0], BaseDecision::Overwrite);
        assert_eq!(
            decisions.base_decisions[&1],
            BaseDecision::Rename {
                name: "底板 副本".into()
            }
        );
        // A key the dialogs never send is a programming error, not something to ignore.
        assert!(serde_json::from_value::<PackageDecisions>(json!({"schemeSkip": [0]})).is_err());
    }

    #[test]
    fn historical_game_version_stays_isolated_in_mixed_package_and_share_code_resolves_downloads() {
        let mut sender = World::new();
        let legacy_profile = json!({
            "schemaVersion": 2,
            "gameVersion": "0.5.5",
            "server": "international",
            "league": "Forbidden Rites",
            "strictness": 2,
            "style": "default",
            "locale": "cn",
            "rules": [{
                "id": "legacy-rune",
                "name": "0.5.5 符文",
                "enabled": true,
                "hidden": false,
                "target": { "itemIds": ["rune-of-acrobatics"] },
                "effects": { "font": { "fontSize": 40 } }
            }],
            "skippedItemIds": []
        });
        let current_profile = json!({
            "schemaVersion": 3,
            "gameVersion": "1.0.0",
            "server": "international",
            "league": "Conquerors of Wraeclast",
            "strictness": 2,
            "style": "default",
            "locale": "cn",
            "rules": [rule("current-rule", 42)],
            "skippedItemIds": []
        });
        sender.add("历史方案", legacy_profile, BTreeMap::new());
        sender.add("新赛季方案", current_profile, BTreeMap::new());
        let path = sender.export(&["历史方案", "新赛季方案"], None);

        // Current server only lists 1.0.0 leagues; 0.5.5 scheme stays on 0.5.5 without migration.
        let mut receiver = World::new();
        let active_leagues = vec!["Conquerors of Wraeclast".into(), "Standard".into()];
        let opened = receiver.store.open_package(&path).unwrap();
        let plan = receiver
            .store
            .plan_import(&opened, &receiver.library, &receiver.registry, &active_leagues)
            .unwrap();
        assert!(!plan.needs_league);
        assert!(!plan.review);
        let mut opened = receiver.store.open_package(&path).unwrap();
        let ids = receiver
            .store
            .import_package(
                &mut receiver.library,
                &mut receiver.registry,
                &mut opened,
                &PackageDecisions::default(),
                &active_leagues,
            )
            .unwrap();
        assert_eq!(ids.len(), 2);
        let legacy = receiver.scheme(&ids[0]);
        assert_eq!(legacy.profile["gameVersion"], "0.5.5");
        assert_eq!(legacy.profile["league"], "Forbidden Rites");
        let (legacy_text, _) = receiver.store.prepare_filter(legacy, None).unwrap();
        assert!(legacy_text.contains("SetFontSize 40"));
        let current = receiver.scheme(&ids[1]);
        assert_eq!(current.profile["gameVersion"], "1.0.0");
        assert_eq!(current.profile["league"], "Conquerors of Wraeclast");

        // Share code hint resolution finds locally downloaded NeverSink filters automatically.
        let dl_dir = receiver
            .store
            .root
            .join("base-filters")
            .join("neversink")
            .join("1.0.0a");
        fs::create_dir_all(&dl_dir).unwrap();
        fs::write(dl_dir.join("Strict.filter"), "Show\n\tSetFontSize 35\n").unwrap();
        fs::write(dl_dir.join("entries.json"), "[\"Strict.filter\"]").unwrap();
        let resolved = receiver
            .store
            .resolve_hint(&receiver.library, "Strict.filter")
            .unwrap();
        assert!(matches!(
            resolved,
            BaseFilter::Downloaded { ref source, ref version, .. }
                if source == "neversink" && version == "1.0.0a"
        ));
    }

    #[test]
    #[ignore = "imports a real package zip; set POE2_PACKAGE_TEST_ZIP to its path"]
    fn imports_external_package_fixture() {
        let Ok(zip_path) = std::env::var("POE2_PACKAGE_TEST_ZIP") else {
            return;
        };
        let mut receiver = World::new();
        let active_leagues = vec!["Conquerors of Wraeclast".into(), "Standard".into()];
        let opened = receiver.store.open_package(Path::new(&zip_path)).unwrap();
        let plan = receiver
            .store
            .plan_import(&opened, &receiver.library, &receiver.registry, &active_leagues)
            .unwrap();
        assert!(!plan.needs_league, "historical 0.5.5 league must not request migration");
        assert!(!plan.review, "clean fresh import should not require review");
        let mut opened = receiver.store.open_package(Path::new(&zip_path)).unwrap();
        let ids = receiver
            .store
            .import_package(
                &mut receiver.library,
                &mut receiver.registry,
                &mut opened,
                &PackageDecisions::default(),
                &active_leagues,
            )
            .unwrap();
        assert_eq!(ids.len(), opened.manifest.schemes.len());
        for id in &ids {
            let scheme = receiver.scheme(id);
            let gv = scheme.profile["gameVersion"].as_str().unwrap();
            assert!(gv == "0.5.5" || gv == "1.0.0", "unexpected gameVersion {gv}");
            assert!(Store::downloaded_base(scheme).is_some(), "expected Downloaded base for {}", scheme.name);
            let snapshot = json!({
                "server": "international",
                "league": scheme.league(),
                "capturedAt": "2026-12-13T00:00:00.000Z",
                "expiresAt": "2099-01-01T00:00:00.000Z",
                "source": "fixture",
                "rates": { "divineToChaos": 10.0, "divineToExalted": 100.0, "capturedAt": "2026-12-13T00:00:00.000Z", "source": "fixture" },
                "prices": {
                    "exalted-orb": { "itemId": "exalted-orb", "amount": 1.0, "currency": "exalted", "confidence": 1.0, "capturedAt": "2026-12-13T00:00:00.000Z", "source": "fixture" },
                    "chaos-orb": { "itemId": "chaos-orb", "amount": 10.0, "currency": "exalted", "confidence": 1.0, "capturedAt": "2026-12-13T00:00:00.000Z", "source": "fixture" },
                    "orb-of-annulment": { "itemId": "orb-of-annulment", "amount": 30.0, "currency": "exalted", "confidence": 1.0, "capturedAt": "2026-12-13T00:00:00.000Z", "source": "fixture" },
                    "divine-orb": { "itemId": "divine-orb", "amount": 100.0, "currency": "exalted", "confidence": 1.0, "capturedAt": "2026-12-13T00:00:00.000Z", "source": "fixture" }
                }
            });
            let preview = receiver.store.preview(scheme.profile.clone(), Some(snapshot)).unwrap();
            let text = preview["filterFile"].as_str().unwrap();
            assert!(!text.is_empty(), "generated empty filter for {}", scheme.name);
            println!("  OK: {} | gameVersion={gv} | league={} | {} bytes", scheme.name, scheme.league(), text.len());
        }
        println!("Successfully imported {} schemes from {zip_path}", ids.len());
    }
}
