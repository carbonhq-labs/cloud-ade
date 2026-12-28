//! A Three.js builder is an import format. The layer contains only this bounded,
//! non-executable graph, including geometry constructor arguments in Three.js order.
//! Validate on every read, including documents edited outside the importer.

mod export;

use serde::{Deserialize, Serialize};

pub const ATTRIBUTE: &str = "data-design-three";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scene {
    pub camera: Camera,
    pub background: Option<u32>,
    pub lights: Vec<Light>,
    /// Parent of the authored objects only. Lights are already in world space.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<Transform>,
    pub objects: Vec<Object>,
}

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Transform {
    pub position: [f32; 3],
    pub rotation: [f32; 4],
    pub scale: [f32; 3],
    pub spin: [f32; 3],
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Camera {
    pub position: [f32; 3],
    pub rotation: [f32; 4],
    pub fov: f32,
    pub near: f32,
    pub far: f32,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Object {
    pub parent: Option<usize>,
    pub position: [f32; 3],
    pub rotation: [f32; 4],
    pub scale: [f32; 3],
    pub spin: [f32; 3],
    pub mesh: Option<Mesh>,
}

impl Object {
    pub fn transform(&self) -> Transform {
        Transform { position: self.position, rotation: self.rotation, scale: self.scale, spin: self.spin }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Light {
    #[serde(rename = "type")]
    pub kind: LightKind,
    pub position: [f32; 3],
    pub color: u32,
    pub intensity: f32,
    pub distance: f32,
    pub decay: f32,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub enum LightKind {
    AmbientLight,
    DirectionalLight,
    PointLight,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mesh {
    pub geometry: Geometry,
    pub material: Material,
    pub color: u32,
    pub emissive: [f32; 3],
    pub roughness: f32,
    pub metalness: f32,
    pub flat: bool,
    pub wireframe: bool,
    pub double: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub enum Material {
    MeshStandardMaterial,
    MeshBasicMaterial,
    MeshNormalMaterial,
}

#[derive(Serialize, Deserialize, Clone, Copy)]
pub enum Geometry {
    BoxGeometry(f32, f32, f32, u16, u16, u16),
    PlaneGeometry(f32, f32, u16, u16),
    SphereGeometry(f32, u16, u16, f32, f32, f32, f32),
    CylinderGeometry(f32, f32, f32, u16, u16, bool, f32, f32),
    TorusGeometry(f32, f32, u16, u16, f32),
    TorusKnotGeometry(f32, f32, u16, u16, u16, u16),
    IcosahedronGeometry(f32, u16),
    OctahedronGeometry(f32, u16),
    TetrahedronGeometry(f32, u16),
}

impl Geometry {
    fn triangles(self) -> Result<u64, String> {
        use Geometry::*;
        let area = |x: u16, y: u16| u64::from(x) * u64::from(y);
        let valid = |v: f32| v > 0. && v <= 1e5;
        let angle = |v: f32| v.is_finite() && v.abs() < 1e4;
        let count = match self {
            BoxGeometry(w, h, d, x, y, z) if [w, h, d].into_iter().all(valid) && x.min(y).min(z) > 0 => {
                4 * (area(x, y) + area(x, z) + area(y, z))
            }
            PlaneGeometry(w, h, x, y) if valid(w) && valid(h) && x.min(y) > 0 => 2 * area(x, y),
            SphereGeometry(r, x, y, a, b, c, d) if valid(r) && x >= 3 && y >= 2 && [a, b, c, d].into_iter().all(angle) => {
                2 * area(x, y)
            }
            CylinderGeometry(t, b, h, x, y, _, a, l)
                if valid(h) && valid(t.max(b)) && t.min(b) >= 0. && x >= 3 && y > 0 && angle(a) && angle(l) =>
            {
                2 * (area(x, y) + u64::from(x))
            }
            TorusGeometry(r, t, x, y, a) if valid(r) && valid(t) && x.min(y) >= 3 && angle(a) => 2 * area(x, y),
            TorusKnotGeometry(r, t, x, y, p, q) if valid(r) && valid(t) && x.min(y) >= 3 && p.min(q) > 0 => 2 * area(x, y),
            IcosahedronGeometry(r, d) if valid(r) => 20 * (u64::from(d) + 1).pow(2),
            OctahedronGeometry(r, d) if valid(r) => 8 * (u64::from(d) + 1).pow(2),
            TetrahedronGeometry(r, d) if valid(r) => 4 * (u64::from(d) + 1).pow(2),
            _ => return Err("Check positive dimensions and segment counts on the Three.js geometry.".into()),
        };
        Ok(count)
    }
}

impl Scene {
    pub fn animated(&self) -> bool {
        self.root.is_some_and(|t| t.spin != [0.; 3]) || self.objects.iter().any(|o| o.spin != [0.; 3])
    }

    pub fn parse(data: &str) -> Result<Self, String> {
        if data.len() > 256 * 1024 {
            return Err("Use a smaller Three.js scene.".into());
        }
        let scene: Self =
            serde_json::from_str(data).map_err(|e| format!("Check the Three.js scene and its constructor arguments ({e})."))?;
        let xyz = |v: [f32; 3]| v.into_iter().all(|n| n.abs() <= 1e6);
        let unit = |q: [f32; 4]| (q.iter().map(|n| n * n).sum::<f32>() - 1.).abs() < 0.001;
        let c = &scene.camera;
        if !(xyz(c.position) && unit(c.rotation) && (1.0..179.).contains(&c.fov) && c.near > 0. && c.far > c.near && c.far <= 1e9)
        {
            return Err("Use a perspective camera with a valid field of view and clipping planes.".into());
        }
        if scene.lights.len() > 8
            || scene.lights.iter().any(|l| {
                !xyz(l.position)
                    || l.color > 0xffffff
                    || ![l.intensity, l.distance, l.decay].into_iter().all(|v| (0.0..=1e6).contains(&v))
            })
        {
            return Err("Use up to eight lights with non-negative intensity, distance and decay.".into());
        }
        if scene.objects.len() > 256 || scene.background.is_some_and(|v| v > 0xffffff) {
            return Err("Use up to 256 objects and an RGB background.".into());
        }
        let valid = |t: Transform| xyz(t.position) && xyz(t.scale) && xyz(t.spin) && unit(t.rotation);
        if scene.root.is_some_and(|t| !valid(t)) {
            return Err("Check the Three.js scene transform and userData.spin = [x, y, z].".into());
        }
        let mut triangles = 0;
        for (i, o) in scene.objects.iter().enumerate() {
            if o.parent.is_some_and(|p| p >= i) || !valid(o.transform()) {
                return Err("Check the Three.js hierarchy, transforms and userData.spin = [x, y, z].".into());
            }
            if let Some(m) = &o.mesh {
                if !xyz(m.emissive)
                    || m.color > 0xffffff
                    || ![m.roughness, m.metalness].into_iter().all(|n| (0.0..=1.).contains(&n))
                {
                    return Err("Use RGB colours and roughness and metalness between 0 and 1.".into());
                }
                triangles += m.geometry.triangles()?;
            }
        }
        if triangles == 0 {
            return Err("Add a visible mesh with scene.add(mesh).".into());
        }
        if triangles > 65536 {
            return Err("Reduce geometry segments to fit 65,536 triangles per scene.".into());
        }
        Ok(scene)
    }
}
