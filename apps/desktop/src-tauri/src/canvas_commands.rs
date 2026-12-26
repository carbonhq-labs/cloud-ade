use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use carbon_proto::canvas::{
    BatchEdit, CanvasCommand as Cmd, CanvasRequest, CommentAction, EffectAction, LayerAction, ReadOptions,
    TokenAction,
};
use rquickjs::{CatchResultExt, CaughtError, Function};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, LazyLock, Weak,
    },
    time::{Duration, Instant},
};
use tokio::sync::{watch, Mutex, MutexGuard, OwnedMutexGuard};

use crate::{
    canvas_drafting as drafting,
    canvas_library::{self as library, revision, Action},
    session_canvases::{self, CanvasActivity, CanvasLink},
    sink::Sink,
};

#[cfg(any(feature = "serve", feature = "desktop"))]
use crate::headless::Unrendered;

#[path = "canvas_fonts.rs"]
mod fonts;
#[path = "canvas_history.rs"]
mod history;
#[path = "canvas_steps.rs"]
#[cfg_attr(not(any(feature = "desktop", feature = "serve")), allow(dead_code))]
mod steps;
#[path = "canvas_drafts.rs"]
mod drafts;
#[path = "canvas_join.rs"]
mod joining;

type CanvasKey = (String, String, String);

static HISTORY: LazyLock<Mutex<history::Histories>> = LazyLock::new(Default::default);

/// Serialize commands on one document while other canvases render or decode media.
async fn lock_document(key: &CanvasKey) -> OwnedMutexGuard<()> {
    static WRITERS: LazyLock<Mutex<HashMap<CanvasKey, Weak<Mutex<()>>>>> =
        LazyLock::new(Default::default);
    let writer = {
        let mut writers = WRITERS.lock().await;
        writers.retain(|_, writer| writer.strong_count() > 0);
        writers.get(key).and_then(Weak::upgrade).unwrap_or_else(|| {
            let writer = Arc::new(Mutex::new(()));
            writers.insert(key.clone(), Arc::downgrade(&writer));
            writer
        })
    };
    writer.lock_owned().await
}

#[derive(Deserialize)]
struct Outcome {
    data: Value,
    content: Option<String>,
    /// What was repaired in a damaged canvas before the command ran on it, a sentence each.
    repaired: Option<Value>,
    failed: Option<FailedEdit>,
    /// QuickJS met an edit that only Chromium can measure, and changed nothing.
    #[serde(default)]
    measure: bool,
}

/// The edit that stopped a batch.
#[derive(Deserialize)]
struct FailedEdit {
    edit: usize,
    message: String,
}

/// Names a batch's edit the way the agent wrote it, to say which one stopped the rest.
fn batch_error(index: usize, edit: &BatchEdit, why: impl std::fmt::Display) -> anyhow::Error {
    let command = serde_json::to_value(&edit.command).unwrap_or_default();
    let verb = [&command["group"], &command["args"]["op"]].into_iter().filter_map(Value::as_str);
    let mut at = verb.collect::<Vec<_>>().join(" ");
    if let Some(line) = edit.line {
        at = format!("line {line}, {at}");
    }
    anyhow!("Edit {} ({at}) failed, so none were applied: {why}", index + 1)
}

const BATCH_TOO_LONG: &str = "This batch took too long, so none of its edits were applied. Split it into smaller ones.";

const AGENT: &str = include_str!("canvas_agent.generated.js");

fn needs_renderer(command: &Cmd) -> bool {
    match command {
        Cmd::Batch(batch) => batch.edits.iter().any(|edit| needs_renderer(&edit.command)),
        Cmd::Screenshot { .. }
        | Cmd::Export { .. }
        | Cmd::ExportSvg(_)
        | Cmd::Styles { .. }
        | Cmd::ExportJsx { .. }
        | Cmd::Effect(EffectAction::Opacity { .. }) => true,
        Cmd::Layer(a) => {
            matches!(
                a,
                LayerAction::Html { .. }
                    | LayerAction::Measure { .. }
                    | LayerAction::Gap { .. }
                    | LayerAction::Padding { .. }
                    | LayerAction::Radius { .. }
                    | LayerAction::Media { .. }
                    | LayerAction::Align { .. }
                    | LayerAction::ReplaceColor { .. }
                    | LayerAction::Colors { .. }
                    | LayerAction::ColorOpacity { .. }
                    | LayerAction::Group { .. }
                    | LayerAction::Frame { .. }
            ) || matches!(a, LayerAction::Sizing { mode, .. } if mode == "fixed")
                || matches!(a, LayerAction::Flow { mode, .. } if mode == "free")
        }
        _ => false,
    }
}

/// Whether the document decides if this needs Chromium. QuickJS tries it first and says when it does.
fn may_need_renderer(command: &Cmd) -> bool {
    match command {
        Cmd::Batch(batch) => batch.edits.iter().any(|edit| may_need_renderer(&edit.command)),
        command => places_layer(command) || matches!(
            command,
            // These can change the size of a rotated text, whose start then has to be put back. `textsSized` in agentCommands.js lists them too.
            Cmd::Layer(
                LayerAction::Text { .. }
                    | LayerAction::StyledText { .. }
                    | LayerAction::TextRange { .. }
                    | LayerAction::Style { .. }
                    | LayerAction::Sizing { .. }
            ) | Cmd::Token(TokenAction::Apply { .. })
        ),
    }
}

/// Whether the edit means nothing without the place Chromium measures. The others land without it, a rotated text turned about its new center.
fn places_layer(command: &Cmd) -> bool {
    match command {
        Cmd::Batch(batch) => batch.edits.iter().any(|edit| places_layer(&edit.command)),
        command => matches!(command, Cmd::Layer(LayerAction::Parent { x: None, .. })),
    }
}

async fn execute(mut raw: String, req: &CanvasRequest, mut input: String) -> Result<(String, Outcome)> {
    let copies = |command: &Cmd| match command {
        Cmd::Layer(LayerAction::Duplicate { count, .. }) => Some(*count as usize),
        _ => None,
    };
    let duplicate = match &req.command {
        Cmd::Batch(batch) => batch.edits.iter().filter_map(|edit| copies(&edit.command)).reduce(usize::saturating_add),
        command => copies(command),
    };
    let batch = matches!(req.command, Cmd::Batch(_));
    let measured = needs_renderer(&req.command);
    let mut outgrown = false;
    let mut unmeasured = false;
    if !measured
        && duplicate.is_none_or(|n| raw.len().saturating_mul(n + 1) < 1 << 20)
        && !prefers_chromium(&raw, &input).await
    {
        let (original, source, output) = in_quickjs("run", raw, &req.command, input).await?;
        match output {
            Ok(output) if output.measure => unmeasured = true,
            // Below 1 MiB even the escaped two-copy save fits a frame. Larger copies need the editor’s size check.
            Ok(output)
                if duplicate.is_none()
                    || output.failed.is_some()
                    || output.content.as_ref().is_some_and(|s| s.len() < 1 << 20) =>
            {
                return Ok((original, whole(&req.command, output)?));
            }
            Ok(_) => {}
            Err(error) if error.is::<Outgrown>() => outgrown = true,
            Err(error) => return Err(error),
        }
        (raw, input) = (original, source);
    }
    // Copies too large to save unchecked still go to the editor's size check, as above.
    let unchecked = |o: &Outcome| duplicate.is_some() && o.content.as_ref().is_some_and(|s| s.len() >= 1 << 20);
    // A text edit is not worth a download, or a wait for a Chromium that will not start.
    #[cfg(any(feature = "serve", feature = "desktop"))]
    let renders = !unmeasured || places_layer(&req.command) || crate::headless::canvas_renderer_starts().await;
    #[cfg(not(any(feature = "serve", feature = "desktop")))]
    let renders = false;
    if unmeasured && !renders {
        let (original, source, output) = in_quickjs("runUnmeasured", raw, &req.command, input).await?;
        match output {
            Ok(output) if output.measure || unchecked(&output) => {}
            output => return Ok((original, whole(&req.command, output?)?)),
        }
        (raw, input) = (original, source);
    }
    #[cfg(any(feature = "serve", feature = "desktop"))]
    {
        // QuickJS reads a token file itself, so a second run there needs it as it came.
        let mut given = None;
        match &req.command {
            command @ Cmd::Token(TokenAction::Import { .. }) => {
                given = Some(input.clone());
                input = read_tokens(command, input).await?;
            }
            Cmd::Batch(batch) if batch.edits.iter().any(|edit| matches!(edit.command, Cmd::Token(TokenAction::Import { .. }))) => {
                let mut inputs: Vec<String> = serde_json::from_str(&input)?;
                given = Some(input);
                for (index, edit) in batch.edits.iter().enumerate() {
                    if matches!(edit.command, Cmd::Token(TokenAction::Import { .. })) {
                        let file = std::mem::take(&mut inputs[index]);
                        inputs[index] = read_tokens(&edit.command, file).await.map_err(|why| batch_error(index, edit, why))?;
                    }
                }
                input = serde_json::to_string(&inputs)?;
            }
            _ => {}
        }
        let command = serde_json::to_string(&req.command)?;
        if !crate::headless::fits_canvas_renderer(&[&raw, &command, &input]) {
            let megabytes = |s: &str| s.len() / 1_000_000;
            ensure!(
                !batch || !crate::headless::fits_canvas_renderer(&[&raw]),
                "These edits and their files are too large ({} MB) to add to this canvas ({} MB) at once. Split them into smaller batches.",
                (command.len() + input.len()) / 1_000_000, megabytes(&raw)
            );
            ensure!(input.len() <= raw.len(), "This file is too large ({} MB) to place on a canvas.", megabytes(&input));
            anyhow::bail!("This canvas is too large ({} MB) for this command. Open it in Carbon and delete layers or images you no longer need.", megabytes(&raw));
        }
        let size = req.viewport.unwrap_or([1440, 900]);
        let board = req.board_size.unwrap_or(size);
        ensure!(
            size.iter()
                .chain(board.iter())
                .all(|n| (1..=16384).contains(n)),
            "Invalid board dimensions"
        );
        let location = json!({"projectPath": req.project, "folder": req.folder, "name": req.canvas, "archived": false});
        let args = json!([
            raw,
            command,
            input,
            board,
            location,
            req.board_font
        ]);
        let capture = match &req.command {
            Cmd::Screenshot { scale, .. } => {
                ensure!((1..=2).contains(scale), "Choose screenshot scale 1 or 2");
                Some("png")
            }
            Cmd::Export { format, scale, layers, page, .. } => {
                ensure!(matches!(format.as_str(), "png" | "pdf"), "Choose PNG or PDF");
                ensure!(scale.is_finite() && *scale > 0.0, "Invalid scale");
                ensure!(page.is_some() == layers.is_empty(), "Choose layers or a page");
                Some(format.as_str())
            }
            _ => None,
        };
        // `run` is what QuickJS calls: no board, no fonts, the same answer.
        let entry = if !measured && !unmeasured && duplicate.is_none() && !may_need_renderer(&req.command) { "run" } else { "render" };
        let rendered = match crate::headless::start_canvas_renderer().await {
            Ok(()) => in_chromium(entry, &args, size, capture).await,
            Err(reason) => Err(Unrendered::Lost(reason)),
        };
        drop(args);
        let unrendered = match rendered {
            Ok(output) => return Ok((raw, whole(&req.command, output)?)),
            Err(Unrendered::Refused(error)) => anyhow::bail!(error),
            Err(unrendered) => unrendered,
        };
        // Saving is the caller's, after this returns, so a second run cannot apply an edit twice.
        if !measured && (unmeasured || duplicate.is_none()) && !outgrown {
            let (original, _, output) = in_quickjs("runUnmeasured", raw, &req.command, given.unwrap_or(input)).await?;
            match output {
                Err(error) if error.is::<Outgrown>() => outgrown = true,
                // Answered as done, the edit would be lost without a word.
                Ok(output) if output.measure || unchecked(&output) => {}
                output => return Ok((original, whole(&req.command, output?)?)),
            }
            raw = original;
        }
        let positioned = !measured && places_layer(&req.command);
        match unrendered {
            Unrendered::TimedOut(_) if batch => anyhow::bail!(BATCH_TOO_LONG),
            Unrendered::Lost(reason) if outgrown && batch => anyhow::bail!("This batch takes too long or too much memory without Chromium, which is unavailable: {reason} None of its edits were applied. Split it into smaller ones."),
            Unrendered::Lost(reason) if outgrown => anyhow::bail!("This canvas is too large ({} MB) to use without Chromium, which is unavailable: {reason}", raw.len() / 1_000_000),
            Unrendered::Lost(reason) if positioned => anyhow::bail!("{reason} To move a layer without Chromium, give layer parent its new position with --x and --y."),
            Unrendered::Lost(reason) | Unrendered::TimedOut(reason) | Unrendered::Refused(reason) => anyhow::bail!(reason),
        }
    }
    #[cfg(not(any(feature = "serve", feature = "desktop")))]
    {
        let _ = input;
        ensure!(!outgrown || !batch, "{BATCH_TOO_LONG}");
        ensure!(!outgrown, "This canvas is too large ({} MB) to edit on this server", raw.len() / 1_000_000);
        anyhow::bail!("Canvas command requires a server with headless rendering")
    }
}

/// Runs a command in Chromium. One `run` can't measure goes on to `render` even where
/// `may_need_renderer` doesn't list it: taken as the answer, the edit would be lost without a word.
#[cfg(any(feature = "serve", feature = "desktop"))]
async fn in_chromium(entry: &str, args: &Value, size: [u16; 2], capture: Option<&str>) -> Result<Outcome, Unrendered> {
    let answer = |entry| async move {
        let output = crate::headless::render_canvas(AGENT, entry, args, size, capture).await?;
        serde_json::from_str::<Outcome>(&output).map_err(|e| Unrendered::Refused(e.to_string()))
    };
    let output = answer(entry).await?;
    if output.measure { answer("render").await } else { Ok(output) }
}

/// A batch counts only when every edit went through.
fn whole(command: &Cmd, outcome: Outcome) -> Result<Outcome> {
    match (command, &outcome.failed) {
        (Cmd::Batch(batch), Some(failed)) => {
            let edit = batch.edits.get(failed.edit).context("Canvas batch lost its place")?;
            Err(batch_error(failed.edit, edit, &failed.message))
        }
        _ => Ok(outcome),
    }
}

/// Only QuickJS is given a YAML parser, so the file is read there against an empty document.
#[cfg(any(feature = "serve", feature = "desktop"))]
async fn read_tokens(command: &Cmd, file: String) -> Result<String> {
    let command = command.clone();
    let read = tokio::task::spawn_blocking(move || {
        evaluate(r#"{"version":1,"elements":[]}"#, &command, &file)
    })
    .await??;
    // Passed on as text, since a parsed `Value` would sort each token's keys.
    read.content.context("No supported tokens found.")
}

/// The document no longer fits QuickJS's memory or time limit.
#[derive(Debug)]
struct Outgrown;

impl std::fmt::Display for Outgrown {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("This canvas is too large for the built-in JavaScript engine.")
    }
}

impl std::error::Error for Outgrown {}

/// From here Chromium costs a canvas of images some 10 ms an edit and saves one of vectors most of
/// a second. Below it, starting Chromium would outweigh the gain. Measured in #163.
const CHROMIUM_FROM: usize = 1 << 20;

/// QuickJS keeps a document it can still manage while Chromium is missing or will not start, and
/// gets the first try at one too big to send there, since it can often still read it.
async fn prefers_chromium(raw: &str, input: &str) -> bool {
    #[cfg(any(feature = "serve", feature = "desktop"))]
    return raw.len() >= CHROMIUM_FROM
        && crate::headless::fits_canvas_renderer(&[raw, input])
        && crate::headless::canvas_renderer_starts().await;
    #[cfg(not(any(feature = "serve", feature = "desktop")))]
    {
        let _ = (raw, input);
        false
    }
}

/// Sucrase recurses once per JSX and expression nesting level, and each JS call costs QuickJS
/// kilobytes of native stack, so a modest React layer overflowed a pool thread's default.
const EVAL_STACK: usize = 64 << 20;

/// `evaluate` off the async threads, handing back what it was given.
async fn in_quickjs(entry: &'static str, raw: String, command: &Cmd, input: String) -> Result<(String, String, Result<Outcome>)> {
    let command = command.clone();
    Ok(tokio::task::spawn_blocking(move || {
        let output = serde_json::to_string(&command).map_err(Into::into).and_then(|command| call_agent(entry, &[&raw, &command, &input], 256 << 20, Duration::from_secs(10)));
        (raw, input, output)
    })
    .await?)
}

/// Run the same document validator, layer defaults and token resolver as the editor.
fn evaluate(raw: &str, command: &Cmd, input: &str) -> Result<Outcome> {
    call_agent("run", &[raw, &serde_json::to_string(command)?, input], 256 << 20, Duration::from_secs(10))
}

fn call_agent(entry: &str, args: &[&str], memory: usize, time: Duration) -> Result<Outcome> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("canvas-quickjs".into())
            .stack_size(EVAL_STACK)
            .spawn_scoped(scope, || call_agent_here(entry, args, memory, time))?
            .join()
            .map_err(|_| anyhow!("Canvas command crashed"))?
    })
}

fn call_agent_here(entry: &str, args: &[&str], memory: usize, time: Duration) -> Result<Outcome> {
    let runtime = rquickjs::Runtime::new()?;
    runtime.set_memory_limit(memory);
    // Headroom below the thread's real stack, so QuickJS reports the overflow before the OS does.
    runtime.set_max_stack_size(EVAL_STACK - (8 << 20));
    let deadline = Instant::now() + time;
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let context = rquickjs::Context::full(&runtime)?;
    let output = context.with(|ctx| {
        let run = || -> rquickjs::Result<String> {
            let crypto = rquickjs::Object::new(ctx.clone())?;
            crypto.set(
                "randomUUID",
                Function::new(ctx.clone(), || uuid::Uuid::new_v4().to_string())?,
            )?;
            ctx.globals().set("crypto", crypto)?;
            ctx.globals().set(
                "parseCanvasYaml",
                Function::new(ctx.clone(), |source: String| {
                    serde_yaml_ng::from_str::<Value>(&source)
                        .map(|v| v.to_string())
                        .map_err(|e| {
                            rquickjs::Error::new_from_js_message("YAML", "tokens", e.to_string())
                        })
                })?,
            )?;
            ctx.eval::<(), _>(AGENT.as_bytes())?;
            ctx.globals()
                .get::<_, rquickjs::Object>("CanvasAgent")?
                .get::<_, Function>(entry)?
                .call((rquickjs::function::Rest(args.to_vec()),))
        };
        run().catch(&ctx).map_err(|e| match &e {
            // Out of memory reaches here as null when not even its error object could be allocated.
            CaughtError::Value(v) if v.is_null() => Outgrown.into(),
            CaughtError::Error(rquickjs::Error::Allocation) => Outgrown.into(),
            CaughtError::Exception(e)
                // A long embedded file fails as "out of memory in regexp execution".
                if e.message().is_some_and(|m| m.starts_with("out of memory") || m == "interrupted") =>
            {
                Outgrown.into()
            }
            _ => anyhow!("{e}"),
        })
    })?;
    Ok(serde_json::from_str(&output)?)
}

async fn asset(project: String, path: &str) -> Result<PathBuf> {
    // Canonical like `resolved`, or a project path without Windows' `\\?\` never prefixes it.
    let root = tokio::fs::canonicalize(library::document_root(project).await?).await?;
    let resolved = tokio::fs::canonicalize(root.join(path)).await?;
    ensure!(
        resolved.starts_with(&root) && resolved.is_file(),
        "Choose a file in the attached project"
    );
    Ok(resolved)
}

#[path = "canvas_figma.rs"]
mod figma;

async fn source(req: &CanvasRequest) -> Result<String> {
    #[cfg(any(feature = "desktop", feature = "serve"))]
    if needs_renderer(&req.command) {
        crate::headless::prepare_canvas_renderer()
            .await
            .map_err(anyhow::Error::msg)?;
    }
    let Cmd::Batch(batch) = &req.command else {
        return input_for(req, &req.command, usize::MAX).await;
    };
    ensure!(!batch.edits.is_empty(), "Write at least one edit, one per line.");
    let mut inputs = Vec::new();
    let mut room = BATCH_FILES;
    for (index, edit) in batch.edits.iter().enumerate() {
        let input = if edit.command.fits_batch() {
            input_for(req, &edit.command, room).await
        } else {
            Err(anyhow!("A batch takes page, layer, effect, token and import-svg edits."))
        };
        let input = input.map_err(|why| batch_error(index, edit, why))?;
        room = room.saturating_sub(input.len());
        inputs.push(input);
    }
    Ok(serde_json::to_string(&inputs)?)
}

/// How much a batch's files may come to once encoded. Chromium takes no more in one message, and
/// reading on would hold every file in memory only to refuse them.
#[cfg(any(feature = "desktop", feature = "serve"))]
const BATCH_FILES: usize = crate::headless::MAX_ARGS;
#[cfg(not(any(feature = "desktop", feature = "serve")))]
const BATCH_FILES: usize = 100 << 20;

/// Read off the file's size, so one that does not fit is never read. Base64 makes four bytes of three.
fn fits_room(path: &std::path::Path, room: usize) -> Result<()> {
    let encoded = path.metadata()?.len().div_ceil(3).saturating_mul(4);
    ensure!(
        encoded <= room as u64,
        "With this file, the batch's files are too large together. Split them into batches of at most {} MB of files.",
        BATCH_FILES / 4 * 3 / 1_000_000
    );
    Ok(())
}

/// What one command needs from outside the document: a project file, a Figma frame or an author.
/// `room` is how many encoded bytes a file may take.
async fn input_for(req: &CanvasRequest, command: &Cmd, room: usize) -> Result<String> {
    match command {
        Cmd::Layer(LayerAction::Code { code: Some(text), .. } | LayerAction::Css { css: Some(text), .. })
            if text.contains(OMITTED_FROM_CODE) =>
        {
            anyhow::bail!("This source came from a read with --no-images, so its embedded files are missing. Run layer info without it, and edit that.")
        }
        Cmd::Comment(_) => Ok(req.session_id.clone().unwrap_or_else(|| "user".into())),
        Cmd::ImportFigma { url, .. } => figma::source(url).await,
        Cmd::Token(TokenAction::Import {
            path,
            source_project,
        }) => {
            let path = asset(
                source_project.as_ref().unwrap_or(&req.project).clone(),
                path,
            )
            .await?;
            fits_room(&path, room)?;
            ensure!(
                path.metadata()?.len() <= 4 << 20,
                "Token file exceeds 4 MiB"
            );
            Ok(tokio::fs::read_to_string(path).await?)
        }
        Cmd::Layer(LayerAction::Media { path, .. }) => {
            let path = asset(req.project.clone(), path).await?;
            fits_room(&path, room)?;
            ensure!(
                path.metadata()?.len() <= 192 << 20,
                "Media exceeds the canvas document limit"
            );
            Ok(STANDARD.encode(tokio::fs::read(path).await?))
        }
        Cmd::Effect(EffectAction::Image { path, .. }) => {
            let path = asset(req.project.clone(), path).await?;
            let mime = crate::attachments::image_mime(&path)
                .context("Choose a PNG, JPEG, GIF or WebP image")?;
            fits_room(&path, room)?;
            ensure!(
                path.metadata()?.len() <= crate::attachments::MAX_IMAGE_BYTES,
                "Image exceeds 5 MiB"
            );
            Ok(format!(
                "data:{mime};base64,{}",
                STANDARD.encode(tokio::fs::read(path).await?)
            ))
        }
        _ => Ok(String::new()),
    }
}

fn name(req: &CanvasRequest) -> Result<String> {
    req.canvas
        .clone()
        .context("Specify the canvas with --canvas NAME")
}

fn changed(sink: &Sink, req: &CanvasRequest) -> Result<()> {
    sink.emit("canvas_changed", req)
}

/// The draft a commit saves, and whether its agent asked. A stop refuses the agent, never the reader's Keep.
#[derive(Clone, Copy)]
struct Saving<'a> {
    slot: &'a Arc<PreviewSlot>,
    by_agent: bool,
}

/// Save an edit and its undo step, returning the lock for a caller with more to do before the next move.
/// The step is worked out before `HISTORY` is taken, since that can be slow and every canvas shares it.
/// Saving and recording then share one hold of it, so steps are kept in the order their files were saved.
/// A draft being saved must still be the canvas's own by then, and its agent not stopped.
async fn commit(
    key: &CanvasKey,
    raw: String,
    content: String,
    draft: Option<Saving<'_>>,
) -> Result<MutexGuard<'static, history::Histories>> {
    let (step, raw, content) = tokio::task::spawn_blocking(move || {
        (history::Step::new(&raw, &content), raw, content)
    })
    .await?;
    let mut history = HISTORY.lock().await;
    if let Some(Saving { slot, by_agent }) = draft {
        if by_agent {
            refuse_stopped(key, &slot.owner)?;
        }
        ensure!(holds(key, slot).await, "Canvas preview ended. Read it again.");
    }
    let noting = match draft {
        Some(Saving { slot, .. }) => noting(Some(slot.clone()), true),
        None => noting(DRAFTS.lock().await.get(key).cloned(), false),
    };
    library::save(key.0.clone(), key.1.clone(), key.2.clone(), raw, content, false, noting).await?;
    history.record(key, step);
    Ok(history)
}

/// Tell the draft on a canvas of a save of it, so that it still knows the canvas wherever a kill lands.
/// Keep fails where that cannot be written, or the draft could come back. An edit is saved regardless.
fn noting(slot: Option<Arc<PreviewSlot>>, keep: bool) -> impl FnOnce(&Path, &str) -> Result<()> + Send + 'static {
    move |file, content| {
        let Some(slot) = slot.filter(|slot| slot.held().is_some()) else {
            ensure!(!keep, "Canvas preview ended. Read it again.");
            return Ok(());
        };
        let revision = revision(content);
        match slot.renote(|note| note.saving(file, &revision, keep)) {
            Ok(noted) => ensure!(noted || !keep, "Canvas preview ended. Read it again."),
            Err(err) if keep => return Err(err),
            Err(err) => eprintln!("[note canvas save] {err:#}"),
        }
        Ok(())
    }
}

/// The editor must finish its debounced save before the agent reads the file.
async fn flush_editor(req: &CanvasRequest) -> Result<()> {
    #[cfg(any(feature = "desktop", feature = "serve"))]
    if let Some(canvas) = &req.canvas {
        let args = json!({"project": req.project, "folder": req.folder, "canvas": canvas, "command": {"group": "flush"}});
        let reply = tokio::time::timeout(
            Duration::from_secs(3),
            crate::serve::host_call("canvas_view", args),
        )
        .await
        .context("Timed out waiting for the open canvas to save. Try again.")?;
        if let Some(reply) = reply {
            let receipt = reply.map_err(|err| {
                anyhow!(
                    "Could not flush the open canvas: {}",
                    err.as_str().unwrap_or("Canvas window request failed")
                )
            })?;
            check_flush_receipt(&receipt)?;
        }
    }
    Ok(())
}

