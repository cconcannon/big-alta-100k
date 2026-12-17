// Big Alta 100K fly-through: application bootstrap, frame loop and automation API.
import * as THREE from 'three';
import { Course } from './engine/course.js';
import { Sky } from './engine/sky.js';
import { Terrain } from './engine/terrain.js';
import { PostFX } from './engine/postfx.js';
import { Runner } from './engine/runner.js';
import { CameraRig } from './engine/camera.js';
import { lighting, HEAD_I, HEAD_PITCH } from './engine/lighting.js';
import { SunShadow, patchBuiltinMaterials } from './engine/sunshadow.js';
import { setWindowGlass } from './shared/buildings.js';
import { worldToLL, gridBearing } from './engine/geo.js';
import { twilightPhase, gridConvergence } from './astro.js';
import { Water } from './shared/water.js';
import { CityLights, decodeLights } from './shared/citylights.js';
import { Landmarks } from './engine/landmarks.js';
import { Features } from './engine/features.js';
import { UI } from './ui.js';
import { Exporter } from './engine/export.js';
import { SEGMENTS, AID_STATIONS, FINISH, segmentAt } from './segments/index.js';

const DATA = 'data';
// Quality settings. low: no sun shadow map (terrain horizon shadows only), no MSAA, 3 bloom levels, coarse
// horizon maps, procedural ground detail to 60 m, 60 % render scale. medium: 2048 shadow map over 140 m, 4x MSAA.
// high: 4096 over 180 m, finer horizon maps, full resolution. (Terrain block counts and LOD ranges: terrain.js.)
const QUALITY = {
  low: { shadowMap: 0, shadowR: 45, msaa: 0, bloomLevels: 3, detailR: 60, veg: 0.55 },
  medium: { shadowMap: 2048, shadowR: 70, msaa: 4, bloomLevels: 5, detailR: 140, veg: 1 },
  high: { shadowMap: 4096, shadowR: 90, msaa: 4, bloomLevels: 5, detailR: 140, veg: 1.3 },
};
const SPEEDS = [1, 2, 5, 10, 20, 30, 60, 120, 240, 480];
const store = {
  get(k) { try { return window.localStorage.getItem('ba100k.' + k); } catch (e) { return null; } },
  set(k, v) { try { window.localStorage.setItem('ba100k.' + k, v); } catch (e) { /* sandboxed */ } },
};

async function getJSON(u) { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.json(); }

/** WebGL2 probe on a throwaway canvas, so a missing GPU shows a friendly message instead of a raw error */
function webglAvailable() {
  try { const c = document.createElement('canvas'); const g = c.getContext('webgl2'); if (!g) return false; g.getExtension('WEBGL_lose_context')?.loseContext(); return true; } catch (e) { return false; }
}

/** km ranges of the course that have near terrain blocks under them (for ?unlock=1) */
function coveredKm(course, man) {
  const size = man.near.size, have = new Set(man.near.blocks.map(b => `${b.ix},${b.iz}`));
  const out = []; let a = -1; const step = 50;
  for (let d = 0; d <= course.total + step; d += step) {
    const p = course.at(Math.min(d, course.total));
    const ok = d <= course.total && have.has(`${Math.floor(p.x / size)},${Math.floor(p.z / size)}`);
    if (ok && a < 0) a = d; else if (!ok && a >= 0) { out.push([+(a / 1000).toFixed(2), +(Math.min(course.total, d - step) / 1000).toFixed(2)]); a = -1; }
  }
  return out;
}

class App {
  constructor() {
    this.state = { t: 0, playing: false, speed: 5, mode: 'chase', light: 'race', quality: 'medium', hud: true };
    this.ready = new Promise((res, rej) => { this._res = res; this._rej = rej; });
  }

