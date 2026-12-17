// DOM UI: HUD, transport, timeline over the elevation profile, look controls, panels.
import { twilightPhase } from './astro.js';

const $ = (id) => document.getElementById(id);
const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
const clockStr = (t) => { const c = 6 * 3600 + t; return `${pad(c / 3600 % 24)}:${pad(c / 60 % 60)}:${pad(c % 60)}`; };
const SUNRISE_T = 4258; // 07:10:58 PDT (sun's upper limb, refraction included)
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

export class UI {
  constructor(app) { this.app = app; this._toastT = 0; }
  loading(f, msg) { const b = $('loadBar'); if (b) b.style.width = `${Math.round(f * 100)}%`; if (msg) $('loadMsg').textContent = msg; }
  loaded() { $('loading').classList.add('done'); }
  /** friendly full-screen message when the app cannot start (no WebGL, failed data) */
  fatal(msg, detail) {
    const box = $('loading'); if (!box) return;
    box.classList.remove('done'); box.classList.add('fatal');
    $('loadMsg').textContent = msg;
    let d = $('loadDetail'); if (!d) { d = document.createElement('div'); d.id = 'loadDetail'; d.className = 'ldetail'; box.querySelector('.lbox').appendChild(d); }
    d.textContent = detail || '';
    const bar = box.querySelector('.bar'); if (bar) bar.style.display = 'none';
  }
  elapsed(t) { return `${Math.floor(t / 3600)}:${pad(t / 60 % 60)}:${pad(t % 60)}`; }
  /** persistent warning when the graphics driver rejected part of the scene (tap for details) */
  glNotice() { const el = $('glNotice'); el.textContent = 'Part of the scene cannot be drawn on this device. Tap for details.'; el.classList.remove('hidden'); this.glDetails(); }
  glDetails() {
    const g = this.app.glInfo(), el = $('glInfo');
    el.textContent = `Graphics: ${g.renderer} · ${g.textureUnits} texture units · textures up to ${g.maxTextureSize} px · ${this.app.state.quality} quality`
      + (g.errors.length ? ` · ${g.errors.length} error${g.errors.length > 1 ? 's' : ''}: ${g.errors.join(' ‖ ')}` : ' · no errors');
    el.classList.toggle('bad', g.errors.length > 0);
  }
  toast(msg, ms = 2600) { const el = $('toast'); el.textContent = msg; el.classList.add('show'); clearTimeout(this._toastT); this._toastT = setTimeout(() => el.classList.remove('show'), ms); }

  build() {
    const app = this.app, st = app.state;
    this._segId = null;
    $('btnSkip').onclick = () => app.setSkipStops(!st.skipStops);
    $('btnPrevAid').onclick = () => app.jumpAid(-1);
    $('btnNextAid').onclick = () => app.jumpAid(1);
    $('btnPlay').onclick = () => st.playing ? app.pause() : app.play();
    $('btnBack').onclick = (e) => app.seek(st.t - (e.shiftKey ? 120 : 10));
    $('btnFwd').onclick = (e) => app.seek(st.t + (e.shiftKey ? 120 : 10));
    $('btnSlower').onclick = () => app.stepSpeed(-1);
    $('btnFaster').onclick = () => app.stepSpeed(1);
    $('btnCam').onclick = () => app.setCamera(st.mode === 'chase' ? 'first' : 'chase');
    $('btnLight').onclick = () => app.setLightMode(st.light === 'race' ? 'day' : 'race');
    $('btnRecenter').onclick = () => app.setLook(0, 0);
    $('selQuality').value = st.quality;
    $('selQuality').onchange = (e) => app.setQuality(e.target.value);
    $('btnHelp').onclick = () => { this.glDetails(); $('help').classList.toggle('hidden'); };
    $('glNotice').onclick = () => { $('glNotice').classList.add('hidden'); this.glDetails(); $('help').classList.remove('hidden'); };
    $('btnHelpClose').onclick = () => $('help').classList.add('hidden');
    $('btnFull').onclick = () => this.fullscreen();
    $('btnExport').onclick = () => { app.exporter.openPanel(); };
    window.addEventListener('keydown', (e) => this.key(e));
    this.bindLook();
    this.bindTimeline();
    this.drawProfile();
    this.sync();
  }

