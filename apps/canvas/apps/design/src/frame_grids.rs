use std::collections::HashMap;
use std::sync::Arc;

use rune::{Color, El, Pixels, TextEdit, Tx, col, el, row, text_input};
use design_db::{Db, frame_grids::{Grid, GridAlign, GridKind, LIMIT, MAX_COUNT, MAX_SPACING}};
use design_model::{Namespace, NodeId};

use crate::{App, editor::Editor, menu::{Item, Menu}, theme::{Theme, ty}, widgets::{icon_button, label}};

#[derive(Default)]
pub(crate) struct FrameGrids {
    frames: HashMap<NodeId, Vec<Guide>>,
}

struct Guide {
    spec: Grid,
    fields: [TextEdit; 6],
    vertical: Pixels,
    horizontal: Pixels,
}

#[derive(Clone, Copy)]
enum Field {
    Size,
    Colour,
    Opacity,
    Count,
    Gutter,
    Margin,
}

impl Field {
    fn text(self, grid: Grid) -> TextEdit {
        TextEdit::new(match self {
            Self::Size => grid.spacing.to_string(),
            Self::Count => grid.count.to_string(),
            Self::Gutter => grid.gutter.to_string(),
            Self::Margin => grid.margin.to_string(),
            Self::Colour => format!("{:06X}", grid.rgb),
            Self::Opacity => grid.opacity.to_string(),
        })
    }

    fn apply(self, grid: &mut Grid, input: &str) -> Result<(), String> {
        let value = input.trim();
        match self {
            Self::Count => {
                grid.count = value.parse::<u16>().ok().filter(|n| (1..=MAX_COUNT).contains(n))
                    .ok_or_else(|| tr!("Enter a count from 1 to {{0}}.", MAX_COUNT))?;
            }
            Self::Size | Self::Margin | Self::Gutter => {
                let min = u16::from(matches!(self, Self::Size));
                let pixels = value.strip_suffix("px").unwrap_or(value).trim().parse::<u16>().ok()
                    .filter(|n| (min..=MAX_SPACING).contains(n))
                    .ok_or_else(|| if min == 1 { tr!("Enter a grid size from 1 to {{0}} px.", MAX_SPACING) }
                        else { tr!("Enter a gutter or margin from 0 to {{0}} px.", MAX_SPACING) })?;
                match self {
                    Self::Margin => grid.margin = pixels,
                    Self::Gutter => grid.gutter = pixels,
                    _ => grid.spacing = pixels,
                }
            }
            Self::Colour => {
                let digits = value.strip_prefix('#').unwrap_or(value);
                let hex = if digits.len() == 3 {
                    digits.chars().flat_map(|c| [c, c]).collect()
                } else {
                    digits.to_owned()
                };
                grid.rgb = u32::from_str_radix(&hex, 16).ok()
                    .filter(|_| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
                    .ok_or_else(|| tr!("Enter a grid colour such as #4D6BFA."))?;
            }
            Self::Opacity => {
                grid.opacity = value.trim_end_matches('%').trim().parse::<u8>().ok()
                    .filter(|n| *n <= 100).ok_or_else(|| tr!("Enter a grid opacity from 0 to 100%."))?;
            }
        }
        Ok(())
    }
}

impl Guide {
    fn new(spec: Grid) -> Self {
        Self {
            spec,
            fields: [Field::Size, Field::Colour, Field::Opacity, Field::Count, Field::Gutter, Field::Margin].map(|field| field.text(spec)),
            vertical: Pixels::new(),
            horizontal: Pixels::new(),
        }
    }

    /// Skip alternate lines at low zoom without moving them off the frame's snap grid.
    fn pitch(&self, minimum: u32) -> f32 {
        let spacing = u32::from(self.spec.spacing).max(1);
        (spacing * minimum.div_ceil(spacing).next_power_of_two()) as f32
    }

