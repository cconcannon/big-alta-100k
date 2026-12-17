// CPU atmosphere model: single scattering (Rayleigh + Mie + ozone absorption) with
// the Earth's shadow, an approximate multiple-scattering term, natural night-sky
// background, and a light-pollution term from real city lights. Results are in
// physical units (radiance cd/m2, illuminance lux) for a white sun of E_SUN lux.
// Everything is a pure function of (sun elevation, observer height, haze).

export const RE = 6360e3, RA = 6460e3;
export const E_SUN = 128000;
const BR = [7.0e-6, 13.558e-6, 33.1e-6], HR = 8000; // red channel evaluated at ~640 nm (sRGB red primary)
const BM_S = 3.996e-6, BM_E = 4.40e-6, HM = 1200, G = 0.78;
const BO = [2.6e-6 * 1.5, 1.881e-6 * 1.5, 0.085e-6 * 1.5]; // ozone: red channel at ~610 nm (Chappuis band); (x1.5 for the late-March column over N. California)
export const MSP = { factor: 0.35, shift: 0.035, iso: 1.0 }; // multiple-scattering strength and its spread past the terminator (rad)
export const LUT_W = 64, LUT_H = 48;

function ozone(h) { return Math.max(0, 1 - Math.abs(h - 25000) / 15000); }

function intersectSphere(ox, oy, oz, dx, dy, dz, R) { // ray origin |o|, unit d; returns far/near t
  const b = ox * dx + oy * dy + oz * dz, c = ox * ox + oy * oy + oz * oz - R * R;
  const disc = b * b - c; if (disc < 0) return null;
  const s = Math.sqrt(disc); return [-b - s, -b + s];
}

// Transmittance table T(h, mu) for 3 channels
const TH = 48, TMU = 96;
let TT = null;
function buildTransmittance(haze) {
  TT = new Float32Array(TH * TMU * 3);
  for (let i = 0; i < TH; i++) {
    const h = (i / (TH - 1)) ** 2 * (RA - RE);
    for (let j = 0; j < TMU; j++) {
      const mu = -1 + 2 * j / (TMU - 1);
      const r = RE + h, ox = 0, oy = r, oz = 0, dx = Math.sqrt(Math.max(0, 1 - mu * mu)), dy = mu, dz = 0;
      const g = intersectSphere(ox, oy, oz, dx, dy, dz, RE);
      const o = (i * TMU + j) * 3;
      if (g && g[0] > 0) { TT[o] = TT[o + 1] = TT[o + 2] = 0; continue; }
      const top = intersectSphere(ox, oy, oz, dx, dy, dz, RA);
      const L = top ? top[1] : 0, N = 40;
      let dR = 0, dM = 0, dO = 0;
      for (let k = 0; k < N; k++) {
        const t = (k + 0.5) / N * L, px = dx * t, py = oy + dy * t;
        const hh = Math.hypot(px, py) - RE;
        dR += Math.exp(-hh / HR); dM += Math.exp(-hh / HM); dO += ozone(hh);
      }
      const ds = L / N;
      for (let c = 0; c < 3; c++) TT[o + c] = Math.exp(-(BR[c] * dR + BM_E * haze * dM + BO[c] * dO) * ds);
    }
  }
}
function transmittance(h, mu, out) {
  const fi = Math.sqrt(Math.min(1, Math.max(0, h / (RA - RE)))) * (TH - 1);
  const fj = (Math.min(1, Math.max(-1, mu)) + 1) / 2 * (TMU - 1);
  const i = Math.min(TH - 2, Math.floor(fi)), j = Math.min(TMU - 2, Math.floor(fj)), a = fi - i, b = fj - j;
  for (let c = 0; c < 3; c++) {
    const v00 = TT[(i * TMU + j) * 3 + c], v01 = TT[(i * TMU + j + 1) * 3 + c], v10 = TT[((i + 1) * TMU + j) * 3 + c], v11 = TT[((i + 1) * TMU + j + 1) * 3 + c];
    out[c] = (v00 * (1 - b) + v01 * b) * (1 - a) + (v10 * (1 - b) + v11 * b) * a;
  }
  return out;
}

