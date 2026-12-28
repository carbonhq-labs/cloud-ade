// A separate entry point so opening a kit never loads Three.js. Only the data returned
// by this reader crosses the process boundary. Design validates it again in Rust.
import './three-host.js';
import {
  Scene, PerspectiveCamera, Group, Object3D, Mesh, Color, Vector2, Vector3, Quaternion, Euler, MathUtils, Matrix4,
  AmbientLight, DirectionalLight, PointLight, MeshBasicMaterial, MeshStandardMaterial, MeshNormalMaterial,
  FrontSide, DoubleSide, BoxGeometry, PlaneGeometry, SphereGeometry, ConeGeometry, CylinderGeometry,
  TorusGeometry, TorusKnotGeometry, IcosahedronGeometry, OctahedronGeometry, TetrahedronGeometry,
} from 'three/src/Three.Core.js';
import { transform } from 'sucrase';

const THREE = {
  Scene, PerspectiveCamera, Group, Object3D, Mesh, Color, Vector2, Vector3, Quaternion, Euler, MathUtils,
  AmbientLight, DirectionalLight, PointLight, MeshBasicMaterial, MeshStandardMaterial, MeshNormalMaterial,
  FrontSide, DoubleSide, BoxGeometry, PlaneGeometry, SphereGeometry, ConeGeometry, CylinderGeometry,
  TorusGeometry, TorusKnotGeometry, IcosahedronGeometry, OctahedronGeometry, TetrahedronGeometry,
};

function mesh({ geometry: g, material: m }) {
  // Three computes flat normals once while constructing a detail-zero polyhedron.
  const normals = g.parameters?.detail === 0 ? 1 : 0;
  if (!g.parameters || g.attributes.position.version || g.attributes.normal.version !== normals)
    throw Error('Use an unmodified geometry and transform the Mesh instead.');
  if (!m.isMeshBasicMaterial && !m.isMeshStandardMaterial && !m.isMeshNormalMaterial)
    throw Error('Choose a single MeshBasicMaterial, MeshStandardMaterial or MeshNormalMaterial.');
  if (m.transparent || m.opacity !== 1 || m.map || m.vertexColors || ![FrontSide, DoubleSide].includes(m.side))
    throw Error('Choose an opaque, solid material with FrontSide or DoubleSide.');
  // ConeGeometry is a cylinder with zero top radius.
  const p = g.parameters;
  const geometry = g.type === 'ConeGeometry'
    ? { CylinderGeometry: [0, p.radius, p.height, p.radialSegments, p.heightSegments, p.openEnded, p.thetaStart, p.thetaLength] }
    : { [g.type]: Object.values(p) };
  return {
    geometry, material: m.type, color: m.color?.getHex() ?? 0xffffff,
    emissive: m.emissive?.clone().multiplyScalar(m.emissiveIntensity).toArray() ?? [0, 0, 0],
    roughness: m.roughness ?? 1, metalness: m.metalness ?? 0,
    flat: !!m.flatShading, wireframe: m.wireframe, double: m.side === DoubleSide,
  };
}

globalThis.readScene = (code, aspect) => {
  const initial = new PerspectiveCamera(45, aspect, 0.1, 1000);
  initial.position.z = 5;
  const root = new Scene();
  const body = transform(code, { transforms: ['typescript'] }).code;
  const result = new Function('THREE', 'scene', 'camera', '"use strict";\n' + body)(THREE, root, initial);
  if (typeof result === 'function' || result?.then || result?.update || result?.animate)
    throw Error('Use a synchronous builder and set object.userData.spin = [x, y, z] for motion.');
  const scene = result?.scene ?? root;
  const camera = result?.camera ?? initial;
  if (!scene.isScene || !camera.isPerspectiveCamera || camera.parent || camera.view)
    throw Error('Use a THREE.Scene and a separate PerspectiveCamera.');
  if (scene.background && !scene.background.isColor) throw Error('Use a THREE.Color background.');
  const objects = [], lights = [];
  function transformOf(o) {
    return { position: o.position.toArray(), rotation: o.quaternion.toArray(),
      scale: o.scale.toArray(), spin: o.userData.spin ?? [0, 0, 0] };
  }
  function visit(o, parent) {
    if (!o.visible) return;
    if (o.isLight) {
      if (o.parent !== scene || !['AmbientLight', 'DirectionalLight', 'PointLight'].includes(o.type))
        throw Error('Add ambient, directional or point lights directly to the scene.');
      // Lights are stored outside the object hierarchy, in world space.
      const position = o.getWorldPosition(new Vector3());
      if (o.isDirectionalLight) position.sub(o.target.getWorldPosition(new Vector3())).normalize();
      lights.push({ type: o.type, color: o.color.getHex(), intensity: o.intensity,
        position: position.toArray(), distance: o.distance ?? 0, decay: o.decay ?? 2 });
      return;
    }
    if (!o.isMesh && !o.isGroup && o.type !== 'Object3D') throw Error('Add meshes and groups to the scene.');
    if (objects.length >= 256) throw Error('Use at most 256 meshes and groups.');
    const index = objects.length;
    objects.push({ parent, ...transformOf(o), mesh: o.isMesh && o.material.visible !== false ? mesh(o) : null });
    for (const child of o.children) visit(child, index);
  }
  // Keep the scene transform separate so non-uniform scale followed by a
  // child's rotation stays exact and all 256 slots remain available.
  scene.updateMatrix();
  const sceneTransform = scene.matrix.equals(new Matrix4()) && scene.userData.spin == null ? undefined : transformOf(scene);
  if (scene.visible) for (const child of scene.children) visit(child, null);
  return JSON.stringify({ root: sceneTransform, objects, lights, background: scene.background?.getHex(),
    camera: { position: camera.position.toArray(), rotation: camera.quaternion.toArray(),
      fov: camera.getEffectiveFOV(), near: camera.near, far: camera.far } });
};
