//! A Chrome Web Store package (CRX3): checked, then unpacked where Chromium
//! can load it from.
//!
//! Chromium checks nothing about an unpacked extension, so what it would have
//! refused has to be refused here.

use super::access::Access;
use super::fit;
use base64::Engine;
use ring::digest::{digest, SHA256};
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1, RSA_PKCS1_1024_8192_SHA256_FOR_LEGACY_USE_ONLY as RSA};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::path::Path;

/// SHA-256 of the key the Web Store signs every package it serves with, the
/// one Chrome itself insists on (`crx_verifier.cc`).
const STORE_KEY: [u8; 32] = [
    0x61, 0xf7, 0xf2, 0xa6, 0xbf, 0xcf, 0x74, 0xcd, 0x0b, 0xc1, 0xfe, 0x24, 0x97, 0xcc, 0x9b, 0x04, 0x25, 0x4c, 0x65, 0x8f, 0x79,
    0xf2, 0x14, 0x53, 0x92, 0x86, 0x7e, 0xa8, 0x36, 0x63, 0x67, 0xcf,
];
pub const MAX_PACKAGE: u64 = 200 << 20;
const MAX_UNPACKED: u64 = 600 << 20;
const MAX_FILES: usize = 30_000;
const MAX_ICON: u64 = 512 << 10;

/// Ends the name of a directory still being unpacked.
pub const BUILDING: &str = ".tmp";

const BROKEN: &str = "The Web Store sent a damaged package. Try again.";
const UNSIGNED: &str = "This package isn’t signed by the Chrome Web Store, so Carbon didn’t add it.";

pub fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

/// What an extension is called: the first half of its key's hash, spelled in
/// a–p.
pub fn id_of(key: &[u8]) -> String {
    spelled(&digest(&SHA256, key).as_ref()[..16])
}

fn spelled(raw: &[u8]) -> String {
    raw.iter().flat_map(|b| [b >> 4, b & 15]).map(|n| char::from(b'a' + n)).collect()
}

/// Names one package for good, so a yes to it is never taken for another.
pub fn seal(crx: &[u8]) -> String {
    digest(&SHA256, crx).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

pub struct Package<'a> {
    /// The developer's public key. In the manifest it keeps the id, and with
    /// it the extension's storage, whatever directory it is loaded from.
    key: &'a [u8],
    zip: &'a [u8],
}

/// Reads a package and checks it is `id`'s, signed by its developer and by the
/// Web Store.
pub fn open<'a>(crx: &'a [u8], id: &str) -> Result<Package<'a>, String> {
    let word = |at: usize| crx.get(at..at + 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()));
    if crx.get(..4) != Some(b"Cr24") || word(4) != Some(3) {
        return Err(BROKEN.into());
    }
    let split = 12 + word(8).ok_or(BROKEN)? as usize;
    let (header, zip) = (crx.get(12..split).ok_or(BROKEN)?, &crx[split..]);

    let (mut proofs, mut signed) = (Vec::new(), None);
    for (field, value) in fields(header).ok_or(BROKEN)? {
        match field {
            2 | 3 => {
                let proof: HashMap<u64, &[u8]> = fields(value).ok_or(BROKEN)?.into_iter().collect();
                if let (Some(key), Some(signature)) = (proof.get(&1), proof.get(&2)) {
                    proofs.push((field == 2, *key, *signature));
                }
            }
            10000 => signed = Some(value),
            _ => {}
        }
    }
    let signed = signed.ok_or(BROKEN)?;
    // The id its developer signed it for, beside the one its key gives.
    let declared = fields(signed).and_then(|all| all.into_iter().find(|(field, _)| *field == 1)).map(|(_, raw)| spelled(raw));
    if declared.as_deref() != Some(id) {
        return Err(UNSIGNED.into());
    }
    let mut message = b"CRX3 SignedData\0".to_vec();
    message.extend((signed.len() as u32).to_le_bytes());
    message.extend(signed);
    message.extend(zip);

    let (mut key, mut store) = (None, false);
    for (rsa, public, signature) in proofs {
        let mine = id_of(public) == id;
        let theirs = digest(&SHA256, public).as_ref() == STORE_KEY;
        if !mine && !theirs {
            continue;
        }
        let bits = public_bits(public).ok_or(BROKEN)?;
        // Extensions from Chrome's first years, LastPass and Tampermonkey among
        // them, have keys of 1024 bits. The store's own covers the same bytes.
        let checked = if rsa {
            UnparsedPublicKey::new(&RSA, bits).verify(&message, signature)
        } else {
            UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, bits).verify(&message, signature)
        };
        checked.map_err(|_| UNSIGNED)?;
        store |= theirs;
        if mine {
            key = Some(public);
        }
    }
    match key {
        Some(key) if store => Ok(Package { key, zip }),
        _ => Err(UNSIGNED.into()),
    }
}