    fn sync_tile(&self, scale: f32, minimum: u32) {
        let pixels = (self.pitch(minimum) * scale).round().clamp(3., 4096.) as u32;
        if self.vertical.size().0 == pixels {
            return;
        }
        let mut strip = vec![0; pixels as usize * 4];
        strip[..4].fill(255);
        let strip: Arc<[u8]> = strip.into();
        self.vertical.set_shared(pixels, 1, strip.clone());
        self.horizontal.set_shared(1, pixels, strip);
    }
}

pub(crate) fn is_board(ed: &Editor, id: &str) -> bool {
    let Some(node) = ed.doc.element(id) else { return false };
    node.parent_id == ed.page && !ed.doc.is_page_node(id) && node.namespace == Namespace::Html
        && matches!(node.tag.as_str(), "div" | "main" | "section" | "article" | "aside" | "figure" | "header" | "footer")
        && (node.styles.get("overflow").is_some_and(|v| matches!(v.as_str(), "hidden" | "clip"))
            || ed.index.children(id).iter().any(|child| ed.doc.element(child).is_some())
            || ed.frame_grids.frames.contains_key(id))
}

/// Whole-point local bands shared by paint and snap. Round each absolute edge, not
/// the pitch: fractional stretch widths must not accumulate error across the frame.
pub(crate) fn bands(grid: Grid, len: f32) -> Vec<[f32; 2]> {
    let count = f32::from(grid.count);
    let margin = f32::from(grid.margin);
    let gutter = f32::from(grid.gutter);
    let available = len - 2. * margin - (count - 1.) * gutter;
    let size = if grid.align == GridAlign::Stretch { available / count } else { f32::from(grid.spacing) };
    if !len.is_finite() || grid.count == 0 || available < count
        || (grid.align != GridAlign::Stretch && size * count > available)
    {
        return Vec::new();
    }
    let offset = match grid.align {
        GridAlign::Stretch | GridAlign::Start => margin,
        GridAlign::Center => margin + (available - size * count) / 2.,
        GridAlign::End => margin + available - size * count,
    };
    (0..grid.count).map(|i| {
        let start = offset + f32::from(i) * (size + gutter);
        [start.round(), (start + size).round()]
    }).collect()
}

impl FrameGrids {
    pub(crate) fn is_empty(&self) -> bool { self.frames.is_empty() }

    fn visible(&self, id: &str) -> impl Iterator<Item = (usize, &Guide)> {
        self.frames.get(id).into_iter().flatten().enumerate()
            .filter(|(_, g)| g.spec.visible && g.spec.opacity > 0)
    }

    pub(crate) fn visible_grids(&self, id: &str) -> impl Iterator<Item = Grid> {
        self.visible(id).map(|(_, guide)| guide.spec)
    }

    /// The minimum pitch belongs in the paint cache key because it changes the tile's page size.
    pub fn sync_tiles(&self, ed: &Editor, scale: f32) -> u32 {
        if !ed.layout_grids || ed.prototype.is_some() || self.is_empty() { return 0; }
        let scale = ed.zoom * scale;
        let minimum = min_pitch(scale);
        for (frame, grids) in &self.frames {
            if ed.layout.by_node.contains_key(frame) {
                for guide in grids.iter().filter(|g| g.spec.visible && g.spec.kind == GridKind::Grid) {
                    guide.sync_tile(scale, minimum);
                }
            }
        }
        minimum
    }

