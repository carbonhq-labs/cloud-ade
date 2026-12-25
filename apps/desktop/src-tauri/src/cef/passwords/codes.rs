//! Two-factor codes from a site's setup key (RFC 6238).

use ring::hmac;
use serde::Serialize;
use zeroize::Zeroizing;

struct Key {
    secret: Zeroizing<Vec<u8>>,
    hash: hmac::Algorithm,
    digits: u32,
    period: u64,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Code {
    pub code: String,
    pub period: u64,
    /// Seconds until the next one.
    pub left: u64,
}

/// The code for a setup key at a time in Unix seconds.
pub fn at(setup: &str, now: u64) -> Option<Code> {
    let key = parse(setup)?;
    let mac = hmac::sign(&hmac::Key::new(key.hash, &key.secret), &(now / key.period).to_be_bytes());
    let mac = mac.as_ref();
    let from = usize::from(mac[mac.len() - 1] & 0xf);
    let number = u32::from_be_bytes(mac[from..from + 4].try_into().ok()?) & 0x7fff_ffff;
    let code = format!("{:0width$}", number % 10u32.pow(key.digits), width = key.digits as usize);
    Some(Code { code, period: key.period, left: key.period - now % key.period })
}

/// Reads a setup key as a site shows it: the bare letters, or the
/// `otpauth://` link its QR code holds.
fn parse(setup: &str) -> Option<Key> {
    let mut key = Key { secret: Zeroizing::default(), hash: hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, digits: 6, period: 30 };
    let setup = setup.trim();
    if !setup.contains("://") {
        key.secret = base32(setup)?;
        return Some(key);
    }
    let url = tauri::Url::parse(setup).ok().filter(|u| u.scheme() == "otpauth" && u.host_str() == Some("totp"))?;
    for (name, value) in url.query_pairs() {
        match &*name {
            "secret" => key.secret = base32(&value)?,
            "digits" => key.digits = value.parse().ok().filter(|d| (6..=8).contains(d))?,
            "period" => key.period = value.parse().ok().filter(|p| (1..=300).contains(p))?,
            "algorithm" => {
                key.hash = match value.to_ascii_uppercase().as_str() {
                    "SHA1" => hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
                    "SHA256" => hmac::HMAC_SHA256,
                    "SHA512" => hmac::HMAC_SHA512,
                    _ => return None,
                }
            }
            _ => {}
        }
    }
    (!key.secret.is_empty()).then_some(key)
}

fn base32(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    let mut out = Zeroizing::new(Vec::new());
    let (mut held, mut bits) = (0u32, 0);
    for c in text.bytes().filter(|c| !matches!(c, b' ' | b'-' | b'=')) {
        let value = match c.to_ascii_uppercase() {
            c @ b'A'..=b'Z' => c - b'A',
            c @ b'2'..=b'7' => c - b'2' + 26,
            _ => return None,
        };
        held = (held << 5) | u32::from(value);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
            held &= (1 << bits) - 1;
        }
    }
    // Sites hand out 10 bytes or more. Less is something else typed in here.
    (out.len() >= 10).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The RFC's own secrets and answers.
    #[test]
    fn codes_match_the_rfc() {
        let sha1 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        let link = |hash: &str, secret: &str| format!("otpauth://totp/Site:ada?secret={secret}&algorithm={hash}&digits=8");
        let sha256 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
        for (setup, now, code) in [
            (link("SHA1", sha1), 59, "94287082"),
            (link("SHA1", sha1), 1_111_111_109, "07081804"),
            (link("SHA256", sha256), 59, "46119246"),
            (link("SHA256", sha256), 20_000_000_000, "77737706"),
        ] {
            assert_eq!(at(&setup, now).unwrap().code, code);
        }
        assert_eq!(at("gezd gnbv gy3t qojq gezd gnbv gy3t qojq", 59).unwrap(), Code { code: "287082".into(), period: 30, left: 1 });
    }

    #[test]
    fn what_is_not_a_setup_key_is_refused() {
        for no in ["", "123456", "hunter2", "https://example.com", "otpauth://hotp/a?secret=GEZDGNBVGY3TQOJQ", "otpauth://totp/a", "otpauth://totp/a?secret=GEZDGNBVGY3TQOJQ&period=0"] {
            assert!(at(no, 59).is_none(), "{no}");
        }
    }
}
