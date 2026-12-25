//! Programs on the Mac that extensions talk to, like 1Password's own app.
//! Each says so with a file it leaves for the browsers it knows, which Carbon
//! is not among, so Carbon points Chromium at theirs.

use std::path::{Path, PathBuf};

/// Under the reader's Application Support, then the Mac's.
const THEIRS: [&str; 6] = [
    "Google/Chrome",
    "Chromium",
    "BraveSoftware/Brave-Browser",
    "Arc/User Data",
    "Microsoft Edge",
    "Vivaldi",
];
const MACS: [&str; 2] = ["/Library/Google/Chrome/NativeMessagingHosts", "/Library/Application Support/Chromium/NativeMessagingHosts"];
const DIR: &str = "NativeMessagingHosts";

/// Links every file there is into `root`, where Chromium looks. Each names the
/// extensions its program answers, so none is opened up to another.
pub fn link(root: &Path) {
    let Some(home) = std::env::var_os("HOME") else { return };
    let support = PathBuf::from(home).join("Library/Application Support");
    let from: Vec<PathBuf> = THEIRS.iter().map(|b| support.join(b).join(DIR)).chain(MACS.map(PathBuf::from)).collect();
    if let Err(e) = link_from(&from, &root.join(DIR)) {
        eprintln!("cef: extensions will not find the apps they talk to: {e}");
    }
}

fn link_from(from: &[PathBuf], to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    // Afresh each time: a program that was removed takes its file along.
    for old in std::fs::read_dir(to)?.flatten().filter(|f| f.path().is_symlink()) {
        std::fs::remove_file(old.path())?;
    }
    for file in from.iter().filter_map(|dir| std::fs::read_dir(dir).ok()).flatten().flatten() {
        let name = to.join(file.file_name());
        if file.path().extension().is_some_and(|e| e == "json") && !name.exists() && !name.is_symlink() {
            std::os::unix::fs::symlink(file.path(), name)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_follow_the_programs_there_are() {
        let root = std::env::temp_dir().join(format!("carbon-hosts-{}", uuid::Uuid::new_v4()));
        let (a, b, to) = (root.join("a"), root.join("b"), root.join("to"));
        for dir in [&a, &b] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(a.join("one.json"), "a").unwrap();
        std::fs::write(b.join("one.json"), "b").unwrap();
        std::fs::write(b.join("two.json"), "b").unwrap();
        std::fs::write(b.join("note.txt"), "b").unwrap();
        let from = [a.clone(), root.join("missing"), b.clone()];
        link_from(&from, &to).unwrap();
        assert_eq!(std::fs::read_to_string(to.join("one.json")).unwrap(), "a", "the first browser's wins");
        assert!(to.join("two.json").exists() && !to.join("note.txt").exists());
        std::fs::remove_file(b.join("two.json")).unwrap();
        link_from(&from, &to).unwrap();
        assert!(!to.join("two.json").is_symlink());
        std::fs::remove_dir_all(root).unwrap();
    }
}
