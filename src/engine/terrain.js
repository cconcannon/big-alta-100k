// Terrain: CDLOD quadtree mesh (one instanced draw call) displaced in the vertex
// shader from streamed height blocks at three resolutions (near 2 m, mid 32 m,
// far 160 m). Colour/normal/path-mask textures live in texture arrays; blocks are
// streamed around the runner and the seams between levels are blended in-shader.
import * as THREE from 'three';
import { SKY_GLSL } from './sky.js';
import { loadBlock } from './decode.js';
import { SunShadow, SUNSHADOW_GLSL } from './sunshadow.js';
import { NIGHTLIGHT_GLSL } from './lighting.js';

const PATCH = 32;              // quads per patch side
const ROOT = 262144;           // root node size (m), centred on the world origin
const LEAF = ROOT / 8192;      // 32 m leaf patches, 1 m vertex spacing
const LODS = 14;

export const TERRAIN_GLSL = /* glsl */`
precision highp sampler2DArray;
uniform highp sampler2DArray tNearH;
uniform sampler2DArray tNearN;
uniform sampler2DArray tNearC;
uniform highp sampler2DArray tMidH;
uniform sampler2DArray tMidN;
uniform sampler2DArray tMidC;
uniform highp sampler2D tFarH;
uniform sampler2D tFarN;
uniform sampler2D tFarC;
uniform vec4 uNear[NEAR_MAX];
uniform vec4 uMid[MID_MAX];
uniform vec4 uFar;           // x0, z0, size
uniform vec4 uGrid;          // near size, near hres, mid size, mid hres
uniform vec2 uFarRes;        // far hres
uniform vec2 uBand;          // seam blend band near, mid (m)

float hFetch2(highp sampler2DArray t, int layer, vec2 g, float n) {
  g = clamp(g, vec2(0.0), vec2(n - 1.001));
  ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
  float a = texelFetch(t, ivec3(i, layer), 0).r;
  float b = texelFetch(t, ivec3(i + ivec2(1, 0), layer), 0).r;
  float c = texelFetch(t, ivec3(i + ivec2(0, 1), layer), 0).r;
  float d = texelFetch(t, ivec3(i + ivec2(1, 1), layer), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float hFetchFar(vec2 g) {
  float n = uFarRes.x;
  g = clamp(g, vec2(0.0), vec2(n - 1.001));
  ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
  float a = texelFetch(tFarH, i, 0).r;
  float b = texelFetch(tFarH, i + ivec2(1, 0), 0).r;
  float c = texelFetch(tFarH, i + ivec2(0, 1), 0).r;
  float d = texelFetch(tFarH, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float edgeWeight(vec2 q, float e, float size, float band) {
  float w = 1.0;
  if (mod(e, 2.0) >= 1.0) w = min(w, q.x / band);
  if (mod(floor(e / 2.0), 2.0) >= 1.0) w = min(w, (size - q.x) / band);
  if (mod(floor(e / 4.0), 2.0) >= 1.0) w = min(w, q.y / band);
  if (mod(floor(e / 8.0), 2.0) >= 1.0) w = min(w, (size - q.y) / band);
  w = clamp(w, 0.0, 1.0);
  return w * w * (3.0 - 2.0 * w);
}
// layer + blend weight of the finest available level at p
void findNear(vec2 p, out int layer, out float w, out vec2 q) {
  layer = -1; w = 0.0; q = vec2(0.0);
  for (int i = 0; i < NEAR_MAX; i++) {
    vec4 b = uNear[i];
    if (b.z < 0.5) continue;
    vec2 qq = p - b.xy;
    if (qq.x >= 0.0 && qq.y >= 0.0 && qq.x < uGrid.x && qq.y < uGrid.x) { layer = i; q = qq; w = edgeWeight(qq, b.w, uGrid.x, uBand.x); return; }
  }
}
void findMid(vec2 p, out int layer, out float w, out vec2 q) {
  layer = -1; w = 0.0; q = vec2(0.0);
  for (int i = 0; i < MID_MAX; i++) {
    vec4 b = uMid[i];
    if (b.z < 0.5) continue;
    vec2 qq = p - b.xy;
    if (qq.x >= 0.0 && qq.y >= 0.0 && qq.x < uGrid.z && qq.y < uGrid.z) { layer = i; q = qq; w = edgeWeight(qq, b.w, uGrid.z, uBand.y); return; }
  }
}
float terrainHeight(vec2 p) {
  float h = hFetchFar((p - uFar.xy) / uFar.z * (uFarRes.x - 1.0));
  int l; float w; vec2 q;
  findMid(p, l, w, q);
  if (l >= 0 && w > 0.0) h = mix(h, hFetch2(tMidH, l, q / uGrid.z * (uGrid.w - 1.0), uGrid.w), w);
  findNear(p, l, w, q);
  if (l >= 0 && w > 0.0) h = mix(h, hFetch2(tNearH, l, q / uGrid.x * (uGrid.y - 1.0), uGrid.y), w);
  return h;
}
`;

const VS = /* glsl */`
precision highp float;
attribute vec2 grid;
attribute vec4 inst;     // x0, z0, size, lod
uniform vec3 uCam;
uniform float uR0;
varying vec3 vWorld;
varying float vLod;
${'${TERRAIN}'}
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  float size = inst.z, lod = inst.w;
  vec2 p = inst.xy + grid / float(${PATCH}) * size;
  float h0 = terrainHeight(p);
  float dist = distance(vec3(p.x, h0, p.y), uCam);
  float rEnd = uR0 * exp2(lod);
  float rPrev = lod > 0.5 ? uR0 * exp2(lod - 1.0) : 0.0;
  float mStart = mix(rPrev, rEnd, 0.7);
  float k = clamp((dist - mStart) / (rEnd - mStart), 0.0, 1.0);
  vec2 fr = fract(grid * 0.5) * 2.0;
  vec2 g2 = grid - fr * k;
  p = inst.xy + g2 / float(${PATCH}) * size;
  float h = terrainHeight(p);
  vWorld = vec3(p.x, h, p.y);
  vLod = lod + k;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  #include <logdepthbuf_vertex>
}`;

