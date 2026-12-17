// Building extruder: Overture footprints -> walls + flat/hip roofs, merged per block.
import * as THREE from 'three';

function area2(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }

// lit windows / porch lights: one shared material, luminance set per frame (pre-exposed)
// Every window is drawn: lit ones glow at night (warm vertex colour x uLit); by day all read as dark glass
// reflecting the sky (uGlass: pre-exposed ~8 % sky reflection seen through a darker frame / interior).
export const WINDOW_MAT = new THREE.ShaderMaterial({
  uniforms: { uLit: { value: 0 }, uGlass: { value: new THREE.Color(0, 0, 0) }, uDay: { value: 0 } },
  vertexShader: `attribute float lit; attribute vec2 wuv; varying vec3 vC; varying float vL; varying vec2 vU;
#include <common>
#include <logdepthbuf_pars_vertex>
void main(){ vC = color; vL = lit; vU = wuv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
#include <logdepthbuf_vertex>
}`,
  fragmentShader: `uniform float uLit; uniform vec3 uGlass; uniform float uDay; varying vec3 vC; varying float vL; varying vec2 vU;
#include <logdepthbuf_pars_fragment>
void main(){
  if (vL < 0.5 && uDay < 0.5) discard; // unlit panes are only drawn by day (the approved night look has none)
  // by day only the glazed pane shows (0.8 x 1.2 m inside the 1.1 x 1.5 m night quad: the frame and
  // the reveal read as wall); split into two sashes by a glazing bar. At night the lit quad is unchanged.
  if (uDay > 0.5 && (abs(vU.x) > 0.72 || vU.y < 0.1 || vU.y > 0.9 || abs(vU.y - 0.52) < 0.025)) discard;
#include <logdepthbuf_fragment>
  gl_FragColor = vec4(uGlass + vC * uLit * vL, 1.0); }`,
  vertexColors: true, side: THREE.DoubleSide,
});
let winLit = 0, winGlass = 0;
export function setWindowLight(v) { winLit = v; WINDOW_MAT.uniforms.uLit.value = v; WINDOW_MAT.visible = winLit > 1e-4 || winGlass > 1e-4; }
/** daytime glass: rgb pre-exposed radiance of the sky seen in the panes */
export function setWindowGlass(r, g, b, day = 1) { WINDOW_MAT.uniforms.uDay.value = day; WINDOW_MAT.uniforms.uGlass.value.setRGB(r, g, b); winGlass = Math.max(r, g, b); WINDOW_MAT.visible = winLit > 1e-4 || winGlass > 1e-4; }
/** minimum-area oriented rectangle over the footprint's edge directions: centre, long axis u, half
 *  sizes hl >= hs, and fill = footprint area / rectangle area */
function obb(pts) {
  let best = null; const A = Math.abs(area2(pts));
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], c = pts[(i + 1) % pts.length], L = Math.hypot(c[0] - a[0], c[1] - a[1]); if (L < 0.5) continue;
    const ux = (c[0] - a[0]) / L, uz = (c[1] - a[1]) / L;
    let l0 = 1e9, l1 = -1e9, s0 = 1e9, s1 = -1e9;
    for (const p of pts) { const l = p[0] * ux + p[1] * uz, s2 = -p[0] * uz + p[1] * ux; l0 = Math.min(l0, l); l1 = Math.max(l1, l); s0 = Math.min(s0, s2); s1 = Math.max(s1, s2); }
    const ar = (l1 - l0) * (s1 - s0);
    if (!best || ar < best.ar) best = { ar, ux, uz, l: (l0 + l1) / 2, s: (s0 + s1) / 2, hl: (l1 - l0) / 2, hs: (s1 - s0) / 2 };
  }
  if (!best) return null;
  let { ux, uz, hl, hs } = best;
  if (hs > hl) { [hl, hs] = [hs, hl]; [ux, uz] = [-uz, ux]; }
  return { cx: best.l * best.ux - best.s * best.uz, cz: best.l * best.uz + best.s * best.ux, ux, uz, hl, hs, fill: A / Math.max(1e-6, best.ar) };
}
function hash2(x, y) { const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return n - Math.floor(n); }

/** buildings: [{p:[[x,z]], y, h, roof, rc, wc, style}] in world metres. Returns a Group (walls+roofs, lit windows).
 *  style 'post': historic Army post (white clapboard, red pitched roof). */