#[cfg(any(feature = "desktop", feature = "serve"))]
fn check_flush_receipt(receipt: &Value) -> Result<()> {
    if receipt["open"].as_bool() == Some(true) {
        ensure!(
            receipt["conflict"].as_bool() != Some(true),
            "Resolve the canvas save conflict in the editor and try again."
        );
        if let Some(error) = receipt["error"].as_str() {
            anyhow::bail!("Could not flush the open canvas: {error}");
        }
    }
    match (receipt["open"].as_bool(), receipt["status"].as_str()) {
        (Some(false), _) | (Some(true), Some("saved" | "clean")) => Ok(()),
        _ => anyhow::bail!("The canvas editor did not confirm its changes were saved."),
    }
}

async fn document(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    flush_editor(&req).await?;
    let key = (req.project.clone(), req.folder.clone(), name(&req)?);
    let input = source(&req).await?;
    let _writer = lock_document(&key).await;
    let raw = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
    let current = revision(&raw);
    ensure!(
        req.revision.as_ref().is_none_or(|r| r == &current),
        "Canvas revision changed. Read it again."
    );
    let redo = matches!(req.command, Cmd::Redo);
    if redo || matches!(req.command, Cmd::Undo) {
        let mut history = HISTORY.lock().await;
        let content = history.preview(&key, &raw, redo)?;
        let revision = revision(&content);
        let noting = noting(DRAFTS.lock().await.get(&key).cloned(), false);
        library::save(key.0.clone(), key.1.clone(), key.2.clone(), raw, content, false, noting).await?;
        history.advance(&key, redo);
        changed(sink, &req)?;
        return Ok(json!({"revision": revision}));
    }

    let (raw, result) = execute(raw, &req, input).await?;
    let mut next = current;
    if let Some(content) = result.content.filter(|content| content != &raw) {
        next = revision(&content);
        let _history = commit(&key, raw, content, None).await?;
        sink.emit(
            "canvas_changed",
            json!({"project": key.0, "folder": key.1, "canvas": key.2}),
        )?;
    }
    Ok(with_repairs(answer(&req.command, next, result.data)?, result.repaired))
}

/// Tell the agent what was repaired in the canvas it read. An edit saves the repaired version, and
/// undoing that edit puts the damaged file back.
fn with_repairs(mut reply: Value, repaired: Option<Value>) -> Value {
    if let Some(repaired) = repaired {
        reply["repaired"] = repaired;
    }
    reply
}

fn leaves_out_media(command: &Cmd) -> bool {
    matches!(
        command,
        Cmd::Read(ReadOptions { no_images: true, .. })
            | Cmd::Layer(LayerAction::Info { no_images: true, .. })
            | Cmd::Effect(EffectAction::List { no_images: true, .. })
    )
}

/// Wraps a command's answer, leaving out what a partial read asked to.
fn answer(command: &Cmd, revision: String, mut data: Value) -> Result<Value> {
    if let Cmd::Batch(batch) = command {
        for (index, edit) in batch.edits.iter().enumerate() {
            if leaves_out_media(&edit.command) {
                omit_media(&mut data["results"][index]);
            }
        }
    }
    let no_images = leaves_out_media(command);
    let mut partial = serde_json::Map::new();
    let mut data = match command {
        Cmd::Read(options) if options.is_partial() => {
            if let Some(page) = &options.page {
                partial.insert("page".into(), json!(page));
            }
            partial_document(data, options.page.as_deref())?
        }
        _ => data,
    };
    if no_images {
        partial.insert("omittedMedia".into(), json!(omit_media(&mut data)));
    }
    if partial.is_empty() {
        return Ok(json!({"revision": revision, "data": data}));
    }
    Ok(json!({"revision": revision, "partial": partial, "data": data}))
}

/// Layers go under `layers`, never `elements`: every version refuses a canvas file without
/// `elements`, so a partial read written over one cannot load with the rest gone.
fn partial_document(mut doc: Value, page: Option<&str>) -> Result<Value> {
    let mut layers = doc["elements"].take();
    let Some(page) = page else {
        let mut read = json!({"pages": doc["pages"].take(), "layers": layers, "tokens": doc["tokens"].take()});
        if doc["dividers"].is_array() {
            read["dividers"] = doc["dividers"].take();
        }
        return Ok(read);
    };
    let found = doc["pages"]
        .as_array_mut()
        .and_then(|pages| pages.iter_mut().find(|p| p["id"] == page))
        .with_context(|| format!("No page {page} in this canvas. Run page list for page IDs."))?
        .take();
    if let Some(layers) = layers.as_array_mut() {
        layers.retain(|l| l["page"] == page);
    }
    Ok(json!({"page": found, "layers": layers, "tokens": doc["tokens"].take()}))
}

/// Ends every note left in React source, so `source` can refuse it on the way back.
const OMITTED_FROM_CODE: &str = ": this code is incomplete]";

/// Replaces embedded media with its type and size, and counts what it replaced. By key, since a
/// layer's text may hold a data URL as words.
fn omit_media(value: &mut Value) -> usize {
    match value {
        Value::Array(items) => items.iter_mut().map(omit_media).sum(),
        Value::Object(fields) => fields
            .iter_mut()
            .map(|(key, value)| match (key.as_str(), value) {
                ("image" | "video" | "poster", Value::String(url)) => match data_url(url, 0) {
                    Some(media) => {
                        *url = format!("omitted {}, {} KB", media.kind, media.kilobytes);
                        1
                    }
                    None => 0,
                },
                ("code" | "css", Value::String(source)) => omit_media_in_code(source),
                (_, value) => omit_media(value),
            })
            .sum(),
        _ => 0,
    }
}

fn omit_media_in_code(source: &mut String) -> usize {
    let (mut kept, mut copied, mut from, mut omitted) = (String::new(), 0, 0, 0);
    while let Some(found) = source[from..].find("data:") {
        let start = from + found;
        let Some(media) = data_url(source, start) else {
            from = start + "data:".len();
            continue;
        };
        kept.push_str(&source[copied..start]);
        kept.push_str(&format!("[omitted {}, {} KB{OMITTED_FROM_CODE}", media.kind, media.kilobytes));
        (copied, from) = (media.end, media.end);
        omitted += 1;
    }
    if omitted > 0 {
        kept.push_str(&source[copied..]);
        *source = kept;
    }
    omitted
}

struct DataUrl {
    kind: String,
    kilobytes: usize,
    end: usize,
}

/// Reads the data URL at `start`. One without base64 may hold any character, so it needs the quote
/// or bracket that opened it to say where it ends. A payload the code computes is left alone.
fn data_url(source: &str, start: usize) -> Option<DataUrl> {
    let head = start + source[start..].starts_with("data:").then_some("data:".len())?;
    let length = source[head..].find(|c: char| !(c.is_ascii_alphanumeric() || "/+.-;=_".contains(c)))?;
    let header = &source[head..head + length];
    let body = source[head + length..].strip_prefix(',')?;
    let kind = header.split(';').next().filter(|kind| kind.contains('/'))?;
    let (payload, bytes) = if header.ends_with(";base64") {
        let end = body.find(|c: char| !(c.is_ascii_alphanumeric() || "+/=_-%".contains(c))).unwrap_or(body.len());
        (&body[..end], end / 4 * 3)
    } else {
        ["image/", "video/", "audio/", "font/"].iter().any(|family| kind.starts_with(family)).then_some(())?;
        let open = source[..start].chars().next_back().filter(|c| "\"'`(".contains(*c))?;
        let close = if open == '(' { ')' } else { open };
        let escapes = |text: &str| text.len() - text.trim_end_matches('\\').len();
        let escaped = escapes(&source[..start - 1]) % 2 == 1;
        let end = body.match_indices(close).map(|(at, _)| at).find(|at| (escapes(&body[..*at]) % 2 == 1) == escaped)?;
        let payload = if escaped { &body[..end - 1] } else { &body[..end] };
        (payload, payload.len())
    };
    if payload.is_empty() || payload.contains("${") {
        return None;
    }
    Some(DataUrl { kind: kind.into(), kilobytes: bytes.div_ceil(1024), end: head + length + 1 + payload.len() })
}

/// Embedded files are most of a big canvas and never merge, so each is swapped for its hash and put
/// back after. Three copies of a canvas of images would otherwise be past what the engine takes.
struct Embedded(HashMap<String, String>);

impl Embedded {
    const FROM: usize = 1024;

    /// Calls `each` with every base64 payload and copies the rest across.
    fn replace(source: &str, mut each: impl FnMut(&str, &mut String)) -> String {
        const MARK: &str = ";base64,";
        let (mut out, mut copied) = (String::new(), 0);
        while let Some(found) = source[copied..].find(MARK) {
            let start = copied + found + MARK.len();
            let payload = |c: char| c.is_ascii_alphanumeric() || "+/=".contains(c);
            let end = source[start..].find(|c| !payload(c)).map_or(source.len(), |at| start + at);
            out.push_str(&source[copied..start]);
            each(&source[start..end], &mut out);
            copied = end;
        }
        out.push_str(&source[copied..]);
        out
    }

    fn take(&mut self, source: &str) -> String {
        Self::replace(source, |payload, out| {
            if payload.len() < Self::FROM {
                return out.push_str(payload);
            }
            let hash = revision(payload);
            out.push_str(&hash);
            self.0.entry(hash).or_insert_with(|| payload.to_owned());
        })
    }

    fn restore(&self, source: &str) -> String {
        Self::replace(source, |payload, out| out.push_str(self.0.get(payload).map_or(payload, String::as_str)))
    }
}

/// Why a draft could not be put onto its canvas this time, where nothing says it never can. Whoever
/// meets it must leave the draft be.
#[derive(Debug)]
struct MergeLater(String);

impl std::fmt::Display for MergeLater {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for MergeLater {}

/// Says what a merge that can never work means here, and passes on one that may work later.
fn unmergeable(error: anyhow::Error, meaning: &'static str) -> anyhow::Error {
    if error.is::<MergeLater>() { error } else { error.context(meaning) }
}

/// Put what a draft changed onto the canvas that was saved under it. The rules live in
/// `draftMerge.ts`, which the editor follows too, so the board shows what this will save.
async fn merge_draft(base: String, draft: String, saved: String) -> Result<String> {
    let (embedded, docs, joined) = tokio::task::spawn_blocking(move || {
        let known = joining::was_written(&revision(&draft));
        let mut embedded = Embedded(HashMap::new());
        let docs = [base, draft, saved].map(|doc| embedded.take(&doc));
        let joined = if known { join_changes(&docs) } else { None };
        (embedded, docs, joined)
    })
    .await?;
    let merged = match joined {
        Some(merged) => merged,
        None => join(docs).await?,
    };
    Ok(tokio::task::spawn_blocking(move || {
        let text = embedded.restore(&merged.text);
        if merged.written {
            joining::wrote(revision(&text));
        }
        text
    })
    .await?)
}

struct Joined {
    text: String,
    /// Whether the engine wrote every layer of it from sound canvases, for the next join to copy.
    written: bool,
}

/// The join of what changed alone, or nothing where only the whole canvases can tell. An error is
/// left to the whole join too, which finds it again or finds that there is none.
fn join_changes(docs: &[String; 3]) -> Option<Joined> {
    let cut = joining::cut(docs.each_ref().map(String::as_str))?;
    let output = run_join(&cut.parts).ok()?;
    let text = cut.whole(&output.content.filter(|_| output.data == true)?)?;
    let written = text != docs[2];
    Some(Joined { text, written })
}

/// Joining canvases smaller than this takes about 0.1 s, too little to work around.
const LARGE_JOIN: usize = 1 << 20;
/// Enough for the largest canvases Chromium could take, where a join ran before #242, with no two
/// layers alike. Chromium itself took more. A static so that a test can lower it.
static JOIN_MEMORY: AtomicUsize = AtomicUsize::new(1 << 30);
const JOIN_TIME: Duration = Duration::from_secs(30);

/// Always in QuickJS, so a frozen Chromium cannot hold it up.
/// Large joins take turns, since memory grows with them. Blocks, so call it off the async threads.
fn run_join(docs: &[String; 3]) -> Result<Outcome> {
    static LARGE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _turn = docs.iter().any(|doc| doc.len() >= LARGE_JOIN).then(|| LARGE.lock());
    let [base, draft, saved] = docs;
    call_agent("merge", &[base, draft, saved], JOIN_MEMORY.load(Ordering::Relaxed), JOIN_TIME)
}

/// The join of the whole canvases.
async fn join(docs: [String; 3]) -> Result<Joined> {
    let output = tokio::task::spawn_blocking(move || {
        let output = run_join(&docs)?;
        let text = output.content.context("The merge returned no canvas")?;
        let written = output.data == true && text != docs[2];
        anyhow::Ok(Joined { text, written })
    })
    .await?;
    output.map_err(|error| match error.is::<Outgrown>() {
        true => MergeLater("This canvas is too large to merge with its draft right now. Nothing was saved, so you can try again.".into()).into(),
        false => error,
    })
}

/// A draft read for one use. What a slot holds between uses is `Held`.
struct Draft {
    content: String,
    /// How `content` came about, for an editor that holds an earlier version.
    steps: steps::Steps,
    /// False where it could not be put onto the saved canvas, and so came without its content.
    fits: bool,
    /// Set once the owner has stopped working: the reader can keep or discard the draft. Names what it
    /// holds, so an answer to a draft the agent has since continued is refused.
    waiting: Option<String>,
}

/// All a draft costs while nobody reads it: its canvas and its content are on disk.
#[derive(Clone)]
struct Held {
    note: drafts::Note,
    /// Up to `note.content`, in memory alone: after a restart an editor is sent what changed since the canvas.
    steps: steps::Steps,
    waiting: bool,
}

impl Held {
    fn waiting(&self) -> Option<String> {
        self.waiting.then(|| self.note.token.clone())
    }

    fn changes_nothing(&self) -> bool {
        self.note.base.revision == self.note.content.revision
    }
}

const DRAFTS_DIR: &str = "canvas-drafts";
const DRAFT_STALE: &str = "Canvas changed during preview, and the two could not be merged. Cancel the preview and read it again.";
const DRAFT_STOPPED: &str = "The user stopped this draft. They choose on the board whether to keep it. Do not draft on this canvas again in this turn; finish your turn and say what the draft held.";

/// Drafts a reader stopped, by owner, until that owner has stopped working on it. Apart from
/// `DRAFTS`, since the agent must still be refused once the reader has kept or discarded what it
/// drafted.
static STOPPED: LazyLock<std::sync::Mutex<HashMap<(CanvasKey, String), Stop>>> = LazyLock::new(Default::default);

/// When a stop ends, unless its owner is known to be done before that.
#[derive(Clone, Copy, PartialEq)]
enum Stop {
    /// With the owner's work, which this server runs.
    WithWork,
    /// For an owner another server speaks for. Late, since that server may be cut off meanwhile.
    Vouched(Instant),
    /// For one nobody speaks for. Counted from the stop alone, or a retry would keep it alive.
    Timed(Instant),
}

impl Stop {
    fn holds(&self) -> bool {
        match self {
            Stop::WithWork => true,
            Stop::Vouched(until) | Stop::Timed(until) => *until > Instant::now(),
        }
    }
}

/// Take stops along when their canvases move, or lift them where the name is given up. Taken out
/// before any goes back in, as for drafts.
fn move_stops(to: impl Fn(&CanvasKey) -> Option<Option<CanvasKey>>) {
    let mut stops = STOPPED.lock().unwrap();
    let leaving: Vec<_> = stops.extract_if(|(key, _), _| to(key).is_some()).collect();
    stops.extend(leaving.into_iter().filter_map(|((key, owner), stop)| Some(((to(&key)??, owner), stop))));
}

fn stopped(key: &CanvasKey, owner: &str) -> bool {
    STOPPED.lock().unwrap().get(&(key.clone(), owner.to_owned())).is_some_and(Stop::holds)
}

fn refuse_stopped(key: &CanvasKey, owner: &str) -> Result<()> {
    let stop = STOPPED.lock().unwrap().get(&(key.clone(), owner.to_owned())).copied();
    match stop.filter(Stop::holds) {
        None => Ok(()),
        // It may come from a terminal, which has no turn to finish.
        Some(Stop::Timed(until)) => Err(anyhow!(
            "The user stopped this draft. They choose on the board whether to keep it. This session can draft on this canvas again in {} seconds. If you are an agent, do not wait for that: finish your turn and say what the draft held.",
            until.saturating_duration_since(Instant::now()).as_secs() + 1
        )),
        Some(_) => Err(anyhow!(DRAFT_STOPPED)),
    }
}

struct PreviewSlot {
    owner: String,
    sink: Sink,
    writer: Mutex<()>,
    files: drafts::Files,
    draft: watch::Sender<Option<Arc<Held>>>,
}

fn is_same(a: &Option<Arc<Held>>, b: &Option<Arc<Held>>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => Arc::ptr_eq(a, b),
        (None, None) => true,
        _ => false,
    }
}

impl PreviewSlot {
    fn new(owner: String, sink: Sink, files: drafts::Files) -> Self {
        PreviewSlot { owner, sink, writer: Mutex::new(()), files, draft: watch::Sender::new(None) }
    }

    fn held(&self) -> Option<Arc<Held>> {
        self.draft.borrow().clone()
    }

    fn waiting(&self) -> Option<String> {
        self.held().and_then(|held| held.waiting())
    }

    /// Replace `was` on disk and in memory as one step, or answer false where the slot holds
    /// something else by now. Never awaits, so a command dropped half way cannot leave the two apart.
    fn swap(&self, was: &Option<Arc<Held>>, next: Option<Held>) -> Result<bool> {
        let mut written = Ok(());
        let next = next.map(Arc::new);
        let swapped = self.draft.send_if_modified(|held| {
            if !is_same(held, was) {
                return false;
            }
            written = match &next {
                Some(next) => self.files.write_note(&next.note),
                None => self.files.remove_note(),
            };
            if written.is_ok() {
                held.clone_from(&next);
            }
            written.is_ok()
        });
        written?;
        if swapped {
            let kept = |text: &drafts::Text| next.as_ref().is_some_and(|next| [&next.note.base, &next.note.content].contains(&text));
            for text in was.iter().flat_map(|was| [&was.note.base, &was.note.content]).filter(|text| !kept(text)) {
                self.files.remove_text(text);
            }
        }
        Ok(swapped)
    }

    /// Change the note of whatever the slot holds. False where it holds nothing.
    fn renote(&self, change: impl Fn(&mut drafts::Note)) -> Result<bool> {
        loop {
            let was = self.held();
            let Some(mut next) = was.as_deref().cloned() else { return Ok(false) };
            change(&mut next.note);
            if self.swap(&was, Some(next))? {
                return Ok(true);
            }
        }
    }

    /// Let go of the draft, on disk too. Answers whether there was one.
    fn end(&self) -> Result<bool> {
        loop {
            let was = self.held();
            if was.is_none() || self.swap(&was, None)? {
                return Ok(was.is_some());
            }
        }
    }

    /// Hold `content`, drafted on `saved`. Stored first, so a server that dies from here on still has it.
    async fn store(self: &Arc<Self>, key: &CanvasKey, saved: String, content: String) -> Result<()> {
        let files = self.files.clone();
        let (text, content) = tokio::task::spawn_blocking(move || files.write_text(&content).map(|stored| (Arc::<str>::from(content), stored))).await??;
        let saved: Arc<str> = saved.into();
        let stored = async {
            loop {
                let was = self.held();
                let (files, saved, text) = (self.files.clone(), saved.clone(), text.clone());
                let (held, to) = (was.clone(), content.revision.clone());
                let (base, written, steps) = tokio::task::spawn_blocking(move || {
                    let (base, written) = match &held {
                        Some(held) if held.note.base.revision == revision(&saved) => (held.note.base.clone(), false),
                        _ => (files.write_text(&saved)?, true),
                    };
                    let steps = match &held {
                        None => steps::Steps::at(base.revision.clone()).then(&saved, &text, to),
                        Some(held) => match files.read_text(&held.note.content) {
                            Ok(last) => held.steps.then(&last, &text, to),
                            // Without the version before, nobody can be told what changed since it.
                            Err(_) => steps::Steps::at(to),
                        },
                    };
                    anyhow::Ok((base, written, steps))
                })
                .await??;
                let mut note = drafts::Note::new(key, &self.owner, base.clone(), content.clone());
                if let Some(was) = &was {
                    note.follow(&was.note);
                }
                let swapped = async {
                    let slots = DRAFTS.lock().await;
                    refuse_stopped(key, &self.owner)?;
                    ensure!(slots.get(key).is_some_and(|slot| Arc::ptr_eq(slot, self)), "Canvas preview ended. Read it again.");
                    self.swap(&was, Some(Held { note, steps, waiting: false }))
                }
                .await;
                if written && !matches!(swapped, Ok(true)) {
                    self.files.remove_text(&base);
                }
                // A merge can replace the draft in between, and takes the old base with it.
                if swapped? {
                    return anyhow::Ok(());
                }
            }
        }
        .await;
        if stored.is_err() {
            self.files.remove_text(&content);
        }
        stored
    }

    /// The draft as it stands on `saved`, merged onto it first where the file has moved on.
    /// Read without the writer's lock, which an agent's command can hold for seconds. So the merge
    /// replaces only the draft it was made from, and a newer one is merged by its own next reader.
    async fn draft_on(&self, saved: &str) -> Result<Option<Draft>> {
        loop {
            let held = self.held();
            let Some(was) = &held else { return Ok(None) };
            // Boxed to keep the renderer's future out of every command that reads a draft.
            let put = Box::pin(self.put_on(&held, was, saved)).await;
            // Replaced while it was read, which took its files too.
            if put.is_err() && !is_same(&held, &self.held()) {
                continue;
            }
            let (content, steps) = put?;
            return Ok(Some(Draft { content, steps, fits: true, waiting: was.waiting() }));
        }
    }

    async fn put_on(&self, held: &Option<Arc<Held>>, was: &Arc<Held>, saved: &str) -> Result<(String, steps::Steps)> {
        let (files, note, saved) = (self.files.clone(), was.note.clone(), saved.to_owned());
        let (base, content, saved) = tokio::task::spawn_blocking(move || {
            let moved_on = moved_on(&note, &saved);
            let base = if moved_on { Some(files.read_text(&note.base)?) } else { None };
            anyhow::Ok((base, files.read_text(&note.content)?, saved))
        })
        .await?
        // A disk that fails now may answer later, so nobody may take the draft for one past merging.
        .map_err(|err| MergeLater(format!("{err:#}")))?;
        let Some(base) = base else { return Ok((content, was.steps.clone())) };
        let merged = merge_draft(base, content.clone(), saved.clone()).await?;
        let steps = was.steps.clone();
        let (merged, steps) = tokio::task::spawn_blocking(move || {
            let steps = steps.then(&content, &merged, revision(&merged));
            (merged, steps)
        })
        .await?;
        // One being kept is on its way out, and must still name the canvas it was made on.
        if was.note.keeping {
            return Ok((merged, steps));
        }
        let files = self.files.clone();
        let (texts, merged) = tokio::task::spawn_blocking(move || {
            let texts = files.write_text(&saved).and_then(|base| Ok((base, files.write_text(&merged)?)));
            (texts, merged)
        })
        .await?;
        let stored = texts.and_then(|(base, content)| {
            let mut next = Held::clone(was);
            (next.note.base, next.note.content) = (base.clone(), content.clone());
            next.steps = steps.clone();
            next.note.look();
            let swapped = self.swap(held, Some(next));
            if !matches!(swapped, Ok(true)) {
                self.files.remove_text(&base);
                self.files.remove_text(&content);
            }
            swapped
        });
        // The older pair still merges to the same draft, so the reader need not hear of this.
        if let Err(err) = stored {
            eprintln!("[store merged canvas draft] {err:#}");
        }
        Ok((merged, steps))
    }
}

/// Whether the canvas is no longer the one the draft was last put onto.
fn moved_on(note: &drafts::Note, saved: &str) -> bool {
    saved.len() as u64 != note.base.bytes || revision(saved) != note.base.revision
}

static DRAFTS: LazyLock<Mutex<HashMap<CanvasKey, Arc<PreviewSlot>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// By identity, since a waiting draft may have moved with its canvas.
async fn remove_slot(slot: &Arc<PreviewSlot>) {
    DRAFTS.lock().await.retain(|_, current| !Arc::ptr_eq(current, slot));
}

fn preview_changed(key: &CanvasKey, sink: &Sink) -> Result<()> {
    sink.emit(
        "canvas_preview_changed",
        json!({"project": key.0, "folder": key.1, "canvas": key.2}),
    )
}

/// Render the editor snapshot so pending edits are included without saving the canvas.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn render_selection(
    content: String, gzip: bool, layer: String, format: String,
    viewport: [u16; 2], board_size: [u16; 2], board_font: String,
) -> Result<String> {
    ensure!(matches!(format.as_str(), "png" | "pdf"), "Choose PNG or PDF");
    let request = CanvasRequest {
        session_id: None, project: String::new(), folder: String::new(), canvas: None,
        revision: None, viewport: Some(viewport), board_size: Some(board_size), board_font: Some(board_font),
        command: Cmd::Export { layers: vec![layer], page: None, format, scale: 1.0, out: String::new() },
    };
    let raw = if gzip {
        tokio::task::spawn_blocking(move || library::decode_gzip(&content)).await??
    } else {
        content
    };
    let input = source(&request).await?;
    let (_, mut result) = execute(raw, &request, input).await?;
    serde_json::from_value(result.data["bytes"].take()).context("Missing canvas export")
}

/// Return a matching saved revision and preview together, including on reconnect.
/// A preview comes with `owner`, the session drafting it, so the editor can name the agent.
/// `known` is the revision the editor already holds: a file still at it is not sent again.
/// `known_draft` is the version of the draft it holds, or `known` with none: it is sent what changed since.
/// `join_later` is from an editor with nothing on screen yet: where a large canvas must first be joined with
/// its draft, it gets the canvas at once, marked `joining`, and holds all of it until it has read again.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn editor_document(
    project: String,
    folder: String,
    name: String,
    archived: bool,
    include_preview: bool,
    include_waiting: bool,
    gzip: bool,
    known: Option<String>,
    known_draft: Option<String>,
    join_later: bool,
) -> Result<Value, crate::Fail> {
    let key = (project, folder, name);
    let mut raw = library::read(key.0.clone(), key.1.clone(), key.2.clone(), archived).await?;
    let mut unchanged = false;
    if let Some(known) = known {
        (raw, unchanged) = tokio::task::spawn_blocking(move || {
            let same = library::revision(&raw) == known;
            (raw, same)
        })
        .await
        .context("Canvas read stopped")?;
    }
    let slot = if include_preview && !archived {
        DRAFTS.lock().await.get(&key).cloned()
    } else {
        None
    };
    if let Some(slot) = slot.as_ref().filter(|_| join_later && include_waiting && raw.len() >= LARGE_JOIN) {
        if slot.held().is_some_and(|held| moved_on(&held.note, &raw)) {
            return Ok(json!({ "content": library::encode_wire(raw, gzip).await?, "owner": slot.owner, "joining": true }));
        }
    }
    encode_editor_document(raw, slot.as_deref(), include_waiting, gzip, unchanged, known_draft).await
}

