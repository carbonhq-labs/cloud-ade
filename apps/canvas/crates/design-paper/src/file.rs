//! Public Paper files. Read just the initial snapshot from the same guest connection
//! as the viewer. No session cookies, presence, edits or subscriptions.

use std::collections::{BTreeMap, BTreeSet};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use design_model::{Document, LayerState, MAX_NODES, Node, NodeId, Operation, new_id};
use design_model::frames::{PageSpec, page_node};
use design_model::html::{CssScope, FramePositioning, Target};
use tungstenite::{Message, client::IntoClientRequest, protocol::WebSocketConfig};

use crate::{Parent, Writer};

const HOST: &str = "sync.paper.design";
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_FILE: usize = 64 * 1024 * 1024;
const INVALID: &str = "Paste a Paper file link starting with https://app.paper.design/file/.";
const UNAVAILABLE: &str = "Paper couldn’t open this file. Check the link and make sure anyone with the link can view it.";
const NETWORK: &str = "Couldn’t reach Paper. Check your connection and try again.";
const UNREADABLE: &str = "Design couldn’t read this Paper file. Try copying the layers from Paper instead.";
const EMPTY: &str = "This Paper file has no layers to import.";
const LARGE: &str = "This Paper file is too large to import. Copy smaller selections from Paper instead.";

pub struct FileLink(String);

/// A link copied with a page or a layer selected still identifies the whole file.
/// Only the file id goes on the wire. Never connect to a user-supplied host.
pub fn file_link(url: &str) -> Result<FileLink, String> {
    let path = url.trim().split(['?', '#']).next().ok_or(INVALID)?;
    let (origin, path) = path.split_once("/file/").ok_or(INVALID)?;
    let mut parts = path.strip_suffix('/').unwrap_or(path).split('/');
    let id = parts.next().ok_or(INVALID)?;
    if !origin.eq_ignore_ascii_case("https://app.paper.design")
        || id.len() != 26 || !id.bytes().all(|c| c.is_ascii_alphanumeric())
        || parts.clone().count() > 2 || parts.any(|p| p.is_empty() || p == "." || p == ".." || p.contains('\\') || p.chars().any(|c| c.is_whitespace() || c.is_control()))
    {
        return Err(INVALID.into());
    }
    Ok(FileLink(id.to_ascii_uppercase()))
}

pub fn fetch(link: &FileLink) -> Result<PaperFile, String> {
    let started = Instant::now();
    let addresses = (HOST, 443).to_socket_addrs().map_err(|_| NETWORK)?;
    let stream = addresses.take(8).find_map(|addr| {
        let left = TIMEOUT.checked_sub(started.elapsed())?;
        TcpStream::connect_timeout(&addr, left.min(Duration::from_secs(6))).ok()
    }).ok_or(NETWORK)?;
    stream.set_read_timeout(Some(TIMEOUT)).map_err(|_| NETWORK)?;
    stream.set_write_timeout(Some(TIMEOUT)).map_err(|_| NETWORK)?;
    let mut request = format!("wss://{HOST}/sync/{}?tabId={}", link.0, new_id("design"))
        .into_client_request().map_err(|_| INVALID)?;
    request.headers_mut().insert("Origin", tungstenite::http::HeaderValue::from_static("https://app.paper.design"));
    let config = WebSocketConfig::default().max_message_size(Some(MAX_FILE)).max_frame_size(Some(MAX_FILE));
    let (mut socket, _) = tungstenite::client_tls_with_config(request, stream, Some(config), None)
        .map_err(|err| match err {
            tungstenite::HandshakeError::Failure(tungstenite::Error::Http(response)) if response.status().is_client_error() => UNAVAILABLE,
            _ => NETWORK,
        })?;
    while started.elapsed() < TIMEOUT {
        match socket.read() {
            Ok(Message::Text(message)) => {
                let _ = socket.close(None);
                return from_snapshot(link, &message);
            }
            Ok(Message::Ping(_) | Message::Pong(_)) => continue,
            Ok(Message::Close(_)) => return Err(UNAVAILABLE.into()),
            Err(tungstenite::Error::Capacity(_)) => return Err(LARGE.into()),
            Err(_) => return Err(NETWORK.into()),
            _ => return Err(UNREADABLE.into()),
        }
    }
    Err(NETWORK.into())
}

