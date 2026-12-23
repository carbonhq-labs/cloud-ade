//! Removes a deleted session's worktree after the delete has answered (#116).
//!
//! The repo's cleanup command may run for minutes and a tree with its
//! dependencies holds six figures of files, so a delete that waited for both
//! left its row in the sidebar the whole time. A marker on disk outlives the
//! index entry, so a removal a restart cut short is finished at the next start.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{Context, Result};

use crate::session::{remove_session_worktree, shared_worktree};
use crate::store::SessionIndexItem;
use crate::worktree_setup::{self, CleanupRunning};

static REMOVING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// How long git may take over one tree. Past it the removal is left for the
/// next start, or a git that never returns would hold up every later removal
/// and every restart. Git itself is not killed: a slow disk still finishes.
const GIT_DEADLINE: Duration = if cfg!(test) { Duration::from_secs(3) } else { Duration::from_secs(10 * 60) };

/// One at a time: git's own locks make a concurrent `branch -D` fail, which
/// would leave the branch behind.
static GIT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Whether a worktree is on its way out, so nothing new starts in it.
pub fn is_removing(tree: &str) -> bool {
    let tree = PathBuf::from(tree);
    REMOVING.lock().unwrap().iter().any(|gone| crate::git::same_path(gone, &tree))
}

/// Whether a session's worktree still waits to be removed.
pub async fn is_pending(session_id: &str) -> bool {
    match marker(session_id).await {
        Ok(path) => path.exists(),
        Err(_) => false,
    }
}

async fn markers() -> Result<PathBuf> {
    Ok(crate::store::get_home_app_dir().await?.join("worktree-removals"))
}

async fn marker(session_id: &str) -> Result<PathBuf> {
    Ok(markers().await?.join(format!("{session_id}.json")))
}

/// A removal decided on and not yet run. Holding one keeps the server from
/// restarting and the tree out of the worktree picker.
pub struct Removal {
    item: SessionIndexItem,
    tree: PathBuf,
    /// Left for the next start, so the tree stays off limits until then.
    deferred: bool,
    _counted: CleanupRunning,
}

impl Drop for Removal {
    fn drop(&mut self) {
        if self.deferred {
            return;
        }
        let mut removing = REMOVING.lock().unwrap();
        if let Some(at) = removing.iter().position(|tree| *tree == self.tree) {
            removing.swap_remove(at);
        }
    }
}

impl Removal {
    fn new(item: SessionIndexItem) -> Option<Self> {
        let name = item.worktree_name.as_deref()?;
        let tree = PathBuf::from(crate::store::worktree_path(&item.project_path, name));
        REMOVING.lock().unwrap().push(tree.clone());
        Some(Self { item, tree, deferred: false, _counted: CleanupRunning::new() })
    }

    /// Records the removal of `item`'s worktree, before its index entry goes.
    /// `None` where it has none, or another session works in it.
    pub async fn plan(item: SessionIndexItem) -> Result<Option<Self>> {
        if item.worktree_name.is_none() || shared_worktree(&item).await? {
            return Ok(None);
        }
        if let Err(e) = write_marker(&item).await {
            // Only a restart needs it, so the delete carries on without.
            eprintln!("[worktree removal] could not record {}: {e:#}", item.session_id);
        }
        Ok(Self::new(item))
    }

    /// Runs the removal in the background.
    pub fn start(self) {
        tokio::spawn(self.run());
    }

    /// For a delete that failed. The index entry may be gone all the same, and
    /// then nothing else would ever remove the tree. One still listed keeps its
    /// tree, and an index nobody can read counts as listed.
    pub async fn delete_failed(self) {
        let id = &self.item.session_id;
        match crate::store::get_session_index_item(id).await {
            Ok(None) => self.start(),
            _ => drop_marker(id).await,
        }
    }

    async fn run(mut self) {
        let id = self.item.session_id.clone();
        match self.remove().await {
            Ok(Outcome::Settled) => {}
            Ok(Outcome::Deferred(why)) => {
                eprintln!("worktree for {id} is left for the next start: {why}");
                self.deferred = true;
                return;
            }
            // Final, a live lock above all: tried again later, it could take a
            // tree whose other user has only stopped for the day.
            Err(e) => eprintln!("could not remove worktree for {id}: {e:#}"),
        }
        worktree_setup::forget(&id).await;
        // Last, so a restart before here runs the whole removal again.
        drop_marker(&id).await;
    }

