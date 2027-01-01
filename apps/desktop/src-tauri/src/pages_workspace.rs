//! What a Cloud workspace shares in Spaces, for whoever is signed in to the app. The service keeps the
//! items; this server asks for them as that person and keeps a copy of what was opened, to read offline.

use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, RwLock},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
use ts_rs::TS;

use super::{assets, atomic, images, reconcile_deck, validate, Page, PageAsset, PageAssetWrite, PageBodyFormat, PagesStore};
use crate::{
    cloud_link::{endpoint, refused_route, Link},
    sink::Sink,
};

/// Says whether the workspace answers, and how full it is.
const STATE: &str = "workspace_library";
const PROGRESS: &str = "workspace_upload";
/// The service takes and gives files in pieces of this size.
const PIECE: u64 = 8 * 1024 * 1024;
const LARGEST: u64 = 1024 * 1024 * 1024;
const ATTACHMENT: u64 = 20 * 1024 * 1024;
/// Files opened before stay on this computer up to this much, oldest out first.
const KEPT: u64 = 5 * 1024 * 1024 * 1024;
const POLL: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct WorkspaceFile {
    pub id: String,
    pub name: String,
    #[ts(type = "number")]
    pub size: u64,
    pub sha256: String,
    /// Where this server keeps it once it has been opened. `/file` fetches it on the way.
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub mime_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct WorkspaceItem {
    pub id: String,
    /// `page`, `slides`, `image`, `video` or `canvas`.
    pub kind: String,
    pub title: String,
    pub excerpt: String,
    #[ts(type = "Record<string, string | number>")]
    pub meta: Value,
    #[ts(type = "number")]
    pub revision: u64,
    pub created: String,
    pub modified: String,
    pub trashed: bool,
    pub favorite: bool,
    pub creator: String,
    pub creator_name: Option<String>,
    pub editor_name: Option<String>,
    /// Whether this person may delete it or move it out.
    pub removable: bool,
    #[serde(default)]
    pub files: Vec<WorkspaceFile>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(skip)]
    pending: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct WorkspaceListing {
    #[ts(type = "number")]
    pub revision: u64,
    #[ts(type = "number")]
    pub used: u64,
    #[ts(type = "number")]
    pub limit: u64,
    pub items: Vec<WorkspaceItem>,
}

enum Failure {
    /// Nothing answered, so what is kept here is the best there is.
    Offline,
    Refused(u16, String),
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Failure::Refused(0, message)
    }
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Failure::Refused(0, error.to_string())
    }
}

impl From<Failure> for String {
    fn from(failure: Failure) -> Self {
        match failure {
            Failure::Offline => "Carbon can’t reach the workspace. Check your connection and try again.".into(),
            Failure::Refused(_, message) => message,
        }
    }
}

type Answer<T> = Result<T, Failure>;

#[derive(Default)]
struct State {
    online: Option<bool>,
    error: Option<String>,
    /// The newest revision the service named. A listing at it is current.
    revision: Option<u64>,
    listing: Option<Arc<WorkspaceListing>>,
}

/// Which pieces of a file being opened are here already.
type Pieces = Arc<tokio::sync::Mutex<Vec<bool>>>;

pub(crate) struct Library {
    link: Link,
    workspace: String,
    member: String,
    cache: PathBuf,
    files: PathBuf,
    sink: Sink,
    state: Mutex<State>,
    opening: Mutex<HashMap<String, Pieces>>,
}

static ACTIVE: RwLock<Option<Arc<Library>>> = RwLock::new(None);
/// One move at a time, since each reads, sends and then removes.
static MOVING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

fn active() -> Option<Arc<Library>> {
    ACTIVE.read().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Only the desktop host can name the workspace. The sign-in stays in memory in this server.
pub(crate) async fn select(args: Value, sink: Sink) -> Result<(), String> {
    let home = crate::store::get_home_app_dir().await.map_err(|e| e.to_string())?;
    select_at(args, sink, endpoint(), &home)
}

fn select_at(args: Value, sink: Sink, endpoint: &str, home: &Path) -> Result<(), String> {
    let text = |name: &str| args[name].as_str().map(str::to_owned);
    let next = match text("workspace") {
        None => None,
        Some(workspace) => {
            let (token, member) = (text("token").ok_or("Sign in again.")?, text("member").ok_or("Sign in again.")?);
            valid(&workspace)?;
            if active().is_some_and(|l| l.workspace == workspace && l.member == member && l.link.token == token) {
                return Ok(());
            }
            Some(Arc::new(Library::new(endpoint, token, workspace, member, home, sink)?))
        }
    };
    *ACTIVE.write().unwrap_or_else(|e| e.into_inner()) = next.clone();
    if let Some(library) = next {
        tokio::spawn(async move {
            while library.current() {
                library.look().await;
                tokio::time::sleep(POLL).await;
            }
        });
    }
    Ok(())
}

/// Removes everything workspaces left on this computer, when the person signs out.
pub(crate) async fn forget() {
    ACTIVE.write().unwrap_or_else(|e| e.into_inner()).take();
    if let Ok(home) = crate::store::get_home_app_dir().await {
        let _ = fs::remove_dir_all(home.join("workspace-library")).await;
        let _ = fs::remove_dir_all(home.join("attachments/workspace")).await;
        let _ = fs::remove_dir_all(home.join("canvas/shared")).await;
    }
}

fn valid(id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id).ok().filter(|found| found.to_string() == id).map(|_| ()).ok_or_else(|| "Invalid item ID.".into())
}

fn read<T: serde::de::DeserializeOwned>(value: Value) -> Answer<T> {
    serde_json::from_value(value).map_err(|e| Failure::Refused(0, format!("The workspace sent an unexpected answer: {e}")))
}

/// A page or deck in the shape the editor and agents already read.
fn page(item: &WorkspaceItem) -> Value {
    let mut value = json!({
        "id": item.id, "title": item.title, "projectPaths": [], "revision": item.revision, "created": item.created,
        "modified": item.modified, "trashed": item.trashed, "favorite": item.favorite,
        "shared": { "creatorName": item.creator_name, "editorName": item.editor_name, "removable": item.removable },
    });
    if item.kind == "slides" {
        value["format"] = json!("opf");
    }
    match &item.body {
        Some(body) => value["markdown"] = json!(body),
        None => value["excerpt"] = json!(item.excerpt),
    }
    value
}

