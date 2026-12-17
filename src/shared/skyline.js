// San Francisco skyline + distant navigation lights, seen across the Golden Gate.
// Generic Overture footprints (pipeline: landmarks.skyline_sf) are extruded with lit
// windows; signature structures are procedural with their published dimensions.
import * as THREE from 'three';
import { buildBuildings } from './buildings.js';
import { structMaterial } from './structmat.js';
import { beacon, pattern } from './beacons.js';
import { llToWorld } from '../engine/geo.js';

// [lat, lon, base elevation m]
export const SF = {
  salesforce: [37.78975, -122.39687, 8, 326],     // 61 floors, 326 m to crown
  transamerica: [37.79518, -122.40278, 15, 260],  // pyramid 260 m incl. spire
  sutro: [37.75523, -122.45284, 254, 298],        // three-legged TV mast, 298 m
  coit: [37.80238, -122.40582, 82, 64],           // fluted column on Telegraph Hill
  alcatraz: [37.82652, -122.42228, 0, 41],        // island top ~41 m, light 65 m AMSL, Fl W 5s
  bonita: [37.81565, -122.52975, 30, 8],          // Point Bonita light: focal plane 38 m, Oc 4s
};

function excluded(p) {
  for (const k of ['salesforce', 'transamerica']) {
    const w = llToWorld(SF[k][0], SF[k][1]);
    if (Math.hypot(p[0][0] - w.x, p[0][1] - w.z) < 45) return true;
  }
  return false;
}

function salesforce(U) {
  const [lat, lon, y0, h] = SF.salesforce; const w = llToWorld(lat, lon);
  // tapering rounded square, 51 m at the base -> 36 m at the crown
  const g = new THREE.CylinderGeometry(18, 25.5, h - 30, 4, 1, false, Math.PI / 4); g.translate(0, (h - 30) / 2, 0);
  const crown = new THREE.CylinderGeometry(16, 18, 30, 4, 1, true, Math.PI / 4); crown.translate(0, h - 15, 0);
  const tower = new THREE.Mesh(g, structMaterial(U, { color: 0xb9bcbf, windows: true }));
  const cm = structMaterial(U, { color: 0xd8dade }); cm.userData.crown = true;
  const cr = new THREE.Mesh(crown, cm);
  const grp = new THREE.Group(); grp.add(tower, cr); grp.position.set(w.x, y0, w.z);
  grp.userData.towerMat = tower.material; grp.userData.crownMat = cm;
  return grp;
}
function transamerica(U) {
  const [lat, lon, y0, h] = SF.transamerica; const w = llToWorld(lat, lon);
  const body = new THREE.ConeGeometry(25, 212 / 0.82, 4, 1, false, Math.PI / 4); body.translate(0, 212 / 0.82 / 2, 0);
  const spire = new THREE.ConeGeometry(4, 64, 4); spire.translate(0, 205 + 32, 0);
  const m = structMaterial(U, { color: 0xe8e4da, windows: true });
  const grp = new THREE.Group(); grp.add(new THREE.Mesh(body, m), new THREE.Mesh(spire, structMaterial(U, { color: 0xf0ece4 })));
  grp.position.set(w.x, y0, w.z); grp.userData.mat = m;
  return grp;
}
function sutro(U) {
  const [lat, lon, y0, h] = SF.sutro; const w = llToWorld(lat, lon);
  const m = structMaterial(U, { color: 0xc8c4c0 });
  const grp = new THREE.Group();
  for (let k = 0; k < 3; k++) {
    const a = k * Math.PI * 2 / 3;
    const leg = new THREE.CylinderGeometry(1.2, 2.5, h * 0.9, 5); leg.translate(0, h * 0.45, 0);
    const lm = new THREE.Mesh(leg, m); lm.position.set(Math.cos(a) * 18, 0, Math.sin(a) * 18);
    lm.rotation.set(Math.sin(a) * 0.055, 0, -Math.cos(a) * 0.055); grp.add(lm);
  }
  // crossarm platforms (red/white) and masts
  for (const y of [h * 0.55, h * 0.78]) { const pl = new THREE.CylinderGeometry(20, 20, 3, 3); pl.translate(0, y, 0); grp.add(new THREE.Mesh(pl, structMaterial(U, { color: 0xb8352c }))); }
  grp.position.set(w.x, y0, w.z);
  // aviation lights: steady red at three levels, flashing at the top
  grp.userData.lights = [];
  for (const [y, fl] of [[h * 0.35, 0], [h * 0.62, 0], [h * 0.86, 0], [h + 2, 1]]) {
    const b = beacon(U, { color: 0xff2a10, candela: fl ? 2000 : 600 }); b.position.set(0, y, 0); b.userData.flash = fl; grp.add(b); grp.userData.lights.push(b);
  }
  return grp;
}
function coit(U) {
  const [lat, lon, y0, h] = SF.coit; const w = llToWorld(lat, lon);
  const g = new THREE.CylinderGeometry(5.5, 5.5, h, 16); g.translate(0, h / 2, 0);
  const m = structMaterial(U, { color: 0xe9e2d0, flute: true, fluteSpacing: 1.2, fluteDepth: 0.2 });
  const mesh = new THREE.Mesh(g, m); mesh.position.set(w.x, y0, w.z); mesh.userData.mat = m;
  return mesh;
}
function lighthouse(U, key, cd, kind, period, color = 0xffffff) {
  const [lat, lon, y0, h] = SF[key]; const w = llToWorld(lat, lon);
  const grp = new THREE.Group(); grp.position.set(w.x, y0, w.z);
  const g = new THREE.CylinderGeometry(2.2, 3, h, 8); g.translate(0, h / 2, 0);
  grp.add(new THREE.Mesh(g, structMaterial(U, { color: 0xeeeeea })));
  const b = beacon(U, { color, candela: cd }); b.position.set(0, (key === 'alcatraz' ? 65 : 38) - y0, 0);
  b.userData.kind = kind; b.userData.period = period; grp.add(b); grp.userData.beacon = b;
  return grp;
}