/// Send a draft put onto the saved revision. A waiting one that could not be comes without its
/// content, so the reader learns of it and can discard it.
/// `merges` tells the app its reader may edit beside the draft; before #175 an edit ended it.
/// An app that did not ask for waiting drafts has no way to end one, so it gets the saved canvas.
#[cfg(any(feature = "desktop", feature = "serve"))]
async fn encode_editor_document(
    raw: String,
    slot: Option<&PreviewSlot>,
    include_waiting: bool,
    gzip: bool,
    unchanged: bool,
    known_draft: Option<String>,
) -> Result<Value, crate::Fail> {
    let draft = match slot {
        Some(slot) => {
            let draft = slot.draft_on(&raw).await.unwrap_or_else(|err| {
                eprintln!("[merge canvas draft] {err:#}");
                slot.held().map(|held| Draft { content: String::new(), steps: held.steps.clone(), fits: false, waiting: held.waiting() })
            });
            draft.map(|draft| (draft, &slot.owner))
        }
        None => None,
    };
    let shown = draft.filter(|(draft, _)| match draft.waiting {
        Some(_) => include_waiting,
        None => draft.fits,
    });
    let (content, saved) = if unchanged { (None, Some(raw)) } else { (Some(library::encode_wire(raw, gzip).await?), None) };
    let mut reply = match (content, &shown) {
        (Some(content), None) => return Ok(Value::String(content)),
        (Some(content), Some(_)) => json!({ "content": content }),
        (None, _) => json!({ "unchanged": true }),
    };
    if let Some((draft, owner)) = shown {
        reply["owner"] = json!(owner);
        if draft.fits {
            let steps = match known_draft {
                Some(held) => draft.steps.reply(held, saved.as_deref(), &draft.content, gzip).await?,
                None => None,
            };
            match steps {
                Some(steps) => reply["steps"] = steps,
                None => reply["preview"] = library::encode_wire(draft.content, gzip).await?.into(),
            }
            reply["merges"] = json!(true);
        }
        if let Some(waiting) = &draft.waiting {
            reply["waiting"] = json!(waiting);
        }
    }
    Ok(reply)
}

/// Leave an owner's unfinished drafts on the board for the reader once its turn is over.
/// Settling or deleting the session comes through here too: its work is still the reader's to judge.
/// A subagent the turn leaves behind drafts on, and its end is what comes here again.
pub(crate) async fn rest_previews(owner: &str) {
    if !drafting::outlived(owner) {
        drafting::ended(owner);
        lift_stops(owner);
        for (key, slot) in drafts_of(owner).await {
            let _writer = slot.writer.lock().await;
            rest(&key, &slot).await;
        }
    }
    drafting::stopped_work();
}

/// The same once nothing has been heard of an owner for a while, unless it is back at work.
pub(crate) async fn rest_quiet(owner: &str) {
    if drafting::drafting(owner).await {
        return;
    }
    drafting::ended(owner);
    drafting::forget_helpers(owner);
    STOPPED.lock().unwrap().retain(|(_, stopped), stop| stopped != owner || *stop != Stop::WithWork);
    for (key, slot) in drafts_of(owner).await {
        let _writer = slot.writer.lock().await;
        if !drafting::drafting(owner).await {
            rest(&key, &slot).await;
        }
    }
}

fn lift_stops(owner: &str) {
    STOPPED.lock().unwrap().retain(|(_, stopped), _| stopped != owner);
}

/// Another server says `owner` still works, so a stop made on it is not over.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) fn vouch_for_stops(owner: &str) {
    let until = Stop::Vouched(Instant::now() + drafting::VOUCHED);
    STOPPED.lock().unwrap().iter_mut().filter(|((_, stopped), stop)| stopped == owner && stop.holds()).for_each(|(_, stop)| *stop = until);
}

/// A prompt from the reader opens a turn of its own, which a stop made since the last one ended
/// was not about. One made on a subagent that still runs stays.
pub(crate) fn prompted(owner: &str) {
    if !drafting::subagents(owner) {
        lift_stops(owner);
    }
}

/// Whether `owner` has a draft here, or was stopped on one.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn holds_for(owner: &str) -> bool {
    STOPPED.lock().unwrap().iter().any(|((_, stopped), stop)| stopped == owner && stop.holds()) || !drafts_of(owner).await.is_empty()
}

async fn drafts_of(owner: &str) -> Vec<(CanvasKey, Arc<PreviewSlot>)> {
    DRAFTS
        .lock()
        .await
        .iter()
        .filter(|(_, slot)| slot.owner == owner)
        .map(|(key, slot)| (key.clone(), slot.clone()))
        .collect()
}

/// Hand a draft to the reader, or drop one that changed nothing. The caller holds its writer.
async fn rest(key: &CanvasKey, slot: &Arc<PreviewSlot>) {
    match slot.held() {
        Some(held) if held.waiting => return,
        Some(held) if !held.changes_nothing() => {
            slot.draft.send_modify(|draft| wait_for_reader(draft, true));
        }
        _ => {
            remove_slot(slot).await;
            if !end(slot) {
                return;
            }
        }
    }
    let _ = preview_changed(key, &slot.sink);
}

/// Stop an agent mid-draft for the reader. What it drafted waits for Keep or Discard, and the
/// agent is refused this canvas's drafts until it has stopped working.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn stop_draft(project: String, folder: String, name: String) -> Result<()> {
    let key = (project, folder, name);
    let slot = DRAFTS.lock().await.get(&key).cloned().context("This draft has already ended.")?;
    // Before the wait, so a command already running cannot add to the draft when it finishes.
    {
        let mut stops = STOPPED.lock().unwrap();
        stops.retain(|_, stop| stop.holds());
        stops.insert((key.clone(), slot.owner.clone()), Stop::WithWork);
    }
    let _writer = slot.writer.lock().await;
    // The canvas may have been renamed while this waited.
    let key = DRAFTS.lock().await.iter().find(|(_, held)| Arc::ptr_eq(held, &slot)).map_or(key, |(key, _)| key.clone());
    rest(&key, &slot).await;
    // Without work here to end with, it ends by the clock.
    if !drafting::at_work(&slot.owner).await {
        let stop = match drafting::vouched(&slot.owner) {
            true => Stop::Vouched(Instant::now() + drafting::VOUCHED),
            false => Stop::Timed(Instant::now() + drafting::QUIET),
        };
        STOPPED.lock().unwrap().iter_mut().filter(|((_, owner), held)| *owner == slot.owner && **held == Stop::WithWork).for_each(|(_, held)| *held = stop);
    }
    Ok(())
}

/// In memory alone, since a restart decides anew. An agent that picks its draft up again ends the
/// answers to it as it was, even where it only reads.
fn wait_for_reader(draft: &mut Option<Arc<Held>>, waiting: bool) {
    if let Some(draft) = draft {
        let held = Arc::make_mut(draft);
        held.waiting = waiting;
        if !waiting {
            held.note.token = uuid::Uuid::new_v4().to_string();
        }
    }
}

/// End a draft that is over whether or not its files can be removed.
fn end(slot: &PreviewSlot) -> bool {
    slot.end().unwrap_or_else(|err| {
        eprintln!("[remove canvas draft] {err:#}");
        slot.draft.send_replace(None).is_some()
    })
}

/// The slot `owner` drafts in. Another agent's waiting draft blocks it until the reader has
/// answered, unless the canvas has changed since and that draft can no longer be put onto it.
async fn claim(key: &CanvasKey, owner: &str, sink: &Sink) -> Result<Arc<PreviewSlot>> {
    let other = DRAFTS.lock().await.get(key).filter(|slot| slot.owner != owner).cloned();
    if let Some(slot) = other {
        ensure!(slot.waiting().is_some(), "Another agent is previewing this canvas");
        let _writer = slot.writer.lock().await;
        slot.waiting().context("Another agent is previewing this canvas")?;
        let saved = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
        ensure!(
            slot.draft_on(&saved).await.is_err_and(|err| !err.is::<MergeLater>()),
            "Another agent's unfinished draft is waiting on this canvas. Ask the user to choose Keep or Discard on the board, then try again. A board without those buttons needs a newer Carbon app: ask the user to update it. If they would rather drop the draft now, run `carbon canvas preview --session {} cancel` with the same canvas options.",
            slot.owner
        );
        slot.end()?;
        remove_slot(&slot).await;
        preview_changed(key, &slot.sink)?;
    }
    let dir = crate::store::app_subdir(DRAFTS_DIR).await?;
    let slot = DRAFTS
        .lock()
        .await
        .entry(key.clone())
        .or_insert_with(|| Arc::new(PreviewSlot::new(owner.to_owned(), sink.clone(), drafts::Files::new(dir))))
        .clone();
    ensure!(slot.owner == owner, "Another agent is previewing this canvas");
    Ok(slot)
}

async fn holds(key: &CanvasKey, slot: &Arc<PreviewSlot>) -> bool {
    DRAFTS.lock().await.get(key).is_some_and(|current| Arc::ptr_eq(current, slot))
}

/// Save a draft as one undoable change, for its agent and for the reader alike. Answers its content.
async fn save_draft(key: &CanvasKey, saving: Saving<'_>, sink: &Sink) -> Result<String> {
    let Saving { slot, by_agent } = saving;
    let mut tries = 0;
    let (_history, content) = loop {
        let saved = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
        let draft = slot.draft_on(&saved).await
            .map_err(|err| unmergeable(err, "The canvas has changed since this draft and the two can't be merged, so it can't be kept."))?
            .context("Canvas preview ended. Read it again.")?;
        match commit(key, saved, draft.content.clone(), Some(saving)).await {
            Ok(history) => break (history, draft.content),
            Err(err) => {
                if slot.held().is_some_and(|held| held.note.keeping) {
                    slot.renote(|note| note.keeping = false)?;
                }
                // The reader edits beside the draft, so their save can land between the read and this one.
                if tries == 3 || (by_agent && stopped(key, &slot.owner)) {
                    return Err(err);
                }
                tries += 1;
            }
        }
    };
    forget_older(key, slot).await;
    end(slot);
    sink.emit(
        "canvas_changed",
        json!({"project": key.0, "folder": key.1, "canvas": key.2}),
    )?;
    Ok(content)
}

/// The reader's answer to a waiting draft. `waiting` names the one they were looking at.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn settle_draft(
    project: String,
    folder: String,
    name: String,
    waiting: String,
    keep: bool,
    sink: &Sink,
) -> Result<()> {
    let key = (project, folder, name);
    let slot = DRAFTS.lock().await.get(&key).cloned().context("This draft is no longer waiting.")?;
    let _writer = slot.writer.lock().await;
    ensure!(
        slot.waiting() == Some(waiting),
        "The agent has continued this draft. Look at it again."
    );
    if keep {
        save_draft(&key, Saving { slot: &slot, by_agent: false }, sink).await?;
    } else {
        forget_older(&key, &slot).await;
        slot.end()?;
        preview_changed(&key, sink)?;
    }
    remove_slot(&slot).await;
    Ok(())
}

/// Let an answer to a draft be the answer to any older one of its canvas still on disk, which
/// would otherwise come up at the next start.
async fn forget_older(key: &CanvasKey, slot: &PreviewSlot) {
    let live = DRAFTS.lock().await.values().map(|slot| slot.files.id.clone()).collect();
    let (dir, key) = (slot.files.dir.clone(), key.clone());
    let forgotten = tokio::task::spawn_blocking(move || drafts::forget_older(&dir, &key, &live)).await;
    if let Ok(Err(err)) = forgotten {
        eprintln!("[remove older canvas drafts] {err:#}");
    }
}

/// Offer the drafts an earlier server left, waiting or cut off mid-turn, each on its own canvas.
/// Called once, before anything can draft. A disk that does not answer holds the start up for a
/// while at most, and its drafts join when they can.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn restore_drafts(sink: Sink) {
    let read = async {
        let dir = crate::store::app_subdir(DRAFTS_DIR).await?;
        tokio::task::spawn_blocking(move || drafts::left_in(&dir)).await?
    };
    let left = match read.await {
        Ok(left) => left,
        Err(err) => return eprintln!("[restore canvas drafts] {err:#}"),
    };
    let restoring = tokio::spawn(async move {
        for left in left {
            if let Err(err) = restore(left, &sink).await {
                eprintln!("[restore canvas draft] {err:#}");
            }
        }
    });
    let _ = tokio::time::timeout(Duration::from_secs(10), restoring).await;
}

#[cfg(any(feature = "desktop", feature = "serve"))]
async fn restore(left: drafts::Left, sink: &Sink) -> Result<()> {
    let (left, found) = tokio::task::spawn_blocking(move || {
        let found = left.note.as_ref().map_err(|err| anyhow!("{err:#}")).and_then(|note| drafts::find(&left.files, note));
        match &found {
            Ok(drafts::Found::Kept) => left.remove(),
            Ok(drafts::Found::At(_)) => {}
            _ => left.expire(),
        }
        (left, found)
    })
    .await?;
    let drafts::Found::At(key) = found? else { return Ok(()) };
    // No turn of this server's outlived it. An agent of another may be drafting still, which only
    // its next command or a quiet period can tell.
    let owner = left.note.as_ref().map(|note| note.owner.clone()).unwrap_or_default();
    let ours = matches!(crate::store::get_session_index_item(&owner).await, Ok(Some(_)));
    let mut drafts = DRAFTS.lock().await;
    // Newest first, and the newer one says all there is to answer.
    if drafts.contains_key(&key) {
        left.remove();
        return Ok(());
    }
    let mut note = left.note?;
    note.settle(&key);
    let slot = PreviewSlot::new(note.owner.clone(), sink.clone(), left.files);
    if let Err(err) = slot.files.write_note(&note) {
        eprintln!("[restore canvas draft] {err:#}");
    }
    let steps = steps::Steps::at(note.content.revision.clone());
    slot.draft.send_replace(Some(Arc::new(Held { note, steps, waiting: ours })));
    drafts.insert(key.clone(), Arc::new(slot));
    drop(drafts);
    if !ours {
        drafting::seen(&owner).await;
    }
    preview_changed(&key, sink)
}

/// Save what the editor sends, compressed or not.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn save_editor_document(
    project: String, folder: String, name: String, previous: String, content: String, gzip: bool, archived: bool,
) -> Result<(), crate::Fail> {
    let key = (project.clone(), folder.clone(), name.clone());
    let slot = DRAFTS.lock().await.get(&key).filter(|_| !archived).cloned();
    if gzip {
        library::save_gzip(project, folder, name, previous, content, archived, noting(slot, false)).await
    } else {
        library::save(project, folder, name, previous, content, archived, noting(slot, false)).await
    }
}

/// Take a draft along when its canvas moves, but not one an agent makes in its turn: that names the
/// old place in its next command. Without a turn the agent may be done, and this all that is left.
/// Before `move_stops`, which says where to look for a stop.
fn move_draft(
    drafts: &mut HashMap<CanvasKey, Arc<PreviewSlot>>,
    slot: Arc<PreviewSlot>,
    from: &CanvasKey,
    to: Option<CanvasKey>,
) {
    if let Some(to) = to.filter(|_| slot.waiting().is_some() || stopped(from, &slot.owner) || drafting::past_its_turn(&slot.owner)) {
        if let Err(err) = slot.renote(|note| note.place(&to)) {
            eprintln!("[move canvas draft] {err:#}");
        }
        let _ = preview_changed(&to, &slot.sink);
        drafts.insert(to, slot);
    } else {
        drop_draft(&slot, from);
    }
}

fn drop_draft(slot: &PreviewSlot, key: &CanvasKey) {
    if end(slot) {
        let _ = preview_changed(key, &slot.sink);
    }
}

/// A name Carbon could give to a canvas was free, so a draft still on it is for one that is gone.
fn drop_gone(drafts: &mut HashMap<CanvasKey, Arc<PreviewSlot>>, name: &CanvasKey) {
    if let Some(slot) = drafts.remove(name) {
        drop_draft(&slot, name);
    }
}

async fn preview(
    mut req: CanvasRequest,
    owner: &str,
    action: carbon_proto::canvas::PreviewAction,
    sink: &Sink,
) -> Result<Value> {
    use carbon_proto::canvas::PreviewAction::*;
    let key = (req.project.clone(), req.folder.clone(), name(&req)?);
    refuse_stopped(&key, owner)?;
    drafting::seen(owner).await;
    // A save takes the reader's newest edits with it, or the open board would find its file changed.
    if matches!(action, Save) || DRAFTS.lock().await.get(&key).is_none_or(|slot| slot.owner != owner) {
        flush_editor(&req).await?;
    }
    let slot = claim(&key, owner, sink).await?;
    let _writer = slot.writer.lock().await;
    refuse_stopped(&key, owner)?;
    ensure!(holds(&key, &slot).await, "Canvas preview ended. Read it again.");
    let result = async {
        if matches!(action, Cancel) {
            forget_older(&key, &slot).await;
            if slot.end()? {
                preview_changed(&key, sink)?;
            }
            return Ok(json!({"cancelled": true}));
        }

        let saved = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
        let draft = slot.draft_on(&saved).await.map_err(|err| unmergeable(err, DRAFT_STALE))?;
        let draft = draft.as_ref();
        let raw = draft.map_or(&saved, |d| &d.content);
        let current = revision(raw);
        ensure!(
            req.revision.as_ref().is_none_or(|r| r == &current),
            "Canvas revision changed. Read it again."
        );
        req.command = match action {
            Save => {
                draft.context("No pending preview to save. If you left a draft here, the user may have kept or discarded it. Read the canvas again.")?;
                let content = save_draft(&key, Saving { slot: &slot, by_agent: true }, sink).await?;
                return Ok(json!({"revision": revision(&content)}));
            }
            ImportSvg(a) => Cmd::ImportSvg(a),
            Screenshot { id, scale, out } => Cmd::Screenshot { id, scale, out },
            ExportSvg(a) => Cmd::ExportSvg(a),
            Read(options) => Cmd::Read(options),
            Layer(action) => Cmd::Layer(action),
            Effect(action) => Cmd::Effect(action),
            Token(action) => Cmd::Token(action),
            Page(action) => Cmd::Page(action),
            Batch(edits) => Cmd::Batch(edits),
            Cancel => unreachable!(),
        };
        let input = source(&req).await?;
        let (_, result) = execute(raw.clone(), &req, input).await?;
        let mut next = current;
        // Again, since rendering can take as long as a quiet period, or the turn can have ended.
        drafting::seen(owner).await;
        if let Some(content) = result.content {
            next = revision(&content);
            // Given back as it was where nothing changed, so then nobody wrote it here.
            if result.repaired.is_none() && content != *raw {
                joining::wrote(next.clone());
            }
            slot.store(&key, saved, content).await?;
            preview_changed(&key, sink)?;
        } else if draft.is_some_and(|draft| draft.waiting.is_some()) {
            // Reading its draft is the agent picking it up again.
            slot.draft.send_modify(|draft| wait_for_reader(draft, false));
            preview_changed(&key, sink)?;
        }
        Ok(with_repairs(answer(&req.command, next, result.data)?, result.repaired))
    }
    .await;
    if slot.draft.borrow().is_none() {
        remove_slot(&slot).await;
    }
    result
}

/// Re-key what is held for a canvas when its file moves, as a new one may later reuse the name.
pub(crate) async fn change_library(
    project: String,
    action: Action,
    sink: &Sink,
) -> Result<String, crate::Fail> {
    let key = match &action {
        Action::Move {
            folder,
            name,
            destination,
        } if folder != destination => Some((project.clone(), folder.clone(), name.clone())),
        Action::Rename { folder, name, to } if name != to.trim() => {
            Some((project.clone(), folder.clone(), name.clone()))
        }
        Action::Archive { folder, name } | Action::Restore { folder, name } => {
            Some((project.clone(), folder.clone(), name.clone()))
        }
        _ => None,
    };
    let Some(key) = key else {
        let folder = match &action {
            Action::Create { folder } => folder.clone(),
            _ => return library::change(project, action).await,
        };
        let mut history = HISTORY.lock().await;
        let name = library::change(project.clone(), action).await?;
        let key = (project, folder, name.clone());
        history.clear(&key);
        drop_gone(&mut *DRAFTS.lock().await, &key);
        move_stops(|stop| (*stop == key).then_some(None));
        return Ok(name);
    };
    let _writer = lock_document(&key).await;
    let mut history = HISTORY.lock().await;
    let old = crate::session_canvases::CanvasLink {
        project: key.0.clone(),
        folder: key.1.clone(),
        name: key.2.clone(),
        archived: matches!(action, Action::Restore { .. }),
    };
    let mut new = old.clone();
    match &action {
        Action::Move { destination, .. } => new.folder.clone_from(destination),
        Action::Rename { to, .. } => new.name = to.trim().to_owned(),
        Action::Archive { .. } => new.archived = true,
        Action::Restore { .. } => new.archived = false,
        _ => unreachable!(),
    }
    let result = library::change(project, action).await?;
    match crate::store::relocate_linked_canvases(|link| (*link == old).then(|| new.clone())).await {
        Ok(items) => {
            for item in items {
                let _ = sink.emit(crate::orchestration::SESSION_CHANGED, &item);
            }
        }
        Err(err) => eprintln!("[move session canvas link] {err}"),
    }
    let to = (!new.archived).then(|| (new.project, new.folder, new.name));
    if old.archived {
        // Restoring takes back a name whose last canvas may have been deleted outside Carbon.
        history.clear(&key);
    } else {
        history.relocate(&key, to.clone());
    }
    let mut drafts = DRAFTS.lock().await;
    if let Some(to) = &to {
        drop_gone(&mut drafts, to);
    }
    if let Some(slot) = drafts.remove(&key) {
        move_draft(&mut drafts, slot, &key, to.clone());
    }
    // A restored canvas takes over a name, so a stop still on it was another's.
    move_stops(|stop| (*stop == key).then(|| to.clone().filter(|_| !old.archived)));
    drop(drafts);
    drop(history);
    Ok(result)
}

/// Update canvas identities before telling windows to refresh the library.
pub(crate) async fn remove_folder(
    project: String,
    folder: String,
    sink: &Sink,
) -> Result<(), crate::Fail> {
    let mut history = HISTORY.lock().await;
    let mut drafts = DRAFTS.lock().await;
    let removal = library::remove_folder(project.clone(), folder.clone()).await?;
    let destinations: HashMap<_, _> = removal
        .canvases
        .iter()
        .map(|canvas| {
            (
                (canvas.from.folder.as_str(), canvas.from.name.as_str()),
                &canvas.to,
            )
        })
        .collect();
    let moved = |key: &CanvasKey| {
        key.0 == project && destinations.contains_key(&(key.1.as_str(), key.2.as_str()))
    };
    history.relocate_all(
        removal
            .canvases
            .iter()
            .map(|c| {
                let at = |path: &library::CanvasPath| {
                    (project.clone(), path.folder.clone(), path.name.clone())
                };
                (at(&c.from), at(&c.to))
            })
            .collect(),
    );
    // Taken out before any goes back in, since one canvas can land on a name another has just left.
    let leaving: Vec<_> = drafts.extract_if(|key, _| moved(key)).collect();
    for to in destinations.values() {
        drop_gone(&mut drafts, &(project.clone(), to.folder.clone(), to.name.clone()));
    }
    for (from, slot) in leaving {
        let to = destinations[&(from.1.as_str(), from.2.as_str())];
        let to = (project.clone(), to.folder.clone(), to.name.clone());
        move_draft(&mut drafts, slot, &from, Some(to));
    }
    move_stops(|stop| {
        let to = destinations.get(&(stop.1.as_str(), stop.2.as_str())).filter(|_| stop.0 == project)?;
        Some(Some((project.clone(), to.folder.clone(), to.name.clone())))
    });
    drop(drafts);
    match crate::store::relocate_linked_canvases(|link| {
        if link.project != project || link.archived {
            return None;
        }
        let to = destinations.get(&(link.folder.as_str(), link.name.as_str()))?;
        Some(CanvasLink {
            folder: to.folder.clone(),
            name: to.name.clone(),
            ..link.clone()
        })
    })
    .await
    {
        Ok(items) => {
            for item in items {
                let _ = sink.emit(crate::orchestration::SESSION_CHANGED, &item);
            }
        }
        Err(err) => eprintln!("[move session canvas links] {err}"),
    }
    let _ = sink.emit(
        "canvas_folder_removed",
        json!({ "project": project, "folder": folder, "removal": removal }),
    );
    // The next move must see the links and notify windows after this move.
    drop(history);
    Ok(())
}

/// Dispatch library and document work on the machine that owns the attached checkout.
pub(crate) async fn request(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    let owner = req.session_id.clone();
    let project = req.project.clone();
    let folder = req.folder.clone();
    let target = match &req.command {
        Cmd::Fonts { used: false, .. }
        | Cmd::Projects
        | Cmd::ConnectFigma
        | Cmd::Attach
        | Cmd::List { .. }
        | Cmd::Search { .. }
        | Cmd::Folder { .. }
        | Cmd::Archive
        | Cmd::Move { .. }
        | Cmd::Rename { .. }
        | Cmd::Chat(_)
        | Cmd::Generate { .. }
        | Cmd::View(_)
        | Cmd::Comment(CommentAction::Send { .. }) => None,
        _ => req.canvas.as_ref().map(|name| CanvasLink {
            project: project.clone(),
            folder: folder.clone(),
            name: name.clone(),
            archived: false,
        }),
    };
    let create = matches!(req.command, Cmd::Create);
    let value = {
        let _activity = owner
            .as_ref()
            .and(target.as_ref())
            .map(|file| CanvasActivity::start(file, sink));
        dispatch(req, sink).await?
    };
    if let Some(owner) = owner {
        let link = if create {
            value["name"].as_str().map(|name| CanvasLink {
                project,
                folder,
                name: name.to_owned(),
                archived: false,
            })
        } else {
            target
        };
        if let Some(link) = link {
            session_canvases::record(&owner, link.clone(), sink).await;
            // A new board opens beside the conversation that made it, never in Design.
            if create {
                let _ = sink.emit(
                    "session_canvas_created",
                    &json!({"sessionId": owner, "canvas": link}),
                );
            }
        }
    }
    Ok(value)
}

/// Host envelopes are internal; generation must report a real submission or completed save.
fn window_reply(
    mut reply: Value,
    generation: bool,
) -> Result<(Value, Option<crate::session_canvases::CanvasLink>)> {
    let used = reply.get("usedCanvas").cloned();
    let result = reply
        .get_mut("canvasResult")
        .map(Value::take)
        .unwrap_or(reply);
    if generation {
        let submitted = result["status"] == "submitted"
            && result["submitted"] == true
            && result["saved"] == false
            && ["sessionId", "jobId"]
                .iter()
                .any(|key| result[*key].as_str().is_some_and(|id| !id.is_empty()));
        let saved = result["status"] == "saved"
            && result["saved"] == true
            && result["submitted"] != true
            && result["path"].as_str().is_some_and(|path| !path.is_empty());
        ensure!(submitted || saved, "Canvas window returned no explicit generation receipt. Update the Carbon desktop app and inspect the conversation before retrying.");
    }
    let used = used
        .map(serde_json::from_value)
        .transpose()
        .context("Canvas window returned an invalid canvas location. Update the Carbon desktop app")?;
    Ok((result, used))
}

