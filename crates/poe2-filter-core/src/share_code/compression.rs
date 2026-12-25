//! Compression streams, static PoE2 domain dictionary, and shared CRC32 verification.

use super::{INFLATED_TOO_LARGE, MAX_JSON};
use crate::engine::Result;
use brotli::{
    enc::BrotliEncoderParams, BrotliCompress, BrotliDecompressStream, BrotliResult, BrotliState,
    HeapAlloc,
};
#[cfg(any(test, feature = "test-helpers"))]
use flate2::write::DeflateEncoder;
use flate2::{
    Compress, Compression as DeflateLevel, Decompress, FlushCompress, FlushDecompress, Status,
};
#[cfg(any(test, feature = "test-helpers"))]
use std::io::Write;

const INVALID_COMPRESSED_DATA: &str = "分享码压缩数据损坏";

/// Static PoE2 filter domain dictionary for raw RFC 1951 DEFLATE sliding-window priming.
/// Kept strictly under 32 KiB and immutable across v3.0 / R1.0 revisions.
const STATIC_DICT_V1: &[u8] = b"\
\x00\xe6\x96\xb0\xe6\x96\xb9\xe6\xa1\x88\
\x00\xe4\xbb\xb7\xe6\xa0\xbc\xe6\xa1\xa3\
\x00\xe9\x80\x9a\xe8\xb4\xa7\
\x00\xe7\xa5\x9e\xe5\x9c\xa3\xe7\x9f\xb3\
\x00\xe5\xb4\x87\xe9\xab\x98\xe7\x9f\xb3\
\x00\xe6\xb7\xb7\xe6\xb2\x8c\xe7\x9f\xb3\
\x00\xe5\x89\xa5\xe7\xa6\xbb\xe7\x9f\xb3\
\x00\xe6\x8d\xa2\xe7\x95\x8c\xe7\x9f\xb3\
\x00\xe5\xbc\x95\xe8\xb7\xaf\xe7\x9f\xb3\
\x00\xe4\xbc\xa0\xe5\xa5\x87\
\x00\xe9\xa6\x96\xe9\xa5\xb0\
\x00\xe6\x88\x92\xe6\x8c\x87\
\x00\xe9\xa1\xb9\xe9\x93\xbe\
\x00\xe8\x85\xb0\xe5\xb8\xa6\
\x00\xe8\x8d\xaf\xe6\xb0\xb4\
\x00\xe7\xac\xa6\xe6\x96\x87\
\x00\xe7\xb2\xbe\xe9\xab\x93\
\x00\xe7\xa2\x8e\xe7\x89\x87\
\x00\xe5\x8d\xb7\xe8\xbd\xb4\
\x00\xe9\x9a\x90\xe8\x97\x8f\
\x00\xe9\xab\x98\xe9\x98\xb6\
\x00\xe4\xbd\x8e\xe9\x98\xb6\
\x00\xe9\x80\x9f\xe5\x88\xb7\
\x00\xe5\xbc\x80\xe8\x8d\x92\
\x00\xe7\xbb\x88\xe5\xb1\x80\
\x00\xe8\x87\xaa\xe5\x8a\xa8\
\x00\xe7\x89\xa9\xe4\xbb\xb7\
\x00\xe8\xbf\x87\xe6\xbb\xa4\
\x00\xe9\x9f\xb3\xe6\x95\x88\
\x00\xe5\xae\x9a\xe5\x88\xb6\
\x00\xe5\x9f\xba\xe5\xba\x95\
\x00\xe5\xba\x95\xe5\xad\x90\
\x00\xe5\xa0\x86\xe5\x8f\xa0\
\x00\xe7\x89\xa9\xe7\xad\x89\
\x00\xe9\x89\xb4\xe5\xae\x9a\
\x00\xe6\x9c\xba\xe4\xbc\x9a\xe7\x9f\xb3\
\x00\xe5\x9f\xba\xe7\xa1\x80\xe8\xa7\x84\xe5\x88\x99\
\x00\xe8\x87\xaa\xe7\x94\xa8\
\x00\xe6\x95\x88\xe7\x8e\x87\
\x00.mp3\x00.wav\x00.ogg\x00.filter\
\x00NeverSink's filter 2 - \
\x00Class == \"Stackable Currency\"\
\x00BaseType == \"Gold\"\
\x00Class == \"Waystones\"\
\x00Rarity Unique\x00Rarity Rare\x00Rarity Magic\x00Rarity Normal\
\x00AreaLevel >= \x00ItemLevel >= \x00StackSize >= \x00WaystoneTier >= \
\x00Sockets >= \x00Quality >= \x00UnidentifiedItemTier >= \
\x00Corrupted True\x00Corrupted False\
\x00\"Rings\"\x00\"Amulets\"\x00\"Belts\"\x00\"Life Flasks\"\x00\"Mana Flasks\"\x00\"Charms\"\x00\"Jewels\"\
\x00\xff\xff\xff\x00\xff\x00\x00\x00\x00\x00\x00";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub(crate) enum Algorithm {
    Raw = 1,
    Brotli = 2,
    Deflate = 3,
    DeflateDict = 4,
}

