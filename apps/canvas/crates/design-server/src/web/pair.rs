//! Pairing. The desktop shows a code, and the browser that sends it back gets a token of its own.
use sha2::{Digest, Sha256};
use design_db::PairedBrowser;

use super::*;

pub const CODE_TTL: Duration = Duration::from_secs(10 * 60);
/// Wrong codes before the one on screen stops working. There are 32^8 to guess from.
const TRIES: u8 = 10;
const PAIRINGS: usize = 4;
static PAIRING: AtomicUsize = AtomicUsize::new(0);
/// Without 0, 1, I and O, which are easy to misread.
const LETTERS: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub(super) struct Code {
    text: String,
    digest: String,
    sent: Option<Instant>,
    registered: bool,
    made: Instant,
    wrong: u8,
    sync: bool,
}

impl Code {
    fn shown(&self) -> Option<(String, Duration)> {
        let left = CODE_TTL.checked_sub(self.made.elapsed()).filter(|left| !left.is_zero())?;
        Some((format!("{}-{}", &self.text[..4], &self.text[4..]), left))
    }

    /// Retry a lost acknowledgement with the same code. The relay limits registrations.
    pub(super) fn registration(&mut self) -> Option<String> {
        if self.registered || self.made.elapsed() >= CODE_TTL || self.sent.is_some_and(|at| at.elapsed() < Duration::from_secs(5)) {
            return None;
        }
        self.sent = Some(Instant::now());
        Some(self.digest.clone())
    }

    pub(super) fn disconnected(&mut self) {
        self.registered = false;
        self.sent = None;
    }
}

/// A browser that may open and change this library.
pub struct Browser {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub sync: bool,
    pub(super) hash: Vec<u8>,
    removed: AtomicBool,
    pub(super) streams: AtomicUsize,
    /// Held while an edit is saved. Removing the browser waits for it, so none is saved afterwards.
    saving: Mutex<()>,
}

impl From<PairedBrowser> for Browser {
    fn from(b: PairedBrowser) -> Self {
        Self { id: b.id, name: b.name, created_at: b.created_at, sync: b.sync, hash: b.token_hash, removed: AtomicBool::new(false), streams: AtomicUsize::new(0), saving: Mutex::default() }
    }
}

impl Browser {
    /// Whether a page of it is open now.
    pub fn connected(&self) -> bool { self.streams.load(Ordering::Acquire) > 0 }

    pub(super) fn expires_at(&self) -> i64 { self.created_at.saturating_add(PairedBrowser::SESSION_MS) }

    pub(super) fn ended(&self) -> bool { self.removed.load(Ordering::Acquire) || design_db::now_ms() >= self.expires_at() }

    pub(super) fn hex(&self) -> String { self.hash.iter().map(|byte| format!("{byte:02x}")).collect() }

    /// Permission to save, for as long as the guard is held.
    pub(super) fn allowed(&self) -> Option<MutexGuard<'_, ()>> {
        self.allowed_at(None)
    }

    pub(super) fn allowed_at(&self, accepted: Option<i64>) -> Option<MutexGuard<'_, ()>> {
        let saving = lock(&self.saving);
        if self.removed.load(Ordering::Acquire) { return None; }
        let now = design_db::now_ms();
        let valid = match accepted {
            None => now < self.expires_at(),
            Some(at) => self.sync && (self.created_at..self.expires_at()).contains(&at)
                && (now - PairedBrowser::REPLAY_MS..=now).contains(&at),
        };
        valid.then_some(saving)
    }
}

fn hash(token: &str) -> Vec<u8> { Sha256::digest(token.as_bytes()).to_vec() }

#[derive(serde::Deserialize)]
struct Asked {
    code: String,
    name: String,
}

impl Web {
    /// A token for the page Carbon frames. It is never written down, and ends with this process.
    pub fn embed(&self) -> Result<String, String> {
        let token = random_key()?;
        let browser = Browser {
            id: format!("carbon-{}", design_model::new_id("page")),
            name: "Carbon".into(),
            created_at: i64::MAX / 2,
            sync: false,
            hash: hash(&token),
            removed: AtomicBool::new(false),
            streams: AtomicUsize::new(0),
            saving: Mutex::default(),
        };
        lock(&self.state.browsers).push(Arc::new(browser));
        Ok(token)
    }

    /// Whether any page is reading from this library now.
    pub fn watched(&self) -> bool { *lock(&self.state.streams.0) > 0 }

    /// A new code for one browser. The one before it stops working.
    pub fn new_code(&self) -> Result<(), String> {
        self.new_code_with_sync(false)
    }

    pub fn code_sync(&self) -> bool { lock(&self.state.code).as_ref().is_some_and(|c| c.sync) }

    /// Wake the desktop when the relay answers or a browser uses the code.
    pub fn on_pairing_change(&self, wake: Arc<dyn Fn() + Send + Sync>) {
        let _ = self.state.pairing_wake.set(wake);
    }

    /// Redemption reads this under the same lock. Changing the choice must not extend
    /// the lifetime, reset the guess count, or affect a browser that already paired.
    pub fn set_code_sync(&self, sync: bool) {
        if let Some(code) = lock(&self.state.code).as_mut() { code.sync = sync; }
    }