/** Landmark factory for the SF skyline group. */
export function buildSkyline(ctx) {
  const U = { ...ctx.uniforms, uPx: ctx.app.city.uniforms.uPx };
  const grp = new THREE.Group(); grp.name = 'sf-skyline';
  const winMat = structMaterial(U, { color: 0xbfb8ac, windows: true });
  grp.userData = { winMats: [winMat], beacons: [], flood: [] };
  fetch('./data/landmarks/skyline_sf.json').then(r => r.ok ? r.json() : null).then(j => {
    if (!j || !grp.parent && grp.userData.disposed) return;
    const list = j.buildings.filter(b => !excluded(b.p)).map(b => ({ p: b.p, y: b.y, h: b.h }));
    if (list.length) grp.add(buildBuildings(list, { material: winMat, windows: false }));
  }).catch(() => {});
  const sf = salesforce(U), ta = transamerica(U), su = sutro(U), co = coit(U);
  grp.add(sf, ta, su, co);
  grp.userData.winMats.push(sf.userData.towerMat, ta.userData.mat);
  grp.userData.sf = sf; grp.userData.coit = co; grp.userData.sutro = su;
  const alc = lighthouse(U, 'alcatraz', 120000, 'Fl', 5), bon = lighthouse(U, 'bonita', 60000, 'Oc', 4);
  grp.add(alc, bon); grp.userData.beacons.push(alc.userData.beacon, bon.userData.beacon);
  return grp;
}

export function updateSkyline(obj, st) {
  const L = st.L, E = L.exposure, on = L.lightsOn, t = st.t;
  for (const m of obj.userData.winMats) m.uniforms.uWin.value = 5 * E * on;     // ~5 cd/m2 lit office windows
  const sf = obj.userData.sf; sf.userData.crownMat.uniforms.uFlood.value.set(30 * E * on, 30 * E * on, 34 * E * on, 1);
  sf.userData.crownMat.uniforms.uFloodGeo.value.set(sf.position.y + 290, sf.position.y + 340, 200, 0);
  const cm = obj.userData.coit.userData.mat; cm.uniforms.uFlood.value.set(20 * E * on, 18 * E * on, 14 * E * on, 1);
  cm.uniforms.uFloodGeo.value.set(obj.userData.coit.position.y, obj.userData.coit.position.y + 70, 200, 0);
  for (const b of obj.userData.sutro.userData.lights) b.material.uniforms.uI.value = b.userData.cd * on * (b.userData.flash ? pattern('Fl', 2, t) : 1);
  for (const b of obj.userData.beacons) b.material.uniforms.uI.value = b.userData.cd * Math.max(on, 0.0) * pattern(b.userData.kind, b.userData.period, t);
}