    pub fn paint(&self, ed: &Editor, id: &str, [_, _, w, h]: [f32; 4], mut content: El, minimum: u32) -> El {
        if !ed.layout_grids || ed.prototype.is_some() || !self.frames.contains_key(id)
            || !is_board(ed, id) || w <= 0. || h <= 0.
        {
            return content;
        }
        for (index, guide) in self.visible(id) {
            let grid = guide.spec;
            let colour = Color::srgb(grid.rgb).alpha(f32::from(grid.opacity) / 100.);
            let key = format!("frame-grid/{id}/{index}");
            let mut overlay = el().key(key.clone()).absolute(0., 0.).size(w, h).clip_rounded(0.).inert().a11y_hidden();
            if grid.kind == GridKind::Grid {
                let size = guide.pitch(minimum);
                let lines = |strip| el().absolute(0., 0.).size(w, h)
                    .pixels_tile(strip, [size, size]).pixels_tint(colour);
                overlay = overlay.child(lines(&guide.vertical)).child(lines(&guide.horizontal));
            } else {
                let vertical = grid.kind == GridKind::Columns;
                for (i, [start, end]) in bands(grid, if vertical { w } else { h }).into_iter().enumerate() {
                    let band = el().key(format!("{key}/band/{i}")).fill(colour);
                    overlay = overlay.child(if vertical {
                        band.absolute(start, 0.).size(end - start, h)
                    } else {
                        band.absolute(0., start).size(w, end - start)
                    });
                }
            }
            content = content.child(overlay);
        }
        content
    }
}

fn min_pitch(scale: f32) -> u32 {
    (3. / scale).ceil().clamp(1., 4096.) as u32
}

impl Editor {
    pub(crate) fn load_frame_grids(&mut self, db: &Db) {
        match db.frame_grids(&self.design.id) {
            Ok(saved) => {
                self.frame_grids.frames = saved.into_iter()
                    .map(|(id, specs)| (id, specs.into_iter().map(Guide::new).collect())).collect();
            }
            Err(e) => self.status = Some(tr!("Could not read frame grids ({{0}}). Reopen the design to try again.", e)),
        }
    }

    pub(crate) fn has_page_grids(&self) -> bool {
        self.frame_grids.frames.keys().any(|id| is_board(self, id))
    }

    fn show_design_grids(&mut self) {
        if !self.layout_grids {
            self.layout_grids = true;
            self.set_notice(notice!("Design grids are on."));
        }
    }

