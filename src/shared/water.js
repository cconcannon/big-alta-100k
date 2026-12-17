// Procedural water: ocean/bay plane at the visual sea level and flat lagoon/lake
// polygons at their own level. Waves are a pure function of race time t.
import * as THREE from 'three';
import { SKY_GLSL } from '../engine/sky.js';
import { TERRAIN_GLSL } from '../engine/terrain.js';
import { SUNSHADOW_GLSL } from '../engine/sunshadow.js';
import { llToWorld } from '../engine/geo.js';

const VS = /* glsl */`
varying vec3 vW;
#include <common>
#include <logdepthbuf_pars_vertex>
uniform vec3 uCam;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
  #include <logdepthbuf_vertex>
}`;
const FS = /* glsl */`
precision highp float;
precision highp sampler2DArray;
varying vec3 vW;
uniform vec3 uCam;
uniform float uTime;
uniform vec3 uSunE;
uniform vec3 uSkyE;
uniform vec3 uGroundE;
uniform float uHaze;
uniform float uCalm;      // 0 open Pacific swell .. 1 calm lake
uniform float uDayF;
uniform float uLevel;     // water surface height (m)
uniform vec2 uBay;        // x of the Golden Gate (east of it: sheltered Bay), blend width
uniform vec3 uHeadPos; uniform vec3 uHeadDir; uniform vec4 uHead;
float headProfile(float c){ float a = acos(clamp(c, -1.0, 1.0)); return exp(-a * a / 0.08) + 0.05 * exp(-a * a / 0.6); }
${'${TERRAIN}'}
${SKY_GLSL}
${SUNSHADOW_GLSL}
#include <logdepthbuf_pars_fragment>
float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(h2(i), h2(i+vec2(1,0)), u.x), mix(h2(i+vec2(0,1)), h2(i+vec2(1,1)), u.x), u.y); }
// wind chop: value-noise octaves drifting with t (gradient), faded by screen footprint
vec2 waveGrad(vec2 p, float t, float fw){
  vec2 g = vec2(0.0); float a = 1.0, f = 0.05;
  for (int i = 0; i < 6; i++) {
    vec2 dir = vec2(cos(float(i) * 1.7 + 0.6), sin(float(i) * 1.7 + 0.6));
    vec2 q = p * f + dir * t * (0.35 + 0.18 * float(i));
    float e = 0.01;
    float n0 = vn(q), nx = vn(q + vec2(e, 0.0)), nz = vn(q + vec2(0.0, e));
    g += vec2(nx - n0, nz - n0) / e * a * f * (1.0 - smoothstep(0.15, 0.5, f * fw));
    a *= 0.62; f *= 2.1;
  }
  return g;
}
// Pacific swell from the WNW (~12 s, 1.2 m): sum of three long-crested trains (slopes only)
vec2 swellGrad(vec2 p, float t){
  vec2 g = vec2(0.0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float ang = 0.35 + 0.18 * fi;                     // travelling toward ESE (onshore)
    vec2 k = vec2(cos(ang), -sin(ang)) * (6.2832 / (180.0 - 45.0 * fi));
    float w = sqrt(9.81 * length(k));
    float A = 0.45 / (1.0 + fi);
    g += k * A * cos(dot(k, p) - w * t + fi * 2.1);
  }
  return g;
}
void main(){
  #include <logdepthbuf_fragment>
  vec3 V = uCam - vW; float dist = length(V); V /= dist;
  float fw = max(length(fwidth(vW.xz)), 1e-3);
  float calm = max(uCalm, smoothstep(uBay.x - uBay.y, uBay.x + uBay.y, vW.x) * 0.6);
  // depth below the surface from the terrain heightfield (shallows, shore tint, surf zone)
  float depth = uLevel - terrainHeight(vW.xz);
  vec2 g = waveGrad(vW.xz, uTime, fw) * mix(0.22, 0.05, calm);
  float shoal = smoothstep(14.0, 2.0, depth);
  g += swellGrad(vW.xz, uTime) * (1.0 - calm) * (1.0 + 1.5 * shoal) * 0.35;
  float fade = exp(-dist / 4000.0);
  vec3 N = normalize(vec3(-g.x * fade, 1.0, -g.y * fade));
  vec3 R = reflect(-V, N); R.y = abs(R.y) + 0.002;
  float cosT = max(dot(N, V), 0.0);
  float F = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
  vec3 refl = skyRadiance(normalize(R)) * uExposure;
  // sun glitter: Beckmann distribution of the unresolved slopes (Cox-Munk variance for a light breeze; calm on lakes)
  vec3 H = normalize(uSunDirW + V);
  float s2 = mix(0.022, 0.004, calm) + 0.02 * smoothstep(300.0, 3000.0, dist);
  float ch = max(dot(N, H), 1e-3), t2 = (1.0 - ch * ch) / (ch * ch);
  float D = exp(-t2 / s2) / (3.14159 * s2 * ch * ch * ch * ch);
  float Fs = 0.02 + 0.98 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  float sunVis = baTerrainSun(vW, 0.0) * baCastShadow(vW, vec3(0.0, 1.0, 0.0));
  vec3 glint = uSunE * Fs * D / (4.0 * max(dot(N, V), 0.05)) * step(0.0, uSunDirW.y) * sunVis;
  // water body: deep blue-green offshore; shallows show a sandy/olive bottom tint (lakes: tannin brown-green)
  vec3 Ein = (uSkyE * 0.6 + uSunE * max(uSunDirW.y, 0.0) * sunVis) / PI;
  vec3 deep = mix(vec3(0.010, 0.030, 0.040), vec3(0.012, 0.028, 0.022), uCalm);
  vec3 shallowC = mix(vec3(0.06, 0.09, 0.075), vec3(0.05, 0.06, 0.035), uCalm);
  vec3 body = mix(deep, shallowC, smoothstep(6.0, 0.3, depth) * uDayF) * Ein;
  // headlamp glint on nearby water
  vec3 hl = uHeadPos - vW; float hd = length(hl); hl /= hd;
  float spot = headProfile(dot(-hl, uHeadDir));
  vec3 Hh = normalize(hl + V);
  body += uHead.rgb * spot * (pow(max(dot(N, Hh), 0.0), 80.0) * 2.0 + 0.02) / max(hd * hd, 1.0);
  vec3 col = mix(body, refl, F) + glint;
  // surf zone (open coast only): breaking bands running onshore with the swell, foam lingering in the swash
  float surfZ = (1.0 - calm) * smoothstep(3.5, 0.6, depth) * smoothstep(-0.6, 0.2, depth) * uDayF;
  if (surfZ > 0.0) {
    float ph = depth * 0.9 + uTime / 12.0 + vn(vW.xz * 0.02) * 0.6;
    float band = smoothstep(0.75, 0.95, fract(ph)) * (0.6 + 0.4 * vn(vW.xz * 0.3 + uTime * 0.2));
    float swash = smoothstep(0.8, 0.05, depth) * (0.4 + 0.6 * vn(vW.xz * 0.8 - uTime * 0.3));
    float foam = clamp(max(band, swash) * surfZ, 0.0, 1.0) * mix(1.0, 0.6, smoothstep(0.0, 1.0, fw * 4.0));
    vec3 Ef = uSunE * max(uSunDirW.y, 0.0) * sunVis + uSkyE;
    col = mix(col, vec3(0.75) * Ef / PI, foam * 0.85);
  }
  float tau = uHaze * dist; float T = exp(-tau);
  vec3 vd = -V; vd.y = max(vd.y, 0.004);
  col = col * T + skyRadiance(normalize(vd)) * uExposure * (1.0 - T);
  gl_FragColor = vec4(col, 1.0);
}`;

