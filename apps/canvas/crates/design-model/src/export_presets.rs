//! Per-layer export settings, like a design tool's Export section: each layer can carry a
//! list of presets (scale, format, file-name suffix) that one press exports together.
//!
//! They live on the node as the `data-design-export` attribute (JSON), so they are saved,
//! undone and merged like any other edit. HTML and React exports leave the attribute out.

use serde::{Deserialize, Serialize};

pub const ATTRIBUTE: &str = "data-design-export";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PresetFormat {
    Png,
    Jpg,
    Svg,
    Pdf,
}

impl PresetFormat {
    pub const ALL: [PresetFormat; 4] = [PresetFormat::Png, PresetFormat::Jpg, PresetFormat::Svg, PresetFormat::Pdf];

    pub fn ext(self) -> &'static str {
        match self {
            PresetFormat::Png => "png",
            PresetFormat::Jpg => "jpg",
            PresetFormat::Svg => "svg",
            PresetFormat::Pdf => "pdf",
        }
    }

    /// The next format in [`PresetFormat::ALL`], wrapping around.
    pub fn next(self) -> PresetFormat {
        let at = PresetFormat::ALL.iter().position(|f| *f == self).unwrap_or(0);
        PresetFormat::ALL[(at + 1) % PresetFormat::ALL.len()]
    }
}

/// Device pixels per CSS px. Only whole steps from 1× to 3× (the capture limit) are offered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct Scale(u8);

impl Scale {
    pub const MIN: u8 = 1;
    pub const MAX: u8 = 3;

    pub fn new(x: u8) -> Option<Scale> {
        (Scale::MIN..=Scale::MAX).contains(&x).then_some(Scale(x))
    }

    pub fn get(self) -> u8 {
        self.0
    }

    /// The next scale, wrapping from 3× back to 1×.
    pub fn next(self) -> Scale {
        Scale(if self.0 >= Scale::MAX { Scale::MIN } else { self.0 + 1 })
    }
}

impl TryFrom<u8> for Scale {
    type Error = String;
    fn try_from(x: u8) -> Result<Scale, String> {
        Scale::new(x).ok_or_else(|| format!("export scale {x}× is outside {}×–{}×", Scale::MIN, Scale::MAX))
    }
}

impl From<Scale> for u8 {
    fn from(s: Scale) -> u8 {
        s.0
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportPreset {
    pub scale: Scale,
    pub format: PresetFormat,
    /// Added to the layer's file name before the extension (`@2x`). May be empty.
    #[serde(default)]
    pub suffix: String,
}

impl ExportPreset {
    /// The preset a new row starts with: the next scale up from the last one, as PNG.
    pub fn after(last: Option<&ExportPreset>) -> ExportPreset {
        match last {
            None => ExportPreset { scale: Scale(1), format: PresetFormat::Png, suffix: String::new() },
            Some(p) => {
                let scale = p.scale.next();
                ExportPreset { scale, format: p.format, suffix: if scale.get() == 1 { String::new() } else { format!("@{}x", scale.get()) } }
            }
        }
    }

    /// `card@2x.png` for layer name `card`.
    pub fn file_name(&self, base: &str) -> String {
        format!("{base}{}.{}", self.suffix, self.format.ext())
    }

    /// `2× PNG`, as the inspector row reads.
    pub fn label(&self) -> String {
        format!("{}× {}", self.scale.get(), self.format.ext().to_uppercase())
    }
}

/// The presets stored in an attribute value. An empty or missing value is no presets.
pub fn parse(value: Option<&str>) -> Result<Vec<ExportPreset>, String> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        None => Ok(Vec::new()),
        Some(v) => {
            let presets: Vec<ExportPreset> = serde_json::from_str(v).map_err(|e| format!("the layer's export settings ({ATTRIBUTE}) are not valid ({e}); remove them and add presets again"))?;
            validate(&presets)?;
            Ok(presets)
        }
    }
}

pub fn validate(presets: &[ExportPreset]) -> Result<(), String> {
    if presets.iter().any(|p| p.suffix.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'))) {
        return Err("Export suffixes must be part of a file name. Remove path separators and reserved characters.".into());
    }
    Ok(())
}

/// The attribute value for `presets`, or `None` to remove the attribute when there are none.
pub fn serialize(presets: &[ExportPreset]) -> Option<String> {
    if presets.is_empty() {
        return None;
    }
    serde_json::to_string(presets).ok()
}

/// Two presets writing the same file name would overwrite each other.
pub fn duplicate_names(presets: &[ExportPreset], base: &str) -> Vec<String> {
    let mut seen = std::collections::BTreeSet::new();
    let mut dupes = Vec::new();
    for p in presets {
        let name = p.file_name(base);
        if !seen.insert(name.to_lowercase()) && !dupes.contains(&name) {
            dupes.push(name);
        }
    }
    dupes
}
