//! What the preview renderer does around Chromium, with the test playing Chromium's end of the pipe.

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
}

impl Held {
    fn answer(self, result: Value) {
        dispatch(&CANVAS_PROFILE, &json!({ "id": self.id, "sessionId": self.page, "result": result }));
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
                let _ = tx.send(Held { id: call["id"].clone(), page: call["sessionId"].as_str().unwrap_or_default().into() });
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
                json!({ "result": { "value": 1 }, "data": "AA==" })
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
    call["params"]["expression"].as_str().is_some_and(|e| e.starts_with("document.open()"))
}

/// A preview on a Chromium already running, watched as `render_artifact` does.
fn render() -> tokio::task::JoinHandle<Result<ArtifactShot, String>> {
    tokio::spawn(async {
        tokio::select! {
            shot = artifact_in_tab("", 1, [0, 0, 0]) => shot,
            never = close_when_frozen() => never,
        }
    })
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
async fn three_previews_render_at_once_and_a_crashed_one_gives_its_place_back() {
    let _alone = CANVAS.lock().await;
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, renders);
    let renders: Vec<_> = (0..5).map(|_| render()).collect();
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

#[tokio::test]
async fn an_unused_chromium_stays_while_a_preview_renders() {
    let _alone = CANVAS.lock().await;
    let (_running, _written) = chromium(&CANVAS_PROFILE, true);
    let rendering = CANVAS_RENDERS.acquire().await.unwrap();
    close_unused(&CANVAS_PROFILE);
    assert!(alive(&CANVAS_PROFILE));
    drop(rendering);
    close_unused(&CANVAS_PROFILE);
    assert!(!alive(&CANVAS_PROFILE));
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
        let busy = render();
        let call = next(&mut held).await;
        for _ in 0..TIMEOUT.as_secs() - 2 {
            tokio::time::advance(Duration::from_secs(1)).await;
            turn(5).await;
        }
        assert!(alive(&CANVAS_PROFILE) && !busy.is_finished());
        call.answer(json!({ "result": { "value": "done" } }));
        assert!(busy.await.unwrap().is_ok());
    }
    let (_running, written) = chromium(&CANVAS_PROFILE, true);
    let mut held = play(written, |call| renders(call) || pings(call));
    let commands = [render(), render()];
    // Two pings and two renders, none of them answered.
    let _silent = [next(&mut held).await, next(&mut held).await, next(&mut held).await, next(&mut held).await];
    tokio::time::advance(FROZEN_AFTER).await;
    for command in commands {
        assert!(command.await.unwrap().is_err());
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
    refused().await;
    let why = refused().await;
    assert!(why.contains("FATAL: broken") && why.contains("tries again in a few seconds"), "{why}");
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