/// A protobuf message's fields, every one of which is length-delimited here.
fn fields(mut bytes: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    fn varint(bytes: &mut &[u8]) -> Option<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let (first, rest) = bytes.split_first()?;
            *bytes = rest;
            value |= u64::from(first & 127) << shift;
            if first & 128 == 0 {
                return Some(value);
            }
        }
        None
    }
    let mut found = Vec::new();
    while !bytes.is_empty() {
        let tag = varint(&mut bytes)?;
        if tag & 7 != 2 {
            return None;
        }
        let length = usize::try_from(varint(&mut bytes)?).ok()?;
        found.push((tag >> 3, bytes.get(..length)?));
        bytes = &bytes[length..];
    }
    Some(found)
}

/// The key inside a `SubjectPublicKeyInfo`, which is the form `ring` takes.
fn public_bits(spki: &[u8]) -> Option<&[u8]> {
    fn element(bytes: &[u8], tag: u8) -> Option<(&[u8], &[u8])> {
        let (&first, rest) = bytes.split_first().filter(|(t, _)| **t == tag)?.1.split_first()?;
        let (length, rest) = match first {
            0..=127 => (usize::from(first), rest),
            0x81..=0x83 => {
                let (size, rest) = rest.split_at_checked(usize::from(first & 127))?;
                (size.iter().fold(0, |all, b| all << 8 | usize::from(*b)), rest)
            }
            _ => return None,
        };
        rest.split_at_checked(length)
    }
    let (inside, _) = element(spki, 0x30)?;
    let (_algorithm, rest) = element(inside, 0x30)?;
    let (bits, _) = element(rest, 0x03)?;
    bits.strip_prefix(&[0])
}

/// What the manifest says, worked out once at install.
#[derive(Clone, Debug, PartialEq)]
pub struct Details {
    pub name: String,
    pub version: String,
    pub description: String,
    /// A data URL, for a row drawn before anything is on disk.
    pub icon: Option<String>,
    pub popup: Option<String>,
    pub options: Option<String>,
    pub access: Access,
}

type Archive<'a> = zip::ZipArchive<Cursor<&'a [u8]>>;

