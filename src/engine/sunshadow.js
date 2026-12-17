// Sun shadows and sky visibility.
//
// 1. Terrain horizon maps (self-shadowing of the landscape at low sun). A GPU pass marches the
//    streamed heightfield (the same terrainHeight() the terrain mesh uses) toward the sun azimuth and
//    stores the elevation angle of the terrain horizon per texel, in two nested regions around the
//    runner (fine: ~6 m texels over 3 km, coarse: ~47 m texels over 24 km). The receiving shaders compare
//    it with the true sun elevation (soft over the 0.53 deg solar disc), so shadow edges move continuously
//    with t. Maps are computed for quantised azimuth bins (0.5 deg) and blended between the two bins that
//    bracket the sun azimuth: the result is a pure function of t (and the resident tiles).
// 2. Sky visibility: mean cos^2 of the terrain horizon over 8 azimuths (irradiance fraction of a uniform
//    sky on a horizontal surface), for ambient occlusion in valleys and gullies.
// 3. Near-field cast shadows (trees, buildings, runner) use the three.js shadow map of the sun light.
//    Built-in materials (Lambert/Standard) receive it through three.js; this module patches them so the
//    sun is also gated by the terrain horizon and the sky light by sky visibility. Terrain, structure and
//    water shaders sample the same maps through SUNSHADOW_GLSL.
//
// Texture units: WebGL2 guarantees only 16 per fragment shader, and phones and most desktop drivers offer
// exactly that. The terrain shader also binds its tile, trail and sky textures, so the three maps of a region
// (horizon for azimuth bins A and B, sky visibility) share ONE texture as three tiles side by side: two
// samplers here instead of six. tools/verify.mjs fails any program that needs more than the guaranteed units.
import * as THREE from 'three';
import { TERRAIN_GLSL } from './terrain.js';
import { HEADBEAM_GLSL } from './lighting.js';

export const AZ_BIN = 0.5;           // deg
const K_REFR = 7 / 6;                // standard refraction: effective Earth radius 7/6 R
const R_EFF = 6371000 * K_REFR;

