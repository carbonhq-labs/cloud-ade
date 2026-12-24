//! Xcode's own tool for simulators, and what it lists.

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;

pub const QUICK: Duration = Duration::from_secs(60);
pub const SLOW: Duration = Duration::from_secs(300);

/// The Xcode in use. One set to the bare command line tools is passed over for
/// an installed Xcode, since only a whole one has simulators.
pub async fn developer_dir() -> Result<PathBuf, String> {
    static FOUND: Mutex<Option<(Instant, PathBuf)>> = Mutex::new(None);
    if let Some((at, dir)) = FOUND.lock().unwrap().clone() {
        if at.elapsed() < Duration::from_secs(60) {
            return Ok(dir);
        }
    }
    if !cfg!(target_os = "macos") {
        return Err("The iOS Simulator needs a Mac.".into());
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("DEVELOPER_DIR").map(PathBuf::from).into_iter().collect();
    if let Ok(out) = tokio::process::Command::new("/usr/bin/xcode-select").arg("-p").output().await {
        dirs.push(String::from_utf8_lossy(&out.stdout).trim().into());
    }
    dirs.push("/Applications/Xcode.app/Contents/Developer".into());
    dirs.push("/Applications/Xcode-beta.app/Contents/Developer".into());
    let dir = dirs
        .into_iter()
        .find(|dir| dir.join("usr/bin/simctl").is_file())
        .ok_or("Install Xcode from the App Store to use the iOS Simulator.")?;
    *FOUND.lock().unwrap() = Some((Instant::now(), dir.clone()));
    Ok(dir)
}

/// Runs `simctl` and answers its stdout, or the useful line of its error.
pub async fn simctl(args: &[&str], limit: Duration) -> Result<String, String> {
    simctl_with(args, None, limit).await
}

pub async fn simctl_with(args: &[&str], input: Option<&str>, limit: Duration) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;
    let dir = developer_dir().await?;
    // Tests keep to a device set of their own, as the engine does.
    let set = std::env::var("CARBON_SIMULATOR_SET").ok();
    let mut child = tokio::process::Command::new(dir.join("usr/bin/simctl"))
        .args(set.iter().flat_map(|set| ["--set", set]))
        .args(args)
        .env("DEVELOPER_DIR", &dir)
        // `pbcopy` reads its input in the locale's encoding.
        .env("LC_ALL", "en_US.UTF-8")
        // For an app it opens: `print` as it happens, not once 4KB is full,
        // and what goes through the system's logger too.
        .env("SIMCTL_CHILD_NSUnbufferedIO", "YES")
        .env("SIMCTL_CHILD_OS_ACTIVITY_DT_MODE", "enable")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Could not run simctl: {e}"))?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        stdin.write_all(input.as_bytes()).await.map_err(|e| e.to_string())?;
    }
    let out = tokio::time::timeout(limit, child.wait_with_output())
        .await
        .map_err(|_| format!("`simctl {}` did not finish in time.", args.first().unwrap_or(&"")))?
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    Err(reason(&String::from_utf8_lossy(&out.stderr)))
}

