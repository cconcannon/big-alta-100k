// Lit material for large structures (bridge, skyline) with the same physically based
// sun/sky/headlamp lighting and aerial perspective as the terrain, plus optional
// floodlighting, Art Deco fluting, truss cut-outs and lit windows.
import * as THREE from 'three';
import { SKY_GLSL } from '../engine/sky.js';
import { SUNSHADOW_GLSL } from '../engine/sunshadow.js';

const VS = /* glsl */`
attribute vec2 uvT;
varying vec3 vW; varying vec3 vN; varying vec2 vT; varying vec3 vCol;
#include <common>
#include <logdepthbuf_pars_vertex>
#ifdef USE_INSTANCING_
#endif
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  #ifdef USE_INSTANCING
  w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  #else
  vN = normalize(mat3(modelMatrix) * normal);
  #endif
  vW = w.xyz; vT = uvT;
  #ifdef USE_COLOR
  vCol = color;
  #else
  vCol = vec3(1.0);
  #endif
  gl_Position = projectionMatrix * viewMatrix * w;
  #include <logdepthbuf_vertex>
}`;
const FS = /* glsl */`
precision highp float;
varying vec3 vW; varying vec3 vN; varying vec2 vT; varying vec3 vCol;
uniform vec3 uColor; uniform vec3 uCam;
uniform vec3 uSunE; uniform vec3 uSkyE; uniform float uHaze;
uniform vec3 uHeadPos; uniform vec3 uHeadDir; uniform vec4 uHead;
float headProfile(float c){ float a = acos(clamp(c, -1.0, 1.0)); return exp(-a * a / 0.08) + 0.05 * exp(-a * a / 0.6); }

uniform vec4 uFlood;       // rgb (pre-exposed luminance scale), base height
uniform vec4 uFloodGeo;    // y0, y1 of the lit band, falloff, facing axis weight
uniform vec2 uFlute;       // spacing (m), depth
uniform vec3 uAxis;        // structure's long axis (for fluting / flood facing)
uniform float uRough;
uniform float uWin;        // lit window luminance (pre-exposed)
uniform vec3 uGroundE;     // ground-reflected irradiance (pre-exposed), 0 at night
${SKY_GLSL}
${SUNSHADOW_GLSL}
#include <logdepthbuf_pars_fragment>
float h21(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
void main(){
  #include <logdepthbuf_fragment>
  #ifdef TRUSS
  // Warren truss: vertical posts every 7.6 m with diagonals; discard the openings
  float u = vT.x / 7.62; float v = clamp(vT.y, 0.0, 1.0);
  float fu = fract(u); float diag = abs(fu - (mod(floor(u), 2.0) < 1.0 ? v : 1.0 - v));
  float post = min(fu, 1.0 - fu);
  float chord = min(v, 1.0 - v);
  if (diag > 0.07 && post > 0.035 && chord > 0.09) discard;
  #endif
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 alb = uColor * vCol;
  #ifdef FLUTE
  // vertical fluting across the face (Art Deco ribs)
  vec3 side = normalize(cross(uAxis, vec3(0.0, 1.0, 0.0)));
  float c = dot(vW, abs(N.x) + abs(N.z) > 0.5 ? (abs(dot(N, side)) > 0.7 ? uAxis : side) : side);
  float f = 0.5 + 0.5 * cos(c / uFlute.x * 6.2831);
  alb *= 1.0 - uFlute.y * f;
  #endif
  // sun gated by the terrain horizon (structures are tall: receiver ~8 m above the local ground) and near cast shadows
  float sv = baTerrainSun(vW, 8.0) * baCastShadow(vW, N);
  vec3 E = uSunE * max(dot(N, uSunDirW), 0.0) * sv + uSkyE * (0.55 + 0.45 * N.y) + uGroundE * (0.5 - 0.5 * N.y);
  vec3 hl = uHeadPos - vW; float hd = length(hl); hl /= hd;
  float spot = headProfile(dot(-hl, uHeadDir));
  E += uHead.rgb * spot * max(dot(N, hl), 0.0) / (hd * hd + 1.5);
  vec3 col = alb / PI * E;
  // floodlighting: luminance band between y0..y1, fading with height, stronger on faces seen from the ground
  if (uFlood.a > 0.0) {
    float y = vW.y;
    float band = smoothstep(uFloodGeo.x, uFloodGeo.x + 6.0, y) * (1.0 - smoothstep(uFloodGeo.y - 25.0, uFloodGeo.y, y));
    float fall = mix(1.0, exp(-(y - uFloodGeo.x) / uFloodGeo.z), 0.55);
    float face = 0.55 + 0.45 * abs(dot(N, normalize(cross(uAxis, vec3(0.0, 1.0, 0.0)))));
    col += alb * uFlood.rgb * band * fall * face * uFlood.a;
  }
  #ifdef WINDOWS
  // lit office windows: 3.6 m floors, 1.6 m bays, ~35% lit at night, deterministic per window
  vec3 side2 = normalize(vec3(-N.z, 0.0, N.x));
  float wx = dot(vW, side2) / 1.6, wy = vW.y / 3.6;
  vec2 cell = floor(vec2(wx, wy));
  vec2 fr = fract(vec2(wx, wy));
  float isWin = step(0.15, fr.x) * step(fr.x, 0.85) * step(0.25, fr.y) * step(fr.y, 0.8) * step(0.2, 1.0 - abs(N.y));
  float lit = step(0.62, h21(cell + floor(vW.xz / 40.0)));
  // distant facades: replace sub-pixel window grid by its average (no moire)
  float aa = clamp(max(fwidth(wx), fwidth(wy)) * 1.5 - 0.4, 0.0, 1.0);
  float wl = mix(isWin * lit, 0.07 * step(0.2, 1.0 - abs(N.y)), aa);
  col += wl * uWin * mix(vec3(1.0, 0.85, 0.62), vec3(0.85, 0.92, 1.0), h21(cell.yx));
  #endif
  float dist = distance(vW, uCam);
  float hAvg = max(0.0, 0.5 * (vW.y + uCam.y));
  float T = exp(-uHaze * dist * exp(-hAvg / 1400.0));
  vec3 vd = normalize(vW - uCam); vd.y = max(vd.y, 0.004);
  col = col * T + skyRadiance(normalize(vd)) * uExposure * (1.0 - T);
  gl_FragColor = vec4(col, 1.0);
}`;

export function structMaterial(uniforms, opts = {}) {
  const defines = {};
  if (opts.truss) defines.TRUSS = 1;
  if (opts.flute) defines.FLUTE = 1;
  if (opts.windows) defines.WINDOWS = 1;
  const m = new THREE.ShaderMaterial({
    uniforms: {
      ...uniforms,
      uColor: { value: new THREE.Color(opts.color ?? 0xc0362c).convertSRGBToLinear() },
      uFlood: { value: new THREE.Vector4(0, 0, 0, 0) }, uFloodGeo: { value: new THREE.Vector4(0, 230, 120, 0) },
      uFlute: { value: new THREE.Vector2(opts.fluteSpacing ?? 1.6, opts.fluteDepth ?? 0.25) },
      uAxis: { value: (opts.axis || new THREE.Vector3(0, 0, -1)).clone() }, uRough: { value: 0.8 }, uWin: { value: 0 },
    },
    defines, vertexShader: VS, fragmentShader: FS, side: opts.side ?? THREE.FrontSide, vertexColors: !!opts.vertexColors,
  });
  return m;
}
