//! What one tab's page said about signing in, and what follows from it. Pure,
//! so the rules are tested apart from Chromium.

use super::vault::Page;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Heard {
    /// A password was sent off, or may have been: a click on any button counts.
    Submit { origin: String, url: String, title: String, username: String, password: Zeroizing<String> },
    /// "Continue with Google", or another service, was pressed.
    Provider { origin: String, url: String, title: String, provider: String },
    /// The username step of a sign-in that asks for the password next.
    Name { origin: String, username: String },
    /// `filled` while what Carbon put in the page, last by `fill`, is there.
    Fields { origin: String, fields: Fields, fill: u64, filled: bool },
    /// No password field for a second: the sign-in went through. `door` where
    /// the page still offers to sign in with a service.
    Gone { origin: String, door: bool },
    /// The page the sign-in led to asks for the password again.
    Refused,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fields {
    #[default]
    None,
    Name,
    /// A two-factor code.
    Code,
    Password,
}

pub struct Held {
    pub origin: String,
    pub username: String,
    pub password: Zeroizing<String>,
    /// The service that signed in, with no password here.
    pub provider: Option<String>,
    pub page: Page,
}

/// A sign-in on offer, named so an answer never lands on the one after it.
pub struct Offer {
    pub id: uuid::Uuid,
    pub held: Held,
}

/// How long a pressed "Continue with Google" waits to come back signed in.
const AWAY_FOR: Duration = Duration::from_secs(600);

#[derive(Default)]
pub struct Signin {
    /// The site showing a sign-in form.
    pub origin: String,
    pub fields: Fields,
    named: Option<(String, String)>,
    held: Option<Held>,
    /// A service pressed, until its site is back without its sign-in page.
    away: Option<(Held, Instant)>,
    /// Waiting for the reader to say whether to keep it.
    offer: Option<Offer>,
    /// The fill whose password or code is still in the page.
    filled: Option<u64>,
    /// How many pages this tab has shown, which names the one on screen.
    pub pages: u64,
    /// How many times a page of this tab has held one.
    fills: u64,
}

impl Signin {
    /// Takes what the page said. Answers the sign-ins that just went through,
    /// to be judged for saving.
    pub fn hear(&mut self, heard: Heard) -> Vec<Held> {
        match heard {
            Heard::Submit { origin, url, title, username, password } => {
                let username = match (&self.named, username.is_empty()) {
                    (Some((site, name)), true) if *site == origin => name.clone(),
                    _ => username,
                };
                if self.away.as_ref().is_some_and(|(away, _)| away.origin == origin) {
                    self.away = None;
                }
                self.held = Some(Held { origin, username, password, provider: None, page: Page { url, title, icon: String::new() } });
            }
            Heard::Provider { origin, url, title, provider } => {
                self.named = None;
                let page = Page { url, title, icon: String::new() };
                let held = Held { origin, username: String::new(), password: Zeroizing::default(), provider: Some(provider), page };
                self.away = Some((held, Instant::now()));
            }
            Heard::Name { origin, username } => self.named = Some((origin, username)),
            Heard::Fields { origin, fields, fill, filled } => {
                self.origin = origin;
                self.fields = fields;
                if !filled {
                    self.filled.take_if(|of| *of == fill);
                } else if self.filled.is_none() {
                    self.fills += 1;
                    self.filled = Some(fill);
                }
            }
            Heard::Gone { origin, door } => {
                let mut through: Vec<Held> = self.held.take().into_iter().collect();
                self.away.take_if(|(_, since)| since.elapsed() > AWAY_FOR);
                if let Some((mut held, _)) = self.away.take_if(|(away, _)| !door && away.origin == origin) {
                    // The account typed at the service, where it was typed.
                    if let Some((_, name)) = self.named.take().filter(|(site, _)| *site != origin) {
                        held.username = name;
                    }
                    through.push(held);
                }
                return through;
            }
            Heard::Refused => self.held = None,
        }
        Vec::new()
    }

    /// The icon of the page a sign-in was sent from, which only Rust knows.
    pub fn icon(&mut self, icon: String) {
        let offered = self.offer.as_mut().map(|offer| &mut offer.held);
        for page in self.held.iter_mut().chain(self.away.iter_mut().map(|(held, _)| held)).chain(offered).map(|held| &mut held.page) {
            if page.icon.is_empty() {
                page.icon = icon.clone();
            }
        }
    }

    /// A new page is in the tab. What was typed on the last one is kept, since
    /// where it leads is what says whether it worked.
    pub fn moved(&mut self) {
        self.pages += 1;
        self.origin.clear();
        self.fields = Fields::None;
        self.filled = None;
    }

    /// Carbon is about to fill. The page is private from here until this fill
    /// is known to be out of it.
    pub fn begin(&mut self) -> u64 {
        self.fills += 1;
        self.filled = Some(self.fills);
        self.fills
    }

    pub fn holds(&self, fill: u64) -> bool {
        self.filled == Some(fill)
    }

    pub fn release(&mut self, fill: u64) {
        self.filled.take_if(|of| *of == fill);
    }

    /// `None` while a page holds what Carbon filled. Two equal answers mean it
    /// held nothing in between either.
    pub fn open_since(&self) -> Option<u64> {
        self.filled.is_none().then_some(self.fills)
    }

    pub fn offered(&self) -> Option<&Offer> {
        self.offer.as_ref()
    }

    pub fn put_up(&mut self, held: Held) {
        self.offer = Some(Offer { id: uuid::Uuid::new_v4(), held });
    }

    /// The offer an answer names, unless another took its place.
    pub fn take_offer(&mut self, id: uuid::Uuid) -> Option<Offer> {
        self.offer.take_if(|offer| offer.id == id)
    }

    /// Back after a save failed, unless there is a newer one.
    pub fn put_back(&mut self, offer: Offer) {
        self.offer.get_or_insert(offer);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE: &str = "https://example.com";

    fn submit(origin: &str, username: &str, password: &str) -> Heard {
        Heard::Submit {
            origin: origin.into(), url: format!("{origin}/login"), title: "Sign in".into(),
            username: username.into(), password: Zeroizing::new(password.into()),
        }
    }

    fn gone(origin: &str, door: bool) -> Heard {
        Heard::Gone { origin: origin.into(), door }
    }

    #[test]
    fn a_password_is_judged_only_once_the_sign_in_went_through() {
        let mut tab = Signin::default();
        assert!(tab.hear(submit(SITE, "ada", "wrong")).is_empty());
        tab.moved();
        assert!(tab.hear(Heard::Refused).is_empty());
        assert!(tab.hear(gone(SITE, false)).is_empty(), "the refused one is not offered later");
        tab.hear(submit(SITE, "ada", "right"));
        tab.moved();
        assert_eq!(*tab.hear(gone(SITE, false))[0].password, "right");
        assert!(tab.hear(gone(SITE, false)).is_empty());
    }

    #[test]
    fn a_username_from_the_step_before_is_used_on_its_own_site_alone() {
        let mut tab = Signin::default();
        tab.hear(Heard::Name { origin: SITE.into(), username: "ada".into() });
        tab.moved();
        tab.hear(submit(SITE, "", "pw"));
        assert_eq!(tab.hear(gone(SITE, false))[0].username, "ada");
        tab.hear(submit("https://other.test", "", "pw"));
        assert_eq!(tab.hear(gone(SITE, false))[0].username, "");
    }

    #[test]
    fn a_service_counts_once_its_site_is_back_and_signed_in() {
        const GOOGLE: &str = "https://accounts.google.com";
        let pressed = || Heard::Provider { origin: SITE.into(), url: SITE.into(), title: "Sign in".into(), provider: "Google".into() };
        let mut tab = Signin::default();
        tab.hear(pressed());
        assert!(tab.hear(gone(SITE, true)).is_empty(), "still on the sign-in page");
        tab.moved();
        assert!(tab.hear(gone(GOOGLE, false)).is_empty(), "at the service, not back");
        tab.hear(Heard::Name { origin: GOOGLE.into(), username: "ada@gmail.test".into() });
        tab.hear(submit(GOOGLE, "", "pw"));
        tab.moved();
        let through = tab.hear(gone(SITE, false));
        assert_eq!((through[0].origin.as_str(), through[0].username.as_str()), (GOOGLE, "ada@gmail.test"));
        assert_eq!((through[1].origin.as_str(), through[1].username.as_str()), (SITE, "ada@gmail.test"));
        assert_eq!(through[1].provider.as_deref(), Some("Google"));
        assert!(tab.hear(gone(SITE, false)).is_empty());
        tab.hear(pressed());
        tab.hear(submit(SITE, "ada", "pw"));
        assert!(tab.hear(gone(SITE, false)).iter().all(|h| h.provider.is_none()), "a password was used after all");
    }

    #[test]
    fn a_filled_password_counts_until_it_leaves_the_page() {
        let mut tab = Signin::default();
        let fields = |fill, filled| Heard::Fields { origin: SITE.into(), fields: Fields::Password, fill, filled };
        let before = tab.open_since();
        let first = tab.begin();
        assert_eq!(tab.open_since(), None);
        tab.hear(fields(0, false));
        assert!(tab.holds(first), "the page had not heard of this fill yet");
        tab.hear(fields(first, true));
        let second = tab.begin();
        tab.hear(fields(first, false));
        tab.release(first);
        assert!(tab.holds(second), "a fill ends its own privacy alone");
        tab.hear(fields(second, false));
        assert!(tab.open_since().is_some_and(|now| Some(now) != before), "a capture across it can tell");
        tab.moved();
        tab.hear(fields(first, true));
        assert_eq!(tab.open_since(), None, "back on a page that still has it");
        tab.hear(fields(first, false));
        assert!(tab.open_since().is_some());
    }

    #[test]
    fn an_answer_is_for_the_offer_it_was_shown() {
        let held = |origin: &str| Held {
            origin: origin.into(), username: "ada".into(), password: Zeroizing::default(), provider: None, page: Page::default(),
        };
        let mut tab = Signin::default();
        tab.put_up(held(SITE));
        let first = tab.offered().unwrap().id;
        tab.put_up(held("https://other.test"));
        assert!(tab.take_offer(first).is_none());
        let second = tab.offered().unwrap().id;
        let taken = tab.take_offer(second).unwrap();
        tab.put_up(held(SITE));
        tab.put_back(taken);
        assert_eq!(tab.offered().unwrap().held.origin, SITE);
    }

    #[test]
    fn the_script_and_these_types_agree() {
        let parse = |json: &str| serde_json::from_str::<Heard>(json).is_ok();
        assert!(parse(r#"{"origin":"https://a.test","kind":"submit","url":"https://a.test/","title":"A","username":"a","password":"b"}"#));
        assert!(parse(r#"{"origin":"https://a.test","kind":"name","username":"a"}"#));
        assert!(parse(r#"{"origin":"https://a.test","kind":"fields","fields":"password","fill":1,"filled":true}"#));
        assert!(parse(r#"{"origin":"https://a.test","kind":"gone","door":false}"#));
        assert!(parse(r#"{"origin":"https://a.test","kind":"provider","url":"https://a.test/","title":"A","provider":"Google"}"#));
        assert!(parse(r#"{"origin":"https://a.test","kind":"fields","fields":"code","fill":0,"filled":false}"#));
        assert!(parse(r#"{"origin":"https://a.test","kind":"refused"}"#));
    }
}
