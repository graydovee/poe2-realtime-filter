//! Positional scheme and rule fields. The format and revision in the frame select this
//! schema. A record is a presence mask followed by the present values in declaration order.

mod schema;

use super::wire::{invalid, put_u64, put_uint, Reader};
use crate::engine::Result;
use crate::share_code::Share;
use serde_json::{Map, Number, Value};

/// What the metadata record carries beyond the scheme settings. Revision 2 writes the
/// description after the name, revision 3 also writes the edits of base filter rules after
/// the rules.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Layout {
    Plain,
    Described,
    Edits,
}

/// How a record is framed. Revisions 1 to 3 write a one-byte mask and the values inline.
/// Format 3 prefixes a record with its length and writes the mask as a varint, so a reader
/// leaves out the fields it does not know.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Encoding {
    Frozen,
    Extensible,
}

#[derive(Clone, Copy)]
enum Kind {
    Bool,
    UInt,
    Number,
    Text,
    Choice(&'static [&'static str]),
    Object(&'static [Field]),
    Array { item: &'static Kind, max: usize },
    Sound,
    BuiltinSound,
}

/// A field of a record. `added` marks one that format 3 writes and earlier revisions do
/// not carry.
#[derive(Clone, Copy)]
pub(super) struct Field {
    name: &'static str,
    kind: Kind,
    added: bool,
}

const fn field(name: &'static str, kind: Kind) -> Field {
    Field {
        name,
        kind,
        added: false,
    }
}

/// A field appended after the released ones of its table. Format 3 writes it; a reader of
/// an older build leaves it out.
#[allow(dead_code)]
const fn added(name: &'static str, kind: Kind) -> Field {
    Field {
        name,
        kind,
        added: true,
    }
}

/// A packed body, or the first scheme field the layout does not carry.
#[derive(Debug, PartialEq, Eq)]
pub(in crate::share_code::v2) enum Packed {
    Bytes(Vec<u8>),
    Unsupported(String),
}

const UNSUPPORTED_FIELD: &str = "当前分享码格式不支持方案字段";

/// A choice index or sound type outside the schema. Only a later client writes one.
const NEWER_CLIENT: &str = "分享码来自更新版本的客户端，请升级客户端";

/// The bytes of a packed body. A field the layout does not carry becomes the error the
/// caller reports.
pub(super) fn carried(packed: Packed) -> Result<Vec<u8>> {
    match packed {
        Packed::Bytes(bytes) => Ok(bytes),
        Packed::Unsupported(key) => Err(format!("{UNSUPPORTED_FIELD}「{key}」")),
    }
}

impl Encoding {
    /// The fields this encoding reads and writes.
    fn known(self, fields: &[Field]) -> usize {
        match self {
            Self::Frozen => fields.iter().take_while(|field| !field.added).count(),
            Self::Extensible => fields.len(),
        }
    }

    fn unknown_value(self) -> String {
        match self {
            Self::Frozen => invalid(),
            Self::Extensible => NEWER_CLIENT.into(),
        }
    }
}

/// A write that met a field outside the layout reports that field, whatever else it
/// reached.
fn checked(unsupported: Option<String>, written: Result<Vec<u8>>) -> Result<Packed> {
    match unsupported {
        Some(key) => Ok(Packed::Unsupported(key)),
        None => written.map(Packed::Bytes),
    }
}

/// The frozen metadata as a caller sees it: a field outside the layout is an error.
#[cfg(test)]
pub(super) fn pack(share: Share, max_rules: usize, layout: Layout) -> Result<Vec<u8>> {
    carried(pack_frozen(share, max_rules, layout)?)
}

/// The frozen metadata. `Unsupported` names the first field the layout does not carry, so
/// that the caller can write the scheme in format 3 instead.
pub(super) fn pack_frozen(share: Share, max_rules: usize, layout: Layout) -> Result<Packed> {
    let mut unsupported = None;
    let bytes = pack_frozen_inner(share, max_rules, layout, &mut unsupported);
    checked(unsupported, bytes)
}

fn pack_frozen_inner(
    mut share: Share,
    max_rules: usize,
    layout: Layout,
    unsupported: &mut Option<String>,
) -> Result<Vec<u8>> {
    let profile = share.profile.as_object_mut().ok_or_else(invalid)?;
    let Some(Value::Array(rules)) = profile.remove("rules") else {
        return Err(invalid());
    };
    // The edits and their switch leave the profile object. Only revision 3 writes them, as its
    // own section: the switch first, then the count and the records.
    let overlays = profile
        .remove("overlays")
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let edits = if layout == Layout::Edits {
        Some(overlays.as_array().cloned().ok_or_else(invalid)?)
    } else {
        None
    };
    let edits_enabled = match profile.remove("editsEnabled") {
        None | Some(Value::Bool(true)) => true,
        Some(Value::Bool(false)) => false,
        Some(_) => return Err(invalid()),
    };
    check_limit(rules.len(), max_rules)?;
    let mut out = Vec::new();
    write_text(&mut out, &share.name);
    if layout != Layout::Plain {
        write_text(&mut out, &share.description);
    }
    write_object(
        &mut out,
        profile,
        schema::PROFILE,
        None,
        Encoding::Frozen,
        unsupported,
    )?;
    put_uint(&mut out, rules.len());
    for rule in &rules {
        write_object(
            &mut out,
            rule.as_object().ok_or_else(invalid)?,
            schema::RULE,
            None,
            Encoding::Frozen,
            unsupported,
        )?;
    }
    if let Some(edits) = edits {
        check_limit(edits.len(), schema::MAX_OVERLAYS)?;
        out.push(u8::from(edits_enabled));
        put_uint(&mut out, edits.len());
        for edit in &edits {
            write_object(
                &mut out,
                edit.as_object().ok_or_else(invalid)?,
                schema::OVERLAY,
                None,
                Encoding::Frozen,
                unsupported,
            )?;
        }
    }
    Ok(out)
}

// Fields of the format 3 body record, in bit order.
const BODY_NAME: u32 = 0;
const BODY_DESCRIPTION: u32 = 1;
const BODY_SETTINGS: u32 = 2;
const BODY_RULES: u32 = 3;
const BODY_EDITS_ENABLED: u32 = 4;
const BODY_OVERLAYS: u32 = 5;
const BODY_LISTS: u32 = 6;
/// The fields this revision of the body knows.
const BODY_FIELDS: u32 = 7;

/// The format 3 body: a record without a length prefix, because the frame bounds the body.
/// The item lists are its last field.
pub(super) fn pack_extensible(share: Share, max_rules: usize, lists: &[u8]) -> Result<Packed> {
    let mut unsupported = None;
    let bytes = pack_extensible_inner(share, max_rules, lists, &mut unsupported);
    checked(unsupported, bytes)
}

fn pack_extensible_inner(
    mut share: Share,
    max_rules: usize,
    lists: &[u8],
    unsupported: &mut Option<String>,
) -> Result<Vec<u8>> {
    let profile = share.profile.as_object_mut().ok_or_else(invalid)?;
    let Some(Value::Array(rules)) = profile.remove("rules") else {
        return Err(invalid());
    };
    // Edits and their switch are written only when the scheme has them. Edits get their IDs
    // on import, like rules.
    let overlays = match profile.remove("overlays") {
        None => None,
        Some(Value::Array(edits)) => {
            check_limit(edits.len(), schema::MAX_OVERLAYS)?;
            Some(edits)
        }
        Some(_) => return Err(invalid()),
    };
    let edits_enabled = match profile.remove("editsEnabled") {
        None => None,
        Some(Value::Bool(enabled)) => Some(enabled),
        Some(_) => return Err(invalid()),
    };
    check_limit(rules.len(), max_rules)?;
    let described = !share.description.is_empty();
    let mut mask = (1 << BODY_NAME) | (1 << BODY_SETTINGS) | (1 << BODY_RULES) | (1 << BODY_LISTS);
    if described {
        mask |= 1 << BODY_DESCRIPTION;
    }
    if edits_enabled.is_some() {
        mask |= 1 << BODY_EDITS_ENABLED;
    }
    if overlays.is_some() {
        mask |= 1 << BODY_OVERLAYS;
    }
    let mut out = Vec::new();
    put_u64(&mut out, mask);
    write_text(&mut out, &share.name);
    if described {
        write_text(&mut out, &share.description);
    }
    write_object(
        &mut out,
        profile,
        schema::PROFILE,
        None,
        Encoding::Extensible,
        unsupported,
    )?;
    put_uint(&mut out, rules.len());
    for rule in &rules {
        write_object(
            &mut out,
            rule.as_object().ok_or_else(invalid)?,
            schema::RULE,
            None,
            Encoding::Extensible,
            unsupported,
        )?;
    }
    if let Some(enabled) = edits_enabled {
        out.push(u8::from(enabled));
    }
    if let Some(edits) = &overlays {
        put_uint(&mut out, edits.len());
        for edit in edits {
            write_object(
                &mut out,
                edit.as_object().ok_or_else(invalid)?,
                schema::OVERLAY,
                None,
                Encoding::Extensible,
                unsupported,
            )?;
        }
    }
    put_uint(&mut out, lists.len());
    out.extend_from_slice(lists);
    Ok(out)
}

pub(super) fn unpack(bytes: &[u8], max_rules: usize, layout: Layout) -> Result<Share> {
    let mut input = Reader(bytes);
    let mut ignored = 0;
    let name = read_text(&mut input)?;
    let description = if layout == Layout::Plain {
        String::new()
    } else {
        read_text(&mut input)?
    };
    let mut profile = read_object(&mut input, schema::PROFILE, Encoding::Frozen, &mut ignored)?;
    let count = input.uint()?;
    check_limit(count, max_rules)?;
    let mut rules = Vec::with_capacity(count);
    for _ in 0..count {
        rules.push(Value::Object(read_object(
            &mut input,
            schema::RULE,
            Encoding::Frozen,
            &mut ignored,
        )?));
    }
    profile.insert("rules".into(), Value::Array(rules));
    if layout == Layout::Edits {
        let enabled = match input.take(1)?[0] {
            0 => false,
            1 => true,
            _ => return Err(invalid()),
        };
        profile.insert("editsEnabled".into(), Value::Bool(enabled));
        let count = input.uint()?;
        check_limit(count, schema::MAX_OVERLAYS)?;
        let mut edits = Vec::with_capacity(count);
        for _ in 0..count {
            edits.push(Value::Object(read_object(
                &mut input,
                schema::OVERLAY,
                Encoding::Frozen,
                &mut ignored,
            )?));
        }
        profile.insert("overlays".into(), Value::Array(edits));
    }
    input.finish()?;
    Ok(Share {
        name,
        description,
        profile: Value::Object(profile),
    })
}

/// Reads the format 3 body and returns the scheme with the bytes of its item lists, which
/// the caller expands. `ignored` grows by one for every record with fields this client
/// does not know.
pub(super) fn unpack_extensible<'a>(
    bytes: &'a [u8],
    max_rules: usize,
    ignored: &mut usize,
) -> Result<(Share, &'a [u8])> {
    let mut input = Reader(bytes);
    let mask = input.uint64()?;
    let mut name = None;
    let mut description = String::new();
    let mut profile = Map::new();
    let mut lists = None;
    let mut settings = false;
    for bit in 0..BODY_FIELDS {
        if mask & (1 << bit) == 0 {
            continue;
        }
        match bit {
            BODY_NAME => name = Some(read_text(&mut input)?),
            BODY_DESCRIPTION => description = read_text(&mut input)?,
            BODY_SETTINGS => {
                profile = read_object(&mut input, schema::PROFILE, Encoding::Extensible, ignored)?;
                settings = true;
            }
            BODY_RULES => {
                let count = input.uint()?;
                check_limit(count, max_rules)?;
                let mut rules = Vec::with_capacity(count);
                for _ in 0..count {
                    rules.push(Value::Object(read_object(
                        &mut input,
                        schema::RULE,
                        Encoding::Extensible,
                        ignored,
                    )?));
                }
                profile.insert("rules".into(), Value::Array(rules));
            }
            BODY_EDITS_ENABLED => {
                let enabled = match input.take(1)?[0] {
                    0 => false,
                    1 => true,
                    _ => return Err(invalid()),
                };
                profile.insert("editsEnabled".into(), Value::Bool(enabled));
            }
            BODY_OVERLAYS => {
                let count = input.uint()?;
                check_limit(count, schema::MAX_OVERLAYS)?;
                let mut edits = Vec::with_capacity(count);
                for _ in 0..count {
                    edits.push(Value::Object(read_object(
                        &mut input,
                        schema::OVERLAY,
                        Encoding::Extensible,
                        ignored,
                    )?));
                }
                profile.insert("overlays".into(), Value::Array(edits));
            }
            BODY_LISTS => lists = Some(input.segment()?),
            _ => unreachable!("the loop stays below BODY_FIELDS"),
        }
    }
    // What follows belongs to a later revision of the body. Without such a field, the body
    // ends where the lists do.
    if mask >> BODY_FIELDS != 0 {
        *ignored += 1;
    } else {
        input.finish()?;
    }
    let (Some(name), Some(lists)) = (name, lists) else {
        return Err(invalid());
    };
    if !settings || !profile.contains_key("rules") {
        return Err(invalid());
    }
    Ok((
        Share {
            name,
            description,
            profile: Value::Object(profile),
        },
        lists,
    ))
}

