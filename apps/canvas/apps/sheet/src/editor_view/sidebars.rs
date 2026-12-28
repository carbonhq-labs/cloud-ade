//! Sidebar widths are preferences. Only the displayed widths follow the window size.

use rune::{Anim, Cursor, Curve, Drag, Easing, El, Phase, Transition, Tx, el, row};

use super::{Editor, GUTTER};
use crate::App;
use crate::settings::{INSPECTOR_W, LAYERS_W, Prefs};
use crate::icons::icon;
use crate::theme::{Theme, mo, ty};
use crate::widgets::{Felt, label};

const MIN_LAYERS: f32 = 240.0; // Two asset tiles, their gap and the panel padding.
const MIN_INSPECTOR: f32 = 272.0;
const MAX_WIDTH: f32 = 480.0;
pub(super) const MIN_CANVAS: f32 = 306.0 + 2.0 * 8.0; // Toolbar and its padding.
/// The room round the editor, and between its panels and the board. Inside Carbon the board fills
/// the window, and a hairline parts it from the panels.
pub(super) const PAD: f32 = if crate::LINKED { 0. } else { GUTTER };
pub(super) const SEAM: f32 = if crate::LINKED { 1. } else { GUTTER };
/// How wide the invisible strip over that hairline is.
pub(super) const GRIP: f32 = 7.;
pub(super) const SWITCH: Curve = Curve::tween(0.16, Easing::cubic(0.22, 0.82, 0.24, 1.));

pub(super) fn tabs(key: &'static str, name: &'static str) -> El {
    row().key(key).role("tablist").label(name).h(32.).items_center().gap(4.).animated_changes()
}

pub(super) fn tab(t: &Theme, pill: &'static str, key: &'static str, glyph: &'static str, name: &'static str, active: bool) -> El {
    let button = row().key(key).role("tab").label(name).a11y_selected(active).focusable(true)
        .h(30.).radius(15.).continuous_corners().gap(6.).items_center().justify_center()
        .felt().press_scale(mo::PRESS).motion(mo::HOVER).frame_motion(SWITCH).hover_group_pointer();
    let mark = icon(glyph, 16., if active { t.ink } else { t.muted_fg })
        .key(format!("{key}/icon")).group_color(t.ink).frame_motion(SWITCH);
    if active {
        let highlight = el().key(pill).matched(pill).matched_in_place().matched_motion(SWITCH)
            .absolute(0., 0.).w_full().h_full().inert().a11y_hidden();
        button.px(12.).paint_order(-1)
            .child(crate::theme::control(t, highlight, 15.))
            .child(mark)
            .child(label(name, rune::TextStyle { weight: 530., ..ty::SM }, t.ink)
                .key(format!("{key}/name")).transition(Transition::opacity()).enter_delay(0.035)
                .transition_motion(mo::FADE_IN, Anim::INSTANT))
    } else {
        button.grow(1.).min_w(30.).help(name).hover(t.hover).child(mark)
    }
}

pub(super) fn tab_content(key: &'static str, body: El) -> El {
    let mut enter = Transition::offset(0., 4.);
    enter.insertion.opacity = 0.35;
    el().key(key).w_full().shrink().min_h(0.).animated_changes().motion(rune::Spring::NONE)
        .transition(enter).transition_motion(mo::FADE_IN, Anim::INSTANT).enter_in_instant()
        .child(body.w_full().grow(1.).min_h(0.).instant_changes())
}

pub(super) struct Layout {
    pub layers: Option<f32>,
    pub inspector: Option<f32>,
    #[cfg(target_os = "macos")]
    pub floating: Option<f32>,
    #[cfg(not(target_os = "macos"))]
    pub single_panel: bool,
    /// Too narrow for a panel beside the board, as in a chat's Design tab: the panel goes under it.
    #[cfg(not(target_os = "macos"))]
    pub stacked: bool,
    pub canvas: f32,
}

/// Whether a panel beside the board would cut its toolbar off. The Mac app's window is never this small.
#[cfg(any(test, not(target_os = "macos")))]
fn stacks(width: f32, layers: bool, inspector: bool) -> bool {
    let panel = if layers { MIN_LAYERS } else { MIN_INSPECTOR };
    (layers || inspector) && width < panel + MIN_CANVAS + 2.0 * PAD + SEAM
}

