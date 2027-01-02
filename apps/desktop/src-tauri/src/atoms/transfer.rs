//! Moves an Atom to another Carbon server. The app carries it: the old server
//! packs the Atom and holds it still, the new one takes it in, and only then is
//! the old one removed. An Atom is never awake in two places, so a routine never
//! runs twice.
use super::*;
use crate::{
    continuation::{install_chat, settled_dialogue},
    models::Effort,
    session::manager,
    store::SessionIndexItem,
};
use base64::{engine::general_purpose::STANDARD, Engine};

/// With the conversation this stays under one 16 MiB WebSocket frame.
const FILES_MAX: usize = 6 * 1024 * 1024;
const FILE_COUNT: usize = 2000;
/// Older messages are dropped past this. An Atom's chat never ends.
const CHAT_MAX: usize = 4 * 1024 * 1024;
pub(super) const MOVING: &str = "This Atom is moving to another machine.";
static IMPORT: Mutex<()> = Mutex::const_new(());

/// Set while an Atom is being moved away. Saved, so a server that restarts in
/// the middle never wakes an Atom that may already live elsewhere.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Moving {
    operation: String,
    at: Instant,
    /// Some of its files are too large to travel, so its folder is kept.
    #[serde(default)]
    leaves_files: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Bundle {
    id: String,
    name: String,
    look: String,
    favorite: bool,
    created: String,
    #[serde(default)]
    template: Option<String>,
    routines: Vec<Routine>,
    board: AtomBoard,
    #[serde(default)]
    reactions: MessageReactions,
    #[serde(default)]
    rules: super::rules::Rules,
    harness: Harness,
    model: ModelId,
    effort: Option<Effort>,
    permission_mode: ApprovalPolicy,
    fast: bool,
    session_id: String,
    history: Vec<AgentEvent>,
    files: Vec<PackedFile>,
    /// Files and folders that stay behind, for the app to name.
    left: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct PackedFile {
    path: String,
    data: String,
    #[serde(default)]
    run: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Arrived {
    id: String,
    session_id: String,
}

fn check_operation(operation: &str) -> Result<()> {
    ensure!(Uuid::parse_str(operation).is_ok_and(|id| id.to_string() == operation), "Invalid move.");
    Ok(())
}

impl Atom {
    pub(super) fn settled(&self) -> Result<()> {
        ensure!(self.moving.is_none(), "{MOVING}");
        Ok(())
    }
}

/// Whether `session_id` is the chat of an Atom being moved away. A message taken
/// now would be left behind with the old copy.
pub(crate) async fn moving(session_id: &str) -> bool {
    match SERVICE.get() {
        Some(service) => service.state.lock().await.atoms.iter().any(|a| a.session_id == session_id && a.moving.is_some()),
        None => false,
    }
}

#[cfg(unix)]
fn runs(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o111 != 0
}
#[cfg(not(unix))]
fn runs(_: &std::fs::Metadata) -> bool {
    false
}

/// Carbon writes these on every machine, so they never travel.
fn ours(path: &str) -> bool {
    matches!(path, "ATOM.md" | "CLAUDE.md") || path.ends_with(".DS_Store")
}

/// The Atom's folder: its role and memory whole, then whatever else fits.
/// Links, Git checkouts and what is too large stay behind and are named.
fn pack(folder: &Path, limit: usize) -> Result<(Vec<PackedFile>, Vec<String>)> {
    let mut files = Vec::new();
    let mut left = Vec::new();
    let mut found = Vec::new();
    let mut open = vec![PathBuf::new()];
    while let Some(at) = open.pop() {
        let entries = match std::fs::read_dir(folder.join(&at)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && at.as_os_str().is_empty() => break,
            Err(e) => return Err(e.into()),
        };
        for entry in entries {
            let rel = at.join(entry?.file_name());
            let path = folder.join(&rel);
            let meta = std::fs::symlink_metadata(&path)?;
            let Some(name) = rel.to_str().map(|p| p.replace('\\', "/")) else {
                left.push(rel.to_string_lossy().into_owned());
                continue;
            };
            if ours(&name) {
                continue;
            }
            if is_link(&meta) || (meta.is_dir() && (path.join(".git").exists() || rel.ends_with("node_modules"))) {
                left.push(name);
            } else if meta.is_dir() {
                open.push(rel);
            } else if meta.is_file() {
                found.push((name, meta.len() as usize, runs(&meta)));
            }
        }
    }
    let essential = |name: &str| name == "AGENTS.md" || name.starts_with("memory/");
    found.sort_by_key(|(name, size, _)| (!essential(name), *size));
    let mut room = limit;
    for (path, _, run) in found {
        let bytes = {
            use std::io::Read;
            let mut bytes = Vec::new();
            store::open_regular_nofollow(&folder.join(&path))?.take(room as u64 + 1).read_to_end(&mut bytes)?;
            bytes
        };
        if bytes.len() > room || files.len() == FILE_COUNT {
            ensure!(!essential(&path), "This Atom's memory is over {} MB. Trim it, then try again.", limit / 1024 / 1024);
            left.push(path);
            continue;
        }
        room -= bytes.len();
        files.push(PackedFile { path, data: STANDARD.encode(bytes), run });
    }
    left.sort();
    Ok((files, left))
}

/// Only plain paths below the Atom's own folder, since the bundle came from
/// another machine.
fn landing(path: &str) -> Result<PathBuf> {
    let rel = Path::new(path);
    ensure!(
        !path.is_empty()
            && path.len() <= 1024
            && !ours(path)
            && !path.contains(['\\', '\0', ':'])
            && rel.components().all(|c| matches!(c, std::path::Component::Normal(_))),
        "Invalid file in the move."
    );
    Ok(rel.to_owned())
}

async fn unpack(folder: &Path, files: &[PackedFile]) -> Result<()> {
    ensure!(files.len() <= FILE_COUNT, "Too many files.");
    let mut room = FILES_MAX;
    for file in files {
        let rel = landing(&file.path)?;
        let bytes = STANDARD.decode(&file.data)?;
        room = room.checked_sub(bytes.len()).context("Too many files.")?;
        plain_file(folder, &rel).await?;
        let path = folder.join(rel);
        tokio::fs::create_dir_all(path.parent().context("No parent folder")?).await?;
        write_private(&path, &bytes)?;
        #[cfg(unix)]
        if file.run {
            use std::os::unix::fs::PermissionsExt;
            tokio::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).await?;
        }
    }
    Ok(())
}

fn held<'a>(state: &'a mut State, id: &str, operation: &str) -> Result<&'a mut Atom> {
    let atom = state.atoms.iter_mut().find(|a| a.id == id).context("That Atom no longer exists.")?;
    ensure!(atom.moving.as_ref().is_some_and(|m| m.operation == operation), "This Atom isn't part of that move.");
    Ok(atom)
}

