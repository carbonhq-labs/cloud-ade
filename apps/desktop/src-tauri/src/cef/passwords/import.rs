//! Reads the logins and cookies another Chromium browser on this Mac holds.
//!
//! **Only ever from a copy**, so the other browser can stay open, and only
//! after the reader picks it: reading its key from the Keychain is what makes
//! macOS ask them, and nothing here runs before that.
//!
//! macOS's own `sqlite3` reads the files, rather than a SQLite in the app for
//! something done once.

use super::vault::{origin_of, Login};
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

/// A browser's folder under Application Support and its Keychain name.
struct Family {
    name: &'static str,
    folder: &'static str,
    account: &'static str,
}

const FAMILIES: [Family; 6] = [
    Family { name: "Chrome", folder: "Google/Chrome", account: "Chrome" },
    Family { name: "Arc", folder: "Arc/User Data", account: "Arc" },
    Family { name: "Brave", folder: "BraveSoftware/Brave-Browser", account: "Brave" },
    Family { name: "Edge", folder: "Microsoft Edge", account: "Microsoft Edge" },
    Family { name: "Vivaldi", folder: "Vivaldi", account: "Vivaldi" },
    Family { name: "Chromium", folder: "Chromium", account: "Chromium" },
];

/// One profile the reader can import from.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Source {
    pub browser: &'static str,
    /// The profile's folder, handed back to pick it.
    pub profile: String,
    /// What the reader named it.
    pub label: String,
}

pub struct Cookie {
    pub domain: String,
    pub name: String,
    pub value: Zeroizing<String>,
    pub path: String,
    /// Microseconds since 1601, Chromium's own clock and CEF's. 0 lasts until
    /// the browser closes.
    pub expires: i64,
    pub secure: bool,
    pub http_only: bool,
    /// Chromium's numbers: -1 unset, 0 none, 1 lax, 2 strict.
    pub same_site: i32,
}

/// The browsers here with a profile that holds logins or cookies.
pub fn sources(support: &Path) -> Vec<Source> {
    FAMILIES.iter().flat_map(|f| profiles(support, f)).collect()
}

fn profiles(support: &Path, family: &Family) -> Vec<Source> {
    let root = support.join(family.folder);
    let state: serde_json::Value =
        std::fs::read(root.join("Local State")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let Ok(entries) = std::fs::read_dir(&root) else { return Vec::new() };
    let mut found: Vec<Source> = entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| is_profile(name) && ["Login Data", "Cookies"].iter().any(|f| root.join(name).join(f).exists()))
        .map(|profile| {
            let label = state["profile"]["info_cache"][&profile]["name"].as_str().unwrap_or(&profile).to_string();
            Source { browser: family.name, profile, label }
        })
        .collect();
    found.sort_by(|a, b| a.profile.cmp(&b.profile));
    found
}

