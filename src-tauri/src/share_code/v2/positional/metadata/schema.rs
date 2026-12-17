//! Positional metadata for POE2F2. Every field uses a presence bit, including fields
//! required by application validation. Field indices are mask bit positions, and choice
//! indices are wire values. The order follows `lib/types.ts`. Keep the descriptors stable
//! even if the TypeScript declarations change: a bit position keeps its field.
//!
//! A new field goes at the end of its table, written with `added`. Format 3 writes it and
//! skips the fields it does not know; revisions 1 to 3 read and write only the leading
//! fields that `field` declares.

use super::{added, field, Field, Kind};

pub(super) const PROFILE: &[Field] = &[
    field("server", Kind::Choice(&["international", "tencent"])),
    field("baseFilterHint", Kind::Text),
    field("schemaVersion", Kind::UInt),
    field("league", Kind::Text),
    field("originalLeague", Kind::Text),
    field("strictness", Kind::UInt),
    field(
        "style",
        Kind::Choice(&[
            "default",
            "aura",
            "cobalt",
            "darkmode",
            "mythic",
            "vaal",
            "zen",
            "customsounds",
        ]),
    ),
    field("locale", Kind::Choice(&["cn", "tw", "us"])),
];

pub(super) const RULE: &[Field] = &[
    field("name", Kind::Text),
    field("enabled", Kind::Bool),
    field("hidden", Kind::Bool),
    field("baselineEffectItemId", Kind::Text),
    field("effectPresetId", Kind::Text),
    field("target", Kind::Object(TARGET)),
    field("effects", Kind::Object(EFFECTS)),
    added("continue", Kind::Bool),
];

const TARGET: &[Field] = &[
    field("itemEnabled", Kind::Bool),
    field("range", Kind::Object(PRICE_RANGE)),
    field("priceEnabled", Kind::Bool),
    field("dropConditions", Kind::Object(DROP_CONDITIONS)),
];

const PRICE_RANGE: &[Field] = &[
    field("min", Kind::Object(PRICE_POINT)),
    field("max", Kind::Object(PRICE_POINT)),
];

const PRICE_POINT: &[Field] = &[
    field("amount", Kind::Number),
    field(
        "currency",
        Kind::Choice(&["exalted", "divine", "chaos", "annulment"]),
    ),
];

const DROP_CONDITIONS: &[Field] = &[
    field("stackSize", Kind::Object(DROP_NUMBER)),
    field("itemLevel", Kind::Object(DROP_NUMBER)),
    field("sockets", Kind::Object(DROP_NUMBER)),
    field("unidentifiedTier", Kind::Object(DROP_NUMBER)),
    field("rarity", Kind::Object(DROP_RARITY)),
];

const DROP_NUMBER: &[Field] = &[
    field("enabled", Kind::Bool),
    field(
        "bounds",
        Kind::Array {
            item: &Kind::Object(DROP_BOUND),
            max: 2,
        },
    ),
];

const DROP_BOUND: &[Field] = &[
    field("op", Kind::Choice(&[">=", ">", "=", "<", "<="])),
    field("value", Kind::UInt),
];

const DROP_RARITY: &[Field] = &[
    field("enabled", Kind::Bool),
    field(
        "value",
        Kind::Choice(&["Normal", "Magic", "Rare", "Unique"]),
    ),
];

const EFFECTS: &[Field] = &[
    field("beam", Kind::Text),
    field("icon", Kind::Text),
    field("font", Kind::Object(FONT)),
    field("sound", Kind::Sound),
];

const MAX_CONDITIONS: usize = 40;
pub(super) const MAX_OVERLAYS: usize = 500;

// Revision 3 writes these after the rules. An edit has no ID on the wire; it gets one on import.
pub(super) const OVERLAY: &[Field] = &[
    field("baseName", Kind::Text),
    field(
        "conditions",
        Kind::Array {
            item: &Kind::Text,
            max: MAX_CONDITIONS,
        },
    ),
    field(
        "conditionLines",
        Kind::Array {
            item: &Kind::Text,
            max: MAX_CONDITIONS,
        },
    ),
    field("hidden", Kind::Bool),
    field("enabled", Kind::Bool),
    field("effects", Kind::Object(EFFECTS)),
];

const FONT: &[Field] = &[
    field("fontSize", Kind::UInt),
    field("textColor", Kind::Text),
    field("borderColor", Kind::Text),
    field("backgroundColor", Kind::Text),
];

// Indices are sound tags. The tag carries `type` separately from the variant fields.
pub(super) const SOUND_TYPES: &[&str] = &["builtin", "neversink", "baseline", "custom"];

pub(super) const BUILTIN_SOUND: &[Field] = &[
    field("id", Kind::UInt),
    field("volume", Kind::Number),
    field("positional", Kind::Bool),
];

pub(super) const BASELINE_SOUND: &[Field] = &[
    field("fileName", Kind::Text),
    field("volume", Kind::Number),
    field("optional", Kind::Bool),
    // The fallback carries the builtin payload with an implicit `type`.
    field("fallback", Kind::BuiltinSound),
];

