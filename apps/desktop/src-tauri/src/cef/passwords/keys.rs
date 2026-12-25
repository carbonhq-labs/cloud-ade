//! Where the vault's key is kept, and macOS asking who is at the Mac.

use super::vault::KeyStore;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_foundation::{ns_string, NSString};
use security_framework::passwords::{get_generic_password, set_generic_password};
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const SERVICE: &str = "Carbon Passwords";
const ACCOUNT: &str = "browser";
const MISSING: i32 = -25300;
const CANCELED: i32 = -128;
const REFUSED: i32 = -25293;
const ERROR: &str = "Couldn’t access your Mac Keychain.";

/// The Keychain, or a file beside the vault in a dev build: each unsigned
/// rebuild is a new app to macOS, which would ask for a password every time.
pub fn store(dir: &Path) -> Box<dyn KeyStore> {
    if cfg!(debug_assertions) {
        Box::new(KeyFile(dir.join("carbon-passwords.key")))
    } else {
        Box::new(Keychain)
    }
}

struct Keychain;

impl KeyStore for Keychain {
    fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        match get_generic_password(SERVICE, ACCOUNT) {
            Ok(key) => Ok(Some(Zeroizing::new(key))),
            Err(e) if e.code() == MISSING => Ok(None),
            Err(_) => Err(ERROR.into()),
        }
    }
    fn save(&self, key: &[u8]) -> Result<(), String> {
        set_generic_password(SERVICE, ACCOUNT, key).map_err(|_| ERROR.into())
    }
}

struct KeyFile(PathBuf);

impl KeyStore for KeyFile {
    fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        match std::fs::read(&self.0) {
            Ok(key) => Ok(Some(Zeroizing::new(key))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    fn save(&self, key: &[u8]) -> Result<(), String> {
        super::vault::write_private(&self.0, key).map_err(|e| e.to_string())
    }
}

/// The secret another browser keeps in the Keychain. macOS asks the reader
/// before handing it over, and this waits for them.
pub fn safe_storage(service: &str, account: &str, browser: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    get_generic_password(service, account).map(Zeroizing::new).map_err(|e| match e.code() {
        CANCELED | REFUSED => format!("macOS didn’t allow it. Import again and choose Allow to read {browser}’s passwords."),
        MISSING => format!("{browser} has no key in this Mac’s Keychain. Open {browser} once, then try again."),
        _ => ERROR.into(),
    })
}

#[link(name = "LocalAuthentication", kind = "framework")]
extern "C" {}

/// Has macOS check it is the Mac's owner, by Touch ID or password.
pub async fn confirm_owner(reason: &str) -> Result<(), String> {
    ask_owner(reason).await.ok().filter(|ok| *ok).map(|_| ()).ok_or_else(|| "macOS couldn’t confirm it’s you.".into())
}

fn ask_owner(reason: &str) -> tokio::sync::oneshot::Receiver<bool> {
    /// Touch ID, a watch or the account password, whichever the Mac has.
    const DEVICE_OWNER: isize = 2;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::cell::Cell::new(Some(tx));
    unsafe {
        let context: Retained<AnyObject> = msg_send![class!(LAContext), new];
        // Held by the reply: a context released early cancels its own question.
        let held = context.clone();
        let reply = RcBlock::new(move |ok: Bool, _error: *mut AnyObject| {
            let _ = &held;
            if let Some(tx) = tx.take() {
                let _ = tx.send(ok.as_bool());
            }
        });
        let _: () = msg_send![&context, evaluatePolicy: DEVICE_OWNER, localizedReason: &*NSString::from_str(reason), reply: &*reply];
    }
    rx
}

/// How long a copied password stays on the clipboard.
const CLIPBOARD_FOR: std::time::Duration = std::time::Duration::from_secs(90);

/// The clipboard's count after the last copy, until that copy is taken off.
static COPIED: std::sync::Mutex<Option<isize>> = std::sync::Mutex::new(None);

/// Puts a password on the clipboard, marked so clipboard managers skip it, and
/// takes it off again unless something else was copied since.
pub fn copy(password: &str) {
    let changes = unsafe {
        let board: Retained<AnyObject> = msg_send![class!(NSPasteboard), generalPasteboard];
        let _: isize = msg_send![&board, clearContents];
        let _: Bool = msg_send![&board, setString: &*NSString::from_str(password), forType: ns_string!("public.utf8-plain-text")];
        let _: Bool = msg_send![&board, setString: ns_string!(""), forType: ns_string!("org.nspasteboard.ConcealedType")];
        let changes: isize = msg_send![&board, changeCount];
        changes
    };
    *COPIED.lock().unwrap() = Some(changes);
    std::thread::spawn(move || {
        std::thread::sleep(CLIPBOARD_FOR);
        // A later copy has a wait of its own.
        if *COPIED.lock().unwrap() == Some(changes) {
            clear_copied();
        }
    });
}

/// Takes the last copy off the clipboard, unless something else was copied since.
pub fn clear_copied() {
    let Some(changes) = COPIED.lock().unwrap().take() else { return };
    unsafe {
        let board: Retained<AnyObject> = msg_send![class!(NSPasteboard), generalPasteboard];
        let now: isize = msg_send![&board, changeCount];
        if now == changes {
            let _: isize = msg_send![&board, clearContents];
        }
    }
}
