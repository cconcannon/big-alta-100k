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
const A = {
  rwBark: lin(0.14, 0.066, 0.042), rwLeaf: [lin(0.055, 0.105, 0.045), lin(0.05, 0.095, 0.04), lin(0.062, 0.112, 0.05)],
  dfBark: lin(0.12, 0.09, 0.07), dfLeaf: [lin(0.042, 0.085, 0.05), lin(0.048, 0.092, 0.055), lin(0.038, 0.078, 0.046)],
  bayBark: lin(0.14, 0.12, 0.095), bayLeaf: [lin(0.07, 0.11, 0.045), lin(0.078, 0.118, 0.05), lin(0.062, 0.1, 0.04)],
  madBark: lin(0.36, 0.12, 0.05), madLeaf: [lin(0.07, 0.13, 0.045), lin(0.08, 0.14, 0.05), lin(0.065, 0.12, 0.04)],
  alBark: lin(0.30, 0.29, 0.26), alLeaf: [lin(0.16, 0.26, 0.07), lin(0.14, 0.23, 0.06), lin(0.18, 0.27, 0.08)], // 21 March: fresh, half-open leaves
  oakBark: lin(0.13, 0.11, 0.09), oakLeaf: [lin(0.075, 0.12, 0.045), lin(0.09, 0.14, 0.05), lin(0.07, 0.11, 0.04)],
  wilBark: lin(0.17, 0.14, 0.10), wilLeaf: [lin(0.15, 0.22, 0.07), lin(0.17, 0.25, 0.08), lin(0.13, 0.20, 0.06)], // new leaves and catkins
  euBark: lin(0.50, 0.45, 0.36), euLeaf: [lin(0.12, 0.16, 0.10), lin(0.14, 0.18, 0.12), lin(0.11, 0.15, 0.09)],
  cyBark: lin(0.12, 0.08, 0.055), cyLeaf: [lin(0.042, 0.085, 0.032), lin(0.05, 0.095, 0.038), lin(0.04, 0.078, 0.03)],
  piBark: lin(0.10, 0.07, 0.05), piLeaf: [lin(0.05, 0.095, 0.042), lin(0.058, 0.105, 0.048), lin(0.046, 0.088, 0.04)],
  scrub: [lin(0.11, 0.135, 0.065), lin(0.095, 0.125, 0.055), lin(0.13, 0.15, 0.08), lin(0.10, 0.13, 0.06)],
  chap: [lin(0.075, 0.095, 0.05), lin(0.085, 0.10, 0.06), lin(0.07, 0.085, 0.045)], manz: lin(0.25, 0.06, 0.035),
  ceanFl: lin(0.17, 0.19, 0.30), ceanLeaf: lin(0.05, 0.09, 0.04),
  fern: [lin(0.06, 0.13, 0.03), lin(0.07, 0.15, 0.035)], huck: [lin(0.045, 0.09, 0.035), lin(0.055, 0.10, 0.04), lin(0.09, 0.15, 0.05)],
};
const pick = (a, k) => a[k % a.length];

