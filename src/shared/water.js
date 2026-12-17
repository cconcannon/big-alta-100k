// Procedural water: ocean/bay plane at the visual sea level and flat lagoon/lake
// polygons at their own level. Waves are a pure function of race time t.
import * as THREE from 'three';
import { SKY_GLSL } from '../engine/sky.js';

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
varying vec3 vW;
uniform vec3 uCam;
uniform float uTime;
uniform vec3 uSunE;
uniform vec3 uSkyE;
uniform float uHaze;
uniform float uCalm;
uniform vec3 uHeadPos; uniform vec3 uHeadDir; uniform vec4 uHead;
float headProfile(float c){ float a = acos(clamp(c, -1.0, 1.0)); return exp(-a * a / 0.08) + 0.05 * exp(-a * a / 0.6); }

${SKY_GLSL}
#include <logdepthbuf_pars_fragment>
float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(h2(i), h2(i+vec2(1,0)), u.x), mix(h2(i+vec2(0,1)), h2(i+vec2(1,1)), u.x), u.y); }
vec2 waveGrad(vec2 p, float t){
  vec2 g = vec2(0.0); float a = 1.0, f = 0.05;
  for (int i = 0; i < 6; i++) {
    vec2 dir = vec2(cos(float(i) * 1.7 + 0.6), sin(float(i) * 1.7 + 0.6));
    vec2 q = p * f + dir * t * (0.35 + 0.18 * float(i));
    float e = 0.01;
    float n0 = vn(q), nx = vn(q + vec2(e, 0.0)), nz = vn(q + vec2(0.0, e));
    g += vec2(nx - n0, nz - n0) / e * a * f;
    a *= 0.62; f *= 2.1;
  }
  return g;
}
void main(){
  #include <logdepthbuf_fragment>
  vec3 V = uCam - vW; float dist = length(V); V /= dist;
  vec2 g = waveGrad(vW.xz, uTime) * mix(0.22, 0.06, uCalm);
  float fade = exp(-dist / 4000.0);
  vec3 N = normalize(vec3(-g.x * fade, 1.0, -g.y * fade));
  vec3 R = reflect(-V, N); R.y = abs(R.y) + 0.002;
  float cosT = max(dot(N, V), 0.0);
  float F = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
  vec3 refl = skyRadiance(normalize(R)) * uExposure;
  // sun glitter
  vec3 H = normalize(uSunDirW + V);
  float spec = pow(max(dot(N, H), 0.0), 900.0) * 60.0 * step(0.0, uSunDirW.y);
  refl += uSunE * spec;
  vec3 deep = vec3(0.010, 0.030, 0.040);
  vec3 body = deep * (uSkyE * 0.6 + uSunE * max(uSunDirW.y, 0.0)) / PI;
  // headlamp glint on nearby water
  vec3 hl = uHeadPos - vW; float hd = length(hl); hl /= hd;
  float spot = headProfile(dot(-hl, uHeadDir));
  vec3 Hh = normalize(hl + V);
  body += uHead.rgb * spot * (pow(max(dot(N, Hh), 0.0), 80.0) * 2.0 + 0.02) / max(hd * hd, 1.0);
  vec3 col = mix(body, refl, F);
  float tau = uHaze * dist; float T = exp(-tau);
  vec3 vd = -V; vd.y = max(vd.y, 0.004);
  col = col * T + skyRadiance(normalize(vd)) * uExposure * (1.0 - T);
  gl_FragColor = vec4(col, 1.0);
}`;

export class Water {
  constructor(uniforms) {
    this.uniforms = { ...uniforms, uCalm: { value: 0 } };
    this.mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VS, fragmentShader: FS });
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
    const m = new THREE.Mesh(g, this.mat); m.position.y = y + 0.02; m.renderOrder = 1;
    this.group.add(m); return m;
  }
  update(cam, t) {
    this.ocean.position.set(Math.round(cam.position.x / 50) * 50, this.level, Math.round(cam.position.z / 50) * 50);
    this.uniforms.uTime.value = t;
  }
}