export class Water {
  constructor(uniforms, defines = {}) {
    const gg = llToWorld(37.8199, -122.4783); // Golden Gate: Bay to the east is sheltered from the swell
    this.uniforms = { ...uniforms, uCalm: { value: 0 }, uLevel: { value: 0 }, uBay: { value: new THREE.Vector2(gg.x + 1500, 2500) } };
    const fs = FS.replace('${TERRAIN}', TERRAIN_GLSL);
    this.mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, defines, vertexShader: VS, fragmentShader: fs });
    this.defines = defines; this.fs = fs; this.lakeMats = new Map();
    // ocean: concentric rings, denser near the camera, follows the camera horizontally
    const g = new THREE.RingGeometry(0.001, 1, 64, 24);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i); const r = Math.hypot(x, y);
      const R = r < 1e-3 ? 0 : Math.pow(r, 3.2) * 200000; const s = r < 1e-3 ? 0 : R / r;
      pos.setXYZ(i, x * s, 0, -y * s);
    }
    g.computeBoundingSphere();
    this.ocean = new THREE.Mesh(g, this.mat);
    this.ocean.frustumCulled = false;
    this.ocean.renderOrder = 1;
    this.group = new THREE.Group();
    this.group.add(this.ocean);
    this.level = 0.0;
  }
  /** add a flat polygon of water (world x,z points) at height y */
  addPolygon(points, y) {
    const shape = new THREE.Shape(points.map(p => new THREE.Vector2(p[0], -p[1])));
    const g = new THREE.ShapeGeometry(shape); g.rotateX(-Math.PI / 2);
    // inland water (lagoons, lakes): calm, its own surface level; one material per level
    const key = Math.round(y * 10);
    let mat = this.lakeMats.get(key);
    if (!mat) { mat = new THREE.ShaderMaterial({ uniforms: { ...this.uniforms, uCalm: { value: 1 }, uLevel: { value: y } }, defines: this.defines, vertexShader: VS, fragmentShader: this.fs }); this.lakeMats.set(key, mat); }
    const m = new THREE.Mesh(g, mat); m.position.y = y + 0.02; m.renderOrder = 1;
    this.group.add(m); return m;
  }
  update(cam, t) {
    this.ocean.position.set(Math.round(cam.position.x / 50) * 50, this.level, Math.round(cam.position.z / 50) * 50);
    this.uniforms.uTime.value = t;
  }
}