/// Packs an idle Atom and holds it still until [`release`] or [`finish`].
/// Asked again with the same operation, it packs the same Atom again.
pub(crate) async fn export(id: String, operation: String) -> Result<Bundle> {
    check_operation(&operation)?;
    let service = service()?;
    let atom = hold(service, &id, &operation).await?;
    let packed = pack_atom(service, &atom, &operation).await;
    if packed.is_err() {
        if let Err(e) = release_in(service, &id, &operation).await {
            eprintln!("[atom move] {e:#}");
        }
    }
    packed
}

async fn hold(service: &Service, id: &str, operation: &str) -> Result<Atom> {
    service
        .update(|s| {
            let atom = s.atoms.iter_mut().find(|a| a.id == id).context("That Atom no longer exists.")?;
            ensure!(atom.moving.as_ref().is_none_or(|m| m.operation == operation), "{MOVING}");
            atom.moving = Some(Moving { operation: operation.to_owned(), at: Utc::now(), leaves_files: false });
            Ok(atom.clone())
        })
        .await
}

async fn pack_atom(service: &Service, atom: &Atom, operation: &str) -> Result<Bundle> {
    let _queue = orchestration::pool::idle_queue(&atom.session_id).await?;
    // Held first, so nothing new starts between these checks and the copy.
    let running = |id: &str| service.running.lock().unwrap().contains(id);
    ensure!(!atom.routines.iter().any(|r| running(&r.id)), "Wait for the routine to finish, then try again.");
    let item = store::get_session_index_item(&atom.session_id)
        .await?
        .context("This Atom's chat is gone. Reset it to start a new one.")?;
    let _idle = manager()
        .task_activity(&atom.session_id)
        .await
        .filter(|s| !s.busy)
        .context("Wait for this Atom to finish, then try again.")?;
    ensure!(
        !orchestration::inbox::awaiting_submission(&atom.session_id).await?,
        "Wait for this Atom to finish, then try again."
    );
    let history = settled_dialogue(&atom.session_id, CHAT_MAX).await?;
    let folder = service.folder(&atom.id);
    let (name, _) = read_identity(&folder, &atom.name).await;
    let (files, left) = tokio::task::spawn_blocking(move || pack(&folder, FILES_MAX)).await??;
    service
        .update(|s| {
            if let Some(moving) = &mut held(s, &atom.id, operation)?.moving {
                moving.leaves_files = !left.is_empty();
            }
            Ok(())
        })
        .await?;
    // Its own channel and the points it follows from belong to this server's Board.
    let mut board = atom.board.clone();
    board.channel = None;
    board.on = None;
    board.follow_from.clear();
    Ok(Bundle {
        id: atom.id.clone(),
        name,
        look: atom.look.clone(),
        favorite: atom.favorite,
        created: atom.created.clone(),
        template: atom.template.clone(),
        routines: atom.routines.clone(),
        board,
        reactions: atom.reactions.clone(),
        rules: atom.rules.clone(),
        harness: item.harness,
        model: item.model,
        effort: item.effort,
        permission_mode: item.permission_mode,
        fast: item.fast,
        session_id: atom.session_id.clone(),
        history,
        files,
        left,
    })
}

