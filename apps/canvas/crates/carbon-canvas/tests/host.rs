//! The program as Carbon's server runs it.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const BLANK: &str = include_str!("../blank.canvas.json");

#[allow(dead_code)]
#[path = "../src/patch.rs"]
mod patch;

struct Host {
    /// Edits of shared canvases on their way to the service.
    edits: Vec<Value>,
    child: Child,
    input: Option<ChildStdin>,
    lines: Receiver<Value>,
    last: u64,
}

impl Host {
    fn start(home: &Path) -> Host {
        let mut child = Command::new(env!("CARGO_BIN_EXE_carbon-canvas")).arg(format!("--home={}", home.display()))
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let (send, lines) = channel();
        let out = BufReader::new(child.stdout.take().unwrap());
        std::thread::spawn(move || for line in out.lines().map_while(Result::ok) { let _ = send.send(serde_json::from_str(&line).unwrap()); });
        Host { input: child.stdin.take(), child, lines, last: 0, edits: Vec::new() }
    }

    fn ask(&mut self, mut request: Value) -> Value {
        self.last += 1;
        request["id"] = self.last.into();
        writeln!(self.input.as_mut().unwrap(), "{request}").unwrap();
        loop {
            let line = self.lines.recv_timeout(Duration::from_secs(60)).unwrap();
            if line["id"] == self.last { return line; }
            if line["event"] == "edit" { self.edits.push(line); }
        }
    }

    fn tool(&mut self, path: &Path, name: &str, arguments: Value) -> Value {
        let reply = self.ask(json!({ "do": "tool", "path": path, "session": "s1", "client": "claude", "name": name, "arguments": arguments }));
        assert!(reply["ok"]["isError"] == false, "{reply}");
        reply["ok"].clone()
    }

    /// Draws `html`, again where a change came in while the tool was at work, as an agent told so does.
    fn draw(&mut self, path: &Path, html: &str) {
        while self.tool(path, "writeHtml", json!({ "html": html })).to_string().contains("stale") {}
    }

    fn end(mut self) {
        drop(self.input.take());
        assert!(self.child.wait().unwrap().success());
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn board(dir: &Path) -> PathBuf {
    let path = dir.join("Home.canvas.json");
    std::fs::write(&path, BLANK).unwrap();
    path
}

fn get(open: &Value, path: &str, token: Option<&str>) -> String {
    let port = open["port"].as_u64().unwrap();
    let mut stream = TcpStream::connect(("127.0.0.1", port as u16)).unwrap();
    let auth = token.map(|t| format!("Authorization: Bearer {t}\r\n")).unwrap_or_default();
    write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}Connection: close\r\n\r\n").unwrap();
    let mut reply = Vec::new();
    stream.read_to_end(&mut reply).unwrap();
    String::from_utf8_lossy(&reply).into_owned()
}

fn wait(what: &str, ready: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(20);
    while !ready() {
        assert!(Instant::now() < until, "{what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn an_agents_edit_is_in_the_file_when_it_is_answered_and_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = board(dir.path());
    let mut host = Host::start(&dir.path().join("home"));
    let open = host.ask(json!({ "do": "open", "path": path }))["ok"].clone();
    host.tool(&path, "writeHtml", json!({ "html": "<div data-name=\"Card\" style=\"width:300px;height:200px\">Hello</div>" }));
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(saved.contains("Card") && saved.contains("Hello"), "{saved}");
    host.end();

    let mut host = Host::start(&dir.path().join("home"));
    let again = host.ask(json!({ "do": "open", "path": path }))["ok"].clone();
    assert_eq!(open["port"], again["port"]);
    assert!(host.tool(&path, "inspect", json!({ "op": "getTreeSummary" })).to_string().contains("Card"));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), saved);
    host.end();
}

#[test]
fn a_change_made_outside_comes_in_and_joins_what_was_not_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = board(dir.path());
    let mut host = Host::start(&dir.path().join("home"));
    host.ask(json!({ "do": "open", "path": path }));
    host.tool(&path, "writeHtml", json!({ "html": "<div data-name=\"Card\" style=\"width:300px\">Hello</div>" }));
    let outside = std::fs::read_to_string(&path).unwrap().replace("Hello", "Bonjour");
    std::fs::write(&path, outside).unwrap();
    host.draw(&path, "<div data-name=\"Second\" style=\"width:100px\">Two</div>");
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(saved.contains("Bonjour") && saved.contains("Second") && !saved.contains("Hello"), "{saved}");
}

