//! Whether edits are reaching the desktop, and what covers the page while they can't.

use rune::{El, LoopSpec, col, el, row};

use super::{Leaving, Page};
use crate::{App, Screen};
use crate::editor::Editor;
use crate::home::Preview;
use crate::icons::icon;
use crate::remote::Line;
use crate::theme::{Theme, ty};
use crate::widgets::{ghost, label, primary};

fn pill(t: &Theme, color: rune::Color, text: &'static str, help: String) -> El {
    row().key("remote/status").h(28.).px(8.).gap(6.).items_center().radius(7.).help(help).role("status")
        .child(el().size(7., 7.).radius(4.).fill(color))
        .child(label(text, ty::SM, t.muted_fg))
}

fn offline_help(pending: bool) -> &'static str {
    if pending { tr!("Keep this page open until your edits sync. Click to retry now.") }
    else { tr!("Carbon isn’t answering. Click to retry now.") }
}

fn offline(t: &Theme, pending: bool) -> El {
    pill(t, t.destructive, tr!("Offline"), offline_help(pending).into())
        .role("button").focusable(true).hover(t.hover).on_press(|_: &mut App| design_web::retry_now())
}

/// A missing list isn't an empty library. Keep the rest of the home screen usable.
pub fn unavailable(t: &Theme, s: &App) -> Option<El> {
    let page = s.page.as_ref()?;
    (!page.listed && page.line == Line::Offline).then(|| col().w_full().gap(12.).items_center()
        .child(label(tr!("Carbon isn’t answering."), ty::MEDIUM, t.muted_fg).wrap())
        .child(ghost(t, "remote/retry", tr!("Try again")).on_press(|_: &mut App| design_web::retry_now())))
}

fn cloud_help() -> &'static str { tr!("Design on your computer is offline. Cloud edits sync when it reconnects.") }

/// How saving goes, for Carbon to say in its top bar. `press` is whether [`press`] has something to do.
pub fn state(s: &App, ed: &Editor) -> Option<serde_json::Value> {
    let session = s.page.as_ref()?.sessions.get(&ed.design.id)?;
    let remote = &session.remote;
    let say = |tone: &str, text: &str, help: String, people: usize, press: bool|
        Some(serde_json::json!({ "tone": tone, "text": text, "help": help, "people": people, "press": press }));
    if remote.conflict {
        return say("bad", tr!("Recover edits"), tr!("Your computer couldn’t apply some cloud edits. Click to download them as JSON.").into(), 0, true);
    }
    let mut others: Vec<_> = remote.guests.iter().filter(|g| g.name != remote.you).map(|g| g.name.as_str()).collect();
    others.sort_unstable();
    others.dedup();
    let (tone, text, help) = match (&remote.line, remote.unsaved()) {
        (_, _) if remote.full => ("bad", tr!("Not saved"), tr!("Cloud storage is full or this edit is too large. Keep this page open and reconnect your computer.").into()),
        (Line::Live, n) if remote.cloud => ("good", if n == 0 { tr!("Saved to cloud") } else { tr!("Saving…") }, cloud_help().into()),
        (Line::Live, n) => ("good", if n == 0 { tr!("Saved") } else { tr!("Saving…") }, if others.is_empty() { tr!("Edits save to the canvas file in your project.").into() }
            else { format!("Edits save to the canvas file in your project. Also open in {}.", others.join(", ")) }),
        (Line::Opening, 0) if !session.creating => ("busy", tr!("Connecting…"), String::new()),
        (Line::Opening, _) => ("busy", tr!("Saving…"), tr!("Edits save to the canvas file in your project.").into()),
        (Line::Reconnecting, _) => ("busy", tr!("Reconnecting…"), String::new()),
        (Line::Offline, n) => return say("bad", tr!("Offline"), offline_help(n > 0 || session.creating).into(), 0, true),
    };
    say(tone, text, help, if others.is_empty() { 0 } else { others.len() + 1 }, false)
}

/// Tries again, or downloads the edits the desktop could not take.
pub fn press(s: &mut App) {
    let Some((id, conflict)) = s.editor().map(|e| e.design.id.clone())
        .and_then(|id| s.page.as_ref()?.sessions.get(&id).map(|session| (id.clone(), session.remote.conflict))) else { return };
    if conflict { super::recover(s, Some(&id)); } else { design_web::retry_now(); }
}

/// On the home screen, only while the desktop is away.
pub fn connection(t: &Theme, s: &App) -> Option<El> {
    let page = s.page.as_ref()?;
    if page.cloud && page.line == Line::Live { return Some(pill(t, t.success, tr!("Cloud"), cloud_help().into())); }
    (page.line == Line::Offline).then(|| offline(t, page.unsaved() > 0))
}