/// The name comes back from the frontend and is joined to a path.
fn is_profile(name: &str) -> bool {
    name == "Default" || name.strip_prefix("Profile ").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// The folder and Keychain names of a picked profile.
pub fn locate(support: &Path, browser: &str, profile: &str) -> Result<(PathBuf, String, &'static str), String> {
    let family = FAMILIES.iter().find(|f| f.name == browser).ok_or("Carbon can’t import from that browser.")?;
    if !is_profile(profile) {
        return Err("That browser profile is not there.".into());
    }
    Ok((support.join(family.folder).join(profile), format!("{} Safe Storage", family.account), family.account))
}

/// The AES key Chromium derives from the secret it keeps in the Keychain.
pub fn derive(secret: &[u8]) -> Zeroizing<[u8; 16]> {
    let mut key = Zeroizing::new([0; 16]);
    let rounds = std::num::NonZeroU32::new(1003).unwrap();
    ring::pbkdf2::derive(ring::pbkdf2::PBKDF2_HMAC_SHA1, rounds, b"saltysalt", secret, key.as_mut());
    key
}

#[link(name = "System")]
extern "C" {
    fn CCCrypt(
        op: u32, alg: u32, options: u32, key: *const c_void, key_len: usize, iv: *const c_void, input: *const c_void,
        input_len: usize, out: *mut c_void, out_len: usize, moved: *mut usize,
    ) -> i32;
}

/// AES-128-CBC over whole blocks, under Chromium's fixed IV of 16 spaces.
fn aes(op: u32, key: &[u8; 16], input: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    const AES: u32 = 0;
    const NO_PADDING: u32 = 0;
    let iv = [b' '; 16];
    let mut out = Zeroizing::new(vec![0; input.len() + 16]);
    let mut moved = 0;
    let status = unsafe {
        CCCrypt(
            op, AES, NO_PADDING, key.as_ptr().cast(), key.len(), iv.as_ptr().cast(), input.as_ptr().cast(), input.len(),
            out.as_mut_ptr().cast(), out.len(), &mut moved,
        )
    };
    out.truncate(moved);
    (status == 0).then_some(out)
}

const BLOCK: usize = 16;

fn decrypt(key: &[u8; 16], sealed: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    const DECRYPT: u32 = 1;
    let sealed = sealed.strip_prefix(b"v10")?;
    if sealed.is_empty() || sealed.len() % BLOCK != 0 {
        return None;
    }
    let mut plain = aes(DECRYPT, key, sealed)?;
    // Checked here because CommonCrypto does not: given the wrong key or a
    // cut value it answers noise and calls it a success.
    let pad = usize::from(*plain.last()?);
    let body = plain.len().checked_sub(pad).filter(|_| (1..=BLOCK).contains(&pad))?;
    if plain[body..].iter().any(|b| usize::from(*b) != pad) {
        return None;
    }
    plain.truncate(body);
    Some(plain)
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    let digits = text.as_bytes();
    if digits.len() % 2 != 0 {
        return None;
    }
    digits.chunks(2).map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()).collect()
}

/// A private copy of one database, removed when dropped. In a directory that
/// is cleared at quit and at launch, for a quit in the middle.
struct Copied(PathBuf);

impl Copied {
    fn of(file: &Path, scratch: &Path) -> std::io::Result<Self> {
        let dir = scratch.join(uuid::Uuid::new_v4().to_string());
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
        let copied = Self(dir);
        std::fs::copy(file, copied.0.join("db"))?;
        // What the other browser wrote but has not folded in yet.
        let mut wal = file.as_os_str().to_owned();
        wal.push("-wal");
        if Path::new(&wal).exists() {
            std::fs::copy(&wal, copied.0.join("db-wal"))?;
        }
        Ok(copied)
    }

    fn rows<T: serde::de::DeserializeOwned>(&self, sql: &str) -> Result<Vec<T>, String> {
        let out = std::process::Command::new("/usr/bin/sqlite3")
            .args(["-batch", "-init", "/dev/null", "-json"])
            .arg(self.0.join("db"))
            .arg(sql)
            .output()
            .map_err(|e| format!("Couldn’t read that browser’s data: {e}"))?;
        let text = Zeroizing::new(out.stdout);
        if !out.status.success() {
            return Err("Couldn’t read that browser’s data. Quit it and try again.".into());
        }
        // No rows prints nothing at all, not an empty list.
        if text.iter().all(u8::is_ascii_whitespace) {
            return Ok(Vec::new());
        }
        serde_json::from_slice(&text).map_err(|_| "That browser keeps its data in a way Carbon can’t read yet.".into())
    }
}

