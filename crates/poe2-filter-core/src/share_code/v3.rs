//! `POE2F3` Base62 compact share-code codec.

pub(crate) mod base62;
pub(crate) mod codec;
pub(crate) mod items;
#[cfg(test)]
mod tests;

use super::{
    check_json_size,
    v2::positional::items::{catalog_by_version, catalog_for_share},
    DecodedShare, Share, ShareDecoder, ShareEncoder, INFLATED_TOO_LARGE, SHARE_TOO_LARGE,
};
use crate::engine::Result;

pub(crate) const PREFIX: &str = "POE2F3";

pub(super) struct Codec;

impl ShareDecoder for Codec {
    fn prefix(&self) -> &'static str {
        PREFIX
    }

    fn decode(&self, payload: Option<&str>) -> Result<DecodedShare> {
        let encoded = payload.filter(|p| !p.is_empty()).ok_or(super::UNSUPPORTED_VERSION)?;
        let frame = codec::decode_frame(encoded, false)?;
        let catalog = catalog_by_version(Some(frame.catalog_version))?;
        let (share, body_ignored) = codec::unpack_share_body(&frame.body, catalog)?;
        check_json_size(&share, INFLATED_TOO_LARGE)?;
        Ok(DecodedShare {
            share,
            needs_rule_ids: true,
            ignored: frame.header_ignored + body_ignored,
        })
    }
}

impl ShareEncoder for Codec {
    fn encode(&self, share: &Share) -> Result<String> {
        check_json_size(share, SHARE_TOO_LARGE)?;
        let catalog = catalog_for_share(share)?;
        let body = codec::pack_share_body(share, catalog)?;
        codec::encode_frame(PREFIX, &body, catalog.version, false)
    }
}
