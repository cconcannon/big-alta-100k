// Golden Gate Bridge, procedural, at its true position and orientation.
// Anchors: tower centres measured from water-level features in NAIP (pier fender /
// footing, not the relief-displaced deck): N 37.82551,-122.47931  S 37.81402,-122.47799
// (1,280 m apart, bearing 354.8 deg). Overture's bridge centreline runs ~7 m east of
// this axis (OSM traced from displaced imagery); the piers are the reference here.
import * as THREE from 'three';
import { structMaterial } from '../shared/structmat.js';
import { makeLightMaterial, lightPoints } from '../shared/citylights.js';
import { llToWorld } from '../engine/geo.js';

export const GGB = {
  north: [37.82551, -122.47931], south: [37.81402, -122.47799],
  mainSpan: 1280, sideSpan: 343, towerTop: 227, deckWidth: 27.4, cableSpacing: 27.4, cableD: 0.924, sag: 144,
  saddle: 220, suspenderStep: 15.24, trussDepth: 7.62,
  colour: 0xc0362c, // International Orange
};

/** roadway height (top of deck) along the axis s (m from south tower, + north) */
export function deckY(s) {
  if (s >= 0 && s <= 1280) { const f = s / 1280; return 69 + 12 * f * (1 - f); } // ~3 m camber
  if (s > 1280) return Math.min(76, 69 + (s - 1280) / 343 * 2 + Math.max(0, s - 1623) / 400 * 5);
  return Math.max(60, 69 + s / 343 * 3 + Math.min(0, s + 343) / 360 * 4);
}
function cableY(s) {
  const top = GGB.saddle;
  if (s >= 0 && s <= 1280) { const f = s / 1280 * 2 - 1; return top - GGB.sag * (1 - f * f); }
  // side spans: saddle -> anchorage pylon top (~ deck + 14) with a shallow sag
  const L = GGB.sideSpan; const a = s > 1280 ? (s - 1280) / L : -s / L; const end = deckY(s > 1280 ? 1280 + L : -L) + 14;
  return top + (end - top) * a - 18 * 4 * a * (1 - a);
}

export function bridgeFrame() {
  const N = llToWorld(...GGB.north), S = llToWorld(...GGB.south);
  const ux = (N.x - S.x) / 1280.12, uz = (N.z - S.z) / 1280.12;
  const L = Math.hypot(ux, uz);
  const u = new THREE.Vector3(ux / L, 0, uz / L);
  const w = new THREE.Vector3(-u.z, 0, u.x); // east for northbound
  const P = (s, off = 0, y = 0) => new THREE.Vector3(S.x + u.x * s + w.x * off, y, S.z + u.z * s + w.z * off);
  return { S, N, u, w, P };
}

function box(w, h, d) { return new THREE.BoxGeometry(w, h, d); }

/** Orient a geometry built in bridge-local coords (x = across/w, y = up, z = along/-u) into world. */
function placeLocal(geom, F, s, off, y) {
  const m = new THREE.Matrix4();
  const X = F.w.clone(), Y = new THREE.Vector3(0, 1, 0), Z = F.u.clone().negate();
  m.makeBasis(X, Y, Z);
  m.setPosition(F.P(s, off, y));
  geom.applyMatrix4(m);
  return geom;
}

