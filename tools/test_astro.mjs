import { sunPosition, raceTimeToMs, START_LATLON, equatorialToWorldMatrix, applyMat, radecToVec, gridConvergence } from '../src/astro.js';
const ref = [[0,-14.86,77.61],[900,-11.96,80.04],[1800,-9.03,82.43],[2700,-6.08,84.77],[3120,-4.70,85.85],[4500,-0.16,89.38],[7200,8.72,96.32],[21600,48.65,150.08],[26280,52.65,180.44],[39540,26.93,247.61]];
let worst = 0;
console.log('   t(s)  PDT    alt(ref)  alt(ours)   az(ref)   az(ours)   d_alt   d_az');
for (const [t, a, z] of ref) {
  const s = sunPosition(raceTimeToMs(t), ...START_LATLON);
  const da = s.alt - a, dz = s.az - z; worst = Math.max(worst, Math.abs(da), Math.abs(dz));
  const hh = 6 + Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60);
  console.log(String(t).padStart(7), `${hh}:${String(mm).padStart(2,'0')}`.padStart(6), a.toFixed(2).padStart(9), s.alt.toFixed(2).padStart(10), z.toFixed(2).padStart(9), s.az.toFixed(2).padStart(10), da.toFixed(3).padStart(7), dz.toFixed(3).padStart(7));
}
console.log('worst abs error (deg):', worst.toFixed(3), worst < 0.3 ? 'PASS' : 'FAIL');
// star check: Polaris (J2000 RA 37.95456, Dec 89.26411) should be at alt ~= latitude, az ~= 0 (true)
const M = equatorialToWorldMatrix(raceTimeToMs(0), ...START_LATLON);
const v = applyMat(M, radecToVec(37.95456, 89.26411));
const alt = Math.asin(v[1]) * 180 / Math.PI; const gaz = Math.atan2(v[0], -v[2]) * 180 / Math.PI;
console.log('Polaris world dir: alt', alt.toFixed(2), 'grid az', gaz.toFixed(2), 'true az', (gaz + gridConvergence(...START_LATLON)).toFixed(2), 'convergence', gridConvergence(...START_LATLON).toFixed(3));
// sun via star matrix (consistency): sun RA/Dec of date ~ treat as J2000 (precession small) 
if (process.exitCode === undefined && worst >= 0.3) process.exitCode = 1;
