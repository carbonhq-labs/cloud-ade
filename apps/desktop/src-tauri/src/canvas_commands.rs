//! `carbon canvas` and the library: the canvas files of a project, and Design's tools on one.

use std::collections::HashMap;
#[cfg(feature = "desktop")]
use std::time::Duration;

#[cfg(any(feature = "desktop", feature = "serve"))]
use anyhow::anyhow;
use anyhow::{Context, Result};
use carbon_proto::canvas::{CanvasCommand as Cmd, CanvasRequest};
use serde_json::{json, Value};

use crate::{
    canvas_host as host,
    canvas_library::{self as library, Action},
    session_canvases::{self, CanvasActivity, CanvasLink},
    sink::Sink,
};

fn name(req: &CanvasRequest) -> Result<String> {
    req.canvas.clone().context("Specify the canvas with --canvas NAME")
}

/// Lets go of a canvas about to move, so nothing is written back to the path it leaves.
async fn release(project: &str, folder: &str, name: &str, archived: bool, sink: &Sink) -> Result<()> {
    let root = library::document_root(project.to_owned()).await?;
    match library::document_path(&root, folder, name, archived) {
        Ok(path) => host::close(&path, sink).await,
        // The move itself says what is wrong with the name.
        Err(_) => Ok(()),
    }
}

/// Points sessions linked to a canvas at where it went, and tells the windows.
async fn relink(moved: impl Fn(&CanvasLink) -> Option<CanvasLink>, sink: &Sink) {
    match crate::store::relocate_linked_canvases(moved).await {
        Ok(items) => {
            for item in items {
                let _ = sink.emit(crate::orchestration::SESSION_CHANGED, &item);
            }
        }
        Err(err) => eprintln!("[move session canvas link] {err}"),
    }
}

/// Creates, moves, renames, archives or restores a canvas, and answers with its name.
pub(crate) async fn change_library(project: String, action: Action, sink: &Sink) -> Result<String, crate::Fail> {
    let moving = match &action {
        Action::Move { folder, name, destination } if folder != destination => Some((folder, name)),
        Action::Rename { folder, name, to } if name != to.trim() => Some((folder, name)),
        Action::Archive { folder, name } | Action::Restore { folder, name } => Some((folder, name)),
        _ => None,
    };
    let Some((folder, name)) = moving else {
        return library::change(project, action).await;
    };
    let _moving = host::MOVING.write().await;
    let old = CanvasLink {
        project: project.clone(),
        folder: folder.clone(),
        name: name.clone(),
        archived: matches!(action, Action::Restore { .. }),
    };
    let mut new = old.clone();
    match &action {
        Action::Move { destination, .. } => new.folder.clone_from(destination),
        Action::Rename { to, .. } => new.name = to.trim().to_owned(),
        Action::Archive { .. } => new.archived = true,
        Action::Restore { .. } => new.archived = false,
        Action::Create { .. } | Action::Folder { .. } => {}
    }
    release(&project, &old.folder, &old.name, old.archived, sink).await?;
    let result = library::change(project, action).await?;
    new.name.clone_from(&result);
    relink(|link| (*link == old).then(|| new.clone()), sink).await;
    Ok(result)
}

/// Lifts what a folder holds into its parent, then tells windows to refresh the library.
pub(crate) async fn remove_folder(project: String, folder: String, sink: &Sink) -> Result<(), crate::Fail> {
    // The next move must see the links and notify windows after this one.
    let _moving = host::MOVING.write().await;
    let within = format!("{folder}/");
    for (at, name) in library::list(project.clone()).await?.live() {
        if at == folder || at.starts_with(&within) {
            release(&project, &at, &name, false, sink).await?;
        }
    }
    let removal = library::remove_folder(project.clone(), folder.clone()).await?;
    let went: HashMap<_, _> = removal.canvases.iter().map(|c| ((c.from.folder.as_str(), c.from.name.as_str()), &c.to)).collect();
    relink(
        |link| {
            if link.project != project || link.archived {
                return None;
            }
            let to = went.get(&(link.folder.as_str(), link.name.as_str()))?;
            Some(CanvasLink { folder: to.folder.clone(), name: to.name.clone(), ..link.clone() })
        },
        sink,
    )
    .await;
    let _ = sink.emit("canvas_folder_removed", json!({ "project": project, "folder": folder, "removal": removal }));
    Ok(())
}

/// Runs a `carbon canvas` command on the machine that owns the attached checkout, and links the
/// canvas it worked on to the session it came from.
/// `agent` names whoever a workspace's others see at work.
pub(crate) async fn request(req: CanvasRequest, agent: Option<&str>, sink: &Sink) -> Result<Value> {
    if req.workspace {
        return crate::pages::workspace::canvas(req, agent).await.map_err(anyhow::Error::msg);
    }
    let owner = req.session_id.clone();
    let create = matches!(req.command, Cmd::Create);
    let link = |name: &str| CanvasLink { project: req.project.clone(), folder: req.folder.clone(), name: name.to_owned(), archived: false };
    let used = matches!(req.command, Cmd::Tool { .. } | Cmd::Restore).then(|| req.canvas.as_deref().map(link)).flatten();
    let made = link("");
    let value = {
        let _activity = owner.as_ref().and(used.as_ref()).map(|file| CanvasActivity::start(file, sink));
        dispatch(req, sink).await?
    };
    let Some(owner) = owner else { return Ok(value) };
    let used = if create { value["name"].as_str().map(|name| CanvasLink { name: name.to_owned(), ..made }) } else { used };
    if let Some(used) = used {
        session_canvases::record(&owner, used.clone(), sink).await;
        // A new board opens beside the conversation that made it, never in Design.
        if create {
            let _ = sink.emit("session_canvas_created", &json!({ "sessionId": owner, "canvas": used }));
        }
    }
    Ok(value)
}

