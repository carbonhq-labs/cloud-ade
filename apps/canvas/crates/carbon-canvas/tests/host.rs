//! The program as Carbon's server runs it.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const BLANK: &str = include_str!("../blank.canvas.json");

struct Host {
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
        Host { input: child.stdin.take(), child, lines, last: 0 }
    }

    fn ask(&mut self, mut request: Value) -> Value {
        self.last += 1;
        request["id"] = self.last.into();
        writeln!(self.input.as_mut().unwrap(), "{request}").unwrap();
        loop {
            let line = self.lines.recv_timeout(Duration::from_secs(60)).unwrap();
            if line["id"] == self.last { return line; }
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
