//! The logins the reader saved in Carbon's browser, in one sealed file.
//!
//! **The file is AES-256-GCM and only its key is in the Keychain**, so an
//! import of hundreds of logins is one Keychain item and one permission. The
//! whole list is sealed, site names included.
//!
//! **A missing key never makes a new one over an existing file.** That is a
//! Keychain that refused or was reset, and writing under a fresh key would
//! turn a locked list into a lost one.
//!
//! **One Carbon holds the vault at a time.** The whole list is kept in memory
//! and written whole, so a second one would undo what the first saved.

use super::codes::{self, Code};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use zeroize::{Zeroize, Zeroizing};

const MAGIC: &[u8] = b"CARBONPW1";
const NONCE: usize = 12;
const LOCKED: &str = "Couldn’t unlock your saved passwords. Check that Carbon can use your Mac Keychain.";

pub const BUSY: &str = "Another copy of Carbon has your saved passwords open. Quit it, then try again.";

/// Whether agents may sign in with a login.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agents {
    /// A card in the chat, each time.
    #[default]
    Ask,
    Always,
    Never,
}

/// The page a login was used on.
#[derive(Clone, Default)]
pub struct Page {
    pub url: String,
    pub title: String,
    pub icon: String,
}

/// Holds a password, so it has no `Debug` and wipes itself. Times are Unix
/// milliseconds, 0 for never.
#[derive(Clone, Serialize, Deserialize)]
pub struct Login {
    pub id: uuid::Uuid,
    pub origin: String,
    pub username: String,
    /// Empty where `provider` signs in instead.
    pub password: String,
    /// The service used in place of a password, like Google.
    #[serde(default)]
    pub provider: Option<String>,
    /// The setup key two-factor codes come from.
    #[serde(default)]
    pub setup: Option<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub agents: Agents,
    #[serde(default)]
    pub used: u64,
    #[serde(default)]
    pub agent_used: u64,
    #[serde(default)]
    pub created: u64,
    #[serde(default)]
    pub edited: u64,
}

impl Login {
    pub fn new(origin: &str, username: &str, password: &str, now: u64) -> Self {
        Self {
            id: uuid::Uuid::new_v4(),
            origin: origin.into(),
            username: username.into(),
            password: password.into(),
            provider: None,
            setup: None,
            url: String::new(),
            title: String::new(),
            icon: String::new(),
            agents: Agents::Ask,
            used: now,
            agent_used: 0,
            created: now,
            edited: now,
        }
    }

    fn seen_on(&mut self, page: &Page) {
        for (held, seen) in [(&mut self.url, &page.url), (&mut self.title, &page.title), (&mut self.icon, &page.icon)] {
            if held.is_empty() && !seen.is_empty() {
                *held = seen.clone();
            }
        }
    }
}

impl Drop for Login {
    fn drop(&mut self) {
        self.password.zeroize();
        self.setup.zeroize();
    }
}

/// A login as typed in the vault. What is `None` stays as it was.
#[derive(Deserialize)]
pub struct Draft {
    pub id: Option<uuid::Uuid>,
    pub url: String,
    pub title: String,
    pub username: String,
    pub password: Option<Zeroizing<String>>,
    pub provider: Option<String>,
    /// Empty takes the codes off.
    pub setup: Option<Zeroizing<String>>,
}

#[derive(Default, Serialize, Deserialize)]
struct Logins {
    #[serde(default)]
    logins: Vec<Login>,
    /// Sites the reader answered Never for.
    #[serde(default)]
    never: Vec<String>,
}

/// A login as the frontend hears of it: everything but what is secret.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: uuid::Uuid,
    pub origin: String,
    pub username: String,
    pub provider: Option<String>,
    pub has_code: bool,
    pub url: String,
    pub title: String,
    pub icon: String,
    pub agents: Agents,
    pub used: u64,
    pub agent_used: u64,
    pub created: u64,
    pub edited: u64,
}

