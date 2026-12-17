// Per-near-block scenery: vegetation (trees, shrubs, understory), buildings and inland water.
//
// Vegetation is drawn through one InstancedMesh per species and level of detail for the whole
// scene (not per block), so draw calls stay ~constant (<= 10 tree species x 3 LODs + 5 shrub
// species x 2) however many blocks are resident. Each block keeps its plants in 32 m cells sorted
// by a per-plant rank; the LOD partition is recomputed whenever the camera pose, snapped to an 8 m
// grid and 1/16 turn of heading, changes. It is therefore a pure function of the camera pose.
//   * a horizontal view cone (with margins) culls cells beyond 40 m
//   * the nearest trees get the detailed model and the next ring the mid model; each ring ends
//     where its triangle budget (TRI_NEAR, TRI_MID; the models differ a lot between species) or
//     its instance budget (NEAR_BUDGET, MID_BUDGET) is reached, whichever comes first
//   * beyond that, trees are thinned with keep-probability p ~ (rMid/d)^2, scaled so that about
//     FAR_KEEP stay; thinned interior crowns are widened by 1/sqrt(p) to keep canopy cover;
//     forest-edge and ridge trees rank first (EDGE_RANK) so silhouettes and edges stay intact
// Shrubs and understory plants follow the same scheme with two levels (STRI_NEAR, STRI_MID).
// The triangle, far-tree and shrub budgets below are base values, multiplied by the `veg` factor of the
// render settings (main.js RENDER, 1.3); the instance budgets are capacities and stay fixed.
// Foliage over the trail corridor is lifted in the vertex shader (trail records from the
// pipeline), so no crown geometry is below 6 m within 3.5 m of the course centreline.
import * as THREE from 'three';
import { treeGeometries, shrubGeometries } from '../shared/trees.js';
import { buildBuildings, setWindowLight } from '../shared/buildings.js';
import { worldToLL } from './geo.js';
import { Footbridges } from '../shared/footbridges.js';
// historic Army posts: white clapboard, red pitched roofs
const POSTS = [[37.829, 37.8375, -122.4825, -122.4715], [37.8295, 37.8365, -122.5405, -122.5265]];
const inPost = (x, z) => { const [la, lo] = worldToLL(x, z); return POSTS.some(b => la > b[0] && la < b[1] && lo > b[2] && lo < b[3]); };

const TREE_SP = 'rdbmoawecp', SHRUB_SP = 'sxnfu', CEAN = SHRUB_SP.indexOf('n');
const NEAR_MAX_R = 55;                                              // detailed crowns only within this distance
const NEAR_BUDGET = 320, MID_BUDGET = 2200, FAR_BUDGET = 9000;      // tree instance capacity per species and level
const TRI_NEAR = 195e3, TRI_MID = 190e3, FAR_KEEP = 9000;           // base tree budgets in the view cone: triangles (detailed, mid), instances (far)
const STRI_NEAR = 60e3, STRI_MID = 60e3;                            // base shrub / understory triangle budgets (detailed, mid)
const EDGE_RANK = 0.3;                                              // forest-edge and ridge trees: rank scaled by this (kept 1 / 0.3 times as often)
const SNEAR_BUDGET = 400, SMID_BUDGET = 2200;                       // shrub / understory instances
const CELL = 32, NC = 64;                                           // 2048 m block / 32 m cells
const FAR_R = 3200, SHRUB_FAR = 150;
const F_EDGE = 1, F_RIDGE = 2, F_SUB = 4, F_TRAIL = 8;

function b64(s, T) { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new T(u.buffer); }
const hash = (x, z) => { let n = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return n - Math.floor(n); };

