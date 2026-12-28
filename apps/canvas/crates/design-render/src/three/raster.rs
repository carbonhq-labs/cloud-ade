//! A depth buffer local to the layer. Scan conversion interpolates reciprocal
//! depth and prelit vertex colours across horizontal spans, with no GPU readback.

use glam::{Vec3, Vec4, vec3};
use design_model::three::Camera;

#[derive(Clone, Copy, Default)]
pub(super) struct Vertex {
    pub p: Vec3,
    pub color: Vec3,
}

impl Vertex {
    fn lerp(self, other: Self, t: f32) -> Self {
        Self { p: self.p.lerp(other.p, t), color: self.color.lerp(other.color, t) }
    }
}

pub(super) struct Target<'a> {
    width: usize,
    height: usize,
    focal: f32,
    near: f32,
    far: f32,
    depth: &'a mut Vec<f32>,
    pub rgba: Vec<u8>,
    budget: usize,
}

impl<'a> Target<'a> {
    pub fn new(
        depth: &'a mut Vec<f32>,
        mut rgba: Vec<u8>,
        [w, h]: [u32; 2],
        camera: &Camera,
        zoom: f32,
        background: Option<u32>,
        budget: usize,
    ) -> Self {
        let n = (w * h) as usize;
        depth.resize(n, 0.);
        depth.fill(0.);
        if let Some(rgb) = background {
            let color = ((rgb << 8) | 255).to_be_bytes();
            rgba.resize(n * 4, 0);
            for pixel in rgba.chunks_exact_mut(4) {
                pixel.copy_from_slice(&color);
            }
        } else if rgba.len() == n * 4 {
            rgba.fill(0);
        } else {
            rgba = vec![0; n * 4];
        }
        Self {
            width: w as usize,
            height: h as usize,
            focal: h as f32 * zoom * 0.5 / (camera.fov.to_radians() * 0.5).tan(),
            near: camera.near,
            far: camera.far,
            depth,
            rgba,
            budget,
        }
    }

    pub fn exhausted(&self) -> bool {
        self.budget == 0
    }

    pub fn triangle(&mut self, mut tri: [Vertex; 3], wire: bool) {
        if self.budget == 0 {
            return;
        }
        // Split a triangle crossing the near plane before the perspective divide.
        if tri.iter().any(|v| -v.p.z < self.near) {
            let mut poly = [Vertex::default(); 4];
            let mut n = 0;
            let mut a = tri[2];
            for b in tri {
                let inside = |v: Vertex| -v.p.z >= self.near;
                if inside(a) != inside(b) {
                    let mut v = a.lerp(b, (-self.near - a.p.z) / (b.p.z - a.p.z));
                    v.p.z = -self.near;
                    poly[n] = v;
                    n += 1;
                }
                if inside(b) {
                    poly[n] = b;
                    n += 1;
                }
                a = b;
            }
            if n < 3 {
                return;
            }
            if n == 4 {
                self.triangle([poly[0], poly[2], poly[3]], wire);
            }
            tri.copy_from_slice(&poly[..3]);
        }
        let [mut a, mut b, mut c] = tri.map(|v| {
            let z = -v.p.z.recip();
            Vertex {
                p: vec3(self.width as f32 * 0.5 + v.p.x * self.focal * z, self.height as f32 * 0.5 - v.p.y * self.focal * z, z),
                color: v.color,
            }
        });
        if !a.p.is_finite() || !b.p.is_finite() || !c.p.is_finite() {
            return;
        }
        if wire {
            for (p, q) in [(a, b), (b, c), (c, a)] {
                self.line(p, q);
            }
            return;
        }
        if a.p.y > b.p.y {
            std::mem::swap(&mut a, &mut b);
        }
        if b.p.y > c.p.y {
            std::mem::swap(&mut b, &mut c);
        }
        if a.p.y > b.p.y {
            std::mem::swap(&mut a, &mut b);
        }
        let row = |v: Vertex| ((v.p.y - 0.5).ceil() as usize).min(self.height);
        for y in row(a)..row(c) {
            if self.budget == 0 {
                break;
            }
            let at = y as f32 + 0.5;
            let edge = |p: Vertex, q: Vertex| p.lerp(q, (at - p.p.y) / (q.p.y - p.p.y));
            let mut l = edge(a, c);
            let mut r = if at < b.p.y { edge(a, b) } else { edge(b, c) };
            if l.p.x > r.p.x {
                std::mem::swap(&mut l, &mut r);
            }
            let col = |v: Vertex| ((v.p.x - 0.5).ceil() as usize).min(self.width);
            let (start, end) = (col(l), col(r));
            self.budget = self.budget.saturating_sub(1 + end.saturating_sub(start));
            if start >= end {
                continue;
            }
            let value = |v: Vertex| v.color.extend(v.p.z);
            let step = (value(r) - value(l)) / (r.p.x - l.p.x);
            let mut v = value(l) + step * (start as f32 + 0.5 - l.p.x);
            for i in y * self.width + start..y * self.width + end {
                self.pixel(i, v);
                v += step;
            }
        }
    }

    #[inline]
    fn pixel(&mut self, i: usize, v: Vec4) {
        if v.w > self.depth[i] && v.w >= self.far.recip() {
            self.depth[i] = v.w;
            self.rgba[i * 4..i * 4 + 4].copy_from_slice(&[v.x as u8, v.y as u8, v.z as u8, 255]);
        }
    }

    fn line(&mut self, a: Vertex, b: Vertex) {
        // Clip the parameter interval first. Depth and colour use the same
        // endpoints as the screen coordinates, even on very long edges.
        let (mut enter, mut exit) = (0.0_f32, 1.0_f32);
        for (start, end, limit) in [(a.p.x, b.p.x, self.width), (a.p.y, b.p.y, self.height)] {
            if start == end {
                if start < 0. || start >= limit as f32 {
                    return;
                }
                continue;
            }
            let t0 = -start / (end - start);
            let t1 = (limit as f32 - start) / (end - start);
            enter = enter.max(t0.min(t1));
            exit = exit.min(t0.max(t1));
            if enter > exit {
                return;
            }
        }
        let (a, b) = (a.lerp(b, enter), a.lerp(b, exit));
        let len = (b.p - a.p).truncate().abs().max_element().ceil() as usize;
        let steps = len.clamp(1, self.width.max(self.height));
        self.budget = self.budget.saturating_sub(steps);
        if self.exhausted() {
            return;
        }
        for i in 0..steps {
            let v = a.lerp(b, (i as f32 + 0.5) / steps as f32);
            let x = v.p.x as usize;
            let y = v.p.y as usize;
            if v.p.x >= 0. && v.p.y >= 0. && x < self.width && y < self.height {
                self.pixel(y * self.width + x, v.color.extend(v.p.z));
            }
        }
    }
}
