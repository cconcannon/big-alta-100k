// World frame helpers. World = UTM zone 10N (EPSG:26910) metres relative to
// E0=540000, N0=4200000; three.js x = E - E0, y = elevation, z = -(N - N0).
// UTM forward/inverse use the Krüger series (sub-millimetre for this zone).
export const E0 = 540000, N0 = 4200000;
const a = 6378137.0, f = 1 / 298.257222101; // GRS80 (NAD83)
const k0 = 0.9996, lon0 = -123 * Math.PI / 180, FE = 500000;
const n = f / (2 - f);
const A = a / (1 + n) * (1 + n * n / 4 + n ** 4 / 64);
const alpha = [n / 2 - 2 * n * n / 3 + 5 * n ** 3 / 16, 13 * n * n / 48 - 3 * n ** 3 / 5, 61 * n ** 3 / 240];
const beta = [n / 2 - 2 * n * n / 3 + 37 * n ** 3 / 96, n * n / 48 + n ** 3 / 15, 17 * n ** 3 / 480];
const delta = [2 * n - 2 * n * n / 3 - 2 * n ** 3, 7 * n * n / 3 - 8 * n ** 3 / 5, 56 * n ** 3 / 15];

export function llToEN(lat, lon) {
  const phi = lat * Math.PI / 180, lam = lon * Math.PI / 180 - lon0;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - 2 * Math.sqrt(n) / (1 + n) * Math.atanh(2 * Math.sqrt(n) / (1 + n) * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam)), eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let E = eta, N = xi;
  for (let j = 1; j <= 3; j++) {
    E += alpha[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    N += alpha[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
  }
  return [FE + k0 * A * E, k0 * A * N];
}

export function ENtoLL(E, N) {
  const xi = N / (k0 * A), eta = (E - FE) / (k0 * A);
  let xp = xi, ep = eta;
  for (let j = 1; j <= 3; j++) {
    xp -= beta[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    ep -= beta[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep));
  let phi = chi;
  for (let j = 1; j <= 3; j++) phi += delta[j - 1] * Math.sin(2 * j * chi);
  const lam = lon0 + Math.atan2(Math.sinh(ep), Math.cos(xp));
  return [phi * 180 / Math.PI, lam * 180 / Math.PI];
}

/** lat/lon (deg) -> world {x, z} */
export function llToWorld(lat, lon) {
  const [E, N] = llToEN(lat, lon);
  return { x: E - E0, z: -(N - N0) };
}
export function worldToLL(x, z) { return ENtoLL(x + E0, N0 - z); }

/** Grid bearing (deg clockwise from grid north = -Z) of a world direction. */
export function gridBearing(dx, dz) { return ((Math.atan2(dx, -dz) * 180 / Math.PI) + 360) % 360; }