export function buildBuildings(list, opts = {}) {
  const pos = [], col = [], idx = [];
  const wpos = [], wcol = [], wlit = [], wuv = [];
  const wallDefault = new THREE.Color(opts.wall || 0xd2cbbd); // painted stucco / siding, albedo ~0.6
  // walls are not seen in the aerial imagery: muted neutral siding / stucco tones (sRGB), varied per
  // building, albedo ~0.3-0.55 (white paint weathers; the old uniform 0.6 read as bare white boxes)
  const PAL = [0xcfc8b8, 0xbdb5a4, 0xa9a292, 0xc4bfb3, 0xb3ab98, 0x9c9486, 0xd8d2c4, 0xaeb0a8, 0x9a8f7e, 0xc2b49a];
  const tmp = new THREE.Color();
  for (const b of list) {
    let pts = b.p; if (pts.length < 3) continue;
    if (area2(pts) < 0) pts = pts.slice().reverse(); // CCW in x,z
    const y0 = b.y - 0.5, h = Math.max(2.5, b.h), y1 = b.y + h;
    const post = b.style === 'post';
    const hb = hash2(pts[0][0] * 0.37, pts[0][1] * 0.53);
    const wall = post ? new THREE.Color(0xdcd8ce) : b.wc ? tmp.set('#' + b.wc.replace('#', '')).clone() : opts.wall ? wallDefault : new THREE.Color(PAL[Math.floor(hb * PAL.length) % PAL.length]);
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
          if (!lit && hash2(hv * 91.7, f + k * 0.37) < 0.35) continue; // not every bay has a window (unlit ones are drawn by day only)
          const px = a[0] + ux * sx + nx * 0.06, pz = a[1] + uz * sx + nz * 0.06, yb = y0 + 0.5 + 1.0 + f * 3.2;
          const w = 0.55, hh = 0.75;
          const q = [[-w, 0], [w, 0], [w, hh * 2], [-w, 0], [w, hh * 2], [-w, hh * 2]];
          const warm = hv < 0.12 ? [1.0, 0.58, 0.26] : [1.0, 0.72, 0.42]; // incandescent / warm-white behind curtains
          for (const [du, dv] of q) { wpos.push(px + ux * du, yb + dv, pz + uz * du); wcol.push(...warm); wlit.push(lit); wuv.push(du / w, dv / (hh * 2)); }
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
    const pitched = b.roof === 'hip' || b.roof === 'gable' || b.roof === 'pyramidal' || (post && !b.roof && h < 14);
    const ob = pitched ? obb(pts) : null;
    if (ob && ob.fill > 0.8 && ob.hl < 40 && ob.hs < 14) {
      // near-rectangular footprint: ridged roof over the oriented rectangle with 0.35 m eaves.
      // Gable or hip: Overture's roof_shape where given; the pipeline's default 'hip' (no data) is
      // split by a per-building hash (Marin houses are a mix); Army post buildings keep hips.
      const gable = b.roof === 'gable' || (b.roof === 'hip' && !b.roofData && !post && hb > 0.45);
      const ov = 0.35, hl = ob.hl + ov, hs = ob.hs + ov, rh = Math.min(4.5, Math.max(1.0, ob.hs * 0.6)); // ~31 deg pitch
      const P = (l, s2, y) => [ob.cx + ob.ux * l - ob.uz * s2, y, ob.cz + ob.uz * l + ob.ux * s2];
      const re = gable ? hl : Math.max(0, hl - hs); // ridge half-length
      const ye = y1 - ov * 0.6;                     // eaves line drops with the overhang
      const c0 = P(-hl, -hs, ye), c1 = P(hl, -hs, ye), c2 = P(hl, hs, ye), c3 = P(-hl, hs, ye), r0 = P(-re, 0, y1 + rh), r1 = P(re, 0, y1 + rh);
      const quad = (A, B, C, D, c) => { const bi = pos.length / 3; pos.push(...A, ...B, ...C, ...D); for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b); idx.push(bi, bi + 2, bi + 1, bi, bi + 3, bi + 2); }; // (listed inward-wound: reversed)
      const tri = (A, B, C, c) => { const bi = pos.length / 3; pos.push(...A, ...B, ...C); for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b); idx.push(bi, bi + 2, bi + 1); };
      const rc2 = roofC.clone().multiplyScalar(0.93);
      quad(c0, c1, r1, r0, roofC); quad(c2, c3, r0, r1, rc2);
      if (gable) { // gable-end walls
        const g0 = P(-ob.hl, -ob.hs, y1), g1 = P(-ob.hl, ob.hs, y1), g2 = P(ob.hl, ob.hs, y1), g3 = P(ob.hl, -ob.hs, y1);
        tri(g0, P(-ob.hl, 0, y1 + rh), g1, wall); tri(g2, P(ob.hl, 0, y1 + rh), g3, wall);
      } else { tri(c1, c2, r1, rc2); tri(c3, c0, r0, roofC); }
      // flat ceiling over the walls (seen only through gaps, avoids see-through roofs)
      const bi = pos.length / 3; for (const p of pts) { pos.push(p[0], y1 - 0.01, p[1]); col.push(wall.r * 0.5, wall.g * 0.5, wall.b * 0.5); }
      for (const t of THREE.ShapeUtils.triangulateShape(pts.map(p => new THREE.Vector2(p[0], p[1])), [])) idx.push(bi + t[0], bi + t[2], bi + t[1]);
      continue;
    }
    const hip = pitched && pts.length <= 12;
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
  wg.setAttribute('position', new THREE.Float32BufferAttribute(wpos, 3)); wg.setAttribute('color', new THREE.Float32BufferAttribute(wcol, 3)); wg.setAttribute('lit', new THREE.Float32BufferAttribute(wlit, 1)); wg.setAttribute('wuv', new THREE.Float32BufferAttribute(wuv, 2));
  wg.computeBoundingSphere();
  const wm = new THREE.Mesh(wg, WINDOW_MAT); grp.add(wm);
  return grp;
}
