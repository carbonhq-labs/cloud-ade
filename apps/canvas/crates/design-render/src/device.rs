//! Native mockups. The frame's CSS, layout, hit testing and exported artwork stay unchanged.

use rune::{Color, El, Icon, TextStyle, el, icon, text};
use design_model::frames::{DeviceFrame, DeviceKind::{self, *}, status::Bar};

use crate::{Paint, paint};

fn ink(hex: &str) -> Color {
    rune::color::hex(hex).unwrap_or(Color::BLACK)
}

impl Paint<'_> {
    /// The editor and shared viewer use the same presentation, including for cached frame pixels.
    pub fn with_device(&self, id: &str, rect: [f32; 4], clips: bool, content: El, guide: Option<Color>) -> El {
        let Some(device) = self.doc.nodes.get(id).and_then(DeviceFrame::of) else { return content };
        let Some(shell) = Shell::new(device, rect) else { return content };
        let overlay = self.system_bar(device, id, rect[2], shell.k);
        shell.wrap(device, rect, clips, content, overlay, guide)
    }

    /// Show the same cutout and icons on the agent's logical screen without changing its crop.
    pub(crate) fn preview_screen(&self, id: &str, rect: [f32; 4], content: El) -> El {
        let Some(device) = self.doc.nodes.get(id).and_then(DeviceFrame::of).filter(|d| d.is_phone()) else { return content };
        let Some(shell) = Shell::new(device, rect) else { return content };
        content.children(self.system_bar(device, id, rect[2], shell.k)).children(shell.cutout())
    }

    fn system_bar(&self, device: DeviceFrame, id: &str, w: f32, k: f32) -> Option<El> {
        let width = w / k;
        let (cy, clock, edge) = match device.kind {
            Island(_) => (29., 71., 32.),
            Notch => (device.safe_top / 2., 53., 17.),
            HomeButton => (10., width / 2., 8.),
            Duo => (35., 51., 84.),
            DuoOpen => (35., 62., 32.),
            Pixel => (32., 48., 32.),
            PixelFold => (24., 76., 24.),
            _ => return None,
        };
        let bar = device.status_bar(&self.doc.element(id)?.attributes);
        let tone = |x: f32| match bar.tone {
            "light" => Color::WHITE,
            "dark" => Color::BLACK,
            _ => {
                let Some(&i) = self.layout.by_node.get(id) else { return Color::BLACK };
                let [left, top, ..] = self.layout.boxes[i].rect;
                let bg = self.backdrop(i, left + x * k, top + cy * k, Color::WHITE);
                if bg.luminance() < 0.179 { Color::WHITE } else { Color::BLACK }
            }
        };
        let (size, weight) = match device.kind {
            HomeButton => (13., 600.),
            Pixel | PixelFold => (15., 550.),
            _ => (17., 600.),
        };
        let time = text(bar.time).key("device-time").nowrap().color(tone(clock))
            .font(TextStyle::new(size * k, weight).lh(20. * k).tracking(-0.3 * k));
        let end = width - edge;
        let height = device.safe_top * k;
        Some(el().key("device-status-bar").absolute(0., 0.).size(w, height).inert().a11y_hidden()
            .child(el().absolute((clock - 36.) * k, (cy - 10.) * k).size(72. * k, 20. * k).center().child(time))
            .child(indicators(device, &bar, tone(end - 38.), end, cy, k)))
    }

    // Sample the painted header under each group, including nested full-bleed backgrounds.
    // For photographic backgrounds the inspector also offers explicit light and dark ink.
    fn backdrop(&self, i: usize, x: f32, y: f32, mut bg: Color) -> Color {
        // The subtree bounds include children that extend outside an overflow-visible box.
        if self.clipped_outside(i, [x, y, x, y]) { return bg; }
        let b = &self.layout.boxes[i];
        let children = |mut bg| {
            for &c in paint::in_paint_order(self.layout, self.styled, &b.children).iter() {
                bg = self.backdrop(c, x, y, bg);
            }
            bg
        };
        // Anonymous inline rows borrow the parent's style. Only their children paint here.
        if b.anonymous { return children(bg); }
        let [left, top, w, h] = b.rect;
        let s = &self.styled.nodes[b.styled].style;
        if !s.visible || s.opacity <= 0.001 { return bg; }
        let under = bg;
        if x >= left && x < left + w && y >= top && y < top + h {
            bg = paint::effect::background_at(s, b, (x - left, y - top), bg);
        } else if s.overflow_x != design_css::style::Overflow::Visible || s.overflow_y != design_css::style::Overflow::Visible {
            return bg;
        }
        under.mix(children(bg), s.opacity)
    }
}

