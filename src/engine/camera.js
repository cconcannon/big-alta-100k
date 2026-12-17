// Camera rigs. Camera = f(t, mode, playback speed, user look offsets) -- no hidden
// history: "spring damping" is an exponentially weighted average of the past
// trajectory, evaluated fresh every frame, so scrubbing and export are exact.
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);

export class CameraRig {
  constructor(camera, course, terrain) {
    this.cam = camera; this.course = course; this.terrain = terrain;
    this.mode = 'chase';
    this.yaw = 0; this.pitch = 0;   // user look offsets (deg)
    this.zoom = 1;                   // chase distance multiplier
    this.eye = 1.62;
    this._a = {}; this._b = {};
  }

  /** smoothed runner frame at time t: position, forward dir, slope; window grows with playback speed */
  frame(t, speed) {
    const c = this.course;
    const d = c.distanceAt(t);
    const p = c.at(d, this._a);
    const s = Math.max(1, speed);
    const ahead = Math.min(120, 7 + 3.2 * Math.sqrt(s) + s * 0.15);
    // direction: average of course tangents over [d - w/2, d + ahead]
    let fx = 0, fz = 0, sl = 0, n = 0;
    const back = ahead * 0.35;
    for (let k = 0; k <= 10; k++) {
      const dd = d - back + (ahead + back) * k / 10;
      const q = c.at(Math.max(0, Math.min(c.total, dd)), this._b);
      const w = 1 - Math.abs(k / 10 - 0.45);
      fx += q.hx * w; fz += q.hz * w; n += w;
    }
    const L = Math.hypot(fx, fz) || 1; fx /= L; fz /= L;
    const a = c.at(Math.max(0, d - 4), this._b).y, b = c.at(Math.min(c.total, d + ahead), this._b).y;
    sl = (b - a) / (ahead + 4);
    return { d, x: p.x, y: p.y, z: p.z, fx, fz, slope: sl };
  }

  update(t, speed, runnerY, bobPhase, bobOn) {
    const f = this.frame(t, speed);
    const cam = this.cam;
    const yawR = THREE.MathUtils.degToRad(this.yaw), pitR = THREE.MathUtils.degToRad(this.pitch);
    const baseYaw = Math.atan2(-f.fx, -f.fz); // three.js yaw for looking along (fx, fz)
    if (this.mode === 'first') {
      let y = runnerY + this.eye;
      if (bobOn) y += Math.abs(Math.sin(bobPhase * Math.PI * 2)) * 0.045 - 0.02;
      cam.position.set(f.x + f.fx * 0.12, y, f.z + f.fz * 0.12);
      const slopePitch = Math.atan(f.slope) * 0.55 - 0.06;
      cam.rotation.set(0, 0, 0, 'YXZ');
      cam.rotation.y = baseYaw + yawR;
      cam.rotation.x = THREE.MathUtils.clamp(slopePitch + pitR, -1.45, 1.45);
      this._clearGround(cam.position, 0.6);
    } else {
      // chase: exponentially weighted average of past runner frames (lag ~ 1.2 s of wall time)
      const s = Math.max(1, speed);
      const tau = 1.1 * s; // race seconds
      let wx = 0, wz = 0, wsum = 0;
      for (let k = 0; k < 8; k++) {
        const dt = k * tau / 3;
        const g = this.frame(Math.max(0, t - dt), speed);
        const w = Math.exp(-dt / tau);
        wx += g.fx * w; wz += g.fz * w; wsum += w;
      }
      let hx = wx / wsum, hz = wz / wsum; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
      const dist = 6.5 * this.zoom, height = 2.6 * Math.sqrt(this.zoom);
      // orbit by user yaw/pitch around the runner
      const yaw = Math.atan2(hx, hz) + yawR;
      const elev = Math.atan2(height, dist) + pitR;
      const el = THREE.MathUtils.clamp(elev, -0.15, 1.45);
      const target = new THREE.Vector3(f.x, runnerY + 1.15, f.z);
      const dir = new THREE.Vector3(-Math.sin(yaw) * Math.cos(el), Math.sin(el), -Math.cos(yaw) * Math.cos(el));
      let R = Math.hypot(dist, height);
      // terrain clearance: pull in / lift so the line of sight to the runner is clear
      const pos = new THREE.Vector3();
      for (let iter = 0; iter < 6; iter++) {
        pos.copy(target).addScaledVector(dir, R);
        let blocked = false;
        for (let k = 1; k <= 12; k++) {
          const q = target.clone().addScaledVector(dir, R * k / 12);
          if (this.terrain.heightAt(q.x, q.z) + 0.4 > q.y) { blocked = true; break; }
        }
        if (!blocked) break;
        // pull in first (keeps the horizon in frame), then lift the orbit elevation
        if (iter < 3) R *= 0.82; else { dir.y += 0.1; dir.normalize(); }
      }
      cam.position.copy(target).addScaledVector(dir, R);
      this._clearGround(cam.position, 0.8);
      cam.up.copy(UP);
      // look a little ahead of the runner so steep ground does not tilt the view down into the slope
      const look = target.clone(); look.addScaledVector(new THREE.Vector3(hx, 0, hz), 4.0); look.y = Math.max(look.y, runnerY + 1.3);
      const fwdY = (look.y - cam.position.y) / Math.max(0.1, Math.hypot(look.x - cam.position.x, look.z - cam.position.z));
      if (fwdY < -0.3) look.y = cam.position.y - 0.3 * Math.hypot(look.x - cam.position.x, look.z - cam.position.z);
      cam.lookAt(this.yaw === 0 ? look : target);
    }
    cam.updateMatrixWorld();
    return f;
  }

  _clearGround(p, m) {
    const h = this.terrain.heightAt(p.x, p.z);
    if (p.y < h + m) p.y = h + m;
  }
}