pub struct PaperFile {
    pub name: String,
    data: Value,
}

pub struct Plan {
    pub operations: Vec<Operation>,
    pub roots: Vec<NodeId>,
    pub warnings: Vec<String>,
    pub pictures: Vec<String>,
    pub page_count: usize,
    pub layer_count: usize,
}

/// Paper's file stores the reverse of its clipboard index. Each child has one
/// "parent#slot:order" edge. The order is a fractional string, not an integer.
pub fn from_snapshot(link: &FileLink, message: &str) -> Result<PaperFile, String> {
    if message.len() > MAX_FILE { return Err(LARGE.into()); }
    let mut snapshot: Value = serde_json::from_str(message).map_err(|_| UNREADABLE)?;
    if snapshot["file"].is_null() || snapshot["accessLevel"] == 0 { return Err(UNAVAILABLE.into()); }
    let name = snapshot["resource"]["name"].as_str().map(str::trim).filter(|n| !n.is_empty()).unwrap_or("Paper").to_owned();
    let mut data = snapshot["file"].take();
    if data["id"] != link.0 || !data["pages"].is_array() { return Err(UNREADABLE.into()); }
    let nodes = data["nodes"].as_object().ok_or(UNREADABLE)?;
    let mut children = BTreeMap::<&str, Vec<(&str, &str)>>::new();
    let mut slots = BTreeMap::new();
    for (id, edge) in data["nodeRelationships"].as_object().ok_or(UNREADABLE)? {
        let Some(node) = nodes.get(id) else { continue };
        if !node.is_object() || id.starts_with("root_node_") { return Err(UNREADABLE.into()); }
        if node["~"] == true { continue; }
        let (parent, order) = edge.as_str().and_then(|e| e.split_once(':')).ok_or(UNREADABLE)?;
        let parent = match parent.split_once('#') {
            Some((parent, slot)) => {
                slots.insert(id, slot);
                parent
            }
            None => parent,
        };
        if parent.is_empty() || order.is_empty() || parent == id { return Err(UNREADABLE.into()); }
        children.entry(parent).or_default().push((order, id));
    }
    let mut index = serde_json::Map::new();
    for (parent, mut edges) in children {
        edges.sort_unstable();
        index.insert(parent.to_owned(), Value::Array(edges.into_iter().map(|(_, id)| Value::from(id)).collect()));
    }
    if !data["pages"].as_array().is_some_and(|pages| pages.iter().any(|page| {
        let Some(id) = page["id"].as_str() else { return false };
        let canvas = format!("root_node_{id}");
        page["~"] != true && nodes.get(&canvas).is_some_and(|node| node["~"] != true) && index.contains_key(&canvas)
    })) { return Err(EMPTY.into()); }
    data["slots"] = json!(slots);
    data["parentToChildrenIndex"] = Value::Object(index);
    data["fileId"] = Value::from(link.0.clone());
    data["tokens"] = data.get_mut("theme").and_then(|t| t.get_mut("tokens")).map(Value::take).unwrap_or_default();
    if let Some(tokens) = data["tokens"].as_object_mut() {
        tokens.retain(|_, token| token["~"] != true);
    }
    if let Some(nodes) = data["nodes"].as_object_mut() {
        for node in nodes.values_mut() {
            if node["ref"]["~"] == true { node["ref"] = Value::Null; }
        }
    }
    Ok(PaperFile { name, data })
}

fn coordinate(node: &Value, key: &str, legacy: &str) -> f64 {
    let value = &node["styles"][key];
    value.as_f64().or_else(|| {
        let s = value.as_str()?.trim();
        s.strip_suffix("px").unwrap_or(s).parse().ok()
    }).or_else(|| node[legacy].as_f64()).filter(|v| v.is_finite()).unwrap_or_default()
}