// corridor lift + per-instance tint for the Lambert vegetation material
function patchVeg(mat) {
  mat.onBeforeCompile = (sh, renderer) => {
    // keep the shared built-in material patch (sunshadow.js patchBuiltinMaterials: sun gated by the
    // terrain horizon, sky light by sky visibility) that this per-material hook would otherwise replace
    THREE.Material.prototype.onBeforeCompile.call(mat, sh, renderer);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
attribute float aPart;
attribute vec4 aTrail;`).replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
  // foliage: normals biased upwards. Stands for light transmitted and scattered through leaves,
  // which keeps crown undersides lit by the sky instead of black (a crown is not an opaque shell).
  if (aPart > 0.5) objectNormal = normalize(objectNormal + vec3(0.0, 1.1, 0.0));`).replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  if (aTrail.w > -900.0 && aPart > 0.5) {
    // keep foliage >= 6 m above the corridor ground within 3.5 m of the course centreline
    vec3 wp = (instanceMatrix * vec4(transformed, 1.0)).xyz;
    vec3 base = instanceMatrix[3].xyz;
    vec2 u = vec2(cos(aTrail.z), sin(aTrail.z));
    vec2 rel = wp.xz - (base.xz + aTrail.xy);
    float lat = abs(rel.x * u.y - rel.y * u.x);
    float yc = base.y + aTrail.w + 6.3;
    float k = 1.0 - smoothstep(4.3, 6.0, lat); // full lift to 4.3 m: margin for course curvature under the crown
    float ny = max(wp.y, mix(wp.y, yc, k));
    transformed.y += (ny - wp.y) / max(1e-3, length(instanceMatrix[1].xyz));
  }
#endif`);
  };
  mat.customProgramCacheKey = () => 'veg1';
  return mat;
}