let lastHaze = -1;
/** Sky radiance LUT in cd/m2. u = sqrt(phi/pi) (phi = azimuth from sun), v = 0.5 + 0.5*sign(el)*sqrt(|el|/(pi/2)). */
const ISO = new Float32Array(LUT_W * LUT_H * 4), BASEBUF = new Float32Array(LUT_W * LUT_H * 4);
function BASE(out, i, it) { if (it === 0) BASEBUF[i] = out[i]; return BASEBUF[i]; }
export function computeSkyLUT(sunEl, hObs, haze = 1.6, out = new Float32Array(LUT_W * LUT_H * 4)) {
  if (haze !== lastHaze || !TT) { buildTransmittance(haze); lastHaze = haze; }
  const r0 = RE + Math.max(1, hObs);
  const sx = 0, sy = Math.sin(sunEl), sz = Math.cos(sunEl);
  const Tv = [0, 0, 0], Ts = [0, 0, 0], Tm = [0, 0, 0];
  const N = 22;
  for (let iy = 0; iy < LUT_H; iy++) {
    const v = (iy + 0.5) / LUT_H, sv = v - 0.5;
    const el = Math.sign(sv) * (2 * Math.abs(sv)) ** 2 * Math.PI / 2;
    for (let ix = 0; ix < LUT_W; ix++) {
      const u = (ix + 0.5) / LUT_W, phi = u * u * Math.PI;
      const dx = Math.sin(phi) * Math.cos(el), dy = Math.sin(el), dz = Math.cos(phi) * Math.cos(el);
      const cosT = dx * sx + dy * sy + dz * sz;
      const pR = 3 / (16 * Math.PI) * (1 + cosT * cosT);
      const pM = (1 - G * G) / (4 * Math.PI * Math.pow(1 + G * G - 2 * G * cosT, 1.5)) * 1.0;
      const top = intersectSphere(0, r0, 0, dx, dy, dz, RA);
      let L = top ? top[1] : 0;
      const gnd = intersectSphere(0, r0, 0, dx, dy, dz, RE);
      if (gnd && gnd[0] > 0) L = Math.min(L, gnd[0]);
      L = Math.min(L, 600e3);
      let oR = 0, oM = 0, oO = 0; const acc = [0, 0, 0], accI = [0, 0, 0];
      let tPrev = 0;
      for (let k = 0; k < N; k++) {
        const t = ((k + 0.5) / N) ** 2 * L, dt = (((k + 1) / N) ** 2 - (k / N) ** 2) * L;
        const px = dx * t, py = r0 + dy * t, pz = dz * t;
        const r = Math.hypot(px, py, pz), h = r - RE;
        const rhoR = Math.exp(-h / HR), rhoM = Math.exp(-h / HM) * haze, rhoO = ozone(h);
        oR += rhoR * dt; oM += rhoM * dt; oO += rhoO * dt;
        const muS = (px * sx + py * sy + pz * sz) / r;
        transmittance(h, muS, Ts);
        // multiple scattering: light from slightly "higher" sun (spreads past the terminator)
        const muM = Math.sin(Math.min(Math.PI / 2, Math.asin(Math.max(-1, Math.min(1, muS))) + MSP.shift));
        transmittance(h, muM, Tm);
        for (let c = 0; c < 3; c++) {
          const tv = Math.exp(-(BR[c] * oR + BM_E * oM + BO[c] * oO));
          const scatR = BR[c] * rhoR, scatM = BM_S * rhoM;
          const single = Ts[c] * (scatR * pR + scatM * pM);
          const ms = Tm[c] * (scatR + scatM) * MSP.factor / (4 * Math.PI) * (0.35 + 0.65 * Math.max(0, muM));
          acc[c] += tv * (single + ms) * dt;
          accI[c] += tv * (scatR + scatM) * dt;
        }
      }
      const o = (iy * LUT_W + ix) * 4;
      out[o] = acc[0] * E_SUN; out[o + 1] = acc[1] * E_SUN; out[o + 2] = acc[2] * E_SUN; out[o + 3] = 1;
      ISO[o] = accI[0]; ISO[o + 1] = accI[1]; ISO[o + 2] = accI[2];
    }
  }
  // skylight fill (second scattering order of the sky itself): every air parcel along the view ray is lit by
  // roughly the observer's sky irradiance, isotropically. This fills the Earth's shadow with blue-grey light.
  // (by day the single+multiple scattering terms already carry this light; fade the fill in below +4 deg)
  const sd = sunEl * 180 / Math.PI, wIso = MSP.iso * Math.min(1, Math.max(0, (4 - sd) / 6)) ** 2 * (3 - 2 * Math.min(1, Math.max(0, (4 - sd) / 6)));
  for (let it = 0; it < 2; it++) {
    const E = integrateLUT(out).up;
    for (let i = 0; i < LUT_W * LUT_H * 4; i += 4) for (let c = 0; c < 3; c++) out[i + c] = BASE(out, i + c, it) + ISO[i + c] * E[c] / (2 * Math.PI) * wIso;
  }
  return out;
}

