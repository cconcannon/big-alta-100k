// Per-near-block scenery (trees, shrubs, buildings, inland water) created when the
// terrain block becomes resident and disposed when it is evicted.
import * as THREE from 'three';
import { speciesGeometries } from '../shared/trees.js';
import { buildBuildings } from '../shared/buildings.js';

export class Features {
  constructor(app) {
    this.app = app; this.group = new THREE.Group();
    this.geo = speciesGeometries();
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.bmat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.blocks = new Map(); // name -> {state, obj}
    this.dummy = new THREE.Object3D();
  }
  settled() {
    for (const s of this.app.terrain.near.slots) {
      if (s.state !== 'ready') continue;
      const b = this.app.terrain.nearIndex.get(s.name); if (!b || !b.f) continue;
      const e = this.blocks.get(s.name); if (!e || e.state !== 'ready') return false;
    }
    return true;
  }
  stats() { let trees = 0, shrubs = 0, bld = 0; for (const e of this.blocks.values()) { trees += e.trees || 0; shrubs += e.shrubs || 0; bld += e.bld || 0; } return { blocks: this.blocks.size, trees, shrubs, buildings: bld }; }
  sync() {
    const T = this.app.terrain;
    const resident = new Set(T.near.slots.filter(s => s.state === 'ready').map(s => s.name));
    for (const [name, e] of this.blocks) {
      if (!resident.has(name)) { if (e.obj) { this.group.remove(e.obj); e.obj.traverse(o => { if (o.geometry && !o.userData.shared) o.geometry.dispose(); }); } this.blocks.delete(name); }
    }
    for (const name of resident) {
      if (this.blocks.has(name)) continue;
      const b = T.nearIndex.get(name); if (!b || !b.f) continue;
      const e = { state: 'loading' }; this.blocks.set(name, e);
      fetch(`data/terrain/${name}.f.json`).then(r => r.json()).then(j => {
        if (this.blocks.get(name) !== e) return;
        e.obj = this.build(j, e); e.state = 'ready'; this.group.add(e.obj);
      }).catch(err => { console.warn('features', name, err); e.state = 'ready'; });
    }
  }
  build(j, e) {
    const g = new THREE.Group(); g.name = j.block;
    const x0 = j.x0, z0 = j.z0;
    const bySp = {};
    for (const t of j.trees) (bySp[t[5]] ||= []).push(t);
    e.trees = j.trees.length; e.shrubs = j.shrubs.length; e.bld = j.buildings.length;
    const d = this.dummy;
    for (const [sp, list] of Object.entries(bySp)) {
      const geo = this.geo[sp] || this.geo.o;
      const im = new THREE.InstancedMesh(geo, this.mat, list.length);
      list.forEach((t, i) => {
        const h = t[3] / 10, r = t[4] / 10;
        const yaw = ((t[0] * 7 + t[1] * 13) % 628) / 100;
        d.position.set(x0 + t[0] / 10, t[2] / 10 - 0.3, z0 + t[1] / 10);
        d.rotation.set(0, yaw, 0);
        d.scale.set(r, h, r);
        d.updateMatrix(); im.setMatrixAt(i, d.matrix);
      });
      im.computeBoundingSphere(); im.userData.shared = true;
      g.add(im);
    }
    if (j.shrubs.length) {
      const im = new THREE.InstancedMesh(this.geo.s, this.mat, j.shrubs.length);
      j.shrubs.forEach((s, i) => {
        const h = s[3] / 10; const w = h * (0.9 + ((s[0] * 31 + s[1] * 17) % 100) / 120);
        d.position.set(x0 + s[0] / 10, s[2] / 10 - 0.15, z0 + s[1] / 10);
        d.rotation.set(0, ((s[0] * 3 + s[1] * 11) % 628) / 100, 0);
        d.scale.set(w, h, w); d.updateMatrix(); im.setMatrixAt(i, d.matrix);
      });
      im.computeBoundingSphere(); im.userData.shared = true;
      g.add(im);
    }
    if (j.buildings.length) {
      const list = j.buildings.map(b => ({ ...b, p: b.p.map(q => [x0 + q[0] / 10, z0 + q[1] / 10]), y: b.y / 10, h: b.h / 10 }));
      g.add(buildBuildings(list, { material: this.bmat }));
    }
    for (const w of j.water || []) {
      const m = this.app.water.addPolygon(w.p.map(q => [x0 + q[0] / 10, z0 + q[1] / 10]), w.y / 100);
      this.app.water.group.remove(m); g.add(m);
    }
    return g;
  }
  update() { this.sync(); }
}