/// Takes in an Atom packed by another server. Its first message there carries
/// the recent conversation, so nothing is sent on arrival. `session` names the
/// chat where the caller already reserved an id for it.
pub(crate) async fn import(bundle: Bundle, operation: String, session: Option<String>) -> Result<Arrived> {
    import_in(service()?, bundle, operation, session).await
}

async fn import_in(service: &Service, mut bundle: Bundle, operation: String, session: Option<String>) -> Result<Arrived> {
    check_operation(&operation)?;
    // The id becomes a folder name.
    ensure!(Uuid::parse_str(&bundle.id).is_ok_and(|id| id.to_string() == bundle.id), "Invalid Atom.");
    validate_look(&bundle.look)?;
    ensure!(!bundle.name.trim().is_empty() && !bundle.name.chars().any(char::is_control), "Invalid Atom.");
    let _one = IMPORT.lock().await;
    if let Some(here) = service.state.lock().await.atoms.iter().find(|a| a.id == bundle.id) {
        ensure!(here.arrived.as_deref() == Some(operation.as_str()), "This Atom is already on this machine.");
        return Ok(Arrived { id: here.id.clone(), session_id: here.session_id.clone() });
    }
    ensure!(
        crate::binpath::agent_available(bundle.harness).await,
        "{} isn't installed on that machine.",
        bundle.harness.label()
    );
    let session_id = match session {
        Some(id) => {
            check_operation(&id)?;
            id
        }
        // The same for a retry, so a reply lost on the way never makes a second chat.
        None => {
            let digest = Sha256::digest(format!("atom-move:{operation}"));
            uuid::Builder::from_random_bytes(digest[..16].try_into()?).into_uuid().to_string()
        }
    };
    let folder = service.folder(&bundle.id);
    write_guides(&folder, &bundle.name).await?;
    unpack(&folder, &bundle.files).await?;
    if store::get_session_index_item(&session_id).await?.is_none() {
        let cwd = folder.to_string_lossy().into_owned();
        let mut item = SessionIndexItem::new(
            &session_id, bundle.harness, &cwd, &cwd, None, None, &bundle.name, bundle.model.clone(), bundle.effort,
            bundle.permission_mode, bundle.fast, None,
        );
        item.title = bundle.name.clone();
        item.title_locked = true;
        for event in &mut bundle.history {
            if let AgentEventPayload::UserMessage { from: Some(from), .. } = &mut event.payload {
                if from.session_id == bundle.session_id {
                    from.session_id = session_id.clone();
                }
            }
        }
        install_chat(item, bundle.history, CHAT_MAX, service.sink.clone()).await?;
    }
    let board = arriving_board(bundle.board).await;
    let atom = Atom {
        id: bundle.id,
        name: bundle.name,
        look: bundle.look,
        harness: bundle.harness,
        session_id,
        template: bundle.template,
        created: bundle.created,
        routines: bundle.routines,
        favorite: bundle.favorite,
        board,
        reactions: bundle.reactions,
        rules: bundle.rules,
        assigned: Default::default(),
        moving: None,
        arrived: Some(operation),
        opening_mode: None,
    };
    let arrived = Arrived { id: atom.id.clone(), session_id: atom.session_id.clone() };
    // Last, since the routine clock runs on what is saved here.
    service
        .update(|s| {
            let mut atom = atom;
            atom.favorite &= s.atoms.iter().filter(|a| a.favorite).count() < FAVORITES_MAX;
            s.atoms.push(atom);
            Ok(())
        })
        .await?;
    write_roster(service).await?;
    board::reconcile();
    Ok(arrived)
}