/** natural night sky (airglow + zodiacal + integrated starlight), cd/m2 */
export function nightSky(el) {
  const s = Math.max(0.02, Math.sin(Math.max(el, 0)));
  const k = 2.0e-4 * (1 + 1.6 * Math.pow(1 - s, 3));
  return [k * 0.86, k * 1.0, k * 1.08];
}

/** direct sun illuminance at the observer (lux, rgb) */
export function sunIlluminance(sunEl, hObs, haze = 1.6) {
  if (!TT || haze !== lastHaze) { buildTransmittance(haze); lastHaze = haze; }
  const T = [0, 0, 0];
  transmittance(Math.max(1, hObs), Math.sin(sunEl), T);
  // partial disc near the horizon (0.27 deg radius)
  const vis = Math.min(1, Math.max(0, (sunEl * 180 / Math.PI + 0.6) / 0.54));
  return [E_SUN * T[0] * vis, E_SUN * T[1] * vis, E_SUN * T[2] * vis];
}

/** sky irradiance on an upward horizontal surface (lux, rgb) and the mean horizon radiance, integrating the LUT */
export function integrateLUT(lut) {
  const E = [0, 0, 0], hz = [0, 0, 0]; let hn = 0;
  for (let iy = 0; iy < LUT_H; iy++) {
    const v0 = iy / LUT_H - 0.5, v1 = (iy + 1) / LUT_H - 0.5;
    if (v1 <= 0) continue;
    const el0 = Math.sign(v0) * (2 * Math.abs(v0)) ** 2 * Math.PI / 2, el1 = Math.sign(v1) * (2 * Math.abs(v1)) ** 2 * Math.PI / 2;
    const a = Math.max(0, el0), b = el1;
    const wEl = 0.5 * (Math.sin(b) ** 2 - Math.sin(a) ** 2); // integral of cos*sin d(el)
    for (let ix = 0; ix < LUT_W; ix++) {
      const u0 = ix / LUT_W, u1 = (ix + 1) / LUT_W;
      const dphi = (u1 * u1 - u0 * u0) * Math.PI * 2; // both sides of the sun meridian
      const o = (iy * LUT_W + ix) * 4;
      for (let c = 0; c < 3; c++) E[c] += lut[o + c] * wEl * dphi;
      if (a < 0.06) { for (let c = 0; c < 3; c++) hz[c] += lut[o + c] * dphi; hn += dphi; }
    }
  }
  return { up: E, horizon: hz.map(v => v / Math.max(1e-9, hn)) };
}