/// Asks the open window to show a canvas, and links the one it opened to the session.
async fn view(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    #[cfg(any(feature = "desktop", feature = "serve"))]
    {
        let mut reply = crate::serve::host_call("canvas_view", serde_json::to_value(&req)?)
            .await
            .context("Open the Carbon desktop window on the target machine for this action")?
            .map_err(|err| anyhow!("{}", err.as_str().unwrap_or("Canvas window request failed")))?;
        let used = reply.get_mut("usedCanvas").map(Value::take).filter(|used| !used.is_null());
        let used: Option<CanvasLink> =
            used.map(serde_json::from_value).transpose().context("Canvas window returned an invalid canvas location. Update the Carbon desktop app")?;
        if let (Some(id), Some(file)) = (&req.session_id, used) {
            session_canvases::record(id, file, sink).await;
        }
        Ok(reply.get_mut("canvasResult").map(Value::take).unwrap_or(reply))
    }
    #[cfg(not(any(feature = "desktop", feature = "serve")))]
    {
        let _ = (req, sink);
        anyhow::bail!("Open the Carbon desktop window for this action")
    }
}

/// The design tools, or the one asked for with its fields.
pub(crate) async fn tools(wanted: Option<&str>, sink: &Sink) -> Result<Value> {
    let mut all = host::tools(sink).await?;
    let Some(wanted) = wanted else {
        return Ok(json!({ "tools": all["tools"].take() }));
    };
    let list = all["tools"].as_array_mut().context("Carbon's canvas editor listed no tools")?;
    let at = list.iter().position(|tool| tool["name"] == wanted);
    at.map(|at| list.swap_remove(at)).with_context(|| format!("There is no {wanted} tool. `carbon canvas tools` lists them"))
}

async fn dispatch(mut req: CanvasRequest, sink: &Sink) -> Result<Value> {
    let folder = req.folder.clone();
    let action = match &req.command {
        Cmd::Projects => return Ok(serde_json::to_value(crate::projects::read_projects().await?)?),
        Cmd::Attach => {
            let result = crate::projects::add_project(&req.project).await?;
            sink.emit("projects_changed", ())?;
            return Ok(serde_json::to_value(result)?);
        }
        Cmd::List { archived } | Cmd::Search { archived, .. } => {
            let query = match &req.command {
                Cmd::Search { query, .. } => query.as_str(),
                _ => "",
            };
            let library = library::list(req.project.clone()).await?;
            return Ok(serde_json::to_value(library.matching(*archived, &folder, query))?);
        }
        Cmd::View(_) => return view(req, sink).await,
        Cmd::Tools { name } => return tools(name.as_deref(), sink).await,
        Cmd::Tool { name: tool, arguments, .. } => {
            let session = req.session_id.as_deref().unwrap_or("terminal");
            return host::tool(&req.project, &folder, &name(&req)?, session, tool, arguments.clone(), sink).await;
        }
        Cmd::Create => Action::Create { folder, name: req.canvas.clone() },
        Cmd::Folder { name } => Action::Folder { folder, name: name.clone() },
        Cmd::Move { destination } => Action::Move { folder, name: name(&req)?, destination: destination.clone() },
        Cmd::Rename { name: to } => Action::Rename { folder, name: name(&req)?, to: to.clone() },
        Cmd::Archive => Action::Archive { folder, name: name(&req)? },
        Cmd::Restore => Action::Restore { folder, name: name(&req)? },
    };
    let name = change_library(req.project.clone(), action, sink).await?;
    // Listeners follow the name the library kept, which is trimmed.
    if let Cmd::Rename { name: to } = &mut req.command {
        to.clone_from(&name);
    }
    sink.emit("canvas_changed", &req)?;
    Ok(json!({ "name": name }))
}

/// Acknowledge view commands after the main webview has handled them.
#[cfg(feature = "desktop")]
pub(crate) async fn window_request(request: Value) -> Result<Value, String> {
    use tauri::{Emitter, Listener};
    let app = crate::transcription::app().ok_or("The Carbon window is unavailable")?;
    let reply = format!("canvas-reply-{}", uuid::Uuid::new_v4());
    // The local server can connect before React has mounted the command listener.
    // Probe readiness without replaying a mutation or sending a chat message twice.
    let ready = format!("{reply}-ready");
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    let probe = app.once(ready.clone(), move |_| {
        let _ = tx.send(());
    });
    let waiting = async {
        loop {
            app.emit_to("main", "canvas-command", json!({ "ready": ready }))
                .map_err(|e| e.to_string())?;
            match tokio::time::timeout(Duration::from_millis(150), &mut rx).await {
                Ok(answer) => return answer.map_err(|_| "Canvas window closed".to_owned()),
                Err(_) => continue,
            }
        }
    };
    let connected = tokio::time::timeout(Duration::from_secs(8), waiting).await;
    app.unlisten(probe);
    connected.map_err(|_| "Canvas window is not ready for commands")??;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let listener = app.once(reply.clone(), move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()));
    });
    let answer = async {
        app.emit_to(
            "main",
            "canvas-command",
            json!({"reply": reply, "request": request}),
        )
        .map_err(|e| e.to_string())?;
        let result = tokio::time::timeout(Duration::from_secs(60), rx)
            .await
            .map_err(|_| {
                "Canvas did not acknowledge the command. Inspect its state before retrying."
            })?
            .map_err(|_| "Canvas closed before replying")?
            .map_err(|e| e.to_string())?;
        match result.get("error").and_then(Value::as_str) {
            Some(error) => Err(error.to_string()),
            None => Ok(result["data"].clone()),
        }
    }
    .await;
    app.unlisten(listener);
    answer
}
