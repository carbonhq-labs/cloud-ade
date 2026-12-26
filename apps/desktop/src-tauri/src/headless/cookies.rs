//! Which key a Linux profile's saved cookies need, read from Chromium's own file. Each encrypted
//! value names its key in its first bytes: `v10` is the one built into Chromium, `v11` the desktop
//! keyring's. The build that reads `v11` always reads `v10` too, and never the other way round.
//!
//! **Read without SQLite, and only to learn this.** The pages are taken as SQLite would find them,
//! with those a killed Chromium's journal puts back in their place.

use std::borrow::Cow;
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

/// Where `copy` puts a profile's cookies: inside it, so they go when it does.
pub(super) fn copied(profile: &Path) -> PathBuf {
    profile.join("carbon-cookie-check")
}

/// Copies `profile`'s cookies to a profile of their own.
pub(super) fn copy(profile: &Path) -> std::io::Result<PathBuf> {
    let to = copied(profile);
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

/// The longest row that is read. A cookie's name and value may take 4 KB, and its path 1 KB.
const LONGEST: usize = 64 << 10;

/// A file's pages in order, and how much of each SQLite uses.
struct Pages<'a> {
    all: Vec<&'a [u8]>,
    usable: usize,
}

impl<'a> Pages<'a> {
    fn read(file: &'a [u8], journal: &'a [u8]) -> Option<Self> {
        // SQLite drops the journal of an empty file.
        if file.is_empty() {
            return Some(Self { all: Vec::new(), usable: 0 });
        }
        let hot = |part: &[u8]| part.starts_with(&[0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]);
        let size = if hot(journal) {
            be(journal.get(24..28)?) as usize
        } else {
            match be(file.get(16..18)?) {
                1 => 65536,
                n => n as usize,
            }
        };
        if !(512..=65536).contains(&size) {
            return None;
        }
        let mut all: Vec<_> = file.chunks_exact(size).collect();
        if hot(journal) {
            // The pages the transaction added.
            all.truncate(be(journal.get(16..20)?) as usize);
        }
        // A finished journal is emptied, or has its header zeroed. One transaction may write several
        // parts, each with the number of pages in it once those are safely written.
        let mut rest = journal;
        while hot(rest) {
            let [count, nonce, sector] = [8, 12, 20].map(|at| rest.get(at..at + 4).map(be));
            let (count, nonce, sector) = (count? as usize, nonce?, sector? as usize);
            if !(28..=65536).contains(&sector) {
                return None;
            }
            let count = if count == u32::MAX as usize { usize::MAX } else { count };
            for record in rest.get(sector..)?.chunks_exact(size + 8).take(count) {
                let page = &record[4..4 + size];
                let sum = (1..size.div_ceil(200)).fold(nonce, |sum, i| sum.wrapping_add(page[size - 200 * i] as u32));
                // SQLite stops at a page that was only half written.
                if sum != be(&record[4 + size..]) {
                    return Self::of(all, size);
                }
                if let Some(old) = (be(&record[..4]) as usize).checked_sub(1).and_then(|i| all.get_mut(i)) {
                    *old = page;
                }
            }
            let part = count.saturating_mul(size + 8).saturating_add(sector).checked_next_multiple_of(sector);
            rest = part.and_then(|part| rest.get(part..)).unwrap_or_default();
        }
        Self::of(all, size)
    }

    fn of(all: Vec<&'a [u8]>, size: usize) -> Option<Self> {
        let first = all.first().filter(|first| first.starts_with(b"SQLite format 3\0"))?;
        let usable = size - first[20] as usize;
        Some(Self { all, usable })
    }