    fn change_grids(&mut self, db: &Db, frame: &str, edit: impl FnOnce(&mut Vec<Guide>) -> Result<(), String>) {
        if !is_board(self, frame) { return; }
        let guides = self.frame_grids.frames.entry(frame.to_owned()).or_default();
        let before = guides.iter().map(|g| g.spec).collect::<Vec<_>>();
        if let Err(e) = edit(guides) {
            self.status = Some(e);
            return;
        }
        let after = guides.iter().map(|g| g.spec).collect::<Vec<_>>();
        if before == after { return; }
        if after.is_empty() {
            self.frame_grids.frames.remove(frame);
        }
        if let Some(root) = self.top_root(&self.layout, frame) {
            self.frame_gens.insert(root, crate::editor::next_frame_gen());
        }
        if let Err(e) = db.set_frame_grids(&self.design.id, frame, &after) {
            self.status = Some(tr!("Could not save grids ({{0}}). They apply until this design closes.", e));
        }
    }
}

fn add(grids: &mut Vec<Guide>) -> Result<(), String> {
    if grids.len() >= LIMIT {
        return Err(tr!("Each frame can have up to {{0}} grids.", LIMIT));
    }
    let spacing = [8, 32, 16, 64, 4, 12, 24, 48].into_iter()
        .find(|s| !grids.iter().any(|g| g.spec.spacing == *s)).unwrap_or(8);
    let rgb = if grids.is_empty() { 0x4d6bfa } else { 0xee4e87 };
    grids.push(Guide::new(Grid { spacing, rgb, ..Grid::default() }));
    Ok(())
}

fn field(t: &Theme, frame: &str, grid: &Guide, index: usize, part: Field) -> El {
    let (id, title, width, suffix) = match part {
        Field::Size => ("spacing", tr!("Size"), 58., "px"),
        Field::Count => ("count", tr!("Count"), 48., ""),
        Field::Gutter => ("gutter", tr!("Gutter"), 58., "px"),
        Field::Margin => ("margin", tr!("Margin"), 58., "px"),
        Field::Colour => ("colour", tr!("Colour"), 86., ""),
        Field::Opacity => ("opacity", tr!("Opacity"), 52., "%"),
    };
    let key = format!("prop/grid/{frame}/{index}/{id}");
    let frame = frame.to_owned();
    let target = frame.clone();
    let cancel = frame.clone();
    let commit = move |s: &mut App, _: &mut Tx| {
        s.with_editor(|e, db| e.change_grids(db, &target, |rows| {
            let Some(row) = rows.get_mut(index) else { return Ok(()) };
            let edit = &mut row.fields[part as usize];
            let result = part.apply(&mut row.spec, &edit.text);
            *edit = part.text(row.spec);
            result
        }));
    };
    let label_text = tr!("Grid {{0}} {{1}}", index + 1, title);
    let input = text_input(&grid.fields[part as usize], ty::MONO_SM)
        .key(key).single_line().label(label_text.clone()).grow(1.0).min_w(0.0).color(t.ink)
        .on_input_key(move |s: &mut App, key, tx| {
            if key.key != rune::Key::Escape { return false; }
            if let Some(guide) = s.editor_mut().and_then(|ed| ed.frame_grids.frames.get_mut(&cancel)?.get_mut(index)) {
                guide.fields[part as usize] = part.text(guide.spec);
            }
            tx.blur();
            true
        })
        .on_edit(move |s: &mut App| s.editor_edit(|ed| {
            let guide = ed.frame_grids.frames.get_mut(&frame)?.get_mut(index)?;
            Some(&mut guide.fields[part as usize])
        }))
        .on_submit(commit.clone()).on_focus_lost(commit);
    let control = row().w_full().h(28.).px(6.).gap(4.).radius(6.).items_center()
        .fill(t.field).border(1., t.field_edge).help(label_text)
        .children(matches!(part, Field::Colour).then(|| el().size(14., 14.).radius(4.).fill(Color::srgb(grid.spec.rgb))))
        .child(input)
        .children((!suffix.is_empty()).then(|| label(suffix, ty::XS, t.muted_fg)));
    col().w(width).grow(1.).gap(3.).child(label(title, ty::XS, t.muted_fg)).child(control)
}

fn selector<T: Copy + Eq + 'static, const N: usize>(
    t: &Theme, frame: &str, index: usize, (part, title): (&str, &str), current: T,
    choices: [(T, &'static str, &'static str); N], apply: fn(&mut Grid, T),
) -> El {
    let key = format!("grids/{part}/{index}");
    let anchor = key.clone();
    let target = frame.to_owned();
    let selected = choices.iter().find(|(value, ..)| *value == current).map_or(title, |(_, _, name)| *name);
    crate::inspector::dropdown(t, &key, selected.into(), title, move |s| {
        let target = target.clone();
        let mut menu = Menu::new(anchor.as_str(), move |s, id, _| {
            let Some(&(value, ..)) = choices.iter().find(|(_, key, _)| *key == id) else { return };
            s.with_editor(|ed, db| ed.change_grids(db, &target, |rows| {
                if let Some(row) = rows.get_mut(index) && value != current {
                    apply(&mut row.spec, value);
                    row.fields[Field::Count as usize] = Field::Count.text(row.spec);
                }
                Ok(())
            }));
        });
        for (value, id, name) in choices {
            menu = menu.item(Item::new(id, name).checked(value == current));
        }
        s.open_menu(menu);
    }).has_popup(rune::HasPopup::Menu)
}

