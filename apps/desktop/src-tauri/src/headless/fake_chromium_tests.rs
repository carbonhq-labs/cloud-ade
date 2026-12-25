//! What the canvas renderer does around Chromium, with the test playing Chromium's end of the pipe.

use super::*;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

/// One test at a time on the canvas Chromium, whose slots and profile are shared by the process.
static CANVAS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Dropped by a failing assert too, or `play` would keep the runtime from shutting down.
struct Running(String);

impl Drop for Running {
    fn drop(&mut self) {
        close_session(&self.0);
    }
}

fn chromium(session: &str, ready: bool) -> (Running, mpsc::Receiver<Vec<u8>>) {
    let (out, written) = mpsc::channel();
    let child = tokio::process::Command::new("sleep").arg("60").kill_on_drop(true).spawn().unwrap();
    CHROMES.lock().unwrap().insert(
        session.to_string(),
        Chrome { generation: 0, ready, out, _child: child, seen: Instant::now(), creating: VecDeque::new() },
    );
    (Running(session.to_string()), written)
}

fn open_tabs(session: &str) -> [i32; 2] {
    let ids = [0, 1].map(|_| NEXT_TAB.fetch_add(1, Ordering::SeqCst));
    TABS.lock().unwrap().extend(ids.map(|id| Tab {
        id,
        session: session.to_string(),
        target: Some(format!("target-{id}")),
        cdp: Some(format!("cdp-{id}")),
        url: String::new(),
        title: String::new(),
        loading: false,
    }));
    ids
}

fn sent(written: &mpsc::Receiver<Vec<u8>>) -> Option<Value> {
    let bytes = written.try_recv().ok()?;
    Some(serde_json::from_slice(&bytes[..bytes.len() - 1]).unwrap())
}

/// A page's call the test has yet to answer.
struct Held {
    id: Value,
    page: String,
}

impl Held {
    fn answer(self, result: Value) {
        dispatch(&CANVAS_PROFILE, &json!({ "id": self.id, "sessionId": self.page, "result": result }));
    }

    fn refuse(self) {
        dispatch(&CANVAS_PROFILE, &json!({ "id": self.id, "sessionId": self.page, "error": { "message": "refused" } }));
    }

    fn crash(self) {
        dispatch(&CANVAS_PROFILE, &json!({ "method": "Target.targetCrashed", "params": { "targetId": self.page } }));
    }
}

/// Answers every call on the canvas Chromium but those `held` picks, which go to the test. On a
/// blocking thread, which also stops tokio's paused clock from moving by itself.
fn play(written: mpsc::Receiver<Vec<u8>>, held: fn(&Value) -> bool) -> UnboundedReceiver<Held> {
    let (tx, rx) = unbounded_channel();
    tokio::task::spawn_blocking(move || {
        for bytes in written {
            let call: Value = serde_json::from_slice(&bytes[..bytes.len() - 1]).unwrap();
            if held(&call) {
                let _ = tx.send(Held { id: call["id"].clone(), page: call["sessionId"].as_str().unwrap().into() });
                continue;
            }
            let result = if call["method"] == "Target.createTarget" {
                let page = uuid::Uuid::new_v4().to_string();
                let info = json!({ "type": "page", "targetId": page, "url": "about:blank" });
                dispatch(&CANVAS_PROFILE, &json!({
                    "method": "Target.attachedToTarget", "params": { "sessionId": page, "targetInfo": info },
                }));
                json!({ "targetId": page })
            } else {
                json!({ "result": { "value": { "width": 1, "height": 1 } } })
            };
            dispatch(&CANVAS_PROFILE, &json!({ "id": call["id"], "sessionId": call["sessionId"], "result": result }));
        }
    });
    rx
}