impl PaperFile {
    /// Plan against the current revision so variable conflicts and page placement
    /// are resolved again if a concurrent edit wins the first save.
    pub fn plan(&self, doc: &Document) -> Result<Plan, String> {
        let namespace = format!("{}-", new_id("paper"));
        let mut writer = Writer::new(&self.data, &namespace);
        writer.layer_states = true;
        let mut operations = Vec::new();
        let mut roots = Vec::new();
        let rule = writer.name_tokens(&doc.variables());
        if !rule.is_empty() {
            let style = doc.import_html(&format!("<style>:root{{{rule}}}</style>"), Target::Append { parent: None })?;
            operations.extend(style.operations);
            writer.warnings.extend(style.warnings);
        }
        let (width, height) = doc.page_box();
        let mut order = doc.next_order(None);
        let mut pages = BTreeSet::new();
        let mut count = 0;
        let mut remaining = MAX_NODES.saturating_sub(doc.nodes.len());
        // Parse each artboard independently so the markup limit is per artboard.
        // An empty context also prevents matching tags to destination components.
        let empty = Document::empty("", "", 0.);
        for page in self.data["pages"].as_array().ok_or(UNREADABLE)? {
            if page["~"] == true { continue; }
            let id = page["id"].as_str().ok_or(UNREADABLE)?;
            let canvas = format!("root_node_{id}");
            if !self.data["nodes"][&canvas].is_object() || self.data["nodes"][&canvas]["~"] == true { continue; }
            if id.is_empty() || !pages.insert(id) { return Err(UNREADABLE.into()); }
            let name = page["label"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Untitled page");
            let parent = if pages.len() == 1 && doc.nodes.is_empty() && doc.metadata.page_one_name.is_none() && doc.stage_color(&None).is_none() {
                operations.push(Operation::PageSetName { name: Some(name.to_owned()) });
                None
            } else {
                remaining = remaining.checked_sub(1).ok_or(LARGE)?;
                let node = page_node(PageSpec { name, order, width, height, background: None, open: true });
                let id = node.id().to_owned();
                operations.push(Operation::NodeInsert { node });
                order += 1024.;
                Some(id)
            };
            let color = match page["canvasColor"].as_str() {
                Some(value) => writer.token_value(&self.data["tokens"][value], 0)
                    .or_else(|| design_css::color::parse_color(value).map(|_| value.to_owned())),
                None => writer.color(&page["canvasColor"]),
            }.unwrap_or_else(|| "#eeeeee".into());
            operations.push(Operation::PageSetStage { page_id: parent.clone(), color: Some(color) });
            let mut child_order = 1024.;
            for root in writer.children(&canvas) {
                let node = &self.data["nodes"][root];
                let pos = (coordinate(node, "left", "x"), coordinate(node, "top", "y"));
                writer.node(root, Parent::Canvas(Some(pos)), 0, LayerState::default())?;
                if writer.html.is_empty() { return Err(UNREADABLE.into()); }
                let tree = empty.plan_html(&writer.html, Target::Append { parent: None }, CssScope::Global, None, FramePositioning::DeferToLayout)?;
                writer.html.clear();
                writer.warnings.extend(tree.warnings);
                count += tree.node_count;
                remaining = remaining.checked_sub(tree.node_count).ok_or(LARGE)?;
                roots.extend(tree.roots);
                for mut op in tree.operations {
                    let mut state = None;
                    if let Operation::NodeInsert { node: Node::Element(e) } = &mut op {
                        if e.parent_id.is_none() {
                            e.parent_id = parent.clone();
                            e.order = child_order;
                            child_order += 1024.;
                        }
                        if let Some(marker) = e.attributes.remove("data-paper-state") {
                            let flags = LayerState {
                                locked: matches!(marker.as_str(), "locked" | "locked hidden"),
                                hidden: matches!(marker.as_str(), "hidden" | "locked hidden"),
                            };
                            state = Some(Operation::LayerSetState { id: e.id.clone(), state: flags });
                        }
                    }
                    operations.push(op);
                    operations.extend(state);
                }
            }
            if parent.is_none() { order = child_order; }
        }
        if roots.is_empty() { return Err(EMPTY.into()); }
        Ok(Plan {
            operations, roots, page_count: pages.len(), layer_count: count,
            warnings: writer.warnings.into_iter().collect(), pictures: writer.pictures.into_iter().collect(),
        })
    }
}
