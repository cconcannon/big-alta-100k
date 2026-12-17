// City/street lights from the pipeline's per-mid-block light lists (derived from
// Overture road geometry), drawn as HDR point sprites, plus their reflections on
// the water (placed at the true specular point on the sea surface).
import * as THREE from 'three';

const VS = /* glsl */`
attribute vec4 la;  // intensity (cd), warmth 0..1, flicker seed, size
uniform float uExposure; uniform float uOn; uniform float uPx; uniform vec3 uCamPos; uniform float uHaze; uniform float uReflect; uniform float uTime;
varying vec3 vC; varying float vR;
#include <common>
#include <logdepthbuf_pars_vertex>
void main(){
  vec3 P = position;
  vec3 cam = uCamPos;
  float refl = 0.0;
  if (uReflect > 0.5) {
    // mirror image below the water plane y=0; find where the eye->mirror ray hits the plane
    vec3 M = vec3(P.x, -P.y, P.z);
    float k = cam.y / max(cam.y - M.y, 1e-3);
    P = cam + (M - cam) * k; P.y = 0.05;
    refl = 1.0;
  }
  float d = distance(P, cam);
  vec3 col = mix(vec3(1.0, 0.93, 0.82), vec3(1.0, 0.62, 0.26), la.y);
  float I = la.x * uOn;
  // apparent luminance: intensity spread over a sprite of ~2 px at this distance; haze extinction
  float omega = pow(uPx * 1.5, 2.0);
  float E = I / max(d * d, 25.0) * exp(-uHaze * d * 0.9);
  float L = E / omega;
  if (refl > 0.5) L *= 0.03 * (0.6 + 0.4 * sin(uTime * 1.7 + la.z * 40.0 + P.x * 0.05));
  vC = col * L * uExposure;
  float b = max(vC.r, max(vC.g, vC.b));
  float sz = clamp(1.2 + log2(1.0 + b) * 0.35, 1.2, 3.2) * la.w;
  vC /= max(1.0, sz * sz / 2.25);
  vC *= min(1.0, 3.0 / max(1e-6, max(vC.r, max(vC.g, vC.b)))); // limit bloom halo size
  vR = refl;
  gl_PointSize = sz * (refl > 0.5 ? 1.6 : 1.0);
  if (I <= 0.0) gl_PointSize = 0.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
  #include <logdepthbuf_vertex>
}`;
const FS = /* glsl */`
precision highp float;
varying vec3 vC; varying float vR;
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  if (vR > 0.5) q.x *= 3.0; // reflections: vertical streaks
  float a = exp(-dot(q, q) * 4.0);
  gl_FragColor = vec4(vC * a * 1.6, 1.0);
}`;

export function makeLightMaterial(uniforms, reflect) {
  return new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uReflect: { value: reflect ? 1 : 0 } },
    vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

/** {n, b64} -> Int16Array of n quads (little-endian) */
export function decodeLights(j) {
  const s = atob(j.b64), u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  const dv = new DataView(u8.buffer), a = new Int16Array(j.n * 4);
  for (let i = 0; i < a.length; i++) a[i] = dv.getInt16(i * 2, true);
  return a;
}

/** Build a Points object from arrays: pos [x,y,z]*, attr [cd, warmth, seed, size]* */
export function lightPoints(pos, attr, material) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('la', new THREE.Float32BufferAttribute(attr, 4));
  const p = new THREE.Points(g, material); p.frustumCulled = false; p.renderOrder = 5;
  return p;
}

export class CityLights {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.uniforms = { uExposure: app.terrain.uniforms.uExposure, uOn: { value: 1 }, uPx: { value: 0.001 }, uCamPos: { value: new THREE.Vector3() }, uHaze: app.terrain.uniforms.uHaze, uTime: app.terrain.uniforms.uTime };
    this.mat = makeLightMaterial(this.uniforms, false);
    this.matR = makeLightMaterial(this.uniforms, true);
    this.agg = [];
  }
  async load() {
    const man = this.app.man, size = man.mid.size;
    const pos = [], attr = [];
    const cells = new Map();
    for (const b of man.mid.blocks) {
      if (!b.lights) continue;
      let buf;
      try { const r = await fetch(`data/terrain/${b.name}.lights.json`); if (!r.ok) continue; buf = decodeLights(await r.json()); } catch (e) { continue; }
      const a = buf;
      const cx = (b.ix + 0.5) * size, cz = (b.iz + 0.5) * size;
      for (let i = 0; i < a.length; i += 4) {
        const x = cx + a[i] / 2, z = cz + a[i + 1] / 2, y = a[i + 2] / 4;
        const at = a[i + 3] & 0xffff, inten = at & 255, warm = (at >> 8) / 255;
        pos.push(x, y, z);
        // street light: ~ 8000 lm LED cobra-head -> ~1500 cd towards the horizon at grazing angles
        attr.push(inten / 255 * 450, warm, ((pos.length / 3) * 0.61803398875) % 1, 1);
        const key = `${Math.round(x / 1500)},${Math.round(z / 1500)}`;
        let c = cells.get(key); if (!c) { c = { x: 0, z: 0, w: 0, r: 0, g: 0, b: 0, n: 0 }; cells.set(key, c); }
        c.x += x; c.z += z; c.n++; c.w += inten; c.r += 1 - warm * 0.0; c.g += 0.93 - warm * 0.3; c.b += 0.82 - warm * 0.55;
      }
    }
    this.count = pos.length / 3;
    if (this.count) {
      this.points = lightPoints(pos, attr, this.mat);
      this.refl = lightPoints(pos, attr, this.matR);
      this.group.add(this.points, this.refl);
    }
    this.agg = [...cells.values()].map(c => ({ x: c.x / c.n, z: c.z / c.n, w: c.w, r: c.r / c.n, g: c.g / c.n, b: c.b / c.n }));
    this.lpKey = '';
  }
  update(t, L, p) {
    const cam = this.app.camera;
    this.uniforms.uCamPos.value.copy(cam.position);
    this.uniforms.uOn.value = L.lightsOn;
    this.uniforms.uPx.value = (cam.fov * Math.PI / 180) / Math.max(1, this.app.post.h);
    const key = `${Math.round(p.x / 400)},${Math.round(p.z / 400)}`;
    if (key !== this.lpKey) { this.lpKey = key; this.app.sky.setLightPollution({ x: Math.round(p.x / 400) * 400, z: Math.round(p.z / 400) * 400 }, this.agg); }
  }
}
