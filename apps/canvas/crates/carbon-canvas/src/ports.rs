//! The ports canvases are served on. They are used again after a restart, because the web view
//! keeps the editor's program by address, and a new address means loading it all again.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Mutex, PoisonError};

static TAKEN: Mutex<BTreeSet<u16>> = Mutex::new(BTreeSet::new());

pub struct Port {
    pub number: u16,
}

impl Port {
    /// Starts a server on the first remembered port that is free, or on a new one.
    pub fn claim<T>(home: &Path, start: impl Fn(u16) -> Result<T, String>) -> Result<(Port, T), String> {
        let list = home.join("ports.json");
        let mut taken = TAKEN.lock().unwrap_or_else(PoisonError::into_inner);
        let mut known: Vec<u16> = std::fs::read(&list).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        for number in known.iter().copied().filter(|p| !taken.contains(p)) {
            if let Ok(server) = start(number) {
                taken.insert(number);
                return Ok((Port { number }, server));
            }
        }
        let mut last = String::new();
        for _ in 0..8 {
            let free = std::net::TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map_err(|e| e.to_string())?.port();
            match start(free) {
                Ok(server) => {
                    known.push(free);
                    let _ = std::fs::write(&list, serde_json::to_vec(&known).unwrap_or_default());
                    taken.insert(free);
                    return Ok((Port { number: free }, server));
                }
                Err(why) => last = why,
            }
        }
        Err(last)
    }
}

impl Drop for Port {
    fn drop(&mut self) { TAKEN.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.number); }
}