  fullscreen() {
    const el = document.documentElement;
    try {
      if (document.fullscreenElement) { document.exitFullscreen?.().catch(() => {}); return; }
      const p = el.requestFullscreen ? el.requestFullscreen() : (el.webkitRequestFullscreen ? el.webkitRequestFullscreen() : null);
      if (p && p.catch) p.catch(() => this.toast('Fullscreen is not available here'));
      else if (!p && !el.webkitRequestFullscreen) this.toast('Fullscreen is not available here');
    } catch (e) { this.toast('Fullscreen is not available here'); }
  }

  key(e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    const app = this.app, st = app.state;
    const k = e.key;
    if (k === ' ') { e.preventDefault(); st.playing ? app.pause() : app.play(); }
    else if (k === 'ArrowLeft') { e.preventDefault(); app.seek(st.t - (e.shiftKey ? 120 : 10)); }
    else if (k === 'ArrowRight') { e.preventDefault(); app.seek(st.t + (e.shiftKey ? 120 : 10)); }
    else if (k === 'ArrowUp') { e.preventDefault(); app.stepSpeed(1); }
    else if (k === 'ArrowDown') { e.preventDefault(); app.stepSpeed(-1); }
    else if (k === 'c' || k === 'C') app.setCamera(st.mode === 'chase' ? 'first' : 'chase');
    else if (k === 'l' || k === 'L') app.setLightMode(st.light === 'race' ? 'day' : 'race');
    else if (k === 'h' || k === 'H') { st.hud = !st.hud; $('hud').classList.toggle('hidden', !st.hud); $('compass').classList.toggle('hidden', !st.hud); }
    else if (k === 'r' || k === 'R') app.setLook(0, 0);
    else if (k === 'f' || k === 'F') this.fullscreen();
    else if (k === '[') app.jumpAid(-1);
    else if (k === ']') app.jumpAid(1);
    else if (k === 's' || k === 'S') app.setSkipStops(!st.skipStops);
    else if (k === '?') { this.glDetails(); $('help').classList.toggle('hidden'); }
    else if (k === 'Escape') { $('help').classList.add('hidden'); }
  }