/// simctl wraps the one line that says what went wrong in two that do not.
fn reason(stderr: &str) -> String {
    stderr
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("An error was encountered processing the command"))
        .next_back()
        .unwrap_or("simctl failed without saying why.")
        .to_string()
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Listing {
    #[serde(rename = "devicetypes")]
    pub types: Vec<DeviceType>,
    pub runtimes: Vec<Runtime>,
    devices: std::collections::HashMap<String, Vec<Device>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DeviceType {
    pub name: String,
    pub identifier: String,
    pub product_family: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Runtime {
    pub name: String,
    pub identifier: String,
    pub version: String,
    pub is_available: bool,
    pub platform: Option<String>,
    pub supported_device_types: Vec<DeviceType>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Device {
    pub udid: String,
    pub name: String,
    pub state: String,
    pub is_available: bool,
    pub device_type_identifier: String,
    #[serde(skip)]
    pub runtime: String,
}

impl Device {
    pub fn booted(&self) -> bool {
        self.state == "Booted"
    }
}

/// Every simulator, model and system Xcode has.
pub async fn list() -> Result<Listing, String> {
    let raw = simctl(&["list", "--json"], QUICK).await?;
    serde_json::from_str(&raw).map_err(|e| format!("Could not read simctl's list: {e}"))
}

impl Listing {
    /// The iPhones and iPads that can start, each with its system's name.
    pub fn devices(&self) -> Vec<Device> {
        let mut out = Vec::new();
        for runtime in self.systems() {
            for device in self.devices.get(&runtime.identifier).into_iter().flatten() {
                if device.is_available && self.usable(&device.device_type_identifier) {
                    out.push(Device { runtime: runtime.name.clone(), ..device.clone() });
                }
            }
        }
        out
    }

    pub fn find(&self, udid: &str) -> Option<Device> {
        self.devices().into_iter().find(|d| d.udid == udid)
    }

    pub fn model(&self, identifier: &str) -> String {
        self.types.iter().find(|t| t.identifier == identifier).map(|t| t.name.clone()).unwrap_or_default()
    }

    /// Installed iOS versions, newest first.
    pub fn systems(&self) -> Vec<&Runtime> {
        let mut systems: Vec<_> = self
            .runtimes
            .iter()
            .filter(|r| r.is_available && r.platform.as_deref().map_or(r.name.starts_with("iOS"), |p| p == "iOS"))
            .collect();
        systems.sort_by_key(|r| std::cmp::Reverse(version(&r.version)));
        systems
    }

    /// iPhone Duo folds between two screens, which the engine does not follow.
    fn usable(&self, kind: &str) -> bool {
        !kind.ends_with(".iPhone-Duo")
            && self.types.iter().any(|t| t.identifier == kind && matches!(t.product_family.as_str(), "iPhone" | "iPad"))
    }

    /// What a project with no pick gets: the newest Pro iPhone, or the newest
    /// iPhone where there is none, on the newest iOS that has one.
    pub fn default_device(&self) -> Option<(&DeviceType, &Runtime)> {
        let number = |t: &DeviceType| t.name.split(' ').nth(1).and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
        self.systems().into_iter().find_map(|system| {
            let phones = system.supported_device_types.iter().filter(|t| t.name.starts_with("iPhone") && self.usable(&t.identifier));
            Some((phones.max_by_key(|t| (number(t), t.name.ends_with(" Pro")))?, system))
        })
    }
}

fn version(text: &str) -> Vec<u32> {
    text.split('.').map(|part| part.parse().unwrap_or(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listing() -> Listing {
        serde_json::from_value(serde_json::json!({
            "devicetypes": [
                { "name": "iPhone 18 Pro", "identifier": "t.iPhone-18-Pro", "productFamily": "iPhone" },
                { "name": "iPhone 18", "identifier": "t.iPhone-18", "productFamily": "iPhone" },
                { "name": "iPhone Duo", "identifier": "t.iPhone-Duo", "productFamily": "iPhone" },
                { "name": "Apple Watch", "identifier": "t.Watch", "productFamily": "Apple Watch" }
            ],
            "runtimes": [
                { "name": "iOS 9.3", "identifier": "r.9", "version": "9.3", "isAvailable": true, "platform": "iOS", "supportedDeviceTypes": [] },
                { "name": "iOS 28.0", "identifier": "r.28", "version": "28.0", "isAvailable": true, "platform": "iOS", "supportedDeviceTypes": [
                    { "name": "iPhone Duo", "identifier": "t.iPhone-Duo", "productFamily": "iPhone" }
                ] },
                { "name": "iOS 27.2", "identifier": "r.27", "version": "27.2", "isAvailable": true, "platform": "iOS", "supportedDeviceTypes": [
                    { "name": "iPhone 18 Pro", "identifier": "t.iPhone-18-Pro", "productFamily": "iPhone" },
                    { "name": "iPhone 18", "identifier": "t.iPhone-18", "productFamily": "iPhone" },
                    { "name": "iPhone Duo", "identifier": "t.iPhone-Duo", "productFamily": "iPhone" }
                ] },
                { "name": "watchOS 27", "identifier": "r.w", "version": "28.0", "isAvailable": true, "platform": "watchOS", "supportedDeviceTypes": [] }
            ],
            "devices": {
                "r.27": [
                    { "udid": "A", "name": "Mine", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "t.iPhone-18" },
                    { "udid": "B", "name": "Fold", "state": "Booted", "isAvailable": true, "deviceTypeIdentifier": "t.iPhone-Duo" }
                ],
                "r.w": [{ "udid": "C", "name": "Watch", "state": "Booted", "isAvailable": true, "deviceTypeIdentifier": "t.Watch" }]
            }
        })).unwrap()
    }

    #[test]
    fn a_project_with_no_pick_gets_the_newest_pro_iphone_the_engine_can_show() {
        let listing = listing();
        let (phone, system) = listing.default_device().unwrap();
        assert_eq!((phone.name.as_str(), system.name.as_str()), ("iPhone 18 Pro", "iOS 27.2"));
    }

    #[test]
    fn only_devices_the_engine_can_show_are_listed() {
        let names: Vec<_> = listing().devices().into_iter().map(|d| (d.name, d.runtime)).collect();
        assert_eq!(names, [("Mine".to_string(), "iOS 27.2".to_string())]);
    }

    #[test]
    fn simctls_error_is_its_last_line() {
        let raw = "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to clone device in current state: Booted\n";
        assert_eq!(reason(raw), "Unable to clone device in current state: Booted");
    }
}
