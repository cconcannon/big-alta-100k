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
    // per-node heading (grid bearing): tangent from +-6 m for cameras (HX, HZ) and from +-2 m for the runner's
    // body (BX, BZ), which has to face along the trail through switchbacks tighter than the camera window
    const tangent = (w) => {
      const X = new Float32Array(this.n), Z = new Float32Array(this.n), k = Math.max(1, Math.round(w / this.ds));
      for (let i = 0; i < this.n; i++) {
        const a = Math.max(0, i - k), b = Math.min(this.n - 1, i + k);
        const dx = this.X[b] - this.X[a], dz = this.Z[b] - this.Z[a], l = Math.hypot(dx, dz);
        if (l > 1e-3) { X[i] = dx / l; Z[i] = dz / l; } else if (i) { X[i] = X[i - 1]; Z[i] = Z[i - 1]; } else X[i] = 1;
      }
      return [X, Z];
    };
    [this.HX, this.HZ] = tangent(6);
    [this.BX, this.BZ] = tangent(2);
    this.stops = this.computeStops();
  }
  /** Stops from the 1 Hz `moving` stream: contiguous not-moving runs of >= minS seconds, merged when
   *  they lie within mergeM metres of each other along the course. Each stop keeps all of its
   *  not-moving runs (also the short ones inside it) so the idle pose follows the data. */
  computeStops(minS = 45, mergeM = 30) {
    const mv = this.s.moving, dist = this.s.dist; if (!mv) return [];
    const runs = [];
    let a = -1;
    for (let i = 0; i <= mv.length; i++) {
      const still = i < mv.length && mv[i] < 0.5;
      if (still && a < 0) a = i; else if (!still && a >= 0) { runs.push([a, i]); a = -1; }
    }
    const stops = [];
    for (const r of runs) {
      if (r[1] - r[0] < minS) continue;
      const last = stops[stops.length - 1];
      if (last && Math.abs(dist[r[0]] - dist[last.t1 - 1]) <= mergeM) last.t1 = r[1];
      else stops.push({ t0: r[0], t1: r[1] });
    }
    for (const s of stops) {
      s.runs = runs.filter(r => r[0] >= s.t0 && r[1] <= s.t1);
      s.d = dist[s.t0]; s.km = s.d / 1000; s.dur = s.t1 - s.t0;
      s.still = s.runs.reduce((n, r) => n + r[1] - r[0], 0);
    }
    return stops;
  }
  /** stop containing race time t, or null */
  stopAt(t) { for (const s of this.stops || []) if (t >= s.t0 && t < s.t1) return s; return null; }
  /** 0..1 weight of the idle (standing) pose at t: ramps over 1.2 s at the ends of not-moving runs inside stops, 1 at the finish */
  idleWeight(t) {
    if (t >= this.duration - 0.5) return 1;
    const s = this.stopAt(t); if (!s) return 0;
    for (const r of s.runs) if (t >= r[0] - 0.6 && t <= r[1] + 0.6) {
      const e = Math.min(t - (r[0] - 0.6), r[1] + 0.6 - t) / 1.2; const w = Math.min(1, Math.max(0, e)); return w * w * (3 - 2 * w);
    }
    return 0;
  }
  /** race time reached after u seconds of moving time from t0 when stops are skipped (pure) */
  skipTime(t0, u) {
    let t = t0;
    for (const s of this.stops || []) {
      if (s.t1 <= t) continue;
      if (s.t0 <= t) { t = s.t1; continue; }
      if (t + u < s.t0) return t + u;
      u -= s.t0 - t; t = s.t1;
    }
    return t + u;
  }
  /** seconds of [t0, t1] outside stops */
  movingSeconds(t0, t1) {
    let n = t1 - t0;
    for (const s of this.stops || []) n -= Math.max(0, Math.min(t1, s.t1) - Math.max(t0, s.t0));
    return Math.max(0, n);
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
    out.bx = this.BX[i] + (this.BX[i + 1] - this.BX[i]) * f;
    out.bz = this.BZ[i] + (this.BZ[i + 1] - this.BZ[i]) * f;
    const m = Math.hypot(out.bx, out.bz); if (m > 0.05) { out.bx /= m; out.bz /= m; } else { out.bx = out.hx; out.bz = out.hz; }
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
