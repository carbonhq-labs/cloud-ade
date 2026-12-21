//! The desktop and CLI can share a home. Only the server holding serve.lock owns it.

use anyhow::{bail, Context, Result};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tokio::process::Command;

static STOPPED: AtomicBool = AtomicBool::new(false);
const CLI: &str = "carbon.service";
const UNIT: &str = "carbon-desktop.service";

/// AppImage mounts disappear on exit, so the service must open the original image.
pub fn executable() -> Result<PathBuf> {
    if !crate::is_dev() {
        if let Some(image) = std::env::var_os("APPIMAGE")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            return Ok(image);
        }
    }
    Ok(std::env::current_exe()?)
}

fn unit(exe: &Path, analytics: Option<&str>) -> Result<String> {
    let path = exe.to_str().context("non-UTF8 executable path")?;
    if !exe.is_absolute() || path.contains(['\n', '\r']) {
        bail!("invalid desktop executable path");
    }
    let path = path
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%")
        .replace('$', "$$");
    let privacy = if analytics.is_some() {
        "Environment=CARBON_NO_ANALYTICS=1\n"
    } else {
        ""
    };
    Ok(format!(
        r#"[Unit]
Description=Carbon desktop server
ConditionPathExists=!%E/systemd/user/carbon.service

[Service]
{privacy}ExecStart="{path}" --serve
Restart=on-failure
RestartSec=2
KillMode=mixed

[Install]
WantedBy=default.target
"#
    ))
}

async fn systemctl(args: &[&str]) -> Result<()> {
    let output = Command::new("systemctl")
        .arg("--user")
        .args(args)
        .output()
        .await?;
    if !output.status.success() {
        bail!(
            "systemctl: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(())
}

fn unit_dir() -> Result<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::home_dir().map(|p| p.join(".config")))
        .context("no configuration directory")?;
    Ok(config.join("systemd/user"))
}

async fn property(name: &str) -> Option<String> {
    let output = Command::new("systemctl")
        .args(["--user", "show", CLI, "--value", "--property", name])
        .output()
        .await
        .ok()?;
    let value = String::from_utf8(output.stdout).ok()?;
    let value = value.trim();
    (output.status.success() && !value.is_empty()).then(|| value.to_owned())
}

fn cli_unit(text: &str) -> bool {
    text.lines()
        .any(|line| line.starts_with("ExecStart=") && line.ends_with("/carbon-serve\""))
}

