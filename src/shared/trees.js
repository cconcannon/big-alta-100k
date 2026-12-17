// Tree, shrub and understory models for instanced vegetation (stylised low-poly: noise-displaced
// crown masses with smooth, slightly up-bent normals). Every geometry is normalised to height 1 and
// crown radius ~1 (x/z) and carries vertex colours (linear albedo) plus `aPart` (0 wood, 1 foliage;
// the renderer lifts foliage out of the trail corridor). Three levels of detail per species:
//   hi  (near the camera)  ~250-700 triangles: trunk with bark striping, 4-8 icosphere crown masses
//   mid                    ~40-90 triangles: open 5-sided trunk, 2-3 coarse crown masses
//   far                    6-20 triangles: one spindle (conifers) or one lumpy ball (broadleaf)
// Albedos are linear reflectances. Foliage values sit near the top of measured ranges (conifer
// needles ~0.05-0.08 green, fresh broadleaf ~0.10-0.20) because the Lambert shading has no term for
// light transmitted through leaves (roughly as much again as is reflected for thin leaves).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function h3(x, y, z) { let n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return n - Math.floor(n); }
function vnoise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const s = (t) => t * t * (3 - 2 * t), u = s(xf), v = s(yf), w = s(zf);
  const L = (a, b, t) => a + (b - a) * t;
  const c = (i, j, k) => h3(xi + i, yi + j, zi + k);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v), L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w);
}
/** linear albedo triple -> THREE.Color (no colour-space conversion) */
const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

function colorize(g, c, jitter, topLight = 0, part = 1, stripes = 0) {
  const n = g.attributes.position.count, col = new Float32Array(n * 3), pa = new Float32Array(n).fill(part);
  const base = c.isColor ? c : new THREE.Color(c), p = g.attributes.position;
  let y0 = Infinity, y1 = -Infinity; for (let i = 0; i < n; i++) { y0 = Math.min(y0, p.getY(i)); y1 = Math.max(y1, p.getY(i)); }
  for (let i = 0; i < n; i++) {
    const v = vnoise(p.getX(i) * 9, p.getY(i) * 9, p.getZ(i) * 9);
    let k = (1 + (v - 0.5) * jitter * 2) * (1 + topLight * ((p.getY(i) - y0) / Math.max(1e-6, y1 - y0) - 0.5));
    // fibrous bark: vertical stripes (angle noise, stretched along the trunk)
    if (stripes) k *= 1 + stripes * (vnoise(Math.atan2(p.getZ(i), p.getX(i)) * 3.2, p.getY(i) * 2, 0.5) - 0.5) * 2;
    col[i * 3] = base.r * k; col[i * 3 + 1] = base.g * k; col[i * 3 + 2] = base.b * k;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aPart', new THREE.BufferAttribute(pa, 1));
  return g;
}

/** lumpy crown mass: ellipsoid radius r*(sx,sy,sz) at (x,y,z), noise amplitude amp, flattened base */
function blob(r, x, y, z, sx, sy, sz, c, rr, amp = 0.22, detail = 1, droop = 0) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position, nrm = new Float32Array(p.count * 3);
  const o = rr() * 50;
  for (let i = 0; i < p.count; i++) {
    const dx = p.getX(i), dy = p.getY(i), dz = p.getZ(i);
    const k = 1 + amp * (vnoise(dx * 2.2 + o, dy * 2.2, dz * 2.2) * 2 - 1) + amp * 0.5 * (vnoise(dx * 5 + o, dy * 5, dz * 5) * 2 - 1);
    let px = dx * k * sx * r, py = dy * k * sy * r, pz = dz * k * sz * r;
    if (py < -0.55 * sy * r) py = -0.55 * sy * r + (py + 0.55 * sy * r) * 0.25; // flatter underside
    py -= droop * (dx * dx + dz * dz) * sy * r; // drooping sprays (conifer tiers)
    p.setXYZ(i, px + x, py + y, pz + z);
    let nx = dx / sx, ny = dy / sy + 0.35, nz = dz / sz; const l = Math.hypot(nx, ny, nz);
    nrm[i * 3] = nx / l; nrm[i * 3 + 1] = ny / l; nrm[i * 3 + 2] = nz / l;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.deleteAttribute('uv');
  return colorize(g, c, 0.18, 0.35, 1);
}
function trunk(h, r0, r1, c, rr, lean = 0, x = 0, z = 0, seg = 6, hseg = 3, stripes = 0, flare = 0) {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg, hseg, true);
  g.translate(0, h / 2, 0);
  if (flare) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i), k = 1 + flare * Math.exp(-y / (h * 0.05)); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); } }
  if (lean) g.rotateZ(lean); g.translate(x, 0, z);
  g.deleteAttribute('uv');
  return colorize(g.index ? g.toNonIndexed() : g, c, 0.1, 0, 0, stripes);
}
/** a single cone (spindle) for distant conifers */
function cone(y0, y1, r, c, seg = 6) {
  const g = new THREE.ConeGeometry(r, y1 - y0, seg, 1, true); g.translate(0, (y0 + y1) / 2, 0); g.deleteAttribute('uv');
  const p = g.attributes.position, nrm = g.attributes.normal; for (let i = 0; i < nrm.count; i++) nrm.setY(i, nrm.getY(i) + 0.3);
  g.normalizeNormals();
  return colorize(g.index ? g.toNonIndexed() : g, c, 0.05, 0.3, 1);
}
function finish(parts) {
  const g = mergeGeometries(parts.map(p => (p.index ? p.toNonIndexed() : p)));
  g.computeBoundingSphere();
  return g;
}

