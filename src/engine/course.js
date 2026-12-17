// Course track + 1 Hz streams. Everything here is a pure function of race time t (s).
import { worldToLL } from './geo.js';

export class Course {
  constructor(json) {
    const c = json;
    this.ds = c.ds; this.n = c.n; this.total = c.total_m; this.duration = c.duration;
    const und = (a, s) => { const o = new Float64Array(a.length); let v = 0; for (let i = 0; i < a.length; i++) { v += a[i]; o[i] = v * s; } return o; };
    this.X = und(c.x, 0.1); this.Z = und(c.z, 0.1); this.Y = und(c.y, 0.01);
    this.surf = c.surf; this.names = c.names; this.spans = c.spans;
    const sc = c.stream_scale;
    this.s = {};
    for (const k of Object.keys(c.streams)) this.s[k] = und(c.streams[k], sc[k]);
    // cumulative gait cycles (one cycle = two steps) for a phase-continuous run cycle
    const cad = this.s.cad; this.cycles = new Float64Array(cad.length);
    for (let i = 1; i < cad.length; i++) this.cycles[i] = this.cycles[i - 1] + (cad[i - 1] + cad[i]) / 2 / 120;
    // per-node smoothed heading (grid bearing) for cameras: tangent from +-6 m
    this.HX = new Float32Array(this.n); this.HZ = new Float32Array(this.n);
    const k = Math.max(1, Math.round(6 / this.ds));
    for (let i = 0; i < this.n; i++) {
      const a = Math.max(0, i - k), b = Math.min(this.n - 1, i + k);
      let dx = this.X[b] - this.X[a], dz = this.Z[b] - this.Z[a]; const l = Math.hypot(dx, dz) || 1;
      this.HX[i] = dx / l; this.HZ[i] = dz / l;
    }
  }
  clampT(t) { return Math.min(Math.max(t, 0), this.duration); }
  stream(name, t) {
    const a = this.s[name]; t = this.clampT(t);
    const i = Math.floor(t), f = t - i; if (i >= a.length - 1) return a[a.length - 1];
    return a[i] * (1 - f) + a[i + 1] * f;
  }
  distanceAt(t) { return this.stream('dist', t); }
  gaitPhase(t) { t = this.clampT(t); const i = Math.floor(t), f = t - i, a = this.cycles; if (i >= a.length - 1) return a[a.length - 1]; return a[i] + (a[i + 1] - a[i]) * f; }
  /** time at which the runner first reaches distance d (binary search on the monotonic distance stream) */
  timeAtDistance(d) {
    const a = this.s.dist; let lo = 0, hi = a.length - 1;
    if (d <= a[0]) return 0; if (d >= a[hi]) return hi;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] < d) lo = m; else hi = m; }
    const f = (d - a[lo]) / Math.max(1e-9, a[hi] - a[lo]);
    return lo + f;
  }
  /** interpolated node data at distance d */
  at(d, out = {}) {
    const u = Math.min(Math.max(d / this.ds, 0), this.n - 1.000001);
    const i = Math.floor(u), f = u - i;
    out.x = this.X[i] + (this.X[i + 1] - this.X[i]) * f;
    out.z = this.Z[i] + (this.Z[i + 1] - this.Z[i]) * f;
    out.y = this.Y[i] + (this.Y[i + 1] - this.Y[i]) * f;
    out.hx = this.HX[i] + (this.HX[i + 1] - this.HX[i]) * f;
    out.hz = this.HZ[i] + (this.HZ[i + 1] - this.HZ[i]) * f;
    const l = Math.hypot(out.hx, out.hz) || 1; out.hx /= l; out.hz /= l;
    out.surf = this.surf[i];
    out.i = i;
    return out;
  }
  /** averaged forward direction over a window ahead of d (for look-ahead cameras) */
  aheadDir(d, ahead, out = {}) {
    const a = this.at(d), b = this.at(Math.min(this.total, d + ahead));
    let dx = b.x - a.x, dz = b.z - a.z, dy = b.y - a.y; const l = Math.hypot(dx, dz);
    if (l < 0.5) { dx = a.hx; dz = a.hz; dy = 0; } else { dx /= l; dz /= l; dy /= l; }
    out.x = dx; out.z = dz; out.slope = dy; return out;
  }
  trailName(d) {
    for (const r of this.names) if (d >= r[0] - 20 && d <= r[1] + 20) return r[2];
    return null;
  }
  latLonAt(d) { const p = this.at(d); return worldToLL(p.x, p.z); }
  inSpan(d) { for (const s of this.spans) if (d >= s.d0 && d <= s.d1) return s; return null; }
}