// receiving side (ShaderMaterials of the engine); needs uSunDirW from SKY_GLSL
export const SUNSHADOW_GLSL = /* glsl */`
uniform sampler2D tHz0; uniform sampler2D tHz1; // per region: tiles [horizon bin, horizon bin, sky visibility] side by side
uniform vec4 uHz0; uniform vec4 uHz1;   // x0, z0, size, valid
uniform vec4 uHzT0; uniform vec4 uHzT1; // tile holding bin A, tile holding bin B, half a texel (tile uv), -
uniform float uHzMix;                   // blend between azimuth bins A and B
uniform float uHzOn;                    // 0 = off (night); fades 0..1 around sunrise (sky visibility)
uniform sampler2D tSunShadow; uniform mat4 uSunShadowMat; uniform vec4 uSunShadowP; // texel, on, bias, -
float baHzW(vec2 uv) { vec2 e = min(uv, 1.0 - uv); return clamp(min(e.x, e.y) * 16.0, 0.0, 1.0); }
// region uv -> atlas uv of one tile (x kept half a texel inside the tile so filtering never reads its neighbour)
vec2 baHzUv(vec2 u, float tile, float ht) { return vec2((clamp(u.x, ht, 1.0 - ht) + tile) / 3.0, u.y); }
// elevation angle (rad) of the terrain horizon toward the sun at world xz, and the weight of valid data
float baHorizon(vec2 p, out float w) {
  vec2 u0 = (p - uHz0.xy) / uHz0.z, u1 = (p - uHz1.xy) / uHz1.z;
  float w0 = uHz0.w * baHzW(u0), w1 = uHz1.w * baHzW(u1);
  float h0 = mix(texture2D(tHz0, baHzUv(u0, uHzT0.x, uHzT0.z)).r, texture2D(tHz0, baHzUv(u0, uHzT0.y, uHzT0.z)).r, uHzMix);
  float h1 = mix(texture2D(tHz1, baHzUv(u1, uHzT1.x, uHzT1.z)).r, texture2D(tHz1, baHzUv(u1, uHzT1.y, uHzT1.z)).r, uHzMix);
  w = max(w0, w1);
  return mix(h1, h0, w0);
}
// fraction of the solar disc above the terrain horizon (heightAbove: receiver height above the ground)
float baTerrainSun(vec3 wp, float heightAbove) {
  if (uHzOn <= 0.0) return 1.0;
  float w; float hz = baHorizon(wp.xz, w);
  float el = asin(clamp(uSunDirW.y, -1.0, 1.0));
  // objects above the ground see past a near horizon a little sooner (crude: 1 m per 120 m of horizon distance ~ 0.5 deg/m)
  hz -= heightAbove * 0.004;
  float v = smoothstep(-0.0060, 0.0060, el - hz);
  return mix(1.0, v, w);
}
float baSkyVis(vec2 p) {
  if (uHzOn <= 0.0) return 1.0;
  vec2 u0 = (p - uHz0.xy) / uHz0.z, u1 = (p - uHz1.xy) / uHz1.z;
  float w0 = uHz0.w * baHzW(u0), w1 = uHz1.w * baHzW(u1);
  float s = mix(mix(1.0, texture2D(tHz1, baHzUv(u1, 2.0, uHzT1.z)).r, w1), texture2D(tHz0, baHzUv(u0, 2.0, uHzT0.z)).r, w0);
  return mix(1.0, s, uHzOn);
}
float baUnpack(vec4 v) { return dot(v, vec4(255.0 / 256.0 / vec3(1.0, 256.0, 65536.0), 1.0 / 16777216.0)); }
float baShadowTap(vec2 uv, float z) { return step(z, baUnpack(texture2D(tSunShadow, uv))); }
// near-field cast shadow from the three.js sun shadow map (PCF, 3x3 bilinear-weighted)
float baCastShadow(vec3 wp, vec3 n) {
  if (uSunShadowP.y < 0.5) return 1.0;
  vec4 sc = uSunShadowMat * vec4(wp + n * 0.06, 1.0);
  vec3 c = sc.xyz / sc.w;
  if (c.x <= 0.0 || c.x >= 1.0 || c.y <= 0.0 || c.y >= 1.0 || c.z >= 1.0) return 1.0;
  float z = c.z + uSunShadowP.z;
  vec2 tx = vec2(uSunShadowP.x);
  vec2 st = c.xy / tx - 0.5; vec2 f = fract(st); vec2 b = (floor(st) + 0.5) * tx;
  float s = 0.0;
  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
    float wx = i == -1 ? 1.0 - f.x : (i == 2 ? f.x : 1.0);
    float wy = j == -1 ? 1.0 - f.y : (j == 2 ? f.y : 1.0);
    s += wx * wy * baShadowTap(b + vec2(float(i), float(j)) * tx, z);
  }
  s /= 9.0;
  // fade out toward the edge of the shadow frustum (no hard square border)
  vec2 e = min(c.xy, 1.0 - c.xy);
  return mix(1.0, s, clamp(min(e.x, e.y) * 12.0, 0.0, 1.0));
}
`;

// ---- generation passes
const QUAD_VS = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const HZ_FS = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform vec4 uRegion;     // x0, z0, size, texels
uniform vec2 uDir;        // unit horizontal direction toward the sun azimuth (world x, z)
uniform vec3 uMarch;      // first step (m), ratio, steps
${'${TERRAIN}'}
float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec2 p = uRegion.xy + vUv * uRegion.z;
  float h0 = terrainHeight(p) + 0.3;
  float best = -0.2;
  float d = uMarch.x * (0.75 + 0.5 * hash(p));
  for (int i = 0; i < MARCH_N; i++) {
    float h = terrainHeight(p + uDir * d) - d * d / ${(2 * R_EFF).toFixed(1)};
    best = max(best, atan(h - h0, d));
    d *= uMarch.y;
  }
  gl_FragColor = vec4(best, 0.0, 0.0, 1.0);
}`;
const SKYV_FS = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform vec4 uRegion; uniform vec3 uMarch;
${'${TERRAIN}'}
void main() {
  vec2 p = uRegion.xy + vUv * uRegion.z;
  float h0 = terrainHeight(p) + 0.3;
  float acc = 0.0;
  for (int k = 0; k < 8; k++) {
    float a = float(k) * 0.785398 + 0.39;
    vec2 dir = vec2(cos(a), sin(a));
    float best = 0.0; float d = uMarch.x;
    for (int i = 0; i < SKYV_N; i++) { best = max(best, (terrainHeight(p + dir * d) - h0) / d); d *= uMarch.y; }
    float s = best / sqrt(1.0 + best * best); // sin of horizon elevation
    acc += 1.0 - s * s;
  }
  gl_FragColor = vec4(acc / 8.0, 0.0, 0.0, 1.0);
}`;

