//! Read the old editor's reserved names without rewriting text, URLs or custom attributes.
use std::borrow::Borrow;
use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer};

pub(super) const ATTRIBUTES: &[&str] = &[
    "page", "device", "status-time", "status-battery", "status-signal", "status-wifi",
    "status-tone", "three", "interactions", "play-id", "export", "canvas", "key", "node",
    "repeat", "play-frame", "play-still", "play-size", "play-hit", "play-hotspots",
];

pub(super) fn renamed(name: &str) -> Option<String> {
    let suffix = name.strip_prefix("data-sheet-")?;
    ATTRIBUTES.contains(&suffix).then(|| format!("data-design-{suffix}"))
}

pub(super) fn attribute<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let name = String::deserialize(d)?;
    Ok(renamed(&name).unwrap_or(name))
}

pub(super) fn attributes<'de, D, K, V>(d: D) -> Result<BTreeMap<K, V>, D::Error>
where
    D: Deserializer<'de>,
    K: Deserialize<'de> + Ord + Borrow<str> + From<String>,
    V: Deserialize<'de>,
{
    let mut props = BTreeMap::<K, V>::deserialize(d)?;
    if props.keys().any(|key| key.borrow().starts_with("data-sheet-")) {
        for name in ATTRIBUTES {
            if let Some(value) = props.remove(format!("data-sheet-{name}").as_str()) {
                props.entry(format!("data-design-{name}").into()).or_insert(value);
            }
        }
    }
    Ok(props)
}

pub(super) fn styles<'de, D, K, V>(d: D) -> Result<BTreeMap<K, V>, D::Error>
where
    D: Deserializer<'de>,
    K: Deserialize<'de> + Ord + Borrow<str> + From<&'static str>,
    V: Deserialize<'de>,
{
    let mut props = BTreeMap::<K, V>::deserialize(d)?;
    if let Some(value) = props.remove("-sheet-material") {
        props.entry(crate::material::PROPERTY.into()).or_insert(value);
    }
    Ok(props)
}

pub(super) fn optional_styles<'de, D: Deserializer<'de>>(d: D) -> Result<Option<BTreeMap<String, Option<String>>>, D::Error> {
    let mut patch = Option::<BTreeMap<String, Option<String>>>::deserialize(d)?;
    if let Some(props) = &mut patch && let Some(value) = props.remove("-sheet-material") {
        props.entry(crate::material::PROPERTY.into()).or_insert(value);
    }
    Ok(patch)
}

pub(super) fn optional_selector<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(Option::<String>::deserialize(d)?.map(selector_names))
}

pub(super) fn selector<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(selector_names(String::deserialize(d)?))
}

pub(super) fn selector_names(css: String) -> String {
    rewrite_selector(css, renamed)
}

fn rewrite_selector(css: String, rename: impl Fn(&str) -> Option<String>) -> String {
    if !css.contains('[') { return css; }
    let mut out = String::new();
    let mut copied = 0;
    let mut chars = css.char_indices().peekable();
    while let Some((_, ch)) = chars.next() {
        match ch {
            '\\' => { chars.next(); }
            '"' | '\'' => {
                while let Some((_, c)) = chars.next() {
                    if c == ch { break; }
                    if c == '\\' { chars.next(); }
                }
            }
            '[' => {
                while chars.next_if(|(_, c)| c.is_ascii_whitespace()).is_some() {}
                let Some(&(start, _)) = chars.peek() else { break };
                while let Some(&(_, c)) = chars.peek() {
                    if c == '\\' { chars.next(); }
                    else if c.is_ascii() && !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_') { break; }
                    chars.next();
                }
                let end = chars.peek().map_or(css.len(), |&(i, _)| i);
                let name = css[start..end].replace('\\', "").to_ascii_lowercase();
                if let Some(new) = rename(&name) {
                    out.push_str(&css[copied..start]);
                    out.push_str(&new);
                    copied = end;
                }
            }
            _ => {}
        }
    }
    if copied == 0 { return css; }
    out.push_str(&css[copied..]);
    out
}

/// Before Design, a site could use the new page marker as an ordinary custom attribute.
/// Move those values and their selectors aside before parsing the editor's own page names.
pub fn preserve_custom_page_attributes(doc: &mut serde_json::Value) {
    let Some(nodes) = doc["nodes"].as_object() else { return };
    let attributes = |node: &serde_json::Value| node["attributes"].get(crate::PAGE_ATTRIBUTE).is_some();
    if !nodes.values().any(attributes) { return; }
    let keys: std::collections::HashSet<_> = nodes.values().filter_map(|n| n["attributes"].as_object())
        .flat_map(|attrs| attrs.keys()).filter(|key| key.starts_with("data-user-design-page")).collect();
    let mut custom = "data-user-design-page".to_owned();
    for i in 1.. {
        if !keys.contains(&custom) { break; }
        custom = format!("data-user-design-page-{i}");
    }
    rename_page_attributes(doc, &custom);
}

/// Older version 2 readers use the original attribute to distinguish pages from ordinary layers.
pub fn write_v2_page_attributes(doc: &mut serde_json::Value) {
    rename_page_attributes(doc, "data-sheet-page");
}

fn rename_page_attributes(doc: &mut serde_json::Value, target: &str) {
    let Some(nodes) = doc.get_mut("nodes").and_then(|v| v.as_object_mut()) else { return };
    for node in nodes.values_mut() {
        if let Some(attrs) = node.get_mut("attributes").and_then(|v| v.as_object_mut())
            && let Some(value) = attrs.remove(crate::PAGE_ATTRIBUTE)
        {
            attrs.insert(target.to_owned(), value);
        }
    }
    let Some(sheets) = doc.get_mut("stylesheets").and_then(|v| v.as_object_mut()) else { return };
    for sheet in sheets.values_mut() {
        let Some(rules) = sheet.get_mut("rules").and_then(|v| v.as_object_mut()) else { continue };
        for rule in rules.values_mut() {
            if let Some(serde_json::Value::String(css)) = rule.get_mut("selector") {
                *css = rewrite_selector(std::mem::take(css), |name| (name == crate::PAGE_ATTRIBUTE).then(|| target.to_owned()));
            }
        }
    }
}

#[test]
fn legacy_selectors_only_change_reserved_attribute_names() {
    let rule: crate::StyleRule = serde_json::from_value(serde_json::json!({
        "id": "r", "order": 1, "selector": r#"[ data-SHEET-page ][title="[data-sheet-page]"]:is([data-sheet-device],[data-sheet-device-extra])"#
    })).unwrap();
    assert_eq!(rule.selector, r#"[ data-design-page ][title="[data-sheet-page]"]:is([data-design-device],[data-sheet-device-extra])"#);
}

#[test]
fn legacy_tailwind_transforms_keep_breakpoint_order() {
    let sheet: crate::StyleSheet = serde_json::from_value(serde_json::json!({
        "id": "s", "name": "Tailwind", "order": 1, "rules": {
            "lg": {"id":"lg", "selector":".lg", "order":1, "conditions":[{"kind":"media","query":"(min-width: 1024px)"}],
                "declarations":{"--sheet-tw-transform-x":"2px","transform":"translateX(var(--sheet-tw-transform-x))"}},
            "sm": {"id":"sm", "selector":".sm", "order":2,
                "declarations":{"--sheet-tw-transform-x":"1px","transform":"translateX(var(--sheet-tw-transform-x))"}}
        }
    })).unwrap();
    assert_eq!(sheet.ordered_rules()[0].id, "sm");
}