/// What it follows, starting from now on this server's Board.
async fn arriving_board(mut board: AtomBoard) -> AtomBoard {
    board.channel = None;
    board.on = None;
    board.follow_from.clear();
    for channel in board.follows.clone() {
        if crate::board::archive::refuse_archived(&channel).is_err() {
            board.drop_archived(&channel, Utc::now());
            continue;
        }
        let from = board::shared_follow_point(&channel).await.ok().flatten().or_else(board::follow_point);
        board.start_follow(&channel, from);
    }
    board
}

/// The move didn't happen: the Atom carries on here. Routines that came due
/// meanwhile run on the next tick.
pub(crate) async fn release(id: String, operation: String) -> Result<()> {
    release_in(service()?, &id, &operation).await
}

async fn release_in(service: &Service, id: &str, operation: &str) -> Result<()> {
    service
        .update(|s| {
            let atom = s.atoms.iter_mut().find(|a| a.id == id).context("That Atom no longer exists.")?;
            if atom.moving.is_some() {
                held(s, id, operation)?.moving = None;
            }
            Ok(())
        })
        .await
}

/// The Atom runs on its new machine: removes this copy. Answers the folder kept
/// for files that could not travel. Fine to ask twice.
pub(crate) async fn finish(id: String, operation: String) -> Result<Option<String>> {
    let service = service()?;
    let (session, leaves_files) = {
        let mut state = service.state.lock().await;
        if !state.atoms.iter().any(|a| a.id == id) {
            return Ok(None);
        }
        let atom = held(&mut state, &id, &operation)?;
        (atom.session_id.clone(), atom.moving.as_ref().is_some_and(|m| m.leaves_files))
    };
    let kept = if leaves_files { Some(keep_folder(service, &id).await?) } else { None };
    store::detach_children(&session).await?;
    manager().delete(&session).await?;
    remove_atom(service, crate::board::kept_engine().as_deref(), &id).await?;
    Ok(kept)
}

async fn keep_folder(service: &Service, id: &str) -> Result<String> {
    let kept = service.home.join("atoms-left").join(id);
    tokio::fs::create_dir_all(kept.parent().context("No parent folder")?).await?;
    match tokio::fs::rename(service.folder(id), &kept).await {
        Ok(()) => {}
        Err(_) if tokio::fs::try_exists(&kept).await? && !tokio::fs::try_exists(service.folder(id)).await? => {}
        Err(e) => return Err(e.into()),
    }
    Ok(kept.to_string_lossy().into_owned())
}