pub(crate) fn controls(t: &Theme, ed: &Editor, frame: &str) -> Option<El> {
    if !is_board(ed, frame) { return None; }
    let target = frame.to_owned();
    let grids = ed.frame_grids.frames.get(frame).map(Vec::as_slice).unwrap_or_default();
    let button = icon_button(t, "grids/add", "plus", tr!("Add a design grid to this frame"))
        .label(tr!("Add design grid")).disabled(grids.len() == LIMIT)
        .on_press(move |s: &mut App| s.with_editor(|e, db| {
            e.show_design_grids();
            e.change_grids(db, &target, add);
        }));
    let mut body = col().w_full().gap(6.);
    for (i, grid) in grids.iter().enumerate() {
        let (toggle, remove) = (frame.to_owned(), frame.to_owned());
        let visible = ed.layout_grids && grid.spec.visible;
        let (eye, name) = if visible { ("eye", tr!("Hide grid {{0}}", i + 1)) } else { ("eye-off", tr!("Show grid {{0}}", i + 1)) };
        let visibility = icon_button(t, &format!("grids/toggle/{i}"), eye, &name).label(name)
            .on_press(move |s: &mut App| s.with_editor(|e, db| {
                if !visible { e.show_design_grids(); }
                e.change_grids(db, &toggle, |rows| {
                    if let Some(row) = rows.get_mut(i) { row.spec.visible = !visible; }
                    Ok(())
                });
            }));
        let remove = icon_button(t, &format!("grids/remove/{i}"), "minus", tr!("Remove grid"))
            .label(tr!("Remove grid {{0}}", i + 1))
            .on_press(move |s: &mut App| s.with_editor(|e, db| e.change_grids(db, &remove, |rows| {
                if i < rows.len() { rows.remove(i); }
                Ok(())
            })));
        let pattern = selector(t, frame, i, ("pattern", tr!("Grid pattern")), grid.spec.kind,
            [(GridKind::Grid, "grid", tr!("Grid")), (GridKind::Columns, "columns", tr!("Columns")), (GridKind::Rows, "rows", tr!("Rows"))],
            |grid, kind| {
                grid.kind = kind;
                if kind != GridKind::Grid { grid.count = if kind == GridKind::Rows { 6 } else { 12 }; }
            });
        let mut fields = col().w_full().gap(6.).child(row().w_full().gap(4.).items_center()
            .child(col().grow(1.).min_w(0.).child(pattern)).child(visibility).child(remove));
        let input = |part| field(t, frame, grid, i, part);
        let line = || row().w_full().gap(6.);
        if grid.spec.kind != GridKind::Grid {
            let align = selector(t, frame, i, ("align", tr!("Align")), grid.spec.align,
                [(GridAlign::Stretch, "stretch", tr!("Stretch")), (GridAlign::Start, "start", tr!("Start")),
                 (GridAlign::Center, "center", tr!("Center")), (GridAlign::End, "end", tr!("End"))],
                |grid, align| grid.align = align);
            fields = fields.child(line().child(input(Field::Count)).child(input(Field::Gutter)).child(input(Field::Margin)))
                .child(line().items_center().child(label(tr!("Align"), ty::SM, t.muted_fg))
                    .child(col().grow(1.).min_w(0.).child(align)));
        }
        let size = grid.spec.kind == GridKind::Grid || grid.spec.align != GridAlign::Stretch;
        fields = fields.child(line().children(size.then(|| input(Field::Size)))
            .child(input(Field::Colour)).child(input(Field::Opacity)));
        body = body.child(fields);
    }
    body = body.child(label(tr!("Only visible here. Not included in exports."), ty::XS, t.muted_fg).wrap().w_full());
    Some(crate::inspector::section(t, tr!("Design grids"), !grids.is_empty(), Some(button), (!grids.is_empty()).then_some(body)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::menu::{LAYOUT_GRIDS, PIXEL_GRID};

    #[test]
    fn zoomed_out_grids_keep_a_visible_line_in_each_tile() {
        let guide = Guide::new(Grid::default());
        for (scale, pitch) in [(1., 8.), (0.25, 16.), (0.125, 32.), (0.05, 64.), (1., 8.)] {
            let minimum = min_pitch(scale);
            assert_eq!(guide.pitch(minimum), pitch);
            guide.sync_tile(scale, minimum);
            for strip in [&guide.horizontal, &guide.vertical] {
                let (w, h, rgba) = strip.to_rgba().expect("tile");
                assert_eq!(rgba[3], 255, "missing grid at scale {scale}");
                assert!(w * h >= 3);
                assert!(rgba[4..].iter().all(|v| *v == 0));
            }
        }
    }

    #[test]
    fn grid_commands_report_changes_when_there_are_no_lines_to_draw() {
        let mut app = App::init_at(":memory:".into(), true);
        app.create();
        let mut rt = rune::Runtime::new(app, crate::view, (1440., 900.), rune::Env::default());
        rt.frame(0.);
        for (id, _, run) in [LAYOUT_GRIDS, PIXEL_GRID] {
            for enabled in [false, true] {
                rt.update(run);
                rt.frame(0.016);
                let ed = rt.state.editor().expect("editor");
                assert!(rt.find("status/close").is_some(), "{id} enabled={enabled}");
                let message = ed.status.as_deref().expect("notice");
                let hint = if !enabled { "off" } else if id == LAYOUT_GRIDS.0 { "frame" } else { "800%" };
                assert!(message.contains(hint), "{message}");
            }
        }
    }

    #[test]
    fn adding_a_design_grid_after_hiding_grids_shows_it() {
        let mut app = App::init_at(":memory:".into(), true);
        app.create();
        app.with_editor(|ed, db| ed.add_frame(db, 600., 400., "Poster"));
        let frame = app.editor().unwrap().selected.clone().unwrap();
        let mut rt = rune::Runtime::new(app, crate::view, (1440., 1000.), rune::Env::default());
        rt.frame(0.);
        rt.update(LAYOUT_GRIDS.2);
        rt.frame(0.016);
        rt.click("grids/add");
        rt.frame(0.016);
        let grid = format!("frame-grid/{frame}/0");
        assert!(rt.find(&grid).is_some());
        rt.update(LAYOUT_GRIDS.2);
        rt.frame(0.016);
        assert!(rt.find(&grid).is_none());
        rt.click("grids/toggle/0");
        rt.frame(0.016);
        assert!(rt.find(&grid).is_some());
    }

    #[test]
    fn pixel_grid_can_be_reached_and_toggled_on_a_large_frame() {
        let mut app = App::init_at(":memory:".into(), true);
        app.create();
        app.with_editor(|ed, db| {
            ed.add_frame(db, 1440., 1024., "Desktop");
            ed.fitted = true;
            ed.set_camera([0., 0.], 1111. / 1440.);
        });
        let mut rt = rune::Runtime::new(app, crate::view, (1440., 900.), rune::Env::default());
        rt.frame(0.);
        assert!(rt.find("pixel-grid").is_none());
        rt.update(|s, _| s.editor_mut().unwrap().set_camera([0., 0.], 7.9998));
        rt.frame(0.016);
        assert!(rt.find("pixel-grid").is_some(), "the zoom label already reads 800%");
        rt.update(|s, _| s.editor_mut().unwrap().set_camera([0., 0.], 1111. / 1440.));
        rt.frame(0.016);
        rt.click("zoom/menu");
        rt.frame(0.016);
        rt.click("menu/item/7/8");
        rt.frame(0.016);
        assert_eq!(rt.state.editor().unwrap().zoom, crate::editor_view::PIXEL_GRID_ZOOM);
        assert!(rt.find("pixel-grid").is_some());
        for visible in [false, true] {
            rt.update(PIXEL_GRID.2);
            rt.frame(0.016);
            assert_eq!(rt.find("pixel-grid").is_some(), visible);
        }
    }

    #[test]
    fn tracks_round_absolute_edges_and_refuse_overflow() {
        let grid = Grid { kind: GridKind::Columns, ..Grid::default() };
        let columns = bands(grid, 1440.);
        assert_eq!(columns.len(), 12);
        assert_eq!(columns[0], [0., 102.]);
        assert_eq!(columns[1], [122., 223.]);
        assert_eq!(columns[11], [1338., 1440.]);
        assert!(columns.windows(2).all(|pair| pair[1][0] - pair[0][1] == 20.));
        assert!(bands(Grid { count: 64, ..grid }, 390.).is_empty());
        let fixed = Grid { count: 2, spacing: 40, margin: 10, gutter: 8, align: GridAlign::Start, ..grid };
        assert_eq!(bands(fixed, 200.), [[10., 50.], [58., 98.]]);
        assert_eq!(bands(Grid { align: GridAlign::Center, ..fixed }, 200.), [[56., 96.], [104., 144.]]);
        assert_eq!(bands(Grid { align: GridAlign::End, ..fixed }, 200.), [[102., 142.], [150., 190.]]);
        assert!(bands(fixed, 100.).is_empty());
        let mut spec = grid;
        for (part, invalid) in [(Field::Count, "0"), (Field::Count, "65"), (Field::Gutter, "-1"), (Field::Margin, "513")] {
            assert!(part.apply(&mut spec, invalid).is_err());
            assert_eq!(spec, grid);
        }
    }

    #[test]
    fn choosing_patterns_paints_bands_and_shift_g_only_changes_the_view() {
        let mut app = App::init_at(":memory:".into(), true);
        app.create();
        app.with_editor(|ed, db| ed.add_frame(db, 600., 400., "Poster"));
        let ed = app.editor().expect("editor");
        let frame = ed.selected.clone().expect("frame");
        let revision = ed.revision();
        let mut rt = rune::Runtime::new(app, crate::view, (1440., 1000.), rune::Env::default());
        rt.on_key = Some(crate::on_key);
        rt.hooks.on_key_capture = Some(crate::on_key_capture);
        rt.frame(0.);
        rt.click("grids/add");
        rt.frame(0.016);
        let band = |i| format!("frame-grid/{frame}/0/band/{i}");
        for (key, count) in [("menu/item/1/columns", 12), ("menu/item/2/rows", 6)] {
            rt.click("grids/pattern/0");
            rt.frame(0.016);
            rt.click(key);
            rt.frame(0.016);
            let ed = rt.state.editor().expect("editor");
            assert_eq!(ed.frame_grids.frames[&frame][0].spec.count, count);
            let first = rt.find(&band(0)).expect("first band");
            let last = rt.find(&band(count - 1)).expect("last band");
            assert_eq!(first.0 < last.0, count == 12);
            assert_eq!(first.1 < last.1, count == 6);
            assert!(rt.find(&band(count)).is_none());
        }
        let size = format!("prop/grid/{frame}/0/spacing");
        assert!(rt.find(&size).is_none());
        rt.click("grids/align/0");
        rt.frame(0.016);
        rt.click("menu/item/2/center");
        rt.frame(0.016);
        assert!(rt.find(&size).is_some());
        let generations = rt.state.editor().expect("editor").frame_gens.clone();
        for visible in [false, true] {
            rt.key(rune::KeyEvent { key: rune::Key::Text("G".into()), mods: rune::Mods::SHIFT });
            rt.frame(0.016);
            let ed = rt.state.editor().expect("editor");
            assert_eq!(ed.layout_grids, visible);
            assert_eq!(rt.find(&band(0)).is_some(), visible);
            assert_eq!(ed.frame_gens, generations);
            assert_eq!(ed.revision(), revision);
        }
    }

    #[test]
    fn grids_stay_on_their_frame_and_out_of_the_document() {
        let mut app = App::init_at(":memory:".into(), true);
        app.create();
        app.with_editor(|ed, db| {
            ed.add_rect(db, [0., 0., 100., 100.]);
            let shape = ed.selected.as_deref().expect("shape");
            assert!(!is_board(ed, shape));
            ed.add_frame(db, 450., 320., "Poster");
            let frame = ed.selected.clone().expect("frame");
            assert!(is_board(ed, &frame));
            let [x, y, ..] = ed.displayed_rect(&frame).expect("bounds");
            ed.add_rect(db, [x + 20., y + 20., 30., 30.]);
            assert!(!is_board(ed, ed.selected.as_deref().expect("child")));
            ed.select(Some(frame));
            ed.pixel_grid = false;
            ed.rulers = false;
        });
        let ed = app.editor().expect("editor");
        let frame = ed.selected.clone().expect("frame");
        let before = ed.doc.clone();
        let revision = ed.revision();
        let canvas_gen = ed.canvas_gen;
        let mut rt = rune::Runtime::new(app, crate::view, (1440., 900.), rune::Env::default());
        rt.frame(0.);
        for _ in 0..2 {
            rt.click("grids/add");
            rt.frame(0.016);
        }
        let fine = format!("frame-grid/{frame}/0");
        let coarse = format!("frame-grid/{frame}/1");
        assert!(rt.find(&fine).is_some());
        assert!(rt.find(&coarse).is_some());
        assert_eq!(rt.state.editor().expect("editor").canvas_gen, canvas_gen);
        let opacity = format!("prop/grid/{frame}/1/opacity");
        for (value, key, saved) in [("25", rune::Key::Enter, 25), ("90", rune::Key::Escape, 25)] {
            rt.click(&opacity);
            rt.key(rune::KeyEvent { key: rune::Key::Command('a'), mods: rune::Mods { cmd: true, ..Default::default() } });
            rt.paste(value);
            rt.key(rune::KeyEvent { key, mods: Default::default() });
            rt.frame(0.016);
            let guide = &rt.state.editor().expect("editor").frame_grids.frames[&frame][1];
            assert_eq!(guide.spec.opacity, saved);
            assert_eq!(guide.fields[Field::Opacity as usize].text, saved.to_string());
        }
        rt.update(|s, _| s.editor_mut().expect("editor").start_prototype(frame.clone(), 0.));
        rt.frame(0.016);
        assert!(rt.state.editor().expect("editor").prototype.is_some());
        assert!(rt.find(&fine).is_none() && rt.find(&coarse).is_none());
        rt.update(|s, _| s.editor_mut().expect("editor").stop_prototype());
        rt.frame(0.016);
        assert!(rt.find(&fine).is_some() && rt.find(&coarse).is_some());
        rt.click("grids/toggle/0");
        rt.frame(0.016);
        assert!(rt.find(&fine).is_none());
        assert!(rt.find(&coarse).is_some());
        rt.update(|s, _| s.with_editor(|ed, db| {
            assert!(!ed.pixel_grid && !ed.rulers);
            assert_eq!(ed.revision(), revision);
            assert!(Arc::ptr_eq(&before, &ed.doc));
            ed.frame_grids = Default::default();
            ed.load_frame_grids(db);
            let rows = &ed.frame_grids.frames[&frame];
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0].spec.spacing, 8);
            assert_eq!(rows[0].spec.opacity, 10);
            assert_eq!(rows[1].spec.opacity, 25);
            assert!(!rows[0].spec.visible && rows[1].spec.visible);
            assert_ne!(rows[0].spec.spacing, rows[1].spec.spacing);
        }));
        rt.frame(0.016);
        for _ in 0..2 {
            rt.click("grids/remove/0");
            rt.frame(0.016);
        }
        let ed = rt.state.editor().expect("editor");
        assert!(ed.frame_grids.frames.is_empty());
        assert!(rt.find(&fine).is_none() && rt.find(&coarse).is_none());
        assert_eq!(ed.revision(), revision);
    }

    #[test]
    fn editing_size_colour_and_opacity_does_not_change_other_grids() {
        let mut guides = Vec::new();
        add(&mut guides).expect("fine grid");
        add(&mut guides).expect("second grid");
        let second = guides[1].spec;
        let fine = &mut guides[0];
        Field::Size.apply(&mut fine.spec, "12px").expect("size");
        Field::Colour.apply(&mut fine.spec, "#3Bd").expect("rgb");
        Field::Opacity.apply(&mut fine.spec, "25%").expect("opacity");
        assert!(Field::Opacity.apply(&mut fine.spec, "101").is_err());
        assert!(Field::Size.apply(&mut fine.spec, "0").is_err());
        assert!(Field::Colour.apply(&mut fine.spec, "000000ff").is_err());
        assert_eq!(fine.spec, Grid { spacing: 12, rgb: 0x33bbdd, opacity: 25, ..Grid::default() });
        fine.sync_tile(1., min_pitch(1.));
        assert_eq!(fine.vertical.size(), (12, 1));
        fine.sync_tile(2., min_pitch(2.));
        assert_eq!(fine.horizontal.size(), (1, 24));
        assert_eq!(guides[1].spec, second);
    }
}