    /// Hands over each row of the table whose tree starts at page `root`. Pages in no tree may hold
    /// rows that a rollback never cleaned up.
    fn rows(&self, root: usize, mut each: impl FnMut(&[u8]) -> Option<()>) -> Option<()> {
        let mut left = vec![root];
        let mut seen = 0;
        while let Some(number) = left.pop() {
            let page = self.all.get(number.checked_sub(1)?)?.get(..self.usable)?;
            seen += 1;
            // Only a damaged tree comes by a page twice.
            if seen > self.all.len() {
                return None;
            }
            let at = if number == 1 { 100 } else { 0 };
            let cells = |from: usize| {
                let count = be(&page[at + 3..at + 5]) as usize;
                (0..count).map(move |i| page.get(be(page.get(from + 2 * i..from + 2 * i + 2)?) as usize..))
            };
            match page[at] {
                5 => {
                    left.push(be(&page[at + 8..at + 12]) as usize);
                    for cell in cells(at + 12) {
                        left.push(be(cell?.get(..4)?) as usize);
                    }
                }
                13 => {
                    for cell in cells(at + 8) {
                        each(&self.payload(cell?)?)?;
                    }
                }
                _ => return None,
            }
        }
        Some(())
    }

    /// A row's columns, from its own page and those it runs on to.
    fn payload(&self, mut cell: &'a [u8]) -> Option<Cow<'a, [u8]>> {
        let length = usize::try_from(varint(&mut cell)?).ok().filter(|&n| n <= LONGEST)?;
        varint(&mut cell)?;
        if length <= self.usable - 35 {
            return cell.get(..length).map(Cow::Borrowed);
        }
        let least = (self.usable - 12) * 32 / 255 - 23;
        let here = Some(least + (length - least) % (self.usable - 4)).filter(|&n| n <= self.usable - 35).unwrap_or(least);
        let mut payload = cell.get(..here)?.to_vec();
        let mut next = be(cell.get(here..here + 4)?) as usize;
        // Each page adds to the row, so a damaged chain that loops ends here too.
        while payload.len() < length {
            let page = self.all.get(next.checked_sub(1)?)?.get(..self.usable)?;
            next = be(&page[..4]) as usize;
            payload.extend(&page[4..][..(length - payload.len()).min(self.usable - 4)]);
        }
        // And one that goes on past the row's end is not this row's.
        (next == 0).then_some(Cow::Owned(payload))
    }
}

fn sealed_in(file: &[u8], journal: &[u8], now: i64) -> Option<Vec<Sealed>> {
    let pages = Pages::read(file, journal)?;
    if pages.all.is_empty() {
        return Some(Vec::new());
    }
    let mut root = None;
    pages.rows(1, |row| {
        let row = columns(row)?;
        if row.first()?.1 == b"table" && row.get(1)?.1 == b"cookies" {
            root = Some(integer(*row.get(3)?)?);
        }
        Some(())
    })?;
    let mut found = Vec::new();
    // Not made yet by a Chromium that was killed on its first start.
    if let Some(root) = root {
        pages.rows(usize::try_from(root).ok()?, |row| {
            found.extend(sealed_row(row, now)?);
            Some(())
        })?;
    }
    Some(found)
}

/// The outer `None` is a cookie whose key can't be told. The columns are those of Chromium's table.
fn sealed_row(row: &[u8], now: i64) -> Option<Option<Sealed>> {
    let row = columns(row)?;
    let text = |i: usize| {
        let &(kind, bytes) = row.get(i)?;
        (kind >= 13 && kind % 2 == 1).then(|| String::from_utf8_lossy(bytes).into_owned())
    };
    let (host, name) = (text(1)?, text(3)?);
    let &(kind, value) = row.get(5)?;
    if kind < 12 || kind % 2 == 1 {
        return None;
    }
    if value.is_empty() || value.starts_with(b"v10") {
        return Some(None);
    }
    Some((integer(*row.get(7)?)? > now).then_some(Sealed { host, name }))
}

/// Each column's type and bytes.
fn columns(row: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    let mut header = row;
    let length = varint(&mut header)? as usize;
    let mut header = row.get(row.len() - header.len()..length)?;
    let mut rest = row.get(length..)?;
    let mut columns = Vec::new();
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
        let bytes = rest.get(..length)?;
        rest = &rest[length..];
        columns.push((kind, bytes));
    }
    Some(columns)
}