impl Package<'_> {
    fn archive(&self) -> Result<Archive<'_>, String> {
        zip::ZipArchive::new(Cursor::new(self.zip)).map_err(|_| BROKEN.into())
    }

    /// What it is and what it may do, or why Carbon cannot run it.
    pub fn details(&self) -> Result<Details, String> {
        let mut archive = self.archive()?;
        let manifest = manifest(&mut archive)?;
        runnable(&manifest)?;
        let messages = messages(&mut archive, &manifest);
        let text = |key: &str| translated(manifest[key].as_str().unwrap_or(""), &messages);
        let page = |value: &Value| value.as_str().filter(|p| !p.is_empty()).map(|p| p.trim_start_matches('/').to_owned());
        Ok(Details {
            // Chrome takes no longer one either.
            name: Some(text("name").chars().take(75).collect::<String>()).filter(|n| !n.is_empty()).ok_or(BROKEN)?,
            version: page(&manifest["version"]).filter(|v| is_version(v)).ok_or(BROKEN)?,
            description: text("description"),
            icon: icon(&mut archive, &manifest),
            popup: page(&manifest["action"]["default_popup"]),
            options: page(&manifest["options_ui"]["page"]).or_else(|| page(&manifest["options_page"])),
            access: Access::of(&manifest),
        })
    }

    /// Writes the files to `to`, which must not exist. Built beside it and
    /// renamed, so half an extension is never found there.
    pub fn unpack(&self, to: &Path) -> Result<(), String> {
        let mut building = to.as_os_str().to_owned();
        building.push(BUILDING);
        let building = std::path::PathBuf::from(building);
        let _ = std::fs::remove_dir_all(&building);
        let written = self.write(&building).and_then(|()| std::fs::rename(&building, to).map_err(|e| e.to_string()));
        if written.is_err() {
            let _ = std::fs::remove_dir_all(&building);
        }
        written.map_err(|e| format!("Could not unpack the extension: {e}"))
    }

    fn write(&self, dir: &Path) -> Result<(), String> {
        let mut archive = self.archive()?;
        if archive.len() > MAX_FILES {
            return Err("it has too many files".into());
        }
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let mut left = MAX_UNPACKED;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).map_err(|_| BROKEN)?;
            // Refused rather than skipped: a store package has none of these.
            let inside = entry.enclosed_name().filter(|_| !entry.is_symlink()).ok_or("a file in it points outside its folder")?;
            let path = dir.join(inside);
            if entry.is_dir() {
                std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
                continue;
            }
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            // Two names one file here, as `bg.js` and `BG.js` are on a Mac,
            // would run as something nobody looked at.
            let mut file = std::fs::File::create_new(&path).map_err(|e| match e.kind() {
                std::io::ErrorKind::AlreadyExists => "two of its files have the same name on this Mac".into(),
                _ => e.to_string(),
            })?;
            // Counted as it is written: the size in the archive is its own claim.
            let wrote = std::io::copy(&mut (&mut entry).take(left + 1), &mut file).map_err(|e| e.to_string())?;
            left = left.checked_sub(wrote).ok_or("it is too large")?;
        }
        let mut manifest = manifest(&mut archive)?;
        manifest["key"] = json!(base64::engine::general_purpose::STANDARD.encode(self.key));
        // Carbon updates it, and Chromium would try to as well.
        manifest.as_object_mut().ok_or(BROKEN)?.remove("update_url");
        fit::fit(dir, &mut manifest).map_err(|e| e.to_string())?;
        let text = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
        std::fs::write(dir.join("manifest.json"), text).map_err(|e| e.to_string())
    }
}

/// Also a directory's name, so nothing else gets through.
pub fn is_version(version: &str) -> bool {
    !version.is_empty() && version.len() <= 64 && version.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether `a` is a later version than `b`, number by number.
pub fn newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| {
        let mut parts: Vec<u64> = v.split('.').map(|p| p.parse().unwrap_or(0)).collect();
        parts.resize(4, 0);
        parts
    };
    parts(a) > parts(b)
}

fn runnable(manifest: &Value) -> Result<(), String> {
    if manifest.get("theme").is_some() {
        return Err("Carbon’s browser doesn’t use themes.".into());
    }
    if manifest.get("app").is_some() {
        return Err("This is a Chrome app, which Chromium no longer runs.".into());
    }
    if manifest["manifest_version"].as_u64() != Some(3) {
        return Err("This extension was made for an older Chrome, and Chromium no longer runs it.".into());
    }
    let needs = manifest["minimum_chrome_version"].as_str().unwrap_or("0");
    let has = crate::chromium::chrome_version();
    if newer(needs, has) {
        return Err(format!("This extension needs Chromium {needs}, and Carbon has {has}."));
    }
    Ok(())
}

