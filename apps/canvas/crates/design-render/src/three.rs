//! Cached Three.js stills and the native Play renderer. The same renderer runs
//! on a CPU-only desktop, in captures, and in the paired WebAssembly editor.

mod raster;
mod shape;

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use glam::{EulerRot, Mat3, Mat4, Quat, Vec3, vec3};
use rune::Pixels;
use design_model::three::{LightKind, Material, Scene, Transform};

use raster::{Target, Vertex};
use shape::Shape;

#[derive(Clone, Copy, PartialEq)]
pub struct View {
    pub yaw: f32,
    pub pitch: f32,
    pub zoom: f32,
    pub seconds: f32,
}

impl Default for View {
    fn default() -> Self {
        Self { yaw: 0., pitch: 0., zoom: 1., seconds: 0. }
    }
}

fn linear(rgb: u32) -> Vec3 {
    let c = |n: u32| {
        let v = (n & 255) as f32 / 255.;
        if v < 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    vec3(c(rgb >> 16), c(rgb >> 8), c(rgb))
}

fn srgb(rgb: Vec3) -> Vec3 {
    let c = |v: f32| {
        let v = v.clamp(0., 1.);
        let s = if v <= 0.0031308 { 12.92 * v } else { 1.055 * v.powf(1. / 2.4) - 0.055 };
        s * 255. + 0.5
    };
    vec3(c(rgb.x), c(rgb.y), c(rgb.z))
}

/// The projection, depth and vertex storage survive pointer movements. Nothing
/// in this buffer references the document, transaction log or JavaScript VM.
pub struct Renderer {
    scene: Scene,
    shapes: Vec<Option<Shape>>,
    world: Vec<Mat4>,
    vertices: Vec<Vertex>,
    depth: Vec<f32>,
    spare: Vec<u8>,
}

impl Renderer {
    pub fn new(scene: Scene) -> Self {
        Self { scene, shapes: Vec::new(), world: Vec::new(), vertices: Vec::new(), depth: Vec::new(), spare: Vec::new() }
    }

    /// Reclaim the previous frame when the compositor has finished with it.
    /// The initial canvas still may be larger than the live resolution.
    pub fn present(&mut self, size: [u32; 2], view: View, pixels: &Pixels) {
        let (size, rgba) = self.rasterize(size, view);
        let previous = pixels.replace(size[0], size[1], rgba);
        if previous.len() == (size[0] * size[1] * 4) as usize {
            self.spare = previous;
        }
    }

    pub fn render(&mut self, size: [u32; 2], view: View) -> Pixels {
        let ([w, h], mut rgba) = self.rasterize(size, view);
        // A retry can reuse a larger opaque background buffer. Release its
        // spare capacity before the still enters a cache or a display list.
        if [w, h] != size {
            rgba.shrink_to_fit();
        }
        Pixels::from_rgba(w, h, rgba)
    }

    // Never publish partial geometry. Halving both axes quarters the pixel
    // work while the allowance halves, bounding total work across retries.
    fn rasterize(&mut self, mut size: [u32; 2], view: View) -> ([u32; 2], Vec<u8>) {
        let mut budget = (size[0] as usize * size[1] as usize * 16).clamp(500_000, 12_000_000);
        loop {
            // At one pixel the triangle limit alone bounds work: at most two
            // clipped triangles and three wire samples each per source face.
            if size == [1, 1] {
                budget = usize::MAX;
            }
            if let Some(rgba) = self.try_render(size, view, budget) {
                return (size, rgba);
            }
            size = size.map(|side| side.div_ceil(2).max(1));
            budget = (budget / 2).max(500_000);
        }
    }

    fn try_render(&mut self, size: [u32; 2], view: View, budget: usize) -> Option<Vec<u8>> {
        if self.shapes.is_empty() {
            self.shapes.extend(self.scene.objects.iter().map(|o| o.mesh.as_ref().map(|m| Shape::new(m.geometry))));
        }
        let camera = &self.scene.camera;
        let orbit = Quat::from_euler(EulerRot::YXZ, view.yaw, view.pitch, 0.);
        let eye = orbit * Vec3::from(camera.position);
        let to_eye = (orbit * Quat::from_array(camera.rotation)).conjugate();
        let mut target =
            Target::new(&mut self.depth, std::mem::take(&mut self.spare), size, camera, view.zoom, self.scene.background, budget);
        let lights: Vec<_> = self
            .scene
            .lights
            .iter()
            .map(|l| {
                let pos = Vec3::from(l.position);
                let dir = if matches!(l.kind, LightKind::DirectionalLight) { pos.normalize_or_zero() } else { pos };
                (l, dir, linear(l.color) * l.intensity)
            })
            .collect();
        let matrix = |t: Transform| {
            let [x, y, z] = t.spin.map(|r| r * view.seconds);
            let rotation = Quat::from_array(t.rotation) * Quat::from_euler(EulerRot::XYZ, x, y, z);
            Mat4::from_scale_rotation_translation(t.scale.into(), rotation, t.position.into())
        };
        let root = self.scene.root.map(matrix);
        self.world.clear();
        for (object, shape) in self.scene.objects.iter().zip(&self.shapes) {
            let local = matrix(object.transform());
            let world = object.parent.map(|p| self.world[p]).or(root).map_or(local, |parent| parent * local);
            self.world.push(world);
            let (Some(mesh), Some(shape)) = (&object.mesh, shape) else { continue };
            let det = world.determinant();
            if !det.is_finite() || det == 0. {
                continue;
            }
            let normals = Mat3::from_mat4(world).inverse().transpose();
            let base = linear(mesh.color);
            let solid = srgb(base);
            let albedo = base * (1. - mesh.metalness);
            let specular = Vec3::splat(0.04).lerp(base, mesh.metalness);
            let power = (2. / mesh.roughness.max(0.05).powi(4) - 2.).clamp(1., 512.);
            // Standard materials use a vertex-lit approximation of the diffuse
            // and specular lobes. Normal and Basic need no lights.
            let shade = |p: Vec3, n: Vec3| {
                if mesh.material == Material::MeshBasicMaterial {
                    return solid;
                }
                if mesh.material == Material::MeshNormalMaterial {
                    return ((to_eye * n) * 0.5 + 0.5) * 255. + 0.5;
                }
                let mut color = Vec3::from(mesh.emissive);
                let eye_dir = (eye - p).normalize_or_zero();
                for &(l, pos, mut radiance) in &lights {
                    let dir = match l.kind {
                        LightKind::AmbientLight => {
                            color += radiance * albedo / std::f32::consts::PI;
                            continue;
                        }
                        LightKind::DirectionalLight => pos,
                        LightKind::PointLight => {
                            let d = p.distance(pos);
                            if l.distance > 0. {
                                radiance *= (1. - (d / l.distance).powi(4)).max(0.).powi(2);
                            }
                            radiance /= d.powf(l.decay).max(0.01);
                            (pos - p).normalize_or_zero()
                        }
                    };
                    let incidence = n.dot(dir).max(0.);
                    let half = (dir + eye_dir).normalize_or_zero();
                    let shine = n.dot(half).max(0.).powf(power) * (power + 2.) / 8.;
                    color += radiance * incidence * (albedo + specular * shine) / std::f32::consts::PI;
                }
                srgb(color)
            };
            self.vertices.clear();
            self.vertices.extend(shape.vertices.iter().map(|&(p, n)| {
                let p = world.transform_point3(p);
                let mut n = (normals * n).normalize_or_zero();
                if mesh.double && n.dot(eye - p) < 0. {
                    n = -n;
                }
                Vertex { p: to_eye * (p - eye), color: if mesh.flat { Vec3::ZERO } else { shade(p, n) } }
            }));
            for &[a, b, c] in &shape.triangles {
                let mut tri = [self.vertices[a], self.vertices[b], self.vertices[c]];
                let [a, b, c] = tri.map(|v| v.p);
                let mut normal = (b - a).cross(c - a) * det.signum();
                if normal.dot(a) >= 0. {
                    if !mesh.double && !mesh.wireframe {
                        continue;
                    }
                    normal = -normal;
                }
                if mesh.flat {
                    let back = to_eye.conjugate();
                    let color = shade(eye + back * ((a + b + c) / 3.), back * normal.normalize_or_zero());
                    for v in &mut tri {
                        v.color = color;
                    }
                }
                target.triangle(tri, mesh.wireframe);
                if target.exhausted() {
                    self.spare = target.rgba;
                    return None;
                }
            }
        }
        Some(target.rgba)
    }
}

pub fn resolution(width: f32, height: f32, scale: f32, budget: f32) -> [u32; 2] {
    let scale = scale.min((budget / (width * height)).sqrt()).min(2048. / width.max(height));
    [width, height].map(|v| ((v * scale).round() as u32).clamp(1, 2048))
}

#[derive(Default)]
pub(crate) struct Stills(Mutex<VecDeque<(String, [u32; 2], Pixels)>>);

pub(crate) fn still_size(w: f32, h: f32, scale: f32) -> [u32; 2] {
    resolution(w, h, scale, 1_600_000.)
}

pub(crate) const CAPTURE_LIMIT: &str = "three-capture-budget";

/// One capture can hold every frame it draws past LRU eviction. Admit work
/// before parsing or allocating, with the same limits on warm and cold draws.
#[derive(Default)]
pub(crate) struct StillBudget {
    layers: RefCell<HashMap<String, Result<Pixels, &'static str>>>,
    pixels: Cell<u32>,
}

impl StillBudget {
    pub fn get(&self, images: &crate::Images, id: &str, data: &str, size: [u32; 2]) -> Result<Pixels, &'static str> {
        // A blend can repaint earlier siblings. Reuse their exact frames even
        // after LRU eviction and remember failed parses of legacy layers too.
        let mut layers = self.layers.borrow_mut();
        if let Some(frame) = layers.get(id) {
            return frame.clone();
        }
        if layers.len() >= 16 || self.pixels.get() + size[0] * size[1] > 8_000_000 {
            return Err(CAPTURE_LIMIT);
        }
        let frame = images.three.get_or_init(Default::default).get(data, size);
        if let Ok(pixels) = &frame {
            let (w, h) = pixels.size();
            self.pixels.set(self.pixels.get() + w * h);
        }
        layers.insert(id.to_owned(), frame.clone());
        frame
    }
}

