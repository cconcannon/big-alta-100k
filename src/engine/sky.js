// Sky: atmosphere LUT texture, sky dome, sun disc, stars, light-pollution glow,
// plus the derived scene lighting (sun/ambient illuminance) for a given time.
import * as THREE from 'three';
import { computeSkyLUT, integrateLUT, nightSky, sunIlluminance, LUT_W, LUT_H } from './atmosphere.js';
import { sunPosition, raceTimeToMs, equatorialToWorldMatrix, altAzToWorld, gridConvergence } from '../astro.js';

export const SKY_GLSL = /* glsl */`
uniform sampler2D tSkyLUT;
uniform sampler2D tSkyLP;
uniform vec3 uSunDirW;
uniform float uSkyScale;
uniform float uExposure; uniform float uSkyExposure;
uniform vec3 uNightSky;
uniform vec3 uMoonSky; // styled moonlit sky (lighting.js MOON_SKY), zero by day
uniform float uLightsOn;
#ifndef PI
#define PI 3.141592653589793
#endif
vec3 lightPollution(vec3 dir) {
  float az = atan(dir.x, -dir.z);
  float u = fract(az / (2.0 * PI) + 1.0);
  vec3 h = texture(tSkyLP, vec2(u, 0.5)).rgb;
  float el = max(dir.y, -0.02);
  return h * (exp(-el / 0.07) * 0.75 + exp(-el / 0.35) * 0.25) * uLightsOn;
}
vec3 skyRadiance(vec3 dir) {
  float el = asin(clamp(dir.y, -1.0, 1.0));
  vec2 hd = dir.xz; vec2 sd = uSunDirW.xz;
  float lh = length(hd), ls = length(sd);
  float cphi = (lh > 1e-5 && ls > 1e-5) ? dot(hd / lh, sd / ls) : 1.0;
  float phi = acos(clamp(cphi, -1.0, 1.0));
  float u = sqrt(phi / PI);
  float v = 0.5 + 0.5 * sign(el) * sqrt(abs(el) / (PI * 0.5));
  vec3 L = texture(tSkyLUT, vec2(u, v)).rgb * uSkyScale;
  float s = max(0.02, sin(max(el, 0.0)));
  L += uNightSky * (1.0 + 1.6 * pow(1.0 - s, 3.0));
  L += uMoonSky * (1.0 + 0.8 * pow(1.0 - s, 3.0));
  L += lightPollution(dir);
  return L;
}
`;