/// Two writes in one tick of the disk's clock carry the same time, and here the same length.
#[test]
fn a_change_that_leaves_the_files_time_and_length_alone_comes_in() {
    let dir = tempfile::tempdir().unwrap();
    let path = board(dir.path());
    let mut host = Host::start(&dir.path().join("home"));
    host.ask(json!({ "do": "open", "path": path }));
    host.tool(&path, "writeHtml", json!({ "html": "<div data-name=\"Card\">Hello</div>" }));
    let time = std::fs::metadata(&path).unwrap().modified().unwrap();
    let outside = std::fs::read_to_string(&path).unwrap().replace("Hello", "Salut");
    std::fs::write(&path, outside).unwrap();
    std::fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
    host.draw(&path, "<div data-name=\"Second\">Two</div>");
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(saved.contains("Salut") && saved.contains("Second"), "{saved}");
}

/// An edit that lands just as the change is taken in was overwritten by it. The canvas looks at its
/// file twice a second, so the rounds put the edit at every point between two looks.
#[test]
fn an_edit_made_while_an_outside_change_comes_in_is_kept() {
    let round = |edits: std::ops::Range<u64>| {
        let dir = tempfile::tempdir().unwrap();
        let path = board(dir.path());
        let mut host = Host::start(&dir.path().join("home"));
        host.ask(json!({ "do": "open", "path": path }));
        host.tool(&path, "writeHtml", json!({ "html": "<div data-name=\"Card\">Word0.</div>" }));
        for (n, edit) in edits.enumerate() {
            let outside = std::fs::read_to_string(&path).unwrap().replace(&format!("Word{n}."), &format!("Word{}.", n + 1));
            std::fs::write(&path, outside).unwrap();
            std::thread::sleep(Duration::from_millis(edit * 7 % 520));
            host.draw(&path, &format!("<div data-name=\"Edit{edit}.\">Two</div>"));
            let saved = std::fs::read_to_string(&path).unwrap();
            assert!(saved.contains(&format!("Word{}.", n + 1)) && saved.contains(&format!("Edit{edit}.")), "round {edit}: {saved}");
        }
    };
    std::thread::scope(|scope| for n in 0..8 { scope.spawn(move || round(n * 10..n * 10 + 10)); });
}

#[test]
fn the_page_needs_the_token_and_whole_canvas_tools_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = board(dir.path());
    let mut host = Host::start(&dir.path().join("home"));
    let open = host.ask(json!({ "do": "open", "path": path }))["ok"].clone();
    let design = open["design"].as_str().unwrap().to_owned();
    assert!(get(&open, &format!("/design/{design}"), None).starts_with("HTTP/1.1 200"));
    assert!(get(&open, &format!("/design/{design}/thumbnail"), None).starts_with("HTTP/1.1 403"));
    assert!(!get(&open, &format!("/design/{design}/thumbnail"), open["token"].as_str()).starts_with("HTTP/1.1 403"));
    for args in [json!({ "op": "shareDesign" }), json!({ "op": "createDesign", "name": "x" })] {
        let reply = host.ask(json!({ "do": "tool", "path": path, "session": "s", "name": "design", "arguments": args }));
        assert!(reply["error"].as_str().unwrap().contains("not available"), "{reply}");
    }
}

#[test]
fn a_file_from_before_waits_for_its_conversion_and_is_kept_when_it_is_first_changed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Old.canvas.json");
    let old = r#"{"version":1,"elements":[]}"#;
    std::fs::write(&path, old).unwrap();
    let home = dir.path().join("home");
    let mut host = Host::start(&home);
    assert_eq!(host.ask(json!({ "do": "open", "path": path }))["legacy"], true);
    let converted: Value = serde_json::from_str(BLANK).unwrap();
    assert!(host.ask(json!({ "do": "open", "path": path, "converted": converted }))["ok"].is_object());
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
    host.tool(&path, "writeHtml", json!({ "html": "<div data-name=\"Card\">New</div>" }));
    assert!(std::fs::read_to_string(&path).unwrap().contains("Card"));
    let kept = std::fs::read_dir(home.join("originals")).unwrap().next().unwrap().unwrap().path();
    assert_eq!(std::fs::read_to_string(kept).unwrap(), old);
}