/// Lets every task and the played Chromium run for `ms` of real time, whatever tokio's clock says.
async fn turn(ms: u64) {
    for _ in 0..ms.div_ceil(5) {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

async fn next(held: &mut UnboundedReceiver<Held>) -> Held {
    for _ in 0..4000 {
        if let Ok(call) = held.try_recv() {
            return call;
        }
        turn(5).await;
    }
    panic!("nothing reached Chromium");
}

async fn none_more(held: &mut UnboundedReceiver<Held>) {
    turn(150).await;
    assert!(held.try_recv().is_err(), "one more reached Chromium");
}

fn renders(call: &Value) -> bool {
    call["params"]["expression"].as_str().is_some_and(|e| e.starts_with("CanvasAgent."))
}

/// Starts a capture and brings it past its render, so all it has left to wait for is its turn. The
/// clock may only move from there, or a setup call still on its way would time out.
async fn capture(held: &mut UnboundedReceiver<Held>) -> tokio::task::JoinHandle<Result<String, String>> {
    let capture = render(Some("png"));
    next(held).await.answer(json!({ "result": { "value": { "width": 1, "height": 1 } } }));
    capture
}

fn render(capture: Option<&'static str>) -> tokio::task::JoinHandle<Result<String, String>> {
    tokio::spawn(render_canvas("", "render", json!(["{}"]), [1, 1], capture))
}

#[tokio::test]
async fn chromium_exiting_fails_every_call_in_flight() {
    let session = uuid::Uuid::now_v7().to_string();
    let (_running, _written) = chromium(&session, true);
    let ids = open_tabs(&session);
    let answers = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(automation::eval(ids[0], "1"), automation::eval(ids[1], "1"), async { gone(&session, 0) })
    })
    .await
    .expect("a call outlived its Chromium");
    assert!(answers.0.is_err() && answers.1.is_err());
}

#[tokio::test]
async fn a_crashed_page_fails_its_own_calls_and_no_others() {
    let session = uuid::Uuid::now_v7().to_string();
    let (running, written) = chromium(&session, true);
    let ids = open_tabs(&session);
    let other = tokio::spawn(async move { automation::eval(ids[1], "1").await });
    let target = format!("target-{}", ids[0]);
    let crashed = json!({ "method": "Target.targetCrashed", "params": { "targetId": target } });
    let answer = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(automation::eval(ids[0], "1"), async { dispatch(&session, &crashed) }).0
    })
    .await
    .expect("a call outlived its page");
    assert!(answer.is_err());
    assert!(live(ids[1]) && !other.is_finished());
    // Kept to reopen on its url, and the dead page not left behind when it does.
    let discarded: Vec<bool> = tabs_of(&session).iter().map(|t| t.discarded).collect();
    assert_eq!(discarded, [true, false]);
    let closes = std::iter::from_fn(|| sent(&written)).filter(|m| m["method"] == "Target.closeTarget");
    assert_eq!(closes.map(|m| m["params"]["targetId"].clone()).collect::<Vec<_>>(), [json!(target)]);
    drop(running);
    assert!(other.await.unwrap().is_err());
}

#[tokio::test]
async fn three_canvases_render_at_once_and_a_crashed_one_gives_its_place_back() {
    let _alone = CANVAS.lock().await;
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, renders);
    let renders: Vec<_> = (0..5).map(|_| render(None)).collect();
    let [first, second, third] = [next(&mut held).await, next(&mut held).await, next(&mut held).await];
    none_more(&mut held).await;
    assert_eq!(tabs_of(&CANVAS_PROFILE).len(), 3);

    let done = || json!({ "result": { "value": "done" } });
    first.crash();
    let fourth = next(&mut held).await;
    none_more(&mut held).await;
    second.answer(done());
    let fifth = next(&mut held).await;
    for call in [third, fourth, fifth] {
        call.answer(done());
    }
    let mut failed = 0;
    for render in renders {
        failed += usize::from(render.await.unwrap().is_err());
    }
    assert_eq!(failed, 1);
    assert_eq!(CANVAS_RENDERS.available_permits(), CANVAS_SLOTS as usize);
    assert!(tabs_of(&CANVAS_PROFILE).is_empty());
}

