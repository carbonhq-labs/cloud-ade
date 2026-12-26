/// X11 uses physical pixels and rejects zero-sized windows.
pub(super) fn geometry(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
) -> (i32, i32, u32, u32) {
    (
        (x * scale).round() as i32,
        (y * scale).round() as i32,
        (width * scale).round().clamp(1.0, 32767.0) as u32,
        (height * scale).round().clamp(1.0, 32767.0) as u32,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scales_css_positions_and_dimensions() {
        assert_eq!(geometry(10.5, 25.0, 100.0, 70.0, 2.0), (21, 50, 200, 140));
        assert_eq!(geometry(10.0, 20.0, 100.0, 80.0, 1.25), (13, 25, 125, 100));
    }
    #[test]
    fn bounds_x11_dimensions_and_preserves_offscreen_positions() {
        assert_eq!(geometry(-20000.0, 0.0, -1.0, 0.0, 1.0), (-20000, 0, 1, 1));
        assert_eq!(geometry(0.0, 0.0, 1e8, 1e8, 2.0), (0, 0, 32767, 32767));
    }
}

/// Clips a rounded overlay to the browser's physical bounds, one XShape row at a time.
pub(super) fn cut_rows(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    radius: f64,
    width: u32,
    height: u32,
) -> Vec<(i16, i16, u16)> {
    let r = radius.max(0.0).min(w / 2.0).min(h / 2.0);
    let mut rows = Vec::new();
    for row in (y.floor().max(0.0) as i32)..((y + h).ceil().min(height as f64) as i32) {
        let edge = (row as f64 + 0.5 - y)
            .min(y + h - row as f64 - 0.5)
            .max(0.0);
        let inset = if edge < r {
            r - (r * r - (r - edge) * (r - edge)).max(0.0).sqrt()
        } else {
            0.0
        };
        let left = (x + inset).ceil().clamp(0.0, width as f64);
        let right = (x + w - inset).floor().clamp(0.0, width as f64);
        if right > left {
            rows.push((left as i16, row as i16, (right - left) as u16));
        }
    }
    rows
}

/// What to cut off the page's two bottom corners, so it stays inside the rounded sheet.
pub(super) fn foot_rows(radius: f64, width: u32, height: u32) -> Vec<(i16, i16, u16)> {
    let r = radius.max(0.0).min(width as f64 / 2.0).min(height as f64);
    let straight = height as f64 - r;
    let mut rows = Vec::new();
    for row in (straight.floor() as u32)..height {
        let below = (row as f64 + 0.5 - straight).max(0.0);
        let inset = (r - (r * r - below * below).max(0.0).sqrt()).round() as u32;
        if inset > 0 {
            rows.push((0, row as i16, inset as u16));
            rows.push(((width - inset) as i16, row as i16, inset as u16));
        }
    }
    rows
}

#[cfg(test)]
mod clipping_tests {
    use super::*;
    #[test]
    fn overlay_outside_the_pane_cuts_only_the_intersection() {
        assert_eq!(
            cut_rows(-10.0, -10.0, 15.0, 12.0, 0.0, 100, 100),
            vec![(0, 0, 5), (0, 1, 5)]
        );
        assert!(cut_rows(200.0, 10.0, 10.0, 10.0, 0.0, 100, 100).is_empty());
    }
    #[test]
    fn round_overlay_keeps_clickable_corners() {
        let rows = cut_rows(0.0, 0.0, 10.0, 10.0, 5.0, 100, 100);
        assert!(rows[0].0 > rows[4].0);
        assert!(rows[0].2 < rows[4].2);
        assert_eq!(rows[0].2, rows[9].2);
    }
    #[test]
    fn page_foot_loses_both_corners_and_nothing_above_them() {
        let rows = foot_rows(8.0, 100, 50);
        assert!(rows.iter().all(|r| r.1 >= 42));
        for pair in rows.chunks(2) {
            assert_eq!(pair[0].0, 0);
            assert_eq!(pair[1].0 as u16 + pair[1].2, 100);
            assert_eq!((pair[0].1, pair[0].2), (pair[1].1, pair[1].2));
        }
        assert!(rows.windows(3).all(|w| w[0].2 <= w[2].2));
        assert_eq!(rows.last().unwrap().1, 49);
        assert!(foot_rows(16.0, 100, 50).len() > rows.len());
        assert!(foot_rows(0.0, 100, 50).is_empty());
        foot_rows(8.0, 1, 1);
    }
}
