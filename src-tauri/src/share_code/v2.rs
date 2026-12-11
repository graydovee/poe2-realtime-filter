//! POE2F2 container and body-version registry.

mod frame;
mod positional;
#[cfg(test)]
mod tests;

use super::{
    check_json_size, compression::Encoder, decode_base64, validate_server, DecodedShare, Share,
    ShareDecoder, ShareEncoder, INFLATED_TOO_LARGE, MAX_JSON, MAX_PAYLOAD, SHARE_TOO_LARGE,
};
use crate::engine::Result;
use self::positional::Packed;

const PREFIX: &str = "POE2F2";
const UNSUPPORTED_HEADER: &str = "不支持的分享码格式、正文版本或压缩算法，请升级客户端";
const ENCODERS: &[Encoder] = &[Encoder::Raw, Encoder::brotli(11, 16)];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct BodyVersion {
    format: u32,
    revision: u32,
}

/// A body read from a code. `ignored` counts the records whose unknown fields the reader
/// left out.
struct Unpacked {
    share: Share,
    ignored: usize,
}

struct BodyCodec {
    version: BodyVersion,
    pack: fn(&Share) -> Result<Vec<u8>>,
    unpack: fn(&[u8], Option<u32>) -> Result<Unpacked>,
}

// Read every released layout.
const BODY_CODECS: &[&BodyCodec] = &[
    &positional::CODEC,
    &positional::DESCRIBED_CODEC,
    &positional::EDITED_CODEC,
    &positional::EXTENSIBLE_CODEC,
];

pub(super) struct Codec;

impl ShareDecoder for Codec {
    fn prefix(&self) -> &'static str {
        PREFIX
    }

    fn decode(&self, payload: Option<&str>) -> Result<DecodedShare> {
        // A bare prefix carries no frame.
        let bytes = decode_base64(payload.ok_or(super::UNSUPPORTED_VERSION)?, MAX_PAYLOAD)?;
        let frame = frame::Frame::read(&bytes)?;
        let body = body_codec(frame.version)?;
        positional::check_catalog_version(frame.catalog)?;
        let unpacked = (body.unpack)(&frame.inflate()?, frame.catalog)?;
        check_json_size(&unpacked.share, INFLATED_TOO_LARGE)?;
        Ok(DecodedShare {
            share: unpacked.share,
            needs_rule_ids: true,
            ignored: unpacked.ignored,
        })
    }
}

impl ShareEncoder for Codec {
    fn encode(&self, share: &Share) -> Result<String> {
        let (version, bytes) = pack_body(share)?;
        encode_shortest(&bytes, version, positional::catalog_version_for(share)?)
    }
}

fn body_codec(version: BodyVersion) -> Result<&'static BodyCodec> {
    BODY_CODECS
        .iter()
        .copied()
        .find(|codec| codec.version == version)
        .ok_or_else(|| UNSUPPORTED_HEADER.into())
}

fn pack_body(share: &Share) -> Result<(BodyVersion, Vec<u8>)> {
    check_json_size(share, SHARE_TOO_LARGE)?;
    if let Some(server) = share.profile.get("server") {
        validate_server(server)?;
    }
    let (version, bytes) = oldest_or_extensible(positional::pack_oldest(share), || {
        Ok((
            positional::EXTENSIBLE_CODEC.version,
            (positional::EXTENSIBLE_CODEC.pack)(share)?,
        ))
    })?;
    if bytes.len() > MAX_JSON {
        return Err(SHARE_TOO_LARGE.into());
    }
    Ok((version, bytes))
}

/// The oldest revision carries the scheme unless it uses a field that only format 3
/// writes. Clients before format 3 read every scheme that stays on an older revision.
fn oldest_or_extensible(
    oldest: Result<(BodyVersion, Packed)>,
    extensible: impl FnOnce() -> Result<(BodyVersion, Vec<u8>)>,
) -> Result<(BodyVersion, Vec<u8>)> {
    match oldest? {
        (version, Packed::Bytes(bytes)) => Ok((version, bytes)),
        (_, Packed::Unsupported(_)) => extensible(),
    }
}

fn encode_shortest(bytes: &[u8], version: BodyVersion, catalog: u32) -> Result<String> {
    let checksum = crc32fast::hash(bytes);
    let mut best: Option<String> = None;
    for &encoder in ENCODERS {
        let code = frame::encode(bytes, version, checksum, encoder, catalog)?;
        if best
            .as_ref()
            .is_none_or(|current| code.len() < current.len())
        {
            best = Some(code);
        }
    }
    best.ok_or_else(|| "无法压缩分享码".into())
}

#[cfg(test)]
pub(crate) use tests::{measure_body_sections, measure_compression_candidates};