impl From<&Login> for Summary {
    fn from(l: &Login) -> Self {
        Self {
            id: l.id,
            origin: l.origin.clone(),
            username: l.username.clone(),
            provider: l.provider.clone(),
            has_code: l.setup.is_some(),
            url: l.url.clone(),
            title: l.title.clone(),
            icon: l.icon.clone(),
            agents: l.agents,
            used: l.used,
            agent_used: l.agent_used,
            created: l.created,
            edited: l.edited,
        }
    }
}

/// A saved password as the reader last heard of it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Replaces {
    pub id: uuid::Uuid,
    pub edited: u64,
}

/// What saving a login would do.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    New,
    Update,
    /// Saved as it is already, or a site the reader said never to.
    Nothing,
}

/// Where the sealing key lives: the Keychain, or a file in a dev build.
pub trait KeyStore {
    fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, String>;
    fn save(&self, key: &[u8]) -> Result<(), String>;
}

pub struct Vault {
    file: PathBuf,
    key: LessSafeKey,
    held: Logins,
    /// Held as long as the list in memory is, and let go with the process.
    _lock: std::fs::File,
}

impl Vault {
    /// Opens the vault, making it and its key on first use.
    pub fn open(file: PathBuf, keys: &dyn KeyStore) -> Result<Self, String> {
        // Before the key too, or two first launches would each make one.
        let lock = lock(&file)?;
        let sealed = match std::fs::read(&file) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(format!("Couldn’t read your saved passwords: {e}")),
        };
        let raw = match keys.load()? {
            Some(raw) => raw,
            None if sealed.is_some() => return Err(LOCKED.into()),
            None => {
                let mut raw = Zeroizing::new(vec![0; AES_256_GCM.key_len()]);
                SystemRandom::new().fill(&mut raw).map_err(|_| LOCKED)?;
                keys.save(&raw)?;
                raw
            }
        };
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &raw).map_err(|_| LOCKED)?);
        let held = match sealed {
            Some(bytes) => unseal(&key, bytes)?,
            None => Logins::default(),
        };
        Ok(Self { file, key, held, _lock: lock })
    }

    fn save(&self) -> Result<(), String> {
        let plain = Zeroizing::new(serde_json::to_vec(&self.held).map_err(|e| e.to_string())?);
        let mut nonce = [0; NONCE];
        SystemRandom::new().fill(&mut nonce).map_err(|_| LOCKED)?;
        let mut body = plain.to_vec();
        self.key
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(MAGIC), &mut body)
            .map_err(|_| LOCKED)?;
        let bytes = [MAGIC, &nonce, &body].concat();
        write_private(&self.file, &bytes).map_err(|e| format!("Couldn’t save your passwords: {e}"))
    }

    /// Runs `f` and writes the result, putting the list back if the write
    /// fails, so what is held never says more than what is on disk.
    fn change<R>(&mut self, f: impl FnOnce(&mut Logins) -> R) -> Result<R, String> {
        let before = Logins { logins: self.held.logins.clone(), never: self.held.never.clone() };
        let out = f(&mut self.held);
        if let Err(e) = self.save() {
            self.held = before;
            return Err(e);
        }
        Ok(out)
    }

    pub fn list(&self) -> Vec<Summary> {
        let mut all: Vec<Summary> = self.held.logins.iter().map(Summary::from).collect();
        all.sort_by(|a, b| (&a.origin, &a.username).cmp(&(&b.origin, &b.username)));
        all
    }

    /// The logins for exactly this origin, last used first. Never a parent or
    /// sibling domain: `evil.github.io` must not be offered `github.io`.
    pub fn for_origin(&self, origin: &str) -> Vec<Summary> {
        let mut found: Vec<Summary> = self.held.logins.iter().filter(|l| l.origin == origin).map(Summary::from).collect();
        found.sort_by(|a, b| b.used.cmp(&a.used));
        found
    }

    /// The login itself, only for the origin it was saved on, so a page that
    /// moved between the offer and the fill gets nothing.
    pub fn for_fill(&self, id: uuid::Uuid, origin: &str) -> Option<Login> {
        self.held.logins.iter().find(|l| l.id == id && l.origin == origin).cloned()
    }

    pub fn password(&self, id: uuid::Uuid) -> Option<Zeroizing<String>> {
        self.held.logins.iter().find(|l| l.id == id).map(|l| Zeroizing::new(l.password.clone()))
    }

    /// The code of one login now, in Unix milliseconds.
    pub fn code(&self, id: uuid::Uuid, now: u64) -> Option<Code> {
        let login = self.held.logins.iter().find(|l| l.id == id)?;
        codes::at(login.setup.as_deref()?, now / 1000)
    }

    pub fn codes(&self, now: u64) -> Vec<(uuid::Uuid, Code)> {
        self.held.logins.iter().filter_map(|l| Some((l.id, codes::at(l.setup.as_deref()?, now / 1000)?))).collect()
    }

    pub fn judge(&self, origin: &str, username: &str, password: &str) -> Change {
        if self.held.never.iter().any(|o| o == origin) {
            return Change::Nothing;
        }
        let mut logins = self.held.logins.iter().filter(|l| l.origin == origin && l.provider.is_none());
        // A page that never showed the username still names a login by its password.
        if username.is_empty() && logins.clone().any(|l| l.password == password) {
            return Change::Nothing;
        }
        match logins.find(|l| l.username == username) {
            None => Change::New,
            Some(l) if l.password == password => Change::Nothing,
            Some(_) => Change::Update,
        }
    }

    /// The same for a site signed in to with another service.
    pub fn judge_provider(&self, origin: &str, provider: &str) -> Change {
        let known = self.held.logins.iter().any(|l| l.origin == origin && l.provider.as_deref() == Some(provider));
        if known || self.held.never.iter().any(|o| o == origin) { Change::Nothing } else { Change::New }
    }

    /// Which saved password keeping this one would write over, and as of when.
    pub fn replaces(&self, origin: &str, username: &str) -> Option<Replaces> {
        let l = self.held.logins.iter().find(|l| l.origin == origin && l.username == username && l.provider.is_none())?;
        Some(Replaces { id: l.id, edited: l.edited })
    }

    /// Keeps a password. `agreed` is the one the reader was told it writes
    /// over: any other is the only copy there is, so it stays and this is
    /// `false`.
    pub fn put(&mut self, origin: &str, username: &str, password: &str, page: &Page, agreed: Option<Replaces>, now: u64) -> Result<bool, String> {
        let lost = self.replaces(origin, username).filter(|r| Some(*r) != agreed);
        if lost.is_some_and(|r| self.held.logins.iter().any(|l| l.id == r.id && l.password != password)) {
            return Ok(false);
        }
        self.change(|held| {
            let login = put(held, origin, username, password, now);
            login.seen_on(page);
            true
        })
    }

    pub fn put_provider(&mut self, origin: &str, username: &str, provider: &str, page: &Page, now: u64) -> Result<(), String> {
        if self.held.logins.iter().any(|l| l.origin == origin && l.username == username && l.provider.as_deref() == Some(provider)) {
            return Ok(());
        }
        self.change(|held| {
            let mut login = Login::new(origin, username, "", now);
            login.provider = Some(provider.into());
            login.seen_on(page);
            held.logins.push(login);
        })
    }

    /// Saves a login typed in the vault and answers which one it is.
    pub fn edit(&mut self, draft: Draft, now: u64) -> Result<uuid::Uuid, String> {
        let typed = draft.url.trim();
        let url = if typed.contains("://") { typed.to_string() } else { format!("https://{typed}") };
        let origin = origin_of(&url).ok_or("Enter an https address, like example.com.")?;
        let username = draft.username.trim();
        let old = draft.id.map(|id| self.held.logins.iter().find(|l| l.id == id).ok_or("That login is no longer saved.")).transpose()?;
        if draft.provider.is_none() {
            let kept = old.is_some_and(|l| !l.password.is_empty());
            if !draft.password.as_ref().map_or(kept, |p| !p.is_empty()) {
                return Err("Enter a password.".into());
            }
        }
        let setup = match draft.setup.as_ref().map(|s| s.trim()) {
            Some("") => Some(None),
            Some(key) if codes::at(key, 0).is_none() => return Err("That setup key isn’t valid. Copy it again from the site.".into()),
            Some(key) => Some(Some(key.to_string())),
            None => None,
        };
        if self.held.logins.iter().any(|l| Some(l.id) != draft.id && l.origin == origin && l.username == username && l.provider == draft.provider) {
            return Err("You already saved this login.".into());
        }
        self.change(|held| {
            let at = draft.id.and_then(|id| held.logins.iter().position(|l| l.id == id)).unwrap_or_else(|| {
                held.logins.push(Login::new(&origin, username, "", now));
                held.logins.len() - 1
            });
            let login = &mut held.logins[at];
            // Always was said of the old site and way in. Never holds for any.
            if (login.origin != origin || login.provider != draft.provider) && login.agents == Agents::Always {
                login.agents = Agents::Ask;
            }
            if login.origin != origin {
                login.icon.clear();
            }
            login.origin = origin;
            login.url = url;
            login.title = draft.title.trim().into();
            login.username = username.into();
            if draft.provider.is_some() {
                login.password.zeroize();
            } else if let Some(password) = &draft.password {
                login.password.zeroize();
                login.password = password.to_string();
            }
            login.provider = draft.provider;
            if let Some(setup) = setup {
                login.setup.zeroize();
                login.setup = setup;
            }
            login.edited = now;
            login.id
        })
    }

    pub fn set_agents(&mut self, id: uuid::Uuid, agents: Agents) -> Result<(), String> {
        self.change(|held| {
            if let Some(l) = held.logins.iter_mut().find(|l| l.id == id) {
                l.agents = agents;
            }
        })
    }

    /// Adds what another browser had saved. A login Carbon already holds is
    /// kept as it is here. Answers how many were added.
    pub fn import(&mut self, found: Vec<Login>) -> Result<usize, String> {
        self.change(|held| {
            let before = held.logins.len();
            for login in found {
                if !held.logins.iter().any(|have| have.origin == login.origin && have.username == login.username && have.provider.is_none()) {
                    held.logins.push(login);
                }
            }
            held.logins.len() - before
        })
    }

    /// Keeps the icon a login's site has now.
    pub fn picture(&mut self, id: uuid::Uuid, icon: String) -> Result<(), String> {
        if !self.held.logins.iter().any(|l| l.id == id && l.icon != icon) {
            return Ok(());
        }
        self.change(|held| held.logins.iter_mut().filter(|l| l.id == id).for_each(|l| l.icon = icon.clone()))
    }

    /// Notes that a login was used.
    pub fn touch(&mut self, id: uuid::Uuid, by_agent: bool, now: u64) -> Result<(), String> {
        self.change(|held| {
            if let Some(l) = held.logins.iter_mut().find(|l| l.id == id) {
                l.used = now;
                if by_agent {
                    l.agent_used = now;
                }
            }
        })
    }

    pub fn remove(&mut self, ids: &[uuid::Uuid]) -> Result<(), String> {
        self.change(|held| held.logins.retain(|l| !ids.contains(&l.id)))
    }

    pub fn never_list(&self) -> &[String] {
        &self.held.never
    }

    pub fn allow(&mut self, origin: &str) -> Result<(), String> {
        self.change(|held| held.never.retain(|o| o != origin))
    }

    pub fn never(&mut self, origin: &str) -> Result<(), String> {
        self.change(|held| {
            if !held.never.iter().any(|o| o == origin) {
                held.never.push(origin.into());
            }
        })
    }
}