const FS = /* glsl */`
precision highp float;
varying vec3 vWorld;
varying float vLod;
uniform vec3 uCam;
uniform vec3 uSunE;       // pre-exposed direct sun illuminance (rgb)
uniform vec3 uSkyE;       // pre-exposed sky irradiance on a horizontal surface
${NIGHTLIGHT_GLSL}
uniform vec4 uLocalP[16]; uniform vec4 uLocalC[16]; // world pos + range; rgb*I (pre-exposed cd)
uniform float uHaze;      // extinction (1/m) at sea level
uniform float uTime;
uniform float uDetail;
uniform float uDetailR;   // procedural detail radius (m)
uniform vec3 uGroundE;    // pre-exposed ground-reflected irradiance (rho * E_horizontal), 0 at night
uniform float uCanopyNear; // canopy cover around the runner (contract 2), 0..1
uniform vec3 uCanopyFill;  // pre-exposed diffuse light under full crown cover (leaf transmission + scattering, lighting.js)
uniform float uDayF;      // 0 night .. 1 day
uniform highp sampler2D tTrail; uniform vec4 uTrail; // course surface map: x0, z0, size (1 m texels), valid
uniform sampler2D tTrailD; // distance to the course centreline (m), linearly filtered: smooth tread edges
${'${TERRAIN}'}
${SKY_GLSL}
${SUNSHADOW_GLSL}
#include <logdepthbuf_pars_fragment>
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y); }
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
vec3 srgbToLinear(vec3 c) { return pow(c, vec3(2.2)); }
// NAIP digital numbers are not reflectance: dark vegetation maps to plausible albedo (green grass ~0.1, forest
// ~0.05) but pale straw, bare soil and gravel lots come out at 0.5-0.6 linear, twice their true albedo (dry grass
// and soil ~0.2-0.3 in the visible, dry sand ~0.35). Soft knee on luminance above 0.12 toward a 0.34 ceiling, hue kept.
// Applied from civil twilight on (sun above -4.5 .. -3 deg) so the approved night look is unchanged.
vec3 albedoKnee(vec3 a, float k) {
  float l = dot(a, vec3(0.2126, 0.7152, 0.0722));
  float e = max(l - 0.12, 0.0);
  float l2 = 0.12 + e / (1.0 + e / 0.22);
  return a * mix(1.0, l2 / max(l, 1e-4), k);
}

void sampleSurface(vec2 p, out vec3 albedo, out vec3 nrm, out float path, out vec3 albM) {
  vec2 fuv = (p - uFar.xy) / uFar.z;
  albedo = texture(tFarC, fuv).rgb;
  vec3 n4 = texture(tFarN, fuv * (uFarRes.x - 1.0) / uFarRes.x + 0.5 / uFarRes.x).rgb;
  nrm = vec3(n4.r * 2.0 - 1.0, n4.b, n4.g * 2.0 - 1.0);
  path = 0.0;
  int l; float w; vec2 q;
  albM = vec3(-1.0);
  findMid(p, l, w, q);
  if (l >= 0 && w > 0.0) {
    vec2 uv = q / uGrid.z;
    albedo = mix(albedo, texture(tMidC, vec3(uv, float(l))).rgb, w);
    vec3 m4 = texture(tMidN, vec3(uv * (uGrid.w - 1.0) / uGrid.w + 0.5 / uGrid.w, float(l))).rgb;
    nrm = mix(nrm, vec3(m4.r * 2.0 - 1.0, m4.b, m4.g * 2.0 - 1.0), w);
  }
  findNear(p, l, w, q);
  if (l >= 0 && w > 0.0) {
    vec2 uv = q / uGrid.x;
    vec4 c = texture(tNearC, vec3(uv, float(l)));
    vec3 cm = textureLod(tNearC, vec3(uv, float(l)), 4.0).rgb; // ~16 m local mean
    albM = mix(albedo, cm, w);
    albedo = mix(albedo, c.rgb, w);
    path = c.a * w;
    vec3 m4 = texture(tNearN, vec3(uv * (uGrid.y - 1.0) / uGrid.y + 0.5 / uGrid.y, float(l))).rgb;
    nrm = mix(nrm, vec3(m4.r * 2.0 - 1.0, m4.b, m4.g * 2.0 - 1.0), w);
  }
  nrm = normalize(nrm);
  float kA = 1.0; // at night too: the headlights light pale ground as brightly as the day does
  albedo = albedoKnee(srgbToLinear(albedo) * 0.8, kA); // NAIP is brighter than true surface albedo
  albM = albM.r < 0.0 ? albedo : albedoKnee(srgbToLinear(albM) * 0.8, kA);
}

// ---- procedural near-field ground (all noise is anti-aliased by its screen footprint: no shimmer in motion)
float aaf(float f, float fw) { return 1.0 - smoothstep(0.18, 0.45, f * fw); }
float vnA(vec2 p, float f, float fw) { return mix(0.5, vnoise(p * f), aaf(f, fw)); }
// cell pebbles: coverage of a pebble at this point (radius r in cell units), with its random value
float pebbles(vec2 p, float f, float dens, float r, float fw, out float val) {
  vec2 q = p * f; vec2 c = floor(q); float h = hash12(c);
  vec2 o = vec2(hash12(c + 7.3), hash12(c + 3.1)) * (1.0 - 2.0 * r) + r;
  vec2 dq = fract(q) - o;
  float d = length(dq) / r * (0.75 + 0.5 * vnoise(q * 3.0 + h * 17.0)); // irregular outline
  val = hash12(c + 11.7);
  float aa = max(fw * f / r, 0.02);
  return step(h, dens) * (1.0 - smoothstep(1.0 - aa, 1.0 + aa, d)) * aaf(f, fw * 0.7);
}
// course trail surfaces: 1 p paved, 2 f fire road, 3 s single-track, 4 t steps, 5 b boardwalk
vec3 trailSurface(float code, float lat, float al, vec2 p, vec3 alb, float fw, inout vec3 nrm) {
  float n1 = vnA(p, 0.7, fw), n2 = vnA(p, 3.1, fw), n3 = vnA(p, 13.0, fw), n4 = vnA(p, 41.0, fw);
  float pv; float peb = pebbles(p, 14.0, 0.35, 0.22, fw, pv);
  float pv2; float pebS = pebbles(p, 37.0, 0.45, 0.25, fw, pv2);
  vec3 c;
  if (code < 1.5) { // asphalt: aggregate speckle, darker wheel tracks, lighter worn edges
    c = vec3(0.12, 0.12, 0.125) * (0.85 + 0.3 * n2) * (0.9 + 0.2 * n4); // aged asphalt
    c = mix(c, vec3(0.16, 0.155, 0.15), pebS * 0.35);
    c *= 1.0 - 0.18 * exp(-pow((abs(lat) - 1.3) / 0.45, 2.0));
    c = mix(c, vec3(0.12, 0.11, 0.10), smoothstep(1.9, 2.45, abs(lat)) * 0.6);
  } else if (code < 2.5) { // fire road: compacted tan soil, two smoother wheel ruts, loose gravel on crown and edges
    vec3 soil = vec3(0.24, 0.19, 0.135) * (0.8 + 0.35 * n1) * (0.88 + 0.24 * n3);
    float rut = exp(-pow((abs(lat) - 0.85) / 0.32, 2.0));
    soil *= 1.0 - 0.1 * rut;
    vec3 grav = soil * mix(1.3, 0.62, pv);
    c = mix(soil, grav, peb * (0.8 - 0.6 * rut));
    c = mix(c, soil * mix(1.2, 0.75, pv2), pebS * 0.6);
    float crown = (1.0 - smoothstep(0.12, 0.3, abs(lat))) * smoothstep(0.6, 0.75, vnA(p, 7.0, fw));
    c = mix(c, vec3(0.06, 0.075, 0.03) * (0.8 + 0.4 * n4), crown * 0.6);
    nrm.xz += (vec2(n3, n4) - 0.5) * 0.25 * (1.0 - rut);
  } else if (code < 3.5) { // single-track: darker worn tread, embedded stones, grass creeping in at the edges
    vec3 soil = vec3(0.19, 0.145, 0.10) * (0.8 + 0.4 * n1) * (0.85 + 0.3 * n3);
    soil *= 0.85 + 0.15 * smoothstep(0.0, 0.5, abs(lat));
    float sv; float stone = pebbles(p, 4.0, 0.25, 0.35, fw, sv);
    c = mix(soil, soil * mix(1.4, 0.8, sv), stone * 0.7);
    c = mix(c, c * mix(1.25, 0.8, pv2), pebS * 0.5);
    nrm.xz += (vec2(n3, n4) - 0.5) * 0.35 * aaf(13.0, fw);
  } else if (code < 4.5) { // steps: timber risers every 0.42 m with soil treads
    float s = fract(al / 0.42);
    float riser = (smoothstep(0.80, 0.84, s) * (1.0 - smoothstep(0.96, 0.99, s))) * aaf(2.4, fw);
    vec3 soil = vec3(0.20, 0.155, 0.11) * (0.8 + 0.4 * n3);
    vec3 wood = vec3(0.17, 0.12, 0.08) * (0.8 + 0.4 * n2);
    c = mix(soil, wood, riser);
  } else { // boardwalk: weathered planks across the walk
    float s = fract(al / 0.16);
    float gap = 1.0 - smoothstep(0.0, 0.08, s) * (1.0 - smoothstep(0.92, 1.0, s));
    float plank = hash12(vec2(floor(al / 0.16), 3.0));
    vec3 wood = mix(vec3(0.20, 0.17, 0.13), vec3(0.15, 0.115, 0.08), plank) * (0.85 + 0.3 * n3);
    c = mix(wood, vec3(0.03, 0.025, 0.02), gap * aaf(6.0, fw));
  }
  return c;
}

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vWorld.xz;
  vec3 alb, n; float path; vec3 albM;
  sampleSurface(p, alb, n, path, albM);
  vec3 V = uCam - vWorld; float dist = length(V); V /= dist;
  float fw = max(length(fwidth(p)), 1e-4); // metres per pixel
  // NAIP carries the shading of its own (summer, ~70 deg) sun and dark smears of tree shadows: by day remove
  // half the baked relief shading, and lift baked dark patches toward the local (~8 m) mean, keeping their hue
  float baked = clamp(max(dot(n, vec3(0.0, 0.94, 0.34)), 0.0) / 0.94, 0.6, 1.3);
  alb /= mix(1.0, baked, 0.5 * uDayF);
  {
    float la = dot(alb, vec3(0.2126, 0.7152, 0.0722)), lm = dot(albM, vec3(0.2126, 0.7152, 0.0722));
    float lift = clamp(lm / max(la, 1e-4), 1.0, 2.2);
    alb *= mix(1.0, lift, 0.55 * uDayF * (1.0 - path));
    // March greens: the colour-matched imagery is over-saturated on lush grass; pull it toward an olive green
    float l2 = dot(alb, vec3(0.2126, 0.7152, 0.0722));
    float grn = clamp((alb.g - max(alb.r, alb.b)) / max(l2, 1e-4) * 2.0, 0.0, 1.0);
    alb = mix(alb, mix(vec3(l2), alb, 0.82) * vec3(1.03, 0.99, 0.97), grn * uDayF);
  }
  // ---- course surface (from the trail map: code, lateral offset, along-track distance)
  float tCode = 0.0, tLat = 99.0, tAl = 0.0;
  if (uTrail.w > 0.5) {
    vec2 tq = (p - uTrail.xy);
    ivec2 ti = ivec2(floor(tq));
    if (ti.x >= 0 && ti.y >= 0 && ti.x < int(uTrail.z) && ti.y < int(uTrail.z)) {
      vec4 tr = texelFetch(tTrail, ti, 0);
      if (tr.r > 0.5) {
        vec2 tg = vec2(sin(tr.a), cos(tr.a));
        vec2 dc = tq - (vec2(ti) + 0.5);
        tCode = tr.r; tLat = tr.g + dot(dc, vec2(tg.y, -tg.x)); tAl = tr.b + dot(dc, tg);
        // away from the centreline use the filtered distance field: continuous across texels and across the
        // switch between two nearby course segments (bends, hairpins), so tread edges have no 1 m steps
        float dl = texture(tTrailD, tq / uTrail.z).r;
        tLat = mix(abs(tLat), dl, smoothstep(0.4, 1.0, dl));
      }
    }
  }
  // ---- procedural near-field detail
  float dfade = clamp(1.0 - dist / uDetailR, 0.0, 1.0); dfade *= dfade * (3.0 - 2.0 * dfade); dfade *= uDetail;
  if (dfade > 0.0) {
    float lum = dot(alb, vec3(0.2126, 0.7152, 0.0722));
    float mx = max(alb.r, max(alb.g, alb.b));
    float sat = (mx - min(alb.r, min(alb.g, alb.b))) / max(1e-4, mx);
    float n0 = vnA(p, 0.35, fw), n1 = vnA(p, 1.3, fw), n2 = vnA(p, 5.0, fw), n3 = vnA(p, 17.0, fw), n4 = vnA(p, 53.0, fw);
    // grass / scrub: clumps, tufts and blades; hue drifts between green, yellow-green and dry straw
    float green = clamp((alb.g - alb.r) * 12.0 + 0.3, 0.0, 1.0);
    vec3 grass = alb * (0.84 + 0.32 * n1) * (0.82 + 0.36 * n3);
    // blades: per-clump direction, streaks stretched 1:7, dark gaps between them (only where resolvable)
    float ba = hash12(floor(p * 2.0)) * 3.1416;
    vec2 bd = vec2(cos(ba), sin(ba)); vec2 bp = vec2(dot(p, bd), dot(p, vec2(-bd.y, bd.x)));
    float bl = vnoise(vec2(bp.x * 90.0, bp.y * 13.0)) * 0.6 + vnoise(vec2(bp.x * 160.0, bp.y * 24.0) + 5.0) * 0.4;
    grass *= mix(1.0, 0.55 + 0.9 * bl * bl, aaf(90.0, fw)) * mix(1.0, 0.86 + 0.28 * n4, aaf(53.0, fw));
    float dry = smoothstep(0.55, 0.8, n0 * 0.6 + n2 * 0.4);
    grass = mix(grass, grass * vec3(1.25, 1.02, 0.6), dry * 0.45 * green);
    grass = mix(grass, grass * vec3(0.88, 1.05, 0.85), (1.0 - dry) * n2 * 0.4 * green);
    // wildflowers (March): sparse 3-5 cm blooms in drifts, only close up
    vec2 fq = p * 18.0; vec2 fc = floor(fq);
    float fh = hash12(fc);
    float fdot = smoothstep(0.32, 0.12, length(fract(fq) - 0.5 + (vec2(hash12(fc + 7.1), hash12(fc + 3.3)) - 0.5) * 0.3));
    float drift = smoothstep(0.62, 0.78, fbm(p * 0.35 + 11.0));
    float fl = step(0.9, fh) * fdot * drift * green * smoothstep(22.0, 6.0, dist) * aaf(18.0, fw);
    vec3 fcol = fh > 0.97 ? vec3(0.62, 0.22, 0.03) : (fh > 0.94 ? vec3(0.60, 0.52, 0.08) : vec3(0.6, 0.6, 0.55));
    grass = mix(grass, fcol, fl);
    // forest floor: under dark crown colour the ground is duff (needles, bay/oak litter) with sorrel / fern patches
    float duff = smoothstep(0.05, 0.028, lum) * uDayF;
    vec3 litter = mix(vec3(0.085, 0.06, 0.04), vec3(0.17, 0.12, 0.07), n3) * (0.8 + 0.4 * n4);
    litter = mix(litter, vec3(0.05, 0.085, 0.03), smoothstep(0.6, 0.75, n1) * 0.8);
    grass = mix(grass, litter, duff * 0.85);
    // generic paths from the mask (other trails / roads): soil or asphalt by the imagery tone
    // (mask 1.0 = through roads and streets, always asphalt; lower values = trails and minor roads)
    float pave = max(smoothstep(0.16, 0.06, sat) * smoothstep(0.05, 0.12, lum), smoothstep(0.90, 0.97, path));
    vec3 dirt = mix(vec3(0.24, 0.19, 0.135), alb, 0.5) * (0.75 + 0.45 * n1) * (0.85 + 0.3 * n3);
    float pv; float peb = pebbles(p, 14.0, 0.35, 0.22, fw, pv);
    dirt = mix(dirt, dirt * mix(1.3, 0.62, pv), peb * 0.6);
    vec3 asphalt = vec3(0.12, 0.12, 0.125) * (0.85 + 0.3 * n3) * (0.9 + 0.2 * n1);
    vec3 surf = mix(dirt, asphalt, pave);
    // rock on steep ground (greywacke / chert), lichen-spotted
    float rock = smoothstep(0.80, 0.62, n.y + (n1 - 0.5) * 0.12);
    vec3 rocky = mix(vec3(0.21, 0.19, 0.17), vec3(0.24, 0.15, 0.11), smoothstep(0.5, 0.8, n0)) * (0.65 + 0.7 * n2) * (0.85 + 0.3 * n4);
    float lv; float lich = pebbles(p, 7.0, 0.3, 0.4, fw, lv);
    rocky = mix(rocky, vec3(0.42, 0.40, 0.30), lich * 0.5);
    // beach sand: bright, unsaturated, near sea level; wet and darker below the swash line
    float sandRaw = smoothstep(0.10, 0.17, lum) * smoothstep(0.35, 0.2, sat) * smoothstep(9.0, 4.0, vWorld.y);
    float sand = sandRaw * (1.0 - path);
    vec3 sandC = min(alb, vec3(0.34, 0.31, 0.26)) * (0.92 + 0.16 * n3) * (1.0 + 0.04 * sin(dot(p, vec2(0.9, 2.3)) * 3.0 + n1 * 4.0) * aaf(1.2, fw));
    float wetSand = sand * smoothstep(1.9, 1.2, vWorld.y);
    sandC = mix(sandC, sandC * vec3(0.5, 0.52, 0.55), wetSand);
    vec3 d = mix(grass, rocky, rock * 0.75);
    d = mix(d, sandC, sand);
    d = mix(d, surf, smoothstep(0.25, 0.75, path) * (tCode > 0.5 ? smoothstep(1.0, 3.0, abs(tLat)) : 1.0));
    // the course itself: surface by code, worn edge with a little noise
    if (tCode > 0.5) {
      float W = tCode < 1.5 ? 2.5 : (tCode < 2.5 ? 1.8 : (tCode < 3.5 ? 0.65 : (tCode < 4.5 ? 0.75 : 0.9)));
      float edge = W + (n2 - 0.5) * (tCode < 1.5 || tCode > 4.5 ? 0.04 : 0.35);
      // limited to the path mask (the course is burned into it): GPS wander at aid stations stays off the grass
      float inside = (1.0 - smoothstep(edge - 0.08 - fw, edge + 0.08 + fw, abs(tLat))) * smoothstep(0.1, 0.45, path);
      vec3 nt = n;
      vec3 tc = trailSurface(tCode, tLat, tAl, p, alb, fw, nt);
      // unpaved: where the imagery already shows bare ground, keep its tone (sand, pale serpentine, dark loam)
      if (tCode > 1.5) { tc = mix(tc, alb * (0.8 + 0.4 * n3) * (0.9 + 0.2 * n4), 0.6 * (1.0 - green)); tc = mix(tc, sandC * 0.92, sandRaw); }
      d = mix(d, tc, inside);
      n = normalize(mix(n, nt, inside));
      // trampled verge: shorter, browner grass just outside the tread
      d = mix(d, d * vec3(1.05, 0.95, 0.8), (1.0 - inside) * (1.0 - smoothstep(edge, edge + 0.6, abs(tLat))) * 0.5);
    }
    alb = mix(alb, d, dfade);
    // micro normal perturbation (grass tufts, ruts, stones)
    vec2 g = vec2(vnA(p, 6.0, fw) - 0.5, vnA(p + 9.7, 6.0, fw) - 0.5) * 0.35 + vec2(n4 - 0.5, n3 - 0.5) * 0.25;
    n = normalize(n + vec3(g.x, 0.0, g.y) * dfade * (1.0 - path * 0.5));
  } else {
    // far: keep trails a little visible
    alb = mix(alb, vec3(0.30, 0.25, 0.19), path * 0.5);
  }
  alb = clamp(alb, 0.0, 0.9);
  // ---- lighting (pre-exposed illuminance, lux)
  float sunVis = baTerrainSun(vWorld, 0.0) * baCastShadow(vWorld, n);
  vec3 E = uSunE * max(dot(n, uSunDirW), 0.0) * sunVis;
  // sky light (sky visibility of the terrain horizon; under the canopy near the runner), plus light reflected
  // from the surrounding ground onto slopes ((1 - n.y) / 2 of the lower hemisphere; zero at night)
  // under crowns (cover around the runner): 70 % of the sky hidden, plus sunlight passed on by the leaves (gated by
  // the terrain horizon at crown height: a canopy in the shadow of a ridge is not lit either)
  float canopyW = uCanopyNear * (1.0 - smoothstep(25.0, 90.0, dist));
  float canopyAO = 1.0 - 0.7 * canopyW;
  // sky hidden by the terrain horizon is replaced by terrain, which reflects ~half its lit-ground radiance (part of it is in shade)
  float skyV = baSkyVis(p);
  E += (uSkyE * (0.55 + 0.45 * n.y) * skyV + uGroundE * (0.5 - 0.5 * n.y + 0.5 * (1.0 - skyV))) * canopyAO;
  E += uCanopyFill * canopyW * baTerrainSun(vWorld, 20.0);
  // night: moonlight (crowns shade the ground under them) and the runner's headlights
  E += baMoonlight(n) * canopyAO;
  E += baHeadlight(vWorld, n, 1.0);
  for (int i = 0; i < 16; i++) {
    vec4 lp = uLocalP[i]; if (lp.w <= 0.0) continue;
    vec3 l = lp.xyz - vWorld; float d2 = dot(l, l);
    float att = max(0.0, 1.0 - d2 / (lp.w * lp.w));
    E += uLocalC[i].rgb * max(dot(n, normalize(l)), 0.0) / max(d2, 1.0) * att;
  }
  vec3 col = alb / PI * E;
  // ---- aerial perspective
  float hAvg = max(0.0, 0.5 * (vWorld.y + uCam.y));
  float tau = uHaze * dist * exp(-hAvg / 1400.0);
  float T = exp(-tau);
  vec3 vd = -V; vd.y = max(vd.y, 0.004); vd = normalize(vd);
  vec3 ins = skyRadiance(vd) * uExposure;
  col = col * T + ins * (1.0 - T);
  gl_FragColor = vec4(col, 1.0);
}`;