fn document(item: &WorkspaceItem) -> bool {
    item.kind == "page" || item.kind == "slides"
}

impl Library {
    fn new(endpoint: &str, token: String, workspace: String, member: String, home: &Path, sink: Sink) -> Result<Self, String> {
        if member.is_empty() || !member.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err("Sign in again.".into());
        }
        Ok(Self {
            link: Link::new(endpoint, &token).map_err(|e| e.to_string())?,
            cache: home.join("workspace-library").join(&workspace).join(&member),
            files: home.join("attachments/workspace").join(&workspace),
            workspace,
            member,
            sink,
            state: Mutex::default(),
            opening: Mutex::default(),
        })
    }

    fn current(self: &Arc<Self>) -> bool {
        active().is_some_and(|library| Arc::ptr_eq(&library, self))
    }

    fn held(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn changed(&self) {
        for event in [super::PAGES_CHANGED, super::PAGE_ASSETS_CHANGED] {
            let _ = self.sink.emit(event, json!({ "workspace": self.workspace }));
        }
    }

    fn status(&self) -> Value {
        let state = self.held();
        json!({
            "workspace": self.workspace, "online": state.online != Some(false), "error": state.error,
            "used": state.listing.as_ref().map(|l| l.used), "limit": state.listing.as_ref().map(|l| l.limit),
        })
    }

    /// Notes whether the service answers. Coming back is a change, since drafts may be waiting to go.
    fn reached(&self, online: bool) {
        let before = self.held().online.replace(online);
        if before == Some(online) {
            return;
        }
        let _ = self.sink.emit(STATE, self.status());
        if before == Some(false) {
            self.changed();
        }
    }

    async fn ask(&self, command: &str, mut data: Value) -> Answer<Value> {
        data["workspace"] = json!(self.workspace);
        data["expectedMember"] = json!(self.member);
        data["command"] = json!(command);
        let answer = self.link.send("/spaces", |client, url| client.post(url).timeout(Duration::from_secs(60)).json(&data)).await;
        self.answer(answer).map(|answer| answer.json())
    }

    fn answer(&self, answer: reqwest::Result<crate::cloud_link::Answer>) -> Answer<crate::cloud_link::Answer> {
        let Some(answer) = answer.ok().filter(|a| !a.status.is_server_error()) else {
            self.reached(false);
            return Err(Failure::Offline);
        };
        self.reached(true);
        if answer.status.is_success() {
            return Ok(answer);
        }
        let message = answer.json()["message"].as_str().unwrap_or("The workspace refused this.").to_owned();
        // An address the edge turned away is no verdict on the account.
        let status = if refused_route(&answer) { 0 } else { answer.status.as_u16() };
        Err(Failure::Refused(status, message))
    }

    /// A write answers with the library's new revision, and the item as it stands.
    async fn write(&self, command: &str, data: Value) -> Answer<Option<WorkspaceItem>> {
        let mut answer = self.ask(command, data).await?;
        self.held().revision = answer["revision"].as_u64();
        let item: Option<WorkspaceItem> = read(answer["item"].take())?;
        if let Some(item) = item.as_ref().filter(|item| !item.pending) {
            self.keep(item).await;
        }
        self.changed();
        Ok(item)
    }

    async fn saved(&self, command: &str, data: Value) -> Answer<WorkspaceItem> {
        self.write(command, data).await?.ok_or_else(|| Failure::Refused(0, "The workspace did not confirm this.".into()))
    }

    /// One look at whether anything changed, which is also how losing access is noticed.
    async fn look(&self) {
        match self.ask("head", json!({})).await {
            Ok(answer) => {
                let revision = answer["revision"].as_u64();
                let (moved, denied) = {
                    let mut state = self.held();
                    (std::mem::replace(&mut state.revision, revision) != revision, state.error.take().is_some())
                };
                if moved || denied {
                    let _ = self.listing("").await;
                    let _ = self.sink.emit(STATE, self.status());
                    self.changed();
                }
            }
            Err(Failure::Offline) => {}
            Err(Failure::Refused(status, message)) => {
                let new = self.held().error.replace(message.clone()).is_none_or(|old| old != message);
                if new {
                    if status == 403 {
                        self.clear().await;
                    }
                    let _ = self.sink.emit(STATE, self.status());
                    self.changed();
                }
            }
        }
    }

    async fn clear(&self) {
        {
            let mut state = self.held();
            state.listing = None;
            state.revision = None;
        }
        // A canvas is edited in a copy kept apart from the rest, which only the list on disk still names.
        let listed: Option<WorkspaceListing> = self.recall("list.json").await;
        if let Ok(home) = crate::store::get_home_app_dir().await {
            for item in listed.iter().flat_map(|l| &l.items).filter(|item| item.kind == "canvas" && valid(&item.id).is_ok()) {
                let _ = fs::remove_dir_all(home.join("canvas/shared").join(&item.id)).await;
            }
        }
        let _ = fs::remove_dir_all(&self.cache).await;
        let _ = fs::remove_dir_all(&self.files).await;
    }

    fn place(&self, mut file: WorkspaceFile) -> WorkspaceFile {
        file.path = self.file_path(&file.id, &file.name).to_string_lossy().into_owned();
        file.mime_type = assets::mime_type(&file.name).into();
        file
    }

    fn file_path(&self, id: &str, name: &str) -> PathBuf {
        self.files.join(format!("{id}-{name}"))
    }

    async fn remember(&self, path: &str, value: &impl Serialize) {
        if let Ok(bytes) = serde_json::to_vec(value) {
            let path = self.cache.join(path);
            if let Some(dir) = path.parent() {
                let _ = fs::create_dir_all(dir).await;
            }
            let _ = atomic(path, bytes).await;
        }
    }

    async fn recall<T: serde::de::DeserializeOwned>(&self, path: &str) -> Option<T> {
        serde_json::from_slice(&fs::read(self.cache.join(path)).await.ok()?).ok()
    }

    async fn keep(&self, item: &WorkspaceItem) {
        if item.body.is_some() {
            self.remember(&format!("items/{}.json", item.id), item).await;
        }
    }

    /// Every item, or those a search finds. Offline this is the last list seen here.
    async fn listing(&self, query: &str) -> Answer<Arc<WorkspaceListing>> {
        if query.trim().is_empty() {
            let state = self.held();
            if let Some(listing) = state.listing.as_ref().filter(|l| Some(l.revision) == state.revision) {
                return Ok(listing.clone());
            }
        }
        match self.ask("list", json!({ "query": query })).await {
            Ok(answer) => {
                let mut listing: WorkspaceListing = read(answer)?;
                for item in &mut listing.items {
                    item.files = std::mem::take(&mut item.files).into_iter().map(|file| self.place(file)).collect();
                }
                let listing = Arc::new(listing);
                if query.trim().is_empty() {
                    self.remember("list.json", &*listing).await;
                    let mut state = self.held();
                    state.revision = Some(listing.revision);
                    state.listing = Some(listing.clone());
                }
                Ok(listing)
            }
            Err(Failure::Offline) => {
                let kept: WorkspaceListing = self.recall("list.json").await.ok_or(Failure::Offline)?;
                let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
                let items = kept.items.into_iter().filter(|item| {
                    let text = format!("{}\n{}", item.title, item.excerpt).to_lowercase();
                    words.iter().all(|word| text.contains(word))
                });
                Ok(Arc::new(WorkspaceListing { items: items.collect(), ..kept }))
            }
            Err(refused) => Err(refused),
        }
    }

    async fn item(&self, id: &str) -> Answer<WorkspaceItem> {
        valid(id)?;
        let kept: Option<WorkspaceItem> = self.recall(&format!("items/{id}.json")).await;
        let known = kept.as_ref().map(|item| item.revision);
        match self.ask("read", json!({ "id": id, "known": known })).await {
            Ok(answer) if answer["unchanged"] == true => {
                let mut item = kept.ok_or(Failure::Offline)?;
                // Trash and favorites move without a new revision, so the list knows better than the copy.
                if let Some(listed) = self.listing("").await?.items.iter().find(|listed| listed.id == id) {
                    (item.trashed, item.favorite) = (listed.trashed, listed.favorite);
                    item.removable = listed.removable;
                }
                Ok(item)
            }
            Ok(mut answer) => {
                let item: WorkspaceItem = read(answer["item"].take())?;
                self.keep(&item).await;
                Ok(item)
            }
            Err(Failure::Offline) => kept.ok_or_else(|| {
                Failure::Refused(0, "You’re offline, and this hasn’t been opened on this computer yet.".into())
            }),
            Err(refused) => Err(refused),
        }
    }

    /// A canvas's small picture, drawn from the copy read here.
    async fn picture(&self, id: &str, sink: &Sink) -> Answer<Option<String>> {
        let body = self.item(id).await?.body.unwrap_or_default();
        let path = self.cache.join("pictures").join(format!("{id}.canvas.json"));
        // The picture is kept until the file changes, so the same text is not written again.
        if fs::read_to_string(&path).await.ok().as_deref() != Some(&body) {
            fs::create_dir_all(self.cache.join("pictures")).await?;
            atomic(path.clone(), body.into_bytes()).await?;
        }
        crate::canvas_host::draw(&path, sink).await.map_err(|e| Failure::Refused(0, e.to_string()))
    }

    async fn files_of(&self, id: &str) -> Answer<Vec<WorkspaceFile>> {
        valid(id)?;
        let listing = self.listing("").await?;
        if let Some(item) = listing.items.iter().find(|item| item.id == id) {
            return Ok(item.files.clone());
        }
        let files: Vec<WorkspaceFile> = read(self.ask("files", json!({ "id": id })).await?["files"].take())?;
        Ok(files.into_iter().map(|file| self.place(file)).collect())
    }

    async fn create(&self, mut data: Value) -> Answer<WorkspaceItem> {
        data["pending"] = json!(data["pending"] == true);
        match self.saved("create", data.clone()).await {
            // A move that stopped halfway left this behind with an older body.
            Err(Failure::Refused(409, message)) => {
                let id = data["id"].as_str().unwrap_or_default().to_owned();
                let mut left = self.ask("read", json!({ "id": id })).await?;
                let item: WorkspaceItem = read(left["item"].take())?;
                if !item.pending {
                    return Err(Failure::Refused(409, message));
                }
                self.write("remove", json!({ "id": id, "revision": item.revision })).await?;
                self.saved("create", data).await
            }
            answer => answer,
        }
    }

    /// Checks a page the way the local library does, so one saved here can always be moved back.
    async fn write_document(&self, command: &str, base: Option<&WorkspaceItem>, deck: bool, title: Option<String>, body: Option<String>, mut data: Value) -> Answer<Value> {
        let explicit = title.is_some();
        let mut next = Page {
            format: deck.then_some(PageBodyFormat::Opf),
            id: String::new(),
            title: title.map(|t| t.trim().to_owned()).or_else(|| base.map(|b| b.title.clone())).unwrap_or_default(),
            markdown: body.or_else(|| base.and_then(|b| b.body.clone())).unwrap_or_default(),
            project_paths: vec![],
            revision: 0,
            created: String::new(),
            modified: String::new(),
            trashed: false,
            favorite: false,
        };
        reconcile_deck(&mut next, explicit)?;
        validate(&next)?;
        data["title"] = json!(next.title);
        data["body"] = json!(next.markdown);
        let item = if command == "create" { self.create(data).await? } else { self.saved(command, data).await? };
        Ok(page(&item))
    }

    async fn create_document(&self, deck: bool, title: String, body: String) -> Answer<Value> {
        let data = json!({ "id": uuid::Uuid::now_v7().to_string(), "kind": if deck { "slides" } else { "page" } });
        self.write_document("create", None, deck, Some(title), Some(body), data).await
    }

    async fn update_document(&self, id: &str, revision: u64, title: Option<String>, body: Option<String>, favorite: Option<bool>) -> Answer<Value> {
        let item = self.item(id).await?;
        if let Some(favorite) = favorite.filter(|favorite| *favorite != item.favorite) {
            self.write("favorite", json!({ "id": id, "favorite": favorite })).await?;
        }
        let deck = item.kind == "slides";
        self.write_document("update", Some(&item), deck, title, body, json!({ "id": id, "revision": revision })).await
    }

    fn told(&self, item: &str, sent: u64, size: u64) {
        let _ = self.sink.emit(PROGRESS, json!({ "workspace": self.workspace, "item": item, "sent": sent, "size": size }));
    }

    /// Sends a file to an item. Sending the same one again picks up where it stopped.
    async fn upload(&self, item: &str, id: &str, name: &str, source: &Path) -> Answer<WorkspaceFile> {
        let size = fs::metadata(source).await?.len();
        if size == 0 || size > LARGEST {
            return Err(Failure::Refused(0, "Choose a file up to 1 GB.".into()));
        }
        let sha256 = digest(source).await?;
        let mut answer = self.ask("attach", json!({ "item": item, "id": id, "name": name, "size": size, "sha256": sha256 })).await?;
        let received = answer["file"]["received"].as_u64().unwrap_or(0);
        let file = self.place(read(answer["file"].take())?);
        let mut from = fs::File::open(source).await?;
        let pieces = size.div_ceil(PIECE);
        let mut sent_hash = Sha256::new();
        for index in if received < pieces { 0..pieces } else { 0..0 } {
            let start = index * PIECE;
            let mut piece = vec![0; PIECE.min(size - start) as usize];
            from.read_exact(&mut piece).await?;
            sent_hash.update(&piece);
            if index < received {
                continue;
            }
            // Without its last piece the file never counts, so a move can't drop the original for a damaged copy.
            if index + 1 == pieces && crate::videos::hex(&sent_hash.clone().finalize()) != sha256 {
                return Err(Failure::Refused(0, "This file changed while it was uploading. Try again.".into()));
            }
            self.told(item, start, size);
            let path = format!("/spaces/files/{}/{id}/{index}", self.workspace);
            let mut tries = 0;
            loop {
                let sent = self.link.send(&path, |client, url| {
                    client.post(url).timeout(Duration::from_secs(300)).header("content-type", "application/octet-stream").body(piece.clone())
                }).await;
                match self.answer(sent) {
                    Err(Failure::Offline) if tries < 3 => {
                        tries += 1;
                        tokio::time::sleep(Duration::from_secs(2 * tries)).await;
                    }
                    sent => {
                        sent?;
                        break;
                    }
                };
            }
        }
        self.told(item, size, size);
        // Kept as opened, so the sender never downloads their own file.
        let _ = fs::create_dir_all(&self.files).await;
        let _ = fs::copy(source, &file.path).await;
        self.held().revision = None;
        self.changed();
        Ok(file)
    }

    /// Adds an item that is one file. It shows for everyone once the file is whole.
    async fn add_file(&self, id: &str, kind: &str, title: &str, name: &str, source: &Path, meta: Value) -> Answer<WorkspaceItem> {
        self.create(json!({ "id": id, "kind": kind, "title": title, "meta": meta, "pending": true })).await?;
        self.upload(id, id, name, source).await?;
        self.saved("publish", json!({ "id": id })).await
    }

    /// The whole file, fetching what is missing.
    async fn fetch(&self, file: &WorkspaceFile) -> Answer<PathBuf> {
        self.pieces(file, 0, file.size).await
    }

    /// The file on disk with the bytes asked for in it, which may be a part file while the rest is missing.
    async fn pieces(&self, file: &WorkspaceFile, start: u64, len: u64) -> Answer<PathBuf> {
        let whole = PathBuf::from(&file.path);
        let pieces = {
            let mut opening = self.opening.lock().unwrap_or_else(|e| e.into_inner());
            opening.entry(file.id.clone()).or_default().clone()
        };
        let mut here = pieces.lock().await;
        if fs::try_exists(&whole).await? {
            return Ok(whole);
        }
        let part = self.files.join(format!("{}.part", file.id));
        if here.is_empty() {
            fs::create_dir_all(&self.files).await?;
            fs::File::create(&part).await?.set_len(file.size).await?;
            *here = vec![false; file.size.div_ceil(PIECE) as usize];
        }
        for index in start / PIECE..=(start + len.max(1) - 1).min(file.size - 1) / PIECE {
            if here[index as usize] {
                continue;
            }
            let path = format!("/spaces/files/{}/{}/{index}", self.workspace, file.id);
            let answer = self.link.send(&path, |client, url| client.get(url).timeout(Duration::from_secs(300))).await;
            let bytes = self.answer(answer)?.bytes;
            if bytes.len() as u64 != PIECE.min(file.size - index * PIECE) {
                return Err(Failure::Refused(0, "The file arrived incomplete. Try again.".into()));
            }
            let mut into = fs::OpenOptions::new().write(true).open(&part).await?;
            into.seek(std::io::SeekFrom::Start(index * PIECE)).await?;
            into.write_all(&bytes).await?;
            into.flush().await?;
            here[index as usize] = true;
        }
        if !here.iter().all(|piece| *piece) {
            return Ok(part);
        }
        here.clear();
        if digest(&part).await? != file.sha256 {
            fs::remove_file(&part).await?;
            return Err(Failure::Refused(0, "The file arrived damaged. Try again.".into()));
        }
        fs::rename(&part, &whole).await?;
        self.make_room(&whole).await;
        Ok(whole)
    }

    async fn make_room(&self, newest: &Path) {
        let Ok(mut entries) = fs::read_dir(&self.files).await else { return };
        let mut found = Vec::new();
        while let Ok(Some(entry)) = entries.next_entry().await {
            if let Ok(meta) = entry.metadata().await {
                found.push((meta.modified().ok(), meta.len(), entry.path()));
            }
        }
        let mut total: u64 = found.iter().map(|(_, size, _)| size).sum();
        found.sort();
        for (_, size, path) in found {
            if total <= KEPT {
                break;
            }
            if path != newest && path.extension().is_none_or(|e| e != "part") && fs::remove_file(&path).await.is_ok() {
                total -= size;
            }
        }
    }

    /// One piece of a file the page is uploading. The last one sends the whole of it on.
    #[allow(clippy::too_many_arguments)]
    async fn take_upload(&self, item: Option<&str>, name: String, id: &str, offset: u64, data: &str, complete: bool) -> Answer<PageAssetWrite> {
        valid(id)?;
        assets::valid_name(&name)?;
        let image = assets::mime_type(&name).starts_with("image/");
        if item.is_none() && !image {
            return Err(Failure::Refused(0, "Choose a PNG, JPEG, GIF or WebP image.".into()));
        }
        let bytes = STANDARD.decode(data).map_err(|_| "Invalid file piece.".to_owned())?;
        let end = offset + bytes.len() as u64;
        if end > ATTACHMENT {
            return Err(Failure::Refused(0, "Attach a file of 20 MiB or smaller.".into()));
        }
        let staged = self.cache.join("uploads").join(id);
        fs::create_dir_all(self.cache.join("uploads")).await?;
        let mut into = fs::OpenOptions::new().create(true).write(true).truncate(offset == 0).open(&staged).await?;
        if into.metadata().await?.len() < offset {
            return Err(Failure::Refused(0, "Start this upload again.".into()));
        }
        into.seek(std::io::SeekFrom::Start(offset)).await?;
        into.write_all(&bytes).await?;
        into.flush().await?;
        drop(into);
        if !complete {
            return Ok(PageAssetWrite { written: end, asset: None });
        }
        let file = match item {
            Some(item) => self.upload(item, id, &name, &staged).await?,
            None => {
                let mut header = Vec::new();
                fs::File::open(&staged).await?.take(12).read_to_end(&mut header).await?;
                if !assets::matches_image_header(&header, assets::mime_type(&name)) {
                    return Err(Failure::Refused(0, "The file contents do not match its image format.".into()));
                }
                self.add_file(id, "image", &name, &name, &staged, json!({})).await?;
                self.files_of(id).await?.pop().ok_or_else(|| "The image did not finish uploading.".to_owned())?
            }
        };
        let _ = fs::remove_file(&staged).await;
        Ok(PageAssetWrite { written: end, asset: Some(asset(item.unwrap_or(id), file)) })
    }

    async fn add_video(&self, source: &Path, title: &str, source_title: &str) -> Answer<WorkspaceItem> {
        let probe = tokio::task::spawn_blocking({
            let source = source.to_path_buf();
            move || crate::videos::mp4::probe(&source)
        }).await.map_err(|e| e.to_string())?.ok_or_else(|| "That file is not a playable MP4.".to_owned())?;
        let meta = json!({ "durationMs": probe.duration_ms, "width": probe.width, "height": probe.height, "sourceTitle": source_title });
        let name = format!("{}.mp4", file_name(title));
        self.add_file(&uuid::Uuid::now_v7().to_string(), "video", title, &name, source, meta).await
    }

    /// Takes the item out of the workspace once its copy is safe here. Anything short of a confirmed
    /// removal leaves the workspace's item, so `undo` drops the copy again.
    async fn leave(&self, item: &WorkspaceItem, undo: impl AsyncFnOnce()) -> Answer<()> {
        let removed = self.write("remove", json!({ "id": item.id, "revision": item.revision })).await;
        let gone = match removed {
            Ok(_) | Err(Failure::Refused(404, _)) => return Ok(()),
            // The reply was lost, so only a look says whether it happened.
            Err(Failure::Offline) => matches!(self.ask("read", json!({ "id": item.id })).await, Err(Failure::Refused(404, _))),
            Err(_) => false,
        };
        if gone {
            return Ok(());
        }
        undo().await;
        Err(removed.err().unwrap_or(Failure::Offline))
    }

    fn movable(&self, item: &WorkspaceItem) -> Answer<()> {
        if item.removable { Ok(()) } else {
            Err(Failure::Refused(403, "Only its creator, the workspace’s owner or an admin can move this.".into()))
        }
    }
}

