use std::path::{Path, PathBuf};

use anyhow::{anyhow, ensure, Context, Result};
use serde::Serialize;
use tokio::fs;

use super::{add_project, clone, home, repo_name, run_clone, Project};
use crate::{git, paths::plain_path, sink::Sink, Fail};

#[derive(Serialize)]
pub struct ProjectFolders {
    path: String,
    home: String,
    parent: Option<String>,
    folders: Vec<String>,
}

fn directory(path: &str, home: &Path) -> Result<PathBuf> {
    let dir = match path {
        "~" | "" => home.to_owned(),
        _ if path.starts_with("~/") || path.starts_with("~\\") => home.join(&path[2..]),
        _ => PathBuf::from(path),
    };
    ensure!(dir.is_absolute(), "Enter an absolute folder path or start with ~/.");
    Ok(dir)
}

/// Browse the chosen machine's filesystem without attaching a project or accessing GitHub.
pub async fn project_folders(path: Option<String>) -> Result<ProjectFolders, Fail> {
    Ok(tokio::task::spawn_blocking(move || -> Result<_> {
        let home = home()?.canonicalize()?;
        let root = directory(path.as_deref().unwrap_or("~"), &home)?
            .canonicalize()
            .context("Folder not found on this machine.")?;
        let mut folders = Vec::new();
        for entry in root.read_dir().context("Cannot open this folder.")? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() || (kind.is_symlink() && entry.path().is_dir()) {
                if let Ok(name) = entry.file_name().into_string() {
                    folders.push(name);
                }
            }
        }
        folders.sort_by_cached_key(|name| name.to_lowercase());
        let display = |path: &Path| plain_path(&path.to_string_lossy());
        Ok(ProjectFolders {
            path: display(&root),
            home: display(&home),
            parent: root.parent().map(display),
            folders,
        })
    })
    .await
    .context("Could not browse this machine.")??)
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && !name.ends_with('.')
        && !name.eq_ignore_ascii_case(".git")
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

/// Keep secrets out of clone progress and the project's persisted Git remote.
fn valid_git_url(source: &str) -> bool {
    let (host, path) = if let Some(scp) = source.strip_prefix("git@") {
        let Some(parts) = scp.split_once(':') else { return false };
        parts
    } else {
        let Some(rest) = source
            .strip_prefix("https://")
            .or_else(|| source.strip_prefix("ssh://").map(|s| s.strip_prefix("git@").unwrap_or(s)))
        else {
            return false;
        };
        let Some((authority, path)) = rest.split_once('/') else { return false };
        let host = match authority.split_once(':') {
            Some((host, port)) if port.parse::<u16>().is_ok_and(|p| p > 0) => host,
            Some(_) => return false,
            None => authority,
        };
        (host, path)
    };
    host.starts_with(|c: char| c.is_ascii_alphanumeric())
        && host.chars().all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c))
        && path.trim_end_matches('/').split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && !part.starts_with('-')
                && part.chars().all(|c| c.is_alphanumeric() || ".-_~+".contains(c))
        })
}

/// A competing create may have won while the network request was in flight.
fn publish(staging: &Path, destination: &Path) -> std::io::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};
        renameat_with(CWD, staging, CWD, destination, RenameFlags::NOREPLACE).map_err(Into::into)
    }
    #[cfg(windows)]
    {
        crate::store::windows_files::rename_exclusive(staging, destination)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        Err(std::io::ErrorKind::Unsupported.into())
    }
}

async fn create_folder(
    parent: &Path,
    name: &str,
    source: Option<&str>,
    github: bool,
    sink: &Sink,
) -> Result<PathBuf> {
    ensure!(valid_name(name), "Enter a project name without path separators.");
    let dir = parent.join(name);
    let conflict = || format!("“{name}” already exists. Choose another name or attach the existing folder.");
    ensure!(!fs::try_exists(&dir).await?, "{}", conflict());
    let Some(source) = source else {
        ensure!(!github, "Choose a GitHub repository.");
        fs::create_dir(&dir).await.with_context(|| format!("Cannot create “{name}” here."))?;
        return Ok(dir);
    };
    if github {
        ensure!(repo_name(source).is_some(), "Choose a GitHub repository.");
    } else {
        ensure!(valid_git_url(source), "Use an HTTPS or SSH Git URL without credentials.");
    }

    let staging = parent.join(format!(".carbon-clone-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging).await.context("Cannot clone into this folder.")?;
    let result = if github {
        clone(source, &staging, sink).await
    } else {
        let mut command = git::command();
        command.args(["clone", "--progress", "--", source]).arg(&staging).env("GIT_ALLOW_PROTOCOL", "https:ssh");
        run_clone(command, source, sink).await
    };
    let result = result.map_err(|e| anyhow!(e)).and_then(|()| {
        publish(&staging, &dir).map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => anyhow!(conflict()),
            _ => anyhow!("Cannot move the clone into “{name}”: {e}"),
        })
    });
    if let Err(error) = result {
        let _ = fs::remove_dir_all(&staging).await;
        return Err(error);
    }
    Ok(dir)
}

