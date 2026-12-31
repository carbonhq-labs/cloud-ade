//! Whether a worktree Carbon has just checked out is sure to equal its commit.

use std::{
    collections::HashSet,
    os::unix::fs::MetadataExt,
    path::Path,
    process::Stdio,
};

use tokio::io::AsyncWriteExt;

use super::{command, git};

/// The hooks `git worktree add` can run, each free to change the tree.
const HOOKS: [&str; 3] = ["post-checkout", "post-index-change", "reference-transaction"];

/// In the order [`stages_as_is`] reads their values back.
const ATTRIBUTES: [&str; 6] = ["filter", "ident", "working-tree-encoding", "crlf", "text", "eol"];

/// Files read to rule out a line-ending change; past this a snapshot is as good.
const MAX_READS: usize = 100;

/// HEAD's tree, where staging everything in `cwd` could give no other, and
/// `None` for anything in doubt.
pub(super) async fn untouched_tree(project_path: &str, cwd: &str) -> Option<String> {
    let paths = ["rev-parse", "--path-format=absolute", "--git-path", "index", "HEAD^{tree}"];
    // The hooks run in the project, whose settings can differ from the tree's.
    let (project, tree, paths, staged, untracked) = tokio::join!(
        nothing_configured(project_path),
        nothing_configured(cwd),
        git(cwd, &paths),
        git(cwd, &["ls-files", "-z", "-s", "-t"]),
        git(cwd, &["ls-files", "-z", "--others", "--exclude-standard"]),
    );
    if !(project? && tree? && untracked?.is_empty()) {
        return None;
    }
    let paths = paths?;
    let (index, head) = paths.trim_end().split_once('\n')?;
    let files = files_as_checked_out(cwd, index, staged?).await?;
    stages_as_is(cwd, &files).await?.then(|| head.to_string())
}

/// No hook to run and no line endings converted, as far as config says.
async fn nothing_configured(cwd: &str) -> Option<bool> {
    let hooks = ["rev-parse", "--path-format=absolute", "--git-path", "hooks"];
    let (config, hooks) = tokio::join!(git(cwd, &["config", "--list", "-z"]), git(cwd, &hooks));
    let hooks = hooks?;
    let hooks = Path::new(hooks.trim_end_matches('\n'));
    // Git before 2.31 prints `--path-format` back as if it were a path.
    if !hooks.is_absolute() {
        return None;
    }
    Some(
        !HOOKS.iter().any(|hook| hooks.join(hook).symlink_metadata().is_ok())
            && config?.split('\0').all(|entry| match entry.split_once('\n').unwrap_or((entry, "")) {
                ("core.autocrlf", value) => value == "false",
                ("core.eol", value) => matches!(value, "lf" | "native"),
                // Git 2.54 also takes hooks from config.
                (key, _) => !key.starts_with("hook."),
            }),
    )
}

/// The regular files of `ls-files -s -t`, where every entry is on disk as its
/// own file of the right kind, and none was written after the index was.
async fn files_as_checked_out(cwd: &str, index: &str, staged: String) -> Option<Vec<String>> {
    let (root, index) = (Path::new(cwd).to_owned(), Path::new(index).to_owned());
    tokio::task::spawn_blocking(move || {
        let written = index.metadata().ok()?.modified().ok()?;
        let (mut files, mut seen) = (Vec::new(), HashSet::new());
        for entry in staged.split_terminator('\0') {
            let (entry, path) = entry.split_once('\t')?;
            // `H` is checked out, where a sparse checkout leaves `S`.
            let mode = entry.strip_prefix("H ")?.split(' ').next()?;
            let on_disk = root.join(path).symlink_metadata().ok()?;
            let expected = match mode {
                "120000" => on_disk.is_symlink(),
                "100644" => on_disk.is_file() && on_disk.mode() & 0o100 == 0,
                "100755" => on_disk.is_file() && on_disk.mode() & 0o100 != 0,
                // A submodule.
                _ => false,
            };
            // Two names for one file: they differ by case or by Unicode form alone.
            let distinct = seen.insert((on_disk.dev(), on_disk.ino()));
            if !expected || !distinct || on_disk.modified().ok()? > written {
                return None;
            }
            if mode != "120000" {
                files.push(path.to_string());
            }
        }
        Some(files)
    })
    .await
    .ok()?
}

/// Whether git would stage each file with the bytes it was checked out from.
/// `text=auto` alone always does: with LF output nothing is converted on the way
/// out, and git leaves a file alone that was committed with CRLF.
async fn stages_as_is(cwd: &str, files: &[String]) -> Option<bool> {
    let values = attributes(cwd, files).await?;
    let fields: Vec<&str> = values.split_terminator('\0').collect();
    if fields.len() != files.len() * ATTRIBUTES.len() * 3 {
        return None;
    }
    let off = |value| matches!(value, "unspecified" | "unset");
    let mut to_read = Vec::new();
    for (file, fields) in files.iter().zip(fields.chunks(ATTRIBUTES.len() * 3)) {
        let value = |n: usize| fields[n * 3 + 2];
        if !(0..4).all(|n| off(value(n))) {
            return Some(false);
        }
        match (value(4), value(5)) {
            ("unset", _) => {}
            ("unspecified" | "auto", eol) if off(eol) => {}
            // Always text, so a CRLF committed anyway would be staged as LF.
            ("unspecified" | "auto" | "set", eol) if off(eol) || eol == "lf" => to_read.push(file),
            _ => return Some(false),
        }
    }
    if to_read.len() > MAX_READS {
        return Some(false);
    }
    for file in to_read {
        let bytes = tokio::fs::read(Path::new(cwd).join(file)).await.ok()?;
        if bytes.windows(2).any(|pair| pair == b"\r\n") {
            return Some(false);
        }
    }
    Some(true)
}

/// `git check-attr` over `files`: path, attribute and value for each pair.
async fn attributes(cwd: &str, files: &[String]) -> Option<String> {
    let mut child = command()
        .args(["check-attr", "-z", "--stdin"])
        .args(ATTRIBUTES)
        .current_dir(cwd)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let request: String = files.iter().flat_map(|file| [file, "\0"]).collect();
    // Written while the answer is read, since git answers as it goes and either
    // pipe can fill.
    let (written, out) = tokio::join!(
        async move { stdin.write_all(request.as_bytes()).await },
        child.wait_with_output(),
    );
    written.ok()?;
    let out = out.ok()?;
    out.status.success().then(|| String::from_utf8(out.stdout).ok())?
}