    async fn remove(&self) -> Result<Outcome> {
        // A project on an unmounted drive reads exactly like a tree already gone.
        if !std::path::Path::new(&self.item.project_path).is_dir() {
            return Ok(Outcome::Deferred("its project folder is missing"));
        }
        if shared_worktree(&self.item).await? {
            return Ok(Outcome::Settled);
        }
        worktree_setup::cleanup(&self.item, false).await;
        let _one = GIT.lock().await;
        // Asked again: a session may have started in the tree meanwhile.
        if shared_worktree(&self.item).await? {
            return Ok(Outcome::Settled);
        }
        let removal = async {
            remove_session_worktree(&self.item).await?;
            crate::git::remove_worktree_leftovers(&self.item.project_path, &self.tree).await
        };
        match tokio::time::timeout(GIT_DEADLINE, removal).await {
            Ok(removed) => removed.map(|()| Outcome::Settled),
            Err(_) => Ok(Outcome::Deferred("git took too long")),
        }
    }
}

enum Outcome {
    /// Removed, or left alone for good.
    Settled,
    /// Tried again at the next start.
    Deferred(&'static str),
}

async fn drop_marker(session_id: &str) {
    if let Ok(path) = marker(session_id).await {
        let _ = tokio::fs::remove_file(path).await;
    }
}

async fn write_marker(item: &SessionIndexItem) -> Result<()> {
    tokio::fs::create_dir_all(markers().await?).await?;
    crate::store::write_atomic(&marker(&item.session_id).await?, serde_json::to_string(item)?).await
}

/// At startup: finishes the removals a restart cut short.
pub async fn recover() {
    if let Err(e) = resume().await {
        eprintln!("[worktree removal] could not resume: {e:#}");
    }
}

async fn resume() -> Result<()> {
    let mut entries = match tokio::fs::read_dir(markers().await?).await {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e).context("could not read the pending removals"),
    };
    let index = crate::store::read_index().await?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        let item = tokio::fs::read(&path).await.ok()
            .and_then(|bytes| serde_json::from_slice::<SessionIndexItem>(&bytes).ok());
        // A session still listed is one whose delete failed after this was written.
        let removal = item
            .filter(|item| index.iter().all(|listed| listed.session_id != item.session_id))
            .and_then(Removal::new);
        match removal {
            Some(removal) => removal.start(),
            None => { let _ = tokio::fs::remove_file(&path).await; }
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::Path;
    use std::time::Instant;

    use crate::events::ApprovalPolicy;
    use crate::harness::Harness;
    use crate::models::ModelId;
    use crate::store;

    fn git(at: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .current_dir(at)
            .args(["-c", "user.email=t@example.com", "-c", "user.name=Test"])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }

    /// A session listed in the index, in a worktree of its own.
    async fn session(project: &Path, name: &str) -> (SessionIndexItem, PathBuf) {
        let at = project.to_str().unwrap();
        let tree = crate::git::create_worktree(at, name, "HEAD").await.unwrap();
        let id = uuid::Uuid::now_v7().to_string();
        let item = SessionIndexItem::new(
            &id, Harness::ClaudeCode, &tree, at, Some(name), None,
            "task", ModelId::new("opus"), None, ApprovalPolicy::Auto, false, None,
        );
        store::append_session_index_item(item.clone()).await.unwrap();
        (item, tree.into())
    }

    async fn until_done(id: &str) {
        for _ in 0..200 {
            if !is_pending(id).await {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the removal never finished");
    }

    async fn until_idle() {
        for _ in 0..200 {
            if !crate::worktree_setup::any_running() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("a removal still holds up a restart");
    }

    #[tokio::test]
    #[ignore = "sets CARBON_HOME for the whole process; run it alone"]
    async fn a_delete_answers_before_its_worktree_is_gone() {
        let base = std::env::temp_dir().join(format!("carbon-removal-{}", uuid::Uuid::now_v7()));
        let project = base.join("project");
        std::fs::create_dir_all(&project).unwrap();
        std::env::set_var("CARBON_HOME", base.join("home"));
        let project = std::fs::canonicalize(&project).unwrap();
        let ran = base.join("cleaned-up");
        let config = serde_json::json!({ "worktree": { "cleanup": format!("sleep 2; echo ran >> '{}'", ran.display()) } });
        std::fs::write(project.join("carbon.json"), config.to_string()).unwrap();
        git(&project, &["init", "-q", "."]);
        git(&project, &["add", "-A"]);
        git(&project, &["commit", "-qm", "init"]);
        let at = project.to_str().unwrap();
        let manager = crate::session::manager();

        // The delete answers while the cleanup command still runs.
        let (item, tree) = session(&project, "slow").await;
        let started = Instant::now();
        assert!(manager.delete(&item.session_id).await.unwrap());
        let took = started.elapsed();
        eprintln!("delete answered in {took:?}");
        assert!(took < Duration::from_millis(1500), "waited for the cleanup: {took:?}");
        assert!(store::get_session_index_item(&item.session_id).await.unwrap().is_none());
        assert!(tree.exists() && !ran.exists());
        assert!(crate::worktree_setup::any_running(), "a restart must wait for it");
        assert!(crate::git::list_worktrees(at).await.unwrap().is_empty(), "offered a tree being removed");
        // The app asks again for a hidden child its parent already took along.
        assert!(!manager.delete(&item.session_id).await.unwrap());
        until_done(&item.session_id).await;
        assert!(!tree.exists());
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "ran\n");
        assert!(git(&project, &["branch", "--list", "worktree-slow"]).trim().is_empty());

        // A removal cut short after git took the tree's `.git` file.
        let (item, tree) = session(&project, "cut-short").await;
        write_marker(&item).await.unwrap();
        store::delete_session(&item.session_id).await.unwrap();
        std::fs::remove_file(tree.join(".git")).unwrap();
        recover().await;
        until_done(&item.session_id).await;
        assert!(!tree.exists());
        assert!(git(&project, &["branch", "--list", "worktree-cut-short"]).trim().is_empty());

        // A delete that failed after its marker: the session is still listed.
        let (item, tree) = session(&project, "kept").await;
        write_marker(&item).await.unwrap();
        recover().await;
        assert!(!is_pending(&item.session_id).await);
        assert!(tree.exists());

        // Another session works in the tree.
        let borrower = SessionIndexItem::new(
            "borrower", Harness::ClaudeCode, &item.cwd, at, None, None,
            "task", ModelId::new("opus"), None, ApprovalPolicy::Auto, false, None,
        );
        store::append_session_index_item(borrower).await.unwrap();
        assert!(manager.delete(&item.session_id).await.unwrap());
        assert!(!is_pending(&item.session_id).await);
        assert!(tree.exists());

        // A delete that fails once the index entry is gone still takes the tree.
        let (item, tree) = session(&project, "half-deleted").await;
        let log = store::get_session_path(&item.session_id).await.unwrap();
        std::fs::remove_file(&log).ok();
        std::fs::create_dir_all(&log).unwrap();
        manager.delete(&item.session_id).await.expect_err("a folder is no log to unlink");
        assert!(store::get_session_index_item(&item.session_id).await.unwrap().is_none());
        until_done(&item.session_id).await;
        assert!(!tree.exists());

        // The project's drive is not mounted: kept for a later start.
        let (item, tree) = session(&project, "unmounted").await;
        write_marker(&item).await.unwrap();
        store::delete_session(&item.session_id).await.unwrap();
        let away = base.join("away");
        std::fs::rename(&project, &away).unwrap();
        recover().await;
        until_idle().await;
        assert!(is_pending(&item.session_id).await);
        std::fs::rename(&away, &project).unwrap();
        assert!(is_removing(tree.to_str().unwrap()), "a tree still to be removed was offered");
        recover().await;
        until_done(&item.session_id).await;
        assert!(!tree.exists());

        // Git never returns: the restart it would block goes ahead.
        let (item, tree) = session(&project, "hung").await;
        let hook = project.join(".git/hooks/reference-transaction");
        std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
        std::fs::write(&hook, "#!/bin/sh\nsleep 8\n").unwrap();
        std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        manager.delete(&item.session_id).await.unwrap();
        until_idle().await;
        assert!(is_pending(&item.session_id).await);
        std::fs::remove_file(&hook).unwrap();
        recover().await;
        until_done(&item.session_id).await;
        assert!(!tree.exists());

        std::fs::remove_dir_all(base).ok();
    }
}