fn write_object(
    out: &mut Vec<u8>,
    object: &Map<String, Value>,
    fields: &[Field],
    discriminator: Option<&str>,
    encoding: Encoding,
    unsupported: &mut Option<String>,
) -> Result<()> {
    let known = encoding.known(fields);
    if let Some(key) = object.keys().find(|key| {
        Some(key.as_str()) != discriminator
            && !fields[..known].iter().any(|field| field.name == key.as_str())
    }) {
        *unsupported = Some(key.clone());
        return Err(invalid());
    }
    let mut mask = 0u64;
    for (index, field) in fields.iter().enumerate().take(known) {
        if object.contains_key(field.name) {
            mask |= 1 << index;
        }
    }
    match encoding {
        Encoding::Frozen => {
            out.push(mask as u8);
            write_fields(out, object, fields, known, encoding, unsupported)
        }
        Encoding::Extensible => {
            let mut record = Vec::new();
            put_u64(&mut record, mask);
            write_fields(&mut record, object, fields, known, encoding, unsupported)?;
            put_uint(out, record.len());
            out.extend(record);
            Ok(())
        }
    }
}

fn write_fields(
    out: &mut Vec<u8>,
    object: &Map<String, Value>,
    fields: &[Field],
    known: usize,
    encoding: Encoding,
    unsupported: &mut Option<String>,
) -> Result<()> {
    for field in fields.iter().take(known) {
        if let Some(value) = object.get(field.name) {
            write_value(out, field.kind, value, encoding, unsupported)
                .map_err(|error| format!("{error}（字段 {}）", field.name))?;
        }
    }
    Ok(())
}

