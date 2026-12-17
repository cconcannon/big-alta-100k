// Camera rigs. Camera = f(t, mode, playback speed, user look offsets) -- no hidden history:
// every smoothed quantity is an average over the course or over a window of race time around t,
// evaluated fresh each frame, so scrubbing and offline export are exact.
//
// Chase: the camera rides the course line itself, an arc length `dist` behind the runner (so it
// follows switchbacks instead of cutting across them), lifted to the chase height, with terrain
// clearance along the line of sight. At high playback speeds its heading blends toward a
// time-smoothed course heading so the view does not flick at every bend. Under forest canopy
// (contract 2) it is held inside the trail corridor of contract 3: within 3 m of the centreline and
// below 5 m above the ground.
// First person: eye height over the runner, heading and pitch smoothed over a centred time window
// that grows with playback speed, no roll (stable horizon), head bob only at real-time-like speeds.
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const smooth = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
const GK = [-2, -1, 0, 1, 2].map(k => [k, Math.exp(-k * k / 2)]); // Gaussian taps (sigma = 1 step)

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
    let fx = 0, fz = 0, n = 0;
    const back = ahead * 0.35;
    for (let k = 0; k <= 10; k++) {
      const dd = d - back + (ahead + back) * k / 10;
      const q = c.at(Math.max(0, Math.min(c.total, dd)), this._b);
      const w = 1 - Math.abs(k / 10 - 0.45);
      fx += q.hx * w; fz += q.hz * w; n += w;
    }
    const L = Math.hypot(fx, fz) || 1; fx /= L; fz /= L;
    const a = c.at(Math.max(0, d - 4), this._b).y, b = c.at(Math.min(c.total, d + ahead), this._b).y;
    const sl = (b - a) / (ahead + 4);
    return { d, x: p.x, y: p.y, z: p.z, fx, fz, slope: sl };
  }

  /** frame heading and slope averaged over a centred race-time window of +-2 sigma (pure in t) */
  smoothFrame(t, speed, sigma) {
    const c = this.course;
    let fx = 0, fz = 0, sl = 0, ws = 0;
    for (const [k, w] of GK) {
      const tt = Math.min(c.duration, Math.max(0, t + k * sigma));
      const g = this.frame(tt, speed);
      fx += g.fx * w; fz += g.fz * w; sl += g.slope * w; ws += w;
    }
    const L = Math.hypot(fx, fz) || 1;
    return { fx: fx / L, fz: fz / L, slope: sl / ws };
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
    // course-line anchor `dist` metres of arc behind the runner. Heading = smoothed runner minus smoothed
    // anchor, both averaged over a centred window of race time (0.45 s of wall time, at least 0.8 s), so the
    // view follows the trail through switchbacks without copying every wiggle of the 2 m track.
    const sig = Math.max(0.8, 0.45 * s);
    // above 5x the anchor slides further back along the trail (the heading then spans more of each wiggle)
    const arcBack = dist * Math.max(1, Math.sqrt(s / 5));
    let ax = 0, az = 0, rx = 0, rz = 0, wsum = 0;
    for (const [k, w] of GK) {
      const dk = c.distanceAt(Math.min(c.duration, Math.max(0, t + k * sig)));
      const r = c.at(dk, this._b); rx += r.x * w; rz += r.z * w;
      const dd = dk - arcBack, q = c.at(Math.max(0, dd), this._b);
      const ex = Math.min(0, dd); // metres before the start line: extrapolate along the first heading
      ax += (q.x + q.hx * ex) * w; az += (q.z + q.hz * ex) * w; wsum += w;
    }
    ax /= wsum; az /= wsum; rx /= wsum; rz /= wsum;
    let hx = rx - ax, hz = rz - az; let chord = Math.hypot(hx, hz) * dist / arcBack;
    if (chord < 0.3) { hx = p.hx; hz = p.hz; chord = 0.3; } else { hx /= chord; hz /= chord; }
    // high playback speeds (20x to 100x): blend toward the time-smoothed course heading (0.6 s of wall time)
    const wS = smooth(20, 100, s);
    let horiz = chord;
    if (wS > 0) {
      const sf = this.smoothFrame(t, speed, 0.6 * s);
      hx = hx * (1 - wS) + sf.fx * wS; hz = hz * (1 - wS) + sf.fz * wS; const l = Math.hypot(hx, hz) || 1; hx /= l; hz /= l;
      horiz = chord * (1 - wS) + dist * wS;
    }
    horiz = Math.min(1.2 * dist, Math.max(horiz, 0.6 * dist)); // hairpins: never closer than 60% of the chase distance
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
      // pull in first (keeps the horizon in frame), then lift the orbit elevation
      if (offTrail || iter < 3) R *= 0.84; else { dir.y += 0.1; dir.normalize(); }
    }
    cam.position.copy(target).addScaledVector(dir, R);
    this._clearGround(cam.position, 0.8);
    // under canopy: stay below 5 m above the ground (crowns start above 6 m in the corridor)
    if (wC > 0) { const g = this.terrain.heightAt(cam.position.x, cam.position.z); const cap = g + 5.0; if (cam.position.y > cap) cam.position.y = cam.position.y * (1 - wC) + cap * wC; }
    cam.up.copy(UP);
    // look a little ahead of the runner so steep ground does not tilt the view down into the slope
    const look = target.clone(); look.x += hx * 4.0; look.z += hz * 4.0; look.y = Math.max(look.y, runnerY + 1.3);
    const hd = Math.max(0.1, Math.hypot(look.x - cam.position.x, look.z - cam.position.z));
    if ((look.y - cam.position.y) / hd < -0.3) look.y = cam.position.y - 0.3 * hd;
    // with a user yaw the view centres on the runner; blend so dragging starts smoothly
    // portrait screens (phones): aim at the runner itself so it sits mid-screen, above the transport bar
    const wy = Math.max(smooth(0, 25, Math.abs(this.yaw)), smooth(1.0, 0.65, cam.aspect));
    look.lerp(target, wy);
    cam.lookAt(look);
    cam.updateMatrixWorld();
    this.debug = { chord, horiz, R, cover, wC, wS };
    return { d, x: px, y: p.y, z: pz, fx: hx, fz: hz };
  }

  _clearGround(p, m) {
    const h = this.terrain.heightAt(p.x, p.z);
    if (p.y < h + m) p.y = h + m;
  }
}