const SKY_TILE = 2; // tiles 0 and 1 hold the two azimuth bins (whichever is free takes the next bin)
function rt(n) {
  const t = new THREE.WebGLRenderTarget(3 * n, n, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  t.texture.wrapS = t.texture.wrapT = THREE.ClampToEdgeWrapping;
  t.scissorTest = true; // each pass draws (and clears) one tile
  return t;
}

export class SunShadow {
  constructor(renderer, terrainUniforms, defines, quality) {
    this.renderer = renderer;
    const fineN = { low: 256, medium: 512, high: 1024 }[quality] || 512, coarseN = quality === 'low' ? 256 : 512;
    // level: texture size, region size (m), recentre grid (m), march params
    this.levels = [
      { n: fineN, size: 3072, grid: 512, march: [2.5, 1.13, 64], sky: [2.0, 1.45, 11] },
      { n: coarseN, size: 24576, grid: 2048, march: [30, 1.13, 52], sky: [24, 1.45, 9] },
    ].map(l => ({ ...l, T: rt(l.n), A: 0, B: 1, binA: null, binB: null, key: null, skyKey: null, x0: 0, z0: 0 })); // A, B: tile of each bin
    this.uniforms = {
      tHz0: { value: this.levels[0].T.texture }, tHz1: { value: this.levels[1].T.texture },
      uHz0: { value: new THREE.Vector4(0, 0, 1, 0) }, uHz1: { value: new THREE.Vector4(0, 0, 1, 0) },
      uHzT0: { value: new THREE.Vector4(0, 1, 0.5 / this.levels[0].n, 0) }, uHzT1: { value: new THREE.Vector4(0, 1, 0.5 / this.levels[1].n, 0) },
      uHzMix: { value: 0 }, uHzOn: { value: 0 },
      tSunShadow: { value: null }, uSunShadowMat: { value: new THREE.Matrix4() }, uSunShadowP: { value: new THREE.Vector4(1 / 2048, 0, -0.0004, 0) },
    };
    const mk = (fs, extra) => new THREE.ShaderMaterial({
      uniforms: { ...terrainUniforms, uRegion: { value: new THREE.Vector4() }, uDir: { value: new THREE.Vector2(1, 0) }, uMarch: { value: new THREE.Vector3() } },
      defines: { ...defines, ...extra }, vertexShader: QUAD_VS, fragmentShader: fs.replace('${TERRAIN}', TERRAIN_GLSL), depthTest: false, depthWrite: false,
    });
    this.hzMat = mk(HZ_FS, { MARCH_N: 64 });
    this.hzMatC = mk(HZ_FS, { MARCH_N: 52 });
    this.skyMat = mk(SKYV_FS, { SKYV_N: 11 });
    this.skyMatC = mk(SKYV_FS, { SKYV_N: 9 });
    this.scene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.passes = 0;
  }

  _render(mat, L, tile) {
    const r = this.renderer, prev = r.getRenderTarget(), T = L.T;
    T.viewport.set(tile * L.n, 0, L.n, L.n); T.scissor.set(tile * L.n, 0, L.n, L.n);
    this.quad.material = mat; r.setRenderTarget(T); r.render(this.scene, this.cam); r.setRenderTarget(prev);
    this.passes++;
  }
  _hz(li, bin, tile) {
    const L = this.levels[li], m = li === 0 ? this.hzMat : this.hzMatC;
    const a = bin * AZ_BIN * Math.PI / 180; // grid azimuth: +x east, -z north
    m.uniforms.uDir.value.set(Math.sin(a), -Math.cos(a));
    m.uniforms.uRegion.value.set(L.x0, L.z0, L.size, L.n);
    m.uniforms.uMarch.value.set(...L.march);
    this._render(m, L, tile);
  }

  /** centre: {x,z} (runner); sunDir world unit vector; on: 0..1 strength (0 = off); tileGen changes when blocks load */
  update(centre, sunDir, on, tileGen) {
    const U = this.uniforms;
    U.uHzOn.value = on;
    if (!(on > 0)) return;
    const az = ((Math.atan2(sunDir[0], -sunDir[2]) * 180 / Math.PI) + 360) % 360;
    const fb = az / AZ_BIN, b0 = Math.floor(fb), mix = fb - b0;
    this.levels.forEach((L, li) => {
      const x0 = Math.round(centre.x / L.grid) * L.grid - L.size / 2, z0 = Math.round(centre.z / L.grid) * L.grid - L.size / 2;
      const key = `${x0},${z0},${tileGen}`;
      if (key !== L.key) { L.key = key; L.x0 = x0; L.z0 = z0; L.binA = L.binB = null; }
      if (L.skyKey !== key) {
        const m = li === 0 ? this.skyMat : this.skyMatC;
        m.uniforms.uRegion.value.set(L.x0, L.z0, L.size, L.n); m.uniforms.uMarch.value.set(...L.sky);
        this._render(m, L, SKY_TILE); L.skyKey = key;
      }
      // keep bins (b0, b0+1) in tiles A, B; reuse a tile when the sun moves by one bin
      if (L.binA !== b0 || L.binB !== b0 + 1) {
        if (L.binB === b0) { [L.A, L.B] = [L.B, L.A]; L.binA = b0; L.binB = null; }
        else if (L.binA === b0 + 1) { [L.A, L.B] = [L.B, L.A]; L.binB = b0 + 1; L.binA = null; }
        if (L.binA !== b0) { this._hz(li, b0, L.A); L.binA = b0; }
        if (L.binB !== b0 + 1) { this._hz(li, b0 + 1, L.B); L.binB = b0 + 1; }
      }
      const T = li === 0 ? U.uHzT0.value : U.uHzT1.value; T.x = L.A; T.y = L.B;
      (li === 0 ? U.uHz0 : U.uHz1).value.set(L.x0, L.z0, L.size, 1);
    });
    U.uHzMix.value = mix;
  }

  /** CPU estimate of the sunlit fraction at a ground point (same march as the GPU pass, for exposure) */
  static cpuSunVis(terrain, x, z, sunDir) {
    const el = Math.asin(Math.max(-1, Math.min(1, sunDir[1])));
    const hl = Math.hypot(sunDir[0], sunDir[2]) || 1, dx = sunDir[0] / hl, dz = sunDir[2] / hl;
    const h0 = terrain.heightAt(x, z) + 1.0;
    let best = -0.2, d = 3;
    for (let i = 0; i < 60; i++) { best = Math.max(best, Math.atan2(terrain.heightAt(x + dx * d, z + dz * d) - d * d / (2 * R_EFF) - h0, d)); d *= 1.14; }
    const s = Math.min(1, Math.max(0, (el - best + 0.006) / 0.012));
    return s * s * (3 - 2 * s);
  }
}

// ---- built-in materials (Lambert / Standard / Phong): gate the sun by the terrain horizon and the sky light by sky visibility
let patchedUniforms = null;
const VS_DECL = 'varying vec3 vBAW;\n';
const VS_CODE = `
  { vec4 baw = vec4(transformed, 1.0);
  #ifdef USE_BATCHING
  baw = batchingMatrix * baw;
  #endif
  #ifdef USE_INSTANCING
  baw = instanceMatrix * baw;
  #endif
  vBAW = (modelMatrix * baw).xyz; }
`;
export function patchBuiltinMaterials(uniforms) {
  patchedUniforms = uniforms;
  const orig = THREE.Material.prototype.onBeforeCompile;
  THREE.Material.prototype.onBeforeCompile = function (shader, renderer) {
    orig.call(this, shader, renderer);
    if (!patchedUniforms || this.isShaderMaterial) return;
    const fs = shader.fragmentShader;
    if (!fs.includes('#include <lights_fragment_begin>') || !shader.vertexShader.includes('#include <project_vertex>')) return;
    for (const k of ['tHz0', 'tHz1', 'uHz0', 'uHz1', 'uHzT0', 'uHzT1', 'uHzMix', 'uHzOn', 'uSunDirW']) if (patchedUniforms[k]) shader.uniforms[k] = patchedUniforms[k];
    shader.vertexShader = VS_DECL + shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n' + VS_CODE);
    const decl = VS_DECL + 'uniform vec3 uSunDirW;\n' + SUNSHADOW_GLSL.split('float baUnpack')[0] + HEADBEAM_GLSL;
    // the one spot light is the runner's headlights: the engine's beam pattern in place of three.js's round cone
    const pars = THREE.ShaderChunk.lights_pars_begin.replace('getSpotAttenuation( spotLight.coneCos, spotLight.penumbraCos, angleCos )',
      'baBeamShape( - light.direction, - spotLight.direction, normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ) )');
    const lights = THREE.ShaderChunk.lights_fragment_begin
      .replace('getDirectionalLightInfo( directionalLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= baSun;')
      .replace('irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );', 'irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal ) * baSky;');
    shader.fragmentShader = decl + fs.replace('#include <lights_pars_begin>', pars).replace('#include <lights_fragment_begin>',
      `float baSun = baTerrainSun(vBAW, 1.0); float baSky = baSkyVis(vBAW.xz);\n${lights}`);
  };
}
