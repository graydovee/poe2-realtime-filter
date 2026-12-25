//! The positional bodies of the POE2F2 frame: metadata records, then the item lists. Format 2
//! comes in revisions 1, 2 and 3, whose records are frozen. Format 3 writes records that
//! carry their length, so that later fields can be added without a new format or revision.
//! Keep the released layouts readable.

pub(crate) mod items;
mod metadata;
pub(crate) mod wire;

use super::{BodyCodec, BodyVersion, Unpacked};
use crate::{
    engine::Result,
    share_code::{Share, MAX_JSON},
};
use items::{catalog_by_version, catalog_for_share, read_list, write_list, Catalog};
#[cfg(any(test, feature = "test-helpers"))]
use items::catalog;
use metadata::Layout;
pub(super) use metadata::Packed;
use serde_json::{Map, Value};
use std::collections::HashMap;
use wire::{invalid, put_uint, Reader};

/// Latest item catalog version supported by this client.
#[cfg(any(test, feature = "test-helpers"))]
pub(super) fn catalog_version() -> Result<u32> {
    Ok(catalog()?.version)
}

/// Item catalog version corresponding to the scheme's league.
pub(super) fn catalog_version_for(share: &Share) -> Result<u32> {
    Ok(catalog_for_share(share)?.version)
}

/// Rejects a code that was written against an unsupported item catalog.
pub(super) fn check_catalog_version(written: Option<u32>) -> Result<()> {
    catalog_by_version(written).map(|_| ())
}

pub(super) const CODEC: BodyCodec = BodyCodec {
    version: BodyVersion {
        format: 2,
        revision: 1,
    },
    pack,
    unpack,
};
pub(super) const DESCRIBED_CODEC: BodyCodec = BodyCodec {
    version: BodyVersion {
        format: 2,
        revision: 2,
    },
    pack: pack_described,
    unpack: unpack_described,
};
pub(super) const EDITED_CODEC: BodyCodec = BodyCodec {
    version: BodyVersion {
        format: 2,
        revision: 3,
    },
    pack: pack_edited,
    unpack: unpack_edited,
};
pub(super) const EXTENSIBLE_CODEC: BodyCodec = BodyCodec {
    version: BodyVersion {
        format: 3,
        revision: 1,
    },
    pack: pack_extensible,
    unpack: unpack_extensible,
};
const MAX_RULES: usize = 100;
const MAX_SELECTED: usize = 2000;
const MAX_SKIPPED: usize = 5000;

fn pack(share: &Share) -> Result<Vec<u8>> {
    metadata::carried(pack_with(share, catalog_for_share(share)?, Layout::Plain)?)
}

fn unpack(bytes: &[u8], written: Option<u32>) -> Result<Unpacked> {
    Ok(Unpacked {
        share: unpack_with(bytes, catalog_by_version(written)?, Layout::Plain)?,
        ignored: 0,
    })
}

fn pack_described(share: &Share) -> Result<Vec<u8>> {
    metadata::carried(pack_with(share, catalog_for_share(share)?, Layout::Described)?)
}

fn unpack_described(bytes: &[u8], written: Option<u32>) -> Result<Unpacked> {
    Ok(Unpacked {
        share: unpack_with(bytes, catalog_by_version(written)?, Layout::Described)?,
        ignored: 0,
    })
}

fn pack_edited(share: &Share) -> Result<Vec<u8>> {
    metadata::carried(pack_with(share, catalog_for_share(share)?, Layout::Edits)?)
}

fn unpack_edited(bytes: &[u8], written: Option<u32>) -> Result<Unpacked> {
    Ok(Unpacked {
        share: unpack_with(bytes, catalog_by_version(written)?, Layout::Edits)?,
        ignored: 0,
    })
}

fn pack_extensible(share: &Share) -> Result<Vec<u8>> {
    metadata::carried(pack_extensible_with(share, catalog_for_share(share)?)?)
}

fn unpack_extensible(bytes: &[u8], written: Option<u32>) -> Result<Unpacked> {
    let (share, ignored) = unpack_extensible_with(bytes, catalog_by_version(written)?)?;
    Ok(Unpacked { share, ignored })
}

