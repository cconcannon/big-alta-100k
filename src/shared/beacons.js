// Point light beacons (lighthouses, aviation lights) with deterministic flash patterns f(t).
import * as THREE from 'three';

/** pattern(t) -> 0..1. Lighthouse characteristics: 'Fl 5s' etc. */
export function pattern(kind, period, t, phase = 0) {
  const x = ((t + phase) % period + period) % period;
  if (kind === 'Fl') return x < 0.5 ? Math.sin(x / 0.5 * Math.PI) : 0;          // flash 0.5 s
  if (kind === 'Oc') return x > period - 1 ? 0 : 1;                               // eclipse 1 s
  if (kind === 'Iso') return x < period / 2 ? 1 : 0;
  return 1;
}

const VS = /* glsl */`
uniform float uI; uniform float uExposure; uniform float uPx; uniform vec3 uColor; uniform float uHaze;
varying vec3 vC;
#include <common>
#include <logdepthbuf_pars_vertex>
void main(){
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float d = length(mv.xyz);
  float L = uI / max(d * d, 25.0) * exp(-uHaze * d) / pow(uPx * 1.5, 2.0);
  vC = uColor * L * uExposure;
  float b = max(vC.r, max(vC.g, vC.b));
  float sz = clamp(2.0 + log2(1.0 + b) * 1.1, 2.0, 22.0);
  vC /= max(1.0, sz * sz / 3.0);
  gl_PointSize = uI > 0.0 ? sz : 0.0;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;
const FS = /* glsl */`precision highp float; varying vec3 vC;
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  vec2 q = gl_PointCoord * 2.0 - 1.0; float r2 = dot(q, q);
  float a = exp(-r2 * 6.0) + 0.15 * exp(-r2 * 1.2);
  gl_FragColor = vec4(vC * a * 2.0, 1.0);
}`;

export function beacon(cityUniforms, { color = 0xffffff, candela = 50000 } = {}) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
  const m = new THREE.ShaderMaterial({ uniforms: { uI: { value: 0 }, uExposure: cityUniforms.uExposure, uPx: cityUniforms.uPx, uHaze: cityUniforms.uHaze, uColor: { value: new THREE.Color(color) } }, vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const p = new THREE.Points(g, m); p.frustumCulled = false; p.renderOrder = 7; p.userData.cd = candela;
  return p;
}
