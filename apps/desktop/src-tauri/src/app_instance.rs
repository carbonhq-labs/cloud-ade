//! One Carbon window per data directory on Windows and Linux. A second launch,
//! including the one Windows and Linux start to open a `carbon://` link, hands
//! its links to the first and exits. The Mac gets both from the OS.

use std::path::PathBuf;

use tauri::AppHandle;

fn home() -> Option<PathBuf> {
    crate::store::home_override().or_else(|| std::env::home_dir().map(|home| home.join(".carbon")))
}

/// Links on the command line, which is how Windows and Linux hand a scheme to its app.
pub fn launch_links() -> Vec<String> {
    std::env::args().skip(1).filter(|arg| arg.starts_with("carbon://")).collect()
}

/// Raise the window and open the newest link among `links`.
pub fn wake(app: &AppHandle, links: &[String]) {
    crate::tray::restore(app);
    crate::deep_link::open(app, links);
}

#[cfg(target_os = "linux")]
mod imp {
    use std::io::{self, Read, Write};
    use std::os::unix::net::{UnixListener, UnixStream};

    use tauri::AppHandle;

    /// The listener when this is the first window, or `None` once the links went to it.
    pub fn claim() -> io::Result<Option<UnixListener>> {
        let home = super::home().ok_or_else(|| io::Error::other("No Carbon home"))?;
        let path = home.join("window.sock");
        if let Ok(mut first) = UnixStream::connect(&path) {
            first.write_all(super::launch_links().join("\n").as_bytes())?;
            return Ok(None);
        }
        // Nothing answered, so the file is a crashed window's.
        let _ = std::fs::remove_file(&path);
        std::fs::create_dir_all(&home)?;
        UnixListener::bind(&path).map(Some)
    }

    pub fn listen(app: &AppHandle, listener: UnixListener) {
        let app = app.clone();
        let spawned = std::thread::Builder::new().name("carbon-activate".into()).spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut text = String::new();
                let _ = stream.take(64 * 1024).read_to_string(&mut text);
                let links: Vec<String> = text.lines().map(str::to_owned).collect();
                super::wake(&app, &links);
            }
        });
        if let Err(e) = spawned {
            eprintln!("[instance] could not listen for a second launch: {e}");
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::io;

    use tauri::AppHandle;

    fn inbox() -> Option<std::path::PathBuf> {
        super::home().map(|home| home.join("opened-links"))
    }

    /// Leave this launch's links where the first window reads them on waking.
    pub fn hand_over() -> io::Result<()> {
        let links = super::launch_links();
        let Some(path) = inbox().filter(|_| !links.is_empty()) else { return Ok(()) };
        std::fs::create_dir_all(path.parent().unwrap_or(path.as_path()))?;
        std::fs::write(path, links.join("\n"))
    }

    pub fn woken(app: &AppHandle) {
        let links = inbox()
            .and_then(|path| std::fs::read_to_string(&path).ok().inspect(|_| { let _ = std::fs::remove_file(&path); }))
            .map(|text| text.lines().map(str::to_owned).collect::<Vec<_>>())
            .unwrap_or_default();
        super::wake(app, &links);
    }
}

pub use imp::*;
