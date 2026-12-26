//! What the canvas renderer does around Chromium, with the test playing Chromium's end of the pipe.

use super::*;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

/// One test at a time on the canvas Chromium, whose slots and profile are shared by the process.
static CANVAS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Dropped by a failing assert too, or `play` would keep the runtime from shutting down.
struct Running {
    session: String,
    generation: u64,
}

impl Drop for Running {
    fn drop(&mut self) {
        close_session(&self.session);
    }
}

fn chromium(session: &str, ready: bool) -> (Running, mpsc::Receiver<Vec<u8>>) {
    let (out, written) = mpsc::channel();
    let child = tokio::process::Command::new("sleep").arg("60").kill_on_drop(true).spawn().unwrap();
    // Its own, since `gone` fails every call of the generation it is given.
    let generation = GENERATION.fetch_add(1, Ordering::Relaxed);
    CHROMES.lock().unwrap().insert(
        session.to_string(),
        Chrome { generation, ready, out, _child: child, seen: Instant::now(), creating: VecDeque::new() },
    );
    (Running { session: session.to_string(), generation }, written)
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
    expression: String,
}

impl Held {
    fn answer(self, result: Value) {
        dispatch(&CANVAS_PROFILE, &json!({ "id": self.id, "sessionId": self.page, "result": result }));
    }

    fn refuse(self) {
        dispatch(&CANVAS_PROFILE, &json!({ "id": self.id, "sessionId": self.page, "error": { "message": "refused" } }));
    }