/// Attach only a finished checkout or a newly created empty project.
pub async fn create_machine_project(
    parent: String,
    name: String,
    source: Option<String>,
    github: Option<bool>,
    folder_only: Option<bool>,
    sink: Sink,
) -> Result<Vec<Project>, Fail> {
    let parent = fs::canonicalize(directory(&parent, &home()?)?).await.context("Choose an existing folder.")?;
    let path = create_folder(&parent, &name, source.as_deref(), github.unwrap_or(false), &sink).await?;
    if folder_only == Some(true) {
        let project = Project::new(super::canonical(&path.to_string_lossy()).await?);
        return super::with_remotes(vec![project]).await;
    }
    add_project(&path.to_string_lossy()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::projects::{attach_project_folders, read_projects};

    #[test]
    fn only_a_single_project_name_and_uncredentialed_git_url_are_accepted() {
        assert!(valid_name("My project"));
        for name in ["", ".", "..", ".Git", "foo/", "../bar", "a\\b", "D:drive", "a\nb"] {
            assert!(!valid_name(name), "{name:?}");
        }
        for url in
            ["https://example.com/team/tool.git", "git@example.com:team/tool.git", "ssh://git@host:2222/path"]
        {
            assert!(valid_git_url(url), "{url}");
        }
        for url in [
            "https://u:password@host/x",
            "https://token@host/x",
            "https://host/x?token=secret",
            "ssh://git@-host/repo",
            "git@host:-V",
            "git@host:../../etc",
            "ssh://user:pass@host/path",
            "ext::command",
            "--upload-pack=foo",
            "file:///repo",
            "http://host/repo",
            "git@host:x\ny",
        ] {
            assert!(!valid_git_url(url), "{url}");
        }
    }

    #[tokio::test]
    async fn publish_never_replaces_an_existing_empty_directory() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let target = root.join("existing");
        let stage = root.join("incoming");
        fs::create_dir_all(&target).await?;
        fs::create_dir(&stage).await?;
        assert!(publish(&stage, &target).is_err());
        assert!(target.is_dir() && stage.is_dir());
        fs::remove_dir_all(&root).await?;
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn clone_and_attach_a_group() -> Result<()> {
        const KEY: &str = "CARBON_TEST_PROJECT_GROUP";
        let Some(root) = std::env::var_os(KEY).map(PathBuf::from) else {
            let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            fs::create_dir(&root).await?;
            let result = std::process::Command::new(std::env::current_exe()?)
                .args(["--exact", "projects::sources::tests::clone_and_attach_a_group"])
                .env_clear()
                .env(KEY, &root)
                .env("HOME", &root)
                .env("CARBON_HOME", root.join(".carbon"))
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_SSH_COMMAND", r#"sh -c 'git-upload-pack "$HOME/origin"'"#)
                .env("GIT_SSH_VARIANT", "ssh")
                .status()?;
            assert!(result.success() && root.join(".carbon/projects.json").is_file());
            fs::remove_dir_all(&root).await?;
            return Ok(());
        };
        let sink = Sink::new(|_, _| {});
        let empty =
            create_machine_project("~".into(), "Notes".into(), None, None, Some(true), sink.clone()).await?;
        assert!(create_machine_project("~".into(), "Notes".into(), None, None, Some(true), sink.clone())
            .await
            .is_err());
        assert!(git::command().args(["init", "-q", "--bare"]).arg(root.join("origin")).status().await?.success());
        let repo = create_machine_project(
            "~".into(),
            "App".into(),
            Some("git@example.invalid:org/repo".into()),
            None,
            Some(true),
            sink,
        )
        .await?;
        assert!(root.join("App/.git").is_dir());
        assert!(read_projects().await?.is_empty());
        fs::write(root.join("file"), b"").await?;
        let folders = project_folders(None).await?;
        assert_eq!(folders.home, folders.path);
        assert!(folders.folders.contains(&"Notes".to_string()));
        assert!(!folders.folders.contains(&"file".to_string()));
        let group = vec![repo[0].path.clone(), empty[0].path.clone()];
        let list = attach_project_folders(group.clone(), "My project".into(), Some("rocket".into()), None).await?;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].all_folders().collect::<Vec<_>>(), group);
        assert!(attach_project_folders(group, "Oops".into(), None, None).await.is_err());
        let saved = read_projects().await?;
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].name, "My project");
        assert_eq!(saved[0].icon.as_deref(), Some("rocket"));
        Ok(())
    }
}