// Pixel dimensions follow the front-on Pixel 11 artwork in Google's Pixel for Business one-pager.
// iOS uses tightly spaced filled crescents, Android uses rounded strokes and a detached dot.
static IOS_WIFI: Icon = Icon::svg("device/ios-wifi", r#"<svg viewBox="0 0 18 18" fill="currentColor">
<path d="M.6 6.4Q.1 5.9.7 5.4A12.6 12.6 0 0 1 17.3 5.4Q17.9 5.9 17.4 6.4L16.3 7.5Q16 7.8 15.6 7.5A10 10 0 0 0 2.4 7.5Q2 7.8 1.7 7.5Z
M3.7 9.5Q3.3 9.1 3.8 8.7A8.3 8.3 0 0 1 14.2 8.7Q14.7 9.1 14.3 9.5L13 10.8Q12.7 11.1 12.3 10.8A5.6 5.6 0 0 0 5.7 10.8Q5.3 11.1 5 10.8Z
M6.9 12.7Q6.5 12.3 7 12A4 4 0 0 1 11 12Q11.5 12.3 11.1 12.7L9.5 14.5Q9 15 8.5 14.5Z"/></svg>"#);
static PIXEL_WIFI: Icon = Icon::svg("device/pixel-wifi", r#"<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
<path d="M2 7Q10 .7 18 7M5.5 10.6Q10 7.1 14.5 10.6"/><circle cx="10" cy="14.8" r="1.85" fill="currentColor" stroke="none"/></svg>"#);

fn indicators(device: DeviceFrame, bar: &Bar<'_>, fg: Color, end: f32, cy: f32, k: f32) -> El {
    let android = device.android();
    let (bw, bh, gap) = if android { (24., 13., 5.) } else { (25.3, 13.5, 7.) };
    let bx = end - 2.6 - bw;
    let mut group = el().key("device-indicators").absolute(0., (cy - 10.) * k).size(end * k, 20. * k);
    let cell = el().absolute(bx * k, (10. - bh / 2.) * k).size(bw * k, bh * k)
        .fill(fg.alpha(0.35)).clip_rounded(4. * k)
        .child(el().absolute(0., 0.).size(bw * k * f32::from(bar.battery) / 100., bh * k).fill(fg));
    group = group.child(cell).child(el().absolute((end - 1.7) * k, 7.3 * k).size(1.7 * k, 5.4 * k)
        .radius(0.85 * k).fill(fg.alpha(if android { 1. } else { 0.4 })));
    let mut right = bx - gap;
    if bar.wifi {
        let (wifi, side) = if android { (&PIXEL_WIFI, 20.) } else { (&IOS_WIFI, 18.) };
        group = group.child(icon(wifi, side * k).color(fg).absolute((right - side) * k, (10. - side / 2.) * k));
        right -= side + gap;
    }
    let (heights, step, width) = if android { ([7., 9., 11., 13.], 4.9, 2.6) } else { ([4.7, 7., 9.7, 12.3], 5.3, 3.3) };
    for (i, h) in heights.into_iter().enumerate() {
        let x = right - width - (3 - i) as f32 * step;
        let tint = if i < usize::from(bar.signal) { fg } else { fg.alpha(0.28) };
        group = group.child(el().absolute(x * k, (16.2 - h) * k).size(width * k, h * k)
            .radius(if android { 1.3 * k } else { k }).fill(tint));
    }
    group
}

/// The screen may have been resized away from its original aspect ratio.
/// Keep details at a uniform scale, anchored to the appropriate screen edge.
struct Shell {
    kind: DeviceKind,
    w: f32,
    h: f32,
    k: f32,
    radii: [f32; 4],
    side: f32,
    top: f32,
    bottom: f32,
}

impl Shell {
    fn new(device: DeviceFrame, [_, _, w, h]: [f32; 4]) -> Option<Self> {
        let k = device.scale(w.into(), h.into()) as f32;
        if k <= 0. || !k.is_finite() { return None; }
        let [side, top, bottom] = device.outsets(device.preset.width, device.preset.height).map(|v| v as f32);
        let r = device.corner_radius;
        let radii = match device.kind {
            Duo => [8., r, r, 8.],
            MacBookAir | MacBookPro => [r, r, 0., 0.],
            _ => [r; 4],
        };
        Some(Self { kind: device.kind, w: w / k, h: h / k, k, radii, side, top, bottom })
    }

    fn part(&self, x: f32, y: f32, w: f32, h: f32, r: f32) -> El {
        let k = self.k;
        el().absolute(x * k, y * k).size(w * k, h * k).radius(r * k).a11y_hidden().inert()
    }

    fn camera(&self, x: f32, y: f32, d: f32) -> El {
        self.part(x - d / 2., y - d / 2., d, d, d / 2.)
            .fill(ink("#050508")).border(0.7 * self.k, ink("#24252b"))
            .child(self.part(d * 0.26, d * 0.26, d * 0.48, d * 0.48, d * 0.24)
                .gradient(ink("#151527"), ink("#212938")))
            .child(self.part(d * 0.44, d * 0.32, d * 0.17, d * 0.17, d * 0.1).fill(ink("#485678")))
    }

    fn rim(&self, pad: f32, vertical: f32, bevel: f32) -> El {
        let rect = self.part(-pad, -vertical, self.w + 2. * pad, self.h + 2. * vertical, 0.);
        rect.corners(self.radii.map(|r| (r + bevel) * self.k)).continuous_corners()
    }

    fn mobile(&self, mut body: El) -> El {
        let (w, h, k) = (self.w, self.h, self.k);
        let lip = self.side - 4.;
        let vertical = match self.kind {
            HomeButton | Surface => self.top,
            _ => lip,
        };
        let buttons: &[(bool, f32, f32)] = match self.kind {
            Pixel | PixelFold => &[(true, 0.28, 72.), (true, 0.43, 110.)],
            Duo | DuoOpen => &[(true, 0.28, 92.)],
            IPad | IPadMini => &[(true, 0.05, 44.), (true, 0.095, 44.)],
            Surface | PixelTablet => &[],
            _ => &[(false, 0.19, 38.), (false, 0.28, 60.), (false, 0.38, 60.), (true, 0.30, 94.)],
        };
        for &(right, pos, len) in buttons {
            let x = if right { w + lip - 1. } else { -lip - 4. };
            body = body.child(self.part(x, h * pos, 5., len, 2.5)
                .gradient(ink("#c1c4cb"), ink("#555962")).border(0.7 * k, ink("#30333b")));
        }
        let bevel = match self.kind {
            HomeButton => 60.,
            Surface => 14.,
            _ => lip,
        };
        let metal = self.rim(lip, vertical, bevel).key("device-bezel")
            .linear_gradient(122_f32.to_radians(), [
                (0., ink("#676c78")), (0.12, ink("#eceef0")), (0.32, ink("#646976")),
                (0.61, ink("#30333e")), (0.87, ink("#9fa4af")), (1., ink("#555966")),
            ]).border(k, ink("#757983"));
        let edge = if matches!(self.kind, IPad | IPadMini | Surface | PixelTablet) { 4. } else { 6. };
        body = body.child(metal).child(self.rim(lip - edge, vertical - edge, bevel - edge)
            .fill(ink(if self.kind == PixelTablet { "#e5e2dc" } else { "#09090b" }))
            .border(1.3 * k, ink("#202125")));
        match self.kind {
            HomeButton => body
                .child(self.part(w / 2. - 30., h + 10., 60., 60., 30.).key("device-home")
                    .fill(ink("#101114")).border(2. * k, ink("#55575c")))
                .child(self.part(w / 2. - 30., -44., 60., 7., 4.).fill(ink("#232427")))
                .child(self.camera(w / 2. - 54., -41., 12.)),
            IPad => body.child(self.camera(w + lip / 2., h / 2., 11.)),
            IPadMini | PixelTablet | Surface => body.child(self.camera(w / 2., -vertical / 2., 11.)),
            Duo => body.child(self.part(-lip - 3., 0., 4., h, 2.)
                .linear_gradient(90_f32.to_radians(), [(0., ink("#383943")), (0.48, ink("#979ca6")), (1., ink("#26282c"))])),
            DuoOpen | PixelFold => {
                let x = w / 2.;
                for y in [-vertical, h] {
                    body = body.child(self.part(x - 4., y, 8., vertical, 2.)
                        .linear_gradient(90_f32.to_radians(), [(0., ink("#737985")), (0.45, ink("#08090b")), (1., ink("#505560"))]));
                }
                body
            }
            _ => body,
        }
    }

    /// The island, notch or camera is above the artwork. Foldable screens
    /// stay continuous across the hinge, including for hit testing.
    fn cutout(&self) -> Option<El> {
        let (w, k) = (self.w, self.k);
        let (width, height) = match self.kind {
            Island(width) => {
                let (d, h) = (f32::from(width), 32.);
                return Some(self.part((w - d) / 2., 12., d, h, h / 2.).key("device-island")
                    .fill(ink("#050506")).child(self.camera(d - h / 2., h / 2., 12.)));
            }
            Pixel => return Some(self.camera(w / 2., 32., 27.).key("device-camera")),
            PixelFold => return Some(self.camera(26., 24., 21.).key("device-camera")),
            Duo => return Some(self.camera(w - 48., 48., 36.).key("device-camera")),
            DuoOpen => return Some(self.camera(w * 0.702, 48., 32.).key("device-camera")),
            Notch => (160., 32.),
            MacBookAir | MacBookPro => (154., 30.),
            _ => return None,
        };
        let phone = self.kind == Notch;
        let r = if phone { 20. } else { 8. } * k;
        Some(self.part((w - width) / 2., -1., width, height + 1., 0.)
            .key("device-notch").corners([0., 0., r, r]).fill(ink("#080809"))
            .child(self.camera(if phone { 30. } else { width / 2. }, height * 0.45, 10.)))
    }

    fn laptop(&self, body: El) -> El {
        let (w, h, k, lip) = (self.w, self.h, self.k, self.top);
        let air = self.kind == MacBookAir;
        let base = if air { 38. } else { 56. };
        let depth = self.bottom - base - 7.;
        let shell = self.part(-lip, -lip, w + 2. * lip, h + lip + base + 2., 0.)
            .key("device-bezel").corners([38. * k, 38. * k, 8. * k, 8. * k])
            .fill(ink("#080809")).border(4. * k, ink("#72757b"));
        let metal = if air { ("#ebedf0", "#969ba3", "#5a5c62") } else { ("#86868d", "#515157", "#2a2a2f") };
        let mut body = body.child(shell)
            .child(self.part(-lip + 5., h + 12., w + lip * 2. - 10., base - 12., 0.)
                .gradient(ink("#1a1b1f"), ink("#080809")));
        for x in [0., w - 105.] {
            body = body.child(self.part(x, h + self.bottom - 12., 105., 12., 6.).fill(ink("#404044")));
        }
        body.child(self.part(-self.side, h + base, w + 2. * self.side, depth, 0.)
            .key("device-base").corners([2. * k, 2. * k, depth * 0.55 * k, depth * 0.55 * k])
            .linear_gradient(180_f32.to_radians(), [(0., ink(metal.0)), (0.08, ink(metal.1)), (0.65, ink(metal.1)),
                (0.92, ink(metal.2)), (1., ink(metal.1))]))
            .child(self.part(w * 0.405, h + base, w * 0.19, depth * 0.37, 0.)
                .corners([0., 0., 18. * k, 18. * k]).gradient(ink(metal.2), ink(metal.0)))
    }

    fn display(&self, body: El) -> El {
        let (w, h, k, lip) = (self.w, self.h, self.k, self.side);
        let imac = self.kind == IMac;
        let chin = if imac { 238. } else { 0. };
        let foot = w / 4.;
        let y = h + lip + chin;
        let leg = self.bottom - lip - chin;
        let (shade, light, edge) = if imac { ("#859bb9", "#c2d5ee", "#a9bedb") } else { ("#83858a", "#dedee0", "#b8b9bb") };
        body.child(self.part((w - foot) / 2., y - 2., foot, leg + 2., 3.).key("device-stand")
            .linear_gradient(180_f32.to_radians(), [(0., ink(shade)), (0.5, ink(light)), (0.82, ink(edge)),
                (0.87, ink(shade)), (0.92, ink(light)), (1., ink(shade))]))
            .child(self.part(-lip, -lip, w + lip * 2., h + lip * 2. + chin, lip * 0.6)
                .key("device-bezel").continuous_corners()
                .fill(ink(if imac { "#edeef1" } else { "#101013" })).border(2. * k, ink("#7f838b")))
            .children(imac.then(|| self.part(-lip, h + lip, w + 2. * lip, chin, 0.)
                .corners([0., 0., 35. * k, 35. * k]).gradient(ink(edge), ink(light))))
            .child(self.camera(w / 2., -lip / 2., lip * 0.35))
    }

    fn watch(&self, body: El) -> El {
        let (w, h, k) = (self.w, self.h, self.k);
        let ultra = self.kind == Ultra;
        let lip = self.side - if ultra { 22. } else { 14. };
        let strap = w * 0.90;
        let band = if ultra { ("#b74317", "#fc7731") } else { ("#32363c", "#555a65") };
        let mut body = body.child(self.part((w - strap) / 2., -self.top, strap, h + self.top + self.bottom, 24.)
            .key("device-band").continuous_corners()
            .linear_gradient(90_f32.to_radians(), [(0., ink(band.0)), (0.18, ink(band.1)), (0.82, ink(band.1)), (1., ink(band.0))]));
        let (light, mid, dark) = if ultra { ("#efe1cb", "#b8ad9f", "#6d665c") } else { ("#abaeb5", "#56585e", "#292b30") };
        if ultra {
            // The Ultra's corrugated sport band is visible above and below the case.
            for i in 0..4 {
                let gap = 10. + i as f32 * 13.;
                for y in [-self.top + gap, h + self.bottom - gap - 10.] {
                    body = body.child(self.part((w - strap) / 2. + 4., y, strap - 8., 10., 5.)
                        .gradient(ink("#ff924e"), ink("#e45d1c")));
                }
            }
            body = body.child(self.part(-lip - 5., h * 0.35, 10., 72., 4.).fill(ink("#fa6b23")))
                .child(self.part(w + lip - 10., h * 0.10, 23., h * 0.8, 10.).gradient(ink(light), ink(mid)));
        }
        let crown = self.side - lip;
        let mut dial = self.part(w + lip - 3., h * 0.20, crown + 3., 48., 5.)
            .key("device-crown").gradient(ink(light), ink(dark)).border(k, ink(dark));
        for n in 1..12 {
            dial = dial.child(self.part(1., n as f32 * 4., crown, 1.25, 0.5).fill(ink(dark).alpha(0.8)));
        }
        if ultra {
            dial = dial.child(self.part(crown - 2., 1., 3., 46., 1.).fill(ink("#ff762c")));
        }
        body.child(dial)
            .child(self.part(w + lip - 4., h * 0.56, if ultra { 20. } else { 8. }, 68., 5.).gradient(ink(light), ink(dark)))
            .child(self.rim(lip, lip, lip).key("device-bezel")
                .linear_gradient(135_f32.to_radians(), [(0., ink(light)), (0.2, ink(mid)), (0.48, ink(dark)), (0.8, ink(mid)), (1., ink(light))])
                .border(k, ink(mid)))
            .child(self.rim(10., 10., 10.).fill(ink("#08090b")).border(1.5 * k, ink(dark)))
    }

    fn wrap(&self, device: DeviceFrame, [x, y, w, h]: [f32; 4], clips: bool, content: El, overlay: Option<El>, guide: Option<Color>) -> El {
        let k = self.k;
        let body = el().absolute(x, y).size(w, h);
        let body = match device.kind {
            MacBookAir | MacBookPro => self.laptop(body),
            IMac | StudioDisplay | Monitor => self.display(body),
            Watch | Ultra => self.watch(body),
            _ => self.mobile(body),
        };
        let content = content.absolute(0., 0.);
        let screen = if clips {
            el().key("device-screen-mask").absolute(0., 0.).size(w, h)
                .continuous_corners().clip_corners(self.radii.map(|r| r * k)).child(content)
        } else {
            content
        };
        let mut preview = body.child(screen).children(overlay).children(self.cutout());
        if let Some(ink) = guide && (device.safe_top > 0. || device.safe_bottom > 0.) {
            let side = 18. * k;
            let (top, bottom) = (device.safe_top * k, device.safe_bottom * k);
            preview = preview.child(el().key("device-safe-area").absolute(side, top)
                .size(w - 2. * side, h - top - bottom)
                .border_sides([k, 0., if bottom > 0. { k } else { 0. }, 0.], ink.alpha(0.6))
                .border_dash(5. * k, 4. * k).a11y_hidden().inert());
        }
        preview
    }
}