// The CLI may have installed its unit under a different XDG_CONFIG_HOME.
async fn cli_installed() -> Result<bool> {
    let path = property("FragmentPath")
        .await
        .map(PathBuf::from)
        .unwrap_or(unit_dir()?.join(CLI));
    match tokio::fs::read_to_string(path).await {
        Ok(text) => Ok(cli_unit(&text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

async fn install(exe: &Path) -> Result<()> {
    let dir = unit_dir()?;
    let path = dir.join(UNIT);
    let wanted = unit(exe, std::env::var("CARBON_NO_ANALYTICS").ok().as_deref())?;
    if tokio::fs::read_to_string(&path).await.ok().as_ref() != Some(&wanted) {
        tokio::fs::create_dir_all(&dir).await?;
        crate::store::write_atomic(&path, wanted).await?;
        systemctl(&["daemon-reload"]).await?;
    }
    systemctl(&["enable", "--now", UNIT]).await
}

fn running(home: &Path) -> Result<bool> {
    let lock = std::fs::File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(home.join("serve.lock"))?;
    match lock.try_lock() {
        Ok(()) => Ok(false),
        Err(std::fs::TryLockError::WouldBlock) => Ok(true),
        Err(std::fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

/// Keep custom homes and development builds independent of the login service.
pub async fn ensure() -> Result<()> {
    static LAST: tokio::sync::Mutex<Option<Instant>> = tokio::sync::Mutex::const_new(None);
    let mut last = LAST.lock().await;
    if STOPPED.load(Ordering::Acquire) || last.is_some_and(|t| t.elapsed() < Duration::from_secs(3))
    {
        return Ok(());
    }
    *last = Some(Instant::now());
    let home = crate::store::get_home_app_dir().await?;
    let exe = executable()?;
    let active = running(&home)?;
    if crate::store::home_override().is_none() {
        // Leave independently installed CLI services alone, including their update channel.
        if active
            && tokio::fs::read_to_string(home.join(crate::serve::PORT_FILE))
                .await
                .is_ok_and(|s| s.lines().nth(3) != Some("desktop"))
        {
            return Ok(());
        }
        if cli_installed().await? {
            // Do not race a CLI restart or replace its update channel.
            if !active {
                systemctl(&["start", CLI]).await?;
            }
            return Ok(());
        }
        match install(&exe).await {
            Ok(()) => return Ok(()),
            Err(e) => eprintln!("[desktop service] {e:#}"),
        }
    }
    if active {
        return Ok(());
    }
    let log = std::fs::File::options()
        .create(true)
        .append(true)
        .open(home.join(crate::serve::SERVER_LOG))?;
    let mut child = Command::new(exe)
        .arg("--serve")
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .process_group(0)
        .spawn()?;
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

/// Retry after an idle restart or a crash without replacing a live server.
pub async fn recover_if_stopped() -> Result<()> {
    if !running(&crate::store::get_home_app_dir().await?)? {
        ensure().await?;
    }
    Ok(())
}

/// Ask the authenticated local server directly, since a stale port file can name a reused PID.
pub async fn stop() -> Result<()> {
    STOPPED.store(true, Ordering::Release);
    let result = stop_owner().await;
    if result.is_err() {
        STOPPED.store(false, Ordering::Release);
    }
    result
}

async fn stop_owner() -> Result<()> {
    let home = crate::store::get_home_app_dir().await?;
    if !running(&home)? {
        return Ok(());
    }
    let port = tokio::fs::read_to_string(home.join(crate::serve::PORT_FILE)).await?;
    if port.lines().nth(3) != Some("desktop") {
        if crate::store::home_override().is_none() && cli_installed().await? {
            if let Some(pid) = property("MainPID").await {
                if pid != "0" && port.lines().nth(2) == Some(pid.as_str()) {
                    return systemctl(&["stop", CLI]).await;
                }
            }
        }
        bail!("A separately started Carbon server owns these sessions. Stop it where it was started, or choose Quit to leave it running.");
    }
    let call = crate::servers::server_invoke(
        crate::servers::LOCAL.into(),
        "stop_desktop_server".into(),
        serde_json::json!({}),
    );
    tokio::time::timeout(Duration::from_secs(3), call)
        .await?
        .map_err(|e| anyhow::anyhow!("{e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unit_preserves_paths_and_rejects_extra_directives() {
        let text = unit(Path::new("/a b/%u/$VAR/\"app\""), Some("1")).unwrap();
        assert!(text.contains(r#"ExecStart="/a b/%%u/$$VAR/\"app\"" --serve"#));
        assert!(text.contains("Environment=CARBON_NO_ANALYTICS=1"));
        assert!(text.contains("ConditionPathExists=!%E/systemd/user/carbon.service"));
        assert!(unit(Path::new("/app\nExecStart=bad"), None).is_err());
    }

    #[test]
    fn recognizes_the_cli_unit_even_while_stopped() {
        assert!(cli_unit(
            "[Service]\nExecStart=\"/home/user/app dir/carbon-serve\"\n"
        ));
        assert!(!cli_unit("ExecStart=\"/opt/another-app\""));
        assert!(!cli_unit(
            &unit(Path::new("/usr/bin/carbon-desktop"), None).unwrap()
        ));
    }

    #[test]
    fn respects_a_live_server_lock() {
        let home = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&home).unwrap();
        let held = std::fs::File::create(home.join("serve.lock")).unwrap();
        held.lock().unwrap();
        assert!(running(&home).unwrap());
        drop(held);
        assert!(!running(&home).unwrap());
        std::fs::remove_dir_all(home).unwrap();
    }
}

/// Opens the window at sign-in through XDG autostart, the way the Mac's login
/// item does. The systemd unit above starts the server on its own.
#[tauri::command]
pub async fn login_item(enabled: Option<bool>) -> Result<bool, String> {
    if crate::is_dev() {
        return Err("Start at login is available in the installed app.".into());
    }
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| std::env::home_dir().map(|home| home.join(".config")))
        .ok_or("No home directory")?;
    let path = config.join("autostart/carbon.desktop");
    match enabled {
        Some(true) => {
            // An AppImage runs from a mount that moves every launch; `APPIMAGE` names the file.
            let exe = match std::env::var_os("APPIMAGE") {
                Some(image) => PathBuf::from(image),
                None => std::env::current_exe().map_err(|e| e.to_string())?,
            };
            tokio::fs::create_dir_all(config.join("autostart")).await.map_err(|e| e.to_string())?;
            crate::store::write_atomic(&path, autostart_entry(&exe)).await.map_err(|e| e.to_string())?;
        }
        Some(false) if path.try_exists().map_err(|e| e.to_string())? => {
            tokio::fs::remove_file(&path).await.map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    path.try_exists().map_err(|e| e.to_string())
}

/// A Desktop Entry whose `Exec` survives spaces and the characters the spec reserves.
fn autostart_entry(exe: &Path) -> String {
    format!("[Desktop Entry]\nType=Application\nName=Carbon\nExec={}\nX-GNOME-Autostart-enabled=true\n", exec_quoted(exe))
}

/// `exe` as the program in a Desktop Entry `Exec` line.
fn exec_quoted(exe: &Path) -> String {
    let mut quoted = String::new();
    // Escaped once for the quoted argument and again for the string value, so a
    // backslash is written four times and the others carry two before them.
    for c in exe.to_string_lossy().chars() {
        match c {
            '\\' => quoted.push_str("\\\\\\\\"),
            '"' | '`' | '$' => {
                quoted.push_str("\\\\");
                quoted.push(c);
            }
            _ => quoted.push(c),
        }
    }
    format!("\"{quoted}\"")
}

/// Make this AppImage the `carbon://` handler. deb and rpm installs get theirs
/// from the bundler; an AppImage installs nothing, and moves when it updates.
pub fn register_url_handler() {
    let (Some(image), Some(home)) = (std::env::var_os("APPIMAGE"), std::env::home_dir()) else { return };
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".local/share"));
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName=Carbon\nExec={} %u\nNoDisplay=true\nMimeType=x-scheme-handler/carbon;\n",
        exec_quoted(Path::new(&image)),
    );
    let path = data.join("applications/carbon-links.desktop");
    if std::fs::read_to_string(&path).is_ok_and(|current| current == entry) {
        return;
    }
    let written = std::fs::create_dir_all(data.join("applications")).and_then(|()| std::fs::write(&path, entry));
    if let Err(e) = written {
        eprintln!("[links] could not register carbon:// links: {e}");
        return;
    }
    let _ = std::process::Command::new("xdg-mime")
        .args(["default", "carbon-links.desktop", "x-scheme-handler/carbon"])
        .status();
}