const SKY_VS = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
  gl_Position = vec4(p.xy, p.w * 0.9999, p.w);
}`;
const SKY_FS = /* glsl */`
precision highp float;
varying vec3 vDir;
uniform vec3 uSunDisc; // radiance of the sun disc (already includes transmittance)
uniform float uSunCos;
${SKY_GLSL}
void main() {
  vec3 d = normalize(vDir);
  vec3 L = skyRadiance(d);
  float c = dot(d, uSunDirW);
  if (c > uSunCos) {
    float r = sqrt(max(0.0, 1.0 - (1.0 - c) / (1.0 - uSunCos)));
    L += uSunDisc * (0.4 + 0.6 * r); // limb darkening
  }
  // below the horizon (seen past the terrain edge): dim towards a dark sea-haze colour
  if (d.y < 0.0) L *= exp(d.y * 12.0);
  gl_FragColor = vec4(L * uSkyExposure, 1.0);
}`;

const STAR_VS = /* glsl */`
attribute vec3 eq;      // J2000 unit vector
attribute vec2 magk;    // V magnitude, temperature K
uniform mat3 uEqToWorld;
uniform float uExposure; uniform float uSkyExposure;
uniform float uPixelScale;
uniform float uTime;
varying vec3 vCol;
vec3 bb(float T) { // approximate blackbody colour (linear)
  float t = T / 1000.0;
  vec3 c = vec3(1.0, clamp(0.39 * log(t) - 0.14, 0.0, 1.2), clamp(0.54 * log(t - 1.0) - 0.48, 0.0, 1.4));
  return c / max(c.r, max(c.g, c.b));
}
void main() {
  vec3 d = uEqToWorld * eq;
  float el = d.y;
  // extinction with airmass (Kasten-Young), k=0.28 mag/airmass (hazy coastal sky)
  float h = degrees(asin(clamp(el, -1.0, 1.0)));
  float X = 1.0 / (max(el, 0.0) + 0.50572 * pow(max(h + 6.07995, 0.1), -1.6364));
  float mag = magk.x + 0.28 * X;
  // illuminance (lux) of the star -> radiance over a ~2.2 px sprite
  float E = 2.54e-6 * pow(10.0, -0.4 * mag);
  float tw = 1.0 + 0.18 * sin(uTime * (7.0 + fract(magk.y * 0.0137) * 11.0) + magk.y);
  float L = E * uPixelScale * tw;
  vCol = bb(magk.y) * L * uSkyExposure;
  float bright = max(vCol.r, max(vCol.g, vCol.b));
  gl_PointSize = clamp(1.6 + log2(1.0 + bright) * 0.9, 1.6, 6.0);
  vCol /= (gl_PointSize * gl_PointSize / 4.0);
  if (el < -0.01) vCol = vec3(0.0);
  vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(d, 1.0);
  gl_Position = vec4(p.xy, p.w * 0.9999, p.w);
}`;
const STAR_FS = /* glsl */`
precision highp float;
varying vec3 vCol;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  float a = exp(-r2 * 3.0);
  gl_FragColor = vec4(vCol * a * 2.2, 1.0);
}`;

export class Sky {
  constructor(starsJson) {
    this.lutData = new Float32Array(LUT_W * LUT_H * 4);
    this.lutTex = new THREE.DataTexture(new Uint16Array(LUT_W * LUT_H * 4), LUT_W, LUT_H, THREE.RGBAFormat, THREE.HalfFloatType);
    this.lutTex.magFilter = this.lutTex.minFilter = THREE.LinearFilter;
    this.lutTex.wrapS = THREE.ClampToEdgeWrapping; this.lutTex.wrapT = THREE.ClampToEdgeWrapping;
    this.lpData = new Uint16Array(64 * 4);
    this.lpTex = new THREE.DataTexture(this.lpData, 64, 1, THREE.RGBAFormat, THREE.HalfFloatType);
    this.lpTex.magFilter = this.lpTex.minFilter = THREE.LinearFilter; this.lpTex.wrapS = THREE.RepeatWrapping;
    this.skyExp = { value: 1 };
    this.uniforms = {
      tSkyLUT: { value: this.lutTex }, tSkyLP: { value: this.lpTex }, uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
      uSkyScale: { value: 1 }, uExposure: { value: 1 }, uNightSky: { value: new THREE.Vector3() }, uMoonSky: { value: new THREE.Vector3() }, uLightsOn: { value: 1 },
    };
    const dome = new THREE.SphereGeometry(1, 48, 32);
    this.domeMat = new THREE.ShaderMaterial({
      uniforms: { ...this.uniforms, uSkyExposure: this.skyExp, uSunDisc: { value: new THREE.Vector3() }, uSunCos: { value: Math.cos(0.267 * Math.PI / 180) } },
      vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: false,
    });
    this.dome = new THREE.Mesh(dome, this.domeMat);
    this.dome.frustumCulled = false; this.dome.renderOrder = -1000;
    this.stars = this._buildStars(starsJson);
    this.key = '';
    this.state = {};
    this.sunTimeOverride = null;
  }

  _buildStars(list) {
    const eq = [], mk = [];
    for (const [raD, decD, v, K] of list) { // [ra_deg, dec_deg, V, K] J2000
      if (v > 6.0) continue;
      const ra = raD * Math.PI / 180, dec = decD * Math.PI / 180;
      eq.push(Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec));
      mk.push(v, K || 6000);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('eq', new THREE.Float32BufferAttribute(eq, 3));
    g.setAttribute('magk', new THREE.Float32BufferAttribute(mk, 2));
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(eq.length), 3));
    this.starU = { uEqToWorld: { value: new THREE.Matrix3() }, uExposure: this.uniforms.uExposure, uSkyExposure: this.skyExp, uPixelScale: { value: 1 }, uTime: { value: 0 } };
    const m = new THREE.ShaderMaterial({ uniforms: this.starU, vertexShader: STAR_VS, fragmentShader: STAR_FS, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, transparent: true });
    const p = new THREE.Points(g, m); p.frustumCulled = false; p.renderOrder = -999;
    this.starCount = eq.length / 3;
    return p;
  }

  /** Light-pollution profile from city lights: lights = [{x,z,w}] aggregated (already world frame). */
  setLightPollution(observer, lightsAgg) {
    const bins = new Float64Array(64 * 3);
    for (const L of lightsAgg) {
      const dx = L.x - observer.x, dz = L.z - observer.z; const d = Math.hypot(dx, dz);
      if (d < 600) continue;
      const az = Math.atan2(dx, -dz); // grid azimuth
      const w = L.w / Math.pow(d / 1000, 1.9);
      const spread = Math.min(1.2, Math.max(0.05, 2500 / d)); // angular half-width
      for (let k = -6; k <= 6; k++) {
        const a = az + k / 6 * spread;
        const b = ((Math.round((a / (2 * Math.PI)) * 64) % 64) + 64) % 64;
        const g = Math.exp(-(k * k) / 12);
        bins[b * 3] += w * g * L.r; bins[b * 3 + 1] += w * g * L.g; bins[b * 3 + 2] += w * g * L.b;
      }
    }
    // calibrated: SF downtown at ~8 km gives ~0.05 cd/m2 at the horizon
    const K = 2.2e-8;
    for (let i = 0; i < 64; i++) for (let c = 0; c < 3; c++) this.lpData[i * 4 + c] = THREE.DataUtils.toHalfFloat(Math.min(6e4, bins[i * 3 + c] * K));
    this.lpTex.needsUpdate = true;
  }

  /** Update for race time t. Returns lighting state (physical units). */
  update(t, lat, lon, obsY, mode) {
    // day mode: 10:30 PDT. sunTimeOverride (dev only, BA.debug.setSunTime) decouples sun/sky time from race time
    const ms = mode === 'day' ? raceTimeToMs(4 * 3600 + 1800) : raceTimeToMs(this.sunTimeOverride ?? t);
    const sp = sunPosition(ms, lat, lon);
    const el = sp.alt * Math.PI / 180;
    const dir = altAzToWorld(sp.alt, sp.az, lat, lon);
    const qEl = Math.round(sp.alt * 20) / 20; // quantised for a deterministic cached LUT
    const qH = Math.round(Math.max(0, obsY) / 50) * 50;
    const key = `${qEl}|${qH}`;
    if (key !== this.key) {
      computeSkyLUT(qEl * Math.PI / 180, qH, 1.6, this.lutData);
      let mx = 1e-9; for (let i = 0; i < this.lutData.length; i += 4) mx = Math.max(mx, this.lutData[i], this.lutData[i + 1], this.lutData[i + 2]);
      const scale = mx / 1e4;
      const d = this.lutTex.image.data;
      for (let i = 0; i < this.lutData.length; i++) d[i] = THREE.DataUtils.toHalfFloat(i % 4 === 3 ? 1 : this.lutData[i] / scale);
      this.lutTex.needsUpdate = true;
      this.uniforms.uSkyScale.value = scale;
      this.integ = integrateLUT(this.lutData);
      this.key = key;
    }
    const ns = nightSky(0.6);
    this.uniforms.uNightSky.value.set(...nightSky(Math.PI / 2));
    this.uniforms.uSunDirW.value.set(dir[0], dir[1], dir[2]);
    const Esun = sunIlluminance(el, obsY);
    // sun disc radiance = E / solid angle of the disc
    const omega = 6.8e-5;
    this.domeMat.uniforms.uSunDisc.value.set(Math.min(Esun[0] / omega, 6e7), Math.min(Esun[1] / omega, 6e7), Math.min(Esun[2] / omega, 6e7));
    const M = equatorialToWorldMatrix(ms, lat, lon);
    this.starU.uEqToWorld.value.set(M[0][0], M[0][1], M[0][2], M[1][0], M[1][1], M[1][2], M[2][0], M[2][1], M[2][2]);
    this.starU.uTime.value = t;
    // scene lighting (lux)
    const nsE = Math.PI * 2.2e-4 * 1.3;
    const lp = this.lpAmbient || 0;
    const up = [0, 1, 2].map(c => this.integ.up[c] + nsE * [0.86, 1, 1.08][c] + lp * [1.0, 0.82, 0.62][c] * this.uniforms.uLightsOn.value);
    this.state = {
      sunAlt: sp.alt, sunAz: sp.az, sunDir: dir, sunE: Esun, skyE: up, horizon: this.integ.horizon,
      lightsOn: this.uniforms.uLightsOn.value,
    };
    return this.state;
  }
}
