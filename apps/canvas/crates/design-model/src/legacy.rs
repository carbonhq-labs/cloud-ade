//! Read the old editor's reserved names without rewriting text, URLs or custom attributes.
use serde::{Deserialize, Deserializer};

use crate::Props;

const ATTRIBUTES: &[&str] = &[
    "page", "device", "status-time", "status-battery", "status-signal", "status-wifi",
    "status-tone", "three", "interactions", "play-id", "export", "canvas", "key", "node",
    "repeat", "play-frame", "play-still", "play-size", "play-hit", "play-hotspots",
];

pub(super) fn attributes<'de, D: Deserializer<'de>>(d: D) -> Result<Props, D::Error> {
    let mut props = Props::deserialize(d)?;
    if props.keys().any(|key| key.starts_with("data-sheet-")) {
        for name in ATTRIBUTES {
            if let Some(value) = props.remove(format!("data-sheet-{name}").as_str()) {
                props.entry(format!("data-design-{name}").into()).or_insert(value);
            }
        }
    }
    Ok(props)
}

pub(super) fn styles<'de, D: Deserializer<'de>>(d: D) -> Result<Props, D::Error> {
    let mut props = Props::deserialize(d)?;
    if let Some(value) = props.remove("-sheet-material") {
        props.entry(crate::material::PROPERTY.into()).or_insert(value);
    }
    Ok(props)
}

pub(super) fn selector<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let mut css = String::deserialize(d)?;
    if css.contains("[data-sheet-") {
        for name in ATTRIBUTES {
            let old = format!("[data-sheet-{name}");
            let new = format!("[data-design-{name}");
            let mut start = 0;
            while let Some(i) = css[start..].find(&old) {
                let pos = start + i;
                start = pos + old.len();
                if css[start..].starts_with([']', '=', '~', '|', '^', '$', '*', ' ']) {
                    css.replace_range(pos..start, &new);
                    start = pos + new.len();
                }
            }
        }
    }
    Ok(css)
}
