//! Paths that are nothing but circles, as halftones are, drawn a dot at a time.
//!
//! Rune cuts a fill into triangles, some two dozen to a circle, so a halftone of thousands took the GPU
//! a fifth of a second a frame. A round dot is a single instance, and sharp however close the camera is.

use std::f32::consts::TAU;

use rune::shape::{SvgPathSink, parse_svg_path};

/// A circle: its center and its radius.
pub(super) type Dot = ([f32; 2], f32);

/// How far off a circle a shape may be, as a part of its radius and in points.
const OFF: f32 = 0.04;
const OFF_POINTS: f32 = 0.4;
/// How many points path data is off by when it is rounded to two places. The ends of half a circle are
/// then a hair closer than it is wide, which puts its center up to this many points beside them.
const ROUNDED: f32 = 0.011;
const BESIDE: f32 = 1.0;

/// The circles that path data is made of, or `None` where it holds anything else, or where drawing them
/// one by one would look different from filling the path. `fine` is how many of its units a point has.
/// Ink that isn't `opaque` would show where two of them meet.
pub(super) fn read(d: &str, fine: f32, opaque: bool) -> Option<Vec<Dot>> {
    let mut sink = Circles { off: OFF_POINTS * fine, rounded: ROUNDED * fine, beside: BESIDE * fine, ..Circles::default() };
    parse_svg_path(d, &mut sink)?;
    sink.end();
    (!sink.other && !sink.dots.is_empty() && (opaque || apart(&sink.dots))).then_some(sink.dots)
}

/// Whether no two of the circles overlap.
fn apart(dots: &[Dot]) -> bool {
    let mut dots = dots.to_vec();
    dots.sort_by(|(a, ra), (b, rb)| (a[0] - ra).total_cmp(&(b[0] - rb)));
    dots.iter().enumerate().all(|(i, &([x, y], r))| {
        dots[i + 1..].iter().take_while(|([at, _], other)| at - other < x + r)
            .all(|&([at, down], other)| (at - x).hypot(down - y) >= (r + other) * 0.99)
    })
}

/// Part of a circle, and how far round it goes, negative against the clock.
struct Arc {
    circle: Dot,
    turn: f32,
}

#[derive(Default)]
struct Circles {
    dots: Vec<Dot>,
    /// What there is of the circle being read.
    arcs: Vec<Arc>,
    started: bool,
    start: [f32; 2],
    at: [f32; 2],
    off: f32,
    rounded: f32,
    beside: f32,
    /// Which way round every circle goes. One the other way is a hole in those around it.
    clockwise: Option<bool>,
    other: bool,
}

impl Circles {
    fn push(&mut self, arc: Option<Arc>, to: [f32; 2]) {
        match arc {
            Some(arc) => self.arcs.push(arc),
            None => self.other = true,
        }
        self.at = to;
    }

    /// Ends the shape being read, which has to be all of one circle.
    fn end(&mut self) {
        let count = self.arcs.len() as f32;
        if self.other || count == 0.0 {
            return;
        }
        let sum = self.arcs.iter().fold([0.0; 3], |[x, y, r], Arc { circle: ([cx, cy], radius), .. }| [x + cx, y + cy, r + radius]);
        let [x, y, r] = sum.map(|v| v / count);
        let turn: f32 = self.arcs.iter().map(|arc| arc.turn).sum();
        let near = (r * OFF).min(self.off);
        let round = self.arcs.iter().all(|arc| {
            let ([cx, cy], radius) = arc.circle;
            (cx - x).hypot(cy - y) <= near && (radius - r).abs() <= near && (arc.turn > 0.0) == (turn > 0.0)
        });
        // Half circles that are a hair too large go a little further round than once.
        let once = (turn.abs() - TAU).abs() < 0.3 && dist(self.at, self.start) <= near;
        let clockwise = turn > 0.0;
        self.other |= !(round && once && r > 0.0 && *self.clockwise.get_or_insert(clockwise) == clockwise);
        self.dots.push(([x, y], r));
        self.arcs.clear();
    }
}

impl SvgPathSink for Circles {
    fn is_empty(&self) -> bool {
        !self.started
    }

    fn move_to(&mut self, p: [f32; 2]) {
        self.end();
        (self.started, self.start, self.at) = (true, p, p);
    }

    fn line_to(&mut self, p: [f32; 2]) {
        // A line back to where the circle started goes nowhere.
        self.other |= self.arcs.is_empty() || dist(p, self.at) > 1e-3 * self.arcs[0].circle.1;
    }

    fn quad_to(&mut self, _: [f32; 2], _: [f32; 2]) {
        self.other = true;
    }

    fn curve_to(&mut self, c1: [f32; 2], c2: [f32; 2], p: [f32; 2]) {
        self.push(curved(self.at, c1, c2, p), p);
    }

    fn arc_to(&mut self, from: [f32; 2], rx: f32, ry: f32, _: f32, large: bool, sweep: bool, to: [f32; 2]) {
        let arc = ((rx - ry).abs() <= rx.max(ry) * 1e-3).then(|| {
            let [dx, dy] = [(to[0] - from[0]) / 2.0, (to[1] - from[1]) / 2.0];
            let half = dx.hypot(dy);
            let beside = (rx * rx - half * half).max(0.0).sqrt();
            // One too small to reach is as large as it has to be.
            let (r, beside) = if rx <= half + self.rounded && beside <= self.beside { (half, 0.0) } else { (rx, beside) };
            let aside = beside / half * if large == sweep { -1.0 } else { 1.0 };
            let turn = 2.0 * (half / r).min(1.0).asin();
            let turn = if large { TAU - turn } else { turn };
            Arc {
                circle: ([from[0] + dx - dy * aside, from[1] + dy + dx * aside], r),
                turn: if sweep { turn } else { -turn },
            }
        });
        self.push(arc, to);
    }

