// Building extruder: Overture footprints -> walls + flat/hip roofs, merged per block.
import * as THREE from 'three';

function area2(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }

/** buildings: [{p:[[x,z]], y, h, roof, rc, wc}] in world metres. Returns a merged Mesh. */
export function buildBuildings(list, opts = {}) {
  const pos = [], col = [], idx = [];
  const wallDefault = new THREE.Color(opts.wall || 0xe6e0d2);
  const tmp = new THREE.Color();
  for (const b of list) {
    let pts = b.p; if (pts.length < 3) continue;
    if (area2(pts) < 0) pts = pts.slice().reverse(); // CCW in x,z
    const y0 = b.y - 0.5, h = Math.max(2.5, b.h), y1 = b.y + h;
    const wall = b.wc ? tmp.set('#' + b.wc.replace('#', '')).clone() : wallDefault;
    const roofC = new THREE.Color('#' + (b.rc || '9a9a9a'));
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
    const hip = (b.roof === 'hip' || b.roof === 'gable' || b.roof === 'pyramidal') && pts.length <= 12;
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
  return m;
}