    pub fn new_code_with_sync(&self, sync: bool) -> Result<(), String> {
        let mut bytes = [0; 8];
        getrandom::getrandom(&mut bytes).map_err(|_| "This computer gave no random numbers. Restart Design and try again.")?;
        let text: String = bytes.iter().map(|b| char::from(LETTERS[usize::from(b % 32)])).collect();
        let digest = relay::digest(&text);
        *lock(&self.state.code) = Some(Code {
            text, digest, made: Instant::now(), wrong: 0, sync, sent: None, registered: self.host() != HOST,
        });
        self.state.code_changed.notify_one();
        Ok(())
    }

    /// The code that works now, as "ABCD-EFGH", and how long it still does.
    pub fn code(&self) -> Option<(String, Duration)> {
        lock(&self.state.code).as_ref()?.shown()
    }

    /// Only show and copy a hosted code once the relay can route it.
    pub fn ready_code(&self) -> Option<(String, Duration)> {
        lock(&self.state.code).as_ref().filter(|c| c.registered)?.shown()
    }

    pub fn end_code(&self) { *lock(&self.state.code) = None; }

    /// The paired browsers, newest first.
    pub fn browsers(&self) -> Vec<Arc<Browser>> {
        lock(&self.state.browsers).iter().filter(|b| !b.ended()).cloned().collect()
    }

    /// Ends everything the browser `id` has open. It needs a new code to come back.
    pub fn remove(&self, id: &str) -> Result<(), String> { self.state.remove(id) }
}

impl State {
    fn remove(&self, id: &str) -> Result<(), String> {
        let db = Db::open_worker(&self.path).map_err(|e| e.to_string())?;
        db.unpair_browser(id).map_err(|e| e.to_string())?;
        let mut browsers = lock(&self.browsers);
        for browser in browsers.extract_if(.., |b| b.id == id) {
            browser.removed.store(true, Ordering::Release);
            drop(lock(&browser.saving));
        }
        drop(browsers);
        self.touch_all();
        Ok(())
    }

    /// The browser itself logs out.
    pub(super) fn log_out(&self, browser: &Browser, req: Request) {
        let _ = req.respond(match self.remove(&browser.id) {
            Ok(()) => reply(200, "application/json", b"{}".as_slice()),
            Err(why) => refused(503, &why),
        });
    }

    /// Browsers that logged out at the relay, named by their tokens' hashes.
    pub(super) fn end(&self, hashes: &[String]) -> Result<(), String> {
        let ended: Vec<_> = lock(&self.browsers).iter().filter(|b| hashes.contains(&b.hex())).map(|b| b.id.clone()).collect();
        ended.iter().try_for_each(|id| self.remove(id))
    }

    pub(super) fn wake_pairing(&self) {
        if let Some(wake) = self.pairing_wake.get() { wake(); }
    }

    /// Replies to earlier registrations can arrive after a renewal.
    pub(super) fn registration_result(&self, digest: &str, registered: bool) {
        let mut current = lock(&self.code);
        if let Some(code) = current.as_mut().filter(|c| c.digest == digest) {
            if registered { code.registered = true; }
            else if !code.registered { *current = None; }
            drop(current);
            self.wake_pairing();
        }
    }

    pub(super) fn authorized(&self, req: &Request) -> Option<Arc<Browser>> {
        let hash = hash(header(req, "Authorization")?.strip_prefix("Bearer ")?);
        lock(&self.browsers).iter().find(|b| b.hash == hash && !b.ended()).cloned()
    }

    pub(super) fn pair(self: &Arc<Self>, req: Request) {
        self.apart(Slot::take(&PAIRING, PAIRINGS), req, |state, req| {
            let asked: Asked = serde_json::from_slice(&body(req, 1024)?).map_err(|_| error(400))?;
            let sync = state.redeem(&asked.code).map_err(|why| refused(403, why))?;
            let name: String = asked.name.chars().filter(|c| !c.is_control()).take(60).collect();
            let name = if name.trim().is_empty() { "Browser" } else { name.trim() };
            let token = random_key().map_err(|e| refused(503, &e))?;
            let paired = Db::open_worker(&state.path).and_then(|db| db.pair_browser_with_sync(name, &hash(&token), sync))
                .map_err(|_| refused(503, "Design could not save this browser. Make a new code and try again."))?;
            let browser = Arc::new(Browser::from(paired));
            let credentials = serde_json::json!({ "token": token, "expiresAt": browser.expires_at(), "browserId": browser.id, "sync": sync });
            lock(&state.browsers).insert(0, browser);
            state.wake_pairing();
            Ok(reply(200, "application/json", credentials.to_string().into_bytes()))
        });
    }

    /// Uses up the code when `typed` is it.
    fn redeem(&self, typed: &str) -> Result<bool, &'static str> {
        const OVER: &str = "That code has expired. Click Pair in Design on your computer for a new one.";
        let typed: String = typed.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_uppercase()).collect();
        let mut held = lock(&self.code);
        let Some(code) = held.as_mut() else { return Err(OVER) };
        if code.made.elapsed() >= CODE_TTL {
            *held = None;
            return Err(OVER);
        }
        if code.text != typed {
            code.wrong += 1;
            if code.wrong >= TRIES { *held = None; }
            return Err("That code doesn’t match. Check it in Design on your computer.");
        }
        let sync = code.sync;
        *held = None;
        Ok(sync)
    }

    #[cfg(test)]
    pub(super) fn age_code(&self) {
        if let Some(code) = lock(&self.code).as_mut() { code.made = Instant::now().checked_sub(CODE_TTL).expect("uptime"); }
    }
}