  bindLook() {
    const app = this.app, cv = $('view');
    const ptrs = new Map(); let pinch0 = 0, zoom0 = 1;
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y); zoom0 = app.rig.zoom; } });
    cv.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId); if (!p) return;
      if (ptrs.size === 2) {
        p.x = e.clientX; p.y = e.clientY; const [a, b] = [...ptrs.values()]; const dd = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch0 > 0) app.rig.zoom = Math.min(6, Math.max(0.35, zoom0 * pinch0 / dd)); app.dirty = true; return;
      }
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      const s = app.state.mode === 'first' ? 0.18 : 0.3;
      app.rig.yaw = ((app.rig.yaw - dx * s + 540) % 360) - 180;
      app.rig.pitch = Math.max(-80, Math.min(80, app.rig.pitch + (app.state.mode === 'first' ? -dy : dy) * s * 0.8));
      app.dirty = true;
    });
    const up = (e) => { ptrs.delete(e.pointerId); pinch0 = 0; };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', (e) => { e.preventDefault(); app.rig.zoom = Math.min(6, Math.max(0.35, app.rig.zoom * Math.exp(e.deltaY * 0.0012))); app.dirty = true; }, { passive: false });
  }

  bindTimeline() {
    const cv = $('timeline');
    const seekAt = (e) => {
      const r = cv.getBoundingClientRect(); const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const app = this.app; const d = f * app.course.total;
      app.seek(app.course.timeAtDistance(d));
    };
    let drag = false;
    const tip = $('tlTip');
    const hover = (e) => {
      const app = this.app, c = app.course;
      const r = cv.getBoundingClientRect(); const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const d = f * c.total, km = d / 1000, t = c.timeAtDistance(d);
      const stop = c.stops.find(s => Math.abs(s.d - d) < c.total / Math.max(200, r.width) * 4);
      const place = stop ? `Aid station · ${stop.name} · ${Math.round(stop.dur / 60 * 10) / 10} min` : (km >= c.total / 1000 - 0.05 ? `Finish · ${app.finish.name}` : (app.landmarks.placeAt(km) || app.segmentAt(km).name));
      const built = app.builtKm.some(([a, b]) => km >= a - 0.01 && km <= b + 0.01);
      tip.innerHTML = '';
      const l1 = document.createElement('b'); l1.textContent = `km ${km.toFixed(1)} · ${clockStr(t).slice(0, 5)} PDT`;
      const l2 = document.createElement('span'); l2.textContent = place + (built ? '' : ' · not built yet');
      tip.append(l1, l2);
      tip.style.left = `${Math.min(r.width - 90, Math.max(90, e.clientX - r.left))}px`;
      tip.classList.add('show');
    };
    cv.addEventListener('pointerdown', (e) => { drag = true; cv.setPointerCapture(e.pointerId); seekAt(e); });
    cv.addEventListener('pointermove', (e) => { hover(e); if (drag) seekAt(e); });
    cv.addEventListener('pointerleave', () => tip.classList.remove('show'));
    cv.addEventListener('pointerup', (e) => { drag = false; if (e.pointerType !== 'mouse') tip.classList.remove('show'); });
    cv.addEventListener('keydown', (e) => { if (e.key === 'Home') this.app.seek(this.app.tMin); if (e.key === 'End') this.app.seek(this.app.tMax); });
    new ResizeObserver(() => this.drawProfile()).observe(cv);
  }

  drawProfile() {
    const app = this.app, cv = $('timeline'); if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(10, cv.clientWidth * dpr), h = Math.max(10, cv.clientHeight * dpr);
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d'); const c = app.course;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.04)'; g.fillRect(0, 0, w, h);
    let ymax = 0; for (let i = 0; i < c.n; i += 20) ymax = Math.max(ymax, c.Y[i]);
    ymax = Math.max(100, ymax * 1.08);
    const X = (d) => d / c.total * w, Yp = (y) => h - 4 - (y / ymax) * (h - 14);
    const path = () => { g.beginPath(); g.moveTo(0, h); for (let i = 0; i < c.n; i += 10) g.lineTo(X(i * c.ds), Yp(c.Y[i])); g.lineTo(w, h); g.closePath(); };
    // unbuilt part: hatched
    path(); g.fillStyle = 'rgba(185,178,164,0.16)'; g.fill();
    const hatch = document.createElement('canvas'); hatch.width = hatch.height = 8 * dpr; const hg = hatch.getContext('2d');
    hg.strokeStyle = 'rgba(255,255,255,0.10)'; hg.lineWidth = 1 * dpr; hg.beginPath(); hg.moveTo(0, 8 * dpr); hg.lineTo(8 * dpr, 0); hg.stroke();
    g.save(); path(); g.clip(); g.fillStyle = g.createPattern(hatch, 'repeat'); g.fillRect(0, 0, w, h); g.restore();
    // built ranges: solid
    for (const [a, b] of app.builtKm) {
      g.save(); g.beginPath(); g.rect(X(a * 1000), 0, X(b * 1000) - X(a * 1000), h); g.clip();
      path(); const grad = g.createLinearGradient(0, 0, 0, h); grad.addColorStop(0, 'rgba(232,163,61,0.85)'); grad.addColorStop(1, 'rgba(212,87,59,0.35)'); g.fillStyle = grad; g.fill();
      g.restore();
    }
    // segment bands along the top with their numbers
    g.font = `600 ${9 * dpr}px system-ui, sans-serif`; g.textBaseline = 'top';
    app.segments.forEach((sg, i) => {
      const x0 = X(sg.km[0] * 1000), x1 = X(Math.min(c.total, sg.km[1] * 1000));
      g.fillStyle = i % 2 ? 'rgba(236,230,218,0.10)' : 'rgba(236,230,218,0.20)'; g.fillRect(x0, 0, x1 - x0, 3 * dpr);
      g.fillStyle = 'rgba(236,230,218,0.04)'; if (i % 2) g.fillRect(x0, 3 * dpr, x1 - x0, h - 3 * dpr);
      if (x1 - x0 > 14 * dpr) { g.fillStyle = 'rgba(236,230,218,0.55)'; g.fillText(`${i + 1}`, x0 + 3 * dpr, 5 * dpr); }
    });
    // sunrise marker
    { const x = X(c.distanceAt(SUNRISE_T)); g.fillStyle = 'rgba(242,196,109,0.9)'; g.fillRect(x - 0.5 * dpr, 3 * dpr, 1 * dpr, h - 3 * dpr);
      g.beginPath(); g.arc(x, 9 * dpr, 3 * dpr, 0, Math.PI * 2); g.fill(); }
    // aid stations (stops from the data) and the finish
    for (const sp of c.stops) {
      const x = X(sp.d); g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(x - 0.5 * dpr, 3 * dpr, 1.5 * dpr, h - 3 * dpr);
      g.beginPath(); g.moveTo(x - 4 * dpr, 3 * dpr); g.lineTo(x + 4 * dpr, 3 * dpr); g.lineTo(x, 9 * dpr); g.closePath(); g.fill();
    }
    { const x = X(c.total) - 1 * dpr; g.fillStyle = '#ece6da'; for (let k = 0; k < 4; k++) g.fillRect(x - 5 * dpr + (k % 2) * 2.5 * dpr, 3 * dpr + k * 2.5 * dpr, 2.5 * dpr, 2.5 * dpr); }
    // km ticks every 10 km
    g.textBaseline = 'alphabetic';
    g.fillStyle = 'rgba(236,230,218,0.5)'; g.font = `${10 * dpr}px system-ui, sans-serif`;
    for (let k = 10; k < c.total / 1000; k += 10) { const x = X(k * 1000); g.fillRect(x, h - 6 * dpr, 1, 6 * dpr); g.fillText(`${k}`, x + 2 * dpr, h - 2 * dpr); }
    this.profile = { w, h, X };
    this.drawCursor();
  }
  drawCursor() {
    const cv = $('timeline'); if (!this.profile || !this.app.info) return;
    // cursor drawn as a CSS overlay to avoid redrawing the profile every frame
    let cur = document.getElementById('tlCursor');
    if (!cur) { cur = document.createElement('div'); cur.id = 'tlCursor'; Object.assign(cur.style, { position: 'absolute', top: '0', bottom: '0', width: '2px', marginLeft: '-1px', background: '#ece6da', borderRadius: '1px', pointerEvents: 'none', boxShadow: '0 0 6px rgba(0,0,0,0.6)' }); $('timelineWrap').appendChild(cur); }
    cur.style.left = `${this.app.info.d / this.app.course.total * 100}%`;
  }

  sync() {
    const st = this.app.state;
    if (!$('btnPlay')) return;
    $('btnPlay').textContent = st.playing ? '❚❚' : '▶';
    $('btnPlay').setAttribute('aria-label', st.playing ? 'Pause' : 'Play');
    $('speedLabel').textContent = `${st.speed}×`;
    $('btnCam').textContent = st.mode === 'chase' ? 'Chase view' : 'First person';
    $('btnLight').textContent = st.light === 'race' ? 'Race light' : 'Daylight (not race-accurate)';
    $('btnSkip').classList.toggle('on', !!st.skipStops); $('btnSkip').setAttribute('aria-pressed', st.skipStops ? 'true' : 'false');
  }

  hud(i) {
    if (!i || !this.app.state.hud && !this.app.exporter.active) { this.drawCursor(); return; }
    const app = this.app, c = app.course, t = i.t;
    $('hClock').textContent = clockStr(t);
    $('hElapsed').textContent = this.elapsed(t);
    // segment in the top bar
    if (i.seg && i.seg.id !== this._segId) {
      this._segId = i.seg.id; const n = app.segments.indexOf(i.seg) + 1;
      $('segLabel').textContent = `Segment ${n} of ${app.segments.length} · ${i.seg.name} · km ${i.seg.km[0]}–${i.seg.km[1]}`;
    }
    // status: aid-station stop / finish / buffering
    const status = this.status(i);
    $('hStatus').textContent = status; $('hStatus').classList.toggle('hidden', !status);
    $('buffering').classList.toggle('show', !!app.buffering);
    $('hMi').textContent = (i.d / 1609.344).toFixed(2); $('hKm').textContent = `${(i.d / 1000).toFixed(2)} km`;
    $('hFt').textContent = Math.round(i.ry * 3.28084).toLocaleString('en-US'); $('hM').textContent = `${Math.round(i.ry)} m`;
    if (i.vel > 0.3 && !i.finished) { const sMi = 1609.344 / i.vel, sKm = 1000 / i.vel; $('hPace').textContent = `${Math.floor(sMi / 60)}:${pad(sMi % 60)}/mi`; $('hPaceKm').textContent = `${Math.floor(sKm / 60)}:${pad(sKm % 60)}/km`; }
    else { $('hPace').textContent = i.finished ? 'finished' : 'stopped'; $('hPaceKm').textContent = ''; }
    $('hHr').textContent = `${Math.round(c.stream('hr', t))} bpm`;
    const cad = c.stream('cad', t); $('hCad').textContent = cad > 5 ? `${Math.round(cad)} spm` : '–';
    $('hGrade').textContent = `${i.grade >= 0 ? '+' : ''}${i.grade.toFixed(1)}%`;
    const s = i.sky;
    $('hSun').textContent = `${s.sunAlt.toFixed(1)}° · ${s.sunAz.toFixed(0)}°`;
    $('hPhase').textContent = app.state.light === 'day' ? 'fixed 10:30 sun' : twilightPhase(s.sunAlt);
    // heading: true bearing of the view direction
    const m = app.camera.matrixWorld.elements;
    const gb = (Math.atan2(-m[8], m[10]) * 180 / Math.PI + 360) % 360;
    const tb = (gb + 0.32 + 360) % 360;
    $('hHeading').textContent = `${Math.round(tb)}° ${COMPASS[Math.round(tb / 22.5) % 16]}`;
    document.querySelector('#compass .ring').style.transform = `rotate(${-tb}deg)`;
    // place line: where the runner is (segment places, aid station, finish); second line: the mapped trail.
    // The segment name is already in the top bar, so it is only the last fallback (then without a trail line).
    const trail = c.trailName(i.d) || '';
    const place = (i.finished ? app.finish.name : '') || app.landmarks.placeAt(i.d / 1000) || (i.stop ? i.stop.name : '') || trail || i.seg?.name || '';
    $('hPlace').textContent = place;
    $('hTrail').textContent = trail === place ? '' : trail;
    const fps = app.fpsAcc?.fps || 0;
    $('hPerf').textContent = `${fps ? fps.toFixed(0) + ' fps · ' : ''}${app.state.quality} · ${Math.round((app.resScale ?? 1) * 100)}% res`;
    $('hNote').textContent = app.state.light === 'day' ? 'Daylight inspection mode: lighting is not race-accurate' : '';
    $('tLabel').textContent = `${$('hClock').textContent} PDT · km ${(i.d / 1000).toFixed(2)}`;
    this.drawCursor();
  }
  /** "Aid station · Muir Beach · stopped 1:24" / "Finish · Marinwood · 10:58:51" / '' */
  status(i) {
    if (i.finished) return `Finish · ${this.app.finish.name} · ${this.elapsed(this.app.course.duration)}`;
    if (i.stop) { const e = Math.max(0, i.t - i.stop.t0); return `Aid station · ${i.stop.name} · stopped ${Math.floor(e / 60)}:${pad(e % 60)}`; }
    return '';
  }
}