/// Asks before the browser is logged out.
pub fn log_out(t: &Theme, page: &Page) -> Option<El> {
    let leaving = page.leaving.filter(|_| !page.removed)?;
    let (going, failed) = (leaving == Leaving::Going, leaving == Leaving::Failed);
    let stay = |s: &mut App| if let Some(page) = &mut s.page && page.leaving != Some(Leaving::Going) { page.leaving = None; };
    let unsaved = page.unsaved() > 0;
    let card = col().w(360.).padding(20.).gap(14.).key("remote/log-out/dialog").role("dialog").label(tr!("Log out of this browser?"))
        .modal(true, stay)
        .child(label(tr!("Log out of this browser?"), ty::TITLE, t.ink).role("heading"))
        .child(label(tr!("Its copies of your designs are removed. Your designs stay on your computer. You need a new code to pair again."), ty::SM, t.muted_fg).wrap().w_full())
        .children(unsaved.then(|| label(tr!("Some edits haven’t been saved yet and will be lost."), ty::SM, t.destructive).wrap().w_full()))
        .children(failed.then(|| label(tr!("Couldn’t end the pairing. If you log out only here, it stays valid until it expires or you remove this browser in Pair on your computer."), ty::SM, t.destructive).wrap().w_full().role("alert")))
        .child(row().w_full().gap(8.).pt(4.).opacity(if going { 0.5 } else { 1. }).child(el().grow(1.))
            .child(ghost(t, "remote/log-out/cancel", tr!("Cancel")).h(32.).px(14.).on_press(stay))
            .children(failed.then(|| ghost(t, "remote/log-out/here", tr!("Log out only here")).h(32.).px(14.).on_press(|s: &mut App| super::log_out(s, true))))
            .child(primary(t, "remote/log-out/ok", if failed { tr!("Try again") } else { tr!("Log out") }).h(32.).px(14.).on_press(|s: &mut App| super::log_out(s, false))));
    Some(crate::widgets::modal(t, "remote/log-out", card, stay))
}

/// Covers the app until it has something to show, and once this browser may not go on.
pub fn cover(t: &Theme, s: &App, page: &Page) -> Option<El> {
    let shell = || el().key("remote/cover").pin(Some(0.), Some(0.), Some(0.), Some(0.)).hit().center();
    if page.removed {
        let lost = match page.unsaved() { 1 => "Your last edit".to_owned(), n => format!("Your last {n} edits") };
        let card = col().key("remote/card").w(360.).gap(10.).padding(20.).radius(16.).items_center().fill(t.surface).role("status")
            .child(label("This browser was removed", ty::MEDIUM, t.ink))
            .child(label(format!("{lost} did not reach your computer. Pair again to go on."), ty::SM, t.muted_fg).wrap())
            .child(primary(t, "remote/pair", "Pair again").on_press(|_: &mut App| design_web::unpair()));
        return Some(shell().fill(t.background.alpha(0.7)).child(card));
    }
    let Some((id, session)) = page.opening.as_ref().and_then(|id| Some((id, page.sessions.get(id)?))) else {
        // The list is on its way for the first time. Without the desktop, the home screen says so.
        return (!page.listed && page.line != Line::Offline).then(|| shell().fill(t.background).child(waiting(t, tr!("Opening your designs…"))));
    };
    // A design that is here in a moment opens with nothing in between.
    if !page.slow && page.listed { return None; }
    let away = session.remote.line == Line::Offline;
    let notice = if !away { "" }
        else if page.cloud { tr!("This design isn’t available in the cloud yet. Open Design on your computer to sync it.") }
        else { tr!("Carbon isn’t answering. This page keeps trying.") };
    let picture = match &s.screen { Screen::Home(home) => home.preview(id), Screen::Editor(_) => None }
        .and_then(|p| match p { Preview::Image(pixels) => Some(pixels), Preview::Empty => None });
    let name = s.db.as_ref().ok().and_then(|db| db.listed(id)).map(|d| d.name);
    let card = col().key("remote/card").w(320.).gap(16.).items_center().role("status")
        .children(picture.map(|pixels| el().w(288.).h(162.).radius(12.).continuous_corners().clip_rounded(12.)
            .fill(t.canvas).border(1., t.edge).child(el().w_full().h_full().pixels(pixels))))
        .children(name.map(|name| label(name, ty::TITLE, t.ink).truncate().max_w(320.)))
        .child(if away { label(notice, ty::SM, t.muted_fg).wrap().align(rune::Align::Center) }
            else { waiting(t, tr!("Opening the design…")) })
        .child(row().gap(8.)
            .child(ghost(t, "remote/cancel", tr!("Cancel")).on_press(|s: &mut App| if let Some(page) = &mut s.page { page.opening = None; }))
            .children(away.then(|| primary(t, "remote/retry", tr!("Try again")).on_press(|_: &mut App| design_web::retry_now()))));
    Some(shell().fill(t.background).child(card))
}

/// The accent turning beside what is being waited for.
fn waiting(t: &Theme, text: &'static str) -> El {
    row().gap(8.).items_center()
        .child(icon("loader-ring", 16., t.accent).looping(LoopSpec::rotation(0.85).essential(true)))
        .child(label(text, ty::MEDIUM, t.muted_fg))
}