/// The oldest revision that carries the scheme, with its body. `Unsupported` names a
/// field that only format 3 writes.
pub(super) fn pack_oldest(share: &Share) -> Result<(BodyVersion, Packed)> {
    let layout = oldest_layout(share);
    let catalog = catalog_for_share(share)?;
    Ok((
        BodyVersion {
            format: 2,
            revision: match layout {
                Layout::Plain => 1,
                Layout::Described => 2,
                Layout::Edits => 3,
            },
        },
        pack_with(share, catalog, layout)?,
    ))
}

/// Only a scheme with edits of base filter rules, or with their switch written off, needs
/// revision 3; every other scheme stays on revision 2.
fn oldest_layout(share: &Share) -> Layout {
    let edits = share
        .profile
        .get("overlays")
        .and_then(Value::as_array)
        .is_some_and(|edits| !edits.is_empty());
    let switched_off = share.profile.get("editsEnabled") == Some(&Value::Bool(false));
    if edits || switched_off {
        Layout::Edits
    } else {
        Layout::Described
    }
}

/// A stored profile can carry null for empty font and sound settings.
fn drop_empty_effects(fields: &mut Map<String, Value>) {
    if let Some(effects) = fields.get_mut("effects").and_then(Value::as_object_mut) {
        for key in ["font", "sound"] {
            if effects.get(key).is_some_and(Value::is_null) {
                effects.remove(key);
            }
        }
    }
}

/// The scheme as the metadata carries it, without rule and edit IDs and without item
/// lists, together with the bytes of those lists.
fn prepare(share: &Share, catalog: &Catalog, edits: bool) -> Result<(Share, Vec<u8>)> {
    let mut metadata = share.clone();
    // `gameVersion` travels in the POE2F2 frame header via `catalog` (`1` -> 0.5.5, `2` -> 1.0.0).
    metadata
        .profile
        .as_object_mut()
        .ok_or_else(invalid)?
        .remove("gameVersion");
    for rule in rules_mut(&mut metadata.profile)? {
        let fields = rule.as_object_mut().ok_or_else(invalid)?;
        fields.remove("id");
        fields.remove("followBaseline");
        if fields.get("continue") == Some(&Value::Bool(false)) {
            fields.remove("continue");
        }
        if fields.contains_key("baselineEffectItemId") {
            fields.remove("effects");
            fields.remove("effectPresetId");
        } else {
            drop_empty_effects(fields);
        }
    }
    if edits {
        // Edits get their IDs on import, like rules.
        if let Some(edits) = metadata.profile.get_mut("overlays").and_then(Value::as_array_mut) {
            for edit in edits {
                let fields = edit.as_object_mut().ok_or_else(invalid)?;
                fields.remove("id");
                drop_empty_effects(fields);
            }
        }
    }
    let mut lists = Vec::new();
    let mut prior = HashMap::new();
    visit_lists(&mut metadata.profile, |object, key, cap, index| {
        let items = object.remove(key).ok_or_else(invalid)?;
        let items = items
            .as_array()
            .filter(|items| items.len() <= cap)
            .ok_or_else(invalid)?;
        let mut slots = Vec::with_capacity(items.len());
        for item in items {
            let id = item.as_str().ok_or_else(invalid)?;
            slots.push(catalog.address(id)?);
        }
        slots.sort_unstable();
        slots.dedup();
        write_list(&mut lists, slots, &mut prior, index, catalog)?;
        Ok(())
    })?;
    Ok((metadata, lists))
}

fn pack_with(share: &Share, catalog: &Catalog, layout: Layout) -> Result<Packed> {
    let (metadata, lists) = prepare(share, catalog, layout == Layout::Edits)?;
    let metadata = match metadata::pack_frozen(metadata, MAX_RULES, layout)? {
        Packed::Bytes(bytes) => bytes,
        packed => return Ok(packed),
    };
    if metadata.len() + lists.len() > MAX_JSON {
        return Err(invalid());
    }
    let mut out = Vec::new();
    put_uint(&mut out, metadata.len());
    out.extend(metadata);
    out.extend(lists);
    if out.len() > MAX_JSON {
        return Err(invalid());
    }
    Ok(Packed::Bytes(out))
}