#[test]
fn a_deleted_canvas_is_not_written_back() {
    let dir = tempfile::tempdir().unwrap();
    let path = board(dir.path());
    let mut host = Host::start(&dir.path().join("home"));
    host.ask(json!({ "do": "open", "path": path }));
    std::fs::remove_file(&path).unwrap();
    host.tool(&path, "writeHtml", json!({ "html": "<div>Late</div>" }));
    assert!(!path.exists());
    std::fs::write(&path, BLANK).unwrap();
    wait("the canvas is followed again", || std::fs::read_to_string(&path).is_ok_and(|s| s.contains("Late")));
}

#[test]
fn a_canvas_is_drawn_small_without_opening_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = board(dir.path());
    let mut host = Host::start(&dir.path().join("home"));
    let to = dir.path().join("small.png");
    assert!(host.ask(json!({ "do": "thumbnail", "path": path, "to": to })).get("ok").is_some());
    assert_eq!(std::fs::read(&to).unwrap(), b"", "an empty canvas has no picture");
    host.ask(json!({ "do": "open", "path": path }));
    host.tool(&path, "writeHtml", json!({ "html": "<div style=\"width:200px;height:100px;background:#f00\"></div>" }));
    let before = std::fs::read(&path).unwrap();
    assert!(host.ask(json!({ "do": "thumbnail", "path": path, "to": to })).get("ok").is_some());
    assert!(std::fs::read(&to).unwrap().starts_with(b"\x89PNG"));
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert!(!dir.path().join("home/ports.json").exists() || std::fs::read_to_string(dir.path().join("home/ports.json")).unwrap().matches(',').count() == 0);
    host.end();
}

/// One person's computer, with its copy of the shared canvas.
struct Desk { host: Host, home: PathBuf, path: PathBuf, who: &'static str, inside: bool }

impl Desk {
    fn ask(&mut self, what: &str, more: Value) -> Value {
        let mut request = json!({ "do": what, "path": self.path, "shared": { "user": self.who.to_lowercase(), "name": self.who } });
        request.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let reply = self.host.ask(request);
        assert!(reply.get("ok").is_some(), "{reply}");
        reply["ok"].clone()
    }

    fn hear(&mut self, heard: Value) { self.ask("hear", json!({ "heard": heard })); }

    fn draw(&mut self, html: &str) { let path = self.path.clone(); self.host.draw(&path, html); }

    /// Changes the copy from outside, as Git would, and waits until the canvas has it.
    fn rewrite(&mut self, from: &str, to: &str) {
        self.ask("flush", json!({}));
        let text = self.text();
        assert!(text.contains(from), "{from} in {text}");
        std::fs::write(&self.path, text.replace(from, to)).unwrap();
        self.ask("flush", json!({}));
    }

    fn text(&self) -> String { std::fs::read_to_string(&self.path).unwrap() }

    /// Ends the program without a goodbye, and starts it again on the same copy.
    fn crash(&mut self) {
        self.host = Host::start(&self.home);
        self.inside = false;
    }

    fn kept(&self) -> Vec<String> {
        let Ok(files) = std::fs::read_dir(self.home.join("conflicts")) else { return Vec::new() };
        files.map(|f| std::fs::read_to_string(f.unwrap().path()).unwrap()).collect()
    }
}

/// The workspace's service, as far as one canvas needs it.
struct Room { _dir: tempfile::TempDir, body: Value, times: patch::Times, seq: u64, edits: Vec<Value>, desks: Vec<Desk> }

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Value::Object(a), Value::Object(b)) => a.len() == b.len() && a.iter().all(|(key, a)| b.get(key).is_some_and(|b| same(a, b))),
        _ => a == b,
    }
}

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64 }

