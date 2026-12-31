//! Conversions of canvases from before Design, kept so opening one again does not convert it again.
//! An entry is named by the hash of the converter and of the file, so a change to either misses it.
//!
//! A line with the hash of all after it, a line with where the conversion wrote the time, the JSON.

use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::Result;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{canvas_convert, store};

/// Over all entries. The largest board known, 32 MB of file, takes 18 MB.
const MOST: u64 = 256 << 20;

fn hash(parts: &[&[u8]]) -> String {
    let mut hasher = Sha256::new();
    parts.iter().for_each(|part| hasher.update(part));
    hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn name(converter: &str, raw: &str) -> String {
    hash(&[hash(&[converter.as_bytes()]).as_bytes(), raw.as_bytes()])
}

/// The converted file as JSON, from `dir` where it is kept there. Blocks, as the conversion does.
pub(crate) fn converted(dir: &Path, raw: &str) -> Result<String> {
    let entry = dir.join(name(canvas_convert::CONVERTER, raw));
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    if let Some(kept) = read(&entry, &now.to_string()) {
        // What was used last is the last to go.
        let _ = fs::OpenOptions::new().write(true).open(&entry).and_then(|file| file.set_modified(SystemTime::now()));
        return Ok(kept);
    }
    let new = canvas_convert::convert(raw)?;
    let text = new.to_string();
    if let Some(clock) = clock(raw, &new, &text) {
        // A canvas opens without its entry too.
        if let Err(e) = keep(&entry, &clock, &text).and_then(|()| trim(dir, MOST)) {
            eprintln!("[canvas cache err] {e}");
        }
    }
    Ok(text)
}

/// Where the conversion wrote the time it ran at, which a later use has to write anew. `None` where
/// the file holds those digits itself, so they can't be told apart.
fn clock(raw: &str, new: &Value, text: &str) -> Option<Vec<usize>> {
    let ran = new["document"]["metadata"]["createdAt"].as_u64()?.to_string();
    (!raw.contains(&ran)).then(|| text.match_indices(&ran).map(|(at, _)| at).collect())
}

fn keep(entry: &Path, clock: &[usize], text: &str) -> std::io::Result<()> {
    let clock = clock.iter().map(usize::to_string).collect::<Vec<_>>().join(" ") + "\n";
    let sum = hash(&[clock.as_bytes(), text.as_bytes()]);
    fs::create_dir_all(entry.parent().unwrap_or(entry))?;
    store::write_private_atomic(entry, [&sum, "\n", &clock, text].concat().as_bytes())
}

fn read(entry: &Path, now: &str) -> Option<String> {
    let mut kept = String::from_utf8(fs::read(entry).ok()?).ok()?;
    let (sum, rest) = kept.split_once('\n')?;
    if hash(&[rest.as_bytes()]) != sum {
        return None;
    }
    let (clock, text) = rest.split_once('\n')?;
    let clock = clock.split_whitespace().map(|at| at.parse().ok()).collect::<Option<Vec<usize>>>()?;
    let start = kept.len() - text.len();
    kept.drain(..start);
    for at in clock.into_iter().rev() {
        let digits = kept.get(at..)?.bytes().take_while(u8::is_ascii_digit).count();
        kept.replace_range(at..at + digits, now);
    }
    Some(kept)
}

/// Removes what was used longest ago until the rest fits in `most` bytes.
fn trim(dir: &Path, most: u64) -> std::io::Result<()> {
    let mut entries = vec![];
    for entry in fs::read_dir(dir)?.flatten() {
        // One that another open has just removed is no failure.
        let Ok(meta) = entry.metadata() else { continue };
        entries.push((meta.modified()?, meta.len(), entry.path()));
    }
    entries.sort_by(|a, b| b.cmp(a));
    let mut total = 0;
    for (_, size, path) in entries {
        total += size;
        if total > most {
            let _ = fs::remove_file(path);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Folder(std::path::PathBuf);

    impl Folder {
        fn new() -> Folder {
            let path = std::env::temp_dir().join(format!("carbon-canvas-cache-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Folder(path)
        }

        fn entries(&self) -> Vec<std::path::PathBuf> {
            fs::read_dir(&self.0).unwrap().map(|entry| entry.unwrap().path()).collect()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn ran(text: &str) -> u64 {
        serde_json::from_str::<Value>(text).unwrap()["document"]["metadata"]["createdAt"].as_u64().unwrap()
    }

    /// The text with the time it was made at taken out, which is all two conversions may differ in.
    fn timeless(text: &str) -> String {
        text.replace(&ran(text).to_string(), "NOW")
    }

    /// Converts `raw` as Carbon did before there was a cache, then through an empty one twice.
    fn check(raw: &str) {
        let folder = Folder::new();
        let plain = canvas_convert::convert(raw).unwrap().to_string();
        let fresh = converted(&folder.0, raw).unwrap();
        assert_eq!(folder.entries().len(), 1);
        std::thread::sleep(std::time::Duration::from_millis(2));
        let kept = converted(&folder.0, raw).unwrap();
        assert!(timeless(&plain) == timeless(&fresh) && timeless(&plain) == timeless(&kept), "a kept conversion differs from a fresh one");
        assert!(ran(&kept) > ran(&fresh), "a kept conversion carries the time of an earlier open");
    }

    #[test]
    fn a_kept_conversion_is_the_same_as_a_fresh_one() {
        check(&canvas_convert::tests::old().to_string());
        check(r#"{"version":1,"elements":[]}"#);
        // Comments with no date of their own take the time of the open, in three places.
        check(&json!({ "version": 1, "elements": [], "pages": [{ "id": "p1", "name": "Hömé 🎨", "background": "#fff", "comments": [
            { "id": "c1", "x": 1, "y": 2, "text": "One", "status": "resolved" },
            { "id": "c2", "x": 1, "y": 2, "text": "Two", "replies": [{ "text": "1700000000000", "author": "agent", "timestamp": "" }] },
        ] }] }).to_string());
    }

    /// `CARBON_CANVASES=a.canvas.json:b.canvas.json cargo test --release kept_conversions_of_real -- --ignored --nocapture`
    #[test]
    #[ignore = "needs canvases of your own"]
    fn kept_conversions_of_real_canvases_are_the_same() {
        for path in std::env::split_paths(&std::env::var_os("CARBON_CANVASES").unwrap()) {
            let raw = fs::read_to_string(&path).unwrap();
            check(&raw);
            let folder = Folder::new();
            let took = |work: &dyn Fn()| {
                let started = std::time::Instant::now();
                work();
                started.elapsed().as_millis()
            };
            let mut times = [vec![], vec![], vec![]];
            for _ in 0..5 {
                times[0].push(took(&|| drop(canvas_convert::convert(&raw).unwrap().to_string())));
                folder.entries().iter().for_each(|entry| fs::remove_file(entry).unwrap());
                times[1].push(took(&|| drop(converted(&folder.0, &raw).unwrap())));
                times[2].push(took(&|| drop(converted(&folder.0, &raw).unwrap())));
            }
            println!("{:.2} MB: converting {:?} ms, and keeping it {:?} ms, kept {:?} ms", raw.len() as f64 / 1e6, times[0], times[1], times[2]);
        }
    }

    #[test]
    fn a_missing_or_damaged_entry_converts_again() {
        let folder = Folder::new();
        let raw = canvas_convert::tests::old().to_string();
        let fresh = timeless(&converted(&folder.0, &raw).unwrap());
        let entry = folder.entries().remove(0);
        let good = fs::read(&entry).unwrap();
        let mut flipped = good.clone();
        *flipped.last_mut().unwrap() ^= 1;
        let mut moved = good.clone();
        moved[66] ^= 1;
        for bad in [&good[..good.len() / 2], &good[..64], b"", b"\n\n", b"\xff\xfe", &flipped, &moved] {
            fs::write(&entry, bad).unwrap();
            assert!(read(&entry, "1").is_none());
            assert!(timeless(&converted(&folder.0, &raw).unwrap()) == fresh);
            assert!(read(&entry, "1").is_some(), "the damaged entry was not replaced");
        }
        fs::remove_file(&entry).unwrap();
        assert!(timeless(&converted(&folder.0, &raw).unwrap()) == fresh);
        // A folder that can't be written costs the entry, not the canvas.
        assert!(timeless(&converted(&entry.join("in a file"), &raw).unwrap()) == fresh);
    }

    #[test]
    fn a_changed_file_or_converter_has_an_entry_of_its_own() {
        assert_eq!(name("a", "b"), name("a", "b"));
        assert_ne!(name("a", "b"), name("a2", "b"));
        assert_ne!(name("a", "b"), name("a", "b2"));
        assert_ne!(name("a", "bc"), name("ab", "c"));
    }

    #[test]
    fn a_file_holding_the_time_of_its_conversion_is_not_kept() {
        let new = json!({ "document": { "metadata": { "createdAt": 1700000000000u64 } } });
        assert_eq!(clock("[]", &new, &new.to_string()), Some(vec![37]));
        assert_eq!(clock(r#"["1700000000000"]"#, &new, &new.to_string()), None);
        assert_eq!(clock("[]", &json!({}), "{}"), None);
    }

    #[test]
    fn what_was_used_longest_ago_goes_first() {
        let folder = Folder::new();
        for (name, age) in [("old", 30), ("older", 40), ("new", 10), ("middle", 20)] {
            let file = fs::File::create(folder.0.join(name)).unwrap();
            file.set_len(100).unwrap();
            file.set_modified(SystemTime::now() - std::time::Duration::from_secs(age)).unwrap();
        }
        trim(&folder.0, 250).unwrap();
        let mut left = folder.entries();
        left.sort();
        assert_eq!(left, [folder.0.join("middle"), folder.0.join("new")]);
    }

    #[test]
    fn using_an_entry_makes_it_the_last_to_go() {
        let folder = Folder::new();
        let raw = r#"{"version":1,"elements":[]}"#;
        converted(&folder.0, raw).unwrap();
        let entry = folder.entries().remove(0);
        let long_ago = SystemTime::now() - std::time::Duration::from_secs(900);
        fs::File::options().write(true).open(&entry).unwrap().set_modified(long_ago).unwrap();
        converted(&folder.0, raw).unwrap();
        assert!(entry.metadata().unwrap().modified().unwrap() > long_ago + std::time::Duration::from_secs(800));
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_can_read_an_entry() {
        use std::os::unix::fs::PermissionsExt;
        let folder = Folder::new();
        converted(&folder.0, r#"{"version":1,"elements":[]}"#).unwrap();
        assert_eq!(folder.entries()[0].metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn opens_of_one_canvas_at_the_same_time_all_get_it() {
        let folder = Folder::new();
        let raw = canvas_convert::tests::old().to_string();
        let expected = timeless(&canvas_convert::convert(&raw).unwrap().to_string());
        std::thread::scope(|scope| {
            for _ in 0..6 {
                scope.spawn(|| (0..3).for_each(|_| assert!(timeless(&converted(&folder.0, &raw).unwrap()) == expected)));
            }
        });
        assert_eq!(folder.entries().len(), 1, "a temp file was left behind");
    }
}
