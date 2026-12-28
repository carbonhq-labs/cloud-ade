//! Tessellate constructor parameters once per Play session. Coordinates follow
//! Three.js r180 (see the three.js MIT notice in design-kits/LICENSE-bundled.txt).

use glam::{Vec3, vec3};
use design_model::three::Geometry::{self, *};
use std::f32::consts::TAU;

#[derive(Default)]
pub(super) struct Shape {
    pub vertices: Vec<(Vec3, Vec3)>,
    pub triangles: Vec<[usize; 3]>,
}

impl Shape {
    fn triangle(&mut self, a: usize, b: usize, c: usize) {
        let (p, n) = self.vertices[a];
        let cross = (self.vertices[b].0 - p).cross(self.vertices[c].0 - p);
        self.triangles.push(if n.dot(cross) < 0. { [a, c, b] } else { [a, b, c] });
    }

    fn grid(&mut self, cols: u16, rows: u16, sample: impl Fn(f32, f32) -> (Vec3, Vec3)) {
        let stride = usize::from(cols) + 1;
        for y in 0..=rows {
            for x in 0..=cols {
                let i = self.vertices.len();
                self.vertices.push(sample(x as f32 / cols as f32, y as f32 / rows as f32));
                if x > 0 && y > 0 {
                    self.triangle(i - stride - 1, i - stride, i - 1);
                    self.triangle(i - 1, i - stride, i);
                }
            }
        }
    }

    pub fn new(geometry: Geometry) -> Self {
        let mut s = Self::default();
        let (x, y, z) = (Vec3::X, Vec3::Y, Vec3::Z);
        match geometry {
            BoxGeometry(w, h, d, nx, ny, nz) => {
                for sign in [-1., 1.] {
                    for (n, a, b, u, v, depth) in
                        [(x, y * h, z * d, ny, nz, w), (y, z * d, x * w, nz, nx, h), (z, x * w, y * h, nx, ny, d)]
                    {
                        s.grid(u, v, |i, j| (n * (sign * depth * 0.5) + a * (i - 0.5) + b * (j - 0.5), n * sign));
                    }
                }
            }
            PlaneGeometry(w, h, u, v) => s.grid(u, v, |i, j| (vec3(w * (i - 0.5), h * (j - 0.5), 0.), z)),
            SphereGeometry(r, u, v, a, da, b, db) => s.grid(u, v, |i, j| {
                let (sa, ca) = (a + i * da).sin_cos();
                let (sb, cb) = (b + j * db).sin_cos();
                let n = vec3(-ca * sb, cb, sa * sb);
                (n * r, n)
            }),
            CylinderGeometry(t, b, h, u, v, open, a, da) => {
                let radial = |i: f32| {
                    let (sn, cs) = (a + i * da).sin_cos();
                    vec3(sn, 0., cs)
                };
                s.grid(u, v, |i, j| {
                    let n = radial(i);
                    (n * (b + (t - b) * j) + y * ((j - 0.5) * h), (n * h + y * (b - t)).normalize_or_zero())
                });
                if !open {
                    for (r, sign) in [(t, 1.), (b, -1.)] {
                        if r == 0. {
                            continue;
                        }
                        let center = s.vertices.len();
                        let p = y * (sign * h * 0.5);
                        s.vertices.push((p, y * sign));
                        for i in 0..=u {
                            let end = s.vertices.len();
                            s.vertices.push((p + radial(i as f32 / u as f32) * r, y * sign));
                            if i > 0 {
                                s.triangle(center, end - 1, end);
                            }
                        }
                    }
                }
            }
            TorusGeometry(r, t, v, u, arc) => s.grid(u, v, |i, j| {
                let (sn, cs) = (i * arc).sin_cos();
                let (a, b) = (j * TAU).sin_cos();
                let dir = vec3(cs, sn, 0.);
                let n = dir * b + z * a;
                (dir * r + n * t, n)
            }),
            TorusKnotGeometry(r, t, u, v, p, q) => {
                let path = |a: f32| {
                    let (sn, cs) = a.sin_cos();
                    let (b, c) = (a * q as f32 / p as f32).sin_cos();
                    vec3(cs * (2. + c), sn * (2. + c), b) * (r * 0.5)
                };
                s.grid(u, v, |i, j| {
                    let a = i * p as f32 * TAU;
                    let center = path(a);
                    let tangent = path(a + 0.01) - center;
                    let binormal = tangent.cross(center).normalize_or_zero();
                    let normal = binormal.cross(tangent).normalize_or_zero();
                    let (sn, cs) = (j * TAU).sin_cos();
                    let n = binormal * sn - normal * cs;
                    (center + n * t, n)
                });
            }
            TetrahedronGeometry(r, d) => s.poly(r, d, &[x + y + z, -x - y + z, -x + y - z, x - y - z]),
            OctahedronGeometry(r, d) => s.poly(r, d, &[x, -x, y, -y, z, -z]),
            IcosahedronGeometry(r, d) => {
                let f = (1. + 5f32.sqrt()) / 2.;
                let mut points = Vec::new();
                for a in [-1., 1.] {
                    for b in [-f, f] {
                        points.extend([x * a + y * b, y * a + z * b, z * a + x * b]);
                    }
                }
                s.poly(r, d, &points);
            }
        }
        s
    }

    fn poly(&mut self, radius: f32, detail: u16, points: &[Vec3]) {
        // Regular triangular faces connect triples of nearest neighbours.
        let edge = points[1..].iter().map(|p| p.distance(points[0])).fold(f32::INFINITY, f32::min) + 0.001;
        let steps = usize::from(detail) + 1;
        for (i, &a) in points.iter().enumerate() {
            for (j, &b) in points.iter().enumerate().skip(i + 1) {
                if a.distance(b) > edge {
                    continue;
                }
                for &c in &points[j + 1..] {
                    if a.distance(c) > edge || b.distance(c) > edge {
                        continue;
                    }
                    let face = (a + b + c).normalize();
                    let mut last = 0;
                    for row in 0..=steps {
                        let start = self.vertices.len();
                        for col in 0..=row {
                            let n = (a * ((steps - row) as f32) + b * ((row - col) as f32) + c * (col as f32)).normalize();
                            self.vertices.push((n * radius, if detail == 0 { face } else { n }));
                            if col > 0 {
                                self.triangle(last + col - 1, start + col - 1, start + col);
                                if col < row {
                                    self.triangle(last + col - 1, last + col, start + col);
                                }
                            }
                        }
                        last = start;
                    }
                }
            }
        }
    }
}