impl Drop for Copied {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn copy(profile: &Path, scratch: &Path, file: &str) -> Result<Option<Copied>, String> {
    let file = profile.join(file);
    if !file.exists() {
        return Ok(None);
    }
    Copied::of(&file, scratch).map(Some).map_err(|e| format!("Couldn’t read that browser’s data: {e}"))
}

/// The logins it saved, for pages Carbon would save one on, and how many it
/// could not read. `now` is when they came to Carbon.
pub fn logins(profile: &Path, scratch: &Path, key: &[u8; 16], now: u64) -> Result<(Vec<Login>, usize), String> {
    #[derive(Deserialize)]
    struct Row {
        url: String,
        username: String,
        sealed: String,
        used: i64,
    }
    let Some(db) = copy(profile, scratch, "Login Data")? else { return Ok((Vec::new(), 0)) };
    let rows: Vec<Row> = db.rows(
        "SELECT origin_url AS url, username_value AS username, hex(password_value) AS sealed, date_last_used AS used \
         FROM logins WHERE blacklisted_by_user = 0 AND scheme = 0 AND length(password_value) > 0 ORDER BY date_last_used DESC",
    )?;
    let mut skipped = 0;
    let mut found = Vec::new();
    for row in rows {
        let Some(origin) = origin_of(&row.url) else { continue };
        let password = unhex(&row.sealed).and_then(|s| decrypt(key, &s)).and_then(|p| String::from_utf8(p.to_vec()).ok());
        match password {
            Some(password) => {
                let mut login = Login::new(&origin, &row.username, &password, now);
                login.used = unix_ms(row.used);
                // Without what follows the path, which can hold a one-time token.
                login.url = row.url.split(['?', '#']).next().unwrap_or_default().into();
                found.push(login);
            }
            None => skipped += 1,
        }
    }
    Ok((found, skipped))
}

/// Chromium counts microseconds from 1601.
fn unix_ms(chromium: i64) -> u64 {
    u64::try_from(chromium / 1000 - 11_644_473_600_000).unwrap_or(0)
}

/// Its cookies, and how many it could not read. Partitioned ones are left:
/// they belong to a site embedded in another, and CEF cannot set them.
pub fn cookies(profile: &Path, scratch: &Path, key: &[u8; 16]) -> Result<(Vec<Cookie>, usize), String> {
    #[derive(Deserialize)]
    struct Row {
        domain: String,
        name: String,
        plain: String,
        sealed: String,
        path: String,
        expires: i64,
        secure: i64,
        http_only: i64,
        same_site: i32,
    }
    let Some(db) = copy(profile, scratch, "Cookies")? else { return Ok((Vec::new(), 0)) };
    let rows: Vec<Row> = db.rows(
        "SELECT host_key AS domain, name, value AS plain, hex(encrypted_value) AS sealed, path, expires_utc AS expires, \
         is_secure AS secure, is_httponly AS http_only, samesite AS same_site FROM cookies WHERE top_frame_site_key = ''",
    )?;
    let mut skipped = 0;
    let mut found = Vec::new();
    for row in rows {
        let value = if row.sealed.is_empty() { Some(row.plain.clone()) } else { cookie_value(key, &row.domain, &row.sealed) };
        match value {
            Some(value) => found.push(Cookie {
                domain: row.domain,
                name: row.name,
                value: Zeroizing::new(value),
                path: row.path,
                expires: row.expires,
                secure: row.secure != 0,
                http_only: row.http_only != 0,
                same_site: row.same_site,
            }),
            None => skipped += 1,
        }
    }
    Ok((found, skipped))
}

/// Newer versions put the domain's SHA-256 ahead of the value, so a cookie
/// cannot be moved to another site's row.
fn cookie_value(key: &[u8; 16], domain: &str, sealed: &str) -> Option<String> {
    let plain = decrypt(key, &unhex(sealed)?)?;
    let bound = ring::digest::digest(&ring::digest::SHA256, domain.as_bytes());
    let value = plain.strip_prefix(bound.as_ref()).unwrap_or(&plain);
    String::from_utf8(value.to_vec()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"not a real safe storage secret";

    fn seal(plain: &[u8]) -> String {
        const ENCRYPT: u32 = 0;
        let pad = BLOCK - plain.len() % BLOCK;
        let padded = [plain, &vec![pad as u8; pad]].concat();
        let sealed = aes(ENCRYPT, &derive(SECRET), &padded).unwrap();
        [b"v10".as_slice(), &sealed].concat().iter().map(|b| format!("{b:02x}")).collect()
    }

    /// A made-up browser on disk, in the tables Chromium writes.
    fn browser(support: &Path) -> PathBuf {
        let profile = support.join("Google/Chrome/Profile 1");
        std::fs::create_dir_all(&profile).unwrap();
        std::fs::write(
            support.join("Google/Chrome/Local State"),
            r#"{"profile":{"info_cache":{"Profile 1":{"name":"Work"}}}}"#,
        )
        .unwrap();
        let sql = |file: &str, sql: String| {
            let ok = std::process::Command::new("/usr/bin/sqlite3").arg(profile.join(file)).arg(sql).status().unwrap();
            assert!(ok.success());
        };
        let used = 13_400_000_000_000_000_i64;
        sql("Login Data", format!(
            "CREATE TABLE logins(origin_url TEXT, username_value TEXT, password_value BLOB, date_last_used INTEGER, blacklisted_by_user INTEGER, scheme INTEGER);
             INSERT INTO logins VALUES('https://example.com/login','ada',x'{good}',{used},0,0),
               ('https://example.com/login','odd',x'{odd}',{used},0,0),
               ('http://plain.test/','ada',x'{good}',{used},0,0),
               ('https://never.test/','',x'',0,1,0),
               ('https://broken.test/','ada',x'76313000',{used},0,0);",
            good = seal(b"correct horse"), odd = seal("quote\" 'é\n".as_bytes()),
        ));
        let bound = [ring::digest::digest(&ring::digest::SHA256, b".example.com").as_ref(), b"new"].concat();
        sql("Cookies", format!(
            "CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, top_frame_site_key TEXT);
             INSERT INTO cookies VALUES('.example.com','bound','',x'{}','/',{used},1,1,1,''),
               ('old.test','unbound','',x'{}','/a',0,0,0,-1,''),
               ('.widget.test','partitioned','',x'{}','/',{used},1,1,0,'https://top.test');",
            seal(&bound), seal(b"old"), seal(b"p"),
        ));
        profile
    }

    #[test]
    fn reads_a_browsers_logins_and_cookies() {
        let support = std::env::temp_dir().join(format!("carbon-support-{}", uuid::Uuid::new_v4()));
        browser(&support);
        assert_eq!(sources(&support), [Source { browser: "Chrome", profile: "Profile 1".into(), label: "Work".into() }]);
        let (profile, service, account) = locate(&support, "Chrome", "Profile 1").unwrap();
        assert_eq!((service.as_str(), account), ("Chrome Safe Storage", "Chrome"));

        let (key, scratch) = (derive(SECRET), support.join("importing"));
        let (found, skipped) = logins(&profile, &scratch, &key, 7).unwrap();
        let mut seen: Vec<_> = found.iter().map(|l| (l.origin.as_str(), l.username.as_str(), l.password.as_str())).collect();
        seen.sort();
        assert_eq!(seen, [("https://example.com", "ada", "correct horse"), ("https://example.com", "odd", "quote\" 'é\n")]);
        assert_eq!(skipped, 1, "the broken row is counted, not dropped in silence");
        assert_eq!(found[0].used, 1_755_526_400_000);

        let (found, skipped) = cookies(&profile, &scratch, &key).unwrap();
        let seen: Vec<_> = found.iter().map(|c| (c.name.as_str(), c.value.as_str(), c.http_only, c.same_site)).collect();
        assert_eq!(seen, [("bound", "new", true, 1), ("unbound", "old", false, -1)]);
        assert_eq!(skipped, 0);

        // The wrong key reads nothing rather than handing back noise.
        let (found, skipped) = logins(&profile, &scratch, &derive(b"wrong"), 7).unwrap();
        assert_eq!((found.len(), skipped), (0, 3));
        assert_eq!(std::fs::read_dir(&scratch).unwrap().count(), 0, "no copy is left behind");
        std::fs::remove_dir_all(support).unwrap();
    }

    #[test]
    fn a_picked_profile_stays_inside_its_browser() {
        for bad in ["..", "../Default", "Profile ", "Profile 1/..", "Guest Profile", ""] {
            assert!(locate(Path::new("/x"), "Chrome", bad).is_err(), "{bad}");
        }
        assert!(locate(Path::new("/x"), "Safari", "Default").is_err());
    }
}
