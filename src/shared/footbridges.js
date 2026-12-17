// Timber footbridges for the course spans of kind 'footbridge' (course.json `spans`: d0, d1 along the
// course in metres, deck width w; inside a span the runner follows the course profile, so the deck top
// is the course height). Geometry comes from the span data only: a plank deck on two stringers that
// follows the course line from d0 to d1 (plus 0.6 m bearing onto each bank), posts every ~2 m and two
// rails on each side. Built lazily when the runner is within BUILD_R of a span, disposed beyond 1.25x.
// Drawn with the shared structure material so sun, sky, headlamp, cast shadows and haze match.
import * as THREE from 'three';
import { structMaterial } from './structmat.js';

const BUILD_R = 450;
const lin = (r, g, b) => [r, g, b];
// weathered (grey-brown) timber, linear albedo
const DECK = [lin(0.16, 0.13, 0.10), lin(0.14, 0.115, 0.09), lin(0.175, 0.145, 0.11)], WOOD = lin(0.15, 0.12, 0.095), BEAM = lin(0.10, 0.085, 0.07);
const RAIL_H = 1.07, MID_H = 0.55, POST = 0.1, DECK_T = 0.09, BEAM_H = 0.3;

/** box between course points a and b (x, y, z; u forward, n left), lateral offset o, half width hw, heights y0..y1 above the line */
function seg(P, C, a, b, o, hw, y0, y1, c) {
  const q = (p, s, y) => [p.x + p.nx * (o + s * hw), p.y + y, p.z + p.nz * (o + s * hw)];
  const v = [q(a, -1, y0), q(a, 1, y0), q(b, 1, y0), q(b, -1, y0), q(a, -1, y1), q(a, 1, y1), q(b, 1, y1), q(b, -1, y1)];
  const F = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
  for (const f of F) for (const k of [0, 1, 2, 0, 2, 3]) { P.push(...v[f[k]]); C.push(...c); }
}

export class Footbridges {
  constructor(app) {
    this.app = app; this.group = new THREE.Group(); this.group.name = 'footbridges';
    this.spans = (app.course.spans || []).filter(s => s.kind === 'footbridge');
    this.mat = structMaterial(app.terrain.uniforms, { color: 0xffffff, vertexColors: true, side: THREE.DoubleSide });
    // the boxes below are wound inward (drawn double-sided; the shader flips normals); casting only the
    // front-wound = far-side faces into the shadow map keeps shadow acne off the lit planks
    this.mat.shadowSide = THREE.FrontSide;
    this.built = new Map(); // span index -> mesh
    this.centres = this.spans.map(s => app.course.at((s.d0 + s.d1) / 2, {}));
  }
  build(s) {
    const c = this.app.course, P = [], C = [];
    const a0 = s.d0 - 0.6, a1 = s.d1 + 0.6, n = Math.max(2, Math.ceil((a1 - a0) / 1.0));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const p = c.at(a0 + (a1 - a0) * i / n, {});
      // deck top at the span profile (the course height inside a span is that profile)
      // never below the terrain across the deck (the burned road / trail bench at the abutments can sit a
      // few cm above the span profile and would poke through the planks)
      let y = p.y; const T = this.app.terrain;
      if (T.hasNearAt?.(p.x, p.z)) for (const f of [-0.45, 0, 0.45]) y = Math.max(y, T.heightAt(p.x - p.hz * f * s.w, p.z + p.hx * f * s.w) + 0.03);
      pts.push({ x: p.x, y, z: p.z, nx: -p.hz, nz: p.hx });
    }
    const hw = s.w / 2;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[i + 1];
      seg(P, C, a, b, 0, hw, -DECK_T, 0, DECK[i % 3]);                                 // planks (1 m groups)
      for (const sd of [-1, 1]) {
        seg(P, C, a, b, sd * (hw - 0.2), 0.08, -DECK_T - BEAM_H, -DECK_T, BEAM);        // stringers
        seg(P, C, a, b, sd * (hw - POST / 2), POST * 0.45, RAIL_H - 0.09, RAIL_H, WOOD); // top rail
        seg(P, C, a, b, sd * (hw - POST / 2), POST * 0.3, MID_H - 0.07, MID_H, WOOD);    // mid rail
      }
    }
    // posts: ends and about every 2 m
    const np = Math.max(1, Math.round((a1 - a0) / 2));
    for (let k = 0; k <= np; k++) {
      const i = Math.min(n - 1, Math.floor(k * n / np)), a = pts[Math.min(i, n)], b = pts[Math.min(i + 1, n)];
      const f = k === np ? 1 : (k * n / np) - i, m = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, nx: a.nx, nz: a.nz };
      const ux = b.x - a.x, uz = b.z - a.z, l = Math.hypot(ux, uz) || 1, e = POST / 2;
      const m0 = { ...m, x: m.x - ux / l * e, z: m.z - uz / l * e, y: m.y }, m1 = { ...m, x: m.x + ux / l * e, z: m.z + uz / l * e, y: m.y };
      for (const sd of [-1, 1]) seg(P, C, m0, m1, sd * (hw - POST / 2), POST / 2, -DECK_T - BEAM_H, RAIL_H, WOOD);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    g.computeVertexNormals(); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this.mat);
    m.castShadow = true; m.receiveShadow = true; m.name = `footbridge_${s.d0}`;
    return m;
  }
  /** built only once the near terrain under both ends is resident, so the deck never depends on load order */
  ready(s) { const T = this.app.terrain, c = this.app.course; return [s.d0 - 0.6, s.d1 + 0.6].every(d => { const q = c.at(d, {}); return T.hasNearAt?.(q.x, q.z) ?? true; }); }
  /** p: runner position (pure function of t) */
  update(p) {
    if (!p) return;
    this.spans.forEach((s, i) => {
      const q = this.centres[i], d = Math.hypot(q.x - p.x, q.z - p.z), m = this.built.get(i);
      if (!m && d < BUILD_R && this.ready(s)) { const nm = this.build(s); this.built.set(i, nm); this.group.add(nm); }
      else if (m && d > BUILD_R * 1.25) { this.group.remove(m); m.geometry.dispose(); this.built.delete(i); }
    });
  }
  stats() { return { spans: this.spans.length, built: this.built.size }; }
}
