// Terrain: CDLOD quadtree mesh (one instanced draw call) displaced in the vertex
// shader from streamed height blocks at three resolutions (near 2 m, mid 32 m,
// far 160 m). Colour/normal/path-mask textures live in texture arrays; blocks are
// streamed around the runner and the seams between levels are blended in-shader.
import * as THREE from 'three';
import { SKY_GLSL } from './sky.js';
import { loadBlock } from './decode.js';
import { SunShadow, SUNSHADOW_GLSL } from './sunshadow.js';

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
uniform vec3 uHeadPos; uniform vec3 uHeadDir; uniform vec4 uHead; // rgb*I (pre-exposed cd), cosOuter in w
uniform float uHeadInner;
float headProfile(float c){ float a = acos(clamp(c, -1.0, 1.0)); return exp(-a * a / 0.08) + 0.05 * exp(-a * a / 0.6); }
uniform vec4 uLocalP[16]; uniform vec4 uLocalC[16]; // world pos + range; rgb*I (pre-exposed cd)
uniform float uHaze;      // extinction (1/m) at sea level
uniform float uTime;
uniform float uDetail;
${'${TERRAIN}'}
${SKY_GLSL}
${SUNSHADOW_GLSL}
#include <logdepthbuf_pars_fragment>
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y); }
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
vec3 srgbToLinear(vec3 c) { return pow(c, vec3(2.2)); }

void sampleSurface(vec2 p, out vec3 albedo, out vec3 nrm, out float path) {
  vec2 fuv = (p - uFar.xy) / uFar.z;
  albedo = texture(tFarC, fuv).rgb;
  vec3 n4 = texture(tFarN, fuv * (uFarRes.x - 1.0) / uFarRes.x + 0.5 / uFarRes.x).rgb;
  nrm = vec3(n4.r * 2.0 - 1.0, n4.b, n4.g * 2.0 - 1.0);
  path = 0.0;
  int l; float w; vec2 q;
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
    albedo = mix(albedo, c.rgb, w);
    path = c.a * w;
    vec3 m4 = texture(tNearN, vec3(uv * (uGrid.y - 1.0) / uGrid.y + 0.5 / uGrid.y, float(l))).rgb;
    nrm = mix(nrm, vec3(m4.r * 2.0 - 1.0, m4.b, m4.g * 2.0 - 1.0), w);
  }
  nrm = normalize(nrm);
  albedo = srgbToLinear(albedo) * 0.8; // NAIP is brighter than true surface albedo
}

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vWorld.xz;
  vec3 alb, n; float path;
  sampleSurface(p, alb, n, path);
  vec3 V = uCam - vWorld; float dist = length(V); V /= dist;
  // ---- procedural near-field detail
  float dfade = clamp(1.0 - dist / 90.0, 0.0, 1.0) * uDetail;
  if (dfade > 0.0) {
    float lum = dot(alb, vec3(0.2126, 0.7152, 0.0722));
    float sat = (max(alb.r, max(alb.g, alb.b)) - min(alb.r, min(alb.g, alb.b))) / max(1e-4, max(alb.r, max(alb.g, alb.b)));
    float n1 = fbm(p * 2.3), n2 = vnoise(p * 9.0), n3 = vnoise(p * 31.0);
    // grass / scrub: brightness + hue jitter, blade-scale speckle
    float green = clamp((alb.g - alb.r) * 12.0 + 0.3, 0.0, 1.0);
    vec3 grass = alb * (0.72 + 0.5 * n1) * (0.85 + 0.3 * n3);
    grass = mix(grass, grass * vec3(0.8, 1.08, 0.75), green * n2 * 0.6);
    // wildflowers (March): sparse yellow/white dots on green slopes
    // tiny 3-5 cm blooms (California poppy orange / goldfields yellow / white), in drifts, only close up
    vec2 fq = p * 18.0; vec2 fc = floor(fq);
    float fh = hash12(fc);
    float fdot = smoothstep(0.32, 0.12, length(fract(fq) - 0.5 + (vec2(hash12(fc + 7.1), hash12(fc + 3.3)) - 0.5) * 0.3));
    float drift = smoothstep(0.62, 0.78, fbm(p * 0.35 + 11.0));
    float fl = step(0.9, fh) * fdot * drift * green * smoothstep(22.0, 6.0, dist);
    vec3 fcol = fh > 0.97 ? vec3(0.62, 0.22, 0.03) : (fh > 0.94 ? vec3(0.60, 0.52, 0.08) : vec3(0.6, 0.6, 0.55));
    grass = mix(grass, fcol, fl);
    // trail / road surface
    float pave = smoothstep(0.16, 0.06, sat) * smoothstep(0.05, 0.12, lum);
    vec3 dirt = vec3(0.30, 0.24, 0.17) * (0.75 + 0.45 * n1) * (0.8 + 0.4 * n3);
    vec3 gravel = dirt * (0.7 + 0.6 * step(0.7, hash12(floor(p * 18.0))));
    vec3 asphalt = vec3(0.075) * (0.85 + 0.3 * n3) * (0.9 + 0.2 * n1);
    vec3 surf = mix(mix(dirt, gravel, 0.5), asphalt, pave);
    // rock on steep ground
    float rock = smoothstep(0.78, 0.6, n.y);
    vec3 rocky = vec3(0.28, 0.26, 0.24) * (0.6 + 0.8 * fbm(p * 1.3 + 4.0));
    vec3 d = mix(grass, rocky, rock * 0.7);
    d = mix(d, surf, smoothstep(0.25, 0.75, path));
    alb = mix(alb, d, dfade);
    // micro normal perturbation
    vec2 g = vec2(vnoise(p * 6.0 + 3.1) - 0.5, vnoise(p * 6.0 - 7.7) - 0.5) * 0.35 * dfade * (1.0 - path * 0.5);
    n = normalize(n + vec3(g.x, 0.0, g.y));
  } else {
    // far: keep trails a little visible
    alb = mix(alb, vec3(0.30, 0.25, 0.19), path * 0.5);
  }
  alb = clamp(alb, 0.0, 0.9);
  // ---- lighting (pre-exposed illuminance, lux)
  float sunVis = baTerrainSun(vWorld, 0.0) * baCastShadow(vWorld, n);
  vec3 E = uSunE * max(dot(n, uSunDirW), 0.0) * sunVis;
  E += uSkyE * (0.55 + 0.45 * n.y) * baSkyVis(p);
  // headlamp
  vec3 hl = uHeadPos - vWorld; float hd = length(hl); hl /= hd;
  float cosA = dot(-hl, uHeadDir);
  float spot = headProfile(cosA);
  E += uHead.rgb * spot * max(dot(n, hl), 0.0) / (hd * hd + 1.5);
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

