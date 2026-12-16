// Astronomy: sun position (NOAA / Meeus), sidereal time, precession, and the
// equatorial -> world rotation used for stars. All pure functions of time.
// Azimuths are degrees clockwise from TRUE north; world frame is UTM 10N grid,
// so directions are rotated by the grid convergence (see gridConvergence).

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const RACE_T0_MS = Date.UTC(2026, 2, 21, 13, 0, 0); // 06:00 PDT
export const START_LATLON = [37.834762, -122.477227];

export function julianDay(ms) { return ms / 86400000 + 2440587.5; }
export function raceTimeToMs(t) { return RACE_T0_MS + t * 1000; }

// Grid convergence (deg) for UTM zone 10 (central meridian -123). Grid azimuth = true azimuth - gamma.
export function gridConvergence(lat, lon) {
  return Math.atan(Math.tan((lon + 123) * D2R) * Math.sin(lat * D2R)) * R2D;
}

// Sun: returns {alt, az, ra, dec} in degrees, alt geometric (no refraction).
export function sunPosition(ms, lat, lon) {
  const jd = julianDay(ms);
  const T = (jd - 2451545.0) / 36525;
  const L0 = ((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360 + 360) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const Mr = M * D2R;
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) + Math.sin(3 * Mr) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * D2R);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * D2R);
  const lr = lambda * D2R, er = eps * D2R;
  const ra = Math.atan2(Math.cos(er) * Math.sin(lr), Math.cos(lr)) * R2D;
  const dec = Math.asin(Math.sin(er) * Math.sin(lr)) * R2D;
  const lst = localSiderealDeg(ms, lon);
  const H = (lst - ra) * D2R, d = dec * D2R, p = lat * D2R;
  return { ...hadecToAltAz(H, d, p), ra, dec, eccentricity: e };
}

function hadecToAltAz(H, d, p) {
  const sinAlt = Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(H);
  const alt = Math.asin(sinAlt);
  const az = Math.atan2(-Math.sin(H) * Math.cos(d), Math.cos(p) * Math.sin(d) - Math.sin(p) * Math.cos(d) * Math.cos(H));
  return { alt: alt * R2D, az: ((az * R2D) % 360 + 360) % 360 };
}

export function gmstDeg(ms) {
  const jd = julianDay(ms), T = (jd - 2451545.0) / 36525;
  const g = 280.46061837 + 360.98564736629 * (jd - 2451545.0) + T * T * (0.000387933 - T / 38710000);
  return ((g % 360) + 360) % 360;
}
export function localSiderealDeg(ms, lon) { return ((gmstDeg(ms) + lon) % 360 + 360) % 360; }

// Direction (unit vector, world frame) for true alt/az (deg) at a location.
export function altAzToWorld(alt, az, lat, lon, out = [0, 0, 0]) {
  const g = gridConvergence(lat, lon);
  const A = (az - g) * D2R, h = alt * D2R;
  out[0] = Math.sin(A) * Math.cos(h); out[1] = Math.sin(h); out[2] = -Math.cos(A) * Math.cos(h);
  return out;
}

// 3x3 (row-major) rotation: J2000 equatorial unit vector -> world direction.
// Includes precession to date (IAU 1976), Earth rotation (GMST), latitude and grid convergence.
export function equatorialToWorldMatrix(ms, lat, lon) {
  const T = (julianDay(ms) - 2451545.0) / 36525;
  const as = D2R / 3600;
  const zeta = (2306.2181 * T + 0.30188 * T * T) * as;
  const zz = (2306.2181 * T + 1.09468 * T * T) * as;
  const th = (2004.3109 * T - 0.42665 * T * T) * as;
  // precession P = Rz(-z) Ry(theta) Rz(-zeta)
  const P = mul(rotZp(-zz), mul(rotYp(th), rotZp(-zeta)));
  // equatorial of date -> local (E, N, U) via hour angle
  const lst = localSiderealDeg(ms, lon) * D2R, p = lat * D2R;
  // vector in equatorial of date (x->RA0,Dec0; z->pole). Rotate by -LST about z so x points to meridian.
  const Rl = rotZ(-lst);
  // now x: toward meridian on equator (south-up?), y: 90deg east of meridian, z: pole.
  // Convert to ENU: E = y, N = -sin(p) x + cos(p) z, U = cos(p) x + sin(p) z
  const toENU = [[0, 1, 0], [-Math.sin(p), 0, Math.cos(p)], [Math.cos(p), 0, Math.sin(p)]];
  const g = gridConvergence(lat, lon) * D2R;
  // ENU(true) -> world: rotate azimuth by -g, x_w = E', y_w = U, z_w = -N'
  const c = Math.cos(g), s = Math.sin(g);
  const toWorld = [[c, -s, 0], [0, 0, 1], [-s, -c, 0]];
  return mul(toWorld, mul(toENU, mul(Rl, P)));
}

function rotZ(a) { const c = Math.cos(a), s = Math.sin(a); return [[c, -s, 0], [s, c, 0], [0, 0, 1]]; }
// passive (coordinate) rotations, as used in the IAU precession formula
function rotZp(a) { const c = Math.cos(a), s = Math.sin(a); return [[c, s, 0], [-s, c, 0], [0, 0, 1]]; }
function rotYp(a) { const c = Math.cos(a), s = Math.sin(a); return [[c, 0, -s], [0, 1, 0], [s, 0, c]]; }
function mul(A, B) {
  const R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
  return R;
}
export function applyMat(M, v) { return [M[0][0]*v[0]+M[0][1]*v[1]+M[0][2]*v[2], M[1][0]*v[0]+M[1][1]*v[1]+M[1][2]*v[2], M[2][0]*v[0]+M[2][1]*v[1]+M[2][2]*v[2]]; }
export function radecToVec(raDeg, decDeg) {
  const a = raDeg * D2R, d = decDeg * D2R;
  return [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
}

export function twilightPhase(alt) {
  if (alt >= 6) return 'Day';
  if (alt >= -0.833) return 'Golden hour';
  if (alt >= -6) return 'Civil twilight';
  if (alt >= -12) return 'Nautical twilight';
  if (alt >= -18) return 'Astronomical twilight';
  return 'Night';
}
