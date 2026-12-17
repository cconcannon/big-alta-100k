// Tree and shrub species for instanced vegetation. Each geometry is normalised to height 1 and
// crown radius ~1 (x/z), with vertex colours. Crowns are noise-displaced ellipsoids with smooth,
// slightly up-bent normals (soft, rounded foliage rather than faceted shards).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// smooth 3D value noise (deterministic; identical positions get identical displacement -> no cracks)
function h3(x, y, z) { let n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return n - Math.floor(n); }
function vnoise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const s = (t) => t * t * (3 - 2 * t), u = s(xf), v = s(yf), w = s(zf);
  const L = (a, b, t) => a + (b - a) * t;
  const c = (i, j, k) => h3(xi + i, yi + j, zi + k);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v), L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w);
}

function colorize(g, c, jitter, r, topLight = 0) {
  const n = g.attributes.position.count, col = new Float32Array(n * 3);
  const base = new THREE.Color(c), p = g.attributes.position;
  let y0 = Infinity, y1 = -Infinity; for (let i = 0; i < n; i++) { y0 = Math.min(y0, p.getY(i)); y1 = Math.max(y1, p.getY(i)); }
  for (let i = 0; i < n; i++) {
    const v = vnoise(p.getX(i) * 9, p.getY(i) * 9, p.getZ(i) * 9);
    const k = (1 + (v - 0.5) * jitter * 2) * (1 + topLight * ((p.getY(i) - y0) / Math.max(1e-6, y1 - y0) - 0.5));
    col[i * 3] = base.r * k; col[i * 3 + 1] = base.g * k; col[i * 3 + 2] = base.b * k;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** lumpy crown mass: ellipsoid radius r*(sx,sy,sz) at (x,y,z), noise amplitude amp, flattened base */
let DETAIL = 1;
function blob(r, x, y, z, sx, sy, sz, c, rr, amp = 0.22, detail = DETAIL) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position, nrm = new Float32Array(p.count * 3);
  const o = rr() * 50;
  for (let i = 0; i < p.count; i++) {
    let dx = p.getX(i), dy = p.getY(i), dz = p.getZ(i);
    const k = 1 + amp * (vnoise(dx * 2.2 + o, dy * 2.2, dz * 2.2) * 2 - 1) + amp * 0.5 * (vnoise(dx * 5 + o, dy * 5, dz * 5) * 2 - 1);
    let px = dx * k * sx * r, py = dy * k * sy * r, pz = dz * k * sz * r;
    if (py < -0.55 * sy * r) py = -0.55 * sy * r + (py + 0.55 * sy * r) * 0.25; // flatter underside
    p.setXYZ(i, px + x, py + y, pz + z);
    // smooth ellipsoid normal, bent up a little (foliage scatters light: soft terminator)
    let nx = dx / sx, ny = dy / sy + 0.35, nz = dz / sz; const l = Math.hypot(nx, ny, nz);
    nrm[i * 3] = nx / l; nrm[i * 3 + 1] = ny / l; nrm[i * 3 + 2] = nz / l;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.deleteAttribute('uv');
  return colorize(g, c, 0.18, rr, 0.35);
}
function trunk(h, r0, r1, c, rr, lean = 0, x = 0, z = 0) {
  const g = new THREE.CylinderGeometry(r1, r0, h, 6, 3, true);
  g.translate(0, h / 2, 0); if (lean) g.rotateZ(lean); g.translate(x, 0, z);
  g.deleteAttribute('uv');
  return colorize(g.index ? g.toNonIndexed() : g, c, 0.1, rr);
}
function finish(parts) {
  const g = mergeGeometries(parts.map(p => (p.index ? p.toNonIndexed() : p)));
  g.computeBoundingSphere();
  return g;
}

/** distant impostor: one 20-triangle lumpy crown (per-species colour) */
export function farGeometries() {
  const S = {}, cols = { e: 0x6f8466, c: 0x3b5532, p: 0x3e5a39, o: 0x52693f, w: 0x768f4e, s: 0x5c6a44 };
  for (const [k, c] of Object.entries(cols)) {
    const r = rng(k.charCodeAt(0));
    const g = k === 's' ? blob(0.6, 0, 0.4, 0, 1.3, 0.8, 1.3, c, r, 0.15, 0) : blob(0.5, 0, k === 'e' ? 0.72 : 0.62, 0, k === 'c' ? 1.5 : 1.15, k === 'e' ? 0.75 : 0.62, 1.1, c, r, 0.15, 0);
    S[k] = finish([g]);
  }
  return S;
}

/** detail: icosahedron subdivision of the crown blobs (1 near, 0 far) */
export function speciesGeometries(detail = 1) {
  DETAIL = detail;
  const S = {};
  let r = rng(11);
  // Eucalyptus (blue gum): tall pale trunk with forks, open drooping crown clumps in the top half
  S.e = finish([trunk(0.62, 0.04, 0.02, 0xc8bba4, r), trunk(0.25, 0.018, 0.01, 0xc8bba4, r, 0.35, 0, 0), trunk(0.25, 0.018, 0.01, 0xc8bba4, r, -0.4, 0, 0),
    blob(0.3, 0.05, 0.6, 0, 1.0, 1.15, 1.0, 0x6f8466, r, 0.3), blob(0.26, -0.3, 0.72, 0.15, 1, 1.1, 1, 0x7a8e6c, r, 0.3),
    blob(0.25, 0.3, 0.78, -0.18, 1, 1.1, 1, 0x687d5f, r, 0.3), blob(0.22, 0, 0.9, 0.2, 1, 0.9, 1, 0x80947a, r, 0.3), blob(0.2, 0.15, 0.5, 0.3, 1, 1, 1, 0x6a7f60, r, 0.3)]);
  r = rng(23);
  // Monterey cypress: dark, wind-sheared flat-topped crown, layered, swept to one side (leeward = +x)
  const cyp = [trunk(0.45, 0.06, 0.03, 0x5e4c3c, r, -0.18), trunk(0.35, 0.035, 0.02, 0x5e4c3c, r, -0.6, 0.02, 0)];
  for (let k = 0; k < 5; k++) {
    const y = 0.5 + k * 0.1, sx = 1.5 - k * 0.12;
    cyp.push(blob(0.42 - k * 0.03, 0.12 + k * 0.08, y, (r() - 0.5) * 0.4, sx, 0.42, 1.1, [0x3b5532, 0x415c36, 0x37502e][k % 3], r, 0.28));
  }
  S.c = finish(cyp);
  r = rng(37);
  // Monterey pine: irregular dome of clumps
  S.p = finish([trunk(0.55, 0.05, 0.025, 0x54453a, r),
    blob(0.42, 0, 0.68, 0, 1.2, 0.8, 1.2, 0x3e5a39, r), blob(0.32, 0.35, 0.8, 0.1, 1, 0.75, 1, 0x45623e, r), blob(0.3, -0.3, 0.85, -0.1, 1, 0.75, 1, 0x3b5636, r)]);
  r = rng(51);
  // Coast live oak / bay laurel: broad dense rounded crown on a short leaning trunk
  S.o = finish([trunk(0.42, 0.07, 0.04, 0x51463b, r, 0.15),
    blob(0.5, 0, 0.62, 0, 1.6, 0.85, 1.5, 0x52693f, r), blob(0.38, 0.5, 0.56, 0.2, 1.2, 0.8, 1.2, 0x5a7245, r), blob(0.38, -0.45, 0.62, -0.25, 1.2, 0.8, 1.2, 0x4c633b, r)]);
  r = rng(67);
  // Arroyo willow thicket: multi-stem, lighter green
  S.w = finish([trunk(0.35, 0.04, 0.02, 0x6e604a, r, 0.3), trunk(0.35, 0.04, 0.02, 0x6e604a, r, -0.3),
    blob(0.5, 0, 0.58, 0, 1.7, 0.9, 1.5, 0x768f4e, r), blob(0.4, 0.45, 0.5, 0.25, 1.2, 0.8, 1.2, 0x7f9955, r), blob(0.38, -0.45, 0.52, -0.2, 1.2, 0.8, 1.2, 0x6d8848, r)]);
  r = rng(79);
  // coastal scrub (coyote brush, sagebrush): cluster of low rounded mounds, dusty sage/olive
  const sc = [];
  const cols = [0x5f6d45, 0x56663e, 0x6b7650, 0x5a6a44];
  for (let k = 0; k < 5; k++) {
    const a = k * 2.4 + r(), d = k === 0 ? 0 : 0.35 + r() * 0.35;
    sc.push(blob(0.5 - k * 0.04, Math.cos(a) * d, 0.42 - k * 0.04, Math.sin(a) * d, 1.3, 0.85, 1.25, cols[k % 4], r, 0.25));
  }
  S.s = finish(detail > 0 ? sc : sc.slice(0, 3));
  DETAIL = 1;
  return S;
}
