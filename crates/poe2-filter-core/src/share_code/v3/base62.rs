//! Linear-time canonical Base62 (`[0-9A-Za-z]`) armor using 32-byte (256-bit) blocks.
//!
//! Because `62^43 > 2^256`, every full 32-byte chunk maps injectively to 43 Base62 characters
//! (`256 / 43 = 5.9535 bits/char`, within 0.01% of theoretical `log2(62) = 5.9542`), and every
//! partial tail length `r in 1..=31` has a strictly unique character length `TAIL_CHARS[r]`.

use crate::engine::Result;
use crate::i18n::{current_locale, UiLocale};

const ALPHABET: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/// Exact minimal character width `ceil(r * 8 / log2(62))` for `r in 0..=32` bytes.
const TAIL_CHARS: [usize; 33] = [
    0, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15, 17, 18, 19, 21, 22, 23, 25, 26, 27, 29, 30, 31, 33,
    34, 35, 37, 38, 39, 41, 42, 43,
];

const BLOCK_BYTES: usize = 32;
const BLOCK_CHARS: usize = 43;

pub(crate) fn encode(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let full_blocks = bytes.len() / BLOCK_BYTES;
    let rem_bytes = bytes.len() % BLOCK_BYTES;
    let total_chars = full_blocks * BLOCK_CHARS + TAIL_CHARS[rem_bytes];
    let mut out = Vec::with_capacity(total_chars);

    for chunk in bytes.chunks_exact(BLOCK_BYTES) {
        encode_chunk(chunk, BLOCK_CHARS, &mut out);
    }
    if rem_bytes > 0 {
        encode_chunk(&bytes[full_blocks * BLOCK_BYTES..], TAIL_CHARS[rem_bytes], &mut out);
    }
    String::from_utf8(out).expect("Base62 alphabet is pure ASCII")
}

pub(crate) fn decode(encoded: &str, max_bytes: usize, is_rule_code: bool) -> Result<Vec<u8>> {
    if encoded.is_empty() {
        return Err(err_invalid_base62(is_rule_code));
    }
    let max_chars = (max_bytes / BLOCK_BYTES) * BLOCK_CHARS + TAIL_CHARS[max_bytes % BLOCK_BYTES] + 1;
    if encoded.len() > max_chars {
        return Err(err_too_large(is_rule_code));
    }
    let raw_chars = encoded.as_bytes();
    for &ch in raw_chars {
        if decode_char(ch).is_none() {
            return Err(err_invalid_base62(is_rule_code));
        }
    }

    let full_blocks = raw_chars.len() / BLOCK_CHARS;
    let rem_chars = raw_chars.len() % BLOCK_CHARS;
    let rem_bytes = if rem_chars == 0 {
        0
    } else {
        TAIL_CHARS[1..BLOCK_BYTES]
            .iter()
            .position(|&chars| chars == rem_chars)
            .map(|idx| idx + 1)
            .ok_or_else(|| err_invalid_base62(is_rule_code))?
    };

    let total_bytes = full_blocks * BLOCK_BYTES + rem_bytes;
    if total_bytes > max_bytes {
        return Err(err_too_large(is_rule_code));
    }

    let mut out = Vec::with_capacity(total_bytes);
    for chunk in raw_chars.chunks_exact(BLOCK_CHARS) {
        decode_chunk(chunk, BLOCK_BYTES, is_rule_code, &mut out)?;
    }
    if rem_bytes > 0 {
        decode_chunk(
            &raw_chars[full_blocks * BLOCK_CHARS..],
            rem_bytes,
            is_rule_code,
            &mut out,
        )?;
    }
    Ok(out)
}

fn encode_chunk(chunk: &[u8], char_len: usize, out: &mut Vec<u8>) {
    // Big-endian bytes inside `buf[0..chunk.len()]`; repeated division by 62 extracts least-significant digits first.
    let mut buf = [0u8; BLOCK_BYTES];
    buf[..chunk.len()].copy_from_slice(chunk);
    let mut digits = [b'0'; BLOCK_CHARS];
    let mut first_nonzero = 0usize;
    let len = chunk.len();

    for slot in (0..char_len).rev() {
        let mut rem = 0u32;
        while first_nonzero < len && buf[first_nonzero] == 0 {
            first_nonzero += 1;
        }
        for b in &mut buf[first_nonzero..len] {
            let acc = (rem << 8) | u32::from(*b);
            *b = (acc / 62) as u8;
            rem = acc % 62;
        }
        digits[slot] = ALPHABET[rem as usize];
    }
    out.extend_from_slice(&digits[..char_len]);
}