    /// Cut short on its way, so no part of it can be believed.
    fn garble(self) {
        hear(&CANVAS_PROFILE, format!(r#"{{"id":{},"result":{{"result":{{"value":"{{\"data\":null,"#, self.id).as_bytes());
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
                let _ = tx.send(Held { id: call["id"].clone(), page: call["sessionId"].as_str().unwrap_or_default().into(),
                    expression: call["params"]["expression"].as_str().unwrap_or_default().into() });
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
async fn capture(held: &mut UnboundedReceiver<Held>) -> tokio::task::JoinHandle<Result<String, Unrendered>> {
    let capture = render(Some("png"));
    next(held).await.answer(json!({ "result": { "value": { "width": 1, "height": 1 } } }));
    capture
}

fn render(capture: Option<&'static str>) -> tokio::task::JoinHandle<Result<String, Unrendered>> {
    render_doc("{}".into(), capture)
}

fn render_doc(doc: String, capture: Option<&'static str>) -> tokio::task::JoinHandle<Result<String, Unrendered>> {
    tokio::spawn(async move { render_canvas("", "render", &json!([doc]), [1, 1], capture).await })
}

fn lost(result: Result<String, Unrendered>) -> String {
    match result {
        Err(Unrendered::Lost(why)) => why,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn chromium_exiting_fails_every_call_in_flight() {
    let session = uuid::Uuid::now_v7().to_string();
    let (running, _written) = chromium(&session, true);
    let ids = open_tabs(&session);
    let answers = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(automation::eval(ids[0], "1"), automation::eval(ids[1], "1"), async { gone(&session, running.generation) })
    })
    .await
    .expect("a call outlived its Chromium");
    assert!(answers.0.is_err() && answers.1.is_err());
}

/// What Chromium writes for the call `sent`, with `result` as it stands.
fn reply(sent: &Value, result: &str) -> Vec<u8> {
    format!(r#"{{"id":{},"result":{result},"sessionId":{}}}"#, sent["id"], sent["sessionId"]).into_bytes()
}

#[tokio::test]
async fn half_an_emoji_in_an_answer_is_replaced_and_in_an_event_too() {
    let session = uuid::Uuid::now_v7().to_string();
    let (_running, written) = chromium(&session, true);
    let [tab, _] = open_tabs(&session);
    let answer = async {
        let call = sent(&written).unwrap();
        hear(&session, format!(r#"{{"method":"Runtime.consoleAPICalled","params":{{"type":"error","args":[{{"value":"log \ud83d"}}]}},"sessionId":"cdp-{tab}"}}"#).as_bytes());
        hear(&session, &reply(&call, r#"{"result":{"value":"\ud83d \\ud83d \ud83d\ude00"}}"#));
    };
    let (value, ()) = tokio::join!(automation::eval(tab, "1"), answer);
    assert_eq!(value.unwrap(), "\u{fffd} \\ud83d 😀");
    set_active(&session, Some(tab));
    let (text, _) = automation::run(&session, carbon_proto::BrowserAction::Errors, false).await.unwrap();
    assert_eq!(text, "[error] log \u{fffd}");
}

#[tokio::test(start_paused = true)]
async fn an_unreadable_answer_fails_its_own_call_at_once_and_no_other() {
    let session = uuid::Uuid::now_v7().to_string();
    let (_running, written) = chromium(&session, true);
    let ids = open_tabs(&session);
    let asked = tokio::time::Instant::now();
    let other = tokio::spawn(async move { automation::eval(ids[1], "1").await });
    turn(5).await;
    let theirs = sent(&written).unwrap();
    // Each names the other call's id, in the page's own text and as a key of it.
    let bait = format!(r#""id":{0},"a":"\"id\":{0},""#, theirs["id"]);
    for result in [format!(r#"{{{bait},"b":{}1{}}}"#, "[".repeat(200), "]".repeat(200)), format!("{{{bait},"), format!(r#"{{{bait},"b":"\ud83"#)] {
        let answer = async { hear(&session, &reply(&sent(&written).unwrap(), &result)) };
        let (mine, ()) = tokio::join!(automation::eval(ids[0], "1"), answer);
        assert!(mine.unwrap_err().starts_with(automation::UNREADABLE), "{result}");
    }
    // This module's own calls are filed apart.
    let answer = async { hear(&session, &reply(&sent(&written).unwrap(), "{")) };
    let (own, ()) = tokio::join!(call(&session, None, "Target.getTargets", json!({})), answer);
    assert!(own.unwrap_err().starts_with(automation::UNREADABLE));
    // Nothing says whose these are, so nobody is answered.
    for stray in ["", "{", r#"{"method":"Runtime.consoleAPICalled","params":{"#, r#"{"id":"#, r#"{"id":7"#, r#"{"id":99999999999,"#] {
        hear(&session, stray.as_bytes());
    }
    hear(&session, format!(r#"{{"method":"x","params":{{{bait}"#).as_bytes());
    assert!(!other.is_finished() && alive(&session) && live(ids[0]));
    hear(&session, &reply(&theirs, r#"{"result":{"value":"theirs"}}"#));
    assert_eq!(other.await.unwrap().unwrap(), "theirs");
    assert_eq!(asked.elapsed(), Duration::ZERO);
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

/// However a capture ends, the next one starts, with its whole turn left.
#[tokio::test(start_paused = true)]
async fn captures_take_turns_and_every_ending_passes_the_turn_on() {
    let _alone = CANVAS.lock().await;
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, |call| renders(call) || call["method"] == "Page.captureScreenshot");
    let png = || json!({ "data": "AA==" });
    let almost = CAPTURE_TURN - Duration::from_secs(1);
    for ending in ["answered", "refused", "crashed", "cancelled"] {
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
            _ => first.abort(),
        }
        let shot = next(&mut held).await;
        assert_eq!(matches!(first.await, Ok(Ok(_))), ending == "answered", "{ending}");
        tokio::time::advance(almost).await;
        turn(20).await;
        assert!(!second.is_finished(), "{ending}");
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

/// A page that never makes its image gives up its turn and all but one place, yet keeps its own time.
#[tokio::test(start_paused = true)]
async fn a_stuck_image_holds_the_next_one_up_for_its_turn_alone() {
    let _alone = CANVAS.lock().await;
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, |call| renders(call) || call["method"] == "Page.captureScreenshot");
    let size = || json!({ "result": { "value": { "width": 1, "height": 1 } } });
    let stuck = render_doc("x".repeat(CANVAS_SLOTS as usize * CANVAS_SLOT_BYTES), Some("png"));
    next(&mut held).await.answer(size());
    let shot = next(&mut held).await;
    let other = render(Some("png"));
    tokio::time::advance(CAPTURE_TURN - Duration::from_secs(1)).await;
    none_more(&mut held).await;
    tokio::time::advance(Duration::from_secs(1)).await;
    next(&mut held).await.answer(size());
    next(&mut held).await.answer(json!({ "data": "AA==" }));
    other.await.unwrap().unwrap();
    assert!(!stuck.is_finished());
    tokio::time::advance(TIMEOUT).await;
    let ended = stuck.await.unwrap();
    assert!(matches!(ended, Err(Unrendered::TimedOut(_))), "{ended:?}");
    drop(shot);
    assert!(tabs_of(&CANVAS_PROFILE).is_empty());
    assert_eq!(CANVAS_RENDERS.available_permits(), CANVAS_SLOTS as usize);
}

/// A layer may be called anything, so an error's words never say whose fault it was.
#[tokio::test]
async fn a_commands_own_error_is_never_taken_for_chromiums() {
    let _alone = CANVAS.lock().await;
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, renders);
    let command = render(None);
    let said = "Error: Unknown Canvas ID: Runtime.evaluate timed out after 30s";
    next(&mut held).await.answer(json!({ "exceptionDetails": { "exception": { "description": said } } }));
    let ended = command.await.unwrap();
    assert!(matches!(&ended, Err(Unrendered::Refused(why)) if why == said), "{ended:?}");
}

fn pings(call: &Value) -> bool {
    call["method"] == "Browser.getVersion"
}

#[tokio::test(start_paused = true)]
async fn a_frozen_chromium_is_closed_with_its_tabs_and_a_busy_page_is_not() {
    let _alone = CANVAS.lock().await;
    // Its page works on while the browser process answers.
    {
        let (_running, written) = chromium(&CANVAS_PROFILE, true);
        let mut held = play(written, renders);
        let busy = render(None);
        let call = next(&mut held).await;
        for _ in 0..TIMEOUT.as_secs() - 2 {
            tokio::time::advance(Duration::from_secs(1)).await;
            turn(5).await;
        }
        assert!(alive(&CANVAS_PROFILE) && !busy.is_finished());
        call.answer(json!({ "result": { "value": "done" } }));
        assert_eq!(busy.await.unwrap().unwrap(), "done");
    }
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, |call| renders(call) || pings(call));
    let commands = [render(None), render(None)];
    // Two pings and two renders, none of them answered.
    let _silent = [next(&mut held).await, next(&mut held).await, next(&mut held).await, next(&mut held).await];
    tokio::time::advance(FROZEN_AFTER).await;
    for command in commands {
        assert!(lost(command.await.unwrap()).contains("Nothing was saved"));
    }
    assert!(!alive(&CANVAS_PROFILE));
    assert!(tabs_of(&CANVAS_PROFILE).is_empty());
    assert_eq!(CANVAS_RENDERS.available_permits(), CANVAS_SLOTS as usize);
}

/// `launch` closes every page it finds, so a tab opened before it is done would be lost.
#[tokio::test]
async fn a_tab_asked_for_during_a_cold_start_opens_after_it() {
    let session = uuid::Uuid::now_v7().to_string();
    let (_running, written) = chromium(&session, false);
    let starting = start_of(&session);
    let launching = starting.lock().await;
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

/// Runs `test` again in a process of its own, with a `CARBON_HOME` whose Chromium is `script`.
/// Answers with that binary there, and `None` in the process that only started it.
fn with_chromium(test: &str, script: &str) -> Option<PathBuf> {
    const HOME: &str = "CARBON_FAKE_CHROMIUM_TEST_HOME";
    if let Some(home) = std::env::var_os(HOME) {
        let exe = download::binary_under(Path::new(&home));
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        install(&exe, script);
        return Some(exe);
    }
    let home = std::env::temp_dir().join(format!("carbon-fake-chromium-{}", uuid::Uuid::now_v7()));
    let run = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &format!("headless::fake_chromium_tests::{test}")])
        .env("CARBON_HOME", &home)
        .env(HOME, &home)
        .output()
        .unwrap();
    let _ = std::fs::remove_dir_all(&home);
    let said = String::from_utf8_lossy(&run.stdout);
    assert!(run.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&run.stderr));
    None
}

fn install(exe: &Path, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let new = exe.with_extension("new");
    std::fs::write(&new, format!("#!/bin/bash\necho >> \"$(dirname \"$0\")/starts\"\n{script}")).unwrap();
    std::fs::set_permissions(&new, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::rename(&new, exe).unwrap();
}

fn starts(exe: &Path) -> usize {
    std::fs::read_to_string(exe.with_file_name("starts")).unwrap_or_default().lines().count()
}

/// Notes its flags in `flags`, then answers a request for cookies with the file called `cookies`, or
/// never while there is none. With one called `locks`, only the check on a copy gets an answer.
#[cfg(target_os = "linux")]
const ASKED_FOR_COOKIES: &str = r#"here=$(dirname "$0"); echo "$*" >> "$here/flags"
while IFS= read -r -d '' call <&3; do
  id=${call#*\"id\":}; id=${id%%[,\}]*}
  case $call in
    *getCookies*) [ -e "$here/cookies" ] && { [[ $* == *carbon-cookie-check* ]] || [ ! -e "$here/locks" ]; } && printf '{"id":%s,"result":%s}\0' "$id" "$(cat "$here/cookies")" >&4;;
    *) printf '{"id":%s,"result":{"targetInfos":[]}}\0' "$id" >&4;;
  esac
done
"#;

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_profile_keeps_the_key_its_cookies_were_saved_with() {
    let Some(exe) = with_chromium("a_profile_keeps_the_key_its_cookies_were_saved_with", ASKED_FOR_COOKIES) else { return };
    let flags = || {
        let file = exe.with_file_name("flags");
        let said = std::fs::read_to_string(&file).unwrap_or_default();
        let _ = std::fs::remove_file(file);
        said.lines().map(str::to_owned).collect::<Vec<_>>()
    };
    const BUILT_IN: &str = "--password-store=basic";

    // Neither the canvas's profile nor a new one ever waits for a keyring.
    let fresh = uuid::Uuid::now_v7().to_string();
    start_canvas_renderer().await.unwrap();
    chrome_for(&fresh).await.unwrap();
    close_session(&CANVAS_PROFILE);
    close_session(&fresh);
    let said = flags();
    assert!(said.len() == 2 && said.iter().all(|s| s.contains(BUILT_IN)), "{said:?}");

    let session = uuid::Uuid::now_v7().to_string();
    let profile = browser_dir().join(&session);
    let file = profile.join("Default/Cookies");
    let saved: &[u8] = include_bytes!("fixtures/cookies.db");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, saved).unwrap();
    let opened = format!("--user-data-dir={} ", profile.display());
    let untouched = |said: &[String]| {
        assert!(said.len() == 1 && !said[0].contains(&opened) && !said[0].contains(BUILT_IN), "{said:?}");
        assert_eq!(std::fs::read(&file).unwrap(), saved);
        assert_eq!(std::fs::read_dir(&profile).unwrap().count(), 1, "the copy is gone");
    };

    // A keyring that never answers, for two commands at once.
    let asked = Instant::now();
    let (one, two) = tokio::join!(chrome_for(&session), chrome_for(&session));
    let why = one.unwrap_err();
    assert!(why.contains("keyring is locked") && why.contains("Unlock") && why.contains("new Carbon session"), "{why}");
    assert_eq!(two.unwrap_err(), why);
    assert!(asked.elapsed() < Duration::from_secs(15), "{:?}", asked.elapsed());
    untouched(&flags());

    // None there: Chromium reads the cookies it has the key to, and would delete the others.
    std::fs::write(exe.with_file_name("cookies"), r#"{"cookies":[{"name":"builtin","domain":"one.test"}]}"#).unwrap();
    let why = chrome_for(&session).await.unwrap_err();
    assert!(why.contains("can't open now") && why.contains("new Carbon session"), "{why}");
    assert!(why.contains(&format!("move {} away: that signs it out", file.display())), "{why}");
    untouched(&flags());

    std::fs::write(exe.with_file_name("cookies"), r#"{"cookies":[{"name":"keyring","domain":"two.test"}]}"#).unwrap();
    chrome_for(&session).await.unwrap();
    close_session(&session);
    let said = flags();
    assert!(said.len() == 2 && said[1].contains(&opened) && !said[1].contains(BUILT_IN), "{said:?}");

    std::fs::write(&file, "not a cookie file").unwrap();
    let why = chrome_for(&session).await.unwrap_err();
    assert!(why.contains("can't tell") && why.contains("left as they were") && why.contains("away: that signs it out"), "{why}");
    assert!(flags().is_empty());

    // Moved away as the refusals say. A check killed halfway left its copy, and Chromium its journal.
    std::fs::rename(&file, file.with_extension("old")).unwrap();
    std::fs::write(profile.join("Default/Cookies-journal"), include_bytes!("fixtures/cookies.db-journal")).unwrap();
    std::fs::create_dir_all(profile.join("carbon-cookie-check/Default")).unwrap();
    chrome_for(&session).await.unwrap();
    close_session(&session);
    let said = flags();
    assert!(said.len() == 1 && said[0].contains(BUILT_IN), "{said:?}");
    assert!(!profile.join("carbon-cookie-check").exists());
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_session_waiting_for_the_keyring_holds_up_no_other() {
    let Some(exe) = with_chromium("a_session_waiting_for_the_keyring_holds_up_no_other", ASKED_FOR_COOKIES) else { return };
    let sealed = || {
        let session = uuid::Uuid::now_v7().to_string();
        let default = browser_dir().join(&session).join("Default");
        std::fs::create_dir_all(&default).unwrap();
        std::fs::write(default.join("Cookies"), include_bytes!("fixtures/cookies.db")).unwrap();
        session
    };
    let waiting = |session: String| tokio::spawn(async move { chrome_for(&session).await });
    let others_start = async || {
        let asked = Instant::now();
        let fresh = uuid::Uuid::now_v7().to_string();
        let (canvas, new) = tokio::join!(start_canvas_renderer(), chrome_for(&fresh));
        canvas.and(new).unwrap();
        assert!(asked.elapsed() < Duration::from_secs(5), "{:?}", asked.elapsed());
        close_session(&CANVAS_PROFILE);
        close_session(&fresh);
    };

    // At the check, then with the check passed and the keyring locked before the real start.
    for passed in [false, true] {
        if passed {
            std::fs::write(exe.with_file_name("cookies"), r#"{"cookies":[{"name":"keyring","domain":"two.test"}]}"#).unwrap();
            std::fs::write(exe.with_file_name("locks"), "").unwrap();
        }
        let held = [sealed(), sealed()].map(waiting);
        tokio::time::sleep(Duration::from_secs(2)).await;
        others_start().await;
        assert!(held.iter().all(|h| !h.is_finished()));
        for held in held {
            let why = held.await.unwrap().unwrap_err();
            assert!(why.contains("keyring is locked"), "{why}");
        }
    }
}

const BROKEN: &str = "sleep 0.5\necho 'FATAL: broken' >&2\nexit 1\n";

#[tokio::test]
async fn commands_waiting_on_a_failed_start_share_its_failure() {
    let Some(exe) = with_chromium("commands_waiting_on_a_failed_start_share_its_failure", BROKEN) else { return };
    let session = uuid::Uuid::now_v7().to_string();
    let start = || chrome_for(&session);
    let (a, b, c) = tokio::join!(start(), start(), start());
    assert!(a.as_ref().unwrap_err().contains("FATAL: broken"), "{a:?}");
    assert_eq!([&b, &c], [&a, &a]);
    assert_eq!(starts(&exe), 1);
    // An agent browser that comes later tries for itself, or a repaired Chromium would never be found.
    assert_eq!(start().await, a);
    assert_eq!(starts(&exe), 2);
}

/// Lets the wait before the next try pass.
fn later() {
    let mut down = CANVAS_DOWN.lock().unwrap();
    let down = down.as_mut().unwrap();
    down.at -= down.wait;
}

#[tokio::test]
async fn a_failed_canvas_start_is_tried_again_soon_and_after_a_second_one_later() {
    let Some(exe) = with_chromium("a_failed_canvas_start_is_tried_again_soon_and_after_a_second_one_later", BROKEN) else { return };
    let refused = || async { start_canvas_renderer().await.unwrap_err() };
    assert!(!canvas_renderer_starts().await);
    let why = refused().await;
    assert!(why.contains("FATAL: broken") && why.contains("tries again in a few seconds"), "{why}");
    assert!(!canvas_renderer_starts().await);
    assert_eq!(starts(&exe), 1);
    for tries in [2, 3] {
        later();
        refused().await;
        let why = refused().await;
        assert!(why.contains("tries again in 5 min"), "{why}");
        assert_eq!(starts(&exe), tries);
    }
    // Written over in place, with the size and time it had.
    let file = std::fs::File::options().write(true).open(&exe).unwrap();
    file.set_modified(file.metadata().unwrap().modified().unwrap()).unwrap();
    drop(file);
    refused().await;
    assert_eq!(starts(&exe), 4);
    assert!(refused().await.contains("in a few seconds"));
}

/// Broken for as long as a file called `broken` lies beside it.
const MENDABLE: &str = r#"[ -e "$(dirname "$0")/broken" ] && exit 1
while IFS= read -r -d '' call <&3; do
  id=${call#*\"id\":}; id=${id%%[,\}]*}
  printf '{"id":%s,"result":{"targetInfos":[]}}\0' "$id" >&4
done
"#;

#[tokio::test]
async fn any_chromium_that_starts_ends_the_wait_and_a_folder_error_starts_none() {
    let Some(exe) = with_chromium("any_chromium_that_starts_ends_the_wait_and_a_folder_error_starts_none", MENDABLE) else { return };
    let broken = exe.with_file_name("broken");
    std::fs::write(&broken, "").unwrap();
    assert!(start_canvas_renderer().await.is_err());
    later();
    assert!(start_canvas_renderer().await.is_err());
    std::fs::remove_file(&broken).unwrap();
    assert!(start_canvas_renderer().await.unwrap_err().contains("5 min"));
    let agent = uuid::Uuid::now_v7().to_string();
    chrome_for(&agent).await.unwrap();
    start_canvas_renderer().await.unwrap();
    close_session(&agent);
    close_session(&CANVAS_PROFILE);

    let browsers = browser_dir();
    std::fs::rename(&browsers, browsers.with_extension("old")).unwrap();
    std::fs::write(&browsers, "").unwrap();
    let why = start_canvas_renderer().await.unwrap_err();
    assert!(why.contains("could not create") && !why.contains("tries again"), "{why}");
    std::fs::remove_file(&browsers).unwrap();
    start_canvas_renderer().await.unwrap();
    close_session(&CANVAS_PROFILE);
}

/// A canvas in an attached project, for a test in a home of its own.
async fn canvas(layers: Value) -> (String, PathBuf) {
    let project = crate::store::get_home_app_dir().await.unwrap().join("project");
    std::fs::create_dir_all(project.join("canvases")).unwrap();
    let project = std::fs::canonicalize(project).unwrap();
    crate::projects::add_project(&project.to_string_lossy()).await.unwrap();
    let file = project.join("canvases/Test.canvas.json");
    std::fs::write(&file, json!({ "version": 1, "elements": layers }).to_string()).unwrap();
    (project.to_string_lossy().into_owned(), file)
}

fn edit(project: &str, command: Value) -> tokio::task::JoinHandle<anyhow::Result<Value>> {
    let req = json!({ "project": project, "folder": "", "canvas": "Test", "revision": null, "command": command });
    tokio::spawn(async move { crate::canvas_commands::request(serde_json::from_value(req).unwrap(), &crate::sink::Sink::new(|_, _| {})).await })
}

fn text_layer(id: &str, rotate: &str) -> Value {
    json!({ "id": id, "page": "page-1", "parent": null, "name": id, "kind": "Text", "text": "Hi", "x": 10, "y": 20,
        "style": { "width": "max-content", "height": "fit-content", "rotate": rotate }, "effects": [] })
}

fn saved(file: &Path) -> Vec<Value> {
    let doc: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    doc["elements"].as_array().unwrap().clone()
}

/// Which commands ask to be measured is listed twice, in `may_need_renderer` and in agentCommands.js.
#[tokio::test]
async fn a_command_that_asks_to_be_measured_unlisted_is_run_again_and_saved() {
    if with_chromium("a_command_that_asks_to_be_measured_unlisted_is_run_again_and_saved", "exit 1\n").is_none() { return };
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, renders);
    let mut long = text_layer("long", "0deg");
    long["text"] = json!("a".repeat(1 << 20));
    // Large enough to go to Chromium first. A rename is on neither list.
    let (project, file) = canvas(json!([long])).await;
    let renamed = edit(&project, json!({ "group": "layer", "args": { "op": "rename", "id": "long", "name": "Renamed" } }));
    let first = next(&mut held).await;
    assert!(first.expression.starts_with("CanvasAgent.run("));
    first.answer(json!({ "result": { "value": r#"{"data":null,"measure":true}"# } }));
    let second = next(&mut held).await;
    assert!(second.expression.starts_with("CanvasAgent.render("));
    let mut doc: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    doc["elements"][0]["name"] = json!("Renamed");
    let answer = json!({ "data": { "id": "long" }, "content": doc.to_string() }).to_string();
    second.answer(json!({ "result": { "value": answer } }));
    assert_eq!(renamed.await.unwrap().unwrap()["data"]["id"], "long");
    assert_eq!(saved(&file)[0]["name"], "Renamed");
}

#[tokio::test]
async fn an_edit_whose_answer_cannot_be_read_is_saved_once_by_the_built_in_engine() {
    if with_chromium("an_edit_whose_answer_cannot_be_read_is_saved_once_by_the_built_in_engine", "exit 1\n").is_none() { return };
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, renders);
    let mut long = text_layer("long", "0deg");
    long["text"] = json!("a".repeat(1 << 20));
    let (project, file) = canvas(json!([long])).await;
    let nudge = |id: &str| json!({ "command": { "group": "layer", "args": { "op": "nudge", "id": id, "dx": 1, "dy": 0 } } });
    for (edits, x) in [([nudge("long"), nudge("long")], 12), ([nudge("long"), nudge("gone")], 12)] {
        let batch = edit(&project, json!({ "group": "batch", "args": { "edits": edits } }));
        next(&mut held).await.garble();
        let done = tokio::time::timeout(Duration::from_secs(20), batch).await.expect("waited for its time limit").unwrap();
        assert_eq!(done.is_ok(), edits[1] == edits[0], "{done:?}");
        assert_eq!(saved(&file)[0]["x"], x);
        none_more(&mut held).await;
    }
    assert!(alive(&CANVAS_PROFILE) && tabs_of(&CANVAS_PROFILE).is_empty());
}

#[tokio::test]
async fn a_batch_whose_chromium_dies_lands_once_with_a_note_of_the_text_it_could_not_hold() {
    if with_chromium("a_batch_whose_chromium_dies_lands_once_with_a_note_of_the_text_it_could_not_hold", "exit 1\n").is_none() { return };
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, renders);
    let (project, file) = canvas(json!([text_layer("turned", "30deg"), text_layer("level", "0deg")])).await;
    let edits = [json!({ "op": "duplicate", "id": "level", "count": 1 }), json!({ "op": "text", "id": "turned", "text": "Hello there" })];
    let edits: Vec<_> = edits.map(|args| json!({ "command": { "group": "layer", "args": args } })).into();
    let batch = edit(&project, json!({ "group": "batch", "args": { "edits": edits } }));
    next(&mut held).await.crash();
    let reply = batch.await.unwrap().unwrap();
    assert!(reply["data"]["results"][1]["note"].as_str().unwrap().contains("turned"), "{reply}");
    let layers = saved(&file);
    assert_eq!(layers.len(), 3);
    assert_eq!(layers.iter().find(|l| l["id"] == "turned").unwrap()["text"], "Hello there");
    none_more(&mut held).await;
}

#[tokio::test(start_paused = true)]
async fn an_edit_does_not_wait_for_a_chromium_that_never_answers() {
    let Some(exe) = with_chromium("an_edit_does_not_wait_for_a_chromium_that_never_answers", "exec sleep 60\n") else { return };
    let asked = tokio::time::Instant::now();
    assert!(!canvas_renderer_starts().await);
    assert!(asked.elapsed() < EDIT_WAIT + Duration::from_secs(1), "{:?}", asked.elapsed());
    // A command only Chromium can run waits for the launch, which one that is only slow may need.
    let why = start_canvas_renderer().await.unwrap_err();
    assert!(why.contains("no answer within 30s"), "{why}");
    assert!(!alive(&CANVAS_PROFILE));
    let why = start_canvas_renderer().await.unwrap_err();
    assert!(why.contains("tries again in 5 min"), "{why}");
    // Reinstalled while a start hangs, it is tried again as soon as that one is given up.
    later();
    tokio::join!(async { start_canvas_renderer().await.unwrap_err() }, async {
        while !alive(&CANVAS_PROFILE) {
            turn(5).await;
        }
        install(&exe, BROKEN);
    });
    tokio::time::resume();
    assert!(start_canvas_renderer().await.unwrap_err().contains("FATAL: broken"));
}

/// Answers what `launch` asks, then exits when a canvas wants its tab.
const DIES_IN_USE: &str = r#"while IFS= read -r -d '' call <&3; do
  id=${call#*\"id\":}; id=${id%%[,\}]*}
  case $call in *createTarget*) exit 1;; esac
  printf '{"id":%s,"result":{"targetInfos":[]}}\0' "$id" >&4
done
"#;

#[tokio::test(flavor = "multi_thread")]
async fn an_edit_whose_chromium_died_is_applied_once_by_the_built_in_engine() {
    let Some(exe) = with_chromium("an_edit_whose_chromium_died_is_applied_once_by_the_built_in_engine", DIES_IN_USE) else { return };
    let project = exe.with_file_name("project");
    std::fs::create_dir_all(project.join("canvases")).unwrap();
    let project = std::fs::canonicalize(project).unwrap();
    crate::projects::add_project(&project.to_string_lossy()).await.unwrap();
    let layer = json!({ "id": "a", "page": "page-1", "parent": null, "name": "x".repeat(1100 << 10), "kind": "Rectangle",
        "text": "", "x": 0, "y": 0, "style": {}, "effects": [] });
    let file = project.join("canvases/Big.canvas.json");
    std::fs::write(&file, json!({ "version": 1, "elements": [layer] }).to_string()).unwrap();
    let saves = Arc::new(AtomicU64::new(0));
    let counted = saves.clone();
    let sink = crate::sink::Sink::new(move |event, _| {
        counted.fetch_add(u64::from(event == "canvas_changed"), Ordering::Relaxed);
    });
    let run = |command: Value| {
        let request = json!({ "project": project, "folder": "", "canvas": "Big", "revision": null, "command": command });
        crate::canvas_commands::request(serde_json::from_value(request).unwrap(), &sink)
    };
    let x = || serde_json::from_slice::<Value>(&std::fs::read(&file).unwrap()).unwrap()["elements"][0]["x"].as_f64();

    run(json!({ "group": "layer", "args": { "op": "nudge", "id": "a", "dx": 1, "dy": 0 } })).await.unwrap();
    assert_eq!((x(), starts(&exe), saves.load(Ordering::Relaxed)), (Some(1.0), 1, 1));
    // An edit the layer refuses is refused once more, and not saved.
    let missing = run(json!({ "group": "layer", "args": { "op": "nudge", "id": "b", "dx": 1, "dy": 0 } })).await;
    assert!(missing.unwrap_err().to_string().contains("Unknown Canvas ID"));
    // One that measures the page has no other engine.
    let measured = run(json!({ "group": "layer", "args": { "op": "padding", "id": "a", "side": "all", "value": "4" } })).await;
    assert!(measured.unwrap_err().to_string().contains("Chromium closed while working on this canvas"));
    assert_eq!((x(), saves.load(Ordering::Relaxed)), (Some(1.0), 1));
}

/// `run` is asked again where Chromium died, and there answers only that it has to measure.
#[tokio::test(flavor = "multi_thread")]
async fn a_move_whose_chromium_died_while_measuring_fails_and_says_how_to_go_without() {
    let Some(exe) = with_chromium("a_move_whose_chromium_died_while_measuring_fails_and_says_how_to_go_without", DIES_IN_USE) else { return };
    let project = exe.with_file_name("project");
    std::fs::create_dir_all(project.join("canvases")).unwrap();
    let project = std::fs::canonicalize(project).unwrap();
    crate::projects::add_project(&project.to_string_lossy()).await.unwrap();
    let layer = |id: &str, kind: &str, width: &str, name: String| json!({ "id": id, "page": "page-1", "parent": null, "name": name,
        "kind": kind, "text": "", "x": 150, "y": 150, "style": { "width": width, "height": "80px" }, "effects": [] });
    let saves = Arc::new(AtomicU64::new(0));
    let counted = saves.clone();
    let sink = crate::sink::Sink::new(move |event, _| {
        counted.fetch_add(u64::from(event == "canvas_changed"), Ordering::Relaxed);
    });
    // Chromium gets a big canvas at once, and a small one only after the built-in engine gives up on it.
    for (canvas, name) in [("Big", "x".repeat(1100 << 10)), ("Small", "x".into())] {
        let file = project.join(format!("canvases/{canvas}.canvas.json"));
        let layers = [layer("frame", "Frame", "300px", name), layer("words", "Text", "fit-content", "w".into()), layer("box", "Rectangle", "40px", "b".into())];
        std::fs::write(&file, json!({ "version": 1, "elements": layers }).to_string()).unwrap();
        let before = std::fs::read(&file).unwrap();
        let count = saves.load(Ordering::Relaxed);
        let run = |command: Value| {
            let request = json!({ "project": project, "folder": "", "canvas": canvas, "revision": null, "command": command });
            crate::canvas_commands::request(serde_json::from_value(request).unwrap(), &sink)
        };
        let parent = |id: &str| json!({ "group": "layer", "args": { "op": "parent", "id": id, "parent": "frame" } });
        for command in [parent("words"), json!({ "group": "batch", "args": { "edits": [{ "command": parent("box") }, { "command": parent("words") }] } })] {
            let why = run(command).await.unwrap_err().to_string();
            assert!(why.contains("Chromium") && why.contains("--x and --y"), "{canvas}: {why}");
            assert_eq!((std::fs::read(&file).unwrap(), saves.load(Ordering::Relaxed)), (before.clone(), count), "{canvas}");
        }
        // One the file answers alone needs no Chromium, dead or not.
        run(parent("box")).await.unwrap();
        let doc: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let moved = doc["elements"].as_array().unwrap().iter().find(|l| l["id"] == "box").unwrap();
        assert_eq!((&moved["parent"], &moved["x"], saves.load(Ordering::Relaxed)), (&json!("frame"), &json!(0), count + 1), "{canvas}");
    }
}

#[derive(Clone, Copy, Debug)]
enum Fault {
    Kill,
    Freeze,
}

/// The calls a command waits for, in order: its tab, the page's size, the page's setup, the engine,
/// the command and the tab's close.
const STEPS: usize = 6;

/// Plays a Chromium that works until `step`, answering the command with `output`.
fn fail_at(written: mpsc::Receiver<Vec<u8>>, generation: u64, step: usize, fault: Fault, output: String) -> Arc<AtomicBool> {
    let failed = Arc::new(AtomicBool::new(false));
    let now = failed.clone();
    tokio::task::spawn_blocking(move || {
        let mut at = 0;
        for bytes in written {
            if now.load(Ordering::SeqCst) {
                continue;
            }
            let call: Value = serde_json::from_slice(&bytes[..bytes.len() - 1]).unwrap();
            let method = call["method"].as_str().unwrap();
            let waited_for = ["Target.createTarget", "Emulation.setDeviceMetricsOverride", "Runtime.evaluate", "Target.closeTarget"].contains(&method);
            if waited_for && at == step {
                now.store(true, Ordering::SeqCst);
                if matches!(fault, Fault::Kill) {
                    gone(&CANVAS_PROFILE, generation);
                }
                continue;
            }
            let mut result = json!({ "result": { "value": if at == 4 { json!(output) } else { Value::Null } } });
            if method == "Target.createTarget" {
                let info = json!({ "type": "page", "targetId": "page", "url": "about:blank" });
                dispatch(&CANVAS_PROFILE, &json!({
                    "method": "Target.attachedToTarget", "params": { "sessionId": "cdp", "targetInfo": info },
                }));
                result = json!({ "targetId": "page" });
            }
            at += usize::from(waited_for);
            dispatch(&CANVAS_PROFILE, &json!({ "id": call["id"], "sessionId": call["sessionId"], "result": result }));
        }
    });
    failed
}

/// Runs `work` past `fail_at`'s fault, letting the time a silent Chromium is given go by.
async fn through<T>(failed: &AtomicBool, work: impl std::future::Future<Output = T>) -> T {
    tokio::pin!(work);
    loop {
        tokio::select! {
            biased;
            done = &mut work => return done,
            _ = turn(5) => {}
        }
        if failed.load(Ordering::SeqCst) && alive(&CANVAS_PROFILE) {
            tokio::time::advance(Duration::from_secs(1)).await;
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_batch_is_applied_once_or_not_at_all_wherever_its_chromium_fails() {
    let Some(exe) = with_chromium("a_batch_is_applied_once_or_not_at_all_wherever_its_chromium_fails", "exit 1\n") else { return };
    let project = exe.with_file_name("project");
    std::fs::create_dir_all(project.join("canvases")).unwrap();
    let project = std::fs::canonicalize(project).unwrap();
    std::fs::write(project.join("DESIGN.md"), "---\ncolors:\n  primary: '#667788'\n---\n").unwrap();
    crate::projects::add_project(&project.to_string_lossy()).await.unwrap();
    let layer = json!({ "id": "a", "page": "page-1", "parent": null, "name": "x".repeat(1100 << 10), "kind": "Rectangle",
        "text": "", "x": 0, "y": 0, "style": {}, "effects": [] });
    let file = project.join("canvases/Big.canvas.json");
    std::fs::write(&file, json!({ "version": 1, "elements": [layer] }).to_string()).unwrap();
    let saves = Arc::new(AtomicU64::new(0));
    let counted = saves.clone();
    let sink = crate::sink::Sink::new(move |event, _| {
        counted.fetch_add(u64::from(event == "canvas_changed"), Ordering::Relaxed);
    });
    let run = |command: Value| {
        let request = json!({ "project": project, "folder": "", "canvas": "Big", "revision": null, "command": command });
        crate::canvas_commands::request(serde_json::from_value(request).unwrap(), &sink)
    };
    let saved = || serde_json::from_slice::<Value>(&std::fs::read(&file).unwrap()).unwrap();
    let x = || saved()["elements"][0]["x"].as_f64().unwrap();
    let nudge = |id: &str| json!({ "command": { "group": "layer", "args": { "op": "nudge", "id": id, "dx": 1, "dy": 0 } } });
    let tokens = json!({ "command": { "group": "token", "args": { "op": "import", "path": "DESIGN.md" } } });
    let good = json!({ "edits": [nudge("a"), tokens] });
    let bad = json!({ "edits": [nudge("a"), nudge("gone")] });

    for fault in [Fault::Kill, Fault::Freeze] {
        for (step, edits, preview) in (0..STEPS).flat_map(|step| [(step, &good, false), (step, &good, true), (step, &bad, false), (step, &bad, true)]) {
            let at = format!("{fault:?} at step {step}, preview {preview}, {edits}");
            let (before, count) = (x(), saves.load(Ordering::Relaxed));
            let mut content = saved();
            content["elements"][0]["x"] = json!(before + 1.0);
            let output = if edits == &good {
                json!({ "data": { "ids": {}, "results": [{}, {}] }, "content": content.to_string() })
            } else {
                json!({ "data": null, "content": null, "failed": { "edit": 1, "message": "Unknown Canvas ID: gone" } })
            };
            let (running, written) = chromium(&CANVAS_PROFILE, true);
            let failed = fail_at(written, running.generation, step, fault, output.to_string());
            let command = if preview {
                json!({ "group": "preview", "args": { "session": "agent", "action": { "op": "batch", "args": edits } } })
            } else {
                json!({ "group": "batch", "args": edits })
            };
            let reply = through(&failed, run(command)).await;
            assert!(failed.load(Ordering::SeqCst) && !alive(&CANVAS_PROFILE), "{at}");
            assert!(tabs_of(&CANVAS_PROFILE).is_empty(), "{at}");
            if edits == &bad {
                let why = reply.unwrap_err().to_string();
                assert!(why.contains("Edit 2 (layer nudge) failed, so none were applied: ") && why.contains("Unknown Canvas ID: gone"), "{at}: {why}");
                assert_eq!((x(), saves.load(Ordering::Relaxed)), (before, count), "{at}");
                continue;
            }
            reply.unwrap_or_else(|why| panic!("{at}: {why}"));
            if preview {
                assert_eq!((x(), saves.load(Ordering::Relaxed)), (before, count), "{at}");
                run(json!({ "group": "preview", "args": { "session": "agent", "action": { "op": "save" } } })).await.unwrap();
            }
            assert_eq!((x(), saves.load(Ordering::Relaxed)), (before + 1.0, count + 1), "{at}");
        }
    }
    assert!(saved().to_string().contains("#667788"));
}

/// A join asks nothing of Chromium, so one that is frozen can neither delay it nor lose it.
#[tokio::test(start_paused = true)]
async fn a_draft_and_the_edit_under_it_are_joined_beside_a_frozen_chromium() {
    use crate::canvas_commands::{editor_document, request, settle_draft};
    let Some(exe) = with_chromium("a_draft_and_the_edit_under_it_are_joined_beside_a_frozen_chromium", "exit 1\n") else { return };
    let folder = exe.with_file_name("project");
    std::fs::create_dir_all(folder.join("canvases")).unwrap();
    let project = std::fs::canonicalize(folder).unwrap().to_string_lossy().into_owned();
    crate::projects::add_project(&project).await.unwrap();
    let layer = |id: &str, name: String| json!({ "id": id, "page": "page-1", "parent": null, "name": name, "kind": "Rectangle",
        "text": "", "x": 0, "y": 0, "style": {}, "effects": [] });
    let layers = json!([layer("drafted", "x".repeat(1100 << 10)), layer("edited", "Edited".into())]);
    let file = PathBuf::from(&project).join("canvases/Big.canvas.json");
    std::fs::write(&file, json!({ "version": 1, "elements": layers }).to_string()).unwrap();
    let saves = Arc::new(AtomicU64::new(0));
    let counted = saves.clone();
    let sink = crate::sink::Sink::new(move |event, _| {
        counted.fetch_add(u64::from(event == "canvas_changed"), Ordering::Relaxed);
    });
    let run = |command: Value| {
        let command = json!({ "project": project, "folder": "", "canvas": "Big", "revision": null, "command": command });
        request(serde_json::from_value(command).unwrap(), &sink)
    };
    let preview = |action: Value| run(json!({ "group": "preview", "args": { "session": "agent", "action": action } }));
    let nudge = |id: &str| json!({ "op": "nudge", "id": id, "dx": 1, "dy": 0 });
    let read = || async {
        editor_document(project.clone(), String::new(), "Big".into(), false, true, true, false, None, None, false).await.map_err(|_| "read failed").unwrap()
    };
    let at = |doc: &str| {
        let doc: Value = serde_json::from_str(doc).unwrap();
        [0, 1].map(|layer| doc["elements"][layer]["x"].as_u64().unwrap())
    };
    let raw = || std::fs::read_to_string(&file).unwrap();

    for route in ["save", "keep", "read"] {
        let [drafted, edited] = at(&raw());
        preview(json!({ "op": "layer", "args": nudge("drafted") })).await.unwrap();
        crate::canvas_commands::rest_previews("agent").await;
        let waiting = read().await["waiting"].as_str().unwrap().to_owned();
        run(json!({ "group": "layer", "args": nudge("edited") })).await.unwrap();
        let both = [drafted + 1, edited + 1];
        assert_eq!(at(&raw()), [drafted, edited + 1], "{route}");
        let count = saves.load(Ordering::Relaxed);
        let keep = || settle_draft(project.clone(), String::new(), "Big".into(), waiting.clone(), true, &sink);

        let (running, written) = chromium(&CANVAS_PROFILE, true);
        match route {
            "save" => drop(preview(json!({ "op": "save" })).await.unwrap_or_else(|why| panic!("{route}: {why:#}"))),
            "keep" => keep().await.unwrap_or_else(|why| panic!("{route}: {why:#}")),
            _ => {
                let shown = read().await;
                assert_eq!(at(shown["preview"].as_str().unwrap()), both, "{route}");
                assert_eq!(shown["waiting"], json!(waiting), "{route}");
                assert_eq!((at(&raw()), saves.load(Ordering::Relaxed)), ([drafted, edited + 1], count), "{route}");
            }
        }
        assert!(sent(&written).is_none() && alive(&CANVAS_PROFILE), "{route}");
        drop(running);
        if route == "read" {
            keep().await.unwrap();
        }
        assert_eq!((at(&raw()), saves.load(Ordering::Relaxed)), (both, count + 1), "{route}");
        // Neither is there to save a second time.
        assert!(preview(json!({ "op": "save" })).await.is_err() && keep().await.is_err(), "{route}");
        assert_eq!(read().await, json!(raw()), "{route}");
    }
}
