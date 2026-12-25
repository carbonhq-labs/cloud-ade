//! A site's icon as bytes of Carbon's own. The vault draws every saved site at
//! once, and an address there would tell each of them that it was opened.

use super::super::{browser_of, on_main, TABS};
use base64::{engine::general_purpose::STANDARD, Engine};
use cef::*;
use std::time::Duration;

/// Pixels a side: twice the largest the vault draws.
const SIDE: u32 = 64;
/// The most one may weigh. Hundreds are sealed again at every save.
const MOST: usize = 8 * 1024;

wrap_download_image_callback! {
    struct Downloaded {
        done: tokio::sync::mpsc::UnboundedSender<String>,
    }

    impl DownloadImageCallback {
        fn on_download_image_finished(
            &self,
            _image_url: Option<&CefString>,
            _http_status_code: ::std::os::raw::c_int,
            image: Option<&mut Image>,
        ) {
            let _ = self.done.send(image.and_then(|image| as_url(image)).unwrap_or_default());
        }
    }
}

fn as_url(image: &Image) -> Option<String> {
    let (mut width, mut height) = (0, 0);
    let png = image.as_png(1.0, 1, Some(&mut width), Some(&mut height))?;
    let mut bytes = vec![0; png.size()];
    let read = png.data(Some(&mut bytes), 0);
    (read > 0 && read == bytes.len() && read <= MOST).then(|| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

/// The icon of the page in a tab, asked for by the tab itself while the reader
/// is on that site. Empty where there is none to be had soon.
pub async fn of(tab: i32) -> String {
    let (done, mut downloaded) = tokio::sync::mpsc::unbounded_channel();
    let asked = on_main(move || {
        let address = TABS.lock().unwrap().iter().find(|t| t.id == tab).map(|t| t.favicon.clone()).filter(|a| !a.is_empty());
        if let (Some(address), Some(host)) = (address, browser_of(tab).and_then(|b| b.host())) {
            host.download_image(Some(&CefString::from(address.as_str())), 1, SIDE, 0, Some(&mut Downloaded::new(done)));
        }
    });
    if asked.is_err() {
        return String::new();
    }
    tokio::time::timeout(Duration::from_secs(5), downloaded.recv()).await.ok().flatten().unwrap_or_default()
}
