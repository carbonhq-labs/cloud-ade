//! Turns a canvas from before Design into the file `carbon-canvas` opens. The conversion is
//! `src/canvasConvert/convert.ts`, bundled by `node scripts/bundle-canvas-convert.mjs`.

use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use rquickjs::{CatchResultExt, Function};
use serde_json::Value;

pub(crate) const CONVERTER: &str = include_str!("canvas_convert.generated.js");
const STACK: usize = 64 << 20;
const MEMORY: usize = 1 << 30;
const LIMIT: Duration = Duration::from_secs(60);

/// The converted file. Blocks, for as long as a second on a canvas of tens of thousands of layers.
pub(crate) fn convert(raw: &str) -> Result<Value> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("canvas-convert".into())
            .stack_size(STACK)
            .spawn_scoped(scope, || run(raw))?
            .join()
            .map_err(|_| anyhow!("This canvas could not be converted."))?
    })
}

fn run(raw: &str) -> Result<Value> {
    let runtime = rquickjs::Runtime::new()?;
    runtime.set_memory_limit(MEMORY);
    // Below the thread's real stack, so an overflow is an error here and not a crash.
    runtime.set_max_stack_size(STACK - (8 << 20));
    let deadline = Instant::now() + LIMIT;
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let context = rquickjs::Context::full(&runtime)?;
    let converted = context.with(|ctx| {
        let run = || -> rquickjs::Result<String> {
            // The old model names a new layer with it. No converted layer is new.
            let crypto = rquickjs::Object::new(ctx.clone())?;
            crypto.set("randomUUID", Function::new(ctx.clone(), || uuid::Uuid::new_v4().to_string())?)?;
            ctx.globals().set("crypto", crypto)?;
            ctx.eval::<(), _>(CONVERTER)?;
            ctx.globals().get::<_, rquickjs::Object>("CanvasConvert")?.get::<_, Function>("run")?.call((raw,))
        };
        run().catch(&ctx).map_err(|e| anyhow!("This canvas could not be converted ({e})."))
    })?;
    Ok(serde_json::from_str(&converted)?)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    fn layer(id: &str, kind: &str, more: Value) -> Value {
        let mut layer = json!({
            "id": id, "page": "p1", "parent": null, "name": id, "kind": kind, "text": "", "x": 10, "y": 20,
            "style": { "width": "100px", "height": "50px" }, "effects": [],
        });
        layer.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        layer
    }

    /// A canvas with one of everything the converter takes.
    pub(crate) fn old() -> Value {
        let png = format!("data:image/png;base64,{}", "A".repeat(3 << 20));
        let fill = |fields: Value| json!([{ "id": uuid::Uuid::new_v4(), "kind": "Fill", "enabled": true, "fields": fields }]);
        json!({
            "version": 1,
            "pages": [
                { "id": "p1", "name": "Home", "background": "#fff", "strokes": [{ "id": "s", "points": [[1, 2], [3, 4]] }],
                  "comments": [{ "id": "c1", "x": 5, "y": 6, "text": "Bigger", "status": "resolved", "replies": [{ "text": "Done", "author": "agent", "timestamp": "2026-01-02T03:04:05Z" }] }] },
                { "id": "p2", "name": "Two", "background": "#eee" },
            ],
            "tokens": [{ "id": "t1", "kind": "Color", "name": "Ink Dark", "value": "#111111" }],
            "elements": [
                layer("card", "Frame", json!({ "effects": fill(json!({ "type": "Solid", "color": "@t1", "opacity": "100%" })), "locked": true })),
                layer("words", "Text", json!({ "parent": "card", "text": "Hi there", "runs": [{ "start": 0, "end": 2, "style": { "fontWeight": "700" } }] })),
                layer("photo", "Rectangle", json!({ "page": "p2", "effects": fill(json!({ "type": "Image", "image": png, "fit": "cover", "opacity": "40%" })) })),
                layer("shape", "Vector", json!({ "path": { "d": "M0 0 L100 0 L100 50 Z", "width": 100, "height": 50, "fillRule": "nonzero" }, "effects": fill(json!({ "type": "Solid", "color": "#ff0000", "opacity": "50%" })) })),
            ],
        })
    }

    #[test]
    fn layers_pages_tokens_comments_and_pictures_come_across() {
        let new = convert(&old().to_string()).unwrap();
        let nodes = &new["document"]["nodes"];
        assert_eq!(nodes["card"]["styles"]["background"], "var(--ink-dark)");
        assert_eq!(nodes["words"]["parentId"], "card");
        assert_eq!(new["document"]["stylesheets"]["theme"]["rules"]["root"]["declarations"]["--ink-dark"], "#111111");
        assert_eq!(new["document"]["metadata"]["layerStates"]["card"], json!({ "locked": true, "hidden": false }));
        assert_eq!(nodes["photo"]["parentId"], "page_p2");
        assert_eq!(nodes["page_p2"]["attributes"]["data-design-page"], "Two");
        assert_eq!(new["assets"]["asset_c0"]["data"].as_str().unwrap().len(), 3 << 20);
        assert!(!nodes.to_string().contains("data:image"));
        let all: Vec<&Value> = nodes.as_object().unwrap().values().collect();
        assert!(all.iter().any(|n| n["parentId"] == "photo" && n["styles"]["opacity"] == "0.4"));
        assert!(all.iter().any(|n| n["parentId"] == "shape" && n["attributes"]["fill-opacity"] == "0.5"));
        assert!(all.iter().any(|n| n["attributes"]["data-name"] == "Pencil"));
        assert!(all.iter().any(|n| n["text"] == "Hi") && all.iter().any(|n| n["text"] == " there"));
        assert_eq!(new["comments"][0]["messages"][1]["body"], "Done");
        assert!(new["comments"][0]["status"].as_str().unwrap().contains("resolved"));
    }

    /// `CARBON_CANVASES=a.canvas.json:b.canvas.json cargo test real_canvases -- --ignored --nocapture`
    #[test]
    #[ignore = "needs canvases of your own"]
    fn real_canvases_convert() {
        for path in std::env::split_paths(&std::env::var_os("CARBON_CANVASES").unwrap()) {
            let raw = std::fs::read_to_string(&path).unwrap();
            let started = std::time::Instant::now();
            let layers = serde_json::from_str::<Value>(&raw).unwrap()["elements"].as_array().map_or(0, Vec::len);
            let nodes = convert(&raw).map(|new| new["document"]["nodes"].as_object().unwrap().len());
            println!("{layers} layers, {} MB -> {nodes:?} in {:?}", raw.len() >> 20, started.elapsed());
            assert!(nodes.is_ok(), "{}", path.display());
        }
    }

    #[test]
    fn an_empty_canvas_converts_and_a_broken_one_says_so() {
        assert_eq!(convert(r#"{"version":1,"elements":[]}"#).unwrap()["document"]["roots"], json!([]));
        assert!(convert(r#"{"version":1,"elements":[{"id":"a"}]}"#).unwrap_err().to_string().contains("could not be converted"));
    }
}
