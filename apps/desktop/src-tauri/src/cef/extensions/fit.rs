//! Puts `shim.js` in front of an extension's own code, in its worker and in
//! each of its pages.

use super::access::needs_every_site;
use super::bridge;
use serde_json::{json, Value};
use std::io::{self, Write};
use std::path::{Component, Path};

const SHIM: &str = include_str!("shim.js");
const SHIM_FILE: &str = "carbon_shim.js";
const WORKER_FILE: &str = "carbon_worker.js";
const TAG: &[u8] = b"<script src=\"/carbon_shim.js\"></script>";

/// Written again at every launch, so an extension installed long ago runs with
/// the shim Carbon has now.
pub fn write_shim(dir: &Path) -> io::Result<()> {
    std::fs::write(dir.join(SHIM_FILE), SHIM.replace("%BRIDGE%", bridge::ID))
}

/// Fits a freshly unpacked extension in `dir`. The caller writes `manifest`.
pub fn fit(dir: &Path, manifest: &mut Value) -> io::Result<()> {
    create(&dir.join(SHIM_FILE), "")?;
    write_shim(dir)?;
    if let Some(worker) = manifest["background"]["service_worker"].as_str().map(str::to_owned) {
        let worker = worker.strip_prefix("./").unwrap_or(&worker).trim_start_matches('/').to_owned();
        // It names where Carbon writes next, so it has to be a file of its own.
        let inside = Path::new(&worker).components().all(|part| matches!(part, Component::Normal(_)));
        if !inside || !dir.join(&worker).is_file() {
            return Err(io::Error::other("its background script is missing"));
        }
        // Beside the one it stands in for: `importScripts` and `fetch` read
        // relative addresses from the worker's own.
        let beside = match worker.rsplit_once('/') {
            Some((folder, _)) => format!("{folder}/{WORKER_FILE}"),
            None => WORKER_FILE.to_owned(),
        };
        let (shim, own) = (json!(format!("/{SHIM_FILE}")), json!(format!("/{worker}")));
        let text = match manifest["background"]["type"].as_str() {
            Some("module") => format!("import {shim};\nimport {own};\n"),
            _ => format!("importScripts({shim}, {own});\n"),
        };
        create(&dir.join(&beside), &text)?;
        manifest["background"]["service_worker"] = json!(beside);
    }
    // A list of who may write to it, without Carbon's own on it, shuts the
    // shim's messages out.
    if let Some(allowed) = manifest.get_mut("externally_connectable").and_then(Value::as_object_mut) {
        match allowed.entry("ids").or_insert_with(|| json!([])).as_array_mut() {
            Some(ids) if !ids.iter().any(|id| id == "*") => ids.push(json!(bridge::ID)),
            _ => {}
        }
    }
    if needs_every_site(manifest) {
        match manifest["host_permissions"].as_array_mut() {
            Some(hosts) => hosts.push(json!("<all_urls>")),
            None => manifest["host_permissions"] = json!(["<all_urls>"]),
        }
    }
    let sandboxed: Vec<_> = manifest["sandbox"]["pages"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|p| dir.join(p.trim_start_matches('/'))).collect();
    pages(dir, &sandboxed)
}

/// Never over a file the extension brought.
fn create(path: &Path, text: &str) -> io::Result<()> {
    std::fs::File::create_new(path)?.write_all(text.as_bytes())
}

fn pages(dir: &Path, skip: &[std::path::PathBuf]) -> io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let (path, kind) = entry.map(|e| (e.path(), e.file_type()))?;
        if kind?.is_dir() {
            pages(&path, skip)?;
        } else if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")) && !skip.contains(&path) {
            let page = std::fs::read(&path)?;
            let at = opening(&page);
            std::fs::write(&path, [&page[..at], TAG, &page[at..]].concat())?;
        }
    }
    Ok(())
}