impl Room {
    fn open(people: &[&'static str]) -> Room {
        let dir = tempfile::tempdir().unwrap();
        let desks = people.iter().map(|who| {
            let own = dir.path().join(who);
            std::fs::create_dir_all(own.join("copy")).unwrap();
            Desk { path: board(&own.join("copy")), home: own.join("home"), host: Host::start(&own.join("home")), who, inside: false }
        }).collect();
        let mut body: Value = serde_json::from_str(BLANK).unwrap();
        // The maps the library leaves out while they are empty, as the service gives them.
        body["document"]["metadata"]["layerStates"] = json!({});
        let mut room = Room { _dir: dir, body, times: patch::Times::new(), seq: 7, edits: Vec::new(), desks };
        for at in 0..people.len() { room.enter(at); }
        room
    }

    fn enter(&mut self, at: usize) {
        let desk = &mut self.desks[at];
        desk.ask("open", json!({}));
        let mut body = self.body.clone();
        body["written"] = json!(self.times);
        desk.hear(json!({ "t": "meet", "body": body, "seq": self.seq, "now": now() }));
        desk.inside = true;
    }

    fn leave(&mut self, at: usize) {
        self.desks[at].hear(json!({ "t": "apart" }));
        self.desks[at].inside = false;
    }

    /// Passes on the edits that are there.
    fn pass(&mut self) -> bool {
        let mut any = false;
        for at in 0..self.desks.len() {
            let desk = &mut self.desks[at];
            while let Ok(line) = desk.host.lines.try_recv() { if line["event"] == "edit" { desk.host.edits.push(line); } }
            for edit in std::mem::take(&mut self.desks[at].host.edits) {
                if self.desks[at].inside { self.take(at, &edit); }
                any = true;
            }
        }
        any
    }

    /// Passes edits on until nobody has more.
    fn settle(&mut self) {
        let mut quiet = 0;
        while quiet < 12 {
            std::thread::sleep(Duration::from_millis(25));
            quiet = if self.pass() { 0 } else { quiet + 1 };
        }
        for desk in &mut self.desks { if desk.inside { desk.hear(json!({ "t": "saved", "seq": self.seq })); } }
    }

    fn take(&mut self, from: usize, edit: &Value) {
        let spoken = edit["ops"].to_string();
        assert!(!spoken.contains(".0,") && !spoken.contains(".0}") && !spoken.contains(".0]"), "the service would answer with other numbers: {spoken}");
        let mut ops: Vec<patch::Op> = serde_json::from_value(edit["ops"].clone()).unwrap();
        let before = patch::places(&self.body, &ops);
        patch::apply(&mut self.body, &ops);
        let put = self.body.clone();
        patch::repair(&mut self.body, &before);
        let fix = patch::diff(&put, &self.body);
        patch::stamp(&mut self.times, &ops, now());
        self.seq += 1;
        ops.extend(fix.clone());
        self.desks[from].hear(json!({ "t": "ack", "seq": self.seq, "count": edit["count"], "fix": fix }));
        let passed = json!({ "t": "edit", "seq": self.seq, "ops": ops, "from": self.desks[from].who, "count": edit["count"], "agent": edit["agent"] });
        for (at, desk) in self.desks.iter_mut().enumerate() { if at != from && desk.inside { desk.hear(passed.clone()); } }
        self.edits.push(passed);
    }

    fn same(&mut self) {
        self.settle();
        for desk in &mut self.desks {
            desk.ask("flush", json!({}));
            let mut copy: Value = serde_json::from_str(&desk.text()).unwrap();
            if copy["document"]["metadata"]["layerStates"].is_null() { copy["document"]["metadata"]["layerStates"] = json!({}); }
            for part in ["document", "assets", "grids"] { assert!(same(&copy[part], &self.body[part]), "{}'s {part}: {} and {}", desk.who, copy[part], self.body[part]); }
            assert_eq!(desk.ask("waits", json!({})), false, "{} has nothing waiting", desk.who);
        }
    }
}

#[test]
fn what_each_person_draws_reaches_the_other() {
    let mut room = Room::open(&["Ada", "Bo"]);
    room.desks[0].draw("<div data-name=\"Card\" style=\"width:300px\">Hello</div>");
    room.same();
    assert!(room.desks[1].text().contains("Hello"));
    // Both at once, before either has heard of the other's.
    room.desks[0].draw("<div data-name=\"One\">Un</div>");
    room.desks[1].draw("<div data-name=\"Two\">Deux</div>");
    room.desks[1].rewrite("Hello", "Bonjour");
    room.same();
    for desk in &room.desks { for word in ["Un", "Deux", "Bonjour"] { assert!(desk.text().contains(word), "{word}"); } }
    assert_eq!(room.edits.iter().filter(|e| e["from"] == "Ada").count(), 2, "Ada never sends back what Bo drew");
}

#[test]
fn work_drawn_alone_is_kept_through_a_crash_and_joins_when_the_connection_is_back() {
    let mut room = Room::open(&["Ada", "Bo"]);
    room.desks[0].draw("<div data-name=\"Card\" style=\"width:300px;color:#111111\">Hello</div>");
    room.same();
    room.leave(0);
    room.desks[0].draw("<div data-name=\"Alone\">Offline</div>");
    room.desks[1].rewrite("Hello", "From Bo");
    room.settle();
    std::thread::sleep(Duration::from_millis(20));
    room.desks[0].rewrite("Hello", "From Ada");
    std::thread::sleep(Duration::from_millis(600));
    room.desks[0].crash();
    assert_eq!(room.desks[0].ask("waits", json!({})), true);
    room.enter(0);
    room.same();
    for desk in &room.desks { assert!(desk.text().contains("Offline") && desk.text().contains("From Ada") && !desk.text().contains("From Bo")); }
    let kept = room.desks[0].kept();
    assert!(kept.len() == 1 && kept[0].contains("From Bo"), "the older one is kept aside: {kept:?}");
}

#[test]
fn a_lost_answer_is_settled_by_what_was_missed() {
    let mut room = Room::open(&["Ada", "Bo"]);
    room.desks[0].draw("<div data-name=\"Card\">Hello</div>");
    room.same();
    let (seen, seq) = (room.edits.len(), room.seq);
    room.desks[0].draw("<div data-name=\"Sent\">Sent</div>");
    // The service takes it, and Bo draws, while Ada's connection is down.
    while room.desks[0].host.edits.is_empty() { let line = room.desks[0].host.lines.recv_timeout(Duration::from_secs(10)).unwrap(); if line["event"] == "edit" { room.desks[0].host.edits.push(line); } }
    let edit = room.desks[0].host.edits.remove(0);
    room.desks[0].inside = false;
    let Room { body, .. } = &mut room;
    let ops: Vec<patch::Op> = serde_json::from_value(edit["ops"].clone()).unwrap();
    patch::apply(body, &ops);
    room.seq += 1;
    let passed = json!({ "t": "edit", "seq": room.seq, "ops": ops, "from": "Ada", "count": edit["count"] });
    room.desks[1].hear(passed.clone());
    room.edits.push(passed);
    room.desks[1].draw("<div data-name=\"Bo\">Meanwhile</div>");
    room.settle();
    room.leave(0);
    room.desks[0].draw("<div data-name=\"Later\">Later</div>");
    assert_eq!(seq + 2, room.seq);
    let missed = room.edits[seen..].to_vec();
    room.desks[0].hear(json!({ "t": "resume", "seat": "Ada", "edits": missed }));
    room.desks[0].inside = true;
    room.same();
    for desk in &room.desks { for word in ["Sent", "Meanwhile", "Later"] { assert_eq!(desk.text().matches(&format!(">{word}")).count().max(1), 1); assert!(desk.text().contains(word)); } }
}

/// Changes the canvas's file from outside, and lets the engine read it.
fn outside(desk: &mut Desk, change: impl FnOnce(&mut Value)) {
    desk.ask("flush", json!({}));
    let mut file: Value = serde_json::from_str(&desk.text()).unwrap();
    change(&mut file);
    std::fs::write(&desk.path, file.to_string()).unwrap();
    desk.ask("flush", json!({}));
}

#[test]
fn a_picture_brought_while_somebody_was_away_stays() {
    let mut room = Room::open(&["Ada", "Bo"]);
    room.same();
    let seen = room.edits.len();
    room.leave(0);
    outside(&mut room.desks[1], |file| file["assets"] = json!({ "asset_dot": { "name": "Dot", "type": "image/png", "data": "iVBORw0KGgo=" } }));
    room.settle();
    outside(&mut room.desks[1], |file| file["comments"] = json!([{ "id": "comment_1", "anchor": "{\"kind\":\"canvas\"}", "label": "Canvas", "status": "open", "markup": "[]",
        "createdAt": 1, "updatedAt": 1, "messages": [{ "id": "message_1", "author": "user", "body": "Look", "createdAt": 1, "editedAt": null }] }]));
    room.settle();
    assert_eq!(room.edits.len(), seen + 2);
    let missed = room.edits[seen..].to_vec();
    room.desks[0].hear(json!({ "t": "resume", "seat": "Ada", "edits": missed, "saved": room.seq }));
    room.desks[0].inside = true;
    assert_eq!(room.desks[0].ask("waits", json!({})), false, "what was saved meanwhile is known to be");
    room.desks[0].draw("<div>More</div>");
    room.same();
    assert_eq!(room.body["assets"]["asset_dot"]["data"], "iVBORw0KGgo=");
}

#[test]
fn what_others_deleted_stays_deleted_for_who_comes_back() {
    let mut room = Room::open(&["Ada", "Bo"]);
    room.desks[1].draw("<div data-name=\"Gone\">Fleeting</div>");
    // Ada has it, and is away before the service writes it down.
    while !room.desks[0].text().contains("Fleeting") {
        room.pass();
        room.desks[0].ask("flush", json!({}));
    }
    room.desks[0].crash();
    room.desks[0].inside = false;
    outside(&mut room.desks[1], |file| {
        let document = &mut file["document"];
        document["nodes"] = json!({});
        document["roots"] = json!([]);
    });
    room.settle();
    let sent = room.edits.len();
    room.enter(0);
    room.same();
    assert_eq!(room.edits.len(), sent);
    assert!(!room.body.to_string().contains("Fleeting"));
}

#[test]
fn two_people_each_hide_a_first_layer() {
    let mut room = Room::open(&["Ada", "Bo"]);
    room.desks[0].draw("<div data-name=\"One\">Un</div><div data-name=\"Two\">Deux</div>");
    room.same();
    let ids: Vec<String> = room.body["document"]["nodes"].as_object().unwrap().iter().filter(|(_, n)| n["kind"] == "element").map(|(id, _)| id.clone()).collect();
    for at in 0..2 { outside(&mut room.desks[at], |file| file["document"]["metadata"]["layerStates"] = json!({ ids[at].clone(): { "visible": false } })); }
    room.same();
    assert_eq!(room.body["document"]["metadata"]["layerStates"].as_object().unwrap().len(), 2);
}

#[test]
fn pictures_and_comments_travel_with_their_bytes_and_their_writers() {
    let mut room = Room::open(&["Ada", "Bo"]);
    let comment = json!([{ "id": "comment_1", "anchor": "{\"kind\":\"canvas\"}", "label": "Canvas", "status": "open", "markup": "[]", "createdAt": 1, "updatedAt": 1,
        "messages": [{ "id": "message_1", "author": "user", "body": "Look here", "createdAt": 1, "editedAt": null, "agreements": ["user"], "pictures": [] }] }]);
    let mut file: Value = serde_json::from_str(&room.desks[0].text()).unwrap();
    file["comments"] = comment;
    file["assets"] = json!({ "asset_dot": { "name": "Dot", "type": "image/png", "data": "iVBORw0KGgo=" } });
    std::fs::write(&room.desks[0].path, file.to_string()).unwrap();
    room.desks[0].ask("flush", json!({}));
    room.same();
    assert_eq!(room.body["assets"]["asset_dot"]["data"], "iVBORw0KGgo=");
    let author = |text: String| serde_json::from_str::<Value>(&text).unwrap()["comments"][0]["messages"][0]["author"].clone();
    assert_eq!([author(room.desks[0].text()), author(room.desks[1].text()), author(room.body.to_string())], ["user", "person:ada:Ada", "person:ada:Ada"]);
    // Ada's other computer still has her old name, and leaves the message as it is.
    room.desks[1].ask("close", json!({}));
    room.desks[1].inside = false;
    let sent = room.edits.len();
    let body = json!({ "do": "open", "path": room.desks[1].path, "shared": { "user": "ada", "name": "Ada B" } });
    assert!(room.desks[1].host.ask(body).get("ok").is_some());
    let whole = room.body.clone();
    room.desks[1].hear(json!({ "t": "meet", "body": whole, "seq": room.seq, "now": now() }));
    room.desks[1].inside = true;
    room.settle();
    assert_eq!(room.edits.len(), sent);
    room.desks[1].draw("<div>More</div>");
    room.settle();
    assert_eq!([author(room.desks[1].text()), author(room.body.to_string())], ["user", "person:ada:Ada"]);
}

#[test]
fn an_agents_edit_goes_out_under_its_name() {
    let mut room = Room::open(&["Ada"]);
    let path = room.desks[0].path.clone();
    room.desks[0].host.tool(&path, "writeHtml", json!({ "html": "<div>Hi</div>" }));
    assert_eq!(room.desks[0].host.edits[0]["agent"], "claude");
    // Drawn while that one is still on its way, so these wait for its answer.
    for word in ["Again", "Once more"] { room.desks[0].host.tool(&path, "writeHtml", json!({ "html": format!("<div>{word}</div>") })); }
    room.settle();
    assert!(room.edits.len() >= 2 && room.edits.iter().all(|edit| edit["agent"] == "claude"), "{:?}", room.edits.iter().map(|e| &e["agent"]).collect::<Vec<_>>());
}