  async boot() {
    const q = new URLSearchParams(location.search);
    const qual = q.get('quality') || store.get('quality') || 'medium';
    this.state.quality = ['low', 'medium', 'high'].includes(qual) ? qual : 'medium';
    this.ui = new UI(this);
    if (!webglAvailable()) { this.ui.fatal('This fly-through needs WebGL 2, which is not available in this browser right now.', 'Try another browser, turn on hardware acceleration, or update your graphics drivers.'); this._rej(new Error('WebGL 2 unavailable')); return; }
    this.ui.loading(0.02, 'Loading course…');
    const [man, courseJ, stars] = await Promise.all([getJSON(`${DATA}/manifest.json`), getJSON(`${DATA}/course.json`), getJSON(`${DATA}/stars.json`)]);
    this.man = man;
    this.course = new Course(courseJ);
    this.segments = SEGMENTS; this.aid = AID_STATIONS; this.finish = FINISH;
    // aid-station names for the stops found in the data (nearest listed station within 1.5 km)
    for (const s of this.course.stops) { let best = null; for (const a of AID_STATIONS) if (Math.abs(a.km - s.km) < 1.5 && (!best || Math.abs(a.km - s.km) < Math.abs(best.km - s.km))) best = a; s.name = best ? best.name : `km ${s.km.toFixed(1)}`; }
    // dev: ?unlock=1 opens every stretch that has near tiles; ?unlock=all the whole course (coarse terrain where tiles are missing)
    this.unlock = q.get('unlock') === '1' || q.get('unlock') === 'all' ? q.get('unlock') : false;
    let built = man.built_km.length ? man.built_km : [[0, 0]];
    if (this.unlock === 'all') built = [[0, +(this.course.total / 1000).toFixed(2)]];
    else if (this.unlock) { const cov = coveredKm(this.course, man); if (cov.length) built = cov; }
    this.builtKm = built;
    this.tMin = this.course.timeAtDistance(built[0][0] * 1000);
    this.tMax = Math.floor(this.course.timeAtDistance(built[built.length - 1][1] * 1000));
    // renderer
    const canvas = document.getElementById('view');
    const r = new THREE.WebGLRenderer({ canvas, antialias: false, logarithmicDepthBuffer: true, powerPreference: 'high-performance', preserveDrawingBuffer: !!q.get('test') });
    r.toneMapping = THREE.NoToneMapping;
    r.outputColorSpace = THREE.LinearSRGBColorSpace; // post pass encodes sRGB itself
    // quality settings (what each one means is tabulated in QUALITY below)
    const QC = QUALITY[this.state.quality]; this.qc = QC;
    r.shadowMap.enabled = QC.shadowMap > 0; r.shadowMap.type = THREE.PCFShadowMap; // sun cast shadows (near field)
    this.renderer = r;
    // A shader that the graphics driver rejects just leaves its objects out of the picture (no ground, no trees).
    // Keep what the driver said, warn on the page and list it in the Help panel, so a screenshot is enough to
    // diagnose a device this was never run on.
    this.glErrors = [];
    const glFail = (msg) => { if (this.glErrors.length < 8) this.glErrors.push(msg); this.ui.glNotice(); };
    r.debug.onShaderError = (gl, program, vs, fs) => {
      const log = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs)].map(s => (s || '').trim()).filter(Boolean).join(' | ') || 'no log';
      console.error('THREE.WebGLProgram: shader error: ' + log);
      glFail(log.replace(/\s+/g, ' ').slice(0, 280));
    };
    canvas.addEventListener('webglcontextlost', () => glFail('The graphics context was lost (usually graphics memory ran out). Reload, or choose a lower quality.'));
    this.post = new PostFX(r, QC.msaa, QC.bloomLevels);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.15, 400000);
    this.sky = new Sky(stars);
    this.scene.add(this.sky.dome, this.sky.stars);
    this.terrain = new Terrain({ renderer: r, manifest: man, base: `${DATA}/terrain`, quality: this.state.quality, sky: this.sky });
    this.scene.add(this.terrain.mesh);
    this.water = new Water(this.terrain.uniforms, this.terrain.material.defines);
    this.scene.add(this.water.group);
    // object lighting (three.js lights; intensities are pre-exposed each frame)
    this.sun = new THREE.DirectionalLight(0xffffff, 0); this.scene.add(this.sun, this.sun.target);
    { const N = QC.shadowMap || 256, R = QC.shadowR;
      const sh = this.sun.shadow; sh.mapSize.set(N, N); Object.assign(sh.camera, { left: -R, right: R, top: R, bottom: -R, near: 1, far: 1400 });
      sh.camera.updateProjectionMatrix(); sh.bias = -0.0002; sh.normalBias = 0.04; sh.radius = 1.5; this.shadowR = R; }
    patchBuiltinMaterials(this.terrain.uniforms);
    this.terrain.uniforms.uSunShadowMat.value = this.sun.shadow.matrix;
    this.terrain.uniforms.uDetailR.value = QC.detailR;
    this.hemi = new THREE.HemisphereLight(0x8899aa, 0x223322, 0); this.scene.add(this.hemi);
    this.moon = new THREE.DirectionalLight(0xffffff, 0); this.scene.add(this.moon, this.moon.target); // night key light (lighting.js), no shadows
    this.runner = new Runner();
    this.scene.add(this.runner.root, this.runner.spot, this.runner.spot.target);
    this.rig = new CameraRig(this.camera, this.course, this.terrain, this);
    this.city = new CityLights(this);
    this.scene.add(this.city.group);
    this.features = new Features(this);
    this.scene.add(this.features.group);
    this.landmarks = new Landmarks(this, SEGMENTS);
    this.scene.add(this.landmarks.group);
    this.exporter = new Exporter(this);
    // initial state from the URL (deep links: ?km=…&cam=…&speed=…&light=…; t= in race seconds also works)
    if (q.get('t')) this.state.t = +q.get('t');
    if (q.get('km') && isFinite(+q.get('km'))) this.state.t = this.course.timeAtDistance(+q.get('km') * 1000);
    if (q.get('cam')) this.state.mode = q.get('cam') === 'first' ? 'first' : 'chase';
    if (q.get('light')) this.state.light = q.get('light') === 'day' ? 'day' : 'race';
    if (q.get('speed') && +q.get('speed') > 0) this.state.speed = Math.max(0.25, Math.min(1000, +q.get('speed')));
    this.state.skipStops = q.get('skip') ? q.get('skip') === '1' : store.get('skipStops') === '1';
    if (q.get('yaw')) this.rig.yaw = +q.get('yaw');
    if (q.get('pitch')) this.rig.pitch = +q.get('pitch');
    this.state.t = Math.min(Math.max(this.state.t, this.tMin), this.tMax);
    this.rig.mode = this.state.mode;
    this.ui.loading(0.1, 'Loading terrain…');
    // street lights load beside the terrain; boot waits for them only when the start is in the dark
    this.cityReady = this.city.load().catch(e => console.warn('city lights', e));
    await this.terrain.loadFar();
    if (this.state.t < 6000) await this.cityReady;
    // wait for the blocks around the start
    const t0 = performance.now();
    while (true) {
      this.terrain.stream(this.focusPoints(this.state.t));
      const st = this.terrain.stats;
      const want = Math.min(this.terrain.NEAR_MAX, 3) + Math.min(this.terrain.MID_MAX, 3);
      this.ui.loading(0.15 + 0.75 * Math.min(1, (st.nearLoaded + st.midLoaded) / Math.max(1, want)), `Loading terrain… ${st.nearLoaded + st.midLoaded} blocks`);
      if (this.terrain.settled(this.focusPoints(this.state.t))) break;
      if (performance.now() - t0 > 120000) break;
      await new Promise(r => setTimeout(r, 60));
    }
    this.features.sync();
    this.ui.loading(1, 'Ready');
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.ui.build();
    this.renderOnce();
    this.ui.loaded();
    this.last = performance.now();
    this.fpsAcc = { n: 0, t: 0, fps: 0 };
    if (!q.get('test') && q.get('autoplay') !== '0') this.play();
    this._res(true);
    requestAnimationFrame((ts) => this.loop(ts));
  }

  focusPoints(t) {
    const c = this.course;
    const d = c.distanceAt(t);
    const pts = [];
    const a = c.at(d); pts.push({ x: a.x, z: a.z, w: 1 });
    // preload along the direction of travel: ~25 s of wall time at an average 3 m/s, at least 400 m
    const ahead = Math.min(4000, 400 + this.state.speed * 75);
    for (const k of [0.25, 0.5, 0.75, 1]) { const p = c.at(Math.min(c.total, d + ahead * k)); pts.push({ x: p.x, z: p.z, w: 1.1 + 0.15 * k }); }
    const b = c.at(Math.max(0, d - 300)); pts.push({ x: b.x, z: b.z, w: 1.4 });
    pts.push({ x: this.camera.position.x, z: this.camera.position.z, w: 1.2 });
    return pts;
  }

  resize() {
    if (this.exporter.active) return;
    const w = Math.max(2, window.innerWidth), h = Math.max(2, window.innerHeight);
    const scale = this.resScale ?? ({ low: 0.6, medium: 0.85, high: 1 }[this.state.quality]);
    const pr = Math.min(window.devicePixelRatio || 1, this.state.quality === 'high' ? 2 : 1.5) * scale;
    this.setRenderSize(Math.round(w * pr), Math.round(h * pr), w, h);
  }
  setRenderSize(pw, ph, cssW, cssH) {
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(pw, ph, false);
    if (cssW) { this.renderer.domElement.style.width = cssW + 'px'; this.renderer.domElement.style.height = cssH + 'px'; }
    this.post.setSize(pw, ph);
    this.camera.aspect = pw / ph; this.camera.updateProjectionMatrix();
    this.sky.starU.uPixelScale.value = 1 / Math.pow(this.camera.fov * Math.PI / 180 / ph, 2) * 1.0;
  }

  /** true when a near block exists in the data for (x, z) but is not resident yet */
  nearPending(x, z) {
    const s = this.terrain.nearSize, k = `${Math.floor(x / s)},${Math.floor(z / s)}`;
    if (!this._nearKeys) this._nearKeys = new Set(this.man.near.blocks.map(b => `${b.ix},${b.iz}`));
    return this._nearKeys.has(k) && !this.terrain.hasNearAt(x, z);
  }
  segmentAt(km) { return segmentAt(km); }
  seekKm(km) { this.seek(this.course.timeAtDistance(+km * 1000)); }
  /** previous / next aid station (or start / finish) relative to the current time */
  jumpAid(dir) {
    const marks = [this.tMin, ...this.course.stops.map(s => s.t0), this.course.duration].filter(t => t >= this.tMin && t <= this.tMax);
    const t = this.state.t;
    const target = dir > 0 ? marks.find(m => m > t + 1) : [...marks].reverse().find(m => m < t - 3);
    if (target !== undefined) { this.seek(target); const s = this.course.stopAt(target); this.ui.toast(s ? `Aid station · ${s.name}` : (target >= this.course.duration - 1 ? `Finish · ${FINISH.name}` : 'Start')); }
    else this.ui.toast(dir > 0 ? 'No later aid station in the built range' : 'No earlier aid station');
  }
  setSkipStops(on) { this.state.skipStops = !!on; store.set('skipStops', on ? '1' : '0'); this.ui.sync(); }
  play() { this.state.playing = true; if (this.state.t >= this.tMax - 0.5) this.state.t = this.tMin; this.ui.sync(); }
  pause() { this.state.playing = false; this.ui.sync(); }
  seek(t) { this.state.t = Math.min(Math.max(+t, this.tMin), this.tMax); this.ui.sync(); this.dirty = true; }
  setSpeed(x) { this.state.speed = Math.max(0.25, Math.min(1000, +x)); this.ui.sync(); }
  stepSpeed(dir) { const i = SPEEDS.findIndex(s => s >= this.state.speed - 1e-6); const j = Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? SPEEDS.length - 1 : i) + dir)); this.setSpeed(SPEEDS[j]); }
  setCamera(m) { this.state.mode = m === 'first' ? 'first' : 'chase'; this.rig.mode = this.state.mode; this.rig.yaw = 0; this.rig.pitch = 0; this.ui.sync(); this.dirty = true; }
  setLook(yaw, pitch) { this.rig.yaw = +yaw; this.rig.pitch = +pitch; this.dirty = true; }
  setLightMode(m) { this.state.light = m === 'day' ? 'day' : 'race'; this.ui.sync(); this.dirty = true; }
  setQuality(q) { store.set('quality', q); if (q !== this.state.quality) { this.ui.toast('Reloading at the new quality…'); setTimeout(() => location.reload(), 400); } }

  /** Update everything for race time t. Pure function of (t, state, look offsets). */
  updateScene(t, opts = {}) {
    const st = this.state, c = this.course;
    const d = c.distanceAt(t);
    const p = c.at(d);
    const [lat, lon] = worldToLL(p.x, p.z);
    // terrain streaming first so height queries see the latest blocks
    if (!opts.noStream) this.terrain.stream(this.focusPoints(t));
    const span = c.inSpan(d);
    let ry = p.y;
    if (!span && this.terrain.hasNearAt(p.x, p.z)) ry = this.terrain.heightAt(p.x, p.z);
    const sky = this.sky.update(t, lat, lon, Math.max(0, this.camera.position.y), st.light);
    const L = lighting(sky, st.light, this.lightEnv(t, d, sky));
    this.light = L;
    const E = L.exposure;
    const U = this.terrain.uniforms;
    U.uExposure.value = E;
    this.sky.skyExp.value = L.skyExposure;
    U.uLightsOn.value = L.lightsOn;
    U.uSunE.value.set(L.sunE[0] * E, L.sunE[1] * E, L.sunE[2] * E);
    U.uSkyE.value.set(L.ambient[0] * E, L.ambient[1] * E, L.ambient[2] * E);
    U.uTime.value = t;
    // aerial perspective: clear marine air by day (visibility ~45 km: beta = 3.912 / 45 km); the approved night value below the horizon
    U.uHaze.value = 1.3e-4 + (8.7e-5 - 1.3e-4) * L.dayF;
    // three.js lights for meshes
    const sd = sky.sunDir;
    this.sun.position.set(p.x + sd[0] * 1000, p.y + sd[1] * 1000, p.z + sd[2] * 1000); this.sun.target.position.set(p.x, p.y, p.z);
    const se = Math.max(L.sunE[0], L.sunE[1], L.sunE[2]) || 1;
    this.sun.color.setRGB(L.sunE[0] / se, L.sunE[1] / se, L.sunE[2] / se); this.sun.intensity = sd[1] > -0.01 ? se * E : 0;
    const ae = Math.max(...L.ambient) || 1;
    // ground-reflected light: rho_ground x horizontal illuminance (sun in the open, plus sky), by day only
    const rho = this.groundRho(d), Eg = (sd[1] > 0 ? L.sunE.map(v => v * sd[1] * L.sunVis * (1 - 0.8 * L.canopy)) : [0, 0, 0]).map((v, c) => (v + L.ambient[c]) * rho[c] * L.dayF);
    U.uGroundE.value.set(Eg[0] * E, Eg[1] * E, Eg[2] * E); U.uDayF.value = L.dayF; U.uCanopyNear.value = L.canopy;
    U.uCanopyFill.value.set(L.canopyFill[0] * E, L.canopyFill[1] * E, L.canopyFill[2] * E);
    this.terrain.trail.update(c, d, U);
    const gN = 1 - L.dayF; // night: the approved 0.25 x sky ground colour
    // meshes (runner, trunks, crowns, buildings) under the canopy around the runner: sky partly hidden by crowns, plus
    // the light the leaves pass on (lighting.js; gated by the terrain sun visibility along the course)
    const cK = 1 - 0.7 * L.canopy, cF = L.canopy * L.sunVis;
    const hs = [0, 1, 2].map(i => L.ambient[i] * cK + L.canopyFill[i] * cF);
    this.hemi.color.setRGB(hs[0] / ae, hs[1] / ae, hs[2] / ae); this.hemi.groundColor.setRGB((0.25 * L.ambient[0] * gN + Eg[0]) / ae, (0.27 * L.ambient[1] * gN + Eg[1]) / ae, (0.22 * L.ambient[2] * gN + Eg[2]) / ae);
    this.hemi.intensity = ae * E;
    // moonlight (night only): the same key light for meshes and for the terrain, structure and water shaders
    { const m = L.moonE, md = L.moonDir, mx = Math.max(m[0], m[1], m[2]);
      this.moon.intensity = mx * E; if (mx > 0) this.moon.color.setRGB(m[0] / mx, m[1] / mx, m[2] / mx);
      this.moon.position.set(p.x + md[0] * 1000, p.y + md[1] * 1000, p.z + md[2] * 1000); this.moon.target.position.set(p.x, p.y, p.z);
      U.uMoonE.value.set(m[0] * E, m[1] * E, m[2] * E); U.uMoonDir.value.set(md[0], md[1], md[2]);
      U.uMoonSky.value.set(L.moonSky[0], L.moonSky[1], L.moonSky[2]); }
    this.updateShadows(sky, L, p);
    { const g = 0.3 * E / Math.PI; setWindowGlass(L.ambient[0] * g * L.dayF, L.ambient[1] * g * L.dayF, L.ambient[2] * g * L.dayF, L.dayF); } // panes: ~8 % sky reflection + dim interior seen through the glass, ~30 % of skyE / pi (sky near the horizon is 2-3x brighter than skyE / pi)
    // runner
    const vel = c.stream('vel', t);
    // grade from the DEM-derived track profile (20 m baseline), not the GPS stream
    const grade = 100 * (c.at(Math.min(c.total, d + 10)).y - c.at(Math.max(0, d - 10)).y) / 20;
    const R = this.runner;
    R.root.position.set(p.x, ry, p.z);
    R.root.rotation.set(0, Math.atan2(-p.bx, -p.bz), 0);
    const idle = c.idleWeight(t), stop = c.stopAt(t);
    R.pose(c.gaitPhase(t), vel, grade, st.speed, idle);
    R.root.updateMatrixWorld(true);
    // camera
    this.rig.update(t, st.speed, ry, c.gaitPhase(t), idle);
    R.root.visible = st.mode === 'chase';
    // headlights (both modes): world-space spot for meshes + terrain/structure/water uniforms
    const head = HEAD_I * L.head;
    R.spot.intensity = head * E; R.lampMat.emissiveIntensity = 2000 * L.head * E;
    R.beamMat.uniforms.uI.value = 0;
    const hp = new THREE.Vector3(), hd = new THREE.Vector3();
    // the beam follows the slope of the trail like a car's lights, not the nod of the runner's head (a power
    // hike leans the head well forward, which would put the beam on the ground at the runner's feet)
    const slopeA = Math.atan(grade / 100);
    if (st.mode === 'first') {
      hp.copy(this.camera.position).add(new THREE.Vector3(0, -0.05, 0));
      // yaw and look of the view; the view itself takes up 0.55 of the slope (camera.js), the beam the rest
      this.camera.getWorldDirection(hd); hd.y += 0.45 * slopeA - HEAD_PITCH; hd.normalize();
    } else {
      R.lampAnchor.getWorldPosition(hp);
      const hl = Math.hypot(p.bx, p.bz) || 1, pit = slopeA - 0.06 - HEAD_PITCH; // 0.06: the view's own downward tilt in first person
      hd.set(p.bx / hl * Math.cos(pit), Math.sin(pit), p.bz / hl * Math.cos(pit));
    }
    U.uHeadPos.value.copy(hp); U.uHeadDir.value.copy(hd);
    R.spot.position.copy(hp); R.spot.target.position.copy(hp).add(hd);
    U.uHead.value.set(head * E, head * E * 0.97, head * E * 0.92);
    // other systems
    this.water.update(this.camera, t);
    this.city.update(t, L, p);
    this.features.update(t, L, p);
    this.landmarks.update(t, L, p, d);
    this.terrain.update(this.camera);
    this.post.bloomStrength = 0.03 + 0.03 * L.night;
    this.post.mFinal.uniforms.uDesat.value = st.light === 'day' ? 0 : 0.45 * L.twP * Math.min(1, Math.max(0, (2 - sky.sunAlt) / 6));
    this.post.mFinal.uniforms.uLocal.value.set(L.localAdapt, L.key);
    // info for HUD / API
    this.info = { t, d, p, lat, lon, sky, L, vel, grade, ry, gait: R.gait, span, idle, stop, finished: t >= c.duration - 0.5, seg: segmentAt(d / 1000) };
  }

  /** mean ground albedo around the runner (near imagery, 9 points over +-40 m of course), default grassland */
  groundRho(d) {
    const acc = [0, 0, 0]; let n = 0;
    for (const k of [-40, -20, 0, 20, 40]) {
      const q = this.course.at(Math.min(this.course.total, Math.max(0, d + k)));
      for (const [ox, oz] of [[0, 0], [12, 0], [-12, 0], [0, 12], [0, -12]]) { const a = this.terrain.albedoAt(q.x + ox, q.z + oz); if (a) { for (let c = 0; c < 3; c++) acc[c] += a[c]; n++; } }
    }
    return n ? acc.map(v => Math.min(0.35, v / n)) : [0.09, 0.10, 0.06];
  }

  /** exposure inputs derived from t: terrain-horizon sunlight and canopy cover averaged along the course (no frame history) */
  lightEnv(t, d, sky) {
    const c = this.course, sd = sky.sunDir, up = sky.sunAlt > -1;
    let sv = 0, cc = 0, n = 0;
    // centre-weighted (1-2-4-6-4-2-1): what is around the runner counts most, the ends smooth the transitions
    const W = [1, 2, 4, 6, 4, 2, 1];
    [-120, -80, -40, 0, 40, 80, 120].forEach((k, i) => {
      const q = c.at(Math.min(c.total, Math.max(0, d + k)));
      sv += W[i] * (up ? SunShadow.cpuSunVis(this.terrain, q.x, q.z, sd) : 0);
      cc += W[i] * (this.features.canopyCover?.(q.x, q.z) ?? 0); n += W[i];
    });
    return { sunVis: sv / n, canopy: cc / n };
  }

  /** sun cast-shadow frustum (texel-snapped around the runner, biased toward the view) + terrain horizon maps */
  updateShadows(sky, L, p) {
    const sd = sky.sunDir, on = (sky.sunAlt > -1 && this.state.light === 'race' || this.state.light === 'day') && this.qc.shadowMap > 0;
    const U = this.terrain.uniforms;
    if (this.sun.castShadow !== on) this.sun.castShadow = on;
    const fwd = this.camera.getWorldDirection(this._v1 || (this._v1 = new THREE.Vector3())); fwd.y = 0; if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); fwd.normalize();
    const R = this.shadowR;
    const c = new THREE.Vector3(p.x + fwd.x * R * 0.45, this.info?.ry ?? p.y, p.z + fwd.z * R * 0.45);
    const m = (this._m4 || (this._m4 = new THREE.Matrix4())).lookAt(new THREE.Vector3(sd[0], sd[1], sd[2]), new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
    const ax = new THREE.Vector3().setFromMatrixColumn(m, 0), ay = new THREE.Vector3().setFromMatrixColumn(m, 1);
    const tex = 2 * R / this.sun.shadow.mapSize.x;
    const cx = c.dot(ax), cy = c.dot(ay);
    c.addScaledVector(ax, Math.round(cx / tex) * tex - cx).addScaledVector(ay, Math.round(cy / tex) * tex - cy);
    this.sun.target.position.copy(c);
    this.sun.position.set(c.x + sd[0] * 700, c.y + sd[1] * 700, c.z + sd[2] * 700);
    this.sun.target.updateMatrixWorld(); this.sun.updateMatrixWorld();
    U.tSunShadow.value = this.sun.shadow.map?.texture || null;
    U.uSunShadowP.value.set(1 / this.sun.shadow.mapSize.x, on && U.tSunShadow.value ? 1 : 0, 0.0, 0);
    // terrain horizon maps: on from 1 deg below the horizon; sky visibility fades in over -1 .. +1 deg
    const hzOn = this.state.light === 'day' ? 1 : Math.min(1, Math.max(0, (sky.sunAlt + 1) / 2));
    this.terrain.sunShadow.update({ x: p.x, z: p.z }, sd, hzOn, this.terrain.stats.loads);
  }

  /** what the sun shadow pass draws this frame (three.js resets renderer.info after it, so count the casters
   *  here): objects with castShadow, visible, inside the shadow camera frustum (frustum-culled ones only) */
  shadowStats() {
    if (!this.sun.castShadow || !this.renderer.shadowMap.enabled) return { on: false, calls: 0, triangles: 0 };
    const cam = this.sun.shadow.camera; cam.updateMatrixWorld();
    const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    let calls = 0, tris = 0;
    const walk = (o) => {
      if (!o.visible) return;
      if ((o.isMesh || o.isInstancedMesh) && o.castShadow && (!o.frustumCulled || fr.intersectsObject(o))) {
        const g = o.geometry, n = g.index ? g.index.count : (g.attributes.position?.count || 0);
        const inst = o.isInstancedMesh ? o.count : (g.isInstancedBufferGeometry ? g.instanceCount : 1);
        if (inst > 0 && n > 0) { calls++; tris += n / 3 * inst; }
      }
      for (const c of o.children) walk(c);
    };
    walk(this.scene);
    return { on: true, calls, triangles: Math.round(tris), mapSize: this.sun.shadow.mapSize.x, extentM: 2 * this.shadowR };
  }

  renderOnce(target = null) {
    this.updateScene(this.state.t);
    this.post.render(this.scene, this.camera, this.state.t, target);
    this.ui.hud(this.info);
  }

  loop(ts) {
    requestAnimationFrame((x) => this.loop(x));
    if (this.exporter.active) return;
    const dt = Math.min(0.25, (ts - this.last) / 1000); this.last = ts;
    const st = this.state;
    if (st.playing) {
      // buffer instead of running onto missing terrain: hold time while the block under the runner is pending
      const p = this.course.at(this.course.distanceAt(st.t));
      this.buffering = this.nearPending(p.x, p.z);
      if (!this.buffering) {
        st.t = st.skipStops ? this.course.skipTime(st.t, dt * st.speed) : st.t + dt * st.speed;
        if (st.t >= this.tMax) { st.t = this.tMax; this.pause(); if (this.tMax >= this.course.duration - 0.5) this.ui.toast(`Finish · ${FINISH.name} · ${this.ui.elapsed(this.course.duration)}`, 5000); }
      }
    } else this.buffering = false;
    this.renderOnce();
    // fps + automatic resolution scaling
    const a = this.fpsAcc; a.n++; a.t += dt;
    if (a.t > 1) {
      a.fps = a.n / a.t; a.n = 0; a.t = 0;
      if (this.autoScale !== false) {
        const cur = this.resScale ?? ({ low: 0.6, medium: 0.85, high: 1 }[st.quality]);
        let next = cur;
        if (a.fps < 40 && cur > 0.5) next = Math.max(0.5, cur - 0.1);
        else if (a.fps > 58 && cur < 1) next = Math.min(1, cur + 0.05);
        if (Math.abs(next - cur) > 0.01) { this.resScale = next; this.resize(); }
      }
    }
  }

  /** what the graphics driver offers, and anything it rejected (Help panel, tests) */
  glInfo() {
    const gl = this.renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: (ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER),
      textureUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS), maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      floatLinear: !!gl.getExtension('OES_texture_float_linear'), contextLost: gl.isContextLost(), errors: this.glErrors.slice(),
    };
  }
  getState() {
    const i = this.info || {}; const r = this.renderer.info;
    return {
      gl: this.glInfo(),
      t: this.state.t, playing: this.state.playing, speed: this.state.speed, camera: this.state.mode, light: this.state.light,
      distance: i.d, lat: i.lat, lon: i.lon, world: i.p ? { x: i.p.x, y: i.ry, z: i.p.z } : null, trackY: i.p?.y,
      sunAlt: i.sky?.sunAlt, sunAz: i.sky?.sunAz, phase: i.sky ? twilightPhase(i.sky.sunAlt) : null, exposure: i.L?.exposure,
      cameraPos: this.camera.position.toArray(), cameraDir: this.camera.getWorldDirection(new THREE.Vector3()).toArray(), sunDir: i.sky?.sunDir, terrainUnderCamera: this.terrain.heightAt(this.camera.position.x, this.camera.position.z),
      tiles: { near: this.terrain.near.slots.filter(s => s.state === 'ready').map(s => s.name), mid: this.terrain.mid.slots.filter(s => s.state === 'ready').map(s => s.name), loads: this.terrain.stats.loads, unloads: this.terrain.stats.unloads },
      drawCalls: this.post.sceneStats?.calls, triangles: this.post.sceneStats?.triangles, textureCount: r.memory.textures, geometries: r.memory.geometries, terrainPatches: this.terrain.stats.instances,
      landmarks: this.landmarks.active(), features: this.features.stats(), gait: i.gait, fps: this.fpsAcc?.fps,
      builtKm: this.builtKm, tRange: [this.tMin, this.tMax],
      segment: i.seg?.id, stopped: i.stop ? { name: i.stop.name, t0: i.stop.t0, t1: i.stop.t1, idle: i.idle } : null, finished: !!i.finished, skipStops: !!this.state.skipStops,
      buffering: !!this.buffering, nearPendingUnderRunner: i.p ? this.nearPending(i.p.x, i.p.z) : false, unlock: this.unlock,
      memory: { geometries: r.memory.geometries, textures: r.memory.textures, programs: r.programs?.length, sceneObjects: this._countObjects() },
    };
  }
  _countObjects() { let n = 0; this.scene.traverse(() => n++); return n;
  }
}