// Course surface map around the runner: 1 m texels, per texel the course surface code, the signed lateral
// offset of the texel centre from the centreline, the along-track distance and the heading. Rebuilt (from
// course nodes within +-300 m of the runner's distance) whenever the runner moves 24 m: pure function of t.
const TRAIL_N = 192;
const SURF_CODE = { p: 1, f: 2, s: 3, t: 4, b: 5 };
const STOP_PAD = 10; // m of course either side of a stop that are replaced by a straight piece
class TrailMap {
  constructor() {
    this.data = new Float32Array(TRAIL_N * TRAIL_N * 4);
    this.tex = new THREE.DataTexture(this.data, TRAIL_N, TRAIL_N, THREE.RGBAFormat, THREE.FloatType);
    this.tex.minFilter = this.tex.magFilter = THREE.NearestFilter; this.tex.needsUpdate = true;
    this.dist = new Uint16Array(TRAIL_N * TRAIL_N);
    this.texD = new THREE.DataTexture(this.dist, TRAIL_N, TRAIL_N, THREE.RedFormat, THREE.HalfFloatType);
    this.texD.minFilter = this.texD.magFilter = THREE.LinearFilter; this.texD.needsUpdate = true;
    this.key = null;
  }
  // course distance ranges of the stops (aid stations), padded: the GPS track wanders while the runner stands
  // and walks about, so the tread is drawn there as one straight piece from the node before to the node after
  _stopRanges(course) {
    if (!this.stopR) this.stopR = (course.stops || []).map(s => [course.distanceAt(s.t0) - STOP_PAD, course.distanceAt(s.t1) + STOP_PAD]);
    return this.stopR;
  }
  // surface code per node, mode-filtered over +-20 m: GPS wander at aid stations mixes codes node by node
  _codes(course) {
    if (this.codes) return this.codes;
    const n = course.n, raw = new Uint8Array(n), out = new Uint8Array(n), K = 10;
    for (let i = 0; i < n; i++) raw[i] = SURF_CODE[course.surf[i]] || 3;
    const cnt = new Int32Array(6);
    for (let i = 0; i < Math.min(n, K); i++) cnt[raw[i]]++;
    for (let i = 0; i < n; i++) {
      if (i + K < n) cnt[raw[i + K]]++;
      if (i - K - 1 >= 0) cnt[raw[i - K - 1]]--;
      let b = raw[i]; for (let c = 1; c < 6; c++) if (cnt[c] > cnt[b]) b = c;
      out[i] = b;
    }
    return (this.codes = out);
  }
  update(course, d, U) {
    const c = course.at(d);
    const x0 = Math.round(c.x / 24) * 24 - TRAIL_N / 2, z0 = Math.round(c.z / 24) * 24 - TRAIL_N / 2;
    const key = x0 + ',' + z0 + ',' + Math.round(d / 200);
    U.uTrail.value.set(x0, z0, TRAIL_N, 1);
    if (key === this.key) return;
    this.key = key;
    const D = this.data, best = new Float32Array(TRAIL_N * TRAIL_N).fill(1e9);
    D.fill(0);
    const ds = course.ds, i0 = Math.max(0, Math.floor((d - 300) / ds)), i1 = Math.min(course.n - 1, Math.ceil((d + 300) / ds));
    const R = 4;
    // course nodes in the window, without those inside stops (their neighbours are joined directly)
    const SR = this._stopRanges(course), keep = [];
    for (let i = i0; i <= i1; i++) { const di = i * ds; if (!SR.some(r => di > r[0] && di < r[1])) keep.push(i); }
    for (let j = 0; j + 1 < keep.length; j++) {
      const i = keep[j], i2 = keep[j + 1];
      const ax = course.X[i], az = course.Z[i], bx = course.X[i2], bz = course.Z[i2];
      const code = this._codes(course)[i];
      const sx = bx - ax, sz = bz - az, L = Math.hypot(sx, sz); if (L < 0.2) continue;
      const tx = sx / L, tz = sz / L;
      const gx0 = Math.floor(Math.min(ax, bx) - R - x0), gx1 = Math.ceil(Math.max(ax, bx) + R - x0);
      const gz0 = Math.floor(Math.min(az, bz) - R - z0), gz1 = Math.ceil(Math.max(az, bz) + R - z0);
      for (let gz = Math.max(0, gz0); gz <= Math.min(TRAIL_N - 1, gz1); gz++) for (let gx = Math.max(0, gx0); gx <= Math.min(TRAIL_N - 1, gx1); gx++) {
        const px = x0 + gx + 0.5 - ax, pz = z0 + gz + 0.5 - az;
        const u = Math.min(L, Math.max(0, px * tx + pz * tz));
        const dd = Math.hypot(px - u * tx, pz - u * tz);
        const lat = (px * tz - pz * tx < 0 ? -1 : 1) * dd; // signed distance to the segment, normal = (tz, -tx)
        const k = gz * TRAIL_N + gx;
        if (dd < R && dd < best[k]) {
          best[k] = dd;
          D[k * 4] = code; D[k * 4 + 1] = lat; D[k * 4 + 2] = (i * ds + (px * tx + pz * tz)) % 512; D[k * 4 + 3] = Math.atan2(tx, tz);
        }
      }
    }
    for (let k = 0; k < best.length; k++) this.dist[k] = THREE.DataUtils.toHalfFloat(Math.min(best[k], R + 0.5));
    this.tex.needsUpdate = true; this.texD.needsUpdate = true;
  }
}

