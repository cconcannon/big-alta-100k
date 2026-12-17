// Low-poly tree and shrub species for instanced vegetation. Each geometry is
// normalised to height 1 and crown radius 1 (x/z), with vertex colours.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function colorize(g, c, jitter, r) {
  const n = g.attributes.position.count, col = new Float32Array(n * 3);
  const base = new THREE.Color(c);
  for (let i = 0; i < n; i++) { const k = 1 + (r() - 0.5) * jitter; col[i * 3] = base.r * k; col[i * 3 + 1] = base.g * k; col[i * 3 + 2] = base.b * k; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function blob(r, x, y, z, sx, sy, sz, c, rr, detail = 0) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const k = 0.82 + rr() * 0.36; p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k); }
  g.scale(sx * r, sy * r, sz * r); g.translate(x, y, z);
  g.deleteAttribute('uv');
  return colorize(g.index ? g.toNonIndexed() : g, c, 0.25, rr);
}
function trunk(h, r0, r1, c, rr, lean = 0) {
  const g = new THREE.CylinderGeometry(r1, r0, h, 5, 1, true);
  g.translate(0, h / 2, 0); if (lean) g.rotateZ(lean);
  g.deleteAttribute('uv');
  return colorize(g.index ? g.toNonIndexed() : g, c, 0.15, rr);
}
function finish(parts) {
  const g = mergeGeometries(parts.map(p => { p.deleteAttribute('normal'); return p; }));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

export function speciesGeometries() {
  const S = {};
  let r = rng(11);
  // Eucalyptus (blue gum): tall pale trunk, ragged open crown in the top 55%
  S.e = finish([trunk(0.75, 0.035, 0.018, 0xb9ad98, r),
    blob(0.42, 0.05, 0.62, 0, 1.0, 0.9, 1.0, 0x5f7356, r), blob(0.36, -0.35, 0.74, 0.15, 1, 0.8, 1, 0x667a5a, r),
    blob(0.33, 0.32, 0.8, -0.2, 1, 0.85, 1, 0x5a6e51, r), blob(0.28, 0, 0.9, 0.2, 1, 0.8, 1, 0x6d8160, r)]);
  r = rng(23);
  // Monterey cypress: dark, wind-sheared flat-topped layered crown
  S.c = finish([trunk(0.45, 0.06, 0.03, 0x5a4a3c, r, 0.08),
    blob(0.5, 0, 0.62, 0, 1.6, 0.55, 1.4, 0x2c4228, r), blob(0.42, 0.45, 0.78, 0.1, 1.3, 0.45, 1.2, 0x334a2d, r),
    blob(0.38, -0.5, 0.72, -0.15, 1.3, 0.5, 1.1, 0x2a3f26, r), blob(0.3, 0.05, 0.9, 0, 1.4, 0.35, 1.2, 0x37502f, r)]);
  r = rng(37);
  // Monterey pine: irregular dome
  S.p = finish([trunk(0.55, 0.05, 0.025, 0x4e3f33, r),
    blob(0.45, 0, 0.66, 0, 1.2, 0.8, 1.2, 0x2f4a2e, r), blob(0.35, 0.35, 0.8, 0.1, 1, 0.7, 1, 0x35522f, r), blob(0.3, -0.3, 0.85, -0.1, 1, 0.7, 1, 0x2d462b, r)]);
  r = rng(51);
  // Coast live oak / bay laurel: broad dense rounded crown
  S.o = finish([trunk(0.4, 0.07, 0.04, 0x4b4036, r, 0.12),
    blob(0.55, 0, 0.6, 0, 1.6, 0.85, 1.5, 0x445c36, r), blob(0.4, 0.5, 0.55, 0.2, 1.2, 0.8, 1.2, 0x4b6439, r), blob(0.4, -0.45, 0.62, -0.25, 1.2, 0.8, 1.2, 0x3f5632, r)]);
  r = rng(67);
  // Arroyo willow thicket: multi-stem, light green, rounded
  S.w = finish([trunk(0.35, 0.04, 0.02, 0x6b5e48, r, 0.3), trunk(0.35, 0.04, 0.02, 0x6b5e48, r, -0.3),
    blob(0.5, 0, 0.58, 0, 1.7, 0.9, 1.5, 0x6b8a45, r), blob(0.4, 0.45, 0.5, 0.25, 1.2, 0.8, 1.2, 0x76944b, r), blob(0.38, -0.45, 0.52, -0.2, 1.2, 0.8, 1.2, 0x648241, r)]);
  r = rng(79);
  // coastal scrub (coyote brush / sage): low lumpy mound
  S.s = finish([blob(0.62, 0, 0.42, 0, 1.6, 1.0, 1.5, 0x4f5f36, r), blob(0.45, 0.5, 0.35, 0.3, 1.2, 0.9, 1.2, 0x5a6a3b, r), blob(0.42, -0.45, 0.34, -0.3, 1.2, 0.9, 1.2, 0x48572f, r)]);
  return S;
}