impl Layout {
    pub fn new(width: f32, prefs: &Prefs, ed: &Editor) -> Self {
        let editing = !ed.presenting();
        let inspector = editing && ed.inspector_open();
        // Keep the breakpoint independent of a drag. Enlarging a panel must never hide its neighbour.
        let single_panel = inspector && width < LAYERS_W + INSPECTOR_W + 4.0 * GUTTER + 480.0;
        let layers = editing && ed.left_open && (!single_panel || ed.prefer_layers);
        let inspector = inspector && !(single_panel && layers);
        #[cfg(target_os = "macos")]
        let (inspector, floating) = (inspector && ed.docked_inspector(), inspector && !ed.docked_inspector());
        #[cfg(not(target_os = "macos"))]
        if stacks(width, layers, inspector) {
            let full = width - 2.0 * PAD;
            return Self { layers: layers.then_some(full), inspector: inspector.then_some(full), single_panel, stacked: true, canvas: full };
        }
        let inner = width - 2.0 * PAD - if layers { SEAM } else { 0.0 } - if inspector { SEAM } else { 0.0 };
        let budget = (inner - MIN_CANVAS).floor();
        let inspector = inspector.then(|| {
            let limit = budget - if layers { MIN_LAYERS } else { 0.0 };
            prefs.inspector_w.clamp(MIN_INSPECTOR, limit.clamp(MIN_INSPECTOR, MAX_WIDTH))
        });
        let layers = layers.then(|| {
            let limit = budget - inspector.unwrap_or_default();
            prefs.layers_w.clamp(MIN_LAYERS, limit.clamp(MIN_LAYERS, MAX_WIDTH))
        });
        let canvas = inner - layers.unwrap_or_default() - inspector.unwrap_or_default();
        Self {
            layers, inspector, canvas,
            #[cfg(not(target_os = "macos"))]
            single_panel,
            #[cfg(not(target_os = "macos"))]
            stacked: false,
            #[cfg(target_os = "macos")]
            floating: floating.then(|| prefs.inspector_w.clamp(MIN_INSPECTOR, (canvas - MIN_CANVAS).clamp(MIN_INSPECTOR, MAX_WIDTH))),
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum Sidebar {
    Layers,
    Inspector,
}

impl Sidebar {
    fn preference(self, prefs: &mut Prefs) -> &mut f32 {
        match self {
            Self::Layers => &mut prefs.layers_w,
            Self::Inspector => &mut prefs.inspector_w,
        }
    }

    pub fn divider(self, t: &Theme, width: f32, canvas: f32) -> El {
        let (key, label, min, initial, direction) = match self {
            Self::Layers => ("layers/resize", tr!("Resize layers panel"), MIN_LAYERS, LAYERS_W, 1.0),
            Self::Inspector => ("inspector/resize", tr!("Resize inspector"), MIN_INSPECTOR, INSPECTOR_W, -1.0),
        };
        let max = (width + canvas - MIN_CANVAS).floor().clamp(min, MAX_WIDTH);
        // The Mac canvas already has a rim. Reveal its resize grip on hover.
        let rule = if cfg!(target_os = "macos") {
            el().size(3., 42.).radius(1.5)
        } else {
            el().w(1.0).h_full().fill(t.ink.alpha(if t.dark { 0.17 } else { 0.12 }))
        }.group_fill(t.ink.alpha(0.36)).group_press().press(t.selection);
        el().key(key).w(if crate::LINKED { GRIP } else { GUTTER }).h_full().py(6.0).center().hit().cursor(Cursor::ResizeEw)
            .label(label).hover_group_pointer().press_group()
            // Inside Carbon the hairline is the edge, as in its other sidebars.
            .children((!crate::LINKED).then_some(rule))
            .on_drag(move |s: &mut App, d: &mut Drag, tx: &mut Tx| {
                if d.phase == Phase::Down && d.clicks == 2 {
                    s.set_prefs(|p| *self.preference(p) = initial);
                    d.set_data_xy([initial, initial]);
                    return;
                }
                if d.phase == Phase::Down {
                    // The visible width is the drag origin. Escape restores the unclipped preference.
                    d.set_data_xy([width, *self.preference(&mut s.prefs)]);
                    tx.live_only();
                    return;
                }
                let [from, saved] = d.data_xy();
                let next = (from + direction * d.dx.round()).clamp(min, max);
                if d.cancelled() || next == from {
                    *self.preference(&mut s.prefs) = saved;
                } else if d.phase == Phase::Up {
                    s.set_prefs(|p| *self.preference(p) = next);
                } else {
                    let pref = self.preference(&mut s.prefs);
                    if *pref == next {
                        tx.live_only();
                    } else {
                        *pref = next;
                    }
                }
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panel_goes_under_the_board_only_where_it_would_cut_the_toolbar() {
        assert!(!stacks(420., false, false));
        assert!(stacks(420., false, true));
        assert!(stacks(420., true, false));
        let fits = MIN_INSPECTOR + MIN_CANVAS + 2. * PAD + SEAM;
        assert!(!stacks(fits, false, true));
        assert!(stacks(fits - 1., false, true));
        assert!(!stacks(1440., true, true));
    }
}
