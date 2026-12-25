//! The Chrome Web Store's download and update addresses, the ones Chrome uses.

use super::package::{is_id, is_version, MAX_PACKAGE};
use std::time::Duration;

const SERVICE: &str = "https://clients2.google.com/service/update2/crx";

fn address(response: &str, ids: impl Iterator<Item = (String, Option<String>)>) -> String {
    let asked: String = ids
        .map(|(id, version)| match version {
            Some(version) => format!("&x=id%3D{id}%26v%3D{version}%26uc"),
            None => format!("&x=id%3D{id}%26installsource%3Dondemand%26uc"),
        })
        .collect();
    format!("{SERVICE}?response={response}&prodversion={}&acceptformat=crx3{asked}", crate::chromium::chrome_version())
}

pub async fn download(id: &str) -> Result<Vec<u8>, String> {
    if !is_id(id) {
        return Err("That isn’t an extension.".into());
    }
    let failed = |e: reqwest::Error| format!("Could not reach the Chrome Web Store: {}", e.without_url());
    let mut answer = crate::http()
        .get(address("redirect", std::iter::once((id.to_owned(), None))))
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(failed)?;
    let mut package = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(failed)? {
        package.extend_from_slice(&chunk);
        if package.len() as u64 > MAX_PACKAGE {
            return Err("This extension is too large.".into());
        }
    }
    // What it answers for one that is not there: 204, and nothing in it.
    if package.is_empty() {
        return Err("The Chrome Web Store has no version of this extension for Carbon.".into());
    }
    Ok(package)
}

/// Which of `have` (id and version) the store has a later version of.
pub async fn updates(have: &[(String, String)]) -> Result<Vec<(String, String)>, String> {
    let mut found = Vec::new();
    // A web address only holds so many.
    for some in have.chunks(20) {
        let url = address("updatecheck", some.iter().map(|(id, version)| (id.clone(), Some(version.clone()))));
        let answer = crate::http().get(url).timeout(Duration::from_secs(30)).send().await.and_then(reqwest::Response::error_for_status);
        let text = match answer {
            Ok(answer) => answer.text().await,
            Err(e) => Err(e),
        };
        found.extend(versions(&text.map_err(|e| e.without_url().to_string())?));
    }
    Ok(found)
}

/// The versions in an update answer, which is a few flat XML elements.
fn versions(xml: &str) -> Vec<(String, String)> {
    let attribute = |element: &str, name: &str| {
        element.split_once(&format!(" {name}=\"")).and_then(|(_, rest)| rest.split_once('"')).map(|(value, _)| value.to_owned())
    };
    xml.split("<app ")
        .skip(1)
        .filter_map(|app| {
            let id = attribute(&format!(" {app}"), "appid").filter(|id| is_id(id))?;
            let check = app.split_once("<updatecheck")?.1.split('>').next()?;
            let version = attribute(check, "version").filter(|v| is_version(v))?;
            (attribute(check, "status").as_deref() == Some("ok")).then_some((id, version))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Trimmed from a real answer, 24 December 2026.
    #[test]
    fn an_update_answer_is_read() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?><gupdate protocol="2.0"><daystart elapsed_days="7297"/><app appid="ddkjiahejlhfcafbddmgiahcphecmpfh" cohort="1::" status="ok"><updatecheck _esbAllowlist="true" codebase="https://clients2.googleusercontent.com/x.crx" size="9422984" status="ok" version="2026.1223.54"/></app><app appid="nngceckbapebfimnlniiiahkandclblb" status="ok"><updatecheck _esbAllowlist="true" status="noupdate"/></app><app appid="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" status="error-unknownApplication"/></gupdate>"#;
        assert_eq!(versions(xml), [("ddkjiahejlhfcafbddmgiahcphecmpfh".to_owned(), "2026.1223.54".to_owned())]);
        assert!(versions("<html>").is_empty());
    }

    #[test]
    fn it_asks_the_way_chrome_does() {
        let id = "ddkjiahejlhfcafbddmgiahcphecmpfh".to_owned();
        let url = address("updatecheck", [(id, Some("1.0".to_owned()))].into_iter());
        assert!(url.ends_with("&acceptformat=crx3&x=id%3Dddkjiahejlhfcafbddmgiahcphecmpfh%26v%3D1.0%26uc"), "{url}");
        assert!(url.contains("prodversion=154."), "{url}");
    }
}