function tower(F, s, mat, matDark) {
  const parts = [];
  const legX = GGB.cableSpacing / 2;
  // stepped leg sections: [y0, y1, across, along]
  const sec = [[0, 72, 10.4, 16.2], [72, 108, 9.4, 14.6], [108, 148, 8.5, 13.0], [148, 183, 7.6, 11.6], [183, 214, 6.8, 10.4], [214, 227, 6.2, 9.4]];
  for (const sx of [-1, 1]) for (const [y0, y1, a, l] of sec) {
    const g = box(a, y1 - y0, l); g.translate(0, (y0 + y1) / 2, 0);
    // inner faces stay vertical: shift so the inner face aligns at legX - 3.2
    parts.push(placeLocal(g, F, s, sx * (legX + (a - 10.4) / 2 * -0.0), 0));
  }
  // portal struts above the deck (Art Deco) and the deck-level strut, X bracing below
  const portals = [[60, 69, 9], [100, 112, 7], [140, 151, 6.5], [176, 186, 6], [207, 218, 5.5]];
  for (const [y0, y1, d] of portals) { const g = box(GGB.cableSpacing - 6, y1 - y0, d); g.translate(0, (y0 + y1) / 2, 0); parts.push(placeLocal(g, F, s, 0, 0)); }
  for (const [ya, yb] of [[12, 58]]) {
    const len = Math.hypot(GGB.cableSpacing - 8, yb - ya), ang = Math.atan2(yb - ya, GGB.cableSpacing - 8);
    for (const sg of [-1, 1]) { const g = box(len, 2.2, 3); g.rotateZ(sg * ang); g.translate(0, (ya + yb) / 2, 0); parts.push(placeLocal(g, F, s, 0, 0)); }
  }
  // tower-top caps (saddle housings)
  for (const sx of [-1, 1]) { const g = box(6.6, 3, 10); g.translate(0, 228.5, 0); parts.push(placeLocal(g, F, s, sx * legX, 0)); }
  const geom = mergeAll(parts);
  const m = new THREE.Mesh(geom, mat);
  return m;
}

function mergeAll(parts) {
  // simple merge of non-indexed copies
  let n = 0; const ps = parts.map(p => p.index ? p.toNonIndexed() : p);
  for (const p of ps) n += p.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3); let o = 0;
  for (const p of ps) { p.computeVertexNormals(); pos.set(p.attributes.position.array, o * 3); nor.set(p.attributes.normal.array, o * 3); o += p.attributes.position.count; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.computeBoundingSphere(); return g;
}

