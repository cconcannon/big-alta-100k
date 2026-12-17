// Camera rigs. Camera = f(t, mode, playback speed, user look offsets) -- no hidden history:
// every smoothed quantity is an average over the course or over a window of race time around t,
// evaluated fresh each frame, so scrubbing and offline export are exact.
//
// Chase: the camera sits `dist` behind the runner along the mean direction of the trail behind it
// (so it follows bends instead of swinging wide, and turns through hairpins the way the runner did), lifted to the chase height, with terrain clearance along
// the line of sight. At aid-station stops and the finish the heading of the approach is held. At high playback speeds its heading blends toward a
// time-smoothed course heading so the view does not flick at every bend. Under forest canopy
// (contract 2) it is held inside the trail corridor of contract 3: within 3 m of the centreline and
// below 5 m above the ground.
// First person: eye height over the runner, heading and pitch smoothed over a centred time window
// that grows with playback speed, no roll (stable horizon), head bob only at real-time-like speeds.
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const smooth = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
/** rotate unit direction (ax, az) toward (bx, bz) by fraction w of the angle between them */
function slerpDir(ax, az, bx, bz, w) {
  const a = Math.atan2(ax, az); let d = Math.atan2(bx, bz) - a;
  d = ((d + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
  const r = a + d * w; return [Math.sin(r), Math.cos(r)];
}
/** weighted mean of an ordered sequence of directions as angles, each unwrapped against the previous one.
 *  Averaging unit vectors instead goes through zero where the course doubles back (a hairpin, an
 *  out-and-back), and the mean direction then flips; the unwrapped angle turns through the bend the way
 *  the runner did. Input: flat array [x0, z0, w0, x1, z1, w1, ...]. Returns [x, z]. */
function meanDir(v) {
  let prev = Math.atan2(v[0], v[1]), acc = prev * v[2], ws = v[2];
  for (let i = 3; i < v.length; i += 3) {
    let a = Math.atan2(v[i], v[i + 1]), d = a - prev;
    d = ((d + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    prev += d; acc += prev * v[i + 2]; ws += v[i + 2];
  }
  const m = acc / ws; return [Math.sin(m), Math.cos(m)];
}
const GK9 = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map(k => [k / 2, Math.exp(-k * k / 8)]); // finer taps, sigma = 1 unit
const GK17 = Array.from({ length: 17 }, (_, i) => (i - 8) / 4).map(u => [u, Math.exp(-u * u / 2)]);

export class CameraRig {
  constructor(camera, course, terrain, app) {
    this.cam = camera; this.course = course; this.terrain = terrain; this.app = app;
    this.mode = 'chase';
    this.yaw = 0; this.pitch = 0;   // user look offsets (deg)
    this.zoom = 1;                   // chase distance multiplier
    this.eye = 1.62;
    this._a = {}; this._b = {}; this._c = {};
    this.debug = {};
  }

  /** smoothed runner frame at time t: position, forward dir, slope; window grows with playback speed */
  frame(t, speed) {
    const c = this.course;
    const d = c.distanceAt(t);
    const p = c.at(d, this._a);
    const s = Math.max(1, speed);
    const ahead = Math.min(120, 7 + 3.2 * Math.sqrt(s) + s * 0.15);
    // direction: average of course tangents over [d - w/2, d + ahead]
    // Tangents along the window, unwrapped against each other. Samples that have turned away
    // from the runner's own heading by 150 deg or more (the far leg of a hairpin) get 3 % weight: averaged in, they swung the
    // view half-way round, into the hillside, for about a second at every switchback.
    const back = ahead * 0.35, ang = [], wt = [];
    let prev = Math.atan2(p.hx, p.hz);
    const a0 = prev;
    for (let k = 0; k <= 10; k++) {
      const dd = d - back + (ahead + back) * k / 10;
      const q = c.at(Math.max(0, Math.min(c.total, dd)), this._b);
      let a = Math.atan2(q.hx, q.hz), da = a - prev; da = ((da + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
      prev = k === 0 ? a0 + (((a - a0 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) : prev + da;
      ang.push(prev); wt.push(1 - Math.abs(k / 10 - 0.45));
    }
    let acc = 0, ws = 0;
    for (let k = 0; k <= 10; k++) { const dev = ang[k] - a0, w = wt[k] * (0.03 + 0.97 * Math.max(0, Math.cos(Math.min(Math.PI / 2, 0.6 * Math.abs(dev)))) ** 2); acc += ang[k] * w; ws += w; }
    const m = ws > 1e-6 ? acc / ws : a0, fx = Math.sin(m), fz = Math.cos(m);
    const a = c.at(Math.max(0, d - 4), this._b).y, b = c.at(Math.min(c.total, d + ahead), this._b).y;
    const sl = (b - a) / (ahead + 4);
    return { d, x: p.x, y: p.y, z: p.z, fx, fz, slope: sl };
  }

  /** frame heading and slope averaged over a centred race-time window of +-2 sigma (pure in t) */
  smoothFrame(t, speed, sigma) {
    const c = this.course;
    let sl = 0, ws = 0; const v = [];
    for (const [k, w] of GK9) {
      const tt = Math.min(c.duration, Math.max(0, t + k * sigma));
      const g = this.frame(tt, speed);
      v.push(g.fx, g.fz, w); sl += g.slope * w; ws += w;
    }
    const [fx, fz] = meanDir(v);
    return { fx, fz, slope: sl / ws };
  }

  canopy(x, z) { return this.app?.features?.canopyCover?.(x, z) ?? 0; }

  /** horizontal distance from (x, z) to the course centreline between arc lengths d0 and d1 */
  lateral(x, z, d0, d1) {
    const c = this.course; let best = 1e9;
    const q = this._c;
    for (let dd = Math.max(0, d0); dd <= Math.min(c.total, d1); dd += 1.0) { c.at(dd, q); best = Math.min(best, Math.hypot(q.x - x, q.z - z)); }
    return best;
  }

  update(t, speed, runnerY, bobPhase, idle = 0) {
    const cam = this.cam, c = this.course;
    const s = Math.max(1, speed);
    const yawR = THREE.MathUtils.degToRad(this.yaw), pitR = THREE.MathUtils.degToRad(this.pitch);
    if (this.mode === 'first') {
      const f = this.frame(t, speed);
      // centred smoothing window: 0.6 s of race time at 1x, ~0.35 s of wall time at higher speeds
      const sf = this.smoothFrame(t, speed, Math.max(0.6, 0.35 * s));
      // stops and finish: hold the heading of the approach (GPS wander while standing must not turn the view)
      const hold = this.hold(t, s);
      if (hold.w > 0) {
        const sg = Math.max(0.6, 0.35 * s), A = this.smoothFrame(hold.tA, speed, sg), B = hold.u > 0 ? this.smoothFrame(hold.tB, speed, sg) : A;
        const [gx, gz] = slerpDir(A.fx, A.fz, B.fx, B.fz, hold.u);
        [sf.fx, sf.fz] = slerpDir(sf.fx, sf.fz, gx, gz, hold.w);
      }
      let y = runnerY + this.eye;
      // head bob only near real time (at 5x the step rate is ~14 Hz, which reads as vibration), none when standing
      const bob = smooth(4, 1.5, s) * (1 - idle);
      if (bob > 0) y += (Math.abs(Math.sin(bobPhase * Math.PI * 2)) * 0.045 - 0.02) * bob;
      y += idle * 0.008 * Math.sin(t * Math.PI * 2 / 4.5); // breathing while stopped
      cam.position.set(f.x + sf.fx * 0.12, y, f.z + sf.fz * 0.12);
      const slopePitch = Math.atan(sf.slope) * 0.55 - 0.06;
      cam.up.copy(UP);
      cam.rotation.set(0, 0, 0, 'YXZ');
      cam.rotation.y = Math.atan2(-sf.fx, -sf.fz) + yawR;
      cam.rotation.x = THREE.MathUtils.clamp(slopePitch + pitR, -1.45, 1.45);
      this._clearGround(cam.position, 0.6);
      cam.updateMatrixWorld();
      return f;
    }
    // ---- chase
    const d = c.distanceAt(t);
    const p = c.at(d, this._a);
    const px = p.x, pz = p.z;
    // portrait screens see less sideways: back off a little so the runner is not framed too tightly
    const pz0 = 1 + 0.35 * smooth(1.0, 0.65, cam.aspect);
    const dist = 6.5 * this.zoom * pz0, height = 2.6 * Math.sqrt(this.zoom) * pz0;
    const target = new THREE.Vector3(px, runnerY + 1.15, pz);
    // Heading: the direction of the trail behind the runner (chaseDir), averaged as an unwrapped angle
    // over a centred race-time window (sigma 0.6 s of wall time, at least 0.8 s). The camera stays a
    // full `dist` from the runner: the old arc-length anchor came in to 3.9 m wherever the line was
    // crumpled (stops) or bent (hairpins), and went out to 8 m where the track is longer than the
    // distance stream.
    let { x: hx, z: hz } = this.heading(t, speed, dist);
    // high playback speeds (20x to 100x): blend toward the time-smoothed course heading (0.6 s of wall time)
    const wS = smooth(20, 100, s);
    if (wS > 0) {
      const sf = this.smoothFrame(t, speed, 0.6 * s);
      [hx, hz] = slerpDir(hx, hz, sf.fx, sf.fz, wS);
    }
    // aid-station stops and the finish: hold the arrival heading, pan to the departure heading (see hold())
    const hold = this.hold(t, s);
    if (hold.w > 0) {
      const A = this.heading(hold.tA, speed, dist), B = hold.u > 0 ? this.heading(hold.tB, speed, dist) : A;
      const [gx, gz] = slerpDir(A.x, A.z, B.x, B.z, hold.u);
      [hx, hz] = slerpDir(hx, hz, gx, gz, hold.w);
    }
    const chord = dist;
    let horiz = dist;
    // canopy: how much the corridor rule applies (cover at the runner and at the anchor)
    const cover = Math.max(this.canopy(px, pz), this.canopy(px - hx * horiz, pz - hz * horiz));
    const wC = smooth(0.2, 0.4, cover);
    // orbit by the user's yaw / pitch around the runner
    const bx = -hx, bz = -hz, cy = Math.cos(yawR), sy = Math.sin(yawR);
    const ox = bx * cy + bz * sy, oz = -bx * sy + bz * cy;
    const el = THREE.MathUtils.clamp(Math.atan2(height, horiz) + pitR, -0.15, 1.45);
    const dir = new THREE.Vector3(ox * Math.cos(el), Math.sin(el), oz * Math.cos(el));
    let R = Math.hypot(horiz, height);
    const pos = new THREE.Vector3();
    const latLimit = wC > 0.01 ? 3.0 / wC : 1e9;
    // terrain clearance along the line of sight, then the trail corridor under canopy
    for (let iter = 0; iter < 8; iter++) {
      pos.copy(target).addScaledVector(dir, R);
      let blocked = false;
      for (let k = 1; k <= 12; k++) {
        const qx = target.x + dir.x * R * k / 12, qy = target.y + dir.y * R * k / 12, qz = target.z + dir.z * R * k / 12;
        if (this.terrain.heightAt(qx, qz) + 0.4 > qy) { blocked = true; break; }
      }
      const offTrail = wC > 0.01 && this.lateral(pos.x, pos.z, d - dist - 30, d + 5) > latLimit;
      if (!blocked && !offTrail) break;
      // blocked line of sight: alternately lift the orbit elevation and pull in. Pulling in alone (the old
      // order) put the camera 4 m back and 1.4 m above the ground on downhill benches (Dipsea, km 32.7),
      // where the slope behind the runner rises into the view; lifting keeps the chase distance.
      if (offTrail || iter % 2 === 1) R *= 0.86; else { dir.y += 0.1; dir.normalize(); }
    }
    cam.position.copy(target).addScaledVector(dir, R);
    this._clearGround(cam.position, 0.8);
    // under canopy: stay below 5 m above the ground (crowns start above 6 m in the corridor)
    if (wC > 0) { const g = this.terrain.heightAt(cam.position.x, cam.position.z); const cap = g + 5.0; if (cam.position.y > cap) cam.position.y = cam.position.y * (1 - wC) + cap * wC; }
    cam.up.copy(UP);
    // look a little ahead of the runner so steep ground does not tilt the view down into the slope
    // (the look-ahead shrinks with the camera when terrain clearance pulled it in)
    const ahead = 4.0 * Math.min(1, R / Math.hypot(horiz, height));
    const look = target.clone(); look.x += hx * ahead; look.z += hz * ahead; look.y = Math.max(look.y, runnerY + 1.3);
    const hd = Math.max(0.1, Math.hypot(look.x - cam.position.x, look.z - cam.position.z));
    // the view may tilt down at most 0.3 (as before), or 75 % of the slope down to the runner when terrain
    // clearance lifted the camera (otherwise a lifted camera leaves the runner under the transport bar)
    const hr = Math.max(0.1, Math.hypot(target.x - cam.position.x, target.z - cam.position.z));
    const down = Math.max(0.3, 0.75 * (cam.position.y - target.y) / hr);
    if ((look.y - cam.position.y) / hd < -down) look.y = cam.position.y - down * hd;
    // with a user yaw the view centres on the runner; blend so dragging starts smoothly
    // portrait screens (phones): aim at the runner itself so it sits mid-screen, above the transport bar
    const wy = Math.max(smooth(0, 25, Math.abs(this.yaw)), smooth(1.0, 0.65, cam.aspect));
    // while standing at a stop aim half way to the runner itself: it sits higher, clear of the transport bar
    look.lerp(target, Math.max(wy, 0.5 * hold.w));
    cam.lookAt(look);
    cam.updateMatrixWorld();
    this.debug = { chord, horiz, R, cover, wC, wS, hold: hold.w };
    return { d, x: px, y: p.y, z: pz, fx: hx, fz: hz };
  }

  /** unit chase direction at race time t (no hold): the mean direction of the trail behind the runner.
   *  The stretch runs from 4 m ahead back to where the line first gets 0.6 x `dist` from the runner in a
   *  straight line (searched over at most 3 x dist of arc; shorter stretches lag more round hairpins), so a line that folds back on itself (GPS wander at a stop,
   *  a track longer or shorter than the distance stream) still gives a real stretch of trail.
   *  Node tangents along it are averaged as unwrapped angles, weighted toward the runner (0.3 -> 1), so
   *  a hairpin turns the view the way the runner turned instead of cancelling to a random direction. */
  chaseDir(t, dist) {
    const c = this.course;
    const dk = c.distanceAt(Math.min(c.duration, Math.max(0, t)));
    const r = c.at(dk, this._b), rx = r.x, rz = r.z;
    const step = dist > 10 ? 1.0 : 0.5, q = this._c;
    let back = 3 * dist;
    for (let b = step; b <= 3 * dist; b += step) {
      const dd = dk - b; c.at(Math.max(0, dd), q);
      const ex = Math.min(0, dd); // metres before the start line: extrapolate along the first heading
      if (Math.hypot(q.x + q.hx * ex - rx, q.z + q.hz * ex - rz) >= 0.6 * dist) { back = b; break; }
    }
    const v = [], n = 12;
    for (let k = 0; k <= n; k++) {
      const u = k / n; c.at(Math.min(c.total, Math.max(0, dk - back + (back + 4) * u)), q);
      v.push(q.hx, q.hz, 0.3 + 0.7 * u);
    }
    const [x, z] = meanDir(v); return { x, z };
  }

  /** time-smoothed chase heading at t (the same window as update), without the stop hold */
  heading(t, speed, dist) {
    const s = Math.max(1, speed), sig = Math.max(0.8, 0.6 * s);
    const v = [];
    for (const [k, w] of GK17) { const g = this.chaseDir(t + k * sig, dist); v.push(g.x, g.z, w); }
    const [x, z] = meanDir(v); return { x, z };
  }

  /** Stops and finish: weight (0..1) of the held view, the race times whose headings are held (tA: 2 s
   *  before arrival, the runner still moving; tB: 2 s after leaving) and u (0..1), how far the held view
   *  has turned from the arrival heading to the departure heading. GPS wander while standing cannot turn
   *  the view: it holds the arrival heading, then pans to the departure heading over the last 30 % of the
   *  stop, so leaving in another direction (Muir Beach: back the way the runner came) is a slow pan, not a
   *  whip. Ramps in over the approach and out after leaving, max(4 s, 2 s of wall time) of race time. */
  hold(t, speed) {
    const c = this.course, R = Math.max(4, 2.0 * Math.max(1, speed));
    const list = (c.stops || []).map(st => [st.t0, st.t1]);
    list.push([c.duration - 0.5, Infinity]);
    let best = { w: 0, tA: t, tB: t, u: 0 };
    for (const [t0, t1] of list) {
      let w = 0;
      if (t >= t0 && t <= t1) w = 1;
      else if (t < t0 && t > t0 - R) w = smooth(t0 - R, t0, t);
      else if (t > t1 && t < t1 + R) w = smooth(t1 + R, t1, t);
      const u = Number.isFinite(t1) ? smooth(t0 + 0.7 * (t1 - t0), t1, t) : 0;
      if (w > best.w) best = { w, tA: t0 - 2, tB: Number.isFinite(t1) ? t1 + 2 : t0 - 2, u };
    }
    return best;
  }

  _clearGround(p, m) {
    const h = this.terrain.heightAt(p.x, p.z);
    if (p.y < h + m) p.y = h + m;
  }
}