async fn digest(path: &Path) -> Answer<String> {
    let path = path.to_path_buf();
    let hash = tokio::task::spawn_blocking(move || crate::videos::hash_file(&path)).await;
    Ok(hash.map_err(|e| e.to_string())??.0)
}

/// Copies a file to the person's Downloads under its own name, beside any earlier copy.
async fn save_to_downloads(source: &Path, name: &str) -> Answer<PathBuf> {
    let home = std::env::home_dir().ok_or_else(|| "No Downloads folder was found.".to_owned())?;
    let folder = Some(home.join("Downloads")).filter(|dir| dir.is_dir()).unwrap_or(home);
    let (stem, dot, ending) = name.rsplit_once('.').map_or((name, "", ""), |(stem, ending)| (stem, ".", ending));
    for n in 1..1000 {
        let path = folder.join(if n == 1 { name.to_owned() } else { format!("{stem} {n}{dot}{ending}") });
        match fs::OpenOptions::new().write(true).create_new(true).open(&path).await {
            Ok(mut into) => {
                tokio::io::copy(&mut fs::File::open(source).await?, &mut into).await?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(Failure::Refused(0, "Downloads already holds many copies of this file.".into()))
}

/// A title as a file's name, short enough for any disk once an id sits in front.
fn file_name(title: &str) -> String {
    let clean: String = title.chars().map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_') { c } else { '-' }).take(50).collect();
    if clean.trim().is_empty() { "Untitled".into() } else { clean.trim().into() }
}

fn asset(item: &str, file: WorkspaceFile) -> PageAsset {
    PageAsset { url: format!("carbon-asset://{item}/{}", file.id), id: file.id, name: file.name, path: file.path, mime_type: file.mime_type, size: file.size }
}

/// A file of the workspace for `/file`, with the range a player asked for fetched first. Nothing
/// where the path names no such file, which leaves the route to its own rules.
pub(crate) async fn serve(path: &str, range: impl Fn(u64) -> Option<(u64, u64)>) -> Option<fs::File> {
    let library = active()?;
    let rest = Path::new(path).strip_prefix(&library.files).ok()?;
    let mut parts = rest.components();
    let (Some(Component::Normal(_)), None) = (parts.next(), parts.next()) else { return None };
    let listing = library.listing("").await.ok()?;
    let file = listing.items.iter().flat_map(|item| &item.files).find(|file| file.path == path)?;
    let (start, len) = range(file.size).unwrap_or((0, file.size));
    for _ in 0..2 {
        // Another request may finish the file, which renames it, between the two.
        if let Ok(opened) = fs::File::open(library.pieces(file, start, len).await.ok()?).await {
            return Some(opened);
        }
    }
    None
}

/// The workspace half of Spaces. Page commands keep the names and answers they have for local pages.
pub(crate) async fn command(workspace: String, command: String, args: Value, sink: Sink) -> Result<Value, String> {
    let library = active().filter(|l| l.workspace == workspace).ok_or("Sign in to Carbon Cloud to use this workspace.")?;
    Ok(run(&library, &command, args, sink).await?)
}

async fn run(library: &Arc<Library>, command: &str, args: Value, sink: Sink) -> Answer<Value> {
    let text = |name: &str| args[name].as_str().map(str::to_owned);
    let need = |name: &str| text(name).ok_or_else(|| Failure::Refused(0, format!("Missing {name}.")));
    let number = |name: &str| args[name].as_u64().ok_or_else(|| Failure::Refused(0, format!("Missing {name}.")));
    let value = match command {
        "state" => {
            // Read first, so what is used counts the change the app was just told of.
            let _ = library.listing("").await;
            library.status()
        }
        "items" => json!(*library.listing(&text("query").unwrap_or_default()).await?),
        "list_pages" => {
            let trashed = args["trashed"] == true;
            let listing = library.listing(&text("query").unwrap_or_default()).await?;
            listing.items.iter().filter(|item| document(item) && item.trashed == trashed).map(page).collect()
        }
        "read_page" => page(&library.item(&need("id")?).await?),
        "read_page_version" => {
            let mut answer = library.ask("read", json!({ "id": need("id")?, "version": number("version")? })).await?;
            page(&read(answer["item"].take())?)
        }
        "create_page" | "create_slide_deck" => {
            library.create_document(command == "create_slide_deck", need("title")?, need("markdown")?).await?
        }
        "update_page" => {
            library.update_document(&need("id")?, number("revision")?, text("title"), text("markdown"), args["favorite"].as_bool()).await?
        }
        "set_page_trashed" => page(&library.saved("trash", json!({ "id": need("id")?, "trashed": args["trashed"] == true })).await?),
        "page_history" => library.ask("history", json!({ "id": need("id")? })).await?["versions"].take(),
        "restore_page_version" => {
            page(&library.saved("restore", json!({ "id": need("id")?, "revision": number("revision")?, "version": number("version")? })).await?)
        }
        // Links carry the page's id, so the search finds them without reading every body here.
        "page_backlinks" => {
            let id = need("id")?;
            valid(&id)?;
            let found = library.listing(&format!("carbon-page:// /{id}")).await?;
            found.items.iter().filter(|item| document(item) && !item.trashed && item.id != id).map(page).collect()
        }
        "list_page_assets" => {
            let id = need("id")?;
            json!(library.files_of(&id).await?.into_iter().map(|file| asset(&id, file)).collect::<Vec<_>>())
        }
        "write_page_asset" | "write_space_image" => {
            let page = (command == "write_page_asset").then(|| need("id")).transpose()?;
            json!(library.take_upload(page.as_deref(), need("name")?, &need("assetId")?, number("offset")?, &need("data")?, args["complete"] == true).await?)
        }
        "save_space_video" => {
            let path = PathBuf::from(need("path")?);
            let title = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Video").to_owned();
            json!(library.add_video(&path, &title, "").await?)
        }
        "read_item" => json!(library.item(&need("id")?).await?),
        "create_canvas" => {
            let body = text("body").unwrap_or_else(|| crate::canvas_library::BLANK.into());
            json!(library.create(json!({ "id": uuid::Uuid::now_v7().to_string(), "kind": "canvas", "title": need("title")?, "body": body })).await?)
        }
        "canvas_picture" => json!(library.picture(&need("id")?, &sink).await?),
        "update_item" => json!(library.saved("update", json!({
            "id": need("id")?, "revision": number("revision")?, "title": args["title"], "body": args["body"],
        }).as_object().map(|o| o.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default()).await?),
        "trash" => json!(library.saved("trash", json!({ "id": need("id")?, "trashed": args["trashed"] == true })).await?),
        "remove" => json!(library.write("remove", json!({ "id": need("id")?, "revision": number("revision")? })).await?),
        "download" => {
            let item = library.item(&need("id")?).await?;
            let file = library.files_of(&item.id).await?.pop().ok_or_else(|| "This file is no longer in the workspace.".to_owned())?;
            json!(save_to_downloads(&library.fetch(&file).await?, &file.name).await?)
        }
        "move_in" => {
            let _turn = MOVING.lock().await;
            move_in(library, &args, sink).await?
        }
        "move_out" => {
            let _turn = MOVING.lock().await;
            move_out(library, &need("id")?, args["keep"] == true, &args, sink).await?
        }
        _ => return Err(Failure::Refused(0, format!("{command} works on Personal items only."))),
    };
    Ok(value)
}

/// Moves something Personal into the workspace: sent whole first, and removed here only once it is there.
async fn move_in(library: &Arc<Library>, args: &Value, sink: Sink) -> Answer<Value> {
    let text = |name: &str| args[name].as_str().unwrap_or_default();
    let item = match text("kind") {
        "page" => {
            let store = PagesStore::open().await?;
            let id = text("id");
            let page = store.read(id).await?;
            if page.trashed {
                return Err(Failure::Refused(0, "Restore this before moving it.".into()));
            }
            if crate::pages_sync::page_sync_status(id.into()).await?.link.is_some() {
                return Err(Failure::Refused(0, "Unlink this Page from Linear before moving it.".into()));
            }
            let kind = if page.format.is_some() { "slides" } else { "page" };
            library.create(json!({ "id": id, "kind": kind, "title": page.title, "body": page.markdown, "created": page.created, "pending": true })).await?;
            for asset in store.list_assets(id).await? {
                library.upload(id, &asset.id, &asset.name, Path::new(&asset.path)).await?;
            }
            // Checked and taken under the store's lock, so an edit made meanwhile stays here instead.
            let item = library.saved("publish", json!({ "id": id })).await?;
            if let Err(error) = store.take_out(id, page.revision).await {
                library.write("remove", json!({ "id": id, "revision": item.revision })).await?;
                return Err(Failure::Refused(0, error));
            }
            let _ = sink.emit(super::PAGES_CHANGED, json!({ "id": id }));
            item
        }
        "image" => {
            let path = images::list_space_images().await?.owned(text("path")).ok_or_else(|| "That image is no longer here.".to_owned())?;
            let name = args["name"].as_str().unwrap_or("Image.png").to_owned();
            assets::valid_name(&name)?;
            let item = library.add_file(&uuid::Uuid::now_v7().to_string(), "image", &name, &name, &path, json!({})).await?;
            // One drawn from a page or a session still belongs there, so only an upload leaves.
            if PagesStore::open().await?.drop_upload(&path).await? {
                let _ = sink.emit("space_images_changed", ());
            }
            item
        }
        "video" => {
            let video = crate::videos::read_space_video(text("id").into()).await?;
            let export = crate::videos::studio::list_video_exports(video.id.clone()).await?.into_iter().find(|e| e.path.is_some());
            if video.edited.as_ref().is_some_and(|edited| export.as_ref().and_then(|e| e.created.as_ref()).is_none_or(|made| made < edited)) {
                return Err(Failure::Refused(0, "Export your latest edits first. The workspace gets the exported video.".into()));
            }
            let source = export.and_then(|e| e.path).unwrap_or_else(|| video.original.clone());
            let item = library.add_video(Path::new(&source), &video.title, &video.source_title).await?;
            // The timeline can't move, so an edited video keeps its project here.
            if video.edited.is_none() {
                crate::videos::delete_space_video(sink, video.id).await?;
            }
            item
        }
        "canvas" => {
            let (project, folder, name) = (text("projectPath"), text("folder"), text("name"));
            let body = crate::canvas_host::text(project.into(), folder.into(), name.into(), &sink).await.map_err(|e| format!("{e:?}"))?;
            let body = crate::canvas_host::shared::current(&body).await.map_err(|e| e.to_string())?;
            let item = library.create(json!({ "id": uuid::Uuid::now_v7().to_string(), "kind": "canvas", "title": name, "body": body })).await?;
            let archive = crate::canvas_library::Action::Archive { folder: folder.into(), name: name.into() };
            if let Err(error) = crate::canvas_commands::change_library(project.into(), archive, &sink).await {
                library.write("remove", json!({ "id": item.id, "revision": item.revision })).await?;
                return Err(Failure::Refused(0, format!("{error:?}")));
            }
            item
        }
        _ => return Err(Failure::Refused(0, "Choose something to move.".into())),
    };
    Ok(json!(item))
}

/// Brings an item back to Personal, or copies it there where `keep` leaves the workspace's in place.
async fn move_out(library: &Arc<Library>, id: &str, keep: bool, args: &Value, sink: Sink) -> Answer<Value> {
    let mut answer = library.ask("read", json!({ "id": id })).await?;
    let item: WorkspaceItem = read(answer["item"].take())?;
    if !keep {
        library.movable(&item)?;
    }
    let mut files = Vec::new();
    for file in library.files_of(id).await? {
        files.push((library.fetch(&file).await?, file));
    }
    let body = item.body.clone().unwrap_or_default();
    match item.kind.as_str() {
        "page" | "slides" => {
            let store = PagesStore::open().await?;
            store.bring_back(&item, body, &files).await?;
            if !keep {
                library.leave(&item, async || { let _ = store.drop_page(id).await; }).await?;
            }
            let _ = sink.emit(super::PAGES_CHANGED, json!({ "id": id }));
            Ok(json!({ "id": id }))
        }
        "image" => {
            let (path, file) = files.pop().ok_or(Failure::Offline)?;
            let store = PagesStore::open().await?;
            let kept = store.adopt(images::UPLOADS, &uuid::Uuid::now_v7().to_string(), &file.name, &path).await?;
            if !keep {
                library.leave(&item, async || { let _ = store.drop_upload(Path::new(&kept)).await; }).await?;
            }
            let _ = sink.emit("space_images_changed", ());
            Ok(json!({ "path": kept }))
        }
        "video" => {
            let (path, _) = files.pop().ok_or(Failure::Offline)?;
            let staging = library.cache.join("uploads").join(uuid::Uuid::new_v4().to_string());
            fs::create_dir_all(&staging).await?;
            let named = staging.join(format!("{}.mp4", file_name(&item.title)));
            fs::copy(path, &named).await?;
            let saved = crate::videos::save_file(&crate::videos::videos_dir().await?, &named, None, String::new()).await;
            let _ = fs::remove_dir_all(&staging).await;
            let saved = saved?;
            if !keep {
                library.leave(&item, async || {
                    if saved.created {
                        let _ = crate::videos::delete_space_video(sink.clone(), saved.video.id.clone()).await;
                    }
                }).await?;
            }
            let _ = sink.emit(crate::videos::VIDEOS_CHANGED, ());
            Ok(json!({ "id": saved.video.id }))
        }
        "canvas" => {
            let project = args["projectPath"].as_str().ok_or_else(|| "Choose a project for this canvas.".to_owned())?;
            let here = crate::canvas_library::list(project.into()).await.map_err(|e| format!("{e:?}"))?;
            let taken: std::collections::HashSet<String> = here.live().filter(|(folder, _)| folder.is_empty()).map(|(_, name)| name.to_lowercase()).collect();
            let wanted = crate::canvas_library::free_name(&file_name(&item.title), |name| taken.contains(&name.to_lowercase()));
            let create = crate::canvas_library::Action::Create { folder: String::new(), name: Some(wanted) };
            let name = crate::canvas_library::change(project.into(), create).await.map_err(|e| format!("{e:?}"))?;
            let root = crate::canvas_library::document_root(project.into()).await.map_err(|e| e.to_string())?;
            let path = crate::canvas_library::document_path(&root, "", &name, false).map_err(|e| e.to_string())?;
            crate::store::write_atomic(&path, &body).await.map_err(|e| e.to_string())?;
            if !keep {
                library.leave(&item, async || { let _ = fs::remove_file(&path).await; }).await?;
            }
            Ok(json!({ "folder": "", "name": name }))
        }
        _ => Err(Failure::Refused(0, "Update Carbon to move this.".into())),
    }
}

impl PagesStore {
    /// Takes a page out of Personal at the revision that was sent. Its history stays on disk, for if it returns.
    async fn take_out(&self, id: &str, revision: u64) -> Result<(), String> {
        let _guard = super::WRITE_LOCK.lock().await;
        let _process = self.lock().await?;
        super::check_revision(&self.read(id).await?, revision)?;
        self.erase(id).await
    }

    async fn drop_page(&self, id: &str) -> Result<(), String> {
        let _guard = super::WRITE_LOCK.lock().await;
        let _process = self.lock().await?;
        self.erase(id).await
    }

    async fn erase(&self, id: &str) -> Result<(), String> {
        fs::remove_file(self.path(id)?).await.map_err(|e| e.to_string())?;
        match fs::remove_dir_all(self.assets.join(id)).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }

    /// The newest version this page had before it was moved out, which still names its projects.
    async fn last_version(&self, id: &str) -> Option<Page> {
        let mut entries = fs::read_dir(self.root.join("history").join(id)).await.ok()?;
        let mut newest = 0;
        while let Ok(Some(entry)) = entries.next_entry().await {
            let version = entry.path().file_stem().and_then(|s| s.to_str()).and_then(|s| s.parse().ok());
            newest = newest.max(version.unwrap_or(0));
        }
        self.read_at(&self.version_path(id, newest), id, Some(newest)).await.ok()
    }

    async fn bring_back(&self, item: &WorkspaceItem, markdown: String, files: &[(PathBuf, WorkspaceFile)]) -> Result<(), String> {
        let path = self.path(&item.id)?;
        {
            let _guard = super::WRITE_LOCK.lock().await;
            let _process = self.lock().await?;
            if fs::try_exists(&path).await.map_err(|e| e.to_string())? {
                return Err("This Page is already in Personal.".into());
            }
            let before = self.last_version(&item.id).await;
            self.save(&Page {
                format: (item.kind == "slides").then_some(PageBodyFormat::Opf),
                id: item.id.clone(),
                title: item.title.clone(),
                markdown,
                revision: before.as_ref().map_or(1, |page| page.revision + 1),
                project_paths: before.map(|page| page.project_paths).unwrap_or_default(),
                created: item.created.clone(),
                modified: item.modified.clone(),
                trashed: false,
                favorite: item.favorite,
            }).await?;
        }
        for (path, file) in files {
            if let Err(error) = self.adopt(&item.id, &file.id, &file.name, path).await {
                let _ = self.drop_page(&item.id).await;
                return Err(error);
            }
        }
        Ok(())
    }

    /// Files a copy as an attachment, answering its path.
    async fn adopt(&self, owner: &str, id: &str, name: &str, source: &Path) -> Result<String, String> {
        let mut from = fs::File::open(source).await.map_err(|e| e.to_string())?;
        let size = from.metadata().await.map_err(|e| e.to_string())?.len();
        if size > ATTACHMENT {
            return Err("This file is larger than the 20 MiB Personal allows. Download it instead.".into());
        }
        let mut offset = 0;
        loop {
            let mut bytes = vec![0; (size - offset).min(256 * 1024) as usize];
            from.read_exact(&mut bytes).await.map_err(|e| e.to_string())?;
            let end = offset + bytes.len() as u64;
            let written = self.write_asset(owner, name.into(), id, offset, STANDARD.encode(&bytes), end == size).await?;
            if let Some(asset) = written.asset {
                return Ok(asset.path);
            }
            offset = end;
        }
    }

    /// Removes an image uploaded straight to Spaces; false for one that belongs to a page or a session.
    async fn drop_upload(&self, path: &Path) -> Result<bool, String> {
        for id in self.asset_ids(images::UPLOADS).await? {
            let asset = self.read_asset(images::UPLOADS, &id).await;
            if asset.is_ok_and(|asset| Path::new(&asset.path) == path) {
                // The manifest is what lists it, so it goes first.
                fs::remove_file(self.assets.join(images::UPLOADS).join(format!("{id}.json"))).await.map_err(|e| e.to_string())?;
                let _ = fs::remove_file(path).await;
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// `carbon pages --workspace`: an agent reads and writes as the person signed in, and never removes.
pub(super) async fn request(request: carbon_proto::PageRequest) -> Result<Value, String> {
    use carbon_proto::PageRequest as Ask;
    let library = active().ok_or("No workspace is open. Sign in to Carbon Cloud in the app on this machine first.")?;
    let (name, args) = match request {
        Ask::List { project_path: Some(_), .. } => return Err("Workspace Pages are not linked to projects. Leave out --project.".into()),
        Ask::List { query, trashed, .. } => ("list_pages", json!({ "query": query, "trashed": trashed })),
        Ask::Read { id } => ("read_page", json!({ "id": id })),
        Ask::Backlinks { id, .. } => ("page_backlinks", json!({ "id": id })),
        Ask::Assets { id } => {
            // An agent opens these by path, so they have to be on disk.
            for file in library.files_of(&id).await? {
                library.fetch(&file).await?;
            }
            ("list_page_assets", json!({ "id": id }))
        }
        Ask::WriteAsset { id, name, asset_id, offset, data, complete } => {
            ("write_page_asset", json!({ "id": id, "name": name, "assetId": asset_id, "offset": offset, "data": data, "complete": complete }))
        }
        Ask::History { id } => ("page_history", json!({ "id": id })),
        Ask::ReadVersion { id, version } => ("read_page_version", json!({ "id": id, "version": version })),
        Ask::RestoreVersion { id, revision, version } => ("restore_page_version", json!({ "id": id, "revision": revision, "version": version })),
        Ask::CreateDeck { title, markdown, .. } => ("create_slide_deck", json!({ "title": title, "markdown": markdown })),
        Ask::Create { title, markdown, .. } => ("create_page", json!({ "title": title, "markdown": markdown })),
        Ask::Update { id, revision, title, markdown, favorite, .. } => {
            ("update_page", json!({ "id": id, "revision": revision, "title": title, "markdown": markdown, "favorite": favorite }))
        }
        Ask::Patch { id, revision, old_text, new_text } => {
            let body = library.item(&id).await?.body.unwrap_or_default();
            ("update_page", json!({ "id": id, "revision": revision, "markdown": super::patched(&body, &old_text, &new_text)? }))
        }
        Ask::Trash { .. } => return Err("Only a person can delete or restore workspace items, in Carbon.".into()),
        _ => return Err("This works on Personal Pages only.".into()),
    };
    Ok(run(&library, name, args, library.sink.clone()).await?)
}

#[cfg(test)]
#[path = "pages_workspace_tests.rs"]
mod tests;