impl crate::Images {
    /// Start Play with a private copy of the last canvas image. Its live pixels
    /// can change without altering stills used in the editor or another layer.
    pub fn three_poster(&self, data: &str) -> Option<Pixels> {
        let pixels = self.three.get()?.0.lock().ok()?.iter().find(|(s, _, _)| s == data)?.2.clone();
        let (w, h) = pixels.size();
        Some(Pixels::from_rgba(w, h, pixels.rgba()))
    }
}

impl Stills {
    pub fn clear(&self) {
        if let Ok(mut cache) = self.0.lock() {
            cache.clear();
        }
    }

    /// Return a source-free reason. Validation errors can quote private scene data.
    pub fn get(&self, data: &str, size: [u32; 2]) -> Result<Pixels, &'static str> {
        {
            let mut cache = self.0.lock().map_err(|_| "unavailable")?;
            if let Some(i) = cache.iter().position(|(s, d, _)| *d == size && s == data) {
                let entry = cache.remove(i).ok_or("unavailable")?;
                let pixels = entry.2.clone();
                cache.push_front(entry);
                return Ok(pixels);
            }
        }
        let mut renderer = Renderer::new(Scene::parse(data).map_err(|_| "invalid-three-scene")?);
        let pixels = renderer.render(size, View::default());
        let mut cache = self.0.lock().map_err(|_| "unavailable")?;
        cache.push_front((data.to_owned(), size, pixels.clone()));
        let mut total = 0;
        cache.truncate(16);
        cache.retain(|(_, _, frame)| {
            let (w, h) = frame.size();
            total += w * h;
            total <= 4_000_000
        });
        Ok(pixels)
    }
}
