//! The web version: the desktop app, built for the browser.

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn start() {
    use wasm_bindgen::prelude::*;
    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(thread_local_v2, js_namespace = window, js_name = designPublic)]
        static PUBLIC: JsValue;
    }
    PUBLIC.with(|base| {
        if base.is_truthy() {
            design::viewer::start(base.as_string().unwrap_or_default());
        } else {
            design::web::start();
        }
    });
}
