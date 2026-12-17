// Landmark manager: lazily builds segment landmarks near the runner and disposes
// them when far. Also provides HUD place names from the segment definitions.
import * as THREE from 'three';
import * as geo from './geo.js';

/** free GPU resources of a subtree: geometries, materials and their own map textures (shared uniforms such as
 *  terrain or sky textures are left alone; a shared material simply recompiles on next use) */
export function disposeTree(root) {
  const mats = new Set();
  root.traverse(o => { o.geometry?.dispose?.(); for (const m of [].concat(o.material || [])) mats.add(m); });
  for (const m of mats) {
    for (const v of Object.values(m)) if (v && v.isTexture) v.dispose();
    m.dispose?.();
  }
}

export class Landmarks {
  constructor(app, segments) {
    this.app = app; this.segments = segments; this.group = new THREE.Group();
    this.ctx = { THREE, geo, app, terrain: app.terrain, uniforms: app.terrain.uniforms, sky: app.sky, course: app.course, water: app.water };
    this.items = [];
    for (const s of segments) for (const l of s.landmarks(this.ctx)) {
      const w = l.x !== undefined ? { x: l.x, z: l.z } : geo.llToWorld(l.lat, l.lon);
      this.items.push({ ...l, seg: s.id, wx: w.x, wz: w.z, obj: null });
    }
  }
  placeAt(km) {
    for (const s of this.segments) for (const p of s.places || []) if (km >= p.km[0] && km < p.km[1]) return p.name;
    return null;
  }
  active() { return this.items.filter(i => i.obj).map(i => i.id); }
  update(t, L, p, d) {
    const cam = this.app.camera.position;
    for (const it of this.items) {
      const dist = Math.min(Math.hypot(it.wx - p.x, it.wz - p.z), Math.hypot(it.wx - cam.x, it.wz - cam.z));
      if (!it.obj && dist < it.viewRange) {
        if (it.needsTerrain && !this.app.terrain.hasNearAt(it.wx, it.wz)) continue;
        it.obj = it.create(this.ctx); this.group.add(it.obj);
      } else if (it.obj && dist > it.viewRange * 1.25) {
        this.group.remove(it.obj); disposeTree(it.obj); it.obj = null;
      }
      if (it.obj && it.update) it.update(it.obj, { t, L, p, d, cam: this.app.camera, app: this.app });
    }
  }
}
