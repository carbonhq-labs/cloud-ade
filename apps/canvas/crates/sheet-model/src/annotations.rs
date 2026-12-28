//! Review markup in page coordinates. It belongs to a comment, outside the document.

use serde::{Deserialize, Serialize};

fn finite(values: &[f32]) -> bool {
    values
        .iter()
        .all(|v| v.is_finite() && v.abs() <= 1_000_000.0)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Markup {
    Arrow { from: [f32; 2], to: [f32; 2] },
    Box { rect: [f32; 4] },
    Highlight { rect: [f32; 4] },
    Freehand { points: Vec<[f32; 2]> },
}

impl Markup {
    pub fn valid(&self) -> bool {
        match self {
            Self::Arrow { from, to } => finite(from) && finite(to),
            Self::Box { rect } | Self::Highlight { rect } => {
                finite(rect) && rect[2] > 0.0 && rect[3] > 0.0
            }
            Self::Freehand { points } => {
                (2..=512).contains(&points.len()) && points.iter().all(|p| finite(p))
            }
        }
    }
}