fn unpack_with(bytes: &[u8], catalog: &Catalog, layout: Layout) -> Result<Share> {
    if bytes.len() > MAX_JSON {
        return Err(invalid());
    }
    let mut reader = Reader(bytes);
    let mut share = metadata::unpack(reader.segment()?, MAX_RULES, layout)?;
    check_unbound_effects(&share)?;
    read_lists(&mut share, reader.0, catalog)?;
    if !catalog.game_version.is_empty() {
        share
            .profile
            .as_object_mut()
            .ok_or_else(invalid)?
            .insert("gameVersion".into(), Value::String(catalog.game_version.clone()));
    }
    Ok(share)
}

fn pack_extensible_with(share: &Share, catalog: &Catalog) -> Result<Packed> {
    let (metadata, lists) = prepare(share, catalog, true)?;
    let body = metadata::pack_extensible(metadata, MAX_RULES, &lists)?;
    if matches!(&body, Packed::Bytes(bytes) if bytes.len() > MAX_JSON) {
        return Err(invalid());
    }
    Ok(body)
}

/// Returns the scheme and the number of records with fields this client does not know.
fn unpack_extensible_with(bytes: &[u8], catalog: &Catalog) -> Result<(Share, usize)> {
    if bytes.len() > MAX_JSON {
        return Err(invalid());
    }
    let mut ignored = 0;
    let (mut share, lists) = metadata::unpack_extensible(bytes, MAX_RULES, &mut ignored)?;
    check_unbound_effects(&share)?;
    read_lists(&mut share, lists, catalog)?;
    if !catalog.game_version.is_empty() {
        share
            .profile
            .as_object_mut()
            .ok_or_else(invalid)?
            .insert("gameVersion".into(), Value::String(catalog.game_version.clone()));
    }
    Ok((share, ignored))
}

/// A rule either follows the effects of a baseline item or carries its own.
fn check_unbound_effects(share: &Share) -> Result<()> {
    let rules = share
        .profile
        .get("rules")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?;
    for rule in rules {
        let fields = rule.as_object().ok_or_else(invalid)?;
        if fields.contains_key("baselineEffectItemId")
            && (fields.contains_key("effects") || fields.contains_key("effectPresetId"))
        {
            return Err(invalid());
        }
    }
    Ok(())
}

/// Expands the item lists after the metadata into the skip list and each rule's items.
fn read_lists(share: &mut Share, lists: &[u8], catalog: &Catalog) -> Result<()> {
    let mut reader = Reader(lists);
    let mut prior = Vec::new();
    let mut remaining = MAX_JSON;
    visit_lists(&mut share.profile, |object, key, cap, _| {
        if object.contains_key(key) {
            return Err(invalid());
        }
        let ids = read_list(&mut reader, catalog, &prior, cap)?;
        // Bound allocations even if every rule references the same small wire block.
        // The frame also checks the full serialized size, including metadata and escaping.
        let text_bytes = ids.iter().map(|id| id.len() + 2).sum::<usize>();
        remaining = remaining.checked_sub(text_bytes).ok_or_else(invalid)?;
        let items = ids
            .iter()
            .map(|id| Value::String((*id).to_owned()))
            .collect();
        object.insert(key.into(), Value::Array(items));
        prior.push(ids);
        Ok(())
    })?;
    reader.finish()
}

fn rules_mut(profile: &mut Value) -> Result<&mut Vec<Value>> {
    profile
        .get_mut("rules")
        .and_then(Value::as_array_mut)
        .filter(|rules| rules.len() <= MAX_RULES)
        .ok_or_else(invalid)
}

fn visit_lists(
    profile: &mut Value,
    mut visit: impl FnMut(&mut Map<String, Value>, &str, usize, usize) -> Result<()>,
) -> Result<()> {
    visit(
        profile.as_object_mut().ok_or_else(invalid)?,
        "skippedItemIds",
        MAX_SKIPPED,
        0,
    )?;
    for (index, rule) in rules_mut(profile)?.iter_mut().enumerate() {
        let target = rule
            .get_mut("target")
            .and_then(Value::as_object_mut)
            .ok_or_else(invalid)?;
        visit(target, "itemIds", MAX_SELECTED, index + 1)?;
    }
    Ok(())
}

#[cfg(any(test, feature = "test-helpers"))]
pub(super) fn section_sizes(bytes: &[u8]) -> Result<(usize, usize)> {
    let mut reader = Reader(bytes);
    let metadata = reader.segment()?.len();
    Ok((metadata, reader.0.len()))
}
