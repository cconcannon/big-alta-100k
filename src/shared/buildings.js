// Building extruder: Overture footprints -> walls + flat/hip roofs, merged per block.
import * as THREE from 'three';

function area2(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }

// lit windows / porch lights: one shared material, luminance set per frame (pre-exposed)
// Every window is drawn: lit ones glow at night (warm vertex colour x uLit); by day all read as dark glass
// reflecting the sky (uGlass: pre-exposed ~8 % sky reflection seen through a darker frame / interior).
export const WINDOW_MAT = new THREE.ShaderMaterial({
  uniforms: { uLit: { value: 0 }, uGlass: { value: new THREE.Color(0, 0, 0) }, uDay: { value: 0 } },
  vertexShader: `attribute float lit; varying vec3 vC; varying float vL;
#include <common>
#include <logdepthbuf_pars_vertex>
void main(){ vC = color; vL = lit; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
#include <logdepthbuf_vertex>
}`,
  fragmentShader: `uniform float uLit; uniform vec3 uGlass; uniform float uDay; varying vec3 vC; varying float vL;
#include <logdepthbuf_pars_fragment>
void main(){
  if (vL < 0.5 && uDay < 0.5) discard; // unlit panes are only drawn by day (the approved night look has none)
#include <logdepthbuf_fragment>
  gl_FragColor = vec4(uGlass + vC * uLit * vL, 1.0); }`,
  vertexColors: true, side: THREE.DoubleSide,
});
let winLit = 0, winGlass = 0;
export function setWindowLight(v) { winLit = v; WINDOW_MAT.uniforms.uLit.value = v; WINDOW_MAT.visible = winLit > 1e-4 || winGlass > 1e-4; }
/** daytime glass: rgb pre-exposed radiance of the sky seen in the panes */
export function setWindowGlass(r, g, b, day = 1) { WINDOW_MAT.uniforms.uDay.value = day; WINDOW_MAT.uniforms.uGlass.value.setRGB(r, g, b); winGlass = Math.max(r, g, b); WINDOW_MAT.visible = winLit > 1e-4 || winGlass > 1e-4; }
function hash2(x, y) { const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return n - Math.floor(n); }

/** buildings: [{p:[[x,z]], y, h, roof, rc, wc, style}] in world metres. Returns a Group (walls+roofs, lit windows).
 *  style 'post': historic Army post (white clapboard, red pitched roof). */