const app = new App();
window.BA = {
  ready: app.ready,
  seek: (t) => app.seek(t), play: () => app.play(), pause: () => app.pause(), setSpeed: (x) => app.setSpeed(x),
  setCamera: (m) => app.setCamera(m), setLook: (y, p) => app.setLook(y, p), setLightMode: (m) => app.setLightMode(m),
  getState: () => app.getState(), renderOnce: () => { app.renderOnce(); return app.getState(); },
  settle: async (ms = 60000) => { const t0 = performance.now(); await app.cityReady; while (!app.terrain.settled(app.focusPoints(app.state.t)) || !app.features.settled()) { app.updateScene(app.state.t); if (performance.now() - t0 > ms) return false; await new Promise(r => setTimeout(r, 50)); } app.features.sync(); return true; },
  exportVideo: (opts) => app.exporter.run(opts), app, decodeLights,
  seekKm: (km) => app.seekKm(km), setSkipStops: (on) => app.setSkipStops(on), jumpAid: (dir) => app.jumpAid(dir),
  stops: () => app.course.stops.map(s => ({ name: s.name, km: s.km, t0: s.t0, t1: s.t1, dur: s.dur })),
  debug: { setSunTime: (t) => { app.sky.sunTimeOverride = t == null ? null : +t; app.dirty = true; } }, // [hook:A] dev only: sun/sky time decoupled from race time
};
app.boot().catch(err => {
  console.error(err);
  const m = String(err && err.message || err);
  if (/webgl|context/i.test(m)) app.ui?.fatal('The 3D view could not start: WebGL is not available right now.', 'Try another browser, turn on hardware acceleration, or reload the page.');
  else app.ui?.fatal('The fly-through could not start.', m);
  app._rej(err);
});