async fn dispatch(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    use Cmd::*;
    if let Preview { session, action } = &req.command {
        let owner = session
            .clone()
            .context("Run preview from a Carbon session or pass preview --session ID")?;
        ensure!(!owner.is_empty(), "A preview needs a session");
        let action = action.clone();
        return preview(req, &owner, action, sink).await;
    }
    if req.revision.is_some() {
        ensure!(
            matches!(
                &req.command,
                Read(_) | Fonts { used: true, .. } | ImportFigma { .. } | ImportSvg(_)
                    | Screenshot { .. }
                    | Export { .. }
                    | ExportSvg(_)
                    | Styles { .. }
                    | ExportJsx { .. }
                    | FillImage { .. }
                    | Batch(_)
                    | Page(_)
                    | Layer(_)
                    | Effect(_)
                    | Token(_)
                    | Stroke(_)
                    | Undo
                    | Redo
                    | Comment(
                        CommentAction::List { .. }
                            | CommentAction::Show { .. }
                            | CommentAction::Reply { .. }
                            | CommentAction::Resolve { .. }
                            | CommentAction::Reopen { .. }
                            | CommentAction::Add { .. }
                            | CommentAction::Edit { .. }
                            | CommentAction::Remove { .. }
                    )
            ),
            "--revision applies to document commands"
        );
    }
    match &req.command {
        Fonts { families, used } => {
            ensure!(*used == families.is_empty(), "Choose font families or --used");
            if !used {
                return fonts::lookup(families).await;
            }
        }
        ConnectFigma => {
            use carbon_proto::{SecretField, SecretRequest, SecretTarget};
            return crate::secrets::request(
                SecretRequest::Create {
                    session_id: req
                        .session_id
                        .context("Run connect-figma in a Carbon session")?,
                    purpose:
                        "Save a Figma personal access token for importing frames on this server."
                            .into(),
                    fields: vec![SecretField {
                        name: "FIGMA_TOKEN".into(),
                        label: "Figma personal access token".into(),
                    }],
                    target: SecretTarget::FigmaCredential,
                },
                sink,
            )
            .await
            .map_err(anyhow::Error::msg);
        }
        Projects => {
            return Ok(serde_json::to_value(
                crate::projects::read_projects().await?,
            )?)
        }
        Attach => {
            let result = crate::projects::add_project(&req.project).await?;
            sink.emit("projects_changed", ())?;
            return Ok(serde_json::to_value(result)?);
        }
        StoreGenerated { page, image, layer, fill, .. } => {
            ensure!(req.revision.is_none(), "--revision is not supported for generated image placement");
            flush_editor(&req).await?;
            return place_generated_png(
                req.project.clone(), req.folder.clone(),
                req.canvas.clone().context("Choose a canvas with --canvas")?,
                page.clone(), image.clone().context("Provide generated PNG bytes using --file")?,
                layer.clone(), fill.clone(), sink,
            ).await;
        }
        Generate { .. } | View(_) | Chat(_) | Comment(CommentAction::Send { .. }) => {
            if let Generate {
                prompt,
                accept_plan_usage,
                ..
            } = &req.command
            {
                ensure!(*accept_plan_usage, "This starts a normal task with the selected agent, using its usual tools and permissions in this project, just as if you started it yourself. The agent's plan usage or connected provider charges apply. Retry with --accept-plan-usage only after disclosing this and an explicit user request.");
                ensure!(!prompt.trim().is_empty(), "Enter an image prompt");
            }
            #[cfg(any(feature = "desktop", feature = "serve"))]
            {
                let reply = crate::serve::host_call("canvas_view", serde_json::to_value(&req)?)
                    .await
                    .context(
                        "Open the Carbon desktop window on the target machine for this action",
                    )?
                    .map_err(|err| {
                        anyhow!("{}", err.as_str().unwrap_or("Canvas window request failed"))
                    })?;
                let (result, used) = window_reply(reply, matches!(req.command, Generate { .. }))?;
                if let (Some(id), Some(file)) = (&req.session_id, used) {
                    crate::session_canvases::record(id, file, sink).await;
                }
                return Ok(result);
            }
            #[cfg(not(any(feature = "desktop", feature = "serve")))]
            anyhow::bail!("Open the Carbon desktop window for this action");
        }
        List { archived } | Search { archived, .. } => {
            let query = match &req.command {
                Search { query, .. } => query.as_str(),
                _ => "",
            };
            let library = library::list(req.project.clone()).await?;
            return Ok(serde_json::to_value(library.matching(
                *archived,
                &req.folder,
                query,
            ))?);
        }
        _ => {}
    }
    let folder = req.folder.clone();
    let action = match &req.command {
        Create => Action::Create { folder },
        Folder { name } => Action::Folder {
            folder,
            name: name.clone(),
        },
        Move { destination } => Action::Move {
            folder,
            name: name(&req)?,
            destination: destination.clone(),
        },
        Rename { name: to } => Action::Rename {
            folder,
            name: name(&req)?,
            to: to.clone(),
        },
        Archive => Action::Archive {
            folder,
            name: name(&req)?,
        },
        Restore => Action::Restore {
            folder,
            name: name(&req)?,
        },
        _ => return document(req, sink).await,
    };
    let name = change_library(req.project.clone(), action, sink).await?;
    let mut req = req;
    // Listeners follow the name the library kept, which is trimmed.
    if let Rename { name: to } = &mut req.command {
        to.clone_from(&name);
    }
    changed(sink, &req)?;
    Ok(json!({"name": name}))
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

#[cfg(test)]
mod preview_tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};

    fn two_pages() -> Value {
        let png = "data:image/png;base64,".to_owned() + &"A".repeat(4096);
        json!({
            "version": 1,
            "pages": [{"id": "p1", "name": "One", "background": "#fff"}, {"id": "p2", "name": "Two", "background": "#fff"}],
            "dividers": [{"id": "d1", "index": 1}],
            "tokens": [{"id": "t1", "kind": "Color", "name": "Ink", "value": "#000"}],
            "elements": [
                {"id": "a", "page": "p1", "parent": null, "name": "Photo", "kind": "Rectangle", "text": "", "x": 0, "y": 0, "style": {},
                 "effects": [{"id": "e1", "kind": "Fill", "enabled": true, "fields": {"type": "Image", "image": png}}]},
                {"id": "b", "page": "p2", "parent": null, "name": "Clip", "kind": "Video", "text": "", "x": 0, "y": 0, "style": {},
                 "effects": [{"id": "e2", "kind": "Fill", "enabled": true, "fields": {"type": "Solid", "image": ""}}],
                 "video": "data:video/mp4;base64,AAAA", "poster": png},
                {"id": "c", "page": "p2", "parent": null, "name": "Card", "kind": "React", "text": "", "x": 0, "y": 0, "style": {}, "effects": [],
                 "code": format!("export default () => <img src=\"{png}\" />"), "css": format!(".a {{ background: url({png}) }}")},
                {"id": "d", "page": "p1", "parent": null, "name": "Words", "kind": "Text", "text": "data:image/png;base64,AAAA", "x": 0, "y": 0, "style": {}, "effects": []},
            ],
        })
    }

    fn read(page: Option<&str>, no_images: bool) -> Cmd {
        Cmd::Read(ReadOptions { page: page.map(str::to_owned), no_images })
    }

    #[test]
    fn a_partial_read_never_loads_as_a_canvas_even_with_its_version_back() {
        let doc = two_pages();
        evaluate(&doc.to_string(), &read(None, false), "").expect("the whole document loads");
        for command in [read(Some("p2"), false), read(None, true), read(Some("p2"), true)] {
            let mut data = answer(&command, "r".into(), doc.clone()).unwrap()["data"].take();
            assert!(data.get("elements").is_none() && data.get("version").is_none());
            data["version"] = json!(1);
            let error = evaluate(&data.to_string(), &read(None, false), "").err().expect("a partial read must not load");
            assert!(error.to_string().contains("Unsupported canvas format"), "{error}");
        }
    }

    #[test]
    fn a_page_read_keeps_that_page_and_the_tokens() {
        let doc = two_pages();
        assert_eq!(answer(&read(None, false), "r".into(), doc.clone()).unwrap(), json!({"revision": "r", "data": doc}));
        let page = answer(&read(Some("p2"), false), "r".into(), doc.clone()).unwrap();
        assert_eq!(page["partial"], json!({"page": "p2"}));
        assert_eq!(page["data"], json!({"page": doc["pages"][1], "layers": [doc["elements"][1], doc["elements"][2]], "tokens": doc["tokens"]}));
        let missing = answer(&read(Some("nope"), false), "r".into(), doc).unwrap_err();
        assert!(missing.to_string().contains("page list"));
    }

    #[test]
    fn no_images_leaves_out_media_wherever_it_sits() {
        let doc = two_pages();
        let lean = answer(&read(None, true), "r".into(), doc.clone()).unwrap();
        assert_eq!(lean["partial"], json!({"omittedMedia": 5}));
        let data = &lean["data"];
        assert_eq!(data["pages"], doc["pages"]);
        assert_eq!(data["dividers"], doc["dividers"]);
        assert_eq!(data["layers"][0]["effects"][0]["fields"]["image"], "omitted image/png, 3 KB");
        assert_eq!(data["layers"][1]["effects"][0]["fields"]["image"], "");
        assert_eq!(data["layers"][1]["video"], "omitted video/mp4, 1 KB");
        assert_eq!(data["layers"][2]["code"], "export default () => <img src=\"[omitted image/png, 3 KB: this code is incomplete]\" />");
        assert_eq!(data["layers"][2]["css"], ".a { background: url([omitted image/png, 3 KB: this code is incomplete]) }");
        assert_eq!(data["layers"][3], doc["elements"][3], "text that spells a data URL is words");

        let info = |no_images| Cmd::Layer(LayerAction::Info { id: "a".into(), no_images });
        let list = |no_images| Cmd::Effect(EffectAction::List { layer: "a".into(), no_images });
        let effects = &doc["elements"][0]["effects"];
        assert_eq!(answer(&info(false), "r".into(), doc["elements"][0].clone()).unwrap(), json!({"revision": "r", "data": doc["elements"][0]}));
        assert_eq!(answer(&list(false), "r".into(), effects.clone()).unwrap(), json!({"revision": "r", "data": effects}));
        for (command, data, image) in [
            (info(true), &doc["elements"][0], "/data/effects/0/fields/image"),
            (list(true), effects, "/data/0/fields/image"),
        ] {
            let lean = answer(&command, "r".into(), data.clone()).unwrap();
            assert_eq!(lean["partial"], json!({"omittedMedia": 1}));
            assert_eq!(lean.pointer(image).unwrap(), "omitted image/png, 3 KB");
        }
    }

    #[test]
    fn data_urls_in_code_end_where_their_quotes_do() {
        let omitted = |source: &str| {
            let mut source = source.to_owned();
            (omit_media_in_code(&mut source), source)
        };
        let note = "[omitted image/svg+xml, 1 KB: this code is incomplete]";
        for (before, after) in [
            (r#"a="data:image/svg+xml,<svg fill='red'/>"; b()"#, format!(r#"a="{note}"; b()"#)),
            (r#"a="url(\"data:image/svg+xml;utf8,<svg/>\")"; b()"#, format!(r#"a="url(\"{note}\")"; b()"#)),
            ("a { b: url(data:image/svg+xml,%3Csvg/%3E) } é", format!("a {{ b: url({note}) }} é")),
            ("['data:image/svg+xml;base64,AAAA','data:image/svg+xml;base64,AAAA']", format!("['{note}','{note}']")),
        ] {
            assert_eq!(omitted(before), (before.matches("data:").count(), after));
        }
        for code in [
            "({ data:image/total, rest })",
            "`data:image/png;base64,${bytes}`",
            "`data:image/svg+xml,<svg>${body}</svg>`",
            r#"import("data:text/javascript,export default 1")"#,
            r#"x.startsWith("data:image/")"#,
            "const data: string = ''",
        ] {
            assert_eq!(omitted(code), (0, code.to_owned()));
        }
    }

    #[tokio::test]
    async fn source_with_its_media_left_out_is_refused_on_the_way_back() {
        let mut layer = json!({"code": "<img src='data:image/png;base64,AAAA' />"});
        assert_eq!(omit_media(&mut layer), 1);
        let text = layer["code"].as_str().map(str::to_owned);
        for command in [
            LayerAction::Code { id: "a".into(), code: text.clone(), file: None, stdin: None },
            LayerAction::Css { id: "a".into(), css: text, file: None, stdin: None, clear: false },
        ] {
            let req = CanvasRequest {
                session_id: None, project: String::new(), folder: String::new(), canvas: None, revision: None,
                viewport: None, board_size: None, board_font: None, command: Cmd::Layer(command),
            };
            assert!(source(&req).await.unwrap_err().to_string().contains("--no-images"));
        }
    }

    #[tokio::test]
    async fn failed_agent_command_releases_its_canvas_activity() {
        let events = Arc::new(StdMutex::new(Vec::new()));
        let seen = events.clone();
        let sink = Sink::new(move |event, payload| {
            if event == "canvas_activity" {
                seen.lock().unwrap().push(payload);
            }
        });
        let mut req = CanvasRequest {
            session_id: Some("canvas-activity-test".into()),
            project: "missing-project".into(),
            folder: "Mobile".into(),
            canvas: Some("Checkout".into()),
            revision: None,
            viewport: None,
            board_size: None,
            board_font: None,
            command: Cmd::Read(Default::default()),
        };
        assert!(request(req.clone(), &sink).await.is_err());
        req.session_id = None;
        assert!(request(req, &sink).await.is_err());
        let events = events.lock().unwrap();
        let [start, finish] = events.as_slice() else { panic!("Expected two events: {events:?}") };
        assert_eq!(start["kind"], "started");
        assert_eq!(start["file"]["folder"], "Mobile");
        assert_eq!(start["file"]["name"], "Checkout");
        assert_eq!(finish["kind"], "finished");
        assert_eq!(start["run"], finish["run"]);
    }

    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[test]
    fn open_editor_must_confirm_a_saved_or_clean_canvas() {
        for receipt in [
            json!({"open": false}),
            json!({"open": true, "status": "saved"}),
            json!({"open": true, "status": "clean"}),
        ] {
            assert!(check_flush_receipt(&receipt).is_ok(), "{receipt}");
        }
        for receipt in [
            json!({"open": true, "status": "error"}),
            json!({"ok": true}),
        ] {
            assert!(check_flush_receipt(&receipt).is_err(), "{receipt}");
        }
        let conflict = check_flush_receipt(&json!({"open": true, "conflict": true})).unwrap_err();
        assert!(conflict.to_string().contains("save conflict"));
        let error = check_flush_receipt(&json!({"open": true, "error": "disk full"})).unwrap_err();
        assert!(error.to_string().contains("disk full"));
    }

    /// The files go in a directory of the test's own, never in the home of whoever runs it.
    fn drafting(owner: &str, base: &str, content: &str, waiting: bool, sink: &Sink) -> PreviewSlot {
        static DIR: LazyLock<PathBuf> = LazyLock::new(|| {
            let dir = std::env::temp_dir().join(format!("carbon-drafting-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            dir
        });
        let slot = PreviewSlot::new(owner.into(), sink.clone(), drafts::Files::new(DIR.clone()));
        let text = |text: &str| slot.files.write_text(text).unwrap();
        let note = drafts::Note::new(&(String::new(), String::new(), String::new()), owner, text(base), text(content));
        let steps = steps::Steps::at(revision(base)).then(base, content, revision(content));
        assert!(slot.swap(&None, Some(Held { note, steps, waiting })).unwrap());
        slot
    }

    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[tokio::test]
    async fn editor_names_the_owner_only_for_a_matching_preview() -> anyhow::Result<()> {
        let slot = drafting("session-a", "saved", "draft", false, &Sink::new(|_, _| {}));
        for include_waiting in [false, true] {
            assert_eq!(
                encode_editor_document("saved".into(), Some(&slot), include_waiting, false, false, None).await?,
                json!({"content":"saved","preview":"draft","merges":true,"owner":"session-a"})
            );
            assert_eq!(
                encode_editor_document("saved".into(), Some(&slot), include_waiting, false, true, None).await?,
                json!({"unchanged":true,"preview":"draft","merges":true,"owner":"session-a"})
            );
            assert_eq!(
                encode_editor_document("saved".into(), None, include_waiting, false, true, None).await?,
                json!({"unchanged":true})
            );
            assert_eq!(
                encode_editor_document("new revision".into(), Some(&slot), include_waiting, false, false, None).await?,
                json!("new revision")
            );
        }
        slot.end()?;
        Ok(())
    }

    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[tokio::test]
    async fn a_waiting_draft_reaches_only_an_app_that_can_end_it() -> anyhow::Result<()> {
        let slot = drafting("session-a", "saved", "draft", true, &Sink::new(|_, _| {}));
        let left = slot.waiting().unwrap();
        let read = |raw: &str, include_waiting, unchanged| encode_editor_document(raw.to_owned(), Some(&slot), include_waiting, false, unchanged, None);
        assert_eq!(
            read("saved", true, false).await?,
            json!({"content":"saved","preview":"draft","merges":true,"owner":"session-a","waiting":left})
        );
        assert_eq!(
            read("new revision", true, false).await?,
            json!({"content":"new revision","owner":"session-a","waiting":left})
        );
        assert_eq!(read("saved", false, false).await?, json!("saved"));
        // A file the editor already holds is not sent again, and its draft still is.
        assert_eq!(
            read("saved", true, true).await?,
            json!({"unchanged":true,"preview":"draft","merges":true,"owner":"session-a","waiting":left})
        );
        assert_eq!(
            read("new revision", true, true).await?,
            json!({"unchanged":true,"owner":"session-a","waiting":left})
        );
        assert_eq!(read("saved", false, true).await?, json!({"unchanged":true}));
        slot.end()?;
        Ok(())
    }

    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[tokio::test]
    async fn an_editor_beside_a_draft_is_sent_what_changed() -> anyhow::Result<()> {
        let canvas = |names: [&str; 3]| steps::tests::canvas(&[(0, names[0]), (1, names[1]), (2, names[2])]);
        let (saved, content) = (canvas(["a", "b", "c"]), canvas(["drafted", "b", "c"]));
        let slot = drafting("session-a", &saved, &content, false, &Sink::new(|_, _| {}));
        let read = |raw: &str, unchanged, held: &str| encode_editor_document(raw.to_owned(), Some(&slot), true, false, unchanged, Some(revision(held)));
        let reply = read(&saved, true, &saved).await?;
        assert!(reply.get("content").is_none() && reply.get("preview").is_none(), "{reply}");
        assert_eq!(reply["steps"]["to"], revision(&content).as_str());
        assert_eq!(read(&saved, true, &content).await?["steps"]["patches"], "[]");
        // An editor that holds another canvas and no version of the draft gets both whole.
        let reply = read(&saved, false, "something else").await?;
        assert_eq!((&reply["content"], &reply["preview"]), (&json!(saved), &json!(content)));
        // The draft goes onto a canvas saved under it, and its editor is still sent only the change.
        let moved = canvas(["a", "b", "moved"]);
        let reply = read(&moved, true, &content).await?;
        assert!(reply.get("preview").is_none(), "{reply}");
        assert_eq!(steps::tests::caught_up_by(&reply, &[&moved, &content]), canvas(["drafted", "b", "moved"]));
        slot.end()?;
        Ok(())
    }

    /// A version whose text is gone leads nowhere. Told that nothing changed since, an editor would
    /// keep showing it.
    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[tokio::test]
    async fn a_draft_that_cannot_be_read_says_nothing_of_what_changed() -> anyhow::Result<()> {
        let canvas = |name| steps::tests::canvas(&[(0, name), (1, "b")]);
        let (saved, first, second) = (canvas("a"), canvas("first"), canvas("second"));
        let key = ("unreadable".to_owned(), String::new(), "Home".to_owned());
        let slot = Arc::new(drafting("session-a", &saved, &first, false, &Sink::new(|_, _| {})));
        DRAFTS.lock().await.insert(key.clone(), slot.clone());
        let read = |held: &str| encode_editor_document(saved.clone(), Some(&slot), true, false, true, Some(revision(held)));
        slot.files.remove_text(&slot.held().unwrap().note.content);
        assert!(slot.draft_on(&saved).await.is_err_and(|err| err.is::<MergeLater>()));
        assert!(read(&first).await?.get("steps").is_none());
        slot.store(&key, saved.clone(), second.clone()).await?;
        let reply = read(&first).await?;
        assert_eq!(steps::tests::caught_up_by(&reply, &[&saved, &first]), second);
        remove_slot(&slot).await;
        slot.end()?;
        Ok(())
    }

    #[tokio::test]
    async fn a_merge_carries_embedded_files_without_reading_them() -> Result<()> {
        let image = "iVBOR".to_owned() + &"Ab3+/".repeat(2 << 20) + "==";
        let other = "iVBOR".to_owned() + &"Zz9".repeat(1000);
        let photo = |id: &str, x: i32, bytes: &str| json!({
            "id": id, "page": "p1", "parent": null, "name": id, "kind": "Rectangle", "text": "", "x": x, "y": 0, "style": {},
            "effects": [{"id": "e", "kind": "Fill", "enabled": true, "fields": {"type": "Image", "image": format!("data:image/png;base64,{bytes}")}}],
        });
        let canvas = |elements: Vec<Value>| json!({
            "version": 1, "pages": [{"id": "p1", "name": "One", "background": "#fff"}], "elements": elements, "tokens": [],
        }).to_string();
        let base = canvas(vec![photo("a", 0, &image), photo("b", 0, &image)]);
        let draft = canvas(vec![photo("a", 5, &image), photo("b", 0, &image), photo("c", 0, &other)]);
        let saved = canvas(vec![photo("a", 0, &image), photo("b", 7, &other)]);
        let mut embedded = Embedded(HashMap::new());
        assert!(embedded.take(&base).len() < 4096);
        let taken = embedded.take(&base);
        assert_eq!(embedded.restore(&taken), base);
        let merged: Value = serde_json::from_str(&merge_draft(base, draft, saved).await?)?;
        assert_eq!(merged["elements"], json!([photo("a", 5, &image), photo("b", 7, &other), photo("c", 0, &other)]));
        Ok(())
    }

    /// A layer copied without being read has to be one an engine wrote and found sound, or a join would
    /// save what it would have refused.
    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn only_a_draft_an_engine_wrote_here_is_joined_by_its_changes() -> Result<()> {
        let Some(base) = in_own_home("only_a_draft_an_engine_wrote_here_is_joined_by_its_changes")? else {
            return Ok(());
        };
        let at = Restarts::new(&base).await?;
        let canvas = |names: [&str; 3]| steps::tests::canvas(&[(0, names[0]), (1, names[1]), (2, names[2])]);
        let written = |text: &str| joining::was_written(&revision(text));
        let rename = json!({"group":"preview","args":{"session":"agent","action":{"op":"layer","args":{"op":"rename","id":"l0","name":"drafted"}}}});
        at.canvas("Home", None).await?;
        std::fs::write(at.path("Home"), canvas(["a", "b", "c"]))?;
        at.run("", "Home", rename.clone()).await?;
        rest_previews("agent").await;
        assert!(written(&canvas(["drafted", "b", "c"])) && !written(&canvas(["a", "b", "c"])));

        at.edit("Home", &canvas(["a", "b", "saved"]), false).await?;
        assert_eq!(at.offered("", "Home").await, Some(canvas(["drafted", "b", "saved"])));
        assert!(written(&canvas(["drafted", "b", "saved"])) && !written(&canvas(["a", "b", "saved"])));

        // On disk it can have been written by other rules, so it is read whole once.
        at.restart().await;
        assert!(!written(&canvas(["drafted", "b", "saved"])));
        at.edit("Home", &canvas(["a", "again", "saved"]), false).await?;
        assert_eq!(at.offered("", "Home").await, Some(canvas(["drafted", "again", "saved"])));
        assert!(written(&canvas(["drafted", "again", "saved"])));
        at.answer("", "Home", true).await?;
        assert_eq!(at.raw("Home"), canvas(["drafted", "again", "saved"]));

        // Neither a repaired canvas nor one with a layer that is refused is ever taken for sound.
        let sound = canvas(["a", "b", "c"]);
        let (_, layer) = sound.split_once("\n,").unwrap();
        let layer = layer.split("\n,").next().unwrap();
        let damaged = sound.replace(layer, &format!("{layer}\n,{layer}"));
        let merged = merge_draft(sound.clone(), canvas(["drafted", "b", "c"]), damaged).await?;
        assert_eq!(merged, canvas(["drafted", "b", "c"]));
        joining::forget();
        let refused = |names| canvas(names).replacen("\"style\":{}", "\"style\":{\"width\":1}", 1);
        assert!(merge_draft(refused(["a", "b", "c"]), refused(["a", "drafted", "c"]), refused(["a", "b", "saved"])).await.is_err());
        std::fs::write(at.path("Home"), sound.replace(layer, &format!("{layer}\n,{layer}")))?;
        joining::forget();
        at.run("", "Home", rename).await?;
        let held = DRAFTS.lock().await.values().next().unwrap().held().unwrap();
        assert!(!joining::was_written(&held.note.content.revision));
        Ok(())
    }

    /// What was in the frame is nowhere near what changed, so only the file as a whole shows the loss.
    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_draft_outlives_a_canvas_that_lost_a_frame() -> Result<()> {
        let Some(base) = in_own_home("a_draft_outlives_a_canvas_that_lost_a_frame")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        let layers = [(0, "frame"), (1, "inside"), (2, "between"), (3, "beside"), (4, "last")];
        let canvas = |layers: &[(usize, &str)]| {
            steps::tests::canvas(layers)
                .replace("\"name\":\"frame\",\"kind\":\"Rectangle\"", "\"name\":\"frame\",\"kind\":\"Frame\"")
                .replace("\"parent\":null,\"name\":\"inside\"", "\"parent\":\"l0\",\"name\":\"inside\"")
        };
        let mut drafted = layers;
        drafted[4].1 = "drafted";
        let mut edited = layers;
        edited[3].1 = "edited";
        at.canvas("Home", None).await?;
        std::fs::write(at.path("Home"), canvas(&layers))?;
        let rename = json!({"op":"layer","args":{"op":"rename","id":"l4","name":"drafted"}});
        at.run("", "Home", json!({"group":"preview","args":{"session":"agent","action":rename}})).await?;
        rest_previews("agent").await;
        assert!(joining::was_written(&revision(&canvas(&drafted))));

        let lost = canvas(&edited[1..]);
        std::fs::write(at.path("Home"), &lost)?;
        assert!(at.answer("", "Home", true).await.is_err());
        assert_eq!(at.raw("Home"), lost);
        assert!(at.shown("", "Home").await?["waiting"].is_string());

        at.restart().await;
        std::fs::write(at.path("Home"), canvas(&edited))?;
        let mut both = edited;
        both[4].1 = "drafted";
        assert_eq!(at.offered("", "Home").await, Some(canvas(&both)));
        at.answer("", "Home", true).await?;
        assert_eq!(at.raw("Home"), canvas(&both));
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_large_canvas_opens_ahead_of_the_join_with_its_draft() -> Result<()> {
        let Some(home) = in_own_home("a_large_canvas_opens_ahead_of_the_join_with_its_draft")? else {
            return Ok(());
        };
        let project = std::fs::canonicalize(home.join("project"))?.to_string_lossy().into_owned();
        crate::projects::add_project(&project).await?;
        std::fs::create_dir_all(home.join("project/canvases"))?;
        let sink = Sink::new(|_, _| {});
        for (name, bulk) in [("Large", "x".repeat(LARGE_JOIN)), ("Small", "x".into())] {
            let canvas = |names: [&str; 2]| steps::tests::canvas(&[(0, names[0]), (1, names[1]), (2, &bulk)]);
            let (base, draft, saved) = (canvas(["a", "b"]), canvas(["drafted", "b"]), canvas(["a", "saved"]));
            let joined = canvas(["drafted", "saved"]);
            let key = (project.clone(), String::new(), name.to_owned());
            std::fs::write(home.join(format!("project/canvases/{name}.canvas.json")), &saved)?;
            let slot = Arc::new(drafting("agent", &base, &draft, true, &sink));
            DRAFTS.lock().await.insert(key, slot.clone());
            let read = |known: Option<String>, later| {
                let project = project.clone();
                async move {
                    editor_document(project, String::new(), name.into(), false, true, true, false, known.clone(), known, later).await.map_err(|_| anyhow!("read failed"))
                }
            };
            if name == "Large" {
                assert_eq!(read(None, true).await?, json!({"content": saved, "owner": "agent", "joining": true}));
                assert_eq!(slot.held().unwrap().note.content.revision, revision(&draft));
                let reply = read(Some(revision(&saved)), false).await?;
                assert_eq!((&reply["unchanged"], &reply["joining"]), (&json!(true), &Value::Null));
                assert_eq!(steps::tests::caught_up_by(&reply, &[&saved]), joined);
            }
            // Small, or joined by now, there is nothing to wait for.
            let reply = read(None, true).await?;
            assert_eq!((&reply["preview"], &reply["waiting"], &reply["joining"]), (&json!(joined), &json!(slot.waiting()), &Value::Null), "{name}");
            slot.end()?;
        }
        Ok(())
    }

    /// Past the memory a join may use, which is no fault of the draft's.
    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_draft_that_cannot_be_joined_yet_is_not_another_agents_to_take() -> Result<()> {
        let Some(base) = in_own_home("a_draft_that_cannot_be_joined_yet_is_not_another_agents_to_take")? else {
            return Ok(());
        };
        JOIN_MEMORY.store(128 << 20, Ordering::Relaxed);
        let project = std::fs::canonicalize(base.join("project"))?.to_string_lossy().into_owned();
        crate::projects::add_project(&project).await?;
        std::fs::create_dir_all(base.join("project/canvases"))?;
        let sink = Sink::new(|_, _| {});
        let huge = |version: u32| format!(r#"{{"version":{version},"elements":[{}{{}}]}}"#, "{},".repeat(6_000_000));
        for (name, saved, draft, taken) in [("Huge", huge(1), huge(1) + "\n", false), ("Broken", "{}".into(), "nonsense".into(), true)] {
            let key = (project.clone(), String::new(), name.to_owned());
            std::fs::write(base.join(format!("project/canvases/{name}.canvas.json")), &saved)?;
            DRAFTS.lock().await.insert(key.clone(), Arc::new(drafting("agent-a", &(saved.clone() + "\n\n"), &draft, true, &sink)));
            let claimed = claim(&key, "agent-b", &sink).await;
            assert_eq!(claimed.is_ok(), taken, "{name}");
            let kept = DRAFTS.lock().await[&key].clone();
            let holds = || kept.held().is_some_and(|held| held.note.content.revision == revision(&draft));
            assert_eq!(holds(), !taken, "{name}");
            if !taken {
                let said = settle_draft(project.clone(), String::new(), name.into(), kept.waiting().unwrap(), true, &sink).await.unwrap_err().to_string();
                assert!(said.contains("too large to merge") && said.contains("try again"), "{said}");
                assert!(holds());
            }
            kept.end()?;
        }
        Ok(())
    }

    #[test]
    fn used_fonts_resolve_tokens_and_skip_non_text_defaults() {
        let layer = |id, kind, family, parent: Option<&str>| json!({
            "id":id, "page":"page-1", "parent":parent, "name":id, "kind":kind,
            "text":"", "x":0, "y":0, "effects":[], "style":{"fontFamily":family}
        });
        let raw = json!({"version":1,
            "tokens":[{"id":"body","name":"Body","kind":"Font family","value":"'Family, One', serif"}],
            "elements":[layer("title","Text","inherit",Some("frame")),layer("body","Text","serif",None),layer("box","Rectangle","system-ui",None),layer("frame","Frame","@body",None)]
        });
        let command = Cmd::Fonts { families: vec![], used: true };
        let result = evaluate(&raw.to_string(), &command, "").unwrap();
        assert_eq!(result.data["families"], json!(["Family, One", "serif"]));
        assert!(result.content.is_none());
    }

    #[tokio::test]
    async fn rendering_one_canvas_allows_edits_on_another() {
        let key = (String::new(), String::new(), "First".to_owned());
        let _writer = lock_document(&key).await;
        let other = (String::new(), String::new(), "Second".to_owned());
        let _other = tokio::time::timeout(Duration::from_secs(1), lock_document(&other))
            .await
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(10), lock_document(&key))
                .await
                .is_err()
        );
    }

    #[test]
    fn batch_style_resizes_vector_geometry_once() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let vector = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"Vector","page":"page-1","path":"M0 0L10 10"}),
        ).unwrap();
        let result = run(
            &vector.content.unwrap(),
            json!({"op":"style","id":vector.data["id"],"property":"width=20px","value":"height=30px","pairs":["opacity=50%"]}),
        ).unwrap();
        let doc: Value = serde_json::from_str(&result.content.unwrap()).unwrap();
        let layer = &doc["elements"][0];
        assert_eq!(layer["path"]["width"], 20);
        assert_eq!(layer["path"]["height"], 30);
        assert_eq!(layer["style"]["opacity"], "50%");
    }

    #[test]
    fn restacks_flips_and_removes_several_layers_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            assert!(!needs_renderer(&cmd));
            evaluate(doc, &cmd, "").unwrap()
        };
        let mut doc = String::from(r#"{"version":1,"elements":[]}"#);
        let ids: Vec<Value> = ["Text", "Frame", "Rectangle"].iter().map(|kind| {
            let added = run(&doc, json!({"op":"add","kind":kind,"page":"page-1"}));
            doc = added.content.unwrap();
            added.data["id"].clone()
        }).collect();
        let layers = |content: Option<String>| serde_json::from_str::<Value>(&content.unwrap()).unwrap()["elements"].as_array().unwrap().clone();
        let order = layers(run(&doc, json!({"op":"order","id":ids[0],"to":"front"})).content);
        assert_eq!(order.iter().map(|l| &l["id"]).collect::<Vec<_>>(), [&ids[1], &ids[2], &ids[0]]);
        for index in 0..3 {
            let flipped = layers(run(&doc, json!({"op":"flip","id":ids[index],"direction":"horizontal"})).content);
            assert_eq!(flipped[index]["style"]["scale"], "-1 1");
        }
        let left = layers(run(&doc, json!({"op":"remove","id":ids[0],"also":[ids[2]]})).content);
        assert_eq!(left.iter().map(|l| &l["id"]).collect::<Vec<_>>(), [&ids[1]]);
        let group = serde_json::from_value(json!({"group":"layer","args":{"op":"group","ids":[ids[0], ids[1]]}})).unwrap();
        assert!(needs_renderer(&group));
    }

    #[test]
    fn a_move_to_another_parent_leaves_quickjs_only_when_the_file_cannot_say_where() {
        let layer = |id: &str, kind: &str, x: i32, width: &str| json!({"id":id, "page":"page-1", "parent":null, "name":id,
            "kind":kind, "text":"", "x":x, "y":0, "style":{"width":width, "height":"80px"}, "effects":[]});
        let raw = json!({"version":1, "elements":[
            layer("frame", "Frame", 100, "300px"), layer("box", "Rectangle", 150, "40px"), layer("words", "Text", 150, "fit-content"),
        ]}).to_string();
        let parent = |id: &str, more: Value| {
            let mut args = json!({"op":"parent", "id":id, "parent":"frame"});
            args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            serde_json::from_value::<Cmd>(json!({"group":"layer", "args":args})).unwrap()
        };
        let left = |output: Outcome, id: &str| {
            let doc: Value = serde_json::from_str(&output.content.unwrap()).unwrap();
            doc["elements"].as_array().unwrap().iter().find(|l| l["id"] == id).unwrap()["x"].clone()
        };

        let fixed = parent("box", json!({}));
        assert!(may_need_renderer(&fixed) && !needs_renderer(&fixed));
        let moved = evaluate(&raw, &fixed, "").unwrap();
        assert!(!moved.measure);
        assert_eq!(left(moved, "box"), 50);

        let hugs = parent("words", json!({}));
        let output = evaluate(&raw, &hugs, "").unwrap();
        assert!(output.measure && output.content.is_none());
        let batch: Cmd = serde_json::from_value(json!({"group":"batch", "args":{"edits":[{"command":fixed}, {"command":hugs}]}})).unwrap();
        assert!(may_need_renderer(&batch));
        let output = evaluate(&raw, &batch, r#"["",""]"#).unwrap();
        assert!(output.measure && output.failed.is_none() && output.content.is_none());

        let given = parent("words", json!({"x":-3, "y":4}));
        assert!(!may_need_renderer(&given));
        assert_eq!(left(evaluate(&raw, &given, "").unwrap(), "words"), -3);
    }

    #[test]
    fn a_rotated_text_leaves_quickjs_to_be_measured_and_is_edited_there_without_chromium() {
        let text = |id: &str, rotate: &str| json!({"id":id, "page":"page-1", "parent":null, "name":id, "kind":"Text", "text":"Hi",
            "x":10, "y":20, "style":{"width":"max-content", "height":"fit-content", "rotate":rotate}, "effects":[]});
        let raw = json!({"version":1, "elements":[text("level", "0deg"), text("turned", "30deg")]}).to_string();
        let command = |args: Value| serde_json::from_value::<Cmd>(json!({"group":"layer", "args":args})).unwrap();
        for more in [json!({"op":"text", "text":"Hello there"}), json!({"op":"text-range", "start":0, "end":1, "style":"{\"fontSize\":\"40px\"}"}),
            json!({"op":"style", "property":"fontSize", "value":"40px"})] {
            let of = |id: &str| {
                let mut args = more.clone();
                args["id"] = json!(id);
                command(args)
            };
            assert!(may_need_renderer(&of("turned")) && !places_layer(&of("turned")));
            assert!(evaluate(&raw, &of("level"), "").unwrap().content.is_some());
            let asked = evaluate(&raw, &of("turned"), "").unwrap();
            assert!(asked.measure && asked.content.is_none());
            let landed = call_agent("runUnmeasured", &[&raw, &serde_json::to_string(&of("turned")).unwrap(), ""], 256 << 20, Duration::from_secs(10)).unwrap();
            assert!(!landed.measure && landed.content.unwrap() != raw);
            assert!(landed.data["note"].as_str().unwrap().contains("turned"));
        }
        let color = evaluate(&raw, &command(json!({"op":"style", "id":"turned", "property":"opacity", "value":"50%"})), "").unwrap();
        assert!(!color.measure && color.content.is_some());
        // Where a layer goes is the whole edit, so that one waits for Chromium.
        let moves = json!({"group":"layer", "args":{"op":"parent", "id":"turned", "parent":"frame"}});
        assert!(places_layer(&serde_json::from_value(moves).unwrap()));
    }

    #[test]
    fn transfers_svg_in_quickjs() {
        let cmd = serde_json::from_value(json!({"group":"import-svg","args":{"page":"page-1","x":0,"y":0,"markup":"<svg><path d='M0 0h24'/></svg>"}})).unwrap();
        let imported = evaluate(r#"{"version":1,"elements":[]}"#, &cmd, "").unwrap();
        let export = serde_json::from_value(
            json!({"group":"export-svg","args":{"id":imported.data["root"]}}),
        )
        .unwrap();
        let result = evaluate(&imported.content.unwrap(), &export, "").unwrap();
        assert!(result.content.is_none());
        assert!(result.data["markup"]
            .as_str()
            .unwrap()
            .contains("M0 0 L24 0"));
    }

    #[test]
    fn edits_text_ranges_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let layer = run(r#"{"version":1,"elements":[]}"#, json!({"op":"add","kind":"Text","page":"page-1"})).unwrap();
        let id = &layer.data["id"];
        let runs = json!([{"start":0,"end":2,"style":{"fontWeight":"700"}}]);
        let edit = run(&layer.content.unwrap(), json!({"op":"text","id":id,"text":"Hi!","runs":runs.to_string()})).unwrap();
        let changed = run(&edit.content.unwrap(), json!({"op":"text-range","id":id,"start":1,"end":3,"style":r##"{"color":"#abcdef"}"##})).unwrap();
        let info = run(&changed.content.unwrap(), json!({"op":"info","id":id})).unwrap();
        assert!(info.content.is_none());
        assert_eq!(info.data["text"], "Hi!");
        assert_eq!(info.data["runs"][1]["style"], json!({"color":"#abcdef","fontWeight":"700"}));
    }

    /// `JSON.stringify` writes half an emoji as an escape, and no Rust string can hold what it says.
    #[test]
    fn half_an_emoji_in_a_canvas_is_read_back_as_a_replacement_character() {
        let half = r"\ud83d";
        let raw = json!({
            "version": 1,
            "pages": [{"id": "p", "name": "Page HALF", "background": "#fff", "comments": [{"id": "c", "x": 0, "y": 0, "text": "Note HALF"}]}],
            "tokens": [{"id": "t", "kind": "Color", "name": "Token HALF", "value": "#fff"}],
            "elements": [
                {"id": "a", "page": "p", "parent": null, "name": "Name HALF", "kind": "Text", "text": "😀 HALF ESCAPED", "x": 0, "y": 0, "style": {},
                    "effects": [{"id": "f", "kind": "Fill", "enabled": true, "fields": {}}],
                    "runs": [{"start": 0, "end": 2, "style": {"fontFamily": "Inter HALF"}}]},
                {"id": "b", "page": "p", "parent": null, "name": "b", "kind": "React", "text": "", "code": "// HALF", "x": 0, "y": 0, "style": {}, "effects": []},
            ],
        })
        .to_string()
        .replace("HALF", half)
        .replace("ESCAPED", r"\\ud83d");
        let run = |command: Value| evaluate(&raw, &serde_json::from_value(command).unwrap(), "");
        let read = run(json!({"group": "read", "args": {}})).unwrap();
        assert!(read.content.is_none());
        let expected = json!({"id": "a", "name": "Name \u{fffd}", "text": "😀 \u{fffd} \\ud83d"});
        let told = |layer: &Value| json!({"id": layer["id"], "name": layer["name"], "text": layer["text"]});
        assert_eq!(told(&read.data["elements"][0]), expected);
        assert_eq!(read.data["elements"][0]["runs"][0]["style"]["fontFamily"], "Inter \u{fffd}");
        assert_eq!(read.data["elements"][1]["code"], "// \u{fffd}");
        assert_eq!(read.data["pages"][0]["name"], "Page \u{fffd}");
        assert_eq!(read.data["pages"][0]["comments"][0]["text"], "Note \u{fffd}");
        assert_eq!(read.data["tokens"][0]["name"], "Token \u{fffd}");
        let layer = |args: Value| run(json!({"group": "layer", "args": args}));
        assert_eq!(told(&layer(json!({"op": "tree"})).unwrap().data[0]), expected);
        assert_eq!(told(&layer(json!({"op": "find", "name": "Name*"})).unwrap().data[0]), expected);
        assert_eq!(told(&layer(json!({"op": "info", "id": "a"})).unwrap().data), expected);
        // An error that quotes the name used to reach the agent empty.
        let error = layer(json!({"op": "parent", "id": "b", "parent": "a"})).err().unwrap().to_string();
        assert!(error.contains("\"Name \u{fffd}\" is a Text layer"), "{error}");
        // Another layer's edit writes the broken text as the file had it.
        let edited = layer(json!({"op": "rename", "id": "b", "name": "c"})).unwrap().content.unwrap();
        assert_eq!(edited.matches(half).count(), raw.matches(half).count());
        assert!(edited.contains(r"😀 \ud83d \\ud83d"), "{edited}");
        assert!(validate_generation_target(&raw, Some("a"), Some("f")).is_ok());
        assert!(validate_generation_target(&raw, Some("a"), Some("gone")).is_err());
    }

    #[test]
    fn compiles_react_layers_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let add = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"React","page":"page-1","name":"Card"}),
        )
        .unwrap();
        let id = add.data["id"].clone();
        let doc = add.content.unwrap();
        let code = "import { motion } from \"motion/react\";\nexport default () => <motion.div animate={{ x: 4 }} />;\n";
        let edit = run(&doc, json!({"op":"code","id":id,"code":code})).unwrap();
        assert_eq!(edit.data["packages"], json!(["motion/react"]));
        let saved: Value = serde_json::from_str(&edit.content.unwrap()).unwrap();
        assert_eq!(saved["elements"][0]["code"], code);
        let broken = run(
            &doc,
            json!({"op":"code","id":id,"code":"export default () => <div>;"}),
        );
        let error = broken.err().unwrap().to_string();
        assert!(error.contains("Line 1:"), "{error}");
        // Sucrase recurses per nesting level; a real component nests far deeper than one div.
        let deep = format!(
            "export default () => {{ const f = {}1{}; return {}x{}; }};\n",
            "() => ({ a: [".repeat(60),
            "] })".repeat(60),
            "<div>".repeat(200),
            "</div>".repeat(200),
        );
        run(&doc, json!({"op":"code","id":id,"code":deep})).unwrap();
        let styled = run(&doc, json!({"op":"css","id":id,"css":".a{color:red}"})).unwrap();
        let styled = styled.content.unwrap();
        assert!(styled.contains(".a{color:red}"));
        let cleared = run(&styled, json!({"op":"css","id":id,"clear":true})).unwrap();
        assert!(!cleared.content.unwrap().contains("\"css\""));
        assert!(run(&doc, json!({"op":"css","id":id,"css":"é".repeat(262145)})).is_err());
        assert!(run(&doc, json!({"op":"css","id":id,"css":"","clear":true})).is_err());
    }

    #[test]
    fn a_document_past_the_quickjs_limits_is_outgrown() {
        let raw = format!(r#"{{"version":1,"elements":[{}{{}}]}}"#, "{},".repeat(6_000_000));
        let error = evaluate(&raw, &Cmd::Read(Default::default()), "").err().unwrap();
        assert!(error.is::<Outgrown>(), "{error}");
        // One long embedded image runs out inside its validating regexp, with a message of its own.
        let layer = json!({"id":"photo", "page":"page-1", "parent":null, "name":"Photo", "kind":"Rectangle",
            "text":"", "x":0, "y":0, "style":{}, "effects":[{"id":"fill", "kind":"Fill", "enabled":true,
            "fields":{"image":format!("data:image/png;base64,{}", "iVBORw0K".repeat(10 << 17))}}]});
        let raw = json!({"version":1, "elements":[layer]}).to_string();
        let error = evaluate(&raw, &Cmd::Read(Default::default()), "").err().unwrap();
        assert!(error.is::<Outgrown>(), "{error}");
        // A document's own fault still reads as that, never as a size problem.
        let error = evaluate(r#"{"version":2}"#, &Cmd::Read(Default::default()), "").err().unwrap();
        assert!(error.to_string().contains("Unsupported canvas format"), "{error}");
    }

    #[test]
    fn an_edit_refuses_damage_in_a_layer_it_leaves_alone_in_quickjs() {
        let run = |raw: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(raw, &cmd, "")
        };
        let mut raw = r#"{"version":1,"elements":[]}"#.to_owned();
        let mut ids = vec![];
        for d in ["M0 0L10 10", "M0 0C1.5 2 3 4 20 0.125ZM5 5L6 60"] {
            let added = run(&raw, json!({"op":"add","kind":"Vector","page":"page-1","path":d})).unwrap();
            ids.push(added.data["id"].clone());
            raw = added.content.unwrap();
        }
        let rename = json!({"op":"rename","id":ids[0],"name":"Renamed"});
        let sound: Value = serde_json::from_str(&raw).unwrap();
        let renamed = run(&raw, rename.clone()).unwrap().content.unwrap();
        let mut expected = sound.clone();
        expected["elements"][0]["name"] = json!("Renamed");
        assert_eq!(serde_json::from_str::<Value>(&renamed).unwrap(), expected);
        for (at, damage) in [
            ("/path/d", json!("M0 0 L")),
            ("/path/d", json!("M0 0 L20 60 ")),
            ("/path/d", json!("M0.1234 0 L20 60")),
            ("/path/width", json!(7)),
            ("/id", ids[0].clone()),
            ("/parent", json!("gone")),
            ("/page", json!("gone")),
            ("/style/width", json!("url(x)")),
        ] {
            let mut damaged = sound.clone();
            *damaged["elements"][1].pointer_mut(at).unwrap() = damage;
            assert!(run(&damaged.to_string(), rename.clone()).is_err(), "{at}: {damaged}");
        }
        assert!(run(&raw, json!({"op":"parent","id":ids[0],"parent":ids[1]})).is_err());
    }

    #[test]
    fn replaces_vector_geometry_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "").unwrap()
        };
        let add = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"Vector","page":"page-1","path":"m4 5h8","x":10}),
        );
        let replace = run(
            &add.content.unwrap(),
            json!({"op":"path","id":add.data["id"],"d":"m2 3v9"}),
        );
        let doc: Value = serde_json::from_str(&replace.content.unwrap()).unwrap();
        let l = &doc["elements"][0];
        let command = |group: &str, args: Value| {
            serde_json::from_value(json!({"group": group, "args": args})).unwrap()
        };
        let raw = doc.to_string();
        let resize = command(
            "layer",
            json!({"op":"resize","id":l["id"],"width":"4px","height":"18px"}),
        );
        let resized: Value =
            serde_json::from_str(&evaluate(&raw, &resize, "").unwrap().content.unwrap()).unwrap();
        assert_eq!(resized["elements"][0]["path"]["d"], "M0 0 L0 18");
        let set_color = |value: &str| {
            command(
                "effect",
                json!({"op":"set","layer":l["id"],"id":l["effects"][1]["id"],"field":"color","value":value}),
            )
        };
        assert!(evaluate(&raw, &set_color("oklch(55% 0.2 270)"), "").is_ok());
        assert!(evaluate(&raw, &set_color("url(external.svg)"), "").is_err());
        assert_eq!(l["x"], 16);
        assert_eq!(l["y"], 8);
        assert_eq!(
            l["path"],
            json!({"d":"M0 0 L0 9","width":1,"height":9,"fillRule":"nonzero"})
        );
    }

    #[tokio::test]
    async fn ending_a_turn_leaves_only_its_owners_previews_waiting() {
        let events = Arc::new(StdMutex::new(Vec::new()));
        let seen = events.clone();
        let sink = Sink::new(move |event, payload| {
            assert_eq!(event, "canvas_preview_changed");
            seen.lock().unwrap().push(payload["canvas"].clone());
        });
        let key = |name: &str| ("preview-test".to_owned(), String::new(), name.to_owned());
        for (name, owner, content) in [("Checkout", "owner-a", "draft"), ("Untouched", "owner-a", "saved"), ("Receipt", "owner-b", "draft")] {
            DRAFTS.lock().await.insert(key(name), Arc::new(drafting(owner, "saved", content, false, &sink)));
        }
        let waiting = |slot: &PreviewSlot| slot.waiting();
        let other = DRAFTS.lock().await.get(&key("Receipt")).unwrap().clone();
        let busy = other.writer.lock().await;
        tokio::time::timeout(Duration::from_secs(2), rest_previews("owner-a"))
            .await
            .unwrap();
        drop(busy);
        let left = DRAFTS.lock().await.get(&key("Checkout")).unwrap().clone();
        let token = waiting(&left).expect("the draft waits for the reader");
        assert!(waiting(&other).is_none());
        assert!(!DRAFTS.lock().await.contains_key(&key("Untouched")), "nothing to keep in a draft that changed nothing");
        assert_eq!(events.lock().unwrap().len(), 2);
        // A later turn that never touches the canvas leaves the reader's buttons as they were.
        rest_previews("owner-a").await;
        assert_eq!(waiting(&left), Some(token));
        assert_eq!(events.lock().unwrap().len(), 2);
        DRAFTS.lock().await.retain(|key, slot| key.0 != "preview-test" || !slot.end().unwrap());
    }

    /// The only blocking thread is held, so the edit stays at the diff for as long as the check takes.
    #[test]
    fn working_out_a_step_leaves_other_canvases_free() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .enable_time()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (release, held) = std::sync::mpsc::channel::<()>();
            tokio::task::spawn_blocking(move || held.recv());
            let key = (String::new(), String::new(), "Slow".to_owned());
            let mut edit = std::pin::pin!(commit(&key, "before".into(), "after".into(), None));
            std::future::poll_fn(|cx| {
                assert!(std::future::Future::poll(edit.as_mut(), cx).is_pending());
                std::task::Poll::Ready(())
            })
            .await;
            let free = tokio::time::timeout(Duration::from_secs(30), HISTORY.lock()).await.is_ok();
            drop(release);
            assert!(free, "a slow edit held every canvas's history");
        });
    }

    /// Runs `test` again in a process of its own, since the data directory is read once per process.
    /// Answers with that process's folder, or `None` in the one that only started it.
    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    fn in_own_home(test: &str) -> Result<Option<std::path::PathBuf>> {
        if let Some(base) = std::env::var_os("CARBON_CANVAS_TEST_HOME") {
            return Ok(Some(base.into()));
        }
        let base = std::env::temp_dir().join(format!("carbon-canvases-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(base.join("project"))?;
        let run = std::process::Command::new(std::env::current_exe()?)
            .args(["--exact", &format!("canvas_commands::preview_tests::{test}")])
            .env("HOME", &base)
            .env("CARBON_HOME", base.join("home"))
            .env("CARBON_CANVAS_TEST_HOME", &base)
            .output()?;
        std::fs::remove_dir_all(&base)?;
        let said = String::from_utf8_lossy(&run.stdout);
        assert!(run.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&run.stderr));
        Ok(None)
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test(flavor = "multi_thread")]
    async fn history_keeps_the_order_of_saves_and_never_outlives_its_canvas() -> Result<()> {
        let Some(base) = in_own_home("history_keeps_the_order_of_saves_and_never_outlives_its_canvas")? else {
            return Ok(());
        };
        let project = std::fs::canonicalize(base.join("project"))?.to_string_lossy().into_owned();
        crate::projects::add_project(&project).await?;
        let sink = Sink::new(|_, _| {});
        let run = |canvas: &str, command: Value| {
            let req: CanvasRequest = serde_json::from_value(json!({
                "project": project, "folder": "", "canvas": canvas, "revision": null, "command": command,
            })).unwrap();
            request(req, &sink)
        };
        let path = |canvas: &str| format!("{project}/canvases/{canvas}.canvas.json");
        let raw = |canvas: &str| std::fs::read_to_string(path(canvas)).unwrap();
        let token = |name: String| json!({"group":"token","args":{"op":"add","kind":"Color","name":name,"value":"#112233"}});
        let preview = |action: Value| json!({"group":"preview","args":{"session":"agent","action":action}});
        let draft = |name: String| preview(json!({"op":"token","args":{"op":"add","kind":"Color","name":name,"value":"#112233"}}));
        let create = || async { anyhow::Ok(run("", json!({"group":"create"})).await?["name"].as_str().unwrap().to_owned()) };

        // A draft's save and a direct edit take different locks, so they race for the same canvas.
        let name = create().await?;
        let canvas = name.as_str();
        let empty = raw(canvas);
        let mut saves = 0;
        for n in 0..15 {
            run(canvas, draft(format!("draft-{n}"))).await?;
            let (kept, one, two) = tokio::join!(
                run(canvas, preview(json!({"op":"save"}))),
                run(canvas, token(format!("one-{n}"))),
                run(canvas, token(format!("two-{n}"))),
            );
            saves += [&kept, &one, &two].iter().filter(|saved| saved.is_ok()).count();
            if kept.is_err() {
                run(canvas, preview(json!({"op":"cancel"}))).await?;
            }
        }
        assert!(saves >= 15, "{saves} saves");
        let last = raw(canvas);
        // Each undo checks the file it is handed, so one step out of order would be refused.
        for _ in 0..saves {
            run(canvas, json!({"group":"undo"})).await?;
        }
        assert_eq!(raw(canvas), empty);
        assert!(run(canvas, json!({"group":"undo"})).await.is_err());
        for _ in 0..saves {
            run(canvas, json!({"group":"redo"})).await?;
        }
        assert_eq!(raw(canvas), last);

        // A canvas deleted outside Carbon leaves its history behind, and a blank one matches its first step.
        let gone = create().await?;
        run(&gone, token("ghost".into())).await?;
        run(&gone, json!({"group":"undo"})).await?;
        std::fs::remove_file(path(&gone))?;
        let blank = create().await?;
        run(&blank, json!({"group":"rename","args":{"name":gone}})).await?;
        assert!(run(&gone, json!({"group":"redo"})).await.is_err());

        // Nor does restoring an archived canvas pick up what later used its name.
        run(&gone, json!({"group":"archive"})).await?;
        let blank = create().await?;
        run(&blank, json!({"group":"rename","args":{"name":gone}})).await?;
        run(&gone, token("ghost".into())).await?;
        run(&gone, json!({"group":"undo"})).await?;
        std::fs::remove_file(path(&gone))?;
        run(&gone, json!({"group":"restore"})).await?;
        assert!(run(&gone, json!({"group":"redo"})).await.is_err());
        assert_eq!(raw(&gone), empty);
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_canvas_the_layers_list_damaged_opens_repaired_and_undo_puts_it_back() -> Result<()> {
        let Some(base) = in_own_home("a_canvas_the_layers_list_damaged_opens_repaired_and_undo_puts_it_back")? else {
            return Ok(());
        };
        let project = std::fs::canonicalize(base.join("project"))?.to_string_lossy().into_owned();
        crate::projects::add_project(&project).await?;
        let sink = Sink::new(|_, _| {});
        let run = |canvas: &str, command: Value| {
            let req: CanvasRequest = serde_json::from_value(json!({
                "project": project, "folder": "", "canvas": canvas, "revision": null, "command": command,
            })).unwrap();
            request(req, &sink)
        };
        for (damaged, id, other) in [
            (include_str!("../../src/components/canvases/fixtures/damaged/dropped-on-rectangle.canvas.json"), "label", "over"),
            (include_str!("../../src/components/canvases/fixtures/damaged/frame-stored-twice.canvas.json"), "header", "side"),
        ] {
            let name = run("", json!({"group":"create"})).await?["name"].as_str().unwrap().to_owned();
            let path = format!("{project}/canvases/{name}.canvas.json");
            // An agent's own step from before the damage. Its undo no longer fits the file.
            run(&name, json!({"group":"token","args":{"op":"add","kind":"Color","name":"ink","value":"#112233"}})).await?;
            std::fs::write(&path, damaged)?;
            assert!(run(&name, json!({"group":"undo"})).await.is_err());

            let read = run(&name, json!({"group":"read"})).await?;
            assert!(!read["repaired"].as_array().unwrap().is_empty(), "{read}");
            assert_eq!(read["revision"], json!(revision(damaged)));
            assert_eq!(std::fs::read_to_string(&path)?, damaged, "reading changed the file");

            let refused = json!({"group":"layer","args":{"op":"parent","id":id,"parent":id}});
            assert!(run(&name, refused).await.is_err());
            assert_eq!(std::fs::read_to_string(&path)?, damaged, "a refused edit changed the file");

            let rename = json!({"group":"layer","args":{"op":"rename","id":id,"name":"Renamed"}});
            assert!(run(&name, rename).await?["repaired"].is_array());
            let sound = run(&name, json!({"group":"read"})).await?;
            assert!(sound.get("repaired").is_none(), "{sound}");
            run(&name, json!({"group":"undo"})).await?;
            assert_eq!(std::fs::read_to_string(&path)?, damaged);

            // A draft made on the damaged file, then one whose file is damaged under it.
            let preview = |action: Value| json!({"group":"preview","args":{"session":"agent","action":action}});
            let rename = |id: &str, name: &str| json!({"op":"layer","args":{"op":"rename","id":id,"name":name}});
            let named = |raw: &str, id: &str| {
                let doc: Value = serde_json::from_str(raw).unwrap();
                let found: Vec<_> = doc["elements"].as_array().unwrap().iter().filter(|l| l["id"] == id).map(|l| l["name"].clone()).collect();
                found
            };
            assert!(run(&name, preview(rename(id, "Drafted"))).await?["repaired"].is_array());
            assert_eq!(std::fs::read_to_string(&path)?, damaged, "a draft changed the file");
            run(&name, json!({"group":"layer","args":{"op":"rename","id":other,"name":"Mine"}})).await?;
            let beside = std::fs::read_to_string(&path)?;
            run(&name, preview(json!({"op":"save"}))).await?;
            let both = std::fs::read_to_string(&path)?;
            assert_eq!((named(&both, id), named(&both, other)), (vec![json!("Drafted")], vec![json!("Mine")]));
            assert!(run(&name, json!({"group":"read"})).await?.get("repaired").is_none());
            run(&name, json!({"group":"undo"})).await?;
            assert_eq!(std::fs::read_to_string(&path)?, beside);

            run(&name, preview(rename(id, "Again"))).await?;
            std::fs::write(&path, damaged)?;
            run(&name, preview(json!({"op":"save"}))).await?;
            assert_eq!(named(&std::fs::read_to_string(&path)?, id), vec![json!("Again")]);
            assert!(run(&name, json!({"group":"read"})).await?.get("repaired").is_none());
            run(&name, json!({"group":"undo"})).await?;
            assert_eq!(std::fs::read_to_string(&path)?, damaged);
        }
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_batch_is_one_save_and_one_undo_step_or_nothing() -> Result<()> {
        let Some(base) = in_own_home("a_batch_is_one_save_and_one_undo_step_or_nothing")? else {
            return Ok(());
        };
        let project = std::fs::canonicalize(base.join("project"))?.to_string_lossy().into_owned();
        std::fs::write(base.join("project/DESIGN.md"), "---\ncolors:\n  primary: '#667788'\n---\n")?;
        crate::projects::add_project(&project).await?;
        let saves = Arc::new(StdMutex::new(0));
        let seen = saves.clone();
        let sink = Sink::new(move |event, _| *seen.lock().unwrap() += usize::from(event == "canvas_changed"));
        let run = |canvas: &str, command: Value| {
            let req: CanvasRequest = serde_json::from_value(json!({
                "project": project, "folder": "", "canvas": canvas, "revision": null, "command": command,
            })).unwrap();
            request(req, &sink)
        };
        let canvas = run("", json!({"group":"create"})).await?["name"].as_str().unwrap().to_owned();
        let raw = || std::fs::read_to_string(format!("{project}/canvases/{canvas}.canvas.json")).unwrap();
        let empty = raw();
        *saves.lock().unwrap() = 0;
        let layer = |args: Value| json!({"group":"layer","args":args});
        let named = |name: &str, line: usize, command: Value| json!({"name": name, "line": line, "command": command});
        let batch = |edits: Value| json!({"group":"batch","args":{"edits":edits}});
        let card = named("card", 1, layer(json!({"op":"add","kind":"Frame","page":"page-1","name":"Card"})));
        let rename = |id: &str| json!({"line": 5, "command": layer(json!({"op":"rename","id":id,"name":"Cart"}))});
        let tokens = json!({"line": 3, "command": {"group":"token","args":{"op":"import","path":"DESIGN.md"}}});

        let reply = run(&canvas, batch(json!([card, tokens, rename("{card}")]))).await?;
        assert_eq!(*saves.lock().unwrap(), 1);
        assert_eq!(reply["data"]["ids"]["card"], reply["data"]["results"][0]["id"]);
        assert_eq!(reply["revision"], json!(revision(&raw())));
        assert!(raw().contains("Cart") && raw().contains("#667788"));
        run(&canvas, json!({"group":"undo"})).await?;
        assert_eq!(raw(), empty);

        *saves.lock().unwrap() = 0;
        let missing = json!({"line": 4, "command": {"group":"token","args":{"op":"import","path":"missing.md"}}});
        for (edits, said) in [
            (json!([card, tokens, rename("gone")]), "Edit 3 (line 5, layer rename) failed, so none were applied: Unknown Canvas ID: gone"),
            (json!([card, missing]), "Edit 2 (line 4, token import) failed, so none were applied: "),
            (json!([card, {"command": {"group":"undo"}}]), "Edit 2 (undo) failed, so none were applied: A batch takes"),
            (json!([]), "Write at least one edit"),
        ] {
            let error = run(&canvas, batch(edits)).await.unwrap_err().to_string();
            assert!(error.starts_with(said), "{error}");
        }
        assert_eq!((*saves.lock().unwrap(), raw()), (0, empty.clone()));

        // Past what Chromium takes, the batch stops at that file rather than reading the rest.
        std::fs::write(base.join("project/photo.png"), vec![0; 5 << 20])?;
        let photo = json!({"command": {"group":"effect","args":{"op":"image","layer":"a","id":"b","path":"photo.png"}}});
        let error = run(&canvas, batch(json!(vec![photo; 40]))).await.unwrap_err().to_string();
        assert!(error.starts_with("Edit 15 (effect image) failed, so none were applied: With this file, the batch's files are too large together."), "{error}");

        // In a draft: nothing saved until `save`, a failure leaves the draft as it was.
        let preview = |action: Value| run(&canvas, json!({"group":"preview","args":{"session":"agent","action":action}}));
        let drafted = preview(json!({"op":"batch","args":{"edits":[card, rename("{card}")]}})).await?;
        let id = drafted["data"]["ids"]["card"].as_str().unwrap();
        let failed = preview(json!({"op":"batch","args":{"edits":[rename(id), rename("gone")]}})).await.unwrap_err().to_string();
        assert!(failed.starts_with("Edit 2 (line 5, layer rename) failed"), "{failed}");
        assert_eq!(preview(json!({"op":"read"})).await?["revision"], drafted["revision"]);
        assert_eq!(raw(), empty);
        preview(json!({"op":"save"})).await?;
        assert!(raw().contains("Cart"));
        run(&canvas, json!({"group":"undo"})).await?;
        assert_eq!(raw(), empty);
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn an_unfinished_draft_waits_for_the_reader_or_its_agent() -> Result<()> {
        use crate::events::ApprovalPolicy;
        use crate::store::{self, SessionIndexItem, SessionStatus};
        let Some(base) = in_own_home("an_unfinished_draft_waits_for_the_reader_or_its_agent")? else {
            return Ok(());
        };
        let project = std::fs::canonicalize(base.join("project"))?.to_string_lossy().into_owned();
        crate::projects::add_project(&project).await?;
        let sink = Sink::new(|_, _| {});
        for id in ["agent-a", "agent-b"] {
            store::append_session_index_item(SessionIndexItem::new(
                id, crate::harness::Harness::ClaudeCode, &project, &project, None, None,
                "task", crate::models::ModelId::new("opus"), None, ApprovalPolicy::Auto, false, None,
            )).await?;
        }
        let start = |id: &'static str| store::set_session_status(id, SessionStatus::InProgress);
        // A turn's end in the session layer's order: drafts, then the git snapshot, then the status.
        let end = |id: &'static str, snapshot: u64| {
            let sink = &sink;
            async move {
                rest_previews(id).await;
                tokio::time::sleep(Duration::from_millis(snapshot)).await;
                crate::session::publish_status(id, SessionStatus::Completed, sink).await;
            }
        };
        let run = |canvas: &str, command: Value| {
            let req: CanvasRequest = serde_json::from_value(json!({
                "project": project, "folder": "", "canvas": canvas, "revision": null, "command": command,
            })).unwrap();
            request(req, &sink)
        };
        let preview = |canvas: &str, id: &str, action: Value| run(canvas, json!({"group":"preview","args":{"session":id,"action":action}}));
        let token = |name: &str| json!({"op":"token","args":{"op":"add","kind":"Color","name":name,"value":"#112233"}});
        let save = || json!({"op":"save"});
        let shown = |canvas: &str| {
            let read = editor_document(project.clone(), String::new(), canvas.to_owned(), false, true, true, false, None, None, false);
            async move { read.await.map_err(|_| anyhow!("Could not read the canvas")) }
        };
        let waiting = |canvas: &str| {
            let read = shown(canvas);
            async move { read.await.map(|reply| reply["waiting"].as_str().map(str::to_owned)) }
        };
        let answer = |canvas: &str, waiting: &str, keep| settle_draft(project.clone(), String::new(), canvas.to_owned(), waiting.to_owned(), keep, &sink);
        let raw = |canvas: &str| std::fs::read_to_string(format!("{project}/canvases/{canvas}.canvas.json")).unwrap();
        let name = run("", json!({"group":"create"})).await?["name"].as_str().unwrap().to_owned();
        let canvas = name.as_str();
        let empty = raw(canvas);

        // Tokens and pages join the draft, and nothing is saved until the reader answers.
        start("agent-a").await?;
        preview(canvas, "agent-a", token("accent")).await?;
        let page = preview(canvas, "agent-a", json!({"op":"page","args":{"op":"add","name":"Checkout"}})).await?;
        let layer = json!({"op":"layer","args":{"op":"add","kind":"Frame","page":page["data"]["id"],"name":"Cart"}});
        preview(canvas, "agent-a", layer).await?;
        assert_eq!(waiting(canvas).await?, None);
        let refused = preview(canvas, "agent-b", token("other")).await.unwrap_err().to_string();
        assert!(refused.contains("Another agent is previewing"), "{refused}");
        end("agent-a", 0).await;
        assert_eq!(raw(canvas), empty);
        let left = waiting(canvas).await?.expect("the turn left its draft");
        let draft = shown(canvas).await?["preview"].as_str().unwrap().to_owned();
        assert!(draft.contains("accent") && draft.contains("Checkout") && draft.contains("Cart"));
        // The reader's other drafts are not another agent's to take.
        start("agent-b").await?;
        let refused = preview(canvas, "agent-b", token("other")).await.unwrap_err().to_string();
        assert!(refused.contains("Ask the user to choose Keep or Discard"), "{refused}");
        assert!(refused.contains("--session agent-a cancel"), "{refused}");

        // The same agent picks it up by reading it, which takes the reader's buttons away.
        start("agent-a").await?;
        assert_eq!(waiting(canvas).await?, Some(left.clone()));
        preview(canvas, "agent-a", json!({"op":"read"})).await?;
        assert_eq!(waiting(canvas).await?, None);
        let refused = answer(canvas, &left, true).await.unwrap_err().to_string();
        assert!(refused.contains("continued this draft"), "{refused}");
        preview(canvas, "agent-a", token("second")).await?;
        end("agent-a", 0).await;
        let again = waiting(canvas).await?.unwrap();
        assert_ne!(again, left);

        // Keep is one step, back to exactly the canvas the draft began on.
        answer(canvas, &again, true).await?;
        assert!(raw(canvas).contains("second") && raw(canvas).contains("Cart"));
        assert_eq!(shown(canvas).await?, json!(raw(canvas)));
        assert!(answer(canvas, &again, true).await.is_err());
        run(canvas, json!({"group":"undo"})).await?;
        assert_eq!(raw(canvas), empty);

        // Discard touches no file and frees the canvas.
        start("agent-a").await?;
        preview(canvas, "agent-a", token("dropped")).await?;
        end("agent-a", 0).await;
        answer(canvas, &waiting(canvas).await?.unwrap(), false).await?;
        assert_eq!(shown(canvas).await?, json!(empty));
        let refused = preview(canvas, "agent-a", save()).await.unwrap_err().to_string();
        assert!(refused.contains("may have kept or discarded it"), "{refused}");

        // A command that fits between the turn's end and its status still reads a running turn.
        start("agent-a").await?;
        rest_previews("agent-a").await;
        preview(canvas, "agent-a", token("between")).await?;
        assert_eq!(waiting(canvas).await?, None);
        crate::session::publish_status("agent-a", SessionStatus::Completed, &sink).await;
        answer(canvas, &waiting(canvas).await?.expect("the board stayed locked"), false).await?;
        // And wherever the status lands inside one, its draft ends up waiting.
        for snapshot in (0..250).step_by(25) {
            start("agent-a").await?;
            let (_, drafted) = tokio::join!(end("agent-a", snapshot), preview(canvas, "agent-a", token("racing")));
            drafted?;
            let left = waiting(canvas).await?.unwrap_or_else(|| panic!("a status {snapshot}ms in left the board locked"));
            answer(canvas, &left, false).await?;
        }

        // The agent can also save it itself in a later turn.
        start("agent-a").await?;
        preview(canvas, "agent-a", token("later")).await?;
        end("agent-a", 0).await;
        start("agent-a").await?;
        preview(canvas, "agent-a", save()).await?;
        assert!(raw(canvas).contains("later"));

        // A canvas edited under a draft keeps both, whether the draft waits or its agent goes on.
        let direct = |name: &str| run(canvas, json!({"group":"token","args":{"op":"add","kind":"Color","name":name,"value":"#445566"}}));
        preview(canvas, "agent-a", token("late")).await?;
        direct("under it").await?;
        let both = |doc: &str, names: &[&str]| names.iter().all(|name| doc.contains(&format!("\"{name}\"")));
        assert!(both(shown(canvas).await?["preview"].as_str().unwrap(), &["late", "under it"]));
        preview(canvas, "agent-a", token("later still")).await?;
        end("agent-a", 0).await;
        let left = waiting(canvas).await?.unwrap();
        direct("while it waits").await?;
        assert_eq!(waiting(canvas).await?, Some(left.clone()), "the reader's buttons still answer this draft");
        assert!(preview(canvas, "agent-b", token("fresh")).await.is_err(), "it can still be kept, so it is not another agent's to replace");
        assert!(!both(&raw(canvas), &["late"]));
        let edited = raw(canvas);
        answer(canvas, &left, true).await?;
        assert!(both(&raw(canvas), &["under it", "while it waits", "late", "later still"]));
        run(canvas, json!({"group":"undo"})).await?;
        assert_eq!(raw(canvas), edited, "one undo takes back the draft and nothing of the reader's");
        // And its agent's own save, straight after an edit nothing has read yet.
        start("agent-a").await?;
        preview(canvas, "agent-a", token("mine")).await?;
        direct("unread").await?;
        let saved = preview(canvas, "agent-a", save()).await?;
        assert!(both(&raw(canvas), &["mine", "unread"]));
        assert_eq!(saved["revision"], revision(&raw(canvas)));

        // A batch drafts beside the reader's edits too, on the draft as merged with them.
        let batch = |names: [&str; 2]| json!({"op":"batch","args":{"edits": names.map(|name| json!({
            "command": {"group":"token","args":{"op":"add","kind":"Color","name":name,"value":"#112233"}},
        }))}});
        preview(canvas, "agent-a", token("before the batch")).await?;
        direct("under the batch").await?;
        preview(canvas, "agent-a", batch(["batched one", "batched two"])).await?;
        direct("after the batch").await?;
        let edited = raw(canvas);
        assert!(!both(&edited, &["batched one"]) && !both(&edited, &["before the batch"]));
        let all = ["before the batch", "under the batch", "batched one", "batched two", "after the batch"];
        assert!(both(shown(canvas).await?["preview"].as_str().unwrap(), &all));
        preview(canvas, "agent-a", save()).await?;
        assert!(both(&raw(canvas), &all));
        run(canvas, json!({"group":"undo"})).await?;
        assert_eq!(raw(canvas), edited, "the draft is one step, over the reader's edits");

        // Stop leaves the draft to the reader and refuses the agent, even once it is answered.
        let stop = |canvas: &str| stop_draft(project.clone(), String::new(), canvas.to_owned());
        preview(canvas, "agent-a", token("halted")).await?;
        stop(canvas).await?;
        let left = waiting(canvas).await?.expect("a stopped draft waits for the reader");
        for command in [token("more"), batch(["more", "still more"]), json!({"op":"read"}), save(), json!({"op":"cancel"})] {
            let refused = preview(canvas, "agent-a", command).await.unwrap_err().to_string();
            assert!(refused.contains("The user stopped this draft"), "{refused}");
        }
        assert_eq!(waiting(canvas).await?, Some(left.clone()));
        answer(canvas, &left, false).await?;
        for command in [token("again"), batch(["again", "and again"])] {
            assert!(preview(canvas, "agent-a", command).await.is_err());
        }
        assert!(waiting(canvas).await?.is_none() && !raw(canvas).contains("halted"));
        assert!(stop(canvas).await.is_err(), "nothing is left to stop");
        // The next turn drafts as before.
        end("agent-a", 0).await;
        start("agent-a").await?;
        preview(canvas, "agent-a", token("again")).await?;
        // A command already running when the reader stops it adds nothing.
        let slot = DRAFTS.lock().await.values().next().unwrap().clone();
        let before = slot.held().unwrap().note.content.clone();
        let (_, ended) = tokio::join!(preview(canvas, "agent-a", token("in flight")), async {
            while slot.writer.try_lock().is_ok() {
                tokio::task::yield_now().await;
            }
            stop(canvas).await
        });
        ended?;
        assert_eq!(slot.held().unwrap().note.content, before);
        answer(canvas, &waiting(canvas).await?.unwrap(), false).await?;
        end("agent-a", 0).await;
        assert!(STOPPED.lock().unwrap().is_empty());

        // Stop beats a save that is already past every other check.
        start("agent-a").await?;
        preview(canvas, "agent-a", token("overtaken")).await?;
        let history = HISTORY.lock().await;
        let (saved, ended) = {
            let slot = DRAFTS.lock().await.values().next().unwrap().clone();
            let stopping = async {
                while slot.writer.try_lock().is_ok() {
                    tokio::task::yield_now().await;
                }
                // Long enough for the save to reach the lock it needs, held above.
                tokio::time::sleep(Duration::from_millis(300)).await;
                let stop = stop(canvas);
                tokio::pin!(stop);
                assert!(tokio::time::timeout(Duration::from_millis(50), &mut stop).await.is_err());
                drop(history);
                stop.await
            };
            tokio::join!(preview(canvas, "agent-a", save()), stopping)
        };
        ended?;
        let refused = saved.unwrap_err().to_string();
        assert!(refused.contains("The user stopped this draft"), "{refused}");
        assert!(!raw(canvas).contains("overtaken"));
        answer(canvas, &waiting(canvas).await?.expect("the stopped draft is the reader's"), true).await?;
        assert!(raw(canvas).contains("overtaken"), "a stop never refuses the reader's Keep");
        end("agent-a", 0).await;

        // A stop follows its canvas through a rename, a move and the removal of its folder, and
        // leaves the old name to whichever canvas takes it next.
        let at = |folder: &'static str, canvas: &str, command: Value| {
            let req: CanvasRequest = serde_json::from_value(json!({
                "project": project, "folder": folder, "canvas": canvas, "revision": null, "command": command,
            })).unwrap();
            request(req, &sink)
        };
        let drafts = |folder: &'static str, canvas: &str| at(folder, canvas, json!({"group":"preview","args":{"session":"agent-a","action":token("moved")}}));
        let refused = |result: Result<Value>| result.is_err_and(|err| err.to_string().contains("The user stopped this draft"));
        for how in ["rename", "move", "folder", "answered"] {
            let name = run("", json!({"group":"create"})).await?["name"].as_str().unwrap().to_owned();
            let first = name.as_str();
            start("agent-a").await?;
            let (folder, old, new) = match how {
                "rename" | "answered" => ("", first.to_owned(), format!("{first} renamed")),
                _ => {
                    at("", "", json!({"group":"folder","args":{"name":"Kit"}})).await.ok();
                    if how == "folder" {
                        at("", first, json!({"group":"move","args":{"destination":"Kit"}})).await?;
                    }
                    (if how == "folder" { "Kit" } else { "" }, first.to_owned(), first.to_owned())
                }
            };
            drafts(folder, &old).await?;
            stop_draft(project.clone(), folder.into(), old.clone()).await?;
            if how == "answered" {
                let left = waiting(&old).await?.unwrap();
                answer(&old, &left, false).await?;
            }
            let landed = match how {
                "move" => {
                    at("", &old, json!({"group":"move","args":{"destination":"Kit"}})).await?;
                    "Kit"
                }
                "folder" => {
                    remove_folder(project.clone(), "Kit".into(), &sink).await.map_err(|_| anyhow!("Could not remove the folder"))?;
                    ""
                }
                _ => {
                    at("", &old, json!({"group":"rename","args":{"name":new}})).await?;
                    ""
                }
            };
            assert!(refused(drafts(landed, &new).await), "{how}: the agent drafts on after a stop");
            assert!(!stopped(&(project.clone(), folder.into(), old.clone()), "agent-a"), "{how}: the old name is still stopped");
            assert!(stopped(&(project.clone(), landed.into(), new.clone()), "agent-a"), "{how}");
            end("agent-a", 0).await;
            assert!(STOPPED.lock().unwrap().is_empty(), "{how}");
            at(landed, &new, json!({"group":"archive"})).await?;
        }

        // Renamed, then its session settled and deleted: the draft stays the reader's to answer.
        start("agent-a").await?;
        preview(canvas, "agent-a", token("orphan")).await?;
        end("agent-a", 0).await;
        run(canvas, json!({"group":"rename","args":{"name":"Shop"}})).await?;
        crate::session::manager().settle("agent-a").await?;
        crate::session::manager().delete("agent-a").await?;
        answer("Shop", &waiting("Shop").await?.unwrap(), true).await?;
        assert!(raw("Shop").contains("orphan"));

        // A session deleted mid-turn leaves its draft too.
        preview("Shop", "agent-b", token("cut short")).await?;
        crate::session::manager().delete("agent-b").await?;
        assert!(waiting("Shop").await?.is_some());
        // No turn will end a draft made from a terminal, so it waits once that has gone quiet.
        preview("Shop", "agent-b", token("terminal")).await?;
        assert!(waiting("Shop").await?.is_none());
        tokio::time::sleep(drafting::QUIET + Duration::from_millis(500)).await;
        assert!(waiting("Shop").await?.is_some());
        run("Shop", json!({"group":"archive"})).await?;
        assert!(DRAFTS.lock().await.is_empty());
        assert_eq!(std::fs::read_dir(base.join("home/canvas-drafts"))?.count(), 0, "a draft that ended left files behind");
        Ok(())
    }

    /// One project with a server that can be stopped and started again.
    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    struct Restarts {
        project: String,
        dir: PathBuf,
        sink: Sink,
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    impl Restarts {
        async fn new(base: &std::path::Path) -> Result<Self> {
            let project = std::fs::canonicalize(base.join("project"))?.to_string_lossy().into_owned();
            crate::projects::add_project(&project).await?;
            crate::store::append_session_index_item(crate::store::SessionIndexItem::new(
                "agent", crate::harness::Harness::ClaudeCode, &project, &project, None, None,
                "task", crate::models::ModelId::new("opus"), None, crate::events::ApprovalPolicy::Auto, false, None,
            )).await?;
            Ok(Restarts { project, dir: base.join("home/canvas-drafts"), sink: Sink::new(|_, _| {}) })
        }

        async fn run(&self, folder: &str, canvas: &str, command: Value) -> Result<Value> {
            let req: CanvasRequest = serde_json::from_value(json!({
                "project": self.project, "folder": folder, "canvas": canvas, "revision": null, "command": command,
            }))?;
            request(req, &self.sink).await
        }

        fn token(name: &str) -> Value {
            json!({"op":"add","kind":"Color","name":name,"value":"#112233"})
        }

        async fn direct(&self, canvas: &str, name: &str) -> Result<Value> {
            self.run("", canvas, json!({"group":"token","args":Self::token(name)})).await
        }

        async fn preview(&self, session: &str, canvas: &str, name: &str) -> Result<Value> {
            let action = json!({"op":"token","args":Self::token(name)});
            self.run("", canvas, json!({"group":"preview","args":{"session":session,"action":action}})).await
        }

        /// A turn that drafts and ends there.
        async fn draft(&self, canvas: &str, name: &str) -> Result<()> {
            self.preview("agent", canvas, name).await?;
            rest_previews("agent").await;
            Ok(())
        }

        /// A canvas called `name`, blank or with a token of its own.
        async fn canvas(&self, name: &str, holds: Option<&str>) -> Result<()> {
            let made = self.run("", "", json!({"group":"create"})).await?["name"].as_str().unwrap().to_owned();
            self.run("", &made, json!({"group":"rename","args":{"name":name}})).await?;
            if let Some(token) = holds {
                self.direct(name, token).await?;
            }
            Ok(())
        }

        fn path(&self, canvas: &str) -> PathBuf {
            format!("{}/canvases/{canvas}.canvas.json", self.project).into()
        }

        fn raw(&self, canvas: &str) -> String {
            std::fs::read_to_string(self.path(canvas)).unwrap()
        }

        /// Everything a killed server loses, then what the next one does as it starts.
        async fn restart(&self) {
            DRAFTS.lock().await.clear();
            STOPPED.lock().unwrap().clear();
            *HISTORY.lock().await = Default::default();
            joining::forget();
            restore_drafts(self.sink.clone()).await;
        }

        /// What a board that holds the canvas at `known` and a draft over it is sent.
        async fn sent(&self, known: &str, draft: &str) -> Result<Value> {
            editor_document(self.project.clone(), String::new(), "Home".into(), false, true, true, true, Some(revision(known)), Some(revision(draft)), false)
                .await
                .map_err(|_| anyhow!("Could not read the canvas"))
        }

        async fn shown(&self, folder: &str, canvas: &str) -> Result<Value> {
            editor_document(self.project.clone(), folder.into(), canvas.into(), false, true, true, false, None, None, false)
                .await
                .map_err(|_| anyhow!("Could not read the canvas"))
        }

        /// The board saves what the reader did, compressed as it sends a large canvas.
        async fn edit(&self, canvas: &str, content: &str, gzip: bool) -> Result<()> {
            let raw = self.raw(canvas);
            let (previous, content) = if gzip {
                let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
                std::io::Write::write_all(&mut encoder, content.as_bytes())?;
                (revision(&raw), STANDARD.encode(encoder.finish()?))
            } else {
                (raw, content.to_owned())
            };
            save_editor_document(self.project.clone(), String::new(), canvas.into(), previous, content, gzip, false)
                .await
                .map_err(|_| anyhow!("Could not save"))
        }

        /// The draft on a canvas, with the reader's buttons beside it.
        async fn offered(&self, folder: &str, canvas: &str) -> Option<String> {
            let shown = self.shown(folder, canvas).await.unwrap();
            shown["waiting"].as_str()?;
            Some(shown["preview"].as_str().expect("a draft offered can be kept").to_owned())
        }

        async fn answer(&self, folder: &str, canvas: &str, keep: bool) -> Result<()> {
            let waiting = self.shown(folder, canvas).await?["waiting"].as_str().context("nothing waits")?.to_owned();
            settle_draft(self.project.clone(), folder.into(), canvas.into(), waiting, keep, &self.sink).await
        }

        fn files(&self) -> Vec<PathBuf> {
            let mut files: Vec<_> = std::fs::read_dir(&self.dir).unwrap().map(|entry| entry.unwrap().path()).collect();
            files.sort();
            files
        }

        fn notes(&self) -> Vec<PathBuf> {
            self.files().into_iter().filter(|file| file.extension().is_some_and(|ext| ext == "json")).collect()
        }

        /// Start over with no draft anywhere.
        async fn clear(&self) {
            for file in self.files() {
                std::fs::remove_file(file).unwrap();
            }
            self.restart().await;
        }
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    fn has(doc: &str, names: &[&str]) -> bool {
        names.iter().all(|name| doc.contains(&format!("\"{name}\"")))
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_board_catches_up_with_a_draft_across_restarts() -> Result<()> {
        use steps::tests::caught_up_by;
        let Some(base) = in_own_home("a_board_catches_up_with_a_draft_across_restarts")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        at.canvas("Home", Some("own")).await?;
        let saved = at.raw("Home");
        at.draft("Home", "first").await?;
        let first = at.offered("", "Home").await.unwrap();
        // Focusing the window sends no draft again, from the server that made it or the next one.
        for _ in 0..2 {
            let reply = at.sent(&saved, &first).await?;
            assert_eq!(reply["steps"]["patches"], "[]", "{reply}");
            assert!(reply["unchanged"] == true && reply["waiting"].is_string() && reply.get("preview").is_none() && reply.to_string().len() < 400, "{reply}");
            at.restart().await;
        }
        // The next server knows how the draft goes on, and not how it came about.
        at.preview("agent", "Home", "second").await?;
        let second = at.shown("", "Home").await?["preview"].as_str().unwrap().to_owned();
        let reply = at.sent(&saved, &first).await?;
        assert_eq!(reply["steps"]["from"], revision(&first).as_str());
        assert_eq!(caught_up_by(&reply, &[&first]), second);
        at.restart().await;
        assert_eq!(caught_up_by(&at.sent(&saved, &first).await?, &[&saved, &first]), second);
        // A canvas saved before the board's first read after a restart takes the draft along.
        at.direct("Home", "beside").await?;
        let moved = at.raw("Home");
        let merged = caught_up_by(&at.sent(&moved, &second).await?, &[&moved, &second]);
        assert!(has(&merged, &["own", "first", "second", "beside"]));
        assert_eq!(at.shown("", "Home").await?["preview"], merged.as_str());
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_draft_outlives_its_server_until_it_is_answered() -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let Some(base) = in_own_home("a_draft_outlives_its_server_until_it_is_answered")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        at.canvas("Home", None).await?;
        let blank = at.raw("Home");

        at.draft("Home", "first").await?;
        at.draft("Home", "second").await?;
        let before = at.shown("", "Home").await?;
        assert!(before["waiting"].is_string());
        assert_eq!(at.files().len(), 3, "a note, the canvas and the draft, and nothing of the draft before");
        for file in at.files() {
            assert_eq!(file.metadata()?.permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(std::fs::read_dir(format!("{}/canvases", at.project))?.count(), 1, "nothing beside the canvas");
        for _ in 0..2 {
            at.restart().await;
            assert_eq!(at.shown("", "Home").await?, before, "the same draft, answered by the same buttons");
        }
        // Its agent can go on with it, and one turn ending there leaves it waiting again.
        at.draft("Home", "third").await?;
        at.restart().await;
        assert!(has(&at.offered("", "Home").await.unwrap(), &["first", "second", "third"]));
        assert_eq!(at.raw("Home"), blank);

        at.answer("", "Home", true).await?;
        assert!(has(&at.raw("Home"), &["first", "second", "third"]) && at.files().is_empty());
        at.restart().await;
        assert!(at.offered("", "Home").await.is_none());

        at.draft("Home", "unwanted").await?;
        at.restart().await;
        at.answer("", "Home", false).await?;
        assert!(at.files().is_empty());
        at.restart().await;
        assert!(at.offered("", "Home").await.is_none() && !has(&at.raw("Home"), &["unwanted"]));

        // A turn still drafting when its server died.
        use crate::store::{self, SessionStatus};
        store::set_session_status("agent", SessionStatus::InProgress).await?;
        at.preview("agent", "Home", "cut off").await?;
        assert!(at.offered("", "Home").await.is_none());
        store::reset_in_progress_sessions().await?;
        at.restart().await;
        assert!(has(&at.offered("", "Home").await.unwrap(), &["cut off"]));

        // The canvas moves by Carbon's own hand, before the restart and after.
        at.run("", "Home", json!({"group":"rename","args":{"name":"Shop"}})).await?;
        at.restart().await;
        assert!(has(&at.offered("", "Shop").await.unwrap(), &["cut off"]));
        at.run("", "", json!({"group":"folder","args":{"name":"Kit"}})).await?;
        at.run("", "Shop", json!({"group":"move","args":{"destination":"Kit"}})).await?;
        at.restart().await;
        assert!(has(&at.offered("Kit", "Shop").await.unwrap(), &["cut off"]));
        at.run("Kit", "Shop", json!({"group":"archive"})).await?;
        assert!(at.files().is_empty());

        // An agent of another machine may still be drafting, whatever became of this server.
        at.canvas("Far", None).await?;
        at.preview("elsewhere", "Far", "from afar").await?;
        at.restart().await;
        let shown = at.shown("", "Far").await?;
        assert!(has(shown["preview"].as_str().unwrap(), &["from afar"]) && shown["waiting"].is_null());
        at.preview("elsewhere", "Far", "and on").await?;
        tokio::time::sleep(drafting::QUIET + Duration::from_millis(500)).await;
        assert!(has(&at.offered("", "Far").await.unwrap(), &["from afar", "and on"]));
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_draft_comes_back_only_on_its_own_canvas() -> Result<()> {
        use std::fs;
        let Some(base) = in_own_home("a_draft_comes_back_only_on_its_own_canvas")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        // Git, and most editors, replace a file. Others write into it.
        let replace = |canvas: &str, content: &str| {
            fs::write(base.join("new"), content).unwrap();
            fs::rename(base.join("new"), at.path(canvas)).unwrap();
        };
        at.canvas("Home", Some("home")).await?;
        at.canvas("Shop", Some("shop")).await?;
        let (home, shop) = (at.raw("Home"), at.raw("Shop"));
        let edited = home.replace("#112233", "#445566");
        assert_ne!(edited, home);

        // Edited by hand or by Git: both changes are in the draft that comes back.
        for in_place in [true, false] {
            at.draft("Home", "drafted").await?;
            if in_place { fs::write(at.path("Home"), &edited)? } else { replace("Home", &edited) }
            at.restart().await;
            let offered = at.offered("", "Home").await.unwrap();
            assert!(has(&offered, &["drafted", "#445566"]), "{offered}");
            at.restart().await;
            assert_eq!(at.offered("", "Home").await.unwrap(), offered);
            assert_eq!(at.raw("Home"), edited);
            at.answer("", "Home", false).await?;
            fs::write(at.path("Home"), &home)?;
        }

        // Gone, or another canvas under its name: nothing is offered, and the draft waits on disk for its own.
        let blank = "{\n  \"version\": 1,\n  \"elements\": []\n}\n";
        at.draft("Home", "drafted").await?;
        for (how, other) in [("deleted", None), ("replaced", Some(shop.as_str())), ("blanked", Some(blank)), ("damaged", Some("<<<<<<< ours"))] {
            fs::remove_file(at.path("Home"))?;
            if let Some(other) = other {
                fs::write(at.path("Home"), other)?;
            }
            at.restart().await;
            assert!(DRAFTS.lock().await.is_empty(), "{how}");
            assert_eq!(at.files().len(), 3, "{how}");
            replace("Home", &home);
            at.restart().await;
            assert!(at.offered("", "Home").await.is_some(), "{how}, then back as another branch would bring it");
        }
        fs::write(at.path("Home"), &shop)?;
        at.restart().await;
        assert!(at.offered("", "Home").await.is_none(), "copied over in place");
        fs::write(at.path("Home"), &home)?;
        at.restart().await;

        // Renamed and moved by hand, edited on the way, with a canvas of the same name elsewhere.
        at.draft("Shop", "for the shop").await?;
        fs::create_dir_all(format!("{}/canvases/Kit/Deep", at.project))?;
        fs::write(at.path("Kit/Shop"), &shop)?;
        fs::rename(at.path("Home"), at.path("Kit/Deep/Shop"))?;
        fs::write(at.path("Kit/Deep/Shop"), &edited)?;
        at.restart().await;
        assert!(has(&at.offered("Kit/Deep", "Shop").await.unwrap(), &["drafted", "#445566"]));
        assert!(has(&at.offered("", "Shop").await.unwrap(), &["for the shop"]));
        assert!(at.offered("Kit", "Shop").await.is_none());
        // Two canvases that swap names keep their own drafts.
        fs::rename(at.path("Kit/Deep/Shop"), base.join("aside"))?;
        fs::rename(at.path("Shop"), at.path("Kit/Deep/Shop"))?;
        fs::rename(base.join("aside"), at.path("Shop"))?;
        at.restart().await;
        assert!(has(&at.offered("", "Shop").await.unwrap(), &["drafted"]));
        assert!(has(&at.offered("Kit/Deep", "Shop").await.unwrap(), &["for the shop"]));
        assert_eq!(at.notes().len(), 2);
        // Archived by hand, and brought back.
        fs::create_dir_all(format!("{}/canvases/.archive", at.project))?;
        fs::rename(at.path("Shop"), at.path(".archive/Shop"))?;
        at.restart().await;
        assert_eq!(DRAFTS.lock().await.len(), 1);
        fs::rename(at.path(".archive/Shop"), at.path("Shop"))?;
        at.restart().await;
        assert!(at.offered("", "Shop").await.is_some());

        // A project detached or away for now, and one whose canvases are gone for good.
        crate::projects::remove_project(&at.project).await?;
        at.restart().await;
        assert!(at.shown("", "Shop").await.is_err());
        crate::projects::add_project(&at.project).await?;
        assert!(at.offered("", "Shop").await.is_some());
        fs::rename(&at.project, base.join("away"))?;
        at.restart().await;
        assert!(DRAFTS.lock().await.is_empty());
        for note in at.notes() {
            fs::File::open(note)?.set_modified(std::time::SystemTime::now() - Duration::from_secs(29 * 86400))?;
        }
        at.restart().await;
        assert_eq!(at.files().len(), 6);
        fs::File::open(&at.notes()[0])?.set_modified(std::time::SystemTime::now() - Duration::from_secs(31 * 86400))?;
        at.restart().await;
        assert_eq!(at.files().len(), 3, "a month without its canvas is long enough");
        fs::rename(base.join("away"), &at.project)?;
        at.clear().await;

        // A blank canvas has nothing to be told by but its file.
        at.canvas("Blank", None).await?;
        at.draft("Blank", "on nothing").await?;
        fs::write(at.path("Blank"), &shop)?;
        at.restart().await;
        assert!(at.offered("", "Blank").await.is_some(), "written into, as an editor does");
        at.answer("", "Blank", false).await?;
        fs::write(at.path("Blank"), blank)?;
        at.draft("Blank", "on nothing").await?;
        for other in [&shop, blank] {
            fs::remove_file(at.path("Blank"))?;
            fs::write(at.path("Blank"), other)?;
            at.restart().await;
            assert!(at.offered("", "Blank").await.is_none(), "another canvas made under its name");
        }
        at.clear().await;
        // The reader's own save replaces the file too, and the draft follows it.
        at.draft("Blank", "beside the reader").await?;
        at.edit("Blank", &shop, false).await?;
        at.restart().await;
        assert!(has(&at.offered("", "Blank").await.unwrap(), &["beside the reader", "shop"]));
        at.clear().await;

        // A name Carbon gives away takes no draft of the canvas that had it.
        at.draft("Blank", "left over").await?;
        fs::remove_file(at.path("Blank"))?;
        at.canvas("Blank", None).await?;
        assert!(at.offered("", "Blank").await.is_none() && at.files().is_empty());
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_kept_draft_never_comes_back() -> Result<()> {
        let Some(base) = in_own_home("a_kept_draft_never_comes_back")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        for (name, holds) in [("Blank", None), ("Home", Some("home"))] {
            at.canvas(name, holds).await?;
            let saved = at.raw(name);
            // Killed once Keep has begun and before the canvas is saved: the reader still has both answers.
            let killed_at = async |save: bool| -> Result<()> {
                at.draft(name, "kept").await?;
                let slot = DRAFTS.lock().await.values().next().unwrap().clone();
                let draft = slot.draft_on(&saved).await?.unwrap().content;
                let noting = noting(Some(slot), true);
                if save {
                    library::save(at.project.clone(), String::new(), name.into(), saved.clone(), draft, false, noting).await
                        .map_err(|_| anyhow!("Could not save"))?;
                } else {
                    std::fs::write(base.join("unsaved"), &draft)?;
                    noting(&base.join("unsaved"), &draft)?;
                }
                assert!(std::fs::read_to_string(&at.notes()[0])?.contains("\"keeping\":true"));
                Ok(())
            };
            killed_at(false).await?;
            at.restart().await;
            assert!(has(&at.offered("", name).await.unwrap(), &["kept"]), "{name}");
            at.answer("", name, false).await?;
            // Killed after the save, whatever becomes of the canvas before the next start.
            for after in ["nothing", "edited", "edited on the board", "put back"] {
                killed_at(true).await?;
                match after {
                    "edited" => std::fs::write(at.path(name), at.raw(name).replace("\"kept\"", "\"renamed\""))?,
                    "edited on the board" => at.edit(name, &at.raw(name).replace("\"kept\"", "\"renamed\""), false).await?,
                    "put back" => {
                        std::fs::write(base.join("new"), &saved)?;
                        std::fs::rename(base.join("new"), at.path(name))?;
                    }
                    _ => {}
                }
                for _ in 0..2 {
                    at.restart().await;
                    assert!(at.offered("", name).await.is_none(), "{name}, {after}");
                }
                at.clear().await;
                std::fs::write(at.path(name), &saved)?;
            }
        }
        // A save that fails leaves the draft to answer, now and after a restart.
        at.draft("Home", "again").await?;
        let held = HISTORY.lock().await;
        let waiting = at.shown("", "Home").await?["waiting"].as_str().unwrap().to_owned();
        let keep = settle_draft(at.project.clone(), String::new(), "Home".into(), waiting, true, &at.sink);
        let (kept, ()) = tokio::join!(keep, async {
            tokio::time::sleep(Duration::from_millis(500)).await;
            std::fs::write(at.path("Home"), "{}").unwrap();
            drop(held);
        });
        assert!(kept.is_err());
        let slot = DRAFTS.lock().await.values().next().unwrap().clone();
        assert!(slot.waiting().is_some() && !slot.held().unwrap().note.keeping);
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_copy_never_takes_the_draft_of_its_original() -> Result<()> {
        use std::fs;
        let Some(base) = in_own_home("a_copy_never_takes_the_draft_of_its_original")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        at.canvas("Home", Some("home")).await?;
        let home = at.raw("Home");
        for copy in [home.clone(), home.replace("#112233", "#445566")] {
            at.draft("Home", "drafted").await?;
            fs::rename(at.path("Home"), at.path("Original"))?;
            fs::write(at.path("Home"), &copy)?;
            at.restart().await;
            assert!(at.offered("", "Home").await.is_none());
            assert!(has(&at.offered("", "Original").await.unwrap(), &["drafted"]));
            at.answer("", "Original", false).await?;
            fs::rename(at.path("Original"), at.path("Home"))?;
        }
        // Nor while the original is put away.
        at.draft("Home", "drafted").await?;
        fs::create_dir_all(format!("{}/canvases/.archive", at.project))?;
        fs::rename(at.path("Home"), at.path(".archive/Home"))?;
        fs::write(at.path("Home"), &home)?;
        at.restart().await;
        assert!(at.offered("", "Home").await.is_none());
        fs::rename(at.path(".archive/Home"), at.path("Home"))?;
        at.restart().await;
        assert!(at.offered("", "Home").await.is_some());

        // A new spelling is where the board looks, on a disk that answers to the old one as well.
        fs::rename(at.path("Home"), base.join("spelling"))?;
        fs::rename(base.join("spelling"), at.path("home"))?;
        at.restart().await;
        let names: Vec<_> = DRAFTS.lock().await.keys().map(|key| key.2.clone()).collect();
        assert_eq!(names, ["home"]);
        // Saved by an editor on the way, so that only the name is left to go by.
        fs::write(base.join("new"), &home)?;
        fs::rename(base.join("new"), at.path("home"))?;
        at.restart().await;
        assert!(at.offered("", "home").await.is_some());
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn an_edit_beside_a_draft_never_hides_it() -> Result<()> {
        use std::fs;
        let Some(base) = in_own_home("an_edit_beside_a_draft_never_hides_it")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        let frame = |id: &str| json!({"id": id, "page": "page-1", "parent": null, "name": id, "kind": "Frame", "text": "", "x": 0, "y": 0, "style": {}, "effects": []});
        let canvas = |elements: Vec<Value>, comment: Option<&str>| {
            let comments: Vec<_> = comment.iter().map(|text| json!({"id": "pin", "x": 0, "y": 0, "text": text, "author": "Reader", "createdAt": 0, "resolved": false, "replies": []})).collect();
            json!({"version": 1, "pages": [{"id": "page-1", "name": "Long name ".repeat(150), "background": "#fff", "comments": comments}], "elements": elements}).to_string()
        };
        at.canvas("Home", None).await?;
        let small = at.raw("Home");
        // Nothing reads the draft between the reader's save and the end of the server.
        let cases = [
            ("blank", small, canvas(vec![frame("a")], None)),
            ("blank and long", canvas(vec![], None), canvas(vec![frame("a")], None)),
            ("only comments", canvas(vec![], Some("one")), canvas(vec![], None)),
            ("only frame replaced", canvas(vec![frame("a")], None), canvas(vec![frame("b")], None)),
        ];
        for (how, before, after) in &cases {
            for gzip in [false, true] {
                fs::write(at.path("Home"), before)?;
                at.draft("Home", "drafted").await?;
                at.edit("Home", after, gzip).await?;
                at.restart().await;
                let offered = at.offered("", "Home").await.unwrap_or_else(|| panic!("{how}, gzip {gzip}"));
                assert!(has(&offered, &["drafted"]), "{how}");
                assert_eq!(at.raw("Home"), *after);
                at.clear().await;
            }
        }
        // The same of undo and redo.
        for redo in [false, true] {
            fs::write(at.path("Home"), &cases[1].1)?;
            at.direct("Home", "undone").await?;
            if redo {
                at.run("", "Home", json!({"group":"undo"})).await?;
            }
            at.draft("Home", "drafted").await?;
            at.run("", "Home", json!({"group": if redo { "redo" } else { "undo" }})).await?;
            at.restart().await;
            assert!(at.offered("", "Home").await.is_some_and(|draft| has(&draft, &["drafted"])), "redo {redo}");
            at.clear().await;
        }
        // Git brings a comment's edit as a new file, which its id still tells.
        fs::write(at.path("Home"), &cases[2].1)?;
        at.draft("Home", "drafted").await?;
        fs::write(base.join("new"), canvas(vec![], Some("reworded")))?;
        fs::rename(base.join("new"), at.path("Home"))?;
        at.restart().await;
        assert!(has(&at.offered("", "Home").await.unwrap(), &["drafted", "reworded"]));
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_keep_cut_off_by_the_readers_edit_leaves_its_draft() -> Result<()> {
        let Some(base) = in_own_home("a_keep_cut_off_by_the_readers_edit_leaves_its_draft")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        for (name, holds) in [("Blank", None), ("Home", Some("home"))] {
            at.canvas(name, holds).await?;
            at.canvas("Other", Some("edited")).await?;
            at.draft(name, "kept").await?;
            // Keep is as far as it gets before the save, and the edit is saved in between.
            let held = HISTORY.lock().await;
            assert!(tokio::time::timeout(Duration::from_millis(700), at.answer("", name, true)).await.is_err());
            at.edit(name, &at.raw("Other"), false).await?;
            drop(held);
            at.restart().await;
            assert!(has(&at.offered("", name).await.expect(name), &["kept", "edited"]), "{name}");
            at.clear().await;
            std::fs::remove_file(at.path("Other"))?;
        }
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_draft_that_cannot_be_read_now_is_not_another_agents_to_take() -> Result<()> {
        let Some(base) = in_own_home("a_draft_that_cannot_be_read_now_is_not_another_agents_to_take")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        at.canvas("Home", Some("home")).await?;
        at.draft("Home", "drafted").await?;
        let texts: Vec<_> = at.files().into_iter().filter(|file| !at.notes().contains(file)).collect();
        for text in texts {
            std::fs::rename(&text, base.join("away"))?;
            // On a canvas that moved on, or the base would never be read.
            at.edit("Home", &at.raw("Home").replace("#112233", "#445566"), false).await?;
            let taken = at.preview("agent-b", "Home", "other").await;
            assert!(taken.unwrap_err().to_string().contains("Keep or Discard"));
            std::fs::rename(base.join("away"), &text)?;
            std::fs::write(at.path("Home"), at.raw("Home").replace("#445566", "#112233"))?;
            assert!(has(&at.offered("", "Home").await.unwrap(), &["drafted"]));
        }
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn an_answer_ends_older_drafts_of_its_canvas_too() -> Result<()> {
        let Some(base) = in_own_home("an_answer_ends_older_drafts_of_its_canvas_too")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        at.canvas("Home", Some("home")).await?;
        at.canvas("Shop", Some("shop")).await?;
        for how in ["keep", "discard", "save", "cancel"] {
            for name in ["Home", "Shop"] {
                at.draft(name, "older").await?;
                std::fs::rename(at.path(name), base.join(format!("away {name}")))?;
            }
            at.restart().await;
            for name in ["Home", "Shop"] {
                std::fs::rename(base.join(format!("away {name}")), at.path(name))?;
            }
            // The canvases are back, with their drafts still to be offered at the next start.
            at.draft("Home", how).await?;
            assert_eq!(at.notes().len(), 3);
            match how {
                "keep" | "discard" => at.answer("", "Home", how == "keep").await?,
                _ => { at.run("", "Home", json!({"group":"preview","args":{"session":"agent","action":{"op":how}}})).await?; }
            }
            at.restart().await;
            assert!(at.offered("", "Home").await.is_none(), "{how}");
            assert!(has(&at.offered("", "Shop").await.unwrap(), &["older"]), "{how}: another canvas's draft is not answered");
            at.clear().await;
        }
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_damaged_draft_stops_neither_the_server_nor_the_others() -> Result<()> {
        use std::fs;
        let Some(base) = in_own_home("a_damaged_draft_stops_neither_the_server_nor_the_others")? else { return Ok(()) };
        let at = Restarts::new(&base).await?;
        at.canvas("Home", Some("home")).await?;
        at.canvas("Shop", Some("shop")).await?;
        at.draft("Home", "sound").await?;
        let sound = at.files();
        at.draft("Shop", "broken").await?;
        let broken: Vec<_> = at.files().into_iter().filter(|file| !sound.contains(file)).collect();
        let kept: Vec<_> = broken.iter().map(|file| fs::read(file).unwrap()).collect();
        let is_note = |file: &std::path::Path| file.extension().is_some_and(|ext| ext == "json");
        for (file, content) in broken.iter().zip(&kept) {
            let newer = String::from_utf8_lossy(content).replace("\"version\":1", "\"version\":2");
            let mut flipped = content.clone();
            flipped[content.len() / 2] ^= 1;
            let mut damage = vec![Some(content[..content.len() / 2].to_vec()), Some(vec![]), Some(vec![0xff; 40])];
            damage.extend(if is_note(file) { vec![Some(newer.into_bytes())] } else { vec![Some(flipped), None] });
            for damage in damage {
                match &damage {
                    Some(damage) => fs::write(file, damage)?,
                    None => fs::remove_file(file)?,
                }
                at.restart().await;
                assert!(has(&at.offered("", "Home").await.unwrap(), &["sound"]));
                assert!(at.offered("", "Shop").await.is_none());
                for (file, content) in broken.iter().zip(&kept) {
                    fs::write(file, content)?;
                }
                at.restart().await;
                assert!(at.offered("", "Shop").await.is_some(), "whole again, as a newer Carbon would find it");
            }
        }
        // What a write cut short leaves goes at the next start, and a draft's own files stay.
        let id = broken[0].file_name().unwrap().to_string_lossy()[..36].to_owned();
        for stray in [format!("{id}.stray"), format!("{id}.json.carbon-1"), "gone.text".to_owned()] {
            fs::write(at.dir.join(stray), "x")?;
        }
        at.restart().await;
        assert_eq!(at.files().len(), 6);
        // Of two drafts stored for one canvas, the newer is offered and the older goes.
        DRAFTS.lock().await.clear();
        at.draft("Shop", "newer").await?;
        assert_eq!(at.files().len(), 9);
        at.restart().await;
        assert!(has(&at.offered("", "Shop").await.unwrap(), &["newer"]));
        assert_eq!(at.files().len(), 6);
        // A directory that cannot be read is a start without drafts.
        fs::remove_dir_all(&at.dir)?;
        fs::write(&at.dir, "")?;
        at.restart().await;
        assert!(DRAFTS.lock().await.is_empty());
        Ok(())
    }

    /// The canvas is on a stand-in for another machine's server, whose link can be cut.
    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn another_machine_hears_that_a_turn_ended_before_the_next_command() -> Result<()> {
        use crate::store::{self, SessionIndexItem, SessionStatus};
        use futures_util::{SinkExt, StreamExt};
        use std::sync::atomic::{AtomicBool, Ordering};
        use tokio_tungstenite::tungstenite::Message;
        let Some(base) = in_own_home("another_machine_hears_that_a_turn_ended_before_the_next_command")? else {
            return Ok(());
        };
        let project = base.join("project").to_string_lossy().into_owned();
        let (cut, heard) = (Arc::new(AtomicBool::new(false)), Arc::new(StdMutex::new(Vec::<&str>::new())));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("ws://{}", listener.local_addr()?);
        let (down, log) = (cut.clone(), heard.clone());
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                if down.load(Ordering::SeqCst) {
                    continue;
                }
                let log = log.clone();
                tokio::spawn(async move {
                    let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                    while let Some(Ok(Message::Text(text))) = ws.next().await {
                        let frame: Value = serde_json::from_str(&text).unwrap();
                        let (said, answer) = match (frame["cmd"].as_str(), frame["args"]["working"].as_bool()) {
                            (Some("canvas_owner_working"), Some(false)) => ("end", json!(false)),
                            (Some("canvas_owner_working"), _) => ("working", json!(true)),
                            (Some(_), _) => ("command", serde_json::to_value(carbon_proto::Response::Canvas { data: json!({}) }).unwrap()),
                            (None, _) => ("", Value::Null),
                        };
                        if !said.is_empty() {
                            log.lock().unwrap().push(said);
                        }
                        let _ = ws.send(Message::text(json!({ "id": frame["id"], "ok": answer }).to_string())).await;
                    }
                });
            }
        });
        crate::machines::save(&[serde_json::from_value(json!({ "id": "b", "name": "b", "url": url }))?]).await.map_err(anyhow::Error::msg)?;
        store::append_session_index_item(SessionIndexItem::new(
            "here", crate::harness::Harness::ClaudeCode, &project, &project, None, None,
            "task", crate::models::ModelId::new("opus"), None, crate::events::ApprovalPolicy::Auto, false, None,
        )).await?;
        store::set_session_status("here", SessionStatus::InProgress).await?;
        let draft = || crate::orchestration::on_machine("b", carbon_proto::Request::Canvas(serde_json::from_value(json!({
            "project": project, "folder": "", "canvas": "Home", "revision": null,
            "command": {"group":"preview","args":{"session":"here","action":{"op":"read"}}},
        })).unwrap()), None);
        let said = || std::mem::take(&mut *heard.lock().unwrap());
        let wait = |ms| tokio::time::sleep(Duration::from_millis(ms));

        // This server may have died before it could end an earlier turn, so it begins with that.
        draft().await?;
        wait(500).await;
        assert_eq!(said(), ["end", "command", "working"]);

        // The next turn has begun each time, as one queued behind this one does.
        rest_previews("here").await;
        wait(500).await;
        assert_eq!(said(), ["end"]);
        draft().await?;
        wait(500).await;
        assert_eq!(said(), ["command", "working"]);

        // The link is down as a turn ends: it is said once the link is back.
        cut.store(true, Ordering::SeqCst);
        rest_previews("here").await;
        wait(500).await;
        assert!(draft().await.is_err());
        cut.store(false, Ordering::SeqCst);
        wait(1000).await;
        assert_eq!(said(), ["end"]);

        // Down for longer than it is tried again: the next command brings it, and comes second.
        draft().await?;
        wait(500).await;
        cut.store(true, Ordering::SeqCst);
        rest_previews("here").await;
        tokio::time::sleep(drafting::QUIET + Duration::from_millis(700)).await;
        cut.store(false, Ordering::SeqCst);
        said();
        wait(1000).await;
        assert!(said().is_empty());
        draft().await?;
        wait(500).await;
        assert_eq!(said(), ["end", "command", "working"]);
        Ok(())
    }

    #[cfg(all(unix, any(feature = "desktop", feature = "serve")))]
    #[tokio::test]
    async fn a_draft_waits_until_its_agent_has_stopped() -> Result<()> {
        use crate::events::{AgentEvent, AgentEventPayload as P, BackgroundTask, Subagent};
        use crate::harness::Harness;
        use crate::store::{self, SessionIndexItem, SessionStatus};
        let Some(base) = in_own_home("a_draft_waits_until_its_agent_has_stopped")? else {
            return Ok(());
        };
        let project = std::fs::canonicalize(base.join("project"))?.to_string_lossy().into_owned();
        crate::projects::add_project(&project).await?;
        let sink = Sink::new(|_, _| {});
        store::append_session_index_item(SessionIndexItem::new(
            "here", Harness::ClaudeCode, &project, &project, None, None,
            "task", crate::models::ModelId::new("opus"), None, crate::events::ApprovalPolicy::Auto, false, None,
        )).await?;
        let run = |canvas: &str, command: Value| {
            let req: CanvasRequest = serde_json::from_value(json!({
                "project": project, "folder": "", "canvas": canvas, "revision": null, "command": command,
            })).unwrap();
            request(req, &sink)
        };
        let name = run("", json!({"group":"create"})).await?["name"].as_str().unwrap().to_owned();
        let canvas = name.as_str();
        let preview = |id: &str, action: Value| run(canvas, json!({"group":"preview","args":{"session":id,"action":action}}));
        let draft = |id: &'static str| preview(id, json!({"op":"token","args":{"op":"add","kind":"Color","name":uuid::Uuid::new_v4().to_string(),"value":"#112233"}}));
        let refused = |result: Result<Value>| result.is_err_and(|err| err.to_string().contains("The user stopped this draft"));
        let waiting = || async {
            let read = editor_document(project.clone(), String::new(), canvas.to_owned(), false, true, true, false, None, None, false).await;
            read.unwrap_or_else(|_| panic!("Could not read the canvas"))["waiting"].as_str().map(str::to_owned)
        };
        let stop = || stop_draft(project.clone(), String::new(), canvas.to_owned());
        let discard = || async {
            settle_draft(project.clone(), String::new(), canvas.to_owned(), waiting().await.unwrap(), false, &sink).await
        };
        let quiet = |part: f64| tokio::time::sleep(drafting::QUIET.mul_f64(part));

        // An owner this server does not know: each command holds the buttons off a while longer.
        for _ in 0..3 {
            draft("elsewhere").await?;
            quiet(0.6).await;
            assert_eq!(waiting().await, None);
        }
        quiet(0.7).await;
        let left = waiting().await.expect("a quiet agent leaves its draft to the reader");
        // It comes back: reading is enough, as for an agent here.
        preview("elsewhere", json!({"op":"read"})).await?;
        assert_eq!(waiting().await, None);
        quiet(1.3).await;
        assert!(waiting().await.is_some_and(|again| again != left));
        discard().await?;

        // Moved before it went quiet, it comes along and still ends with the buttons.
        draft("elsewhere").await?;
        run(canvas, json!({"group":"rename","args":{"name":"Moved"}})).await?;
        run("Moved", json!({"group":"rename","args":{"name":canvas}})).await?;
        assert_eq!(waiting().await, None);
        quiet(1.3).await;
        discard().await?;

        // Stop shows the buttons at once. With nobody to say when the owner is done, it says when it
        // ends itself, and trying again does not put that off.
        draft("elsewhere").await?;
        stop().await?;
        let left = waiting().await.expect("Stop does not wait for quiet");
        for _ in 0..2 {
            quiet(0.4).await;
            let why = draft("elsewhere").await.unwrap_err().to_string();
            assert!(why.contains("The user stopped this draft") && why.contains("again in ") && !why.contains("in this turn"), "{why}");
        }
        assert_eq!(waiting().await, Some(left));
        quiet(0.4).await;
        draft("elsewhere").await?;
        assert_eq!(waiting().await, None);

        // Its own server keeps the draft, and a stop, for as long as it works, and ends both at once.
        for _ in 0..3 {
            quiet(0.6).await;
            assert!(drafting::told("elsewhere", true).await);
        }
        assert_eq!(waiting().await, None);
        stop().await?;
        for _ in 0..3 {
            quiet(0.6).await;
            assert!(drafting::told("elsewhere", true).await);
        }
        assert!(refused(draft("elsewhere").await));
        // That server can be cut off for longer than a quiet period while its agent works on.
        quiet(1.3).await;
        let why = draft("elsewhere").await.unwrap_err().to_string();
        assert!(why.contains("in this turn"), "{why}");
        assert!(!drafting::told("elsewhere", false).await);
        draft("elsewhere").await?;
        assert_eq!(waiting().await, None);
        // Cut off for good, a stop still ends by itself, also one made after the last word.
        assert!(drafting::told("elsewhere", true).await);
        stop().await?;
        quiet(1.3).await;
        assert!(refused(draft("elsewhere").await));
        tokio::time::sleep(drafting::VOUCHED - drafting::QUIET).await;
        draft("elsewhere").await?;
        drafting::told("elsewhere", false).await;
        discard().await?;
        assert!(!drafting::told("elsewhere", true).await, "nothing of its is left here to tell of");

        // A subagent works past its session's turn, and a dev server beside it never ends.
        let say = |harness, child, subagent: Option<&str>, payload| {
            let run = subagent.map(|id| Subagent { id: id.into(), label: None });
            drafting::observe(&AgentEvent::mint("here".into(), harness, 0, None, run, payload), child);
        };
        let tasks = |child, kinds: &[&str]| say(Harness::ClaudeCode, child, None, P::BackgroundTasksChanged {
            tasks: kinds.iter().map(|kind| BackgroundTask { task_id: (*kind).into(), task_type: (*kind).into(), description: String::new() }).collect(),
        });
        let start = || store::set_session_status("here", SessionStatus::InProgress);
        let end = || async {
            rest_previews("here").await;
            crate::session::publish_status("here", SessionStatus::Completed, &sink).await;
        };
        start().await?;
        tasks(1, &["local_agent", "local_bash"]);
        draft("here").await?;
        end().await;
        quiet(1.3).await;
        assert_eq!(waiting().await, None, "the subagent has not ended");
        draft("here").await?;
        tasks(1, &["local_bash"]);
        start().await?;
        quiet(1.3).await;
        assert_eq!(waiting().await, None, "its session reports back");
        end().await;
        discard().await?;

        // A stop holds past the turn for that subagent, and through a prompt, until it has ended.
        start().await?;
        tasks(1, &["local_agent", "local_bash"]);
        draft("here").await?;
        stop().await?;
        // Another server has no say over a session this one runs.
        assert!(!drafting::told("here", true).await && !drafting::told("here", false).await);
        assert!(refused(draft("here").await));
        end().await;
        prompted("here");
        quiet(1.3).await;
        assert!(refused(draft("here").await));
        tasks(1, &["local_bash"]);
        quiet(1.3).await;
        discard().await?;
        draft("here").await?;
        // A stop made since the turn ended is not about the next prompt's turn.
        stop().await?;
        prompted("here");
        start().await?;
        draft("here").await?;

        // A child that dies takes its subagents along, whatever its successor runs.
        tasks(1, &["local_agent"]);
        drafting::child_gone("here", 2);
        assert!(drafting::subagents("here"));
        drafting::child_gone("here", 1);
        end().await;
        discard().await?;

        // Other harnesses list nothing, so a subagent left open buys a quiet period and no more.
        let label = || "helper".to_owned();
        let started = || P::SubagentStarted { agent_id: label(), label: label(), description: None, prompt: None };
        for (done, held) in [(false, true), (true, false)] {
            start().await?;
            draft("here").await?;
            say(Harness::Codex, 3, Some("run"), started());
            if done {
                say(Harness::Codex, 3, Some("run"), P::SubagentCompleted { agent_id: label(), status: "completed".into(), summary: None, usage: None });
            }
            end().await;
            assert_eq!(waiting().await.is_none(), held);
            quiet(1.3).await;
            discard().await?;
        }
        Ok(())
    }
}

/// Verify the selected agent before preparing an explicitly requested normal task.
pub(crate) async fn generate_image(
    session_id: String,
    project: String,
    folder: String,
    canvas: String,
    prompt: String,
    harness: Option<crate::harness::Harness>,
    accept_plan_usage: bool,
    layer: Option<String>,
    fill: Option<String>,
) -> Result<Value> {
    ensure!(
        accept_plan_usage,
        "Acknowledge a normal agent task with its usual project tools, permissions and provider charges before generation"
    );
    ensure!(!prompt.trim().is_empty(), "Enter an image prompt");
    ensure!(
        layer.is_some() == fill.is_some(),
        "Choose both layer and fill, or neither"
    );
    let sessions = crate::store::read_index().await?;
    let selected = sessions.iter().find(|item| item.session_id == session_id);
    let agent = selected
        .map(|item| item.harness)
        .or(harness)
        .context("Choose an installed agent in the canvas editor first")?;
    if let Some(selected) = selected {
        ensure!(
            selected.project_path == project,
            "Select a conversation in this attached project"
        );
    }
    ensure!(
        crate::binpath::agent_available(agent).await,
        "The selected agent is not installed"
    );
    let raw = library::read(project.clone(), folder.clone(), canvas.clone(), false).await?;
    validate_generation_target(&raw, layer.as_deref(), fill.as_deref())?;
    if agent == crate::harness::Harness::Codex {
        codex_subscription_generation(selected.map_or(project.as_str(), |item| item.cwd.as_str())).await?;
    } else {
        ensure!(generation_verified(&crate::store::list_session_events(&session_id).await?),
            "This agent has not advertised an image-generation tool. Open its conversation and connect or enable an already installed image generator, then retry. Carbon installs nothing and requests no keys.");
    }
    let location = json!({"project":project,"folder":folder,"canvas":canvas});
    let placement = json!({"layer":layer,"fill":fill});
    let task = format!("The user explicitly requests one generated image and acknowledges a normal task with this agent's usual tools and project permissions. This is not restricted to image tools. Use your actual image-generation tool and current model. Install nothing, request no keys, and do not use an API-key fallback. If the tool or account cannot generate, report the exact failure and stop. Image description: {}\nCanvas location: {}. Target: {}. Run carbon canvas with that project, folder and canvas, then view state: its page field is the active page ID. After the tool returns a PNG, run carbon canvas with that project, folder and canvas, then store-generated --file TOOL_OUTPUT_PATH --page PAGE_ID (and --layer/--fill when specified). Carbon must save the bytes and place the image; do not write directly to .carbon/canvas-media or substitute another placement command. A submitted task is not a saved image. Report success only after store-generated returns saved:true. Do not generate additional images without another explicit request.", json!(prompt), location, placement);
    Ok(json!({"status":"ready", "prompt":task}))
}

/// Commit generator bytes through Carbon's confined writer and normal canvas edit pipeline.
pub(crate) async fn place_generated_png(
    project: String,
    folder: String,
    canvas: String,
    page: String,
    image: String,
    layer: Option<String>,
    fill: Option<String>,
    sink: &Sink,
) -> Result<Value> {
    ensure!(
        layer.is_some() == fill.is_some(),
        "Choose both layer and fill, or neither"
    );
    ensure!(
        image.len() <= (16 << 20) * 4 / 3 + 4,
        "Generated image exceeds 16 MiB"
    );
    let bytes = STANDARD
        .decode(image)
        .context("Generator returned invalid base64 image data")?;
    let root = library::document_root(project.clone()).await?;
    let key = (project.clone(), folder.clone(), canvas.clone());
    let _writer = lock_document(&key).await;
    let raw = library::read(project.clone(), folder.clone(), canvas.clone(), false).await?;
    validate_generation_target(&raw, layer.as_deref(), fill.as_deref())?;
    let command = match (layer, fill) {
        (Some(layer), Some(id)) => Cmd::Effect(EffectAction::Image {
            layer,
            id,
            path: "Generated image.png".into(),
        }),
        _ => Cmd::Layer(LayerAction::Media {
            page,
            path: "Generated image.png".into(),
            parent: None,
            x: None,
            y: None,
        }),
    };
    let input = if matches!(command, Cmd::Effect(_)) {
        format!("data:image/png;base64,{}", STANDARD.encode(&bytes))
    } else {
        STANDARD.encode(&bytes)
    };
    let req = CanvasRequest {
        session_id: None,
        project,
        folder,
        canvas: Some(canvas),
        revision: None,
        viewport: None,
        board_size: None,
        board_font: None,
        command,
    };
    let media = tokio::task::spawn_blocking(move || crate::canvas_media::write_png(&root, &bytes))
        .await??;
    #[cfg(any(feature = "desktop", feature = "serve"))]
    if needs_renderer(&req.command) {
        crate::headless::prepare_canvas_renderer()
            .await
            .map_err(anyhow::Error::msg)?;
    }
    let (raw, outcome) = execute(raw, &req, input).await?;
    let content = outcome
        .content
        .context("Generated image did not produce a canvas edit")?;
    let _history = commit(&key, raw, content, None).await?;
    let path = media.retain();
    let _ = changed(sink, &req);
    Ok(json!({"status":"saved", "saved":true, "path":path, "data":outcome.data}))
}

fn validate_generation_target(raw: &str, layer: Option<&str>, fill: Option<&str>) -> Result<()> {
    // Just the fields it looks at, since a text elsewhere may hold half an emoji, which no `Value` can.
    #[derive(serde::Deserialize)]
    struct Effect {
        id: String,
        kind: String,
    }
    #[derive(serde::Deserialize)]
    struct Layer {
        id: String,
        #[serde(default)]
        effects: Vec<Effect>,
    }
    #[derive(serde::Deserialize)]
    struct Canvas {
        elements: Vec<Layer>,
    }
    if let (Some(layer), Some(fill)) = (layer, fill) {
        let doc: Canvas = serde_json::from_str(raw)?;
        let target = doc.elements.iter().find(|l| l.id == layer).context("Unknown target layer")?;
        ensure!(
            target.effects.iter().any(|e| e.id == fill && e.kind == "Fill"),
            "Choose an existing fill on the target layer"
        );
    }
    Ok(())
}

/// Read the installed CLI's feature gate and auth mode without making a model call.
async fn codex_subscription_generation(project: &str) -> Result<()> {
    async fn probe(project: &str, args: &[&str]) -> Result<std::process::Output> {
        let bin = crate::binpath::codex().await;
        let mut command = crate::binpath::command(&bin);
        command
            .args(args)
            .current_dir(project)
            .env("PATH", crate::harness::agent_path(&bin))
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        tokio::time::timeout(Duration::from_secs(10), command.output())
            .await
            .with_context(|| {
                format!(
                    "Installed Codex timed out checking {}. Retry after checking the CLI.",
                    args.join(" ")
                )
            })?
            .with_context(|| format!("Could not run installed Codex to check {}", args.join(" ")))
    }
    let features = probe(project, &["features", "list"]).await?;
    ensure!(
        features.status.success(),
        "Installed Codex could not report its features. Check the CLI before generating."
    );
    let enabled = String::from_utf8_lossy(&features.stdout).lines().find_map(|line| {
        let fields: Vec<_> = line.split_whitespace().collect();
        (fields.first() == Some(&"image_generation")).then(|| fields.last() == Some(&"true"))
    }).context("Installed Codex does not report an image_generation capability. Choose an already installed agent with verified support.")?;
    ensure!(enabled, "Image generation is disabled in the selected Codex configuration. Enable it in your existing agent configuration before requesting generation.");
    let auth = probe(project, &["login", "status"]).await?;
    let success = auth.status.success();
    let auth = format!(
        "{}\n{}",
        String::from_utf8_lossy(&auth.stdout),
        String::from_utf8_lossy(&auth.stderr)
    );
    if !success {
        if auth.to_ascii_lowercase().contains("not logged in")
            || auth.to_ascii_lowercase().contains("logged out")
        {
            anyhow::bail!("Codex is logged out. Sign in through the installed Codex CLI; Carbon requests no keys.");
        }
        anyhow::bail!("Codex login-status probe failed. Run codex login status in the selected agent environment before retrying.");
    }
    ensure!(auth.lines().any(|line| line.trim() == "Logged in using ChatGPT"), "Selected Codex does not report a ChatGPT subscription login. Choose the existing subscription account; Carbon will not use an API-key fallback.");
    Ok(())
}

/// Session tool evidence gates adapters without native capability discovery.
fn generation_verified(events: &[crate::events::AgentEvent]) -> bool {
    use crate::events::AgentEventPayload::*;
    let mut advertised = false;
    let mut succeeded = false;
    let mut calls = std::collections::HashSet::new();
    for event in events {
        match &event.payload {
            TurnStarted(info) => {
                advertised = info
                    .tools
                    .iter()
                    .any(|t| crate::pages::images::generation_tool(t));
                calls.clear();
            }
            ToolCallStarted { call_id, name, .. }
                if crate::pages::images::generation_tool(name) =>
            {
                calls.insert(call_id);
            }
            ToolCallCompleted { call_id, result }
                if calls.contains(call_id) && !result.is_error && !result.images.is_empty() =>
            {
                succeeded = true
            }
            _ => {}
        }
    }
    advertised || succeeded
}

#[cfg(test)]
mod generation_tests {
    use super::*;

    #[test]
    fn generation_rejects_stale_or_ambiguous_window_receipts() {
        for result in [
            json!({"ok":true}),
            json!({"submitted":true}),
            json!({"status":"submitted","submitted":true,"saved":true,"sessionId":"agent"}),
        ] {
            assert!(window_reply(result.clone(), true)
                .unwrap_err()
                .to_string()
                .contains("Update"));
            assert!(window_reply(json!({"canvasResult":result}), true).is_err());
        }
    }

    #[test]
    fn generation_unwraps_receipts_and_keeps_the_used_canvas_for_attribution() {
        let receipt =
            json!({"status":"submitted","submitted":true,"saved":false,"sessionId":"agent"});
        let file = json!({"project":"/project","folder":"nested","name":"Artwork"});
        let (result, used) =
            window_reply(json!({"usedCanvas":file,"canvasResult":receipt}), true).unwrap();
        assert_eq!(result, receipt);
        assert_eq!(used.unwrap().folder, "nested");
        assert_eq!(window_reply(receipt.clone(), true).unwrap().0, receipt);
        let saved = json!({"status":"saved","saved":true,"path":".carbon/canvas-media/image.png"});
        assert_eq!(window_reply(saved.clone(), true).unwrap().0, saved);
        assert_eq!(
            window_reply(json!({"canvasResult":{"ok":true}}), false)
                .unwrap()
                .0,
            json!({"ok":true})
        );
    }

    #[tokio::test]
    async fn empty_generation_never_reaches_an_agent() {
        assert!(generate_image(
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            " ".into(),
            None,
            true,
            None,
            None
        )
        .await
        .unwrap_err()
        .to_string()
        .contains("prompt"));
    }
}