/// Where a page's first script goes: inside its head, else after whatever the
/// document opens with.
fn opening(page: &[u8]) -> usize {
    let lower = page.to_ascii_lowercase();
    let after = |tag: &[u8]| {
        let mut from = 0;
        while let Some(at) = lower[from..].windows(tag.len()).position(|w| w == tag).map(|at| from + at) {
            from = at + tag.len();
            // `<head>`, not `<header>`.
            if lower.get(from).is_some_and(|b| *b == b'>' || b.is_ascii_whitespace()) {
                return lower[from..].iter().position(|b| *b == b'>').map(|end| from + end + 1);
            }
        }
        None
    };
    after(b"<head").or_else(|| after(b"<html")).or_else(|| after(b"<!doctype")).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shim_goes_first_everywhere() {
        let dir = std::env::temp_dir().join(format!("carbon-fit-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("js")).unwrap();
        for page in ["popup.html", "js/deep.HTML", "box.html"] {
            std::fs::write(dir.join(page), "<!DOCTYPE html><html><head lang=x><script src=a.js></script></head></html>").unwrap();
        }
        std::fs::write(dir.join("js/bg.js"), "").unwrap();
        std::fs::write(dir.join("bg.js"), "").unwrap();
        let mut manifest = json!({
            "background": { "service_worker": "/js/bg.js" },
            "externally_connectable": { "matches": ["https://a.test/*"] },
            "permissions": ["activeTab"],
            "sandbox": { "pages": ["box.html"] },
        });
        fit(&dir, &mut manifest).unwrap();
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();
        assert_eq!(manifest["background"]["service_worker"], "js/carbon_worker.js");
        assert_eq!(read("js/carbon_worker.js"), "importScripts(\"/carbon_shim.js\", \"/js/bg.js\");\n");
        assert_eq!(manifest["externally_connectable"]["ids"], json!([bridge::ID]));
        assert_eq!(manifest["host_permissions"], json!(["<all_urls>"]));
        for page in ["popup.html", "js/deep.HTML"] {
            assert!(read(page).starts_with("<!DOCTYPE html><html><head lang=x><script src=\"/carbon_shim.js\"></script><script src=a.js>"), "{page}");
        }
        assert!(!read("box.html").contains("carbon_shim"), "a sandboxed page has no extension calls to answer");
        assert!(read(SHIM_FILE).contains(bridge::ID) && !read(SHIM_FILE).contains("%BRIDGE%"));

        assert!(fit(&dir, &mut json!({})).is_err(), "a file of the extension's own is never replaced");
        std::fs::remove_file(dir.join(SHIM_FILE)).unwrap();
        let mut module = json!({ "background": { "service_worker": "bg.js", "type": "module" } });
        fit(&dir, &mut module).unwrap();
        assert_eq!(read(WORKER_FILE), "import \"/carbon_shim.js\";\nimport \"/bg.js\";\n");
        assert!(module.get("externally_connectable").is_none() && module.get("host_permissions").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_worker_that_is_no_file_of_its_own_is_refused() {
        let root = std::env::temp_dir().join(format!("carbon-fit-{}", uuid::Uuid::new_v4()));
        let dir = root.join("1");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(root.join("bg.js"), "").unwrap();
        for worker in ["src/../../bg.js", "../bg.js", "/../bg.js", "src", "gone.js", ""] {
            let _ = std::fs::remove_file(dir.join(SHIM_FILE));
            assert!(fit(&dir, &mut json!({ "background": { "service_worker": worker } })).is_err(), "{worker}");
        }
        assert!(!root.join(WORKER_FILE).exists() && !dir.join("src").join(WORKER_FILE).exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_page_with_no_head_gets_it_too() {
        for (page, at) in [("<header></header>", 0), ("<!doctype html><p>", 15), ("<html><header>", 6), ("<HEAD\n><title>", 7), ("", 0), ("<head", 0)] {
            assert_eq!(opening(page.as_bytes()), at, "{page}");
        }
    }
}