/// However a capture ends, the next one starts, with its whole time limit left.
#[tokio::test(start_paused = true)]
async fn captures_take_turns_and_every_ending_passes_the_turn_on() {
    let _alone = CANVAS.lock().await;
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, |call| renders(call) || call["method"] == "Page.captureScreenshot");
    let png = || json!({ "data": "AA==" });
    let almost = TIMEOUT - Duration::from_secs(1);
    for ending in ["answered", "refused", "crashed", "timed out", "cancelled"] {
        let first = capture(&mut held).await;
        let shot = next(&mut held).await;
        let second = capture(&mut held).await;
        none_more(&mut held).await;
        tokio::time::advance(almost).await;
        turn(20).await;
        assert!(!first.is_finished() && !second.is_finished(), "{ending}");
        match ending {
            "answered" => shot.answer(png()),
            "refused" => shot.refuse(),
            "crashed" => shot.crash(),
            "timed out" => tokio::time::advance(Duration::from_secs(2)).await,
            _ => first.abort(),
        }
        let shot = next(&mut held).await;
        assert_eq!(matches!(first.await, Ok(Ok(_))), ending == "answered", "{ending}");
        tokio::time::advance(almost).await;
        turn(20).await;
        assert!(!second.is_finished(), "{ending}: the wait came out of the capture's own time");
        shot.answer(png());
        second.await.unwrap().unwrap();
        assert!(CANVAS_CAPTURE.try_lock().is_ok(), "{ending}");
        assert_eq!(CANVAS_RENDERS.available_permits(), CANVAS_SLOTS as usize, "{ending}");
    }
}

#[tokio::test]
async fn an_unused_chromium_stays_while_a_canvas_renders() {
    let _alone = CANVAS.lock().await;
    let (_running, _written) = chromium(&CANVAS_PROFILE, true);
    let rendering = CANVAS_RENDERS.acquire().await.unwrap();
    close_unused(&CANVAS_PROFILE);
    assert!(alive(&CANVAS_PROFILE));
    drop(rendering);
    close_unused(&CANVAS_PROFILE);
    assert!(!alive(&CANVAS_PROFILE));
}

/// `launch` closes every page it finds, so a tab opened before it is done would be lost.
#[tokio::test]
async fn a_tab_asked_for_during_a_cold_start_opens_after_it() {
    let session = uuid::Uuid::now_v7().to_string();
    let (_running, written) = chromium(&session, false);
    let launching = LAUNCH.lock().await;
    let owner = session.clone();
    let tab = tokio::spawn(async move { create_tab(&owner, "about:blank", None).await });
    turn(100).await;
    assert_eq!(sent(&written), None);
    CHROMES.lock().unwrap().get_mut(&session).unwrap().ready = true;
    drop(launching);
    turn(100).await;
    assert_eq!(sent(&written).unwrap()["method"], "Target.createTarget");
    tab.abort();
}

/// In a process of its own, for a `CARBON_HOME` holding a Chromium that exits as it starts.
#[tokio::test]
async fn commands_waiting_on_a_failed_start_share_its_failure() {
    use std::os::unix::fs::PermissionsExt;
    const HOME: &str = "CARBON_FAILED_START_TEST_HOME";
    let Some(home) = std::env::var_os(HOME).map(PathBuf::from) else {
        let home = std::env::temp_dir().join(format!("carbon-failed-start-{}", uuid::Uuid::now_v7()));
        let run = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "headless::fake_chromium_tests::commands_waiting_on_a_failed_start_share_its_failure"])
            .env("CARBON_HOME", &home)
            .env(HOME, &home)
            .output()
            .unwrap();
        let _ = std::fs::remove_dir_all(&home);
        let said = String::from_utf8_lossy(&run.stdout);
        assert!(run.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&run.stderr));
        return;
    };
    let exe = download::binary_under(&home);
    let folder = exe.parent().unwrap();
    std::fs::create_dir_all(folder).unwrap();
    let script = "#!/bin/sh\necho >> \"$(dirname \"$0\")/starts\"\nsleep 0.5\necho 'FATAL: broken' >&2\nexit 1\n";
    std::fs::write(&exe, script).unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let starts = || std::fs::read_to_string(folder.join("starts")).unwrap().lines().count();
    let session = uuid::Uuid::now_v7().to_string();
    let start = || chrome_for(&session);
    let (a, b, c) = tokio::join!(start(), start(), start());
    assert!(a.as_ref().unwrap_err().contains("FATAL: broken"), "{a:?}");
    assert_eq!([&b, &c], [&a, &a]);
    assert_eq!(starts(), 1);
    // One that comes later tries for itself, or a repaired Chromium would never be found.
    assert_eq!(start().await, a);
    assert_eq!(starts(), 2);
}