fn read_object(
    input: &mut Reader<'_>,
    fields: &[Field],
    encoding: Encoding,
    ignored: &mut usize,
) -> Result<Map<String, Value>> {
    match encoding {
        Encoding::Frozen => {
            let mask = usize::from(input.take(1)?[0]);
            let known = encoding.known(fields);
            if mask >> known != 0 {
                return Err(invalid());
            }
            read_fields(input, fields, known, mask as u64, encoding, ignored)
        }
        Encoding::Extensible => {
            let mut record = Reader(input.segment()?);
            let mask = record.uint64()?;
            read_fields(&mut record, fields, fields.len(), mask, encoding, ignored)
        }
    }
}

/// Reads the present fields below `known` in bit order. A set bit at or above `known` is
/// one the reader does not know: the record is left unread from there and counted. A
/// record of its own length must otherwise end exactly where its fields do.
fn read_fields(
    record: &mut Reader<'_>,
    fields: &[Field],
    known: usize,
    mask: u64,
    encoding: Encoding,
    ignored: &mut usize,
) -> Result<Map<String, Value>> {
    let mut object = Map::new();
    for (index, field) in fields.iter().enumerate().take(known) {
        if mask & (1 << index) != 0 {
            object.insert(
                field.name.into(),
                read_value(record, field.kind, encoding, ignored)?,
            );
        }
    }
    if mask >> known != 0 {
        *ignored += 1;
    } else if encoding == Encoding::Extensible {
        Reader(record.0).finish()?;
    }
    Ok(object)
}