// ------------------------------------------------------------------ species builders, lod 0 hi / 1 mid
/** one conifer branch tier: a drooping, jagged-edged lens (lathe) of radius R and thickness t */
function tier(R, t, x, y, z, c, rr, seg = 8, droop = 0.5, jag = 0.3) {
  const prof = [[0.04, 0.35], [0.6, 0.12 - droop * 0.3], [1.0, -0.45 - droop], [0.55, -0.55 - droop * 0.4], [0.04, -0.35]];
  const pos = [], idx = [], o = rr() * 40;
  for (const [pr, py] of prof) {
    for (let s = 0; s < seg; s++) {
      const a = (s + (pr > 0.9 ? 0.5 : 0)) / seg * 6.2832, k = 1 + jag * (vnoise(Math.cos(a) * 1.6 + o, Math.sin(a) * 1.6, 0.3) * 2 - 1) * (pr > 0.3 ? 1 : 0);
      pos.push(x + Math.cos(a) * pr * R * k, y + py * t - (pr > 0.9 ? (k - 1) * t * 0.8 : 0), z + Math.sin(a) * pr * R * k);
    }
  }
  for (let j = 0; j < prof.length - 1; j++) for (let s = 0; s < seg; s++) {
    const a0 = j * seg + s, a1 = j * seg + (s + 1) % seg, b0 = (j + 1) * seg + s, b1 = (j + 1) * seg + (s + 1) % seg;
    idx.push(a0, b0, a1, a1, b0, b1);
  }
  let g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  g.computeVertexNormals(); g = g.toNonIndexed();
  return colorize(g, c, 0.2, 0.3, 1);
}
/** conifer crown: tiers of drooping branch layers with sky gaps between (hi), or a few stacked masses (mid) */
function conifer(lod, r, y0, y1, taper, rad0, leaf, tiers, thick) {
  const P = [];
  if (lod) {
    for (let k = 0; k < 3; k++) { const f = k / 2; P.push(blob((1 - f * taper) * rad0, 0, y0 + 0.08 + f * (y1 - y0 - 0.12), 0, 1.0, 0.55, 1.0, pick(leaf, k), r, 0.3, 0)); }
    return P;
  }
  for (let k = 0; k < tiers; k++) {
    const f = k / (tiers - 1), y = y0 + f * (y1 - y0), rad = (1 - f * taper) * rad0 * (0.9 + r() * 0.2);
    const a = r() * 6.28, off = 0.08 * rad;
    P.push(tier(rad, thick * (0.8 + 0.4 * r()), Math.cos(a) * off, y, Math.sin(a) * off, pick(leaf, k), r, 8, 0.25 + 0.25 * (1 - f)));
  }
  P.push(blob(0.1, 0, y1 + 0.03, 0, 0.8, 1.2, 0.8, leaf[0], r, 0.2, 0));
  return P;
}
function redwood(lod, r) {
  // tall straight column, buttressed, reddish fibrous bark bare for the lower third; narrow,
  // irregular crown of drooping sprays with gaps
  const P = [lod ? trunk(0.97, 0.15, 0.03, A.rwBark, r, 0, 0, 0, 5, 1) : trunk(0.97, 0.17, 0.025, A.rwBark, r, 0, 0, 0, 10, 5, 0.45, 0.5)];
  return finish(P.concat(conifer(lod, r, 0.45, 0.93, 0.78, 0.95, A.rwLeaf, 7, 0.06)));
}
function douglas(lod, r) {
  // conical, dense, lower branches retained; grey-brown furrowed bark
  const P = [lod ? trunk(0.9, 0.08, 0.02, A.dfBark, r, 0, 0, 0, 5, 1) : trunk(0.92, 0.085, 0.02, A.dfBark, r, 0, 0, 0, 8, 3, 0.25, 0.25)];
  return finish(P.concat(conifer(lod, r, 0.4, 0.93, 0.85, 0.9, A.dfLeaf, 7, 0.07)));
}
function bay(lod, r) {
  // multi-stem (bay laurel / tanoak), irregular billowing crown
  const P = [];
  for (let k = 0; k < (lod ? 2 : 3); k++) { const a = k * 2.1 + r(); P.push(trunk(0.5, 0.06, 0.03, A.bayBark, r, (0.18 + r() * 0.12) * (k % 2 ? 1 : -1), Math.cos(a) * 0.05, Math.sin(a) * 0.05, lod ? 4 : 6, lod ? 1 : 2)); }
  const n = lod ? 2 : 5;
  for (let k = 0; k < n; k++) {
    const a = k * 2.4 + r(), d = k === 0 ? 0 : 0.42;
    P.push(blob(k === 0 ? 0.62 : 0.45, Math.cos(a) * d, k === 0 ? 0.66 : 0.52 + r() * 0.3, Math.sin(a) * d, 1.15, 0.85, 1.15, pick(A.bayLeaf, k), r, 0.28, lod ? 0 : 1));
  }
  return finish(P);
}
function madrone(lod, r) {
  // smooth orange-red sinuous stems, rounded clustered crown
  const P = [];
  for (let k = 0; k < 2; k++) {
    const s = k ? 1 : -1;
    P.push(trunk(0.32, 0.065, 0.05, A.madBark, r, 0.28 * s, 0, 0, lod ? 4 : 7, lod ? 1 : 2, 0.08));
    if (!lod) P.push(trunk(0.3, 0.05, 0.025, A.madBark, r, -0.1 * s, -Math.sin(0.28 * s) * 0.32, 0, 6, 2, 0.08).translate(0, 0.3, 0));
  }
  const n = lod ? 2 : 4;
  for (let k = 0; k < n; k++) {
    const a = k * 2.6 + r(), d = k === 0 ? 0 : 0.45;
    P.push(blob(k === 0 ? 0.55 : 0.42, Math.cos(a) * d, 0.68 + r() * 0.14, Math.sin(a) * d, 1.2, 0.75, 1.2, pick(A.madLeaf, k), r, 0.3, lod ? 0 : 1));
  }
  return finish(P);
}
function alder(lod, r) {
  // pale straight stem, open airy crown of fresh spring leaves
  const P = [trunk(0.85, 0.06, 0.02, A.alBark, r, 0, 0, 0, lod ? 4 : 7, lod ? 1 : 3, 0.1)];
  const n = lod ? 2 : 5;
  for (let k = 0; k < n; k++) {
    const a = k * 2.3 + r(), d = k === 0 ? 0 : 0.38;
    P.push(blob(k === 0 ? 0.5 : 0.36, Math.cos(a) * d, 0.5 + k * 0.09, Math.sin(a) * d, 1.1, 0.95, 1.1, pick(A.alLeaf, k), r, 0.38, lod ? 0 : 1));
  }
  return finish(P);
}
function eucalyptus(lod, r) {
  const P = [trunk(0.62, 0.04, 0.02, A.euBark, r, 0, 0, 0, lod ? 4 : 6, lod ? 1 : 3)];
  if (!lod) P.push(trunk(0.25, 0.018, 0.01, A.euBark, r, 0.35), trunk(0.25, 0.018, 0.01, A.euBark, r, -0.4));
  const B = [[0.3, 0.05, 0.6, 0, 1.15], [0.26, -0.3, 0.72, 0.15, 1.1], [0.25, 0.3, 0.78, -0.18, 1.1], [0.22, 0, 0.9, 0.2, 0.9], [0.2, 0.15, 0.5, 0.3, 1]];
  B.slice(0, lod ? 3 : 5).forEach((b, k) => P.push(blob(b[0] * (lod ? 1.2 : 1), b[1], b[2], b[3], 1, b[4], 1, pick(A.euLeaf, k), r, 0.3, lod ? 0 : 1)));
  return finish(P);
}
function cypress(lod, r) {
  const P = [trunk(0.45, 0.06, 0.03, A.cyBark, r, -0.18, 0, 0, lod ? 4 : 6, lod ? 1 : 3)];
  if (!lod) P.push(trunk(0.35, 0.035, 0.02, A.cyBark, r, -0.6, 0.02, 0));
  const n = lod ? 3 : 5;
  for (let k = 0; k < n; k++) {
    const kk = lod ? k * 2 : k, y = 0.5 + kk * 0.1, sx = 1.5 - kk * 0.12;
    P.push(blob(0.42 - kk * 0.03, 0.12 + kk * 0.08, y, (r() - 0.5) * 0.4, sx, lod ? 0.6 : 0.42, 1.1, pick(A.cyLeaf, k), r, 0.28, lod ? 0 : 1));
  }
  return finish(P);
}
function pine(lod, r) {
  const P = [trunk(0.55, 0.05, 0.025, A.piBark, r, 0, 0, 0, lod ? 4 : 6, lod ? 1 : 3),
    blob(0.42, 0, 0.68, 0, 1.2, 0.8, 1.2, A.piLeaf[0], r, 0.22, lod ? 0 : 1), blob(0.32, 0.35, 0.8, 0.1, 1, 0.75, 1, A.piLeaf[1], r, 0.22, lod ? 0 : 1)];
  if (!lod) P.push(blob(0.3, -0.3, 0.85, -0.1, 1, 0.75, 1, A.piLeaf[2], r));
  return finish(P);
}
function oak(lod, r) {
  // coast live oak: broad dense rounded crown on a short leaning trunk (savanna oaks are the wide ones)
  const P = [trunk(0.42, 0.07, 0.04, A.oakBark, r, 0.15, 0, 0, lod ? 4 : 6, lod ? 1 : 3)];
  if (!lod) P.push(trunk(0.3, 0.035, 0.02, A.oakBark, r, -0.7, 0.03, 0).translate(0, 0.25, 0), trunk(0.3, 0.035, 0.02, A.oakBark, r, 0.9, 0.05, 0).translate(0, 0.22, 0));
  P.push(blob(0.5, 0, 0.62, 0, 1.6, 0.85, 1.5, A.oakLeaf[0], r, 0.22, lod ? 0 : 1), blob(0.38, 0.5, 0.56, 0.2, 1.2, 0.8, 1.2, A.oakLeaf[1], r, 0.22, lod ? 0 : 1));
  if (!lod) P.push(blob(0.38, -0.45, 0.62, -0.25, 1.2, 0.8, 1.2, A.oakLeaf[2], r));
  return finish(P);
}
function willow(lod, r) {
  const P = [trunk(0.35, 0.04, 0.02, A.wilBark, r, 0.3, 0, 0, lod ? 4 : 6, lod ? 1 : 3), trunk(0.35, 0.04, 0.02, A.wilBark, r, -0.3, 0, 0, lod ? 4 : 6, lod ? 1 : 3),
    blob(0.5, 0, 0.58, 0, 1.7, 0.9, 1.5, A.wilLeaf[0], r, 0.22, lod ? 0 : 1), blob(0.4, 0.45, 0.5, 0.25, 1.2, 0.8, 1.2, A.wilLeaf[1], r, 0.22, lod ? 0 : 1)];
  if (!lod) P.push(blob(0.38, -0.45, 0.52, -0.2, 1.2, 0.8, 1.2, A.wilLeaf[2], r));
  return finish(P);
}
const BUILD = { r: redwood, d: douglas, b: bay, m: madrone, o: oak, a: alder, w: willow, e: eucalyptus, c: cypress, p: pine };
const FAR = {
  r: () => finish([cone(0.3, 1.0, 0.75, A.rwLeaf[0], 5), cone(0.12, 0.5, 0.12, A.rwBark, 4)]),
  d: () => finish([cone(0.2, 1.0, 0.95, A.dfLeaf[0], 6)]),
  c: () => finish([blob(0.5, 0, 0.62, 0, 1.5, 0.62, 1.1, A.cyLeaf[0], rng(3), 0.15, 0)]),
  e: () => finish([blob(0.5, 0, 0.72, 0, 1.15, 0.75, 1.1, A.euLeaf[0], rng(4), 0.15, 0)]),
};
function farTree(k) {
  if (FAR[k]) return FAR[k]();
  const leaf = { b: A.bayLeaf, m: A.madLeaf, o: A.oakLeaf, a: A.alLeaf, w: A.wilLeaf, p: A.piLeaf }[k][0];
  return finish([blob(0.5, 0, 0.62, 0, k === 'o' || k === 'w' ? 1.5 : 1.2, 0.68, 1.3, leaf, rng(k.charCodeAt(0)), 0.15, 0)]);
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
  const P = [];
  for (let k = 0; k < (lod ? 3 : 5); k++) {
    const a = k * 2.4 + r(), d = k === 0 ? 0 : 0.35 + r() * 0.35;
    P.push(blob(0.5 - k * 0.04, Math.cos(a) * d, 0.42 - k * 0.04, Math.sin(a) * d, 1.3, 0.85, 1.25, pick(A.scrub, k), r, 0.25, lod ? 0 : 1));
  }
  return finish(P);
}
function chaparral(lod, r, cean) {
  // manzanita / chamise: dense rounded mass over red-barked crooked stems; ceanothus: blue bloom
  const P = [];
  if (!lod) for (let k = 0; k < 3; k++) P.push(trunk(0.35, 0.05, 0.02, A.manz, r, (k - 1) * 0.5, 0, 0, 4, 1));
  for (let k = 0; k < (lod ? 2 : 5); k++) {
    const a = k * 2.2 + r(), d = k === 0 ? 0 : 0.45 + r() * 0.2;
    const c = cean ? (k % 2 ? A.ceanFl : lin(0.07, 0.10, 0.06)) : pick(A.chap, k);
    P.push(blob(0.52 - k * 0.03, Math.cos(a) * d, 0.44 - k * 0.03, Math.sin(a) * d, 1.2, 0.95, 1.2, k === 0 && cean ? A.ceanLeaf : c, r, 0.3, lod ? 0 : 1));
  }
  return finish(P);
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
  for (let k = 0; k < (lod ? 2 : 4); k++) {
    const a = k * 2.5 + r(), d = k === 0 ? 0 : 0.35;
    P.push(blob(0.45 - k * 0.04, Math.cos(a) * d, 0.55 + k * 0.08, Math.sin(a) * d, 1.0, 1.0, 1.0, pick(A.huck, k), r, 0.32, lod ? 0 : 1));
  }
  return finish(P);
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