function patchGeometry() {
  const n = PATCH + 1, pos = new Float32Array(n * n * 2), idx = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { pos[(j * n + i) * 2] = i; pos[(j * n + i) * 2 + 1] = j; }
  for (let j = 0; j < PATCH; j++) for (let i = 0; i < PATCH; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
    // alternate diagonals for nicer shading
    if ((i + j) & 1) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('grid', new THREE.BufferAttribute(pos, 2));
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
  g.setIndex(idx);
  return g;
}

// Normal and colour textures live on the GPU only. Their storage is allocated once, empty, and pixel data is
// copied in as blocks arrive; the arrays from the decoder are then dropped. (three.js would otherwise keep a
// CPU copy of every layer for as long as the texture lives: about 300 MiB over the near, mid and far sets.)
function gpuOnly(tex) { tex.source.dataReady = false; tex.needsUpdate = true; return tex; }
/** copy w x w pixels into a gpuOnly texture: the whole of a 2D texture, or one layer of an array texture */
function gpuPut(renderer, tex, data, w, layer = 0) {
  renderer.copyTextureToTexture(new THREE.DataTexture(data, w, w, tex.format, tex.type), tex, null, new THREE.Vector3(0, 0, layer));
}

class LayerSet {
  constructor(n, hres, cres, kind) {
    this.n = n; this.hres = hres; this.cres = cres; this.kind = kind;
    this.H = new THREE.DataArrayTexture(new Float32Array(hres * hres * n), hres, hres, n);
    this.H.format = THREE.RedFormat; this.H.type = THREE.FloatType; this.H.minFilter = this.H.magFilter = THREE.NearestFilter; this.H.generateMipmaps = false;
    this.N = gpuOnly(new THREE.DataArrayTexture(null, hres, hres, n));
    this.N.minFilter = THREE.LinearMipmapLinearFilter; this.N.magFilter = THREE.LinearFilter; this.N.generateMipmaps = true;
    this.C = gpuOnly(new THREE.DataArrayTexture(null, cres, cres, n));
    this.C.minFilter = THREE.LinearMipmapLinearFilter; this.C.magFilter = THREE.LinearFilter; this.C.generateMipmaps = true; this.C.anisotropy = 4;
    for (const t of [this.H, this.N, this.C]) { t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true; }
    this.slots = Array.from({ length: n }, () => ({ name: null, state: 'empty', ix: 0, iz: 0, x0: 0, z0: 0, used: 0 }));
    this.info = Array.from({ length: n }, () => new THREE.Vector4(0, 0, 0, 0));
  }
  put(slot, r, renderer) {
    const s = this.slots[slot];
    // heights are also read on the CPU (Terrain.heightAt), so that texture keeps its array
    this.H.image.data.set(r.h, slot * this.hres * this.hres); this.H.addLayerUpdate(slot); this.H.needsUpdate = true;
    gpuPut(renderer, this.N, r.n, this.hres, slot); gpuPut(renderer, this.C, r.c, this.cres, slot);
    s.albedo = r.ca || null; s.albedoW = r.caw || 0; // small copy of the imagery for albedoAt (near blocks)
    s.heights = this.H.image.data.subarray(slot * this.hres * this.hres, (slot + 1) * this.hres * this.hres);
  }
}

export class Terrain {
  constructor({ renderer, manifest, base, sky, onProgress }) {
    this.renderer = renderer; this.man = manifest; this.base = base; this.sky = sky;
    this.NEAR_MAX = 8;  // near blocks kept on the GPU
    this.MID_MAX = 6;   // mid blocks
    this.R0 = 100;      // m, radius of the finest terrain mesh ring
    const nm = manifest.near, mm = manifest.mid, fm = manifest.far;
    this.nearSize = nm.size; this.midSize = mm.size;
    this.near = new LayerSet(this.NEAR_MAX, nm.hres, nm.cres, 'near');
    this.mid = new LayerSet(this.MID_MAX, mm.hres, mm.cres, 'mid');
    this.far = { H: null, N: null, C: null, heights: null, hres: fm.hres };
    this.trail = new TrailMap();
    this.nearIndex = new Map(nm.blocks.map(b => [b.name, b]));
    this.midIndex = new Map(mm.blocks.map(b => [b.name, b]));
    this.uniforms = {
      tNearH: { value: this.near.H }, tNearN: { value: this.near.N }, tNearC: { value: this.near.C },
      tMidH: { value: this.mid.H }, tMidN: { value: this.mid.N }, tMidC: { value: this.mid.C },
      tFarH: { value: null }, tFarN: { value: null }, tFarC: { value: null },
      uNear: { value: this.near.info }, uMid: { value: this.mid.info },
      uFar: { value: new THREE.Vector4(fm.x0, fm.z0, fm.size, 0) },
      uGrid: { value: new THREE.Vector4(nm.size, nm.hres, mm.size, mm.hres) },
      uFarRes: { value: new THREE.Vector2(fm.hres, fm.hres) },
      uBand: { value: new THREE.Vector2(160, 2200) },
      uCam: { value: new THREE.Vector3() }, uR0: { value: this.R0 },
      uSunE: { value: new THREE.Vector3() }, uSkyE: { value: new THREE.Vector3() },
      uHeadPos: { value: new THREE.Vector3() }, uHeadDir: { value: new THREE.Vector3(0, -1, 0) }, uHead: { value: new THREE.Vector3() },
      uMoonE: { value: new THREE.Vector3() }, uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      uLocalP: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) }, uLocalC: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
      uHaze: { value: 1.3e-4 }, uTime: { value: 0 }, uDetail: { value: 1 }, uDetailR: { value: 140 },
      uGroundE: { value: new THREE.Vector3() }, uCanopyNear: { value: 0 }, uCanopyFill: { value: new THREE.Vector3() }, uDayF: { value: 0 },
      tTrail: { value: this.trail.tex }, tTrailD: { value: this.trail.texD }, uTrail: { value: new THREE.Vector4(0, 0, TRAIL_N, 0) },
      ...sky.uniforms,
    };
    const defines = { NEAR_MAX: this.NEAR_MAX, MID_MAX: this.MID_MAX };
    this.sunShadow = new SunShadow(renderer, this.uniforms, defines);
    Object.assign(this.uniforms, this.sunShadow.uniforms);
    const tg = TERRAIN_GLSL;
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, defines,
      vertexShader: VS.replace('${TERRAIN}', tg), fragmentShader: FS.replace('${TERRAIN}', tg),
    });
    this.geometry = patchGeometry();
    this.MAXI = 1500;
    this.instAttr = new THREE.InstancedBufferAttribute(new Float32Array(this.MAXI * 4), 4);
    this.instAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('inst', this.instAttr);
    this.geometry.instanceCount = 0;
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.pending = new Map();
    this.workers = [];
    this.jobId = 0;
    this.useWorkers = typeof Worker !== 'undefined';
    if (this.useWorkers) {
      try {
        for (let i = 0; i < 2; i++) {
          const w = new Worker('./loader_worker.js');
          w.onmessage = (e) => this._onResult(e.data);
          w.onerror = () => { this.useWorkers = false; };
          this.workers.push(w);
        }
      } catch (e) { this.useWorkers = false; }
    }
    this.frustum = new THREE.Frustum(); this.pm = new THREE.Matrix4();
    this.stats = { instances: 0, nearLoaded: 0, midLoaded: 0, loads: 0, unloads: 0 };
    this.tick = 0;
  }

  _job(job) {
    job.id = ++this.jobId;
    job.base = this.base; job.enc = this.man.height_enc;
    return new Promise((resolve, reject) => {
      if (this.useWorkers && this.workers.length) {
        this.pending.set(job.id, { resolve, reject });
        this.workers[job.id % this.workers.length].postMessage(job);
      } else loadBlock(job).then(resolve, reject);
    });
  }
  _onResult(m) {
    const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id);
    if (m.ok) p.resolve(m.r); else p.reject(new Error(m.error));
  }

  async loadFar() {
    const fm = this.man.far;
    const r = await this._job({ kind: 'far', name: 'far', res: fm.size / (fm.hres - 1) });
    const mk = (data, w, fmt, type, filt) => { const t = new THREE.DataTexture(data, w, w, fmt, type); t.minFilter = filt; t.magFilter = filt === THREE.NearestFilter ? THREE.NearestFilter : THREE.LinearFilter; t.generateMipmaps = filt === THREE.LinearMipmapLinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true; return t; };
    this.uniforms.tFarH.value = mk(r.h, r.hw, THREE.RedFormat, THREE.FloatType, THREE.NearestFilter);
    for (const [key, data, w] of [['tFarN', r.n, r.hw], ['tFarC', r.c, r.cw]]) {
      const t = this.uniforms[key].value = gpuOnly(mk(null, w, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearMipmapLinearFilter));
      gpuPut(this.renderer, t, data, w);
    }
    this.far.heights = r.h;
  }

  /** desired blocks: sorted by distance to the focus points (runner now / ahead, camera) */
  _desired(set, index, size, focus, maxDist, maxN) {
    const out = [];
    for (const b of index.values()) {
      const x0 = b.ix * size, z0 = b.iz * size;
      let best = 1e12;
      for (const f of focus) {
        const dx = Math.max(x0 - f.x, 0, f.x - (x0 + size)), dz = Math.max(z0 - f.z, 0, f.z - (z0 + size));
        best = Math.min(best, Math.hypot(dx, dz) * (f.w || 1));
      }
      if (best <= maxDist) out.push({ b, d: best });
    }
    out.sort((a, b) => a.d - b.d);
    return out.slice(0, maxN);
  }

  _stream(set, index, size, focus, maxDist, kind) {
    const want = this._desired(set, index, size, focus, maxDist, set.n);
    const wantNames = new Set(want.map(w => w.b.name));
    let changed = false;
    for (const w of want) {
      if (set.slots.some(s => s.name === w.b.name)) continue;
      // free slot: empty, or a ready slot not wanted (farthest first)
      let slot = set.slots.findIndex(s => s.state === 'empty');
      if (slot < 0) slot = set.slots.findIndex(s => s.state === 'ready' && !wantNames.has(s.name));
      if (slot < 0) break;
      const s = set.slots[slot];
      if (s.state === 'ready') { this.stats.unloads++; changed = true; }
      Object.assign(s, { name: w.b.name, ix: w.b.ix, iz: w.b.iz, x0: w.b.ix * size, z0: w.b.iz * size, state: 'loading', heights: null });
      set.info[slot].z = 0;
      const res = size / (set.hres - 1);
      this._job({ kind, name: w.b.name, res }).then(r => {
        if (s.name !== w.b.name) return; // slot was reassigned
        set.put(slot, r, this.renderer); s.state = 'ready'; this.stats.loads++;
        this._updateInfo(set, size);
      }).catch(err => { console.warn('terrain load failed', w.b.name, err); s.state = 'empty'; s.name = null; });
    }
    if (changed) this._updateInfo(set, size);
  }

  _updateInfo(set, size) {
    const ready = new Set(set.slots.filter(s => s.state === 'ready').map(s => `${s.ix},${s.iz}`));
    set.slots.forEach((s, i) => {
      const inf = set.info[i];
      if (s.state !== 'ready') { inf.set(0, 0, 0, 0); return; }
      let e = 0;
      if (!ready.has(`${s.ix - 1},${s.iz}`)) e |= 1;
      if (!ready.has(`${s.ix + 1},${s.iz}`)) e |= 2;
      if (!ready.has(`${s.ix},${s.iz - 1}`)) e |= 4;
      if (!ready.has(`${s.ix},${s.iz + 1}`)) e |= 8;
      inf.set(s.x0, s.z0, 1, e);
    });
    this.stats.nearLoaded = this.near.slots.filter(s => s.state === 'ready').length;
    this.stats.midLoaded = this.mid.slots.filter(s => s.state === 'ready').length;
  }

  /** focus: [{x,z,w}] points of interest (w>1 de-prioritises) */
  stream(focus) {
    this._stream(this.near, this.nearIndex, this.nearSize, focus, 2600, 'near');
    this._stream(this.mid, this.midIndex, this.midSize, focus, 30000, 'mid');
  }

  /** true when every wanted block for these focus points is resident */
  settled(focus) {
    const ok = (set, index, size, maxDist) => this._desired(set, index, size, focus, maxDist, set.n)
      .every(w => set.slots.some(s => s.name === w.b.name && s.state === 'ready'));
    return !!this.far.heights && ok(this.near, this.nearIndex, this.nearSize, 2600) && ok(this.mid, this.midIndex, this.midSize, 30000);
  }

  // ---- CPU height query: identical maths to terrainHeight() in the shader
  _bil(arr, n, gx, gz) {
    gx = Math.min(Math.max(gx, 0), n - 1.001); gz = Math.min(Math.max(gz, 0), n - 1.001);
    const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j, o = j * n + i;
    return (arr[o] * (1 - fx) + arr[o + 1] * fx) * (1 - fz) + (arr[o + n] * (1 - fx) + arr[o + n + 1] * fx) * fz;
  }
  _edgeW(qx, qz, e, size, band) {
    let w = 1;
    if (e & 1) w = Math.min(w, qx / band); if (e & 2) w = Math.min(w, (size - qx) / band);
    if (e & 4) w = Math.min(w, qz / band); if (e & 8) w = Math.min(w, (size - qz) / band);
    w = Math.min(1, Math.max(0, w)); return w * w * (3 - 2 * w);
  }
  heightAt(x, z) {
    const fm = this.man.far;
    let h = this.far.heights ? this._bil(this.far.heights, fm.hres, (x - fm.x0) / fm.size * (fm.hres - 1), (z - fm.z0) / fm.size * (fm.hres - 1)) : 0;
    const lv = (set, size, band) => {
      for (let i = 0; i < set.n; i++) {
        const inf = set.info[i]; if (inf.z < 0.5) continue;
        const qx = x - inf.x, qz = z - inf.y;
        if (qx >= 0 && qz >= 0 && qx < size && qz < size) {
          const w = this._edgeW(qx, qz, inf.w, size, band);
          const s = set.slots[i];
          if (w > 0 && s.heights) h = h * (1 - w) + this._bil(s.heights, set.hres, qx / size * (set.hres - 1), qz / size * (set.hres - 1)) * w;
          return;
        }
      }
    };
    lv(this.mid, this.midSize, this.uniforms.uBand.value.y);
    lv(this.near, this.nearSize, this.uniforms.uBand.value.x);
    return h;
  }
  /** linear albedo (rgb) of the near imagery at x,z (null without a near block); same 0.8 scale as the shader */
  albedoAt(x, z) {
    const set = this.near;
    for (let i = 0; i < set.n; i++) {
      const s = set.slots[i]; if (s.state !== 'ready') continue;
      const qx = x - s.x0, qz = z - s.z0;
      if (qx < 0 || qz < 0 || qx >= this.nearSize || qz >= this.nearSize) continue;
      const d = s.albedo, n = s.albedoW; if (!d) continue; // imagery averaged over ~4 m cells (decode.js thumbRGB)
      const gx = Math.min(n - 1, Math.floor(qx / this.nearSize * n)), gz = Math.min(n - 1, Math.floor(qz / this.nearSize * n));
      const o = (gz * n + gx) * 3;
      const a = [0, 1, 2].map(c => Math.pow(d[o + c] / 255, 2.2) * 0.8);
      // same soft knee as albedoKnee() in the shader (daylight form; groundRho is only used by day)
      const l = 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2], e = Math.max(l - 0.12, 0), l2 = 0.12 + e / (1 + e / 0.22);
      return a.map(v => v * l2 / Math.max(l, 1e-4));
    }
    return null;
  }
  hasNearAt(x, z) {
    return this.near.slots.some(s => s.state === 'ready' && x >= s.x0 && z >= s.z0 && x < s.x0 + this.nearSize && z < s.z0 + this.nearSize);
  }

  // ---- CDLOD selection
  update(camera) {
    const cam = camera.position;
    this.uniforms.uCam.value.copy(cam);
    this.pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pm);
    const data = this.instAttr.array; let n = 0;
    const box = new THREE.Box3();
    const R = (l) => this.R0 * Math.pow(2, l);
    const camH = cam.y;
    const ymin = -40, ymax = 1000;
    const distBox = (x0, z0, s) => {
      const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + s)), dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + s));
      const dy = Math.max(ymin - camH, 0, camH - ymax);
      return Math.hypot(dx, dy, dz);
    };
    const visible = (x0, z0, s) => { box.min.set(x0, ymin, z0); box.max.set(x0 + s, ymax, z0 + s); return this.frustum.intersectsBox(box); };
    const add = (x0, z0, s, l) => { if (n >= this.MAXI) return; data[n * 4] = x0; data[n * 4 + 1] = z0; data[n * 4 + 2] = s; data[n * 4 + 3] = l; n++; };
    const sel = (x0, z0, s, l) => {
      if (distBox(x0, z0, s) > R(l)) return false;
      if (!visible(x0, z0, s)) return true;
      if (l === 0 || distBox(x0, z0, s) > R(l - 1)) { add(x0, z0, s, l); return true; }
      const h = s / 2;
      for (const [cx, cz] of [[x0, z0], [x0 + h, z0], [x0, z0 + h], [x0 + h, z0 + h]]) {
        if (!sel(cx, cz, h, l - 1)) add(cx, cz, h, l);
      }
      return true;
    };
    // root covers 4 quadrants so that the top level has range ~R(LODS-1)
    const top = LODS - 1;
    const rs = LEAF * Math.pow(2, top);
    for (let i = -2; i < 2; i++) for (let j = -2; j < 2; j++) {
      const x0 = i * rs, z0 = j * rs;
      if (!sel(x0, z0, rs, top) && visible(x0, z0, rs)) add(x0, z0, rs, top);
    }
    this.instAttr.needsUpdate = true;
    this.instAttr.addUpdateRange?.(0, n * 4);
    this.geometry.instanceCount = n;
    this.stats.instances = n;
    this.stats.triangles = n * PATCH * PATCH * 2;
  }
}