export class Features {
  constructor(app) {
    this.app = app; this.group = new THREE.Group(); this.group.name = 'features';
    this.mat = patchVeg(new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.fernMat = patchVeg(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    this.depthMat = patchVeg(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
    this.bmat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.blocks = new Map(); // name -> {state, obj, veg}
    this.bridges = new Footbridges(app); this.group.add(this.bridges.group);
    this.key = '';
    this.shadowCull = true; // (debug) false: every caster instance goes to the sun shadow pass, as before round 2
    const TG = treeGeometries(TREE_SP), SG = shrubGeometries(SHRUB_SP);
    const mk = (geo, cap, castShadow, mat) => {
      const g = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(geo.attributes)) g.setAttribute(k, a);
      const tr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4).fill(-1000), 4); tr.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aTrail', tr);
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
      const m = new THREE.InstancedMesh(g, mat, cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3); m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.count = 0; m.visible = false; m.frustumCulled = false;
      m.castShadow = castShadow; m.receiveShadow = true; m.customDepthMaterial = this.depthMat;
      m.userData.shared = true; m.userData.cap = cap; m.userData.nShadow = 0;
      // sun shadow pass: only the first nShadow instances (those that can shadow the shadow-map
      // frustum, sorted to the front by partition()) are submitted
      m.onBeforeShadow = function () { this.userData.nMain = this.count; this.count = this.userData.nShadow; };
      m.onAfterShadow = function () { this.count = this.userData.nMain; };
      this.group.add(m);
      return m;
    };
    this.tm = [...TREE_SP].map(k => [mk(TG.hi[k], NEAR_BUDGET, true, this.mat), mk(TG.mid[k], MID_BUDGET, true, this.mat), mk(TG.far[k], FAR_BUDGET, false, this.mat)]);
    this.sm = [...SHRUB_SP].map(k => [mk(SG.hi[k], SNEAR_BUDGET, true, k === 'f' ? this.fernMat : this.mat), mk(SG.mid[k], SMID_BUDGET, false, k === 'f' ? this.fernMat : this.mat)]);
    this.tris = { tree: [...TREE_SP].map(k => [TG.hi[k], TG.mid[k], TG.far[k]].map(g => g.attributes.position.count / 3)), shrub: [...SHRUB_SP].map(k => [SG.hi[k], SG.mid[k]].map(g => g.attributes.position.count / 3)) };
    this.hist = new Float32Array(Math.ceil(FAR_R / 4) + 2);
    this.hists = [0, 1, 2, 3].map(() => new Float32Array(this.hist.length)); // (unused), mid triangles, plain far trees, edge far trees
    this.nearN = new Float32Array(NEAR_MAX_R + 1); this.nearT = new Float32Array(NEAR_MAX_R + 1);
    this.snN = new Float32Array(46); this.snT = new Float32Array(46); this.shT = new Float32Array(SHRUB_FAR / 2 + 2); // shrubs: exact near histogram, mid triangles by cell
    this.last = { near: 0, mid: 0, far: 0, snear: 0, smid: 0, rNear: 0, rMid: 0, k: 1 };
  }
  settled() {
    for (const s of this.app.terrain.near.slots) {
      if (s.state !== 'ready') continue;
      const b = this.app.terrain.nearIndex.get(s.name); if (!b || !b.f) continue;
      const e = this.blocks.get(s.name); if (!e || e.state !== 'ready') return false;
    }
    return true;
  }
  stats() {
    let trees = 0, shrubs = 0, bld = 0; for (const e of this.blocks.values()) { trees += e.trees || 0; shrubs += e.shrubs || 0; bld += e.bld || 0; }
    let tris = 0; this.tm.forEach((L, i) => L.forEach((m, l) => { tris += m.count * this.tris.tree[i][l]; })); this.sm.forEach((L, i) => L.forEach((m, l) => { tris += m.count * this.tris.shrub[i][l]; }));
    return { blocks: this.blocks.size, trees, shrubs, buildings: bld, drawn: { ...this.last }, vegTriangles: Math.round(tris), footbridges: this.bridges.stats() };
  }
  /** fraction of the sky hidden by tree crowns above world point (x, z), 0..1 (coarse grid, 2048 m / ccn cells: 16 m) */
  canopyCover(x, z) {
    const ix = Math.floor(x / 2048), iz = Math.floor(z / 2048);
    const e = this.blocks.get(`near_${ix < 0 ? 'm' : 'p'}${String(Math.abs(ix)).padStart(2, '0')}_${iz < 0 ? 'm' : 'p'}${String(Math.abs(iz)).padStart(2, '0')}`);
    const v = e && e.veg; if (!v || !v.cc) return 0;
    const n = v.ccn, fx = (x - v.x0) / 2048 * n - 0.5, fz = (z - v.z0) / 2048 * n - 0.5;
    const i0 = Math.max(0, Math.min(n - 2, Math.floor(fx))), j0 = Math.max(0, Math.min(n - 2, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - i0)), tz = Math.max(0, Math.min(1, fz - j0)), c = v.cc;
    const a = c[j0 * n + i0] * (1 - tx) + c[j0 * n + i0 + 1] * tx, b = c[(j0 + 1) * n + i0] * (1 - tx) + c[(j0 + 1) * n + i0 + 1] * tx;
    return (a * (1 - tz) + b * tz) / 255;
  }
  sync() {
    const T = this.app.terrain;
    const resident = new Set(T.near.slots.filter(s => s.state === 'ready').map(s => s.name));
    for (const [name, e] of this.blocks) {
      if (!resident.has(name)) { if (e.obj) { this.group.remove(e.obj); e.obj.traverse(o => { if (o.geometry && !o.userData.shared) o.geometry.dispose(); }); } this.blocks.delete(name); this.key = ''; }
    }
    for (const name of resident) {
      if (this.blocks.has(name)) continue;
      const b = T.nearIndex.get(name); if (!b || !b.f) continue;
      const e = { state: 'loading' }; this.blocks.set(name, e);
      fetch(`data/terrain/${name}.f.json`).then(r => r.json()).then(j => this.inflate(j)).then(j => {
        if (this.blocks.get(name) !== e) return;
        e.obj = this.build(j, e); e.state = 'ready'; this.group.add(e.obj); this.key = '';
      }).catch(err => { console.warn('features', name, err); e.state = 'ready'; });
    }
  }
  /** version 3: inflate the planar cell-packed arrays into the version-2 Int16 tuples
   *  [x dm, z dm, y dm, hr|hw, code]; ground heights from the terrain (blocks are resident) */
  async inflate(j) {
    if (!(j.v >= 3)) return j;
    const H = this.app.terrain, cs = j.cell || 32, nc = Math.round(2048 / cs);
    const unz = async (s) => new Uint8Array(await new Response(new Blob([b64(s, Uint8Array)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const conv = (u, n, wide) => {
      const cnt = new Uint16Array(u.buffer, 0, nc * nc), ox = u.subarray(nc * nc * 2, nc * nc * 2 + n), oz = u.subarray(nc * nc * 2 + n, nc * nc * 2 + 2 * n);
      const off = nc * nc * 2 + 2 * n, dv = new DataView(u.buffer);
      const A = new Int16Array(n * 5);
      let i = 0;
      for (let c = 0; c < nc * nc; c++) for (let k = 0; k < cnt[c]; k++, i++) {
        const lx = (c % nc) * cs + (ox[i] + 0.5) / 8, lz = Math.floor(c / nc) * cs + (oz[i] + 0.5) / 8;
        A[i * 5] = Math.round(lx * 10); A[i * 5 + 1] = Math.round(lz * 10);
        A[i * 5 + 2] = Math.round(H.heightAt(j.x0 + lx, j.z0 + lz) * 10);
        A[i * 5 + 3] = dv.getUint16(off + i * 2, true);
        A[i * 5 + 4] = wide ? dv.getUint16(off + n * 2 + i * 2, true) : u[off + n * 2 + i];
      }
      return A;
    };
    j._T = conv(await unz(j.tz), j.tn, true); j._S = conv(await unz(j.sz), j.sn, false);
    return j;
  }
  /** decode vegetation (v1 lists or v2/v3 packed) into per-block typed arrays sorted into cells */
  decode(j) {
    const x0 = j.x0, z0 = j.z0;
    let nt, ns, T, S;
    const t = {}, s = {};
    if (j.v >= 3) {
      nt = j.tn; ns = j.sn; T = j._T; S = j._S;
    } else if (j.v >= 2) {
      nt = j.tn; ns = j.sn; T = b64(j.tp, Int16Array); S = b64(j.sp, Int16Array);
    } else { // version 1 (segment 1): [[x, z, y, h, r, sp]], shrubs [[x, z, y, h]]
      nt = j.trees.length; ns = j.shrubs.length; T = new Int16Array(nt * 5); S = new Int16Array(ns * 5);
      j.trees.forEach((q, i) => { T.set([q[0], q[1], q[2], Math.min(511, Math.round(q[3] / 2.5)) | (Math.min(127, q[4]) << 9), Math.max(0, TREE_SP.indexOf(q[5]))], i * 5); });
      j.shrubs.forEach((q, i) => { const h = q[3] / 10, w = h * (0.9 + ((q[0] * 31 + q[1] * 17) % 100) / 120); S.set([q[0], q[1], q[2], Math.min(255, Math.round(h * 50)) | (Math.min(255, Math.round(w * 50)) << 8), 0], i * 5); });
    }
    const unpack = (A, n, isTree) => {
      const o = { n, x: new Float32Array(n), z: new Float32Array(n), y: new Float32Array(n), h: new Float32Array(n), r: new Float32Array(n), sp: new Uint8Array(n), fl: new Uint8Array(n), rank: new Float32Array(n), tint: new Float32Array(n * 3), yaw: new Float32Array(n), trail: null };
      const spc = isTree ? (j.species || TREE_SP) : (j.shrub_species || SHRUB_SP), map = [...spc].map(c => Math.max(0, (isTree ? TREE_SP : SHRUB_SP).indexOf(c)));
      for (let i = 0; i < n; i++) {
        const q = i * 5, hr = A[q + 3] & 0xffff;
        o.x[i] = x0 + A[q] / 10; o.z[i] = z0 + A[q + 1] / 10; o.y[i] = A[q + 2] / 10;
        if (isTree) { o.h[i] = (hr & 511) / 4; o.r[i] = (hr >> 9) / 10; } else { o.h[i] = (hr & 255) / 50; o.r[i] = (hr >> 8) / 50; } // shrubs: horizontal scale w
        o.sp[i] = map[A[q + 4] & 255] ?? 0; o.fl[i] = (A[q + 4] >> 8) & 255;
        // blue blossom ceanothus: 1-2.5 m tall, clumps up to ~4 m across (model extent 1.3 w)
        if (!isTree && o.sp[i] === CEAN) { o.h[i] = Math.min(o.h[i], 2.4); o.r[i] = Math.min(o.r[i], 1.5, o.h[i] * 1.1); }
        const hh = hash(A[q] * 0.37, A[q + 1] * 0.61), h2 = hash(A[q] * 1.7 + 3.1, A[q + 1] * 0.9);
        o.rank[i] = hh * ((o.fl[i] & (F_EDGE | F_RIDGE)) ? EDGE_RANK : 1);
        o.yaw[i] = h2 * 6.2832;
        const br = 0.86 + 0.28 * hash(A[q] * 0.13, A[q + 1] * 0.29), hu = (hash(A[q] * 0.71, A[q + 1] * 0.43) - 0.5) * 0.12;
        o.tint[i * 3] = br * (1 + hu); o.tint[i * 3 + 1] = br; o.tint[i * 3 + 2] = br * (1 - hu);
      }
      // cells sorted by rank
      const cell = new Uint16Array(n);
      for (let i = 0; i < n; i++) cell[i] = Math.min(NC - 1, Math.max(0, Math.floor((o.x[i] - x0) / CELL))) + NC * Math.min(NC - 1, Math.max(0, Math.floor((o.z[i] - z0) / CELL)));
      const ord = Array.from({ length: n }, (_, i) => i).sort((a, b) => cell[a] - cell[b] || o.rank[a] - o.rank[b]);
      o.ord = Uint32Array.from(ord); o.start = new Uint32Array(NC * NC + 1);
      for (let i = 0; i < n; i++) o.start[cell[i] + 1]++;
      for (let c = 0; c < NC * NC; c++) o.start[c + 1] += o.start[c];
      if (!isTree) {
        const cs = o.cells = { mid: new Float32Array(NC * NC) }, st = this.tris.shrub;
        for (let i = 0; i < n; i++) cs.mid[cell[i]] += st[o.sp[i]][1];
      }
      if (isTree) {
        // per cell, for the LOD budgets: triangles of the detailed and mid models (understory trees apart: they
        // are dropped beyond 160 m) and the number of plain and of edge / ridge trees that can be drawn far
        const cs = o.cells = { hi: new Float32Array(NC * NC), mid: new Float32Array(NC * NC), midSub: new Float32Array(NC * NC), plain: new Uint16Array(NC * NC), edge: new Uint16Array(NC * NC) };
        const tt = this.tris.tree;
        for (let i = 0; i < n; i++) {
          const c = cell[i], sub = o.fl[i] & F_SUB;
          cs.hi[c] += tt[o.sp[i]][0]; cs[sub ? 'midSub' : 'mid'][c] += tt[o.sp[i]][1];
          if (!sub) cs[(o.fl[i] & (F_EDGE | F_RIDGE)) ? 'edge' : 'plain'][c]++;
        }
      }
      return o;
    };
    t.v = unpack(T, nt, true); s.v = unpack(S, ns, false);
    // trail records: [i, dx, dz, angle mrad, corridor ground dy dm] -> per tree vec4 (dx, dz, angle, dy incl. the 0.3 m sink)
    if (j.trail && j.trail.length) {
      const tr = t.v.trail = new Map();
      for (const q of j.trail) tr.set(q[0], [q[1] / 10, q[2] / 10, q[3] / 1000, q[4] / 10 + 0.3]);
    }
    const cc = j.cc ? b64(j.cc, Uint8Array) : null;
    return { x0, z0, trees: t.v, shrubs: s.v, cc, ccn: j.ccn || 0 };
  }
  build(j, e) {
    const g = new THREE.Group(); g.name = j.block;
    const x0 = j.x0, z0 = j.z0;
    e.veg = this.decode(j);
    e.trees = e.veg.trees.n; e.shrubs = e.veg.shrubs.n; e.bld = j.buildings.length;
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
  /** LOD partition for the camera pose (snapped), see header */
  partition() {
    const cam = this.app.camera, P = cam.position;
    const dir = new THREE.Vector3(); cam.getWorldDirection(dir);
    const SN = 8, yawQ = Math.round(Math.atan2(dir.x, -dir.z) / (Math.PI / 8));
    const pitchDown = dir.y < -0.64; // looking steeply down: no horizontal cone
    const cx = Math.round(P.x / SN) * SN, cz = Math.round(P.z / SN) * SN;
    const hfov = Math.atan(Math.tan(cam.fov * Math.PI / 360) * Math.max(1, cam.aspect));
    // sun shadow-map frustum (main.js updateShadows: square of half-size R around sun.target, seen along the sun)
    const sun = this.app.sun, shOn = sun.castShadow && sun.shadow.camera;
    let sk = 'n', SX = null;
    if (shOn) {
      const sd = new THREE.Vector3().subVectors(sun.position, sun.target.position).normalize();
      const sq = [Math.round(sd.x * 60), Math.round(sd.y * 60), Math.round(sd.z * 60)];
      const tq = [Math.round(sun.target.position.x / SN), Math.round(sun.target.position.y / SN), Math.round(sun.target.position.z / SN)];
      sk = sq.join('/') + ':' + tq.join('/');
      const m4 = new THREE.Matrix4().lookAt(new THREE.Vector3(sq[0], sq[1], sq[2]).normalize(), new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
      const ax = new THREE.Vector3().setFromMatrixColumn(m4, 0), ay = new THREE.Vector3().setFromMatrixColumn(m4, 1);
      const c = new THREE.Vector3(tq[0] * SN, tq[1] * SN, tq[2] * SN), Rs = sun.shadow.camera.right;
      // margin: quantisation of target (8 m) and of the sun direction (1/60 rad over ~150 m), plus 4 m
      SX = { ax, ay, cx: c.dot(ax), cy: c.dot(ay), R: Rs + SN * 0.9 + 3 + 4 };
    }
    const key = `${cx},${cz},${pitchDown ? 'd' : yawQ},${Math.round(hfov * 50)},${this.blocks.size},${sk},${this.shadowCull}`;
    if (key === this.key) return;
    this.key = key;
    const fa = yawQ * Math.PI / 8, fx = Math.sin(fa), fz = -Math.cos(fa);
    const half = hfov + Math.PI / 16 + 0.12;
    const blocks = [...this.blocks.values()].filter(e => e.veg);
    // ---- pass 1: candidate cells, histograms of plant counts by distance
    const cells = [];
    const hist = this.hist; hist.fill(0); const shist = new Float32Array(SHRUB_FAR / 2 + 2);
    const [, hMid, hPlain, hEdge] = this.hists; for (const h of this.hists) h.fill(0);
    // detailed ring: exact per-tree histogram (1 m bins) of instances and detailed-model triangles near the eye
    const nearN = this.nearN, nearT = this.nearT; nearN.fill(0); nearT.fill(0);
    const snN = this.snN, snT = this.snT, shT = this.shT; snN.fill(0); snT.fill(0); shT.fill(0);
    const ttri = this.tris.tree, stri = this.tris.shrub;
    const Q = this.app.qc?.veg ?? 1;
    for (const e of blocks) {
      const v = e.veg;
      for (let c = 0; c < NC * NC; c++) {
        const nt = v.trees.start[c + 1] - v.trees.start[c], ns = v.shrubs.start[c + 1] - v.shrubs.start[c];
        if (!nt && !ns) continue;
        const ccx = v.x0 + ((c % NC) + 0.5) * CELL, ccz = v.z0 + (Math.floor(c / NC) + 0.5) * CELL;
        const dx = ccx - cx, dz = ccz - cz, d = Math.hypot(dx, dz);
        if (d > FAR_R + 23) continue;
        if (d > 40 + 23 && !pitchDown) {
          const ang = Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / d)));
          if (ang > half + Math.atan(23 / d)) continue;
        }
        cells.push(v, c, d);
        const hb = Math.min(hist.length - 1, Math.floor(d / 4)), cs = v.trees.cells;
        hist[hb] += nt;
        if (nt) { hMid[hb] += cs.mid[c] + (d < 160 ? cs.midSub[c] : 0); hPlain[hb] += cs.plain[c]; hEdge[hb] += cs.edge[c]; }
        if (nt && d < NEAR_MAX_R + 23) {
          const T = v.trees;
          for (let k = T.start[c]; k < T.start[c + 1]; k++) {
            const i = T.ord[k], dd = Math.hypot(T.x[i] - cx, T.z[i] - cz);
            if (dd < NEAR_MAX_R) { nearN[dd | 0]++; nearT[dd | 0] += ttri[T.sp[i]][0]; }
          }
        }
        if (d < SHRUB_FAR + 23) { const sb = Math.min(shist.length - 1, Math.floor(d / 2)); shist[sb] += ns; shT[sb] += v.shrubs.cells.mid[c]; }
        if (ns && d < 45 + 23) {
          const S = v.shrubs;
          for (let k = S.start[c]; k < S.start[c + 1]; k++) {
            const i = S.ord[k], dd = Math.hypot(S.x[i] - cx, S.z[i] - cz);
            if (dd < 45) { snN[dd | 0]++; snT[dd | 0] += stri[S.sp[i]][0]; }
          }
        }
      }
    }
    let acc = 0, tri = 0, rNear = NEAR_MAX_R, rMid = 900;
    for (let b = 0; b < NEAR_MAX_R; b++) { acc += nearN[b]; tri += nearT[b]; if (acc > NEAR_BUDGET * 0.9 || tri > TRI_NEAR * Q) { rNear = Math.max(8, b); break; } }
    acc = 0; tri = 0;
    for (let b = 0; b < hist.length; b++) {
      acc += hist[b]; if (b * 4 >= rNear) tri += hMid[b];
      if (acc > (NEAR_BUDGET + MID_BUDGET) * 0.9 || tri > TRI_MID * Q) { rMid = Math.max(rNear + 30, Math.min(900, b * 4)); break; }
    }
    // far ring: the number kept for a thinning factor k (plain trees with probability k f, edge and ridge trees
    // k f / EDGE_RANK, f = (rMid / d)^2); k by bisection so that about FAR_KEEP stay
    const b0 = Math.floor(rMid / 4), fb = (b) => Math.min(1, (rMid / ((b + 0.5) * 4)) ** 2);
    const kept = (k) => { let E = 0; for (let b = b0; b < hist.length; b++) { const p = k * fb(b); E += hPlain[b] * p + hEdge[b] * Math.min(1, p / EDGE_RANK); } return E; };
    let kf = 1;
    if (kept(1) > FAR_KEEP * Q) { let lo = 0, hi = 1; for (let i = 0; i < 14; i++) { kf = (lo + hi) / 2; if (kept(kf) > FAR_KEEP * Q) hi = kf; else lo = kf; } kf = lo; }
    let sNear = 45, sMid = SHRUB_FAR; acc = 0; tri = 0;
    for (let b = 0; b < 45; b++) { acc += snN[b]; tri += snT[b]; if (acc > SNEAR_BUDGET * 0.9 * Q || tri > STRI_NEAR * Q) { sNear = Math.max(6, b); break; } }
    acc = 0; tri = 0;
    for (let b = 0; b < shist.length; b++) {
      acc += shist[b]; if (b * 2 >= sNear) tri += shT[b];
      if (acc > (SNEAR_BUDGET + SMID_BUDGET) * 0.9 * Q || tri > STRI_MID * Q) { sMid = Math.max(sNear + 10, Math.min(SHRUB_FAR, b * 2)); break; }
    }
    // ---- pass 2: fill instance buffers
    // per mesh: shadow casters fill from the front, the rest from the back; compacted afterwards
    const tc = this.tm.map(() => [0, 0, 0]), sc = this.sm.map(() => [0, 0]), tb = this.tm.map(() => [0, 0, 0]), sb = this.sm.map(() => [0, 0]);
    const inSh = (x, y, z, h, r) => {
      if (!SX || !this.shadowCull) return true;
      // the plant spans base .. base + (h + 6.5 m corridor lift) * up in shadow space, widened by its crown radius
      const px = x * SX.ax.x + y * SX.ax.y + z * SX.ax.z - SX.cx, py = x * SX.ay.x + y * SX.ay.y + z * SX.ay.z - SX.cy;
      const H = h + 6.5, ex = H * SX.ax.y, ey = H * SX.ay.y;
      return px + Math.max(0, ex) + r > -SX.R && px + Math.min(0, ex) - r < SX.R && py + Math.max(0, ey) + r > -SX.R && py + Math.min(0, ey) - r < SX.R;
    };
    const slot = (m, cnt, bc, sp, l, sh) => sh ? cnt[sp][l]++ : m.userData.cap - 1 - bc[sp][l]++;
    const put = (m, i, x, y, z, sx, sy, yaw, tint, ti, tr) => {
      const a = m.instanceMatrix.array, o = i * 16, c = Math.cos(yaw), s = Math.sin(yaw);
      a[o] = c * sx; a[o + 1] = 0; a[o + 2] = -s * sx; a[o + 3] = 0; a[o + 4] = 0; a[o + 5] = sy; a[o + 6] = 0; a[o + 7] = 0;
      a[o + 8] = s * sx; a[o + 9] = 0; a[o + 10] = c * sx; a[o + 11] = 0; a[o + 12] = x; a[o + 13] = y; a[o + 14] = z; a[o + 15] = 1;
      const ic = m.instanceColor.array; ic[i * 3] = tint[ti * 3]; ic[i * 3 + 1] = tint[ti * 3 + 1]; ic[i * 3 + 2] = tint[ti * 3 + 2];
      const at = m.geometry.attributes.aTrail.array;
      if (tr) { at[i * 4] = tr[0]; at[i * 4 + 1] = tr[1]; at[i * 4 + 2] = tr[2]; at[i * 4 + 3] = tr[3]; } else at[i * 4 + 3] = -1000;
    };
    const cyp = TREE_SP.indexOf('c');
    for (let q = 0; q < cells.length; q += 3) {
      const v = cells[q], c = cells[q + 1], dc = cells[q + 2];
      const T = v.trees, S = v.shrubs;
      // trees
      const a0 = T.start[c], a1 = T.start[c + 1];
      const pc = dc - 23 > rMid ? kf * Math.min(1, (rMid / dc) ** 2) : 1;
      for (let k = a0; k < a1; k++) {
        const i = T.ord[k];
        const d = Math.hypot(T.x[i] - cx, T.z[i] - cz);
        let l = d < rNear ? 0 : d < rMid ? 1 : 2;
        if ((T.fl[i] & F_SUB) && (l === 2 || d > 160)) continue;
        let w = 1;
        if (l === 2) {
          const p = pc < 1 ? pc : kf * Math.min(1, (rMid / d) ** 2);
          if (T.rank[i] >= p) { if (pc < 1) break; else continue; } // sorted by rank: the rest of the cell is thinned too
          if (!(T.fl[i] & F_EDGE)) w = Math.min(1.8, 1 / Math.sqrt(Math.max(p, 0.05)));
        }
        const sp = T.sp[i], m = this.tm[sp][l];
        if (tc[sp][l] + tb[sp][l] >= m.userData.cap) { if (l < 2 && tc[sp][2] + tb[sp][2] < this.tm[sp][2].userData.cap) l = 2; else continue; }
        const mm = this.tm[sp][l];
        const yaw = sp === cyp ? 0.35 + T.yaw[i] * 0.065 : T.yaw[i];
        const sh = mm.castShadow && inSh(T.x[i], T.y[i], T.z[i], T.h[i], T.r[i] * w);
        put(mm, slot(mm, tc, tb, sp, l, sh), T.x[i], T.y[i] - 0.3, T.z[i], T.r[i] * w, T.h[i], yaw, T.tint, i, (T.fl[i] & F_TRAIL) && T.trail ? T.trail.get(i) : null);
      }
      // shrubs / understory
      if (dc < sMid + 23) {
        for (let k = S.start[c]; k < S.start[c + 1]; k++) {
          const i = S.ord[k], d = Math.hypot(S.x[i] - cx, S.z[i] - cz);
          if (d > sMid) continue;
          const l = d < sNear ? 0 : 1, sp = S.sp[i], m = this.sm[sp][l];
          if (sc[sp][l] + sb[sp][l] >= m.userData.cap) continue;
          const sh = m.castShadow && inSh(S.x[i], S.y[i], S.z[i], S.h[i], S.r[i] * 1.3);
          put(m, slot(m, sc, sb, sp, l, sh), S.x[i], S.y[i] - 0.15, S.z[i], S.r[i], S.h[i], S.yaw[i], S.tint, i, null);
        }
      }
    }
    const fin = (m, nf, nb) => {
      const n = nf + nb, cap = m.userData.cap;
      if (nb) for (const a of [m.instanceMatrix, m.instanceColor, m.geometry.attributes.aTrail]) a.array.copyWithin(nf * a.itemSize, (cap - nb) * a.itemSize, cap * a.itemSize);
      m.count = n; m.visible = n > 0; m.userData.nShadow = m.castShadow ? nf : 0;
      L.shadowInst += m.userData.nShadow;
      if (!n) return;
      for (const a of [m.instanceMatrix, m.instanceColor, m.geometry.attributes.aTrail]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    };
    const L = this.last; L.near = L.mid = L.far = L.snear = L.smid = L.shadowInst = 0;
    this.tm.forEach((ms, s) => ms.forEach((m, l) => { fin(m, tc[s][l], tb[s][l]); L[['near', 'mid', 'far'][l]] += tc[s][l] + tb[s][l]; }));
    this.sm.forEach((ms, s) => ms.forEach((m, l) => { fin(m, sc[s][l], sb[s][l]); L[['snear', 'smid'][l]] += sc[s][l] + sb[s][l]; }));
    L.rNear = rNear; L.rMid = rMid; L.k = +kf.toFixed(3); L.sNear = sNear; L.sMid = sMid;
  }
  update(t, L, p) {
    this.sync();
    this.bridges.update(p);
    if (L) setWindowLight(1.4 * L.exposure * L.lightsOn); // ~1.4 cd/m2 curtained domestic windows (kept below clipping so the warm tint survives)
    this.partition();
  }
}