fn decode_chunk(chars: &[u8], byte_len: usize, is_rule_code: bool, out: &mut Vec<u8>) -> Result<()> {
    // Accumulate base-62 big-endian digits into little-endian bytes `acc[0..byte_len]`; reject overflow > 2^(8*byte_len)-1.
    let mut acc = [0u8; BLOCK_BYTES];
    for &ch in chars {
        let digit = u32::from(decode_char(ch).ok_or_else(|| err_invalid_base62(is_rule_code))?);
        let mut carry = digit;
        for b in &mut acc[..byte_len] {
            let val = u32::from(*b) * 62 + carry;
            *b = (val & 0xff) as u8;
            carry = val >> 8;
        }
        if carry != 0 {
            return Err(err_invalid_base62(is_rule_code));
        }
    }
    for i in (0..byte_len).rev() {
        out.push(acc[i]);
    }
    Ok(())
}

#[inline]
const fn decode_char(ch: u8) -> Option<u8> {
    match ch {
        b'0'..=b'9' => Some(ch - b'0'),
        b'A'..=b'Z' => Some(ch - b'A' + 10),
        b'a'..=b'z' => Some(ch - b'a' + 36),
        _ => None,
    }
}

fn err_invalid_base62(is_rule_code: bool) -> String {
    match (current_locale(), is_rule_code) {
        (UiLocale::ZhCn, false) => "分享码不是有效的 Base62 编码".into(),
        (UiLocale::ZhTw, false) => "分享碼不是有效的 Base62 編碼".into(),
        (UiLocale::EnUs, false) => "Share code is not valid Base62".into(),
        (UiLocale::ZhCn, true) => "规则码不是有效的 Base62 编码".into(),
        (UiLocale::ZhTw, true) => "規則碼不是有效的 Base62 編碼".into(),
        (UiLocale::EnUs, true) => "Rule code is not valid Base62".into(),
    }
}

fn err_too_large(is_rule_code: bool) -> String {
    match (current_locale(), is_rule_code) {
        (UiLocale::ZhCn, false) => "分享码过大".into(),
        (UiLocale::ZhTw, false) => "分享碼過大".into(),
        (UiLocale::EnUs, false) => "Share code is too large".into(),
        (UiLocale::ZhCn, true) => "规则码过大".into(),
        (UiLocale::ZhTw, true) => "規則碼過大".into(),
        (UiLocale::EnUs, true) => "Rule code is too large".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_every_tail_length_and_leading_zeros() {
        for len in 1..=96 {
            let zeros = vec![0u8; len];
            let enc_zeros = encode(&zeros);
            assert!(enc_zeros.bytes().all(|b| b == b'0'));
            assert_eq!(decode(&enc_zeros, 128, false).unwrap(), zeros);

            let ones = vec![0xffu8; len];
            let enc_ones = encode(&ones);
            assert_eq!(decode(&enc_ones, 128, false).unwrap(), ones);

            let patterned: Vec<u8> = (0..len).map(|i| ((i * 73 + 19) & 0xff) as u8).collect();
            let enc = encode(&patterned);
            assert!(enc.bytes().all(|b| b.is_ascii_alphanumeric()));
            assert_eq!(decode(&enc, 128, false).unwrap(), patterned);
        }
    }

    #[test]
    fn rejects_invalid_chars_bad_remainders_and_overflow_blocks() {
        assert!(decode("", 128, false).is_err());
        assert!(decode("A", 128, false).is_err()); // rem_chars == 1 is impossible
        assert!(decode("AAAA", 128, false).is_err()); // rem_chars == 4 is impossible
        assert!(decode("AB.CD", 128, false).is_err());
        assert!(decode("AB_CD", 128, false).is_err());
        assert!(decode("AB-CD", 128, false).is_err());
        // "zz" = 61*62 + 61 = 3843 > 255 for 1-byte tail
        assert!(decode("zz", 128, false).is_err());
        // 43 'z's = 62^43 - 1 > 2^256 - 1 for 32-byte block
        assert!(decode(&"z".repeat(43), 128, false).is_err());
    }
}
