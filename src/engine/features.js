// Per-near-block scenery (trees, shrubs, buildings, inland water) created when the
// terrain block becomes resident and disposed when it is evicted.
import * as THREE from 'three';
import { speciesGeometries, farGeometries } from '../shared/trees.js';
import { buildBuildings, setWindowLight } from '../shared/buildings.js';
import { worldToLL } from './geo.js';
// historic Army posts: white clapboard, red pitched roofs
const POSTS = [[37.829, 37.8375, -122.4825, -122.4715], [37.8295, 37.8365, -122.5405, -122.5265]];
const inPost = (x, z) => { const [la, lo] = worldToLL(x, z); return POSTS.some(b => la > b[0] && la < b[1] && lo > b[2] && lo < b[3]); };

export class Features {
  constructor(app) {
    this.app = app; this.group = new THREE.Group();
    this.geo = speciesGeometries(1); this.geoLo = speciesGeometries(0); this.geoFar = farGeometries();
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.lodAt = new THREE.Vector3(1e9, 0, 0);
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
    // instance matrices are kept per species; update() splits them into a detailed near set and a
    // cheap far set around the camera (and drops far shrubs), re-partitioning every ~40 m of camera motion
    e.sets = [];
    const mk = (sp, n, cols) => {
      const hi = new THREE.InstancedMesh(this.geo[sp] || this.geo.o, this.mat, n), lo = new THREE.InstancedMesh(this.geoLo[sp] || this.geoLo.o, this.mat, n);
      const far = new THREE.InstancedMesh(this.geoFar[sp] || this.geoFar.o, this.mat, n);
      hi.userData.shared = lo.userData.shared = far.userData.shared = true; hi.frustumCulled = lo.frustumCulled = far.frustumCulled = false;
      g.add(hi, lo, far);
      return { sp, hi, lo, far, M: new Float32Array(n * 16), P: new Float32Array(n * 2), n, shrub: sp === 's' };
    };
    for (const [sp, list] of Object.entries(bySp)) {
      const set = mk(sp, list.length);
      list.forEach((t, i) => {
        const h = t[3] / 10, r = t[4] / 10;
        const yaw = ((t[0] * 7 + t[1] * 13) % 628) / 100;
        d.position.set(x0 + t[0] / 10, t[2] / 10 - 0.3, z0 + t[1] / 10);
        d.rotation.set(0, sp === 'c' ? 0.35 + ((t[0] * 3) % 40) / 100 : yaw, 0); // cypress: shared wind-shear direction
        d.scale.set(r, h, r);
        d.updateMatrix(); d.matrix.toArray(set.M, i * 16); set.P[i * 2] = d.position.x; set.P[i * 2 + 1] = d.position.z;
      });
      e.sets.push(set);
    }
    if (j.shrubs.length) {
      const set = mk('s', j.shrubs.length);
      j.shrubs.forEach((s, i) => {
        const h = s[3] / 10; const w = h * (0.9 + ((s[0] * 31 + s[1] * 17) % 100) / 120);
        d.position.set(x0 + s[0] / 10, s[2] / 10 - 0.15, z0 + s[1] / 10);
        d.rotation.set(0, ((s[0] * 3 + s[1] * 11) % 628) / 100, 0);
        d.scale.set(w, h, w); d.updateMatrix(); d.matrix.toArray(set.M, i * 16); set.P[i * 2] = d.position.x; set.P[i * 2 + 1] = d.position.z;
      });
      e.sets.push(set);
    }
    e.lodAt = null;
    if (j.buildings.length) {
      const list = j.buildings.map(b => { const p = b.p.map(q => [x0 + q[0] / 10, z0 + q[1] / 10]); return { ...b, p, y: b.y / 10, h: b.h / 10, style: inPost(p[0][0], p[0][1]) ? 'post' : '' }; });
      g.add(buildBuildings(list, { material: this.bmat }));
    }
    for (const w of j.water || []) {
      const m = this.app.water.addPolygon(w.p.map(q => [x0 + q[0] / 10, z0 + q[1] / 10]), w.y / 100);
      this.app.water.group.remove(m); g.add(m);
    }
    return g;
  }
  update(t, L) {
    this.sync();
    if (L) setWindowLight(1.4 * L.exposure * L.lightsOn); // ~1.4 cd/m2 curtained domestic windows (kept below clipping so the warm tint survives)
    const cam = this.app.camera.position;
    for (const e of this.blocks.values()) {
      if (!e.sets || (e.lodAt && Math.hypot(e.lodAt.x - cam.x, e.lodAt.z - cam.z) < 40)) continue;
      e.lodAt = { x: cam.x, z: cam.z };
      for (const st of e.sets) {
        const rNear = st.shrub ? 90 : 220, rMid = st.shrub ? 300 : 900, rFar = st.shrub ? 900 : 6000;
        let nh = 0, nl = 0, nf = 0; const H = st.hi.instanceMatrix.array, L = st.lo.instanceMatrix.array, FA = st.far.instanceMatrix.array;
        for (let i = 0; i < st.n; i++) {
          const dd = Math.hypot(st.P[i * 2] - cam.x, st.P[i * 2 + 1] - cam.z);
          if (dd < rNear) H.set(st.M.subarray(i * 16, i * 16 + 16), 16 * nh++);
          else if (dd < rMid) L.set(st.M.subarray(i * 16, i * 16 + 16), 16 * nl++);
          else if (dd < rFar) FA.set(st.M.subarray(i * 16, i * 16 + 16), 16 * nf++);
        }
        st.hi.count = nh; st.lo.count = nl; st.far.count = nf;
        st.hi.instanceMatrix.needsUpdate = st.lo.instanceMatrix.needsUpdate = st.far.instanceMatrix.needsUpdate = true;
        st.hi.visible = nh > 0; st.lo.visible = nl > 0; st.far.visible = nf > 0;
      }
    }
  }
}