impl Algorithm {
    pub(super) fn from_wire(value: u32) -> Option<Self> {
        match value {
            1 => Some(Self::Raw),
            2 => Some(Self::Brotli),
            3 => Some(Self::Deflate),
            _ => None,
        }
    }

    pub(crate) fn from_v3_bits(bits: u8) -> Option<Self> {
        match bits {
            0 => Some(Self::Raw),
            1 => Some(Self::DeflateDict),
            2 => Some(Self::Brotli),
            _ => None,
        }
    }

    pub(crate) fn to_v3_bits(self) -> Option<u8> {
        match self {
            Self::Raw => Some(0),
            Self::DeflateDict => Some(1),
            Self::Brotli => Some(2),
            Self::Deflate => None,
        }
    }
}

/// Encoder parameters are local policy. The algorithm alone is written on the wire.
#[derive(Clone, Copy)]
pub(crate) enum Encoder {
    Raw,
    Brotli {
        quality: i32,
        lgwin: i32,
    },
    #[cfg(any(test, feature = "test-helpers"))]
    Deflate(u32),
    DeflateDict,
}

impl Encoder {
    pub(crate) const fn brotli(quality: i32, lgwin: i32) -> Self {
        Self::Brotli { quality, lgwin }
    }

    pub(crate) fn algorithm(self) -> Algorithm {
        match self {
            Self::Raw => Algorithm::Raw,
            Self::Brotli { .. } => Algorithm::Brotli,
            #[cfg(any(test, feature = "test-helpers"))]
            Self::Deflate(_) => Algorithm::Deflate,
            Self::DeflateDict => Algorithm::DeflateDict,
        }
    }

    pub(crate) fn write_payload(self, bytes: &[u8], out: &mut Vec<u8>) -> Result<()> {
        match self {
            Self::Raw => {
                out.extend_from_slice(bytes);
                Ok(())
            }
            Self::Brotli { quality, lgwin } => {
                let params = BrotliEncoderParams {
                    quality,
                    lgwin,
                    size_hint: bytes.len(),
                    ..Default::default()
                };
                let mut input = bytes;
                BrotliCompress(&mut input, out, &params).map(|_| ())
            }
            #[cfg(any(test, feature = "test-helpers"))]
            Self::Deflate(level) => {
                let mut encoder = DeflateEncoder::new(out, DeflateLevel::new(level));
                encoder
                    .write_all(bytes)
                    .and_then(|_| encoder.finish().map(|_| ()))
            }
            Self::DeflateDict => return deflate_with_static_dict(bytes, out),
        }
        .map_err(|error| format!("无法压缩分享码: {error}"))
    }
}

fn deflate_with_static_dict(bytes: &[u8], out: &mut Vec<u8>) -> Result<()> {
    let mut compressor = Compress::new(DeflateLevel::best(), false);
    let mut discard = Vec::with_capacity(STATIC_DICT_V1.len() + 64);
    compressor
        .compress_vec(STATIC_DICT_V1, &mut discard, FlushCompress::Sync)
        .map_err(|error| format!("无法初始化分享码字典压缩: {error}"))?;
    if compressor.total_in() != STATIC_DICT_V1.len() as u64 {
        return Err("无法写入完整预设压缩字典".into());
    }
    let dict_in = compressor.total_in();
    let mut consumed = 0usize;
    loop {
        if out.capacity() - out.len() < 256 {
            out.reserve((bytes.len() - consumed).max(256));
        }
        let status = compressor
            .compress_vec(&bytes[consumed..], out, FlushCompress::Finish)
            .map_err(|error| format!("无法压缩分享码: {error}"))?;
        consumed = (compressor.total_in() - dict_in) as usize;
        match status {
            Status::StreamEnd => break,
            Status::Ok | Status::BufError => {
                out.reserve(512);
            }
        }
    }
    Ok(())
}