// ------------------------------------------------------------------ albedos (linear)
// Bark: dull, low-chroma (field reflectances of dry bark are ~0.08-0.20 with r/b <= ~2): redwood
// red-brown, Douglas-fir grey-brown, oak / bay / alder grey; madrone is the one genuinely
// cinnamon-red bark, eucalyptus pale grey-tan with peeling strips.
const A = {
  rwBark: lin(0.105, 0.064, 0.050), rwLeaf: [lin(0.055, 0.105, 0.045), lin(0.05, 0.095, 0.04), lin(0.062, 0.112, 0.05)],
  dfBark: lin(0.085, 0.072, 0.062), dfLeaf: [lin(0.042, 0.085, 0.05), lin(0.048, 0.092, 0.055), lin(0.038, 0.078, 0.046)],
  bayBark: lin(0.12, 0.112, 0.098), bayLeaf: [lin(0.07, 0.11, 0.045), lin(0.078, 0.118, 0.05), lin(0.062, 0.1, 0.04)],
  madBark: lin(0.22, 0.10, 0.06), madLeaf: [lin(0.07, 0.13, 0.045), lin(0.08, 0.14, 0.05), lin(0.065, 0.12, 0.04)],
  alBark: lin(0.22, 0.215, 0.20), alLeaf: [lin(0.16, 0.26, 0.07), lin(0.14, 0.23, 0.06), lin(0.18, 0.27, 0.08)], // 21 March: fresh, half-open leaves
  oakBark: lin(0.11, 0.104, 0.095), oakLeaf: [lin(0.075, 0.12, 0.045), lin(0.09, 0.14, 0.05), lin(0.07, 0.11, 0.04)],
  wilBark: lin(0.14, 0.125, 0.10), wilLeaf: [lin(0.15, 0.22, 0.07), lin(0.17, 0.25, 0.08), lin(0.13, 0.20, 0.06)], // new leaves and catkins
  euBark: lin(0.30, 0.28, 0.24), euLeaf: [lin(0.12, 0.16, 0.10), lin(0.14, 0.18, 0.12), lin(0.11, 0.15, 0.09)],
  cyBark: lin(0.10, 0.075, 0.06), cyLeaf: [lin(0.042, 0.085, 0.032), lin(0.05, 0.095, 0.038), lin(0.04, 0.078, 0.03)],
  piBark: lin(0.09, 0.07, 0.055), piLeaf: [lin(0.05, 0.095, 0.042), lin(0.058, 0.105, 0.048), lin(0.046, 0.088, 0.04)],
  scrub: [lin(0.11, 0.135, 0.065), lin(0.095, 0.125, 0.055), lin(0.13, 0.15, 0.08), lin(0.10, 0.13, 0.06)],
  chap: [lin(0.075, 0.095, 0.05), lin(0.085, 0.10, 0.06), lin(0.07, 0.085, 0.045)], manz: lin(0.20, 0.07, 0.045),
  // blue blossom (Ceanothus thyrsiflorus) in March: dark glossy leaves under panicles of blue-violet
  // flowers; the flowers are small and only partly cover the bush, so they are a cast, not a coat
  ceanFl: lin(0.085, 0.085, 0.20), ceanLeaf: [lin(0.045, 0.075, 0.035), lin(0.05, 0.082, 0.04), lin(0.042, 0.07, 0.036)],
  fern: [lin(0.06, 0.13, 0.03), lin(0.07, 0.15, 0.035)], huck: [lin(0.045, 0.09, 0.035), lin(0.055, 0.10, 0.04), lin(0.09, 0.15, 0.05)],
};
const pick = (a, k) => a[k % a.length];