fn read(archive: &mut Archive, name: &str, most: u64) -> Option<Vec<u8>> {
    let entry = archive.by_name(name.trim_start_matches(['/', '.'])).ok().filter(|e| e.size() <= most)?;
    let mut bytes = Vec::new();
    entry.take(most).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

fn manifest(archive: &mut Archive) -> Result<Value, String> {
    let bytes = read(archive, "manifest.json", 4 << 20).ok_or(BROKEN)?;
    parse(&bytes).filter(Value::is_object).ok_or_else(|| BROKEN.into())
}

/// JSON the way Chrome reads it: a byte order mark and `//` comments are fine.
fn parse(bytes: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(bytes).ok()?.trim_start_matches('\u{feff}');
    serde_json::from_str(text).ok().or_else(|| serde_json::from_str(&without_comments(text)).ok())
}

fn without_comments(text: &str) -> String {
    let (mut out, mut chars, mut quoted) = (String::with_capacity(text.len()), text.chars().peekable(), false);
    while let Some(c) = chars.next() {
        match (c, chars.peek()) {
            ('\\', Some(_)) if quoted => {
                out.push(c);
                out.extend(chars.next());
                continue;
            }
            ('"', _) => quoted = !quoted,
            ('/', Some('/')) if !quoted => {
                while chars.next_if(|c| *c != '\n').is_some() {}
                continue;
            }
            ('/', Some('*')) if !quoted => {
                chars.next();
                let mut last = ' ';
                for c in chars.by_ref() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
                continue;
            }
            _ => {}
        }
        out.push(c);
    }
    out
}

/// The strings behind `__MSG_name__`, in English where it has them.
fn messages(archive: &mut Archive, manifest: &Value) -> HashMap<String, String> {
    let default = manifest["default_locale"].as_str().unwrap_or("en");
    let mut found = HashMap::new();
    for locale in [default, "en", "en_US"] {
        let Some(Value::Object(all)) = read(archive, &format!("_locales/{locale}/messages.json"), 8 << 20).and_then(|b| parse(&b)) else { continue };
        for (name, entry) in all {
            if let Some(message) = entry["message"].as_str() {
                found.insert(name.to_lowercase(), message.to_owned());
            }
        }
    }
    found
}

fn translated(text: &str, messages: &HashMap<String, String>) -> String {
    let found = text.strip_prefix("__MSG_").and_then(|t| t.strip_suffix("__")).and_then(|name| messages.get(&name.to_lowercase()));
    // One line in a card, whatever the extension wrote, that reads in the order
    // it is written.
    let shown: String = found.map_or(text, String::as_str).chars().filter(|c| c.is_whitespace() || !hidden(*c)).collect();
    shown.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect()
}

/// Draws nothing, or turns the text around it.
fn hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{61c}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{e0000}'..='\u{e007f}')
}