export function buildBuildings(list, opts = {}) {
  const pos = [], col = [], idx = [];
  const wpos = [], wcol = [], wlit = [];
  const wallDefault = new THREE.Color(opts.wall || 0xd2cbbd); // painted stucco / siding, albedo ~0.6
  const tmp = new THREE.Color();
  for (const b of list) {
    let pts = b.p; if (pts.length < 3) continue;
    if (area2(pts) < 0) pts = pts.slice().reverse(); // CCW in x,z
    const y0 = b.y - 0.5, h = Math.max(2.5, b.h), y1 = b.y + h;
    const post = b.style === 'post';
    const wall = post ? new THREE.Color(0xdcd8ce) : b.wc ? tmp.set('#' + b.wc.replace('#', '')).clone() : wallDefault;
    const roofC = post ? new THREE.Color(0x9a3a2a).offsetHSL(0, 0, (hash2(pts[0][0], pts[0][1]) - 0.5) * 0.08) : new THREE.Color('#' + (b.rc || '9a9a9a'));
    // windows: every ~3.2 m along walls longer than 4 m, one row per 3.2 m storey; ~30% lit at night
    if (opts.windows !== false && h < 30) {
      const cxw = pts.reduce((q, p) => q + p[0], 0) / pts.length, czw = pts.reduce((q, p) => q + p[1], 0) / pts.length;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], c = pts[(i + 1) % pts.length];
        const L = Math.hypot(c[0] - a[0], c[1] - a[1]); if (L < 4) continue;
        const ux = (c[0] - a[0]) / L, uz = (c[1] - a[1]) / L;
        let nx = -uz, nz = ux; const mx = (a[0] + c[0]) / 2 - cxw, mz = (a[1] + c[1]) / 2 - czw; if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
        const nW = Math.floor((L - 1.5) / 3.2), floors = Math.max(1, Math.floor(h / 3.2));
        for (let f = 0; f < floors; f++) for (let k = 0; k < nW; k++) {
          const sx = (L - (nW - 1) * 3.2) / 2 + k * 3.2, hv = hash2(a[0] + sx * 3.1 + f, a[1] + k * 1.7 + f * 9.3);
          const lit = hv <= 0.3 ? 1 : 0;
          const px = a[0] + ux * sx + nx * 0.06, pz = a[1] + uz * sx + nz * 0.06, yb = y0 + 0.5 + 1.0 + f * 3.2;
          const w = 0.55, hh = 0.75;
          const q = [[-w, 0], [w, 0], [w, hh * 2], [-w, 0], [w, hh * 2], [-w, hh * 2]];
          const warm = hv < 0.12 ? [1.0, 0.58, 0.26] : [1.0, 0.72, 0.42]; // incandescent / warm-white behind curtains
          for (const [du, dv] of q) { wpos.push(px + ux * du, yb + dv, pz + uz * du); wcol.push(...warm); wlit.push(lit); }
        }
      }
    }
    // walls
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], c = pts[(i + 1) % pts.length];
      const base = pos.length / 3;
      pos.push(a[0], y0, a[1], c[0], y0, c[1], c[0], y1, c[1], a[0], y1, a[1]);
      const shade = 0.9 + 0.1 * Math.abs(Math.sin(Math.atan2(c[1] - a[1], c[0] - a[0])));
      for (let k = 0; k < 4; k++) col.push(wall.r * shade, wall.g * shade, wall.b * shade);
      idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    // roof
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let minDim = 1e9; for (const p of pts) minDim = Math.min(minDim, Math.hypot(p[0] - cx, p[1] - cz));
    const hip = (b.roof === 'hip' || b.roof === 'gable' || b.roof === 'pyramidal' || (post && !b.roof && h < 14)) && pts.length <= 12;
    const rh = hip ? Math.min(4, Math.max(1.2, minDim * 0.55)) : 0;
    const base = pos.length / 3;
    if (hip) {
      const ins = 0.28;
      for (const p of pts) { pos.push(p[0], y1, p[1]); col.push(roofC.r, roofC.g, roofC.b); }
      for (const p of pts) { pos.push(cx + (p[0] - cx) * ins, y1 + rh, cz + (p[1] - cz) * ins); col.push(roofC.r * 0.92, roofC.g * 0.92, roofC.b * 0.92); }
      const n = pts.length;
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(base + i, base + n + j, base + j, base + i, base + n + i, base + n + j); }
      const top = pts.map(p => new THREE.Vector2(cx + (p[0] - cx) * ins, cz + (p[1] - cz) * ins));
      const tri = THREE.ShapeUtils.triangulateShape(top, []);
      for (const t of tri) idx.push(base + n + t[0], base + n + t[2], base + n + t[1]);
    } else {
      for (const p of pts) { pos.push(p[0], y1, p[1]); col.push(roofC.r, roofC.g, roofC.b); }
      const tri = THREE.ShapeUtils.triangulateShape(pts.map(p => new THREE.Vector2(p[0], p[1])), []);
      for (const t of tri) idx.push(base + t[0], base + t[2], base + t[1]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const ng = g.toNonIndexed(); ng.computeVertexNormals(); ng.computeBoundingSphere();
  g.dispose();
  const m = new THREE.Mesh(ng, opts.material || new THREE.MeshLambertMaterial({ vertexColors: true }));
  m.castShadow = true; m.receiveShadow = true; // sun shadows (near field)
  if (!wpos.length) return m;
  const grp = new THREE.Group(); grp.add(m);
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(wpos, 3)); wg.setAttribute('color', new THREE.Float32BufferAttribute(wcol, 3)); wg.setAttribute('lit', new THREE.Float32BufferAttribute(wlit, 1));
  wg.computeBoundingSphere();
  const wm = new THREE.Mesh(wg, WINDOW_MAT); grp.add(wm);
  return grp;
}