/** ribbon along the axis from s0..s1: offset across `off`, vertical extent [yTop - depth, yTop] */
function verticalRibbon(F, s0, s1, off, depth, step, yfn) {
  const pos = [], uvT = [], idx = [];
  const n = Math.max(2, Math.ceil((s1 - s0) / step) + 1);
  for (let i = 0; i < n; i++) {
    const s = s0 + (s1 - s0) * i / (n - 1), y = yfn(s);
    const a = F.P(s, off, y), b = F.P(s, off, y - depth);
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z); uvT.push(s - s0, 1, s - s0, 0);
    if (i) { const k = (i - 1) * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uvT', new THREE.Float32BufferAttribute(uvT, 2)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}
function horizontalRibbon(F, s0, s1, off0, off1, step, yfn) {
  const pos = [], idx = [];
  const n = Math.max(2, Math.ceil((s1 - s0) / step) + 1);
  for (let i = 0; i < n; i++) {
    const s = s0 + (s1 - s0) * i / (n - 1), y = yfn(s);
    const a = F.P(s, off0, y), b = F.P(s, off1, y);
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
    if (i) { const k = (i - 1) * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

export function buildBridge(ctx) {
  const U = ctx.uniforms, F = bridgeFrame();
  const group = new THREE.Group(); group.name = 'golden-gate-bridge';
  const axis = F.u.clone();
  const DS = THREE.DoubleSide;
  const orange = structMaterial(U, { color: GGB.colour, flute: true, axis, fluteSpacing: 1.5, fluteDepth: 0.22, side: DS });
  const orangeFlat = structMaterial(U, { color: GGB.colour, axis, side: DS });
  const trussMat = structMaterial(U, { color: GGB.colour, truss: true, axis, side: THREE.DoubleSide });
  const deckMat = structMaterial(U, { color: 0x3a3836, axis, side: DS });
  const concrete = structMaterial(U, { color: 0xb9b3a8, axis, side: DS });
  group.userData.mats = { orange, orangeFlat, trussMat, deckMat, concrete };
  // towers
  group.add(tower(F, 0, orange), tower(F, 1280, orange));
  // piers: south tower fender (elliptical), north pier at Lime Point
  const fen = new THREE.CylinderGeometry(1, 1, 9, 40); fen.scale(30, 1, 56); fen.translate(0, 3.5, 0);
  group.add(new THREE.Mesh(placeLocal(fen, F, 0, 0, 0), concrete));
  const np = box(44, 10, 30); np.translate(0, 3, 0); group.add(new THREE.Mesh(placeLocal(np, F, 1280, 0, 0), concrete));
  // deck: suspended structure s=-343..1623, approaches beyond
  const s0 = -720, s1 = 2010;
  const half = GGB.deckWidth / 2;
  group.add(new THREE.Mesh(horizontalRibbon(F, s0, s1, -half - 1.5, half + 1.5, 20, deckY), deckMat));            // roadway + sidewalks (top)
  const under = horizontalRibbon(F, s0, s1, half, -half, 20, (s) => deckY(s) - GGB.trussDepth);                     // bottom chord plane
  group.add(new THREE.Mesh(under, orangeFlat));
  for (const sx of [-1, 1]) {
    group.add(new THREE.Mesh(verticalRibbon(F, s0, s1, sx * half, GGB.trussDepth, 7.62, deckY), trussMat));         // stiffening trusses
    group.add(new THREE.Mesh(verticalRibbon(F, s0, s1, sx * (half + 1.5), 1.25, 20, (s) => deckY(s) + 1.2), orangeFlat)); // railings
  }
  // main + side span cables
  for (const sx of [-1, 1]) {
    const pts = []; for (let s = -GGB.sideSpan; s <= 1280 + GGB.sideSpan; s += 8) pts.push(F.P(s, sx * half, cableY(s)));
    const curve = new THREE.CatmullRomCurve3(pts);
    group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 260, GGB.cableD / 2 * 1.6, 6, false), orangeFlat));
  }
  // suspenders (instanced unit boxes)
  const susp = [];
  for (let s = -GGB.sideSpan + 15; s < 1280 + GGB.sideSpan - 10; s += GGB.suspenderStep) {
    if (Math.abs(s) < 10 || Math.abs(s - 1280) < 10) continue;
    for (const sx of [-1, 1]) { const top = cableY(s), bot = deckY(s); if (top - bot > 1.5) susp.push([s, sx * half, bot, top]); }
  }
  const im = new THREE.InstancedMesh(new THREE.BoxGeometry(0.28, 1, 0.28), orangeFlat, susp.length);
  const M = new THREE.Matrix4(), q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(F.w, new THREE.Vector3(0, 1, 0), F.u.clone().negate()));
  susp.forEach((v, i) => { const p = F.P(v[0], v[1], (v[2] + v[3]) / 2); M.compose(p, q, new THREE.Vector3(1, v[3] - v[2], 1)); im.setMatrixAt(i, M); });
  im.computeBoundingSphere();
  group.add(im);
  // anchorage pylons (concrete) at the ends of the side spans
  for (const s of [-GGB.sideSpan, 1280 + GGB.sideSpan]) {
    const g = box(36, 1, 24); const y = deckY(s) + 16; const base = s < 0 ? -2 : 40;
    g.scale(1, y - base, 1); g.translate(0, (y + base) / 2, 0);
    group.add(new THREE.Mesh(placeLocal(g, F, s, 0, 0), concrete));
  }
  // approach supports: steel bents on the north viaduct (to the hillside), concrete piers south
  const bents = [];
  for (let s = 1280 + GGB.sideSpan + 48; s < 1990; s += 48) bents.push(s);
  for (const s of bents) {
    const top = deckY(s) - GGB.trussDepth;
    for (const sx of [-1, 1]) {
      const gp = F.P(s, sx * (half - 2), 0);
      const ground = ctx.terrain.heightAt(gp.x, gp.z) - 1;
      if (top - ground < 3) continue;
      const g = box(2.4, top - ground, 3.2); g.translate(0, (top + ground) / 2, 0);
      group.add(new THREE.Mesh(placeLocal(g, F, s, sx * (half - 2), 0), orangeFlat));
    }
    const gb = box(GGB.deckWidth - 2, 2.2, 2.4); gb.translate(0, top - 1.1, 0); group.add(new THREE.Mesh(placeLocal(gb, F, s, 0, 0), orangeFlat));
    // cross bracing between legs
    const gp = F.P(s, 0, 0); const ground = ctx.terrain.heightAt(gp.x, gp.z);
    for (let y = top - 16; y > ground + 6; y -= 16) { const gx = box(GGB.deckWidth - 4, 1.0, 1.0); gx.translate(0, y, 0); group.add(new THREE.Mesh(placeLocal(gx, F, s, 0, 0), orangeFlat)); }
  }
  for (let s = -GGB.sideSpan - 60; s > -720; s -= 60) {
    const top = deckY(s) - GGB.trussDepth; const gp = F.P(s, 0, 0); const ground = Math.max(-2, ctx.terrain.heightAt(gp.x, gp.z) - 1);
    const g = box(GGB.deckWidth - 4, top - ground, 5); g.translate(0, (top + ground) / 2, 0); group.add(new THREE.Mesh(placeLocal(g, F, s, 0, 0), concrete));
  }
  // ---- night lights: roadway lamps, aviation beacons, traffic
  const lp = [], la = [];
  for (let s = -700; s <= 2000; s += 50) for (const sx of [-1, 1]) { const p = F.P(s + (sx > 0 ? 25 : 0), sx * (half + 0.5), deckY(s) + 9); lp.push(p.x, p.y, p.z); la.push(2600, 0.75, (s * 0.013) % 1, 1.1); }
  const roadLights = lightPoints(lp, la, makeLightMaterial(ctx.app.city.uniforms, false));
  const roadRefl = lightPoints(lp, la, makeLightMaterial(ctx.app.city.uniforms, true));
  group.add(roadLights, roadRefl);
  // aviation obstruction lights (steady red) on the tower tops and saddle housings
  const ap = [], aa = [];
  for (const s of [0, 1280]) for (const sx of [-1, 1]) for (const dz of [-4, 4]) { const p = F.P(s + dz, sx * GGB.cableSpacing / 2, 231); ap.push(p.x, p.y, p.z); aa.push(4000, 1, 0.5, 1.3); }
  const avMat = makeLightMaterial(ctx.app.city.uniforms, false);
  avMat.vertexShader = avMat.vertexShader.replace('vec3 col = mix(vec3(1.0, 0.93, 0.82), vec3(1.0, 0.62, 0.26), la.y);', 'vec3 col = vec3(1.0, 0.06, 0.03);');
  const av = lightPoints(ap, aa, avMat);
  av.material.uniforms = { ...av.material.uniforms, uOn: { value: 1 } }; // aviation lights stay on
  group.add(av);
  group.add(buildTraffic(ctx, F));
  group.userData.F = F;
  return group;
}

// Traffic on the bridge deck as a pure function of t: each car advances at constant
// speed around a closed loop of lanes; headlights white toward the viewer, tail lights red away.
function buildTraffic(ctx, F) {
  const N = 90, pos = new Float32Array(N * 2 * 3), seed = new Float32Array(N * 2 * 4);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('car', new THREE.BufferAttribute(seed, 4));
  for (let i = 0; i < N; i++) for (let k = 0; k < 2; k++) {
    const dir = i % 2 ? 1 : -1, lane = (i >> 1) % 3;
    seed.set([((i * 0.6180339887) % 1), dir, lane, k], (i * 2 + k) * 4);
  }
  const u = ctx.app.city.uniforms;
  const S = F.P(0, 0, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uExposure: u.uExposure, uCamPos: u.uCamPos, uPx: u.uPx, uTime: ctx.uniforms.uTime, uHaze: u.uHaze, uOn: { value: 1 },
      uS: { value: new THREE.Vector3(S.x, 0, S.z) }, uU: { value: F.u.clone() }, uW: { value: F.w.clone() } },
    vertexShader: /* glsl */`
      attribute vec4 car; uniform float uTime; uniform vec3 uS, uU, uW, uCamPos; uniform float uExposure, uPx, uHaze, uOn;
      varying vec3 vC;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      float deckY(float s){ if (s >= 0.0 && s <= 1280.0){ float f = s/1280.0; return 69.0 + 12.0*f*(1.0-f);} if (s > 1280.0) return min(76.0, 69.0 + (s-1280.0)/343.0*2.0 + max(0.0, s-1623.0)/400.0*5.0); return max(60.0, 69.0 + s/343.0*3.0 + min(0.0, s+343.0)/360.0*4.0); }
      void main(){
        float L = 2700.0, v = 24.0 + car.z * 2.5;               // ~ 55 mph
        float s = mod(car.x * L + car.y * v * uTime, L) - 700.0;
        float off = car.y * (2.2 + car.z * 3.6);                // right-hand traffic
        float k = car.w;                                         // 0 = front lamp pair, 1 = rear
        float ss = s + car.y * (k < 0.5 ? 2.0 : -2.0);
        vec3 P = uS + uU * ss + uW * off; P.y = deckY(ss) + 0.75;
        vec3 fwd = uU * car.y;
        vec3 toCam = normalize(uCamPos - P);
        float facing = dot(fwd, toCam);
        float vis = k < 0.5 ? smoothstep(-0.1, 0.4, facing) : smoothstep(-0.1, 0.4, -facing);
        vec3 col = k < 0.5 ? vec3(1.0, 0.95, 0.85) * 9000.0 : vec3(1.0, 0.04, 0.02) * 600.0;
        float d = distance(P, uCamPos);
        float L2 = (vis * uOn) / max(d*d, 25.0) * exp(-uHaze*d) / pow(uPx*1.5, 2.0);
        vC = col * L2 * uExposure;
        float b = max(vC.r, max(vC.g, vC.b));
        float sz = clamp(1.4 + log2(1.0 + b) * 0.6, 1.4, 6.0);
        vC /= max(1.0, sz*sz/2.0);
        vC *= min(1.0, 12.0 / max(1e-6, max(vC.r, max(vC.g, vC.b))));
        gl_PointSize = vis > 0.01 ? sz : 0.0;
        if (s > 1990.0 || s < -690.0) gl_PointSize = 0.0;
        gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */`precision highp float; varying vec3 vC;
      #include <logdepthbuf_pars_fragment>
      void main(){
        #include <logdepthbuf_fragment>
        vec2 q = gl_PointCoord*2.0-1.0; gl_FragColor = vec4(vC * exp(-dot(q,q)*2.5) * 1.6, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const p = new THREE.Points(g, mat); p.frustumCulled = false; p.renderOrder = 6;
  return p;
}

/** per-frame update: floodlights and lamps follow the light state */
export function updateBridge(obj, st) {
  const L = st.L, E = L.exposure;
  const m = obj.userData.mats;
  // tower floodlights: ~25 cd/m2 at the base fading upward (warm white on orange paint)
  const fl = 22 * E * L.lightsOn;
  m.orange.uniforms.uFlood.value.set(1.0 * fl, 0.85 * fl, 0.62 * fl, 1);
  m.orange.uniforms.uFloodGeo.value.set(0, 232, 140, 0);
  m.orangeFlat.uniforms.uFlood.value.set(0.9 * fl * 0.02, 0.75 * fl * 0.02, 0.55 * fl * 0.02, 1);
  m.orangeFlat.uniforms.uFloodGeo.value.set(40, 120, 60, 0);
  m.trussMat.uniforms.uFlood.value.set(fl * 0.05, fl * 0.04, fl * 0.03, 1);
  m.trussMat.uniforms.uFloodGeo.value.set(50, 90, 40, 0);
  m.deckMat.uniforms.uFlood.value.set(fl * 0.15, fl * 0.12, fl * 0.08, 1);
  m.deckMat.uniforms.uFloodGeo.value.set(60, 90, 50, 0);
  for (const c of obj.children) if (c.isPoints && c.material.uniforms.uOn && c.material.uniforms.uOn !== st.app.city.uniforms.uOn && c.material.uniforms.uOn.value !== undefined && c.material.uniforms.uS) c.material.uniforms.uOn.value = Math.max(0.15, L.lightsOn);
}