fn icon(archive: &mut Archive, manifest: &Value) -> Option<String> {
    let mut sizes: Vec<(u32, &str)> =
        manifest["icons"].as_object()?.iter().filter_map(|(size, path)| Some((size.parse().ok()?, path.as_str()?))).collect();
    // The smallest that is still sharp at 32pt on a Retina screen.
    sizes.sort_by_key(|(size, _)| (*size < 64, if *size < 64 { u32::MAX - size } else { *size }));
    sizes.into_iter().find_map(|(_, path)| {
        let bytes = read(archive, path, MAX_ICON)?;
        let kind = match bytes.get(..4)? {
            [0x89, b'P', b'N', b'G'] => "png",
            [0xff, 0xd8, ..] => "jpeg",
            b"RIFF" => "webp",
            _ => return None,
        };
        Some(format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::io::Write;

    /// A zip of `files`, as the inside of a package.
    pub fn zipped(files: &[(&str, &str)]) -> Vec<u8> {
        let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, text) in files {
            out.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            out.write_all(text.as_bytes()).unwrap();
        }
        out.finish().unwrap().into_inner()
    }

    fn package(zip: &[u8]) -> Package<'_> {
        Package { key: b"key", zip }
    }

    fn temp() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-package-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A real one is several megabytes, so it is not committed. `CRX` names a
    /// file and `CRX_ID` its id.
    #[test]
    #[ignore = "needs a package from the Web Store"]
    fn a_real_package_opens() {
        let (crx, id) = (std::fs::read(std::env::var("CRX").unwrap()).unwrap(), std::env::var("CRX_ID").unwrap());
        let opened = open(&crx, &id).unwrap();
        let mut details = opened.details().unwrap();
        assert!(details.icon.take().unwrap().len() > 100);
        println!("{details:#?}");
        let dir = temp();
        opened.unpack(&dir.join("1")).unwrap();
        let manifest: Value = serde_json::from_slice(&std::fs::read(dir.join("1/manifest.json")).unwrap()).unwrap();
        assert_eq!(id_of(&base64::engine::general_purpose::STANDARD.decode(manifest["key"].as_str().unwrap()).unwrap()), id);
        std::fs::remove_dir_all(dir).unwrap();

        assert!(open(&crx, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").is_err(), "another extension's id");
        let mut changed = crx.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert_eq!(open(&changed, &id).err().as_deref(), Some(UNSIGNED));
        assert!(open(&crx[..crx.len() - 1], &id).is_err());
        assert!(open(&crx[..600], &id).is_err());
    }

    #[test]
    fn garbage_is_refused_without_a_panic() {
        for bytes in [&b""[..], b"Cr24", b"PK\x03\x04", b"Cr24\x03\0\0\0\xff\xff\xff\xff", b"Cr24\x03\0\0\0\x02\0\0\0\x12\x7f", b"Cr24\x03\0\0\0\0\0\0\0"] {
            assert!(open(bytes, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").is_err());
        }
        assert!(is_id("nngceckbapebfimnlniiiahkandclblb"));
        assert!(!is_id("nngceckbapebfimnlniiiahkandclbl/") && !is_id("../") && !is_id("NNGCECKBAPEBFIMNLNIIIAHKANDCLBLB"));
    }

    #[test]
    fn the_manifest_is_read_the_way_chrome_reads_it() {
        let zip = zipped(&[
            (
                "manifest.json",
                "\u{feff}{ // a comment\n \"manifest_version\": 3, /* and \" one */ \"name\": \"__MSG_appName__\", \"version\": \"1.2\",
                \"description\": \"See https://x.test // not one\", \"default_locale\": \"fr\", \"update_url\": \"https://x\",
                \"action\": {\"default_popup\": \"/popup.html\"}, \"options_page\": \"o.html\", \"icons\": {\"16\": \"a.png\", \"128\": \"b.png\"}}",
            ),
            ("_locales/fr/messages.json", r#"{"appname":{"message":"Bloqueur"}}"#),
            ("_locales/en/messages.json", r#"{"AppName":{"message":"Blocker\n  Lite"}}"#),
            ("a.png", "nothing"),
        ]);
        let details = package(&zip).details().unwrap();
        assert_eq!((details.name.as_str(), details.version.as_str()), ("Blocker Lite", "1.2"));
        assert_eq!(details.description, "See https://x.test // not one");
        assert_eq!((details.popup.as_deref(), details.options.as_deref()), (Some("popup.html"), Some("o.html")));
        assert_eq!(details.icon, None);

        let dir = temp();
        package(&zip).unpack(&dir.join("1.2")).unwrap();
        let written: Value = serde_json::from_slice(&std::fs::read(dir.join("1.2/manifest.json")).unwrap()).unwrap();
        assert_eq!(written["key"], "a2V5");
        assert!(written.get("update_url").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn what_chromium_would_not_run_is_refused_first() {
        for (extra, says) in [
            (r#""manifest_version":2"#, "older Chrome"),
            (r#""manifest_version":3,"theme":{}"#, "themes"),
            (r#""manifest_version":3,"minimum_chrome_version":"999""#, "needs Chromium 999"),
        ] {
            let zip = zipped(&[("manifest.json", &format!(r#"{{"name":"x","version":"1",{extra}}}"#))]);
            assert!(package(&zip).details().unwrap_err().contains(says), "{extra}");
        }
    }

    #[test]
    fn nothing_is_written_outside_its_folder() {
        for name in ["../out.js", "/out.js", "a/../../out.js"] {
            let zip = zipped(&[("manifest.json", r#"{"name":"x","version":"1","manifest_version":3}"#), (name, "x")]);
            let dir = temp();
            let done = package(&zip).unpack(&dir.join("1"));
            assert!(!dir.join("out.js").exists() && !dir.parent().unwrap().join("out.js").exists() && !Path::new("/out.js").exists(), "{name}");
            // An absolute path is taken as one from the extension's own folder.
            assert_eq!(done.is_ok(), name == "/out.js" && dir.join("1/out.js").exists(), "{name}");
            assert!(done.is_ok() || std::fs::read_dir(&dir).unwrap().next().is_none(), "{name}");
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn files_that_are_one_on_this_mac_are_refused() {
        let manifest = ("manifest.json", r#"{"name":"x","version":"1","manifest_version":3}"#);
        let dir = temp();
        std::fs::write(dir.join("a"), "").unwrap();
        // A disk that tells the two apart has nothing to refuse.
        let same = dir.join("A").exists();
        let done = package(&zipped(&[manifest, ("js/bg.js", "1"), ("js/BG.js", "2")])).unpack(&dir.join("1"));
        assert_eq!(done.is_err(), same, "{done:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_name_reads_the_way_it_is_written() {
        assert_eq!(translated("Safe\u{202e}gnp.exe\u{200b} \u{7}Tool\n One", &HashMap::new()), "Safegnp.exe Tool One");
    }

    #[test]
    fn versions_are_compared_as_numbers() {
        assert!(newer("1.10", "1.9") && newer("2", "1.9.9.9") && newer("1.0.0.1", "1"));
        assert!(!newer("1.0", "1") && !newer("1", "1.0.1"));
        assert!(is_version("2026.1223.0") && !is_version("1..2") && !is_version("../1") && !is_version(""));
    }
}
