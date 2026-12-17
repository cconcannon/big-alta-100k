// Segment 6: Azalea Hill to Glen Drive (km 62.5 - 76.9).
import { structMaterial } from '../shared/structmat.js';
// Places: every name is an Overture feature at that km of the course (release 2026-12-16.0), see the comments.
export const segment = {
  id: 'seg06', name: 'Azalea Hill to Glen Drive', km: [62.5, 76.9],
  places: [
    { km: [62.50, 62.62], name: 'Fairfax-Bolinas Road at Azalea Hill' },    // road crossed km 62.55; 'Mount Tam Watershed Trailhead' parking km 62.53
    { km: [62.62, 65.06], name: 'Mount Tamalpais Watershed' },              // protected area, km 57.0-69.4 (Pine Mountain Fire Road)
    { km: [65.06, 66.00], name: 'San Geronimo Ridge' },                     // San Geronimo Ridge Road, km 65.06-67.36
    { km: [66.00, 66.30], name: 'Sargent Cypress Forest' },                 // place 23 m from km 66.15
    { km: [66.30, 67.39], name: 'San Geronimo Ridge' },
    { km: [67.39, 69.94], name: 'Gary Giacomini Open Space Preserve' },     // nature reserve, km 65.56-69.87
    { km: [69.94, 73.10], name: 'White Hill Open Space Preserve' },         // protected area, km 69.94-73.16
    { km: [73.10, 73.30], name: "Sir Francis Drake Boulevard, White's Hill" }, // SFD (bridge) at km 73.16; place 'Brown Bridge @ Top Of White's Hill' 47 m from km 73.26
    { km: [73.30, 76.85], name: 'Loma Alta Open Space Preserve' },          // protected area, km 73.16-81.27 (Old Railroad Grade down to Fairfax)
    { km: [76.85, 76.90], name: 'Glen Drive, Fairfax' },                    // Glen Fire Road trailhead (aid station, see segments/index.js)
  ],
  landmarks() {
    return [{ id: 'sfd-whites-hill-bridge', x: SFD.pts[7][0], z: SFD.pts[7][1], viewRange: 2500, create: buildSfdBridge }];
  },
};

// Sir Francis Drake Boulevard bridge at White's Hill (km 73.1-73.2). The course runs beneath it in the
// ravine: Overture marks the road `is_bridge` (level 1) over 134.7 m (fractions 0.5111-0.5679 of segment
// along SFD), and the 1 m lidar bare-earth under that span is 6-10 m below the road at both ends (the
// deck was classified out). Centreline: Overture, 15 points. Deck heights: lidar ground at the two
// abutments (165.9 m south, 155.1 m north), straight between. Width 13 m: asphalt extent across the deck
// in NAIP. A 1.2 m slab with 0.8 m concrete parapets on plain two-column bents; the real pier positions
// and railings are not in the data, so the bents are evenly spaced and kept clear of the course.
const SFD = {
  pts: [[-6453.9, -7094.0], [-6449.7, -7085.3], [-6445.5, -7076.6], [-6442.6, -7067.5], [-6439.9, -7058.3], [-6437.2, -7049.0], [-6434.5, -7039.8], [-6431.8, -7030.5], [-6429.1, -7021.3], [-6426.4, -7012.1], [-6423.7, -7002.8], [-6421.1, -6993.6], [-6418.4, -6984.3], [-6415.7, -6975.1], [-6413.0, -6965.8]],
  y0: 165.9, y1: 155.1, w: 13.0, slab: 1.2, parapet: 0.8, pw: 0.3,
};

function buildSfdBridge(ctx) {
  const { THREE } = ctx;
  const P = SFD.pts, n = P.length;
  const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const L = cum[n - 1];
  const pos = [], idx = [];
  // cross-section (offset across, height above deck top), closed loop: slab + both parapets
  const hw = SFD.w / 2, s = SFD.slab, ph = SFD.parapet, pw = SFD.pw;
  const sec = [[-hw, -s], [hw, -s], [hw, ph], [hw - pw, ph], [hw - pw, 0], [-hw + pw, 0], [-hw + pw, ph], [-hw, ph]];
  const m = sec.length;
  for (let i = 0; i < n; i++) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
    const nx = -tz, nz = tx, y = SFD.y0 + (SFD.y1 - SFD.y0) * cum[i] / L;
    for (const [o, h] of sec) pos.push(P[i][0] + nx * o, y + h, P[i][1] + nz * o);
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < m; k++) {
    const a = i * m + k, b = i * m + (k + 1) % m, c = a + m, d = b + m;
    idx.push(a, c, b, b, c, d);
  }
  // end caps
  for (const i of [0, n - 1]) { const o = i * m; for (let k = 1; k < m - 1; k++) i === 0 ? idx.push(o, o + k + 1, o + k) : idx.push(o, o + k, o + k + 1); }
  // bents: two columns and a cap beam at five evenly spaced stations (22 m apart). The real pier positions are
  // not in the data; a bent is left out where it would stand within 5 m of the course or the deck is under 2 m up.
  const box = (cx, cz, ax, az, hl, hwid, y0, y1) => { // oriented box: half-length hl along (ax, az), half-width hwid across
    const bx = -az, bz = ax, V = [];
    for (const y of [y0, y1]) for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) V.push([cx + ax * hl * u + bx * hwid * v, y, cz + az * hl * u + bz * hwid * v]);
    for (const q of [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [4, 5, 6, 7], [3, 2, 1, 0]]) { // own vertices per face: flat shading
      const o = pos.length / 3; for (const j of q) pos.push(...V[j]);
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
  };
  const C = ctx.course, dC = 73160, near = [];
  if (C) for (let d = dC - 80; d <= dC + 80; d += 2) { const q = C.at(d); near.push([q.x, q.z]); }
  const clear = (x, z) => near.every(q => Math.hypot(q[0] - x, q[1] - z) > 5);
  for (let k = 1; k <= 5; k++) {
    const sK = L * k / 6; let i = 1; while (i < n - 1 && cum[i] < sK) i++;
    const f = (sK - cum[i - 1]) / (cum[i] - cum[i - 1]), x = P[i - 1][0] + (P[i][0] - P[i - 1][0]) * f, z = P[i - 1][1] + (P[i][1] - P[i - 1][1]) * f;
    let tx = P[i][0] - P[i - 1][0], tz = P[i][1] - P[i - 1][1]; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
    const nx = -tz, nz = tx, soffit = SFD.y0 + (SFD.y1 - SFD.y0) * sK / L - s, off = SFD.w * 0.32;
    const cols = [-1, 1].map(e => [x + nx * off * e, z + nz * off * e]);
    const ground = cols.map(c => ctx.terrain.heightAt(c[0], c[1]));
    if (!cols.every(c => clear(c[0], c[1])) || soffit - Math.max(...ground) < 2) continue;
    cols.forEach((c, j) => box(c[0], c[1], tx, tz, 0.6, 0.6, ground[j] - 5, soffit - 1));
    box(x, z, nx, nz, SFD.w * 0.42, 0.7, soffit - 1, soffit);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, structMaterial(ctx.uniforms, { color: 0xb5b0a6, side: THREE.DoubleSide }));
  mesh.castShadow = true; mesh.receiveShadow = true;
  const grp = new THREE.Group(); grp.add(mesh); return grp;
}
