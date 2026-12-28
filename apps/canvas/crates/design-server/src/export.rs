//! One file a design exports to, on the desktop or from the browser's copy.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use design_db::Db;
use design_model::Document;
use design_render::{CaptureOptions, ImageFormat, Images};

use crate::web_export;

const WIDTH: f32 = 1440.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Png,
    Jpg,
    Webp,
    Svg,
    Pdf,
    Html,
    #[serde(rename = "effect-ui")]
    EffectUi,
    Three,
    Json,
}

impl Format {
    pub const ALL: [Format; 9] = [
        Format::Png, Format::Jpg, Format::Webp, Format::Svg, Format::Pdf,
        Format::Html, Format::EffectUi, Format::Three, Format::Json,
    ];

    /// The two TypeScript formats share an extension but need distinct panel keys.
    pub fn key(self) -> &'static str {
        if self == Format::Three { "three" } else { self.ext() }
    }

    pub fn ext(self) -> &'static str {
        match self {
            Format::Png => "png",
            Format::Jpg => "jpg",
            Format::Webp => "webp",
            Format::Svg => "svg",
            Format::Pdf => "pdf",
            Format::Html => "html",
            Format::EffectUi | Format::Three => "ts",
            Format::Json => "json",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Format::Png => "PNG",
            Format::Jpg => "JPG",
            Format::Webp => "WEBP",
            Format::Svg => "SVG",
            Format::Pdf => "PDF",
            Format::Html => "HTML",
            Format::EffectUi => "Effect UI",
            Format::Three => "Three.js",
            Format::Json => "JSON",
        }
    }

    /// A picture of the design (with a scale), rather than code.
    pub fn is_image(self) -> bool {
        !matches!(self, Format::Html | Format::EffectUi | Format::Three | Format::Json)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub format: Format,
    /// The layer or page to export; `None` is page 1.
    pub root: Option<String>,
    pub scale: f32,
    #[serde(default)]
    pub embed_fonts: bool,
    /// Present for editors that understand SVG selection, outlines and render notes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub svg: Option<SvgSettings>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SvgSettings {
    pub additional_roots: Vec<String>,
    pub outline_text: bool,
}

/// A browser needs the notes from the desktop's draw, not from a second local draw.
#[derive(Serialize, Deserialize)]
pub struct SvgFile {
    pub svg: String,
    pub notes: Vec<String>,
}

pub enum Rendered {
    Bytes(Vec<u8>),
    Svg(SvgFile),
}

impl Request {
    pub fn run(&self, db: &Db, doc: &Arc<Document>, images: &Images) -> Result<Rendered, String> {
        let bytes = match self.format {
            Format::Html | Format::EffectUi => {
                let html = self.format == Format::Html;
                let target = if html { web_export::Target::Html } else { web_export::Target::EffectUi };
                let options = web_export::Options { embed_fonts: html && self.embed_fonts, full_css: false };
                let cache = cfg!(target_arch = "wasm32").then_some(images);
                web_export::export_with_images(db, doc, self.root.as_deref(), design_model::code::Styling::Inline, target, options, cache)?.code.into_bytes()
            }
            Format::Three => doc.to_three(self.root.as_deref())?.into_bytes(),
            Format::Json => serde_json::to_vec_pretty(&**doc).map_err(|e| e.to_string())?,
            _ => return self.image(doc, images),
        };
        Ok(Rendered::Bytes(bytes))
    }

    /// Image requests can run on a worker without taking the editor's database along.
    pub fn image(&self, doc: &Arc<Document>, images: &Images) -> Result<Rendered, String> {
        let root = self.root.as_deref();
        let format = match self.format {
            Format::Png | Format::Svg => ImageFormat::Png,
            Format::Jpg | Format::Pdf => ImageFormat::Jpeg,
            Format::Webp => ImageFormat::Webp,
            Format::Html | Format::EffectUi | Format::Three | Format::Json => return Err("Choose an image format.".into()),
        };
        let capture = CaptureOptions { root, width: WIDTH, pixel_ratio: self.scale, format, images };
        let bytes = match self.format {
            Format::Svg => {
                let roots: Vec<_> = root.into_iter().chain(self.svg.iter().flat_map(|s| s.additional_roots.iter().map(String::as_str))).collect();
                let options = design_render::vector::SvgOptions {
                    roots: &roots,
                    include_stage_background: self.svg.is_none() || root.is_none_or(|id| doc.is_page_node(id)),
                    outline_text: self.svg.as_ref().is_some_and(|s| s.outline_text),
                };
                let out = design_render::vector::svg_with(doc.clone(), &capture, &options).map_err(|e| e.to_string())?;
                return Ok(Rendered::Svg(SvgFile { svg: out.svg, notes: out.notes }));
            }
            Format::Pdf => design_render::vector::pdf(doc.clone(), &capture),
            _ => design_render::capture(doc.clone(), &capture).map(|c| c.bytes),
        };
        bytes.map(Rendered::Bytes).map_err(|e| e.to_string())
    }
}