fn write_value(
    out: &mut Vec<u8>,
    kind: Kind,
    value: &Value,
    encoding: Encoding,
    unsupported: &mut Option<String>,
) -> Result<()> {
    match kind {
        Kind::Bool => out.push(u8::from(value.as_bool().ok_or_else(invalid)?)),
        Kind::UInt => {
            let number = value
                .as_u64()
                .and_then(|value| u32::try_from(value).ok())
                .ok_or_else(invalid)?;
            put_uint(out, number as usize);
        }
        Kind::Number => write_number(out, value)?,
        Kind::Text => write_text(out, value.as_str().ok_or_else(invalid)?),
        Kind::Choice(choices) => put_uint(out, choice(choices, value)?),
        Kind::Object(fields) => write_object(
            out,
            value.as_object().ok_or_else(invalid)?,
            fields,
            None,
            encoding,
            unsupported,
        )?,
        Kind::Array { item, max } => {
            let array = value.as_array().ok_or_else(invalid)?;
            check_limit(array.len(), max)?;
            put_uint(out, array.len());
            for value in array {
                write_value(out, *item, value, encoding, unsupported)?;
            }
        }
        Kind::Sound => write_sound(out, value, false, encoding, unsupported)?,
        Kind::BuiltinSound => write_sound(out, value, true, encoding, unsupported)?,
    }
    Ok(())
}

fn read_value(
    input: &mut Reader<'_>,
    kind: Kind,
    encoding: Encoding,
    ignored: &mut usize,
) -> Result<Value> {
    match kind {
        Kind::Bool => match input.take(1)?[0] {
            0 => Ok(Value::Bool(false)),
            1 => Ok(Value::Bool(true)),
            _ => Err(invalid()),
        },
        Kind::UInt => Ok((input.uint()? as u32).into()),
        Kind::Number => read_number(input),
        Kind::Text => read_text(input).map(Value::String),
        Kind::Choice(choices) => Ok(Value::String(
            choices
                .get(input.uint()?)
                .ok_or_else(|| encoding.unknown_value())?
                .to_string(),
        )),
        Kind::Object(fields) => {
            read_object(input, fields, encoding, ignored).map(Value::Object)
        }
        Kind::Array { item, max } => {
            let count = input.uint()?;
            check_limit(count, max)?;
            let mut array = Vec::with_capacity(count);
            for _ in 0..count {
                array.push(read_value(input, *item, encoding, ignored)?);
            }
            Ok(Value::Array(array))
        }
        Kind::Sound => {
            let tag = input.uint()?;
            read_sound(input, tag, encoding, ignored)
        }
        Kind::BuiltinSound => read_sound(input, 0, encoding, ignored),
    }
}

fn check_limit(count: usize, max: usize) -> Result<()> {
    if count > max {
        return Err(invalid());
    }
    Ok(())
}

fn write_text(out: &mut Vec<u8>, text: &str) {
    put_uint(out, text.len());
    out.extend_from_slice(text.as_bytes());
}

fn read_text(input: &mut Reader<'_>) -> Result<String> {
    std::str::from_utf8(input.segment()?)
        .map(str::to_owned)
        .map_err(|_| invalid())
}

fn choice(choices: &[&str], value: &Value) -> Result<usize> {
    let value = value.as_str().ok_or_else(invalid)?;
    choices
        .iter()
        .position(|&choice| choice == value)
        .ok_or_else(invalid)
}

// Most prices and volumes are small nonnegative integers. Zero introduces an f64;
// other varints carry the integer plus one. Floats retain their full precision.
fn write_number(out: &mut Vec<u8>, value: &Value) -> Result<()> {
    if let Some(integer) = value.as_u64() {
        put_u64(out, integer.checked_add(1).ok_or_else(invalid)?);
    } else {
        let number = value
            .as_f64()
            .filter(|value| *value >= 0.0)
            .ok_or_else(invalid)?;
        out.push(0);
        out.extend_from_slice(&number.to_le_bytes());
    }
    Ok(())
}

fn read_number(input: &mut Reader<'_>) -> Result<Value> {
    if let Some(integer) = input.uint64()?.checked_sub(1) {
        return Ok(integer.into());
    }
    let bytes = input.take(8)?.try_into().map_err(|_| invalid())?;
    let number = f64::from_le_bytes(bytes);
    if number < 0.0 {
        return Err(invalid());
    }
    Number::from_f64(number)
        .map(Value::Number)
        .ok_or_else(invalid)
}

fn sound_fields(tag: usize, encoding: Encoding) -> Result<&'static [Field]> {
    match tag {
        0 => Ok(schema::BUILTIN_SOUND),
        1 | 3 => Ok(schema::FILE_SOUND),
        2 => Ok(schema::BASELINE_SOUND),
        _ => Err(encoding.unknown_value()),
    }
}