pub(crate) fn inflate(payload: &[u8], algorithm: Algorithm) -> Result<Vec<u8>> {
    let (checksum, stream) = payload
        .split_first_chunk::<4>()
        .ok_or("分享码压缩数据不完整")?;
    inflate_checked(*checksum, stream, algorithm, MAX_JSON)
}

pub(crate) fn inflate_checked(
    checksum: [u8; 4],
    stream: &[u8],
    algorithm: Algorithm,
    max_output: usize,
) -> Result<Vec<u8>> {
    let output = match algorithm {
        Algorithm::Raw => {
            if stream.len() > max_output {
                return Err(INFLATED_TOO_LARGE.into());
            }
            stream.to_vec()
        }
        Algorithm::Brotli => inflate_brotli(stream, max_output)?,
        Algorithm::Deflate => inflate_deflate(stream, max_output)?,
        Algorithm::DeflateDict => inflate_deflate_with_static_dict(stream, max_output)?,
    };
    if crc32fast::hash(&output) != u32::from_le_bytes(checksum) {
        return Err("分享码校验失败".into());
    }
    Ok(output)
}

fn inflate_brotli(stream: &[u8], max_output: usize) -> Result<Vec<u8>> {
    let mut state = BrotliState::new_strict(
        HeapAlloc::default(),
        HeapAlloc::default(),
        HeapAlloc::default(),
    );
    let mut output = vec![0; max_output + 1];
    let (mut input_left, mut input_offset) = (stream.len(), 0);
    let (mut output_left, mut output_offset) = (output.len(), 0);
    let mut total_out = 0;
    let status = BrotliDecompressStream(
        &mut input_left,
        &mut input_offset,
        stream,
        &mut output_left,
        &mut output_offset,
        &mut output,
        &mut total_out,
        &mut state,
    );
    if output_offset > max_output || matches!(status, BrotliResult::NeedsMoreOutput) {
        return Err(INFLATED_TOO_LARGE.into());
    }
    if !matches!(status, BrotliResult::ResultSuccess) || input_offset != stream.len() {
        return Err(INVALID_COMPRESSED_DATA.into());
    }
    output.truncate(output_offset);
    Ok(output)
}

fn inflate_deflate(stream: &[u8], max_output: usize) -> Result<Vec<u8>> {
    // Raw RFC 1951 DEFLATE, with no zlib or gzip wrapper.
    let mut decoder = Decompress::new(false);
    let mut output = vec![0; max_output + 1];
    let status = decoder.decompress(stream, &mut output, FlushDecompress::Finish);
    let output_size = decoder.total_out() as usize;
    if output_size > max_output {
        return Err(INFLATED_TOO_LARGE.into());
    }
    if !matches!(status, Ok(Status::StreamEnd)) || decoder.total_in() != stream.len() as u64 {
        return Err(INVALID_COMPRESSED_DATA.into());
    }
    output.truncate(output_size);
    Ok(output)
}

fn inflate_deflate_with_static_dict(stream: &[u8], max_output: usize) -> Result<Vec<u8>> {
    // Prime the RFC 1951 32 KiB window using a non-final stored block (BFINAL=0, BTYPE=00).
    let dict_len = STATIC_DICT_V1.len();
    let len_u16 = dict_len as u16;
    let nlen_u16 = !len_u16;
    let mut prefix = Vec::with_capacity(5 + dict_len);
    prefix.push(0x00);
    prefix.extend_from_slice(&len_u16.to_le_bytes());
    prefix.extend_from_slice(&nlen_u16.to_le_bytes());
    prefix.extend_from_slice(STATIC_DICT_V1);

    let mut decoder = Decompress::new(false);
    let mut dict_sink = vec![0u8; dict_len];
    let prime_status = decoder.decompress(&prefix, &mut dict_sink, FlushDecompress::None);
    if !matches!(prime_status, Ok(Status::Ok))
        || decoder.total_in() != prefix.len() as u64
        || decoder.total_out() != dict_len as u64
    {
        return Err(INVALID_COMPRESSED_DATA.into());
    }

    let mut output = vec![0u8; max_output + 1];
    let status = decoder.decompress(stream, &mut output, FlushDecompress::Finish);
    let output_size = (decoder.total_out() as usize).saturating_sub(dict_len);
    let stream_consumed = (decoder.total_in() as usize).saturating_sub(prefix.len());
    if output_size > max_output {
        return Err(INFLATED_TOO_LARGE.into());
    }
    if !matches!(status, Ok(Status::StreamEnd)) || stream_consumed != stream.len() {
        return Err(INVALID_COMPRESSED_DATA.into());
    }
    output.truncate(output_size);
    Ok(output)
}
