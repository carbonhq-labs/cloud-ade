//! Which key a Linux profile's saved cookies need, read from Chromium's own file. Each encrypted
//! value names its key in its first bytes: `v10` is the one built into Chromium, `v11` the desktop
//! keyring's. The build that reads `v11` always reads `v10` too, and never the other way round.
//!
//! **Read without SQLite, and only to learn this.** Every leaf page is looked at, those a rollback
//! journal would put back included, so a row that is gone may be counted and none is missed.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// The cookie file, then the journal a killed Chromium leaves beside it.
const FILES: [&str; 2] = ["Default/Cookies", "Default/Cookies-journal"];

/// A cookie Chromium's built-in key can't read.
#[derive(Debug, PartialEq)]
pub(super) struct Sealed {
    pub host: String,
    pub name: String,
}

/// The unexpired cookies `profile` loses to a Chromium without the key they were saved with. An
/// error where the file can't be read for certain.
pub(super) fn sealed(profile: &Path) -> Result<Vec<Sealed>, String> {
    let read = |name: &str| match std::fs::read(profile.join(name)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        other => other.map_err(|e| e.to_string()),
    };
    if !read("Default/Cookies-wal")?.is_empty() {
        return Err("its cookie file is in a mode Carbon doesn't read".into());
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_micros() as i64 + EPOCH;
    sealed_in(&read(FILES[0])?, &read(FILES[1])?, now).ok_or_else(|| "its cookie file isn't one Carbon can read".into())
}

/// Copies `profile`'s cookies to a profile of their own inside it, so they go when it does.
pub(super) fn copy(profile: &Path) -> std::io::Result<PathBuf> {
    let to = profile.join("carbon-cookie-check");
    let _ = std::fs::remove_dir_all(&to);
    std::fs::create_dir_all(to.join("Default"))?;
    for name in FILES {
        match std::fs::copy(profile.join(name), to.join(name)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    Ok(to)
}

/// Microseconds from 1601, where Chromium counts from, to 1970.
const EPOCH: i64 = 11_644_473_600_000_000;

fn sealed_in(file: &[u8], journal: &[u8], now: i64) -> Option<Vec<Sealed>> {
    let mut found = Vec::new();
    if !file.is_empty() {
        if !file.starts_with(b"SQLite format 3\0") {
            return None;
        }
        let size = match be(file.get(16..18)?) {
            1 => 65536,
            n => n as usize,
        };
        if size < 512 {
            return None;
        }
        let usable = size - *file.get(20)? as usize;
        for (i, page) in file.chunks_exact(size).enumerate() {
            leaf(page, if i == 0 { 100 } else { 0 }, usable, now, &mut found)?;
        }
    }
    // A finished journal is emptied, or has its header zeroed. One transaction may write several parts.
    let mut rest = journal;
    while rest.starts_with(&[0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]) {
        let [count, sector, size] = [8, 20, 24].map(|at| rest.get(at..at + 4).map(be));
        let (count, sector, size) = (count?, sector? as usize, size? as usize);
        if !(512..=65536).contains(&size) || !(28..=65536).contains(&sector) {
            return None;
        }
        let usable = size - file.get(20).copied().unwrap_or(0) as usize;
        // Not counted yet when Chromium was killed, so everything after it is read.
        let count = if matches!(count, 0 | u32::MAX) { usize::MAX } else { count as usize };
        for record in rest.get(sector..)?.chunks_exact(size + 8).take(count) {
            let first = be(&record[..4]) == 1;
            leaf(&record[4..4 + size], if first { 100 } else { 0 }, usable, now, &mut found)?;
        }
        let part = count.saturating_mul(size + 8).saturating_add(sector).checked_next_multiple_of(sector);
        rest = part.and_then(|part| rest.get(part..)).unwrap_or_default();
    }
    Some(found)
}

/// Adds the sealed cookies among a page's rows. Pages of any other kind hold none.
fn leaf(page: &[u8], at: usize, usable: usize, now: i64, found: &mut Vec<Sealed>) -> Option<()> {
    if page[at] != 13 {
        return Some(());
    }
    for i in 0..be(&page[at + 3..at + 5]) as usize {
        let cell = be(page.get(at + 8 + 2 * i..at + 10 + 2 * i)?) as usize;
        row(page.get(cell..usable)?, usable, now, found)?;
    }
    Some(())
}

/// `None` for a cookie whose key can't be told. The columns are those of Chromium's `cookies` table;
/// the file's other tables have five at most.
fn row(mut cell: &[u8], usable: usize, now: i64, found: &mut Vec<Sealed>) -> Option<()> {
    let length = varint(&mut cell)? as usize;
    varint(&mut cell)?;
    // What the page holds of a row too long for it; the rest is on other pages.
    let least = (usable - 12) * 32 / 255 - 23;
    let here = match length {
        n if n <= usable - 35 => n,
        n => Some(least + (n - least) % (usable - 4)).filter(|&n| n <= usable - 35).unwrap_or(least),
    };
    let payload = cell.get(..here)?;
    let mut header = payload;
    let header_length = varint(&mut header)? as usize;
    let mut header = payload.get(payload.len() - header.len()..header_length)?;
    let mut columns = Vec::new();
    let mut start = header_length;
    while !header.is_empty() {
        let kind = varint(&mut header)?;
        let length = match kind {
            0 | 8 | 9 => 0,
            1..=4 => kind as usize,
            5 => 6,
            6 | 7 => 8,
            12.. => (kind as usize - 12) / 2,
            _ => return None,
        };
        columns.push((kind, start, length));
        start = start.checked_add(length)?;
    }
    if columns.len() <= 5 {
        return Some(());
    }
    let bytes = |start: usize, length: usize| payload.get(start..)?.get(..length);
    let text = |i: usize| {
        let (kind, start, length) = columns[i];
        (kind >= 13 && kind % 2 == 1).then(|| bytes(start, length)).flatten()
    };
    let (host, name) = (text(1)?, text(3)?);
    let (kind, start, length) = columns[5];
    if kind < 12 || kind % 2 == 1 {
        return None;
    }
    if length == 0 || bytes(start, 3)? == b"v10" {
        return Some(());
    }
    let &(kind, start, length) = columns.get(7)?;
    let expires = match kind {
        8 => 0,
        9 => 1,
        1..=6 => match bytes(start, length) {
            Some(n) => n[1..].iter().fold(n[0] as i8 as i64, |n, &b| n << 8 | b as i64),
            // On another page, so it is taken for one still in use.
            None => i64::MAX,
        },
        _ => return None,
    };
    if expires > now {
        let string = |bytes| String::from_utf8_lossy(bytes).into_owned();
        found.push(Sealed { host: string(host), name: string(name) });
    }
    Some(())
}

fn be(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0, |n, &b| n << 8 | b as u32)
}

fn varint(bytes: &mut &[u8]) -> Option<u64> {
    let mut n = 0;
    for i in 0..9 {
        let (&byte, rest) = bytes.split_first()?;
        *bytes = rest;
        if i == 8 {
            return Some(n << 8 | byte as u64);
        }
        n = n << 7 | (byte & 0x7f) as u64;
        if byte < 0x80 {
            break;
        }
    }
    Some(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Written by Chromium 155, with a throwaway keyring for all but `builtin`. The dates were changed
    /// after, to the year 9999, and to 2022 for `expired`.
    const FILE: &[u8] = include_bytes!("fixtures/cookies.db");
    /// What SQLite left beside that file when killed in a transaction that deletes every row.
    const JOURNAL: &[u8] = include_bytes!("fixtures/cookies.db-journal");
    const NOW: i64 = 1_798_000_000_000_000 + EPOCH;

    fn names(file: &[u8], journal: &[u8], now: i64) -> Option<Vec<String>> {
        let mut names: Vec<_> = sealed_in(file, journal, now)?.into_iter().map(|c| format!("{} {}", c.host, c.name)).collect();
        names.sort();
        Some(names)
    }

    #[test]
    fn only_unexpired_cookies_under_the_keyrings_key_are_sealed() {
        let sealed = vec![".three.test large".to_string(), "two.test keyring".into()];
        assert_eq!(names(FILE, &[], NOW), Some(sealed.clone()));
        assert_eq!(names(&[], JOURNAL, NOW), Some(sealed));
        assert_eq!(names(&[], &[], NOW), Some(vec![]));
        assert_eq!(names(FILE, &[0; 512], i64::MAX - 1).unwrap(), [".three.test large"], "its date is on another page");
        let before = names(FILE, &[], 0).unwrap();
        assert!(before.contains(&"four.test expired".into()) && !before.iter().any(|n| n.contains("builtin")), "{before:?}");
    }

    #[test]
    fn a_file_that_cannot_be_read_is_never_taken_for_an_empty_one() {
        assert_eq!(names(b"not a database, whatever its length", &[], NOW), None);
        assert_eq!(names(&FILE[..18], &[], NOW), None);
        assert_eq!(names(FILE, &JOURNAL[..20], NOW), None);
        // Any byte may be wrong, and none of them may end in a panic.
        for at in 0..FILE.len() {
            for byte in [0, 13, 0x7f, 0xff] {
                let mut file = FILE.to_vec();
                file[at] = byte;
                let _ = sealed_in(&file, &[], NOW);
            }
        }
    }
}