fn write_sound(
    out: &mut Vec<u8>,
    value: &Value,
    builtin_only: bool,
    encoding: Encoding,
    unsupported: &mut Option<String>,
) -> Result<()> {
    let object = value.as_object().ok_or_else(invalid)?;
    let tag = choice(schema::SOUND_TYPES, object.get("type").ok_or_else(invalid)?)?;
    if builtin_only {
        if tag != 0 {
            return Err(invalid());
        }
    } else {
        put_uint(out, tag);
    }
    write_object(
        out,
        object,
        sound_fields(tag, encoding)?,
        Some("type"),
        encoding,
        unsupported,
    )
}

fn read_sound(
    input: &mut Reader<'_>,
    tag: usize,
    encoding: Encoding,
    ignored: &mut usize,
) -> Result<Value> {
    let mut object = read_object(input, sound_fields(tag, encoding)?, encoding, ignored)?;
    object.insert(
        "type".into(),
        Value::String(schema::SOUND_TYPES[tag].into()),
    );
    Ok(Value::Object(object))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn positional_wire_vector() {
        let share = Share {
            name: "N".into(),
            description: String::new(),
            profile: json!({
                "server":"tencent", "schemaVersion":3, "league":"L", "rules":[{
                    "name":"R", "enabled":true, "hidden":false, "effects":{},
                    "target":{"itemEnabled":false, "range":{"min":{"amount":128,"currency":"annulment"}}}
                }]
            }),
        };
        let expected = [
            1, b'N', 0x0d, 1, 3, 1, b'L', 1, // name, profile, rule count
            0x67, 1, b'R', 1, 0, // rule mask, name and switches
            3, 0, 1, 3, 0x81, 1, 3, 0, // target, minimum price, empty effects
        ];
        assert_eq!(pack(share.clone(), 1, Layout::Plain).unwrap(), expected);
        assert_eq!(unpack(&expected, 1, Layout::Plain).unwrap(), share);
        for cut in 0..expected.len() {
            assert!(unpack(&expected[..cut], 1, Layout::Plain).is_err());
        }
        assert!(unpack(&expected, 0, Layout::Plain).is_err());
        assert!(unpack(&[&expected[..], &[0]].concat(), 1, Layout::Plain).is_err());
        // The frozen mask has no bit to spare: the one after the last field is refused.
        let mut later_bit = expected;
        later_bit[8] = 0xe7;
        assert!(unpack(&later_bit, 1, Layout::Plain).is_err());
    }

    #[test]
    fn described_wire_vector_writes_the_description_after_the_name() {
        let share = Share {
            name: "N".into(),
            description: "描述".into(),
            profile: json!({"schemaVersion":3,"league":"L","rules":[]}),
        };
        let expected = [
            1, b'N', // name
            6, 0xe6, 0x8f, 0x8f, 0xe8, 0xbf, 0xb0, // description
            0x0c, 3, 1, b'L', 0, // profile and rule count
        ];
        assert_eq!(pack(share.clone(), 1, Layout::Described).unwrap(), expected);
        assert_eq!(unpack(&expected, 1, Layout::Described).unwrap(), share);
        for cut in 0..expected.len() {
            assert!(unpack(&expected[..cut], 1, Layout::Described).is_err());
        }
        assert!(unpack(&[&expected[..], &[0]].concat(), 1, Layout::Described).is_err());
        // Revision 1 reads another field where the description starts.
        assert!(unpack(&expected, 1, Layout::Plain).is_err());
        let mut bare = share.clone();
        bare.description = String::new();
        assert_eq!(
            pack(bare.clone(), 1, Layout::Described).unwrap(),
            [1, b'N', 0, 0x0c, 3, 1, b'L', 0]
        );
        assert_eq!(
            unpack(&[1, b'N', 0, 0x0c, 3, 1, b'L', 0], 1, Layout::Described).unwrap(),
            bare
        );
    }

    #[test]
    fn edits_wire_vector_writes_the_edits_after_the_rules() {
        let conditions = b"BaseType == \"Gold\"";
        let share = Share {
            name: "N".into(),
            description: String::new(),
            profile: json!({"schemaVersion":3,"league":"L","rules":[],"overlays":[{
                "baseName":"base.filter", "conditions":["BaseType == \"Gold\""],
                "hidden":true, "enabled":true, "effects":{}
            }]}),
        };
        let mut expected = vec![1, b'N', 0, 0x0c, 3, 1, b'L', 0]; // name, description, profile, rule count
        expected.extend_from_slice(&[1, 1]); // edit switch on, edit count
        expected.push(0x3b); // edit mask: baseName, conditions, hidden, enabled, effects
        expected.extend_from_slice(&[
            11, b'b', b'a', b's', b'e', b'.', b'f', b'i', b'l', b't', b'e', b'r',
        ]);
        expected.extend_from_slice(&[1, conditions.len() as u8]);
        expected.extend_from_slice(conditions);
        expected.extend_from_slice(&[1, 1, 0]); // hidden, enabled, empty effects
        assert_eq!(pack(share.clone(), 1, Layout::Edits).unwrap(), expected);
        // A switch that is not written reads as on.
        let mut restored = share.clone();
        restored.profile["editsEnabled"] = json!(true);
        assert_eq!(unpack(&expected, 1, Layout::Edits).unwrap(), restored);
        for cut in 0..expected.len() {
            assert!(unpack(&expected[..cut], 1, Layout::Edits).is_err());
        }
        assert!(unpack(&[&expected[..], &[0]].concat(), 1, Layout::Edits).is_err());
        // Earlier revisions end after the rules and cannot read the switch.
        assert!(unpack(&expected, 1, Layout::Described).is_err());
        // A scheme without edits still writes the switch and the count.
        let mut bare = share.clone();
        bare.profile["overlays"] = json!([]);
        bare.profile["editsEnabled"] = json!(true);
        assert_eq!(
            unpack(&[1, b'N', 0, 0x0c, 3, 1, b'L', 0, 1, 0], 1, Layout::Edits).unwrap(),
            bare
        );
        // A switched-off scheme writes a zero in front of the count. Only 0 and 1 are values.
        let mut off = share.clone();
        off.profile["editsEnabled"] = json!(false);
        let mut expected_off = expected.clone();
        expected_off[8] = 0;
        assert_eq!(pack(off.clone(), 1, Layout::Edits).unwrap(), expected_off);
        assert_eq!(unpack(&expected_off, 1, Layout::Edits).unwrap(), off);
        expected_off[8] = 2;
        assert!(unpack(&expected_off, 1, Layout::Edits).is_err());
        let mut broken = share.clone();
        broken.profile["editsEnabled"] = json!("no");
        assert!(pack(broken, 1, Layout::Edits).is_err());
        // Every edit field round-trips, and unknown fields are refused.
        let full = Share {
            name: "N".into(),
            description: String::new(),
            profile: json!({"schemaVersion":3,"league":"L","rules":[],"editsEnabled":true,"overlays":[{
                "baseName":"base.filter", "conditions":["BaseType == \"Gold\"", "StackSize >= 5"],
                "conditionLines":["BaseType == \"Gold\"", "AreaLevel >= 66"], "hidden":false, "enabled":false,
                "effects":{"beam":"None", "icon":"0 Red Star", "font":{"fontSize":40,"textColor":"0 0 0"},
                           "sound":{"type":"custom","fileName":"mine.mp3"}}
            }]}),
        };
        let data = pack(full.clone(), 1, Layout::Edits).unwrap();
        assert_eq!(unpack(&data, 1, Layout::Edits).unwrap(), full);
        let mut unsupported = full;
        unsupported.profile["overlays"][0]["id"] = json!("local-edit");
        assert_eq!(
            pack(unsupported, 1, Layout::Edits).unwrap_err(),
            "当前分享码格式不支持方案字段「id」"
        );
        let mut too_many = Share {
            name: "N".into(),
            description: String::new(),
            profile: json!({"schemaVersion":3,"league":"L","rules":[],"overlays":[]}),
        };
        too_many.profile["overlays"] = Value::Array(
            (0..=schema::MAX_OVERLAYS)
                .map(|_| json!({"baseName":"b"}))
                .collect(),
        );
        assert!(pack(too_many, 1, Layout::Edits).is_err());
    }

    #[test]
    fn keeps_inactive_values_and_sound_variants() {
        let rules = [
            json!({"type":"builtin", "id":16, "volume":0, "positional":false}),
            json!({"type":"neversink", "fileName":"example.ogg"}),
            json!({"type":"baseline", "fileName":"ref/one.ogg;two.ogg", "volume":12.25,
                   "optional":true, "fallback":{"type":"builtin", "id":1, "volume":300, "positional":true}}),
            json!({"type":"custom", "fileName":"custom.ogg"}),
        ].map(|sound| json!({
            "name":"测试", "enabled":false, "hidden":true, "effectPresetId":"old-look",
            "target":{"priceEnabled":false, "range":{"min":{"amount":99.125,"currency":"divine"},
                      "max":{"amount":1_000_000_000_000u64,"currency":"exalted"}}, "dropConditions":{
                "stackSize":{"enabled":false,"bounds":[{"op":">=", "value":2},{"op":"<", "value":256}]},
                "itemLevel":{"enabled":false,"bounds":[]}, "sockets":{"enabled":true,"bounds":[{"op":"=", "value":0}]},
                "unidentifiedTier":{"enabled":false,"bounds":[{"op":">", "value":1}]},
                "rarity":{"enabled":false,"value":"Unique"}
            }},
            "effects":{"beam":"Blue Temp", "icon":"1 White Star", "font":{"fontSize":42,
                "textColor":"015 2 34", "borderColor":"255 255 255 0", "backgroundColor":"0 0 0"}, "sound":sound}
        }));
        let share = Share {
            name: "配置".into(),
            description: String::new(),
            profile: json!({"schemaVersion":3, "baseFilterHint":"reference.filter",
            "originalLeague":"Original", "league":"", "strictness":6, "style":"customsounds", "locale":"tw",
            "server":"tencent", "rules":rules}),
        };
        let data = pack(share.clone(), 100, Layout::Plain).unwrap();
        assert_eq!(unpack(&data, 100, Layout::Plain).unwrap(), share);
        let mut unsupported = share;
        unsupported.profile["rules"][0]["effects"]["newEffect"] = json!(true);
        assert!(pack(unsupported, 100, Layout::Plain)
            .unwrap_err()
            .contains("newEffect"));
    }

    fn plain_share() -> Share {
        Share {
            name: "N".into(),
            description: String::new(),
            profile: json!({
                "server":"tencent", "schemaVersion":3, "league":"L", "rules":[{
                    "name":"R", "enabled":true, "hidden":false, "effects":{},
                    "target":{"itemEnabled":false, "range":{"min":{"amount":128,"currency":"annulment"}}}
                }]
            }),
        }
    }

    // The format 3 body of `plain_share`, with two empty item lists.
    const EXTENSIBLE_VECTOR: &[u8] = &[
        0x4d, 1, b'N', // mask, name
        5, 0x0d, 1, 3, 1, b'L', // settings record: length, mask, server, schema version, league
        1, // rule count
        0x11, 0x67, 1, b'R', 1, 0, // rule record: length, mask, name and switches
        9, 3, 0, 6, 1, 4, 3, 0x81, 1, 3, // target record with its range and minimum
        1, 0, // empty effects record
        2, 0, 0, // lists: two empty lists
    ];

    #[test]
    fn extensible_records_carry_their_length_and_an_open_mask() {
        let share = plain_share();
        assert_eq!(
            pack_extensible(share.clone(), 1, &[0, 0]).unwrap(),
            Packed::Bytes(EXTENSIBLE_VECTOR.to_vec())
        );
        let mut ignored = 0;
        let (read, lists) = unpack_extensible(EXTENSIBLE_VECTOR, 1, &mut ignored).unwrap();
        assert_eq!((read, lists, ignored), (share, [0, 0].as_slice(), 0));
        for cut in 0..EXTENSIBLE_VECTOR.len() {
            assert!(unpack_extensible(&EXTENSIBLE_VECTOR[..cut], 1, &mut 0).is_err());
        }
        assert!(unpack_extensible(EXTENSIBLE_VECTOR, 0, &mut 0).is_err());
        // Without a field this client does not know, the body ends where the lists do.
        assert!(unpack_extensible(&[EXTENSIBLE_VECTOR, &[0]].concat(), 1, &mut 0).is_err());
    }

    #[test]
    fn extensible_records_write_the_description_the_switch_and_the_edits_only_when_present() {
        let mut share = plain_share();
        let vector = EXTENSIBLE_VECTOR;
        let bare = [&vector[..vector.len() - 3], &[0]].concat();
        assert_eq!(
            pack_extensible(share.clone(), 1, &[]).unwrap(),
            Packed::Bytes(bare)
        );
        share.description = "描述".into();
        share.profile["editsEnabled"] = json!(true);
        share.profile["overlays"] = json!([]);
        let Packed::Bytes(bytes) = pack_extensible(share.clone(), 1, &[]).unwrap() else {
            panic!("the scheme fits format 3");
        };
        // Every field of the body is present: name, description, settings, rules, switch,
        // edits, lists.
        assert_eq!(bytes[0], 0x7f);
        let (read, _) = unpack_extensible(&bytes, 1, &mut 0).unwrap();
        assert_eq!(read, share);
    }

    #[test]
    fn extensible_records_round_trip_edits_drop_conditions_and_every_sound() {
        let sounds = [
            json!({"type":"builtin", "id":16, "volume":0, "positional":false}),
            json!({"type":"neversink", "fileName":"example.ogg"}),
            json!({"type":"baseline", "fileName":"ref/one.ogg;two.ogg", "volume":12.25,
                   "optional":true, "fallback":{"type":"builtin", "id":1, "volume":300, "positional":true}}),
            json!({"type":"custom", "fileName":"custom.ogg"}),
        ];
        let mut rules: Vec<Value> = sounds
            .iter()
            .map(|sound| {
                json!({
                    "name":"测试", "enabled":false, "hidden":true, "effectPresetId":"old-look",
                    "target":{"priceEnabled":false,
                        "range":{"min":{"amount":99.125,"currency":"divine"},
                                 "max":{"amount":1_000_000_000_000u64,"currency":"exalted"}},
                        "dropConditions":{
                            "stackSize":{"enabled":false,"bounds":[{"op":">=", "value":2},{"op":"<", "value":256}]},
                            "itemLevel":{"enabled":false,"bounds":[]},
                            "sockets":{"enabled":true,"bounds":[{"op":"=", "value":0}]},
                            "unidentifiedTier":{"enabled":false,"bounds":[{"op":">", "value":1}]},
                            "rarity":{"enabled":false,"value":"Unique"}
                        }},
                    "effects":{"beam":"Blue Temp", "icon":"1 White Star",
                        "font":{"fontSize":42,"textColor":"015 2 34","borderColor":"255 255 255 0",
                                "backgroundColor":"0 0 0"},
                        "sound":sound}
                })
            })
            .collect();
        rules.push(json!({"name":"跟随基础特效", "enabled":true, "hidden":false,
            "baselineEffectItemId":"chaos-orb", "target":{}}));
        let share = Share {
            name: "配置".into(),
            description: "带修改的方案".into(),
            profile: json!({"schemaVersion":3, "baseFilterHint":"reference.filter",
                "originalLeague":"Original", "league":"", "strictness":6, "style":"customsounds", "locale":"tw",
                "server":"tencent", "rules":rules, "editsEnabled":false, "overlays":[{
                    "baseName":"base.filter", "conditions":["BaseType == \"Gold\"", "StackSize >= 5"],
                    "conditionLines":["BaseType == \"Gold\"", "AreaLevel >= 66"], "hidden":false, "enabled":false,
                    "effects":{"beam":"None", "icon":"0 Red Star", "font":{"fontSize":40,"textColor":"0 0 0"},
                               "sound":{"type":"custom", "fileName":"mine.mp3"}}
                }]}),
        };
        let lists = [0, 0, 1];
        let Packed::Bytes(bytes) = pack_extensible(share.clone(), 100, &lists).unwrap() else {
            panic!("the scheme fits format 3");
        };
        let mut ignored = 0;
        let (read, read_lists) = unpack_extensible(&bytes, 100, &mut ignored).unwrap();
        assert_eq!((read, read_lists, ignored), (share.clone(), lists.as_slice(), 0));
        // The rule and edit limits are the same as in the frozen revisions.
        assert!(pack_extensible(share, 4, &lists).is_err());
        assert!(unpack_extensible(&bytes, 4, &mut 0).is_err());
        let mut too_many = plain_share();
        too_many.profile["overlays"] = Value::Array(
            (0..=schema::MAX_OVERLAYS)
                .map(|_| json!({"baseName":"b"}))
                .collect(),
        );
        assert!(pack_extensible(too_many, 1, &[]).is_err());
        // A field outside every table still names itself.
        let mut unsupported = plain_share();
        unsupported.profile["rules"][0]["target"]["laterField"] = json!(1);
        assert_eq!(
            pack_extensible(unsupported, 1, &[]).unwrap(),
            Packed::Unsupported("laterField".into())
        );
        assert_eq!(
            carried(Packed::Unsupported("laterField".into())).unwrap_err(),
            "当前分享码格式不支持方案字段「laterField」"
        );
    }

    #[test]
    fn extensible_records_require_the_name_the_settings_the_rules_and_the_lists() {
        let vector = EXTENSIBLE_VECTOR;
        let rules_end = vector.len() - 3;
        for (mask, body) in [
            (0x4c_u8, [&vector[..1], &vector[3..]].concat()), // no name
            (0x49, [&vector[..3], &vector[9..]].concat()),    // no settings
            (0x45, [&vector[..9], &vector[rules_end..]].concat()), // no rules
            (0x0d, vector[..rules_end].to_vec()),             // no lists
        ] {
            let mut body = body;
            body[0] = mask;
            assert!(unpack_extensible(&body, 1, &mut 0).is_err(), "{mask:#x}");
        }
    }

    #[test]
    fn extensible_records_leave_out_what_a_later_client_appends() {
        // A rule with a field this client does not know, and a section after the lists.
        let mut table = schema::RULE.to_vec();
        table.push(added("laterField", Kind::Text));
        let mut rule = Vec::new();
        let later_rule = json!({"name":"R", "enabled":true, "hidden":false, "effects":{},
                "target":{"itemEnabled":false}, "laterField":"x"});
        write_object(
            &mut rule,
            later_rule.as_object().unwrap(),
            &table,
            None,
            Encoding::Extensible,
            &mut None,
        )
        .unwrap();
        let vector = EXTENSIBLE_VECTOR;
        let mut body = vec![0xcd, 0x01]; // the mask of the vector, plus bit 7
        body.extend_from_slice(&vector[1..9]); // name, settings record
        body.push(1); // rule count
        body.extend_from_slice(&rule);
        body.extend_from_slice(&[2, 0, 0]); // lists
        body.extend_from_slice(&[0xaa, 0x55]); // the section a later client writes
        let mut ignored = 0;
        let (read, lists) = unpack_extensible(&body, 1, &mut ignored).unwrap();
        let mut expected = plain_share();
        expected.profile["rules"][0]["target"] = json!({"itemEnabled":false});
        assert_eq!((read, lists, ignored), (expected, [0, 0].as_slice(), 2));
    }

    #[test]
    fn extensible_records_end_where_their_fields_do_unless_the_reader_is_older() {
        let mut record = Reader(&[5, 0x0c, 3, 1, b'L', 0]);
        assert_eq!(
            read_object(&mut record, schema::PROFILE, Encoding::Extensible, &mut 0).unwrap_err(),
            invalid()
        );
        // A set bit past the table, here the ninth of the settings: the rest of the record is
        // left out, whatever it holds.
        let mut record = Reader(&[7, 0x8c, 0x02, 3, 1, b'L', 0xaa, 0x55]);
        let mut ignored = 0;
        let read = read_object(
            &mut record,
            schema::PROFILE,
            Encoding::Extensible,
            &mut ignored,
        )
        .unwrap();
        assert_eq!(Value::Object(read), json!({"schemaVersion":3,"league":"L"}));
        assert_eq!(ignored, 1);
        // The last bit of a 64-bit mask is one the reader does not know.
        let mut record = Reader(&[11, 0x84, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01, 3]);
        let read = read_object(
            &mut record,
            schema::PROFILE,
            Encoding::Extensible,
            &mut ignored,
        )
        .unwrap();
        assert_eq!(Value::Object(read), json!({"schemaVersion":3}));
        assert_eq!(ignored, 2);
        // A mask is a varint in its shortest form, 64 bits at most.
        for record in [
            &[11, 0x84, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02, 3][..],
            &[2, 0x80, 0x00],
        ] {
            assert_eq!(
                read_object(&mut Reader(record), schema::PROFILE, Encoding::Extensible, &mut 0)
                    .unwrap_err(),
                invalid()
            );
        }
    }

    #[test]
    fn extensible_records_report_a_value_only_a_later_client_writes() {
        for (kind, bytes) in [
            (Kind::Choice(&["exalted", "divine"]), &[0x02][..]), // a currency past the last one
            (Kind::Sound, &[0x04, 0x01, 0x00]),                   // a sound type past the last one
        ] {
            assert_eq!(
                read_value(&mut Reader(bytes), kind, Encoding::Extensible, &mut 0).unwrap_err(),
                NEWER_CLIENT
            );
            assert_eq!(
                read_value(&mut Reader(bytes), kind, Encoding::Frozen, &mut 0).unwrap_err(),
                invalid()
            );
        }
    }
}