// ------------------------------------------------------------------ foliage masses
// A crown is built from many small noise-displaced lobes. For soft shading each lobe's normals are
// blended toward the normal of the whole crown envelope (a crown scatters light as a volume, so it
// shades like one rounded mass with small-scale relief, not like a cluster of hard balls), and the
// vertex colour carries a self-occlusion term: darker toward the inside and the underside of the
// envelope (light reaching inner leaves has passed through outer ones).
/** shading envelope: ellipsoid (x, y, z centre; ex, ey, ez semi-axes) or cone (kind 'cone': axis at x=z=0, apex ya, base yb, radius R) */
function envAt(env, x, y, z) {
  if (env.kind === 'cone') {
    const f = Math.min(1, Math.max(0, (env.ya - y) / (env.ya - env.yb))), rr = Math.max(1e-3, env.R * f), d = Math.hypot(x, z);
    const s = env.R / (env.ya - env.yb); // cone flank normal: radial + s * up
    const nx = d > 1e-4 ? x / d : 0, nz = d > 1e-4 ? z / d : 0, l = Math.hypot(1, s);
    return { n: [nx / l, s / l, nz / l], depth: Math.min(1.2, d / rr), up: f };
  }
  const dx = (x - env.x) / env.ex, dy = (y - env.y) / env.ey, dz = (z - env.z) / env.ez;
  const nx = dx / env.ex, ny = dy / env.ey, nz = dz / env.ez, l = Math.hypot(nx, ny, nz) || 1;
  return { n: [nx / l, ny / l, nz / l], depth: Math.min(1.2, Math.hypot(dx, dy, dz)), up: 0.5 - 0.5 * dy };
}
/** one foliage lobe. o: {r, x, y, z, sx, sy, sz, yaw, droop, amp, detail, c, env, wl, ao} */
function lobe(o, rr) {
  const g = new THREE.IcosahedronGeometry(1, o.detail ?? 0);
  const p = g.attributes.position, n = p.count, nrm = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const off = rr() * 50, amp = o.amp ?? 0.25, cy = Math.cos(o.yaw || 0), sy = Math.sin(o.yaw || 0), wl = o.wl ?? 0.35, ao = o.ao ?? 0.55;
  const base = o.c;
  for (let i = 0; i < n; i++) {
    const dx = p.getX(i), dy = p.getY(i), dz = p.getZ(i);
    const k = 1 + amp * (vnoise(dx * 2.2 + off, dy * 2.2, dz * 2.2) * 2 - 1) + amp * 0.5 * (vnoise(dx * 5 + off, dy * 5, dz * 5) * 2 - 1);
    let lx = dx * k * o.sx * o.r, ly = dy * k * o.sy * o.r, lz = dz * k * o.sz * o.r;
    if (ly < -0.55 * o.sy * o.r) ly = -0.55 * o.sy * o.r + (ly + 0.55 * o.sy * o.r) * 0.3; // flatter underside
    if (o.droop) { const u = Math.max(0, dx * k * 0.5 + 0.5); ly -= o.droop * u * u * o.r; } // spray tips hang down
    const x = o.x + lx * cy - lz * sy, z = o.z + lx * sy + lz * cy, y = o.y + ly;
    p.setXYZ(i, x, y, z);
    // lobe normal (rotated) blended with the envelope normal
    let nx = dx / o.sx, ny = dy / o.sy, nz = dz / o.sz; const ll = Math.hypot(nx, ny, nz); nx /= ll; ny /= ll; nz /= ll;
    const rnx = nx * cy - nz * sy, rnz = nx * sy + nz * cy;
    const e = o.env ? envAt(o.env, x, y, z) : { n: [rnx, ny, rnz], depth: 1, up: 0.5 };
    let fx = rnx * wl + e.n[0] * (1 - wl), fy = ny * wl + e.n[1] * (1 - wl), fz = rnz * wl + e.n[2] * (1 - wl); const fl = Math.hypot(fx, fy, fz) || 1;
    nrm[i * 3] = fx / fl; nrm[i * 3 + 1] = fy / fl; nrm[i * 3 + 2] = fz / fl;
    // colour: leaf-cluster noise, self-occlusion (inside / underside of the envelope darker)
    const v = vnoise(x * 3.1 + off, y * 3.1, z * 3.1);
    const occ = (1 - ao) + ao * Math.min(1, Math.pow(Math.min(1, e.depth), 1.6)) * (0.75 + 0.25 * (1 - Math.min(1, e.up)) * 2);
    let kk = (1 + (v - 0.5) * 0.36) * Math.min(1.15, occ);
    let r = base.r, gg = base.g, b = base.b;
    if (o.flower) { // flower panicles on the sunny outer surface
      const fv = vnoise(x * 6.5 + off * 2, y * 6.5, z * 6.5), w = Math.max(0, Math.min(1, (fv - 0.48) * 3.5)) * Math.max(0, fy / fl + 0.2) * o.flower.k;
      r += (o.flower.c.r - r) * w; gg += (o.flower.c.g - gg) * w; b += (o.flower.c.b - b) * w;
    }
    col[i * 3] = r * kk; col[i * 3 + 1] = gg * kk; col[i * 3 + 2] = b * kk;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  g.deleteAttribute('uv');
  return g;
}
/** a rounded crown mass: n lobes spread over ellipsoid env (Fibonacci pattern, skipping the
 *  underside), plus an inner core mass that closes the gaps. lr: lobe radius in units of env.ex */
function cluster(P, rr, env, n, lr, leaf, detail, o = {}) {
  const shade = o.shade || env, yMin = o.yMin ?? -0.45, rf = o.rf ?? 0.62;
  for (let i = 0; i < n; i++) {
    const yv = 1 - (1 - yMin) * (i + 0.5) / n, rxz = Math.sqrt(Math.max(0, 1 - yv * yv)), a = i * 2.39996 + rr() * 0.7;
    const j = 0.88 + rr() * 0.24, r = env.ex * lr * (0.8 + rr() * 0.4);
    P.push(lobe({ r, x: env.x + Math.cos(a) * rxz * env.ex * rf * j, y: env.y + yv * env.ey * rf * j, z: env.z + Math.sin(a) * rxz * env.ez * rf * j,
      sx: 1, sy: o.sy ?? 0.85, sz: 1, yaw: rr() * 6.28, amp: o.amp ?? 0.28, detail, c: pick(leaf, i + 1), env: shade, flower: o.flower }, rr));
  }
  if (o.core !== false) P.push(lobe({ r: 1, x: env.x, y: env.y, z: env.z, sx: env.ex * 0.74, sy: env.ey * 0.74, sz: env.ez * 0.74, amp: 0.22, detail: o.coreDetail ?? 0, c: leaf[0], env: shade, flower: o.flower }, rr));
}
/** keep foliage inside the pipeline's crown contract (pipeline/forest.py CROWN_EXT / CROWN_BASE):
 *  horizontal extent <= ext (units of r), lowest foliage >= base (units of h) */
function fit(P, ext, base) {
  let e = 0, b = 1, top = 0;
  for (const g of P) { const p = g.attributes.position, a = g.attributes.aPart; for (let i = 0; i < p.count; i++) if (a.getX(i) > 0.5) { e = Math.max(e, Math.hypot(p.getX(i), p.getZ(i))); b = Math.min(b, p.getY(i)); top = Math.max(top, p.getY(i)); } }
  const sx = e > ext ? ext / e : 1, sy = b < base ? (top - base) / (top - b) : 1;
  if (sx === 1 && sy === 1) return P;
  for (const g of P) { const p = g.attributes.position, a = g.attributes.aPart; for (let i = 0; i < p.count; i++) if (a.getX(i) > 0.5) { p.setX(i, p.getX(i) * sx); p.setZ(i, p.getZ(i) * sx); p.setY(i, top - (top - p.getY(i)) * sy); } }
  return P;
}
// median crown radius / height per species in the built data (r/h; instances scale x, z by r and y by h)
const ASP = { b: 0.32, m: 0.28, o: 0.45, a: 0.36, w: 0.47, e: 0.38, c: 0.43, p: 0.29 };
// crown contract from pipeline/forest.py, less a small margin
const EXT = { r: 1.08, d: 0.94, b: 1.01, m: 0.97, o: 1.06, a: 0.82, w: 1.01, e: 0.61, c: 0.81, p: 0.70 };
const BASE = { r: 0.15, d: 0.19, b: 0.35, m: 0.44, o: 0.37, a: 0.21, w: 0.32, e: 0.38, c: 0.36, p: 0.45 };

// ------------------------------------------------------------------ species builders, lod 0 hi / 1 mid
/** conifer crown: whorls of drooping branch sprays around the stem, with sky between the tiers
 *  (hi), or a stack of drooping discs (mid); shaded as one cone */
function conifer(lod, r, y0, y1, taper, rad0, leaf, tiers, sprays, thick, droop, k) {
  const P = [], env = { kind: 'cone', ya: y1 + 0.05, yb: y0 - 0.05, R: rad0 * 1.05 };
  const nt = lod ? Math.max(4, Math.round(tiers / 2.6)) : tiers;
  for (let t = 0; t < nt; t++) {
    const f = t / (nt - 1), y = y0 + f * (y1 - y0), R = (1 - f * taper) * rad0 * (0.85 + r() * 0.3);
    const dr = droop * (0.6 + 0.6 * (1 - f)); // lower branches hang more
    if (lod) {
      P.push(lobe({ r: R, x: 0, y, z: 0, sx: 1, sy: thick * 1.6 / R, sz: 1, yaw: r() * 6.28, droop: 0, amp: 0.3, detail: 0, c: pick(leaf, t), env, wl: 0.3 }, r));
      continue;
    }
    const m = Math.max(3, Math.round(sprays * (1 - 0.45 * f))), a0 = r() * 6.28;
    for (let s = 0; s < m; s++) {
      const a = a0 + (s + r() * 0.35) / m * 6.2832, L = R * (0.5 + r() * 0.1);
      P.push(lobe({ r: L, x: Math.cos(a) * L * 0.95, y, z: Math.sin(a) * L * 0.95, sx: 1, sy: thick / L, sz: 0.42 + r() * 0.12, yaw: a, droop: dr * 0.5, amp: 0.3, detail: 0, c: pick(leaf, t + s), env, wl: 0.35 }, r));
    }
  }
  P.push(lobe({ r: 0.05, x: 0, y: y1 + 0.02, z: 0, sx: 0.8, sy: 1.6, sz: 0.8, amp: 0.2, detail: 0, c: leaf[0], env, wl: 0.5 }, r)); // leader
  return fit(P, EXT[k], BASE[k]);
}
function redwood(lod, r) {
  // tall straight column, buttressed, fibrous red-brown bark bare for the lower part; narrow,
  // irregular spire of short drooping sprays with sky between them
  const P = [lod ? trunk(0.97, 0.15, 0.03, A.rwBark, r, 0, 0, 0, 5, 1) : trunk(0.97, 0.17, 0.025, A.rwBark, r, 0, 0, 0, 10, 5, 0.3, 0.5)];
  return finish(P.concat(conifer(lod, r, 0.42, 0.95, 0.8, 1.0, A.rwLeaf, 12, 5, 0.035, 0.32, 'r')));
}
function douglas(lod, r) {
  // conical, dense, lower branches retained, sprays sweep out and down; grey-brown furrowed bark
  const P = [lod ? trunk(0.9, 0.08, 0.02, A.dfBark, r, 0, 0, 0, 5, 1) : trunk(0.92, 0.085, 0.02, A.dfBark, r, 0, 0, 0, 8, 3, 0.2, 0.25)];
  return finish(P.concat(conifer(lod, r, 0.36, 0.95, 0.88, 0.95, A.dfLeaf, 10, 5, 0.045, 0.22, 'd')));
}
/** broadleaf crown: one or more rounded masses over the stems */
function broad(lod, r, envs, leaf, k, o = {}) {
  const P = [], shade = o.shade;
  // instances are scaled by (r, h, r): a lobe that should be round in metres has sy = r/h (species median)
  for (const e of envs) cluster(P, r, e, lod ? e.nm ?? 3 : e.n, lod ? e.lr * 1.4 : e.lr, leaf, lod ? 0 : 1, { shade: shade || e, sy: (e.sy ?? 0.85) * ASP[k], yMin: e.yMin, core: e.core, coreDetail: lod ? 0 : 1 });
  return fit(P, EXT[k], BASE[k]);
}
function bay(lod, r) {
  // bay laurel / tanoak: multi-stem, irregular billowing crown of several domes
  const P = [];
  for (let k = 0; k < (lod ? 2 : 3); k++) { const a = k * 2.1 + r(); P.push(trunk(0.5, 0.06, 0.03, A.bayBark, r, (0.18 + r() * 0.12) * (k % 2 ? 1 : -1), Math.cos(a) * 0.05, Math.sin(a) * 0.05, lod ? 4 : 6, lod ? 1 : 2)); }
  const shade = { x: 0, y: 0.64, z: 0, ex: 0.95, ey: 0.36, ez: 0.95 };
  return finish(P.concat(broad(lod, r, [
    { x: 0, y: 0.7, z: 0, ex: 0.62, ey: 0.3, ez: 0.62, n: 7, nm: 3, lr: 0.46 },
    { x: 0.42, y: 0.58, z: 0.18, ex: 0.45, ey: 0.24, ez: 0.45, n: 3, nm: 1, lr: 0.55, core: false },
    { x: -0.36, y: 0.6, z: -0.3, ex: 0.45, ey: 0.24, ez: 0.45, n: 3, nm: 1, lr: 0.55, core: false },
  ], A.bayLeaf, 'b', { shade })));
}
function madrone(lod, r) {
  // smooth cinnamon-red sinuous stems, rounded clustered crown
  const P = [];
  for (let k = 0; k < 2; k++) {
    const s = k ? 1 : -1;
    P.push(trunk(0.32, 0.065, 0.05, A.madBark, r, 0.28 * s, 0, 0, lod ? 4 : 7, lod ? 1 : 2, 0.08));
    if (!lod) P.push(trunk(0.3, 0.05, 0.025, A.madBark, r, -0.1 * s, -Math.sin(0.28 * s) * 0.32, 0, 6, 2, 0.08).translate(0, 0.3, 0));
  }
  return finish(P.concat(broad(lod, r, [{ x: 0, y: 0.72, z: 0, ex: 0.85, ey: 0.27, ez: 0.85, n: 10, nm: 4, lr: 0.39, sy: 0.8 }], A.madLeaf, 'm')));
}
function alder(lod, r) {
  // pale straight stem, open airy crown of fresh spring leaves (fewer, separated lobes)
  const P = [trunk(0.85, 0.06, 0.02, A.alBark, r, 0, 0, 0, lod ? 4 : 7, lod ? 1 : 3, 0.1)];
  return finish(P.concat(broad(lod, r, [{ x: 0, y: 0.62, z: 0, ex: 0.7, ey: 0.36, ez: 0.7, n: 9, nm: 3, lr: 0.36, yMin: -0.6 }], A.alLeaf, 'a')));
}
function eucalyptus(lod, r) {
  // blue gum: tall pale bole, open irregular crown of separate pendulous clumps
  const P = [trunk(0.62, 0.04, 0.02, A.euBark, r, 0, 0, 0, lod ? 4 : 6, lod ? 1 : 3, 0.25)];
  if (!lod) P.push(trunk(0.25, 0.018, 0.01, A.euBark, r, 0.35), trunk(0.25, 0.018, 0.01, A.euBark, r, -0.4));
  const shade = { x: 0, y: 0.72, z: 0, ex: 0.6, ey: 0.26, ez: 0.6 };
  return finish(P.concat(broad(lod, r, [
    { x: 0.02, y: 0.86, z: 0, ex: 0.36, ey: 0.15, ez: 0.36, n: 4, nm: 1, lr: 0.48, sy: 1.15 },
    { x: -0.3, y: 0.72, z: 0.12, ex: 0.3, ey: 0.14, ez: 0.3, n: 4, nm: 1, lr: 0.5, sy: 1.2, core: false },
    { x: 0.28, y: 0.7, z: -0.16, ex: 0.3, ey: 0.14, ez: 0.3, n: 4, nm: 1, lr: 0.5, sy: 1.2, core: false },
    { x: 0.1, y: 0.56, z: 0.3, ex: 0.24, ey: 0.11, ez: 0.24, n: 3, nm: 1, lr: 0.55, sy: 1.2, core: false },
  ], A.euLeaf, 'e', { shade })));
}
function cypress(lod, r) {
  // Monterey cypress: leaning trunk, wind-sheared flat-topped crown in broad horizontal layers
  const P = [trunk(0.45, 0.06, 0.03, A.cyBark, r, -0.18, 0, 0, lod ? 4 : 6, lod ? 1 : 3)];
  if (!lod) P.push(trunk(0.35, 0.035, 0.02, A.cyBark, r, -0.6, 0.02, 0));
  const shade = { x: 0.15, y: 0.66, z: 0, ex: 0.8, ey: 0.3, ez: 0.62 };
  return finish(P.concat(broad(lod, r, [
    { x: 0.08, y: 0.56, z: 0, ex: 0.72, ey: 0.13, ez: 0.55, n: 5, nm: 1, lr: 0.36, sy: 0.6 },
    { x: 0.2, y: 0.7, z: 0.04, ex: 0.62, ey: 0.12, ez: 0.48, n: 4, nm: 1, lr: 0.38, sy: 0.6, core: false },
    { x: 0.3, y: 0.83, z: -0.04, ex: 0.46, ey: 0.1, ez: 0.38, n: 4, nm: 1, lr: 0.42, sy: 0.6, core: false },
  ], A.cyLeaf, 'c', { shade })));
}
function pine(lod, r) {
  // Monterey pine: rounded-to-flat-topped irregular crown of dense clumps
  const P = [trunk(0.55, 0.05, 0.025, A.piBark, r, 0, 0, 0, lod ? 4 : 6, lod ? 1 : 3)];
  const shade = { x: 0, y: 0.72, z: 0, ex: 0.7, ey: 0.26, ez: 0.7 };
  return finish(P.concat(broad(lod, r, [
    { x: 0, y: 0.75, z: 0, ex: 0.5, ey: 0.2, ez: 0.5, n: 6, nm: 2, lr: 0.47 },
    { x: 0.3, y: 0.68, z: 0.12, ex: 0.32, ey: 0.15, ez: 0.32, n: 3, nm: 1, lr: 0.55, core: false },
    { x: -0.28, y: 0.7, z: -0.14, ex: 0.32, ey: 0.15, ez: 0.32, n: 3, nm: 1, lr: 0.55, core: false },
  ], A.piLeaf, 'p', { shade })));
}
function oak(lod, r) {
  // coast live oak: broad dense rounded crown on a short leaning trunk with spreading limbs
  const P = [trunk(0.42, 0.07, 0.04, A.oakBark, r, 0.15, 0, 0, lod ? 4 : 6, lod ? 1 : 3)];
  if (!lod) P.push(trunk(0.3, 0.035, 0.02, A.oakBark, r, -0.7, 0.03, 0).translate(0, 0.25, 0), trunk(0.3, 0.035, 0.02, A.oakBark, r, 0.9, 0.05, 0).translate(0, 0.22, 0));
  return finish(P.concat(broad(lod, r, [{ x: 0, y: 0.64, z: 0, ex: 0.92, ey: 0.32, ez: 0.88, n: 11, nm: 4, lr: 0.36, sy: 0.8 }], A.oakLeaf, 'o')));
}
function willow(lod, r) {
  const P = [trunk(0.35, 0.04, 0.02, A.wilBark, r, 0.3, 0, 0, lod ? 4 : 6, lod ? 1 : 3), trunk(0.35, 0.04, 0.02, A.wilBark, r, -0.3, 0, 0, lod ? 4 : 6, lod ? 1 : 3)];
  return finish(P.concat(broad(lod, r, [{ x: 0, y: 0.6, z: 0, ex: 0.92, ey: 0.32, ez: 0.82, n: 10, nm: 3, lr: 0.37, sy: 0.9 }], A.wilLeaf, 'w')));
}
const BUILD = { r: redwood, d: douglas, b: bay, m: madrone, o: oak, a: alder, w: willow, e: eucalyptus, c: cypress, p: pine };
const FAR = {
  r: () => finish([cone(0.3, 1.0, 0.75, A.rwLeaf[0], 5), cone(0.12, 0.5, 0.12, A.rwBark, 4)]),
  d: () => finish([cone(0.2, 1.0, 0.9, A.dfLeaf[0], 6)]),
  c: () => finish([blob(0.5, 0, 0.66, 0, 1.5, 0.5, 1.1, A.cyLeaf[0], rng(3), 0.15, 0)]),
  e: () => finish([blob(0.4, 0, 0.74, 0, 1.15, 0.65, 1.1, A.euLeaf[0], rng(4), 0.15, 0)]),
};
function farTree(k) {
  if (FAR[k]) return FAR[k]();
  const leaf = { b: A.bayLeaf, m: A.madLeaf, o: A.oakLeaf, a: A.alLeaf, w: A.wilLeaf, p: A.piLeaf }[k][0];
  return finish([blob(0.5, 0, 0.66, 0, k === 'o' || k === 'w' ? 1.5 : 1.2, 0.6, 1.3, leaf, rng(k.charCodeAt(0)), 0.15, 0)]);
}

/** -> { hi: {code: geometry}, mid: {...}, far: {...} } for the tree species codes */
export function treeGeometries(codes) {
  const out = { hi: {}, mid: {}, far: {} };
  codes.split('').forEach((k, i) => {
    out.hi[k] = BUILD[k](0, rng(11 + i * 13)); out.mid[k] = BUILD[k](1, rng(11 + i * 13)); out.far[k] = farTree(k);
  });
  return out;
}

// ------------------------------------------------------------------ shrubs and understory
function scrub(lod, r) {
  // coyote brush / sage: low rounded mound of small lobes
  const P = [];
  cluster(P, r, { x: 0, y: 0.5, z: 0, ex: 0.95, ey: 0.45, ez: 0.9 }, lod ? 4 : 13, lod ? 0.48 : 0.32, A.scrub, 0, { sy: 0.85, yMin: -0.35 });
  return finish(fitShrub(P));
}
function chaparral(lod, r, cean) {
  // manzanita / chamise: dense rounded mass over red-barked crooked stems; ceanothus: dark green
  // with a blue-violet flower cast on the sunny upper surface
  const P = [];
  if (!lod) for (let k = 0; k < 3; k++) P.push(trunk(0.35, 0.05, 0.02, A.manz, r, (k - 1) * 0.5, 0, 0, 4, 1));
  cluster(P, r, { x: 0, y: 0.52, z: 0, ex: 0.95, ey: 0.46, ez: 0.92 }, lod ? 4 : 14, lod ? 0.5 : 0.32, cean ? A.ceanLeaf : A.chap, 0,
    { sy: 0.9, yMin: -0.35, flower: cean ? { c: A.ceanFl, k: lod ? 0.45 : 0.6 } : null });
  return finish(fitShrub(P));
}
/** shrub models: horizontal extent <= 1.3 w (pipeline/forest.py SHRUB_EXT 1.35), height 1 */
function fitShrub(P) {
  let e = 0, top = 0;
  for (const g of P) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) { e = Math.max(e, Math.hypot(p.getX(i), p.getZ(i))); top = Math.max(top, p.getY(i)); } }
  const sx = Math.min(1, 1.3 / e), sy = 1 / top;
  for (const g of P) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) { p.setX(i, p.getX(i) * sx); p.setZ(i, p.getZ(i) * sx); p.setY(i, Math.max(0, p.getY(i)) * sy); } }
  return P;
}
function fern(lod) {
  // sword fern: rosette of arching fronds (double-sided strips)
  const pos = [], col = [], n = lod ? 6 : 12, seg = lod ? 2 : 4;
  for (let f = 0; f < n; f++) {
    const a = f / n * 6.283 + (f % 3) * 0.2, tilt = 0.55 + (f % 4) * 0.12, c = A.fern[f % 2];
    const ca = Math.cos(a), sa = Math.sin(a);
    const pt = (t, side) => { const L = t; const rr = Math.sin(tilt) * L, y = Math.cos(tilt) * L - 0.55 * L * L; const w = 0.09 * Math.sin(Math.PI * Math.min(1, t * 1.15)) * side; return [ca * rr - sa * w, Math.max(0.0, y) + 0.02, sa * rr + ca * w]; };
    for (let s = 0; s < seg; s++) {
      const t0 = s / seg * 1.05, t1 = (s + 1) / seg * 1.05;
      const a0 = pt(t0, -1), b0 = pt(t0, 1), a1 = pt(t1, -1), b1 = pt(t1, 1);
      pos.push(...a0, ...b0, ...a1, ...b0, ...b1, ...a1);
      for (let q = 0; q < 6; q++) col.push(c.r * (0.8 + 0.3 * t0), c.g * (0.8 + 0.3 * t0), c.b);
    }
  }
  let ym = 0; for (let i = 1; i < pos.length; i += 3) ym = Math.max(ym, pos[i]);
  for (let i = 1; i < pos.length; i += 3) pos[i] /= ym; // normalise to height 1
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3).fill(1), 1));
  g.computeVertexNormals();
  const nr = g.attributes.normal; for (let i = 0; i < nr.count; i++) { nr.setY(i, Math.abs(nr.getY(i)) + 0.6); } g.normalizeNormals();
  g.computeBoundingSphere();
  return g;
}
function huckle(lod, r) {
  // evergreen huckleberry / hazel / young bay: upright twiggy bush
  const P = [];
  if (!lod) P.push(trunk(0.6, 0.03, 0.015, A.bayBark, r, 0.15, 0, 0, 4, 1), trunk(0.55, 0.03, 0.015, A.bayBark, r, -0.2, 0, 0, 4, 1));
  cluster(P, r, { x: 0, y: 0.58, z: 0, ex: 0.7, ey: 0.42, ez: 0.7 }, lod ? 3 : 10, lod ? 0.55 : 0.36, A.huck, 0, { sy: 1.0, yMin: -0.5 });
  return finish(fitShrub(P));
}
/** -> { hi: {code: geometry}, mid: {...} } for the shrub codes ('sxnfu') */
export function shrubGeometries(codes) {
  const out = { hi: {}, mid: {} };
  const B = { s: (l) => scrub(l, rng(79)), x: (l) => chaparral(l, rng(83), false), n: (l) => chaparral(l, rng(89), true), f: (l) => fern(l), u: (l) => huckle(l, rng(97)) };
  for (const k of codes) { out.hi[k] = B[k](0); out.mid[k] = B[k](1); }
  return out;
}

/** horizontal extents (units of r) and lowest foliage (units of h) of a geometry, for pipeline/forest.py */
export function extents(g) {
  const p = g.attributes.position, a = g.attributes.aPart; let t = 0, c = 0, cb = 1;
  for (let i = 0; i < p.count; i++) { const d = Math.hypot(p.getX(i), p.getZ(i)); if (a.getX(i) < 0.5) t = Math.max(t, d); else { c = Math.max(c, d); cb = Math.min(cb, p.getY(i)); } }
  return { trunk: t, crown: c, base: cb };
}
