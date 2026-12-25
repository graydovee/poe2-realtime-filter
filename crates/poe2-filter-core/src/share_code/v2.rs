//! POE2F2 container and body-version registry.

mod frame;
pub(crate) mod positional;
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

#[cfg(any(test, feature = "test-helpers"))]
const BENCHMARK_CANDIDATES: &[(&str, Encoder)] = &[
    ("raw", Encoder::Raw),
    ("brotli q1 w12", Encoder::brotli(1, 12)),
    ("brotli q1 w20", Encoder::brotli(1, 20)),
    ("brotli q4 w12", Encoder::brotli(4, 12)),
    ("brotli q4 w16", Encoder::brotli(4, 16)),
    ("brotli q4 w20", Encoder::brotli(4, 20)),
    ("brotli q6 w12", Encoder::brotli(6, 12)),
    ("brotli q6 w16", Encoder::brotli(6, 16)),
    ("brotli q6 w20", Encoder::brotli(6, 20)),
    ("brotli q9 w12", Encoder::brotli(9, 12)),
    ("brotli q9 w16", Encoder::brotli(9, 16)),
    ("brotli q9 w20", Encoder::brotli(9, 20)),
    ("brotli q10 w12", Encoder::brotli(10, 12)),
    ("brotli q10 w20", Encoder::brotli(10, 20)),
    ("brotli q11 w10", Encoder::brotli(11, 10)),
    ("brotli q11 w12", Encoder::brotli(11, 12)),
    ("brotli q11 w16", Encoder::brotli(11, 16)),
    ("brotli q11 w20", Encoder::brotli(11, 20)),
    ("brotli q11 w22", Encoder::brotli(11, 22)),
    ("brotli q11 w24", Encoder::brotli(11, 24)),
    ("deflate level 1", Encoder::Deflate(1)),
    ("deflate level 3", Encoder::Deflate(3)),
    ("deflate level 6", Encoder::Deflate(6)),
    ("deflate level 9", Encoder::Deflate(9)),
];

#[cfg(any(test, feature = "test-helpers"))]
pub fn measure_body_sections(share: &Share) -> Result<(usize, usize)> {
    positional::section_sizes(&pack_body(share)?.1)
}

/// Full share-code length and per-candidate encoding time for the same packed body.
/// Packing and the shared CRC calculation happen once, outside the timed region.
#[cfg(any(test, feature = "test-helpers"))]
pub fn measure_compression_candidates(
    share: &Share,
) -> Result<Vec<(&'static str, usize, std::time::Duration)>> {
    let (version, bytes) = pack_body(share)?;
    let checksum = crc32fast::hash(&bytes);
    BENCHMARK_CANDIDATES
        .iter()
        .map(|&(name, candidate)| {
            let start = std::time::Instant::now();
            let code = frame::encode(
                &bytes,
                version,
                checksum,
                candidate,
                positional::catalog_version()?,
            )?;
            Ok((name, code.len(), start.elapsed()))
        })
        .collect()
}
