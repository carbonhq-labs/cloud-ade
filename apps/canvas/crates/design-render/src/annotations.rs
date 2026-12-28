//! Paint review marks in the editor overlay or in a cropped capture.

use rune::{Color, El, LineCap, Shape, el};
use design_model::annotations::Markup;

pub fn paint(mark: &Markup, origin: [f32; 2], scale: f32, ink: Color) -> El {
    let to_view = |[x, y]: [f32; 2]| [(x - origin[0]) * scale, (y - origin[1]) * scale];
    match mark {
        Markup::Box { rect } | Markup::Highlight { rect } => {
            let [x, y] = to_view([rect[0], rect[1]]);
            let bounds = el()
                .absolute(x, y)
                .size(rect[2] * scale, rect[3] * scale)
                .radius(3.0);
            match mark {
                Markup::Highlight { .. } => bounds.fill(ink.alpha(0.22)),
                _ => bounds.border(2.0, ink),
            }
        }
        Markup::Freehand { points } => {
            stroke(&[points.iter().copied().map(to_view).collect()], ink)
        }
        Markup::Arrow { from, to } => {
            let a = to_view(*from);
            let b = to_view(*to);
            let theta = (b[1] - a[1]).atan2(b[0] - a[0]);
            let tip = |angle: f32| [b[0] - 10.0 * angle.cos(), b[1] - 10.0 * angle.sin()];
            stroke(
                &[vec![a, b], vec![tip(theta - 0.52), b, tip(theta + 0.52)]],
                ink,
            )
        }
    }
}

fn stroke(paths: &[Vec<[f32; 2]>], ink: Color) -> El {
    let bounds = paths.iter().flatten().fold(
        [
            f32::INFINITY,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NEG_INFINITY,
        ],
        |[l, t, r, b], [x, y]| [l.min(*x), t.min(*y), r.max(*x), b.max(*y)],
    );
    let [left, top, right, bottom] = bounds;
    if !left.is_finite() {
        return el();
    }
    let (x, y, w, h) = (
        left - 2.0,
        top - 2.0,
        right - left + 4.0,
        bottom - top + 4.0,
    );
    let mut shape = Shape::new().view_box(w, h);
    for path in paths {
        let d: String = path
            .iter()
            .enumerate()
            .map(|(index, p)| {
                let verb = if index == 0 { 'M' } else { 'L' };
                format!("{verb}{} {}", p[0] - x, p[1] - y)
            })
            .collect();
        shape = shape.stroke_svg(&d, 2.0, LineCap::Round, ink);
    }
    el().absolute(x, y).size(w, h).shape(shape)
}
