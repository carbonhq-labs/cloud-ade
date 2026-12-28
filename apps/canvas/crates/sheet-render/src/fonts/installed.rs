//! The fonts installed on the computer. A page can't read those, so the engine that serves it
//! lists them, and the page fetches each one the first time a design names it.

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

/// One family, and how many files its faces are in.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Installed {
    pub name: String,
    pub weights: Vec<u16>,
    pub monospace: bool,
    pub files: usize,
    /// Not one to pick by name, like the font of the system itself.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

/// What [`list`] tells a page.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct InstalledFonts {
    /// The families `system-ui` and `monospace` draw in.
    pub sans: String,
    pub mono: String,
    pub families: Vec<Installed>,
}

#[cfg(not(target_arch = "wasm32"))]
mod here {
    use super::*;
    use std::path::PathBuf;
    use std::sync::OnceLock;

    /// What each system calls its own font, the first one here winning.
    const SANS: &[&str] = &["System Font", "Segoe UI Variable", "Segoe UI"];
    const MONO: &[&str] = &[".SF NS Mono", "Menlo", "Cascadia Mono", "Consolas", "DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono"];

    /// A face larger than this, such as one of every Chinese character, isn't worth the wait.
    const MOST_BYTES: u64 = 40 << 20;

    static HERE: OnceLock<(InstalledFonts, Vec<Vec<PathBuf>>)> = OnceLock::new();

    pub(crate) fn has(family: &str) -> bool {
        !rune::text::fonts::system_fonts::installed_family_files(family).is_empty()
    }

    /// The families `system-ui` and `monospace` draw in, each empty on a computer with no such font.
    pub(crate) fn generic() -> (&'static str, &'static str) {
        static GENERIC: OnceLock<(&str, &str)> = OnceLock::new();
        let first = |names: &[&'static str]| names.iter().copied().find(|name| has(name)).unwrap_or_default();
        *GENERIC.get_or_init(|| (first(SANS), first(MONO)))
    }

    fn here() -> &'static (InstalledFonts, Vec<Vec<PathBuf>>) {
        HERE.get_or_init(|| {
            let files = |name: &str| -> Vec<PathBuf> {
                let files = rune::text::fonts::system_fonts::installed_family_files(name).into_iter();
                files.filter(|file| std::fs::metadata(file).is_ok_and(|m| m.is_file() && m.len() <= MOST_BYTES)).collect()
            };
            let (sans, mono) = generic();
            let mut fonts = InstalledFonts { sans: sans.into(), mono: mono.into(), families: Vec::new() };
            let mut paths = Vec::new();
            for family in rune::text::installed_families() {
                let found = files(family.name());
                if found.is_empty() { continue; }
                fonts.families.push(Installed { name: family.name().into(), weights: family.weights().to_vec(), monospace: family.monospace(), files: found.len(), hidden: false });
                paths.push(found);
            }
            for (name, monospace) in [(fonts.sans.clone(), false), (fonts.mono.clone(), true)] {
                let known = fonts.families.iter().any(|family| family.name.eq_ignore_ascii_case(&name));
                let found = if known || name.is_empty() { Vec::new() } else { files(&name) };
                if found.is_empty() { continue; }
                fonts.families.push(Installed { name, weights: vec![400], monospace, files: found.len(), hidden: true });
                paths.push(found);
            }
            for slot in [&mut fonts.sans, &mut fonts.mono] {
                if !fonts.families.iter().any(|family| family.name.eq_ignore_ascii_case(slot)) { slot.clear(); }
            }
            (fonts, paths)
        })
    }

    /// The families installed on this computer, read once. The first call takes a moment.
    pub fn list() -> &'static InstalledFonts {
        &here().0
    }

    /// File `n` of an installed family. Only a family on the list has files, so a name is never a path.
    pub fn read(family: &str, n: usize) -> Option<Vec<u8>> {
        let (fonts, paths) = here();
        let at = fonts.families.iter().position(|known| known.name.eq_ignore_ascii_case(family))?;
        std::fs::read(paths[at].get(n)?).ok()
    }
}
#[cfg(not(target_arch = "wasm32"))]
pub use here::{list, read};
#[cfg(not(target_arch = "wasm32"))]
pub(crate) use here::{generic, has};