    fn close(&mut self) {
        self.end();
        self.at = self.start;
    }
}

fn dist(a: [f32; 2], b: [f32; 2]) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// The part of a circle that a cubic curve follows, as design tools write them.
fn curved(a: [f32; 2], b: [f32; 2], c: [f32; 2], d: [f32; 2]) -> Option<Arc> {
    let at = |t: f32| {
        let u = 1.0 - t;
        [0, 1].map(|k| u * u * u * a[k] + 3.0 * u * u * t * b[k] + 3.0 * u * t * t * c[k] + t * t * t * d[k])
    };
    // The circle through both ends and the middle.
    let ([mx, my], [ex, ey]) = (at(0.5).map(f64::from), d.map(f64::from));
    let [ax, ay] = a.map(f64::from);
    let (mx, my, ex, ey) = (mx - ax, my - ay, ex - ax, ey - ay);
    let twice = 2.0 * (mx * ey - my * ex);
    let (m, e) = (mx * mx + my * my, ex * ex + ey * ey);
    let [x, y] = [(ey * m - my * e) / twice, (mx * e - ex * m) / twice];
    let r = x.hypot(y) as f32;
    let center = [(ax + x) as f32, (ay + y) as f32];
    let follows = r.is_finite() && [0.25, 0.75].into_iter().all(|t| (dist(at(t), center) - r).abs() <= r * 0.01);
    let [from, to] = [a, d].map(|p| (p[1] - center[1]).atan2(p[0] - center[0]));
    let turn = (to - from).rem_euclid(TAU);
    // Clockwise on screen is where angles grow, and the middle says which way round it went.
    let turn = if twice > 0.0 { turn } else { turn - TAU };
    follows.then_some(Arc { circle: (center, r), turn })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROUND: &str = "M10 20a5 5 0 1 0 10 0a5 5 0 1 0 -10 0z";

    #[test]
    fn circles_are_read_however_they_are_written() {
        // Four curves, as Figma and Illustrator write a circle.
        let curves = "M20 10C20 15.5228 15.5228 20 10 20C4.4772 20 0 15.5228 0 10C0 4.4772 4.4772 0 10 0C15.5228 0 20 4.4772 20 10Z";
        // The halves of this one are rounded to a hair closer than their width.
        let rounded = "M158.07 209.9a8.95 8.95 0 1 0 17.89 0a8.95 8.95 0 1 0 -17.89 0z";
        let small = "M-7.41 14.37a3.99 3.99 0 1 0 7.97 0a3.99 3.99 0 1 0 -7.97 0z";
        let large = "M420.7 484.73a20.11 20.11 0 1 0 40.21 0a20.11 20.11 0 1 0 -40.21 0z";
        let quarters = "M10 0A10 10 0 0 1 20 10A10 10 0 0 1 10 20A10 10 0 0 1 0 10A10 10 0 0 1 10 0";
        for (d, center, r) in [(ROUND, [15.0, 20.0], 5.0), (curves, [10.0, 10.0], 10.0), (rounded, [167.015, 209.9], 8.95), (small, [-3.425, 14.37], 3.99), (large, [440.805, 484.73], 20.11), (quarters, [10.0, 10.0], 10.0)] {
            let dots = read(d, 1.0, true).unwrap_or_else(|| panic!("{d} is a circle"));
            assert_eq!(dots.len(), 1, "{d}");
            assert!(dist(dots[0].0, center) < 0.02 && (dots[0].1 - r).abs() < 0.02, "{d}: {dots:?}");
        }
    }

    #[test]
    fn anything_else_is_filled_as_a_path() {
        let hole = format!("{ROUND}M13 20a2 2 0 1 1 4 0a2 2 0 1 1 -4 0z");
        for (d, what) in [
            ("M0 0h10v10z", "a triangle"),
            ("M5 0H15A5 5 0 0 1 20 5V15A5 5 0 0 1 15 20H5A5 5 0 0 1 0 15V5A5 5 0 0 1 5 0Z", "a rounded square"),
            ("M20 10C20 18 18 20 10 20C2 20 0 18 0 10C0 2 2 0 10 0C18 0 20 2 20 10Z", "a squircle"),
            ("M10 20a5 3 0 1 0 10 0a5 3 0 1 0 -10 0z", "an ellipse"),
            ("M10 20a5 5 0 1 0 10 0z", "half a circle"),
            ("M10 20a5 5 0 0 0 10 0a5 5 0 0 1 -10 0z", "an arc and back"),
            (hole.as_str(), "a ring"),
            ("M10 20a5 5 0 1 0 10 0a5 5 0 1 0 -10 0zM0 0L4 4", "a circle and a line"),
        ] {
            assert_eq!(read(d, 1.0, true), None, "{what}");
        }
    }

    #[test]
    fn ink_that_shows_where_dots_meet_only_draws_them_apart() {
        let near = format!("{ROUND}M16 20a5 5 0 1 0 10 0a5 5 0 1 0 -10 0z");
        let far = format!("{ROUND}M30 20a5 5 0 1 0 10 0a5 5 0 1 0 -10 0z");
        assert!(read(&near, 1.0, true).is_some_and(|dots| dots.len() == 2));
        assert_eq!(read(&near, 1.0, false), None);
        assert!(read(&far, 1.0, false).is_some());
    }
}