fn put<'a>(held: &'a mut Logins, origin: &str, username: &str, password: &str, now: u64) -> &'a mut Login {
    let found = held.logins.iter().position(|l| l.origin == origin && l.username == username && l.provider.is_none());
    let at = found.unwrap_or_else(|| {
        held.logins.push(Login::new(origin, username, password, now));
        held.logins.len() - 1
    });
    let login = &mut held.logins[at];
    if login.password != password {
        login.password.zeroize();
        login.password = password.into();
        login.edited = now;
    }
    login.used = now;
    login
}

fn lock(file: &Path) -> Result<std::fs::File, String> {
    let failed = |e: std::io::Error| format!("Couldn’t read your saved passwords: {e}");
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(failed)?;
    }
    let lock = std::fs::OpenOptions::new()
        .write(true).create(true).truncate(false).mode(0o600).open(file.with_extension("lock")).map_err(failed)?;
    // A process being started holds a copy of every open file until it runs its
    // own program, so a lock just let go can look held for a moment.
    let mut tries = 10;
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(std::fs::TryLockError::WouldBlock) if tries > 0 => tries -= 1,
            Err(std::fs::TryLockError::WouldBlock) => return Err(BUSY.into()),
            Err(std::fs::TryLockError::Error(e)) => return Err(failed(e)),
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