#[cfg(target_arch = "wasm32")]
pub(crate) fn has(family: &str) -> bool {
    offered().is_some_and(|fonts| fonts.families.iter().any(|known| known.name.eq_ignore_ascii_case(family)))
}

/// The families `system-ui` and `monospace` draw in, both empty until the list is here.
#[cfg(target_arch = "wasm32")]
pub(crate) fn generic() -> (&'static str, &'static str) {
    offered().map_or(("", ""), |fonts| (crate::text_host::intern(&fonts.sans), crate::text_host::intern(&fonts.mono)))
}

#[derive(Default)]
struct Offer {
    fonts: Option<Arc<InstalledFonts>>,
    /// Lowercase, of the families designs named so far.
    named: Option<HashSet<String>>,
}

static OFFER: Mutex<Offer> = Mutex::new(Offer { fonts: None, named: None });
/// Goes up when a list arrives.
static OFFERS: AtomicU64 = AtomicU64::new(0);

/// Where a page fetches file `n` of an installed family.
fn address(family: &str, n: usize) -> String {
    let family: String = family.bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect();
    format!("/font/installed/{family}/{n}")
}

fn fetch(fonts: &InstalledFonts, family: &str) {
    let Some(known) = fonts.families.iter().find(|known| known.name.eq_ignore_ascii_case(family)) else { return };
    for n in 0..known.files {
        let mut font = rune::text::LazyFont::for_family(&known.name, address(&known.name, n));
        // Without a range, a file takes the place of the family's other files instead of joining them.
        font.unicode_ranges = vec![0..=0x10_FFFF];
        rune::text::register_lazy_font_with(font);
    }
}

/// Takes the list of the computer that serves this page.
pub fn offer(fonts: InstalledFonts) {
    let mut offer = OFFER.lock().unwrap_or_else(PoisonError::into_inner);
    // Naming the two costs nothing yet, and tells every page that text may look different now.
    for family in offer.named.iter().flatten().chain([&fonts.sans, &fonts.mono]) { fetch(&fonts, family); }
    offer.fonts = Some(Arc::new(fonts));
    drop(offer);
    OFFERS.fetch_add(1, Ordering::Release);
}

/// The list this page was given.
pub fn offered() -> Option<Arc<InstalledFonts>> {
    OFFER.lock().unwrap_or_else(PoisonError::into_inner).fonts.clone()
}

pub(crate) fn offers() -> u64 {
    OFFERS.load(Ordering::Acquire)
}

/// A design draws in `family`, which a page may still have to fetch.
pub(crate) fn wanted(family: &str) {
    if !cfg!(target_arch = "wasm32") { return; }
    let mut offer = OFFER.lock().unwrap_or_else(PoisonError::into_inner);
    if offer.named.get_or_insert_default().insert(family.to_ascii_lowercase()) && let Some(fonts) = offer.fonts.clone() {
        drop(offer);
        fetch(&fonts, family);
    }
}

#[cfg(test)]
#[test]
fn an_installed_font_is_listed_with_files_that_hold_it() {
    use rune::text::fonts::{blob::FontBlob, collection::FontCollection};
    let fonts = list();
    // A bare Linux may have no font at all.
    for family in fonts.families.iter().filter(|family| !family.monospace).take(3) {
        let named = (0..family.files).any(|n| {
            let mut collection = FontCollection::new();
            collection.register_fonts(FontBlob::from_vec(read(&family.name, n).expect("a file")), None);
            collection.family_id(&family.name).is_some()
        });
        assert!(named, "{}", family.name);
        assert!(read(&family.name, family.files).is_none());
    }
    assert!(read("../../etc/passwd", 0).is_none() && read("/etc/passwd", 0).is_none());
    assert_eq!(address("Avenir Next/é", 1), "/font/installed/Avenir%20Next%2F%C3%A9/1");
}
