//! Base64 for asset bodies (stored without a `data:` prefix) and data URLs.

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};

pub fn encode(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

/// URL-safe, without padding (base64url), as handoff tokens use.
pub fn encode_url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Standard or URL-safe alphabet; whitespace and padding are skipped.
pub fn decode(s: &str) -> Option<Vec<u8>> {
    // Large embedded images normally use standard padded base64. Keep accepting
    // the mixed alphabets, optional padding and whitespace of older documents.
    let mut out = Vec::new();
    if STANDARD.decode_vec(s, &mut out).is_ok() {
        return Some(out);
    }
    out.clear();
    let mut buf = 0u32;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b'\n' | b'\r' | b' ' => continue,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}