class LayerSet {
  constructor(n, hres, cres, kind) {
    this.n = n; this.hres = hres; this.cres = cres; this.kind = kind;
    this.H = new THREE.DataArrayTexture(new Float32Array(hres * hres * n), hres, hres, n);
    this.H.format = THREE.RedFormat; this.H.type = THREE.FloatType; this.H.minFilter = this.H.magFilter = THREE.NearestFilter; this.H.generateMipmaps = false;
    this.N = new THREE.DataArrayTexture(new Uint8Array(hres * hres * 4 * n), hres, hres, n);
    this.N.minFilter = THREE.LinearMipmapLinearFilter; this.N.magFilter = THREE.LinearFilter; this.N.generateMipmaps = true;
    this.C = new THREE.DataArrayTexture(new Uint8Array(cres * cres * 4 * n), cres, cres, n);
    this.C.minFilter = THREE.LinearMipmapLinearFilter; this.C.magFilter = THREE.LinearFilter; this.C.generateMipmaps = true; this.C.anisotropy = 4;
    for (const t of [this.H, this.N, this.C]) { t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true; }
    this.slots = Array.from({ length: n }, () => ({ name: null, state: 'empty', ix: 0, iz: 0, x0: 0, z0: 0, used: 0 }));
    this.info = Array.from({ length: n }, () => new THREE.Vector4(0, 0, 0, 0));
  }
  put(slot, r) {
    const s = this.slots[slot];
    this.H.image.data.set(r.h, slot * this.hres * this.hres);
    this.N.image.data.set(r.n, slot * this.hres * this.hres * 4);
    this.C.image.data.set(r.c, slot * this.cres * this.cres * 4);
    for (const t of [this.H, this.N, this.C]) { t.addLayerUpdate(slot); t.needsUpdate = true; }
    s.heights = this.H.image.data.subarray(slot * this.hres * this.hres, (slot + 1) * this.hres * this.hres);
  }
}

export class Terrain {
  constructor({ renderer, manifest, base, quality, sky, onProgress }) {
    this.renderer = renderer; this.man = manifest; this.base = base; this.sky = sky;
    const q = quality || 'medium';
    this.NEAR_MAX = { low: 4, medium: 6, high: 8 }[q] || 6;
    this.MID_MAX = { low: 4, medium: 6, high: 6 }[q] || 6;
    this.R0 = { low: 50, medium: 70, high: 100 }[q] || 70;
    const nm = manifest.near, mm = manifest.mid, fm = manifest.far;
    this.nearSize = nm.size; this.midSize = mm.size;
    this.near = new LayerSet(this.NEAR_MAX, nm.hres, nm.cres, 'near');
    this.midHalf = q !== 'high';
    this.mid = new LayerSet(this.MID_MAX, mm.hres, this.midHalf ? mm.cres / 2 : mm.cres, 'mid');
    this.far = { H: null, N: null, C: null, heights: null, hres: fm.hres };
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
      uHeadPos: { value: new THREE.Vector3() }, uHeadDir: { value: new THREE.Vector3(0, -1, 0) }, uHead: { value: new THREE.Vector4(0, 0, 0, 0.9) }, uHeadInner: { value: 0.97 },
      uLocalP: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) }, uLocalC: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
      uHaze: { value: 1.3e-4 }, uTime: { value: 0 }, uDetail: { value: 1 },
      ...sky.uniforms,
    };
    const defines = { NEAR_MAX: this.NEAR_MAX, MID_MAX: this.MID_MAX };
    this.sunShadow = new SunShadow(renderer, this.uniforms, defines, q);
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
    this.uniforms.tFarN.value = mk(r.n, r.hw, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearMipmapLinearFilter);
    this.uniforms.tFarC.value = mk(r.c, r.cw, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearMipmapLinearFilter);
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
      this._job({ kind, name: w.b.name, res, half: kind === 'mid' && this.midHalf }).then(r => {
        if (s.name !== w.b.name) return; // slot was reassigned
        set.put(slot, r); s.state = 'ready'; this.stats.loads++;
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