pub(super) const FILE_SOUND: &[Field] = &[field("fileName", Kind::Text)];

#[cfg(test)]
mod tests {
    use super::super::{
        added, read_object, read_value, write_object, write_value, Encoding,
    };
    use super::*;
    use crate::share_code::v2::positional::wire::Reader;
    use serde_json::{json, Map, Value};

    /// A reader's fields are a leading part of a writer's, so an unknown bit always comes
    /// after the known ones. A mask is a varint of at most 64 bits.
    #[test]
    fn added_fields_follow_the_released_ones_inside_sixty_four_bits() {
        for fields in [
            PROFILE, RULE, TARGET, PRICE_RANGE, PRICE_POINT, DROP_CONDITIONS, DROP_NUMBER,
            DROP_BOUND, DROP_RARITY, EFFECTS, OVERLAY, FONT, BUILTIN_SOUND, BASELINE_SOUND,
            FILE_SOUND,
        ] {
            let names = || fields.iter().map(|field| field.name).collect::<Vec<_>>();
            assert!(fields.len() <= 64, "{:?}", names());
            let released = fields.iter().take_while(|field| !field.added).count();
            assert!(fields[released..].iter().all(|field| field.added), "{:?}", names());
            let mut unique = names();
            unique.sort_unstable();
            unique.dedup();
            assert_eq!(unique.len(), fields.len(), "{:?}", names());
        }
    }

    /// A value for a field of this kind, standing in for a released field.
    fn sample(kind: &Kind) -> Value {
        match kind {
            Kind::Bool => json!(true),
            Kind::UInt => json!(7),
            Kind::Number => json!(12.5),
            Kind::Text => json!("样本"),
            Kind::Choice(choices) => json!(choices[choices.len() - 1]),
            Kind::Object(_) => json!({}),
            Kind::Array { item, .. } => json!([sample(item)]),
            Kind::Sound | Kind::BuiltinSound => json!({"type": "builtin", "id": 1, "volume": 300}),
        }
    }

    /// A later client appended a field to the record. This client reads the fields it
    /// knows, counts the record, and cannot write the scheme with the frozen encoding.
    fn leaves_out_later_fields(fields: &[Field]) {
        let later = added("laterField", Kind::Bool);
        let released = &fields[0];
        let mut object = Map::new();
        object.insert(released.name.into(), sample(&released.kind));
        let expected = object.clone();
        object.insert(later.name.into(), json!(true));
        let mut table = fields.to_vec();
        table.push(later);
        let mut bytes = Vec::new();
        write_object(
            &mut bytes,
            &object,
            &table,
            None,
            Encoding::Extensible,
            &mut None,
        )
        .unwrap();
        let mut ignored = 0;
        let read = read_object(
            &mut Reader(&bytes),
            fields,
            Encoding::Extensible,
            &mut ignored,
        )
        .unwrap();
        assert_eq!(Value::Object(read), Value::Object(expected), "{}", released.name);
        assert_eq!(ignored, 1, "{}", released.name);
        let mut unsupported = None;
        assert!(write_object(
            &mut Vec::new(),
            &object,
            fields,
            None,
            Encoding::Frozen,
            &mut unsupported
        )
        .is_err());
        assert_eq!(unsupported.as_deref(), Some(later.name));
    }

    #[test]
    fn every_record_leaves_out_a_later_clients_fields() {
        for fields in [
            PROFILE, RULE, TARGET, PRICE_RANGE, PRICE_POINT, DROP_CONDITIONS, DROP_NUMBER,
            DROP_BOUND, DROP_RARITY, EFFECTS, OVERLAY, FONT, BUILTIN_SOUND, BASELINE_SOUND,
            FILE_SOUND,
        ] {
            leaves_out_later_fields(fields);
        }
    }

    #[test]
    fn array_elements_leave_out_a_later_clients_fields() {
        static LATER_BOUND: &[Field] = &[
            field("op", Kind::Choice(&[">=", ">", "=", "<", "<="])),
            field("value", Kind::UInt),
            added("laterField", Kind::Bool),
        ];
        static LATER_BOUNDS: Kind = Kind::Array {
            item: &Kind::Object(LATER_BOUND),
            max: 2,
        };
        let Kind::Array { item, max } = DROP_NUMBER[1].kind else {
            panic!("bounds is an array");
        };
        let mut bytes = Vec::new();
        write_value(
            &mut bytes,
            LATER_BOUNDS,
            &json!([{"op": ">=", "value": 5, "laterField": true}]),
            Encoding::Extensible,
            &mut None,
        )
        .unwrap();
        let mut ignored = 0;
        let read = read_value(
            &mut Reader(&bytes),
            Kind::Array { item, max },
            Encoding::Extensible,
            &mut ignored,
        )
        .unwrap();
        assert_eq!(read, json!([{"op": ">=", "value": 5}]));
        assert_eq!(ignored, 1);
    }
}