fn integer((kind, bytes): (u64, &[u8])) -> Option<i64> {
    match kind {
        8 => Some(0),
        9 => Some(1),
        1..=6 => Some(bytes[1..].iter().fold(bytes[0] as i8 as i64, |n, &b| n << 8 | b as i64)),
        _ => None,
    }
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
    /// Written the same way, by a page that sets a cookie with a name of 460 characters and a value of
    /// 3,600: `b…` before the keyring was there and `k…` after, so the key of both is on another page.
    const LONG: &[u8] = include_bytes!("fixtures/long-cookies.db");
    const NOW: i64 = 1_798_000_000_000_000 + EPOCH;

    fn names(file: &[u8], journal: &[u8], now: i64) -> Option<Vec<String>> {
        let mut names: Vec<_> = sealed_in(file, journal, now)?.into_iter().map(|c| format!("{} {}", c.host, c.name)).collect();
        names.sort();
        Some(names)
    }

    #[test]
    fn only_unexpired_cookies_under_the_keyrings_key_are_sealed() {
        assert_eq!(names(FILE, &[], NOW).unwrap(), [".three.test large", "two.test keyring"]);
        assert_eq!(names(&[], &[], NOW), Some(vec![]));
        // A rollback leaves what it undid in pages SQLite no longer uses.
        assert_eq!(names(&[FILE, LONG].concat(), &[], NOW), names(FILE, &[], NOW));
        let before = names(FILE, &[], 0).unwrap();
        assert!(before.contains(&"four.test expired".into()) && !before.iter().any(|n| n.contains("builtin")), "{before:?}");
    }

    #[test]
    fn a_cookie_that_runs_on_to_another_page_is_read_to_its_end() {
        assert_eq!(names(LONG, &[], NOW), Some(vec![format!("127.0.0.1 {}", "k".repeat(460))]));
        for file in [FILE, LONG] {
            assert_eq!(names(file, &[], i64::MAX - 1), Some(vec![]), "every one has expired by then");
        }
    }

    #[test]
    fn a_page_the_journal_puts_back_is_read_from_there() {
        let mut lost = FILE.to_vec();
        let mut held = 0;
        // The journal's first part has three pages, and its second starts on the next 512 bytes.
        for at in [512, 512 + 4104, 512 + 2 * 4104, 13312 + 512] {
            let page = be(&JOURNAL[at..at + 4]) as usize;
            assert_eq!(JOURNAL[at + 4..at + 4100], FILE[(page - 1) * 4096..page * 4096]);
            lost[(page - 1) * 4096..page * 4096].fill(0);
            held += 1;
        }
        assert_eq!(held, 4);
        assert_eq!(names(&lost, &[], NOW), None);
        assert_eq!(names(&lost, JOURNAL, NOW), names(FILE, &[], NOW));
        assert_eq!(names(&lost, JOURNAL, i64::MAX - 1), Some(vec![]), "a long cookie's date is on such a page");
        assert_eq!(names(&[], JOURNAL, NOW), Some(vec![]), "SQLite drops it where the file is gone");
    }

    #[test]
    fn a_damaged_chain_of_pages_ends() {
        // A long cookie's second page is all value but for its first bytes.
        let overflow = LONG.chunks(4096).position(|p| p[..4] == [0; 4] && p[5..].iter().filter(|&&b| b != 0).count() > 500).unwrap();
        for next in [overflow as u32 + 1, 1, 999, u32::MAX] {
            let mut file = LONG.to_vec();
            file[overflow * 4096..][..4].copy_from_slice(&next.to_be_bytes());
            assert_eq!(names(&file, &[], NOW), None, "{next}");
        }
    }

    #[test]
    fn a_file_that_cannot_be_read_is_never_taken_for_an_empty_one() {
        assert_eq!(names(b"not a database, whatever its length", &[], NOW), None);
        assert_eq!(names(&FILE[..18], &[], NOW), None);
        assert_eq!(names(FILE, &JOURNAL[..20], NOW), None);
        // Any byte may be wrong, and none of them may end in a panic.
        for whole in [FILE, LONG] {
            for at in 0..whole.len() {
                for byte in [0, 13, 0x7f, 0xff] {
                    let mut file = whole.to_vec();
                    file[at] = byte;
                    let _ = sealed_in(&file, &[], NOW);
                }
            }
        }
    }
}