fn unseal(key: &LessSafeKey, bytes: Vec<u8>) -> Result<Logins, String> {
    let body = bytes.strip_prefix(MAGIC).filter(|b| b.len() > NONCE).ok_or(LOCKED)?;
    let (nonce, sealed) = body.split_at(NONCE);
    let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| LOCKED)?;
    let mut sealed = Zeroizing::new(sealed.to_vec());
    let plain = key.open_in_place(nonce, Aad::from(MAGIC), &mut sealed).map_err(|_| LOCKED)?;
    serde_json::from_slice(plain).map_err(|_| LOCKED.into())
}

/// Readable by this user alone, and whole or not there at all.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let temp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&temp);
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(temp, path)
}

/// The site a login belongs to, as `https://host[:port]`. None for a page
/// whose traffic anyone can read, `localhost` aside.
pub fn origin_of(url: &str) -> Option<String> {
    let url = tauri::Url::parse(url).ok()?;
    let host = url.host_str()?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    (url.scheme() == "https" || (url.scheme() == "http" && local)).then(|| url.origin().ascii_serialization())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    pub struct Memory(RefCell<Option<Vec<u8>>>);
    impl KeyStore for Memory {
        fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
            Ok(self.0.borrow().clone().map(Zeroizing::new))
        }
        fn save(&self, key: &[u8]) -> Result<(), String> {
            *self.0.borrow_mut() = Some(key.to_vec());
            Ok(())
        }
    }

    fn file() -> PathBuf {
        std::env::temp_dir().join(format!("carbon-vault-{}", uuid::Uuid::new_v4())).join("passwords.bin")
    }

    const SITE: &str = "https://example.com";

    #[test]
    fn a_login_comes_back_and_the_file_says_nothing() {
        let (file, keys) = (file(), Memory::default());
        Vault::open(file.clone(), &keys).unwrap().put(SITE, "ada", "correct horse", &Page::default(), None, 7).unwrap();
        let bytes = std::fs::read(&file).unwrap();
        for clear in ["ada", "correct horse", "example.com"] {
            assert!(!bytes.windows(clear.len()).any(|w| w == clear.as_bytes()), "{clear} is readable on disk");
        }
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        let vault = Vault::open(file.clone(), &keys).unwrap();
        let found = vault.for_origin(SITE);
        assert_eq!(found[0].username, "ada");
        assert_eq!(vault.for_fill(found[0].id, SITE).unwrap().password, "correct horse");
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_lost_key_or_a_changed_file_is_refused_and_left_alone() {
        let (file, keys) = (file(), Memory::default());
        Vault::open(file.clone(), &keys).unwrap().put(SITE, "ada", "pw", &Page::default(), None, 1).unwrap();
        let bytes = std::fs::read(&file).unwrap();
        let lost = Memory::default();
        assert!(Vault::open(file.clone(), &lost).is_err());
        assert!(lost.0.borrow().is_none(), "no new key over a file it cannot open");
        assert_eq!(std::fs::read(&file).unwrap(), bytes);
        let mut changed = bytes.clone();
        *changed.last_mut().unwrap() ^= 1;
        std::fs::write(&file, changed).unwrap();
        assert!(Vault::open(file.clone(), &keys).is_err());
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_login_is_offered_only_to_the_site_it_was_saved_on() {
        let (file, keys) = (file(), Memory::default());
        let mut vault = Vault::open(file.clone(), &keys).unwrap();
        vault.put(SITE, "ada", "pw", &Page::default(), None, 1).unwrap();
        let id = vault.list()[0].id;
        for other in ["https://evil.example.com", "https://example.com.evil.test", "http://example.com", "https://example.com:8443"] {
            assert!(vault.for_origin(other).is_empty(), "{other}");
            assert!(vault.for_fill(id, other).is_none(), "{other}");
        }
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn saving_asks_only_when_something_would_change() {
        let (file, keys) = (file(), Memory::default());
        let mut vault = Vault::open(file.clone(), &keys).unwrap();
        assert_eq!(vault.judge(SITE, "ada", "one"), Change::New);
        vault.put(SITE, "ada", "one", &Page::default(), None, 1).unwrap();
        assert_eq!(vault.judge(SITE, "ada", "one"), Change::Nothing);
        assert_eq!(vault.judge(SITE, "ada", "two"), Change::Update);
        assert_eq!(vault.judge(SITE, "", "one"), Change::Nothing);
        assert_eq!(vault.judge(SITE, "", "two"), Change::New);
        let agreed = vault.replaces(SITE, "ada");
        assert!(vault.put(SITE, "ada", "two", &Page::default(), agreed, 2).unwrap());
        assert_eq!(vault.list().len(), 1);
        vault.never("https://bank.test").unwrap();
        assert_eq!(vault.judge("https://bank.test", "ada", "x"), Change::Nothing);
        vault.allow("https://bank.test").unwrap();
        assert_eq!(vault.judge("https://bank.test", "ada", "x"), Change::New);
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_saved_password_is_replaced_only_by_the_reader_who_was_told() {
        let (file, keys) = (file(), Memory::default());
        let mut vault = Vault::open(file.clone(), &keys).unwrap();
        assert!(vault.put(SITE, "ada", "only copy", &Page::default(), None, 1).unwrap());
        let told = vault.replaces(SITE, "ada").unwrap();
        // The username typed into an offer for another, or for none.
        assert!(!vault.put(SITE, "ada", "other", &Page::default(), None, 2).unwrap());
        // Told of this one, which was then edited in the vault.
        vault.edit(draft(Some(told.id), SITE, "ada", Some("newer copy")), 3).unwrap();
        assert!(!vault.put(SITE, "ada", "other", &Page::default(), Some(told), 4).unwrap());
        assert_eq!(*vault.password(told.id).unwrap(), "newer copy");
        assert!(vault.put(SITE, "ada", "newer copy", &Page::default(), None, 5).unwrap(), "the same one is nothing to lose");
        let agreed = vault.replaces(SITE, "ada");
        assert!(vault.put(SITE, "ada", "other", &Page::default(), agreed, 6).unwrap());
        assert_eq!((vault.list().len(), vault.password(told.id).unwrap().as_str()), (1, "other"));
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn an_import_never_replaces_a_login_carbon_has() {
        let (file, keys) = (file(), Memory::default());
        let mut vault = Vault::open(file.clone(), &keys).unwrap();
        vault.put(SITE, "ada", "newer", &Page::default(), None, 5).unwrap();
        let from = |username: &str| Login::new(SITE, username, "older", 1);
        assert_eq!(vault.import(vec![from("ada"), from("grace"), from("grace")]).unwrap(), 1);
        let ada = vault.list().into_iter().find(|l| l.username == "ada").unwrap();
        assert_eq!(*vault.password(ada.id).unwrap(), "newer");
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn only_a_private_page_has_an_origin() {
        assert_eq!(origin_of("https://example.com/login?x=1").as_deref(), Some(SITE));
        assert_eq!(origin_of("http://localhost:3000/a").as_deref(), Some("http://localhost:3000"));
        for no in ["http://example.com/", "file:///etc/passwd", "about:blank", "data:text/html,x"] {
            assert_eq!(origin_of(no), None, "{no}");
        }
    }

    fn draft(id: Option<uuid::Uuid>, url: &str, username: &str, password: Option<&str>) -> Draft {
        let password = password.map(|p| Zeroizing::new(p.to_string()));
        Draft { id, url: url.into(), title: "Example".into(), username: username.into(), password, provider: None, setup: None }
    }

    #[test]
    fn an_edit_changes_only_what_was_typed() {
        let (file, keys) = (file(), Memory::default());
        let mut vault = Vault::open(file.clone(), &keys).unwrap();
        let id = vault.edit(draft(None, "example.com/login", "ada", Some("pw")), 5).unwrap();
        assert_eq!((vault.list()[0].origin.as_str(), vault.list()[0].url.as_str()), (SITE, "https://example.com/login"));
        let mut with_code = draft(Some(id), SITE, "ada@example.com", None);
        with_code.setup = Some(Zeroizing::new("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".into()));
        vault.edit(with_code, 9).unwrap();
        assert_eq!(*vault.password(id).unwrap(), "pw");
        assert_eq!(vault.code(id, 59_000).unwrap().code, "287082");
        let seen = &vault.list()[0];
        assert_eq!((seen.username.as_str(), seen.created, seen.edited), ("ada@example.com", 5, 9));
        assert_eq!(vault.edit(draft(None, SITE, "ada@example.com", Some("x")), 9).unwrap_err(), "You already saved this login.");
        for (url, password) in [("http://example.com", Some("x")), ("", Some("x")), (SITE, None), (SITE, Some(""))] {
            assert!(vault.edit(draft(None, url, "grace", password), 9).is_err(), "{url}");
        }
        assert_eq!(vault.list().len(), 1);
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_second_copy_waits_rather_than_overwrite_the_first() {
        let (file, keys) = (file(), Memory::default());
        let mut first = Vault::open(file.clone(), &keys).unwrap();
        assert_eq!(Vault::open(file.clone(), &keys).err().unwrap(), BUSY);
        first.put(SITE, "ada", "pw", &Page::default(), None, 1).unwrap();
        drop(first);
        assert_eq!(Vault::open(file.clone(), &keys).unwrap().list().len(), 1);
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn always_allow_ends_when_the_way_in_changes() {
        let (file, keys) = (file(), Memory::default());
        let mut vault = Vault::open(file.clone(), &keys).unwrap();
        let id = vault.edit(draft(None, SITE, "ada", Some("pw")), 1).unwrap();
        vault.set_agents(id, Agents::Always).unwrap();
        vault.edit(draft(Some(id), SITE, "grace", None), 2).unwrap();
        assert_eq!(vault.list()[0].agents, Agents::Always, "a new name is the same way in");
        let google = Draft { provider: Some("Google".into()), ..draft(Some(id), SITE, "grace", None) };
        vault.edit(google, 3).unwrap();
        assert_eq!(vault.list()[0].agents, Agents::Ask);
        let elsewhere = || Draft { provider: Some("Google".into()), ..draft(Some(id), "https://elsewhere.test", "grace", None) };
        vault.set_agents(id, Agents::Always).unwrap();
        vault.edit(elsewhere(), 4).unwrap();
        assert_eq!(vault.list()[0].agents, Agents::Ask, "another site was never allowed");
        vault.set_agents(id, Agents::Never).unwrap();
        vault.edit(draft(Some(id), SITE, "grace", Some("pw")), 5).unwrap();
        assert_eq!(vault.list()[0].agents, Agents::Never, "a no holds wherever it goes");
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_service_and_a_password_are_two_logins() {
        let (file, keys) = (file(), Memory::default());
        let mut vault = Vault::open(file.clone(), &keys).unwrap();
        vault.put(SITE, "ada", "pw", &Page::default(), None, 1).unwrap();
        assert_eq!(vault.judge_provider(SITE, "Google"), Change::New);
        vault.put_provider(SITE, "ada", "Google", &Page::default(), 2).unwrap();
        assert_eq!(vault.judge_provider(SITE, "Google"), Change::Nothing);
        assert_eq!(vault.judge(SITE, "ada", "pw"), Change::Nothing);
        assert_eq!(vault.judge(SITE, "", ""), Change::New, "the empty one is no password");
        let ids: Vec<_> = vault.list().iter().map(|l| l.id).collect();
        vault.remove(&ids).unwrap();
        assert!(vault.list().is_empty());
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }
}
