// Offline, frame-exact video export (WebCodecs) with MP4/H.264 or WebM/VP9/AV1, a
// real-time MediaRecorder fallback, and saving through the host's downloads capability.
import { Muxer as Mp4Muxer, StreamTarget as Mp4Stream } from 'mp4-muxer';
import { Muxer as WebmMuxer, StreamTarget as WebmStream } from 'webm-muxer';
import { twilightPhase } from '../astro.js';

const $ = (id) => document.getElementById(id);
const pad2 = (n) => String(Math.floor(n)).padStart(2, '0');
export const bitrateFor = (w, h, fps) => Math.round(w * h * fps * 0.12); // ~3.3 Mbit/s at 720p30
const MAX_BYTES = 4 * 1024 ** 3; // refuse estimates above 4 GiB: browsers cannot hand over larger files reliably
const fmtDur = (s) => s >= 3600 ? `${Math.floor(s / 3600)} h ${pad2(s / 60 % 60)} min` : (s >= 60 ? `${Math.floor(s / 60)} min ${pad2(s % 60)} s` : `${s.toFixed(1)} s`);
const fmtBytes = (b) => b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${Math.max(0.1, b / 1048576).toFixed(b < 1048576 * 10 ? 1 : 0)} MB`;
const clockOf = (t) => { const c = 6 * 3600 + t; return `${pad2(c / 3600 % 24)}:${pad2(c / 60 % 60)}`; };
const slug = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Muxer output sink: the file is kept as 16 MiB pages; finished pages become Blobs right away (the browser
 *  can page Blob storage to disk), so a 22-minute export never sits in one giant ArrayBuffer. Writes that
 *  land in an already-sealed page (container headers patched at finalize) are kept as patches. */
export class PagedSink {
  constructor(page = 16 * 1048576) { this.P = page; this.pages = []; this.patches = []; this.size = 0; this.sealed = 0; }
  write(data, pos) {
    let off = 0;
    while (off < data.length) {
      const at = pos + off, pi = Math.floor(at / this.P), po = at - pi * this.P, n = Math.min(data.length - off, this.P - po);
      const pg = this.pages[pi];
      if (pg instanceof Blob) this.patches.push({ pi, po, data: data.slice(off, off + n) });
      else { if (!pg) this.pages[pi] = new Uint8Array(this.P); this.pages[pi].set(data.subarray(off, off + n), po); }
      off += n;
    }
    this.size = Math.max(this.size, pos + data.length);
    // seal every page wholly behind the write head except the first (headers are patched there)
    const head = Math.floor((pos + data.length) / this.P);
    for (let i = Math.max(1, this.sealed); i < head; i++) if (this.pages[i] && !(this.pages[i] instanceof Blob)) { this.pages[i] = new Blob([this.pages[i]]); this.sealed = i + 1; }
  }
  blob(type) {
    const parts = [];
    const nP = Math.ceil(this.size / this.P);
    for (let i = 0; i < nP; i++) {
      const len = Math.min(this.P, this.size - i * this.P);
      let pg = this.pages[i] || new Uint8Array(len);
      const pt = this.patches.filter(p => p.pi === i);
      if (pg instanceof Blob) {
        if (!pt.length) { parts.push(pg.slice(0, len)); continue; }
        let cur = 0; const sub = [];
        for (const p of pt.sort((a, b) => a.po - b.po)) { sub.push(pg.slice(cur, p.po), p.data); cur = p.po + p.data.length; }
        sub.push(pg.slice(cur, len)); parts.push(new Blob(sub));
      } else parts.push(pg.subarray(0, len));
    }
    this.pages = []; this.patches = [];
    return new Blob(parts, { type });
  }
}

async function pickCodec(w, h, fps) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  const br = bitrateFor(w, h, fps);
  const cands = [
    { codec: 'avc1.640033', container: 'mp4', mux: 'avc' }, { codec: 'avc1.4d0033', container: 'mp4', mux: 'avc' }, { codec: 'avc1.42e033', container: 'mp4', mux: 'avc' },
    { codec: 'vp09.00.41.08', container: 'webm', mux: 'V_VP9' }, { codec: 'vp09.00.40.08', container: 'webm', mux: 'V_VP9' },
    { codec: 'av01.0.08M.08', container: 'webm', mux: 'V_AV1' }, { codec: 'vp8', container: 'webm', mux: 'V_VP8' },
  ];
  for (const c of cands) {
    const cfg = { codec: c.codec, width: w, height: h, bitrate: br, framerate: fps, latencyMode: 'quality' };
    if (c.mux === 'avc') cfg.avc = { format: 'avc' };
    try { const s = await VideoEncoder.isConfigSupported(cfg); if (s.supported) return { ...c, cfg: s.config || cfg }; } catch (e) { /* next */ }
  }
  return null;
}

export class Exporter {
  constructor(app) {
    this.app = app; this.active = false; this.cancel = false; this.blob = null; this.filename = null;
    this.dlPromise = null; this.dl = undefined;
    this.msPerFrame = null; // measured by the last export on this machine
    this._capability(); // resolve the host's downloads capability at boot, never awaited by the UI
  }
  _capability() {
    if (this.dlPromise) return this.dlPromise;
    const c = window.claude;
    if (!c || !c.use) { this.dl = null; this.dlPromise = Promise.resolve(null); return this.dlPromise; }
    this.dlPromise = Promise.resolve().then(() => c.use('downloads')).then(d => (this.dl = d || null), () => (this.dl = null));
    return this.dlPromise;
  }
  openPanel() {
    const app = this.app, p = $('exportPanel');
    p.classList.remove('hidden');
    if (!this._init) {
      this._init = true;
      const info = () => this._info();
      for (const id of ['exFrom', 'exTo', 'exSpeed', 'exFps', 'exRes', 'exSkip']) $(id).addEventListener('input', info);
      $('exPreset').addEventListener('input', () => this._preset());
      $('btnExStart').onclick = () => this.startFromPanel();
      $('btnExCancel').onclick = () => { this.cancel = true; };
      $('btnExSave').onclick = () => this.save();
      $('btnExClose').onclick = () => { if (!this.active) p.classList.add('hidden'); };
      $('btnRec').onclick = () => this.toggleLive();
    }
    if (!this.active) {
      // defaults follow the live view: current segment, playback speed, camera, light, skip-stops
      const sp = String(app.state.speed), sel = $('exSpeed');
      if (![...sel.options].some(o => o.value === sp)) { const o = document.createElement('option'); o.value = sp; o.textContent = `${sp}×`; sel.appendChild(o); }
      sel.value = sp;
      $('exCam').value = app.state.mode; $('exLight').value = app.state.light; $('exSkip').checked = !!app.state.skipStops;
      $('exPreset').value = 'segment';
      this._preset();
    }
  }
  _built() { const B = this.app.builtKm; return [B[0][0], B[B.length - 1][1]]; }
  _preset() {
    const app = this.app, pr = $('exPreset').value, [lo, hi] = this._built();
    const isTime = pr === 'time';
    $('exFromU').textContent = $('exToU').textContent = isTime ? 'PDT' : 'km';
    for (const id of ['exFrom', 'exTo']) { $(id).readOnly = pr === 'segment' || pr === 'course'; $(id).inputMode = isTime ? 'text' : 'decimal'; }
    let a = lo, b = hi;
    if (pr === 'segment') { const sg = app.segmentAt(app.course.distanceAt(app.state.t) / 1000); a = Math.max(lo, sg.km[0]); b = Math.min(hi, sg.km[1]); }
    if (isTime) { $('exFrom').value = clockOf(app.course.timeAtDistance(a * 1000)); $('exTo').value = clockOf(app.course.timeAtDistance(b * 1000)); }
    else if (pr !== 'km' || !this._kmSet) { $('exFrom').value = +a.toFixed(2); $('exTo').value = +b.toFixed(2); if (pr === 'km') this._kmSet = true; }
    this._info();
  }
  /** race-time range from the panel, clamped to the built range */
  _range() {
    const c = this.app.course, pr = $('exPreset').value, [lo, hi] = this._built();
    const tLo = c.timeAtDistance(lo * 1000), tHi = c.timeAtDistance(hi * 1000);
    const parseClock = (v) => { const m = String(v).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/); return m ? (+m[1] * 3600 + +m[2] * 60 + +(m[3] || 0)) - 6 * 3600 : NaN; };
    let t0, t1;
    if (pr === 'time') { t0 = parseClock($('exFrom').value); t1 = parseClock($('exTo').value); if (!isFinite(t0)) t0 = tLo; if (!isFinite(t1)) t1 = tHi; }
    else { const a = parseFloat($('exFrom').value), b = parseFloat($('exTo').value); t0 = c.timeAtDistance((isFinite(a) ? a : lo) * 1000); t1 = c.timeAtDistance((isFinite(b) ? b : hi) * 1000); }
    t0 = Math.max(tLo, Math.min(tHi, t0)); t1 = Math.max(t0, Math.min(tHi, t1));
    return { t0, t1, preset: pr };
  }
  _opts() {
    const [w, h] = $('exRes').value.split('x').map(Number);
    const r = this._range();
    const sg = r.preset === 'segment' ? this.app.segmentAt(this.app.course.distanceAt((r.t0 + r.t1) / 2) / 1000) : null;
    return { t0: r.t0, t1: r.t1, segment: sg && sg.id, segName: sg && sg.name, speed: +$('exSpeed').value, w, h, fps: +$('exFps').value, cam: $('exCam').value, light: $('exLight').value, hud: $('exHud').checked, skipStops: $('exSkip').checked };
  }
  /** frames, duration, size and render-time estimate for options o */
  estimate(o) {
    const c = this.app.course, fps = o.fps || 30, speed = o.speed || 5;
    const race = o.skipStops ? c.movingSeconds(o.t0, o.t1) : o.t1 - o.t0;
    const secs = race / speed, frames = Math.max(1, Math.floor(secs * fps));
    const bytes = bitrateFor(o.w || 1280, o.h || 720, fps) / 8 * secs * 1.02;
    // render cost: measured on the last export, else from the live frame rate scaled by pixels
    const live = this.app.fpsAcc?.fps || 20, px = (o.w || 1280) * (o.h || 720), livePx = Math.max(1, (this.app.post?.w || 1280) * (this.app.post?.h || 720));
    const ms = this.msPerFrame ?? (1000 / Math.max(1, live)) * Math.max(1, px / livePx) * 1.3;
    return { race, secs, frames, bytes, renderS: frames * ms / 1000 };
  }
  _info() {
    const o = this._opts(), e = this.estimate(o), c = this.app.course;
    const kmA = c.distanceAt(o.t0) / 1000, kmB = c.distanceAt(o.t1) / 1000;
    $('exInfo').textContent = `km ${kmA.toFixed(1)}–${kmB.toFixed(1)}, ${clockOf(o.t0)}–${clockOf(o.t1)} PDT: ${fmtDur(e.race)} of race time${o.skipStops ? ' (stops skipped)' : ''} → ${fmtDur(e.secs)} of video, ${e.frames.toLocaleString('en-US')} frames at ${o.w}×${o.h}, about ${fmtBytes(e.bytes)}. Rendering takes roughly ${fmtDur(e.renderS)} on this device.`;
    const warn = e.bytes > MAX_BYTES ? `Too large to export in one file (over ${fmtBytes(MAX_BYTES)}). Choose a shorter range, a higher speed or 720p.`
      : (e.bytes > 1024 ** 3 || e.renderS > 3600 ? 'This is a long export. Keep this tab open and visible while it renders; you can cancel at any time.' : '');
    $('exWarn').textContent = warn;
    $('btnExStart').disabled = this.active || e.bytes > MAX_BYTES;
  }
  async startFromPanel() {
    if (this.active) return;
    const o = this._opts();
    $('btnExStart').disabled = true; $('btnExCancel').disabled = false; $('btnExSave').disabled = true; $('exMsg').textContent = '';
    try {
      const r = await this.run({ ...o, onProgress: (f, msg) => { $('exBar').style.width = `${Math.round(f * 100)}%`; if (msg) $('exMsg').textContent = msg; } });
      if (r) { $('btnExSave').disabled = false; $('exMsg').textContent = `Rendered ${r.frames.toLocaleString('en-US')} frames (${fmtBytes(r.blob.size)}, ${r.codec}). Click “Save file”.`; }
    } catch (e) { $('exMsg').textContent = 'Export failed: ' + (e && e.message || e); console.error(e); }
    $('btnExCancel').disabled = true; this._info();
  }
  filenameFor(o, t0, t1, ext) {
    const c = this.app.course, kmA = c.distanceAt(t0) / 1000, kmB = c.distanceAt(t1) / 1000;
    const where = o.segment ? `${o.segment}-${slug(o.segName || '')}` : `km${kmA.toFixed(1)}-${kmB.toFixed(1)}`;
    return `big-alta-100k_${where}_${o.cam || 'chase'}_${o.speed}x_${o.h || 720}p${o.light === 'day' ? '_daylight' : ''}${o.skipStops ? '_nostops' : ''}.${ext}`;
  }

  /** Render frames offline. Frame i shows race time t0 + i * speed / fps (stops skipped if asked): a pure
   *  function of t, independent of what was rendered before. Returns {blob, filename, frames, codec} or null if cancelled. */
  async run(o) {
    const app = this.app, c = app.course;
    const fps = o.fps || 30, speed = o.speed || 5, W = o.w || 1280, H = o.h || 720;
    const [lo, hi] = this._built();
    const t0 = o.t0 ?? c.timeAtDistance((o.fromKm ?? lo) * 1000);
    const t1 = o.t1 ?? c.timeAtDistance((o.toKm ?? hi) * 1000);
    const race = o.skipStops ? c.movingSeconds(t0, t1) : t1 - t0;
    const nFrames = Math.max(1, Math.floor(race / speed * fps));
    const tOf = (i) => o.skipStops ? c.skipTime(t0, i * speed / fps) : t0 + i * speed / fps;
    const est = this.estimate({ ...o, t0, t1, fps, speed, w: W, h: H });
    if (est.bytes > MAX_BYTES) throw new Error(`the estimated file size (${fmtBytes(est.bytes)}) is over the ${fmtBytes(MAX_BYTES)} limit`);
    const prog = o.onProgress || (() => {});
    let pick = o.forceRealtime ? null : await pickCodec(W, H, fps);
    const saved = { t: app.state.t, playing: app.state.playing, mode: app.state.mode, light: app.state.light, speed: app.state.speed, yaw: app.rig.yaw, pitch: app.rig.pitch };
    this.active = true; this.cancel = false; this.blob = null;
    app.state.playing = false;
    app.setCamera(o.cam || app.state.mode); app.setLightMode(o.light || app.state.light); app.state.speed = speed;
    app.rig.yaw = o.yaw || 0; app.rig.pitch = o.pitch || 0;
    const canvas = app.renderer.domElement;
    const cssW = canvas.style.width, cssH = canvas.style.height;
    app.setRenderSize(W, H);
    canvas.style.width = cssW; canvas.style.height = cssH;
    let comp = null, cctx = null;
    if (o.hud) { comp = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H }); cctx = comp.getContext('2d'); }
    const src = () => { if (!comp) return canvas; cctx.drawImage(canvas, 0, 0, W, H); this.drawHud(cctx, W, H); return comp; };
    const settle = async (t) => {
      await app.cityReady;
      for (let k = 0; k < 4000; k++) {
        app.updateScene(t);
        if (app.terrain.settled(app.focusPoints(t)) && app.features.settled()) return;
        await new Promise(r => setTimeout(r, 15));
      }
    };
    let result = null;
    const wall0 = performance.now();
    try {
      if (pick) {
        const isMp4 = pick.container === 'mp4';
        const sink = new PagedSink();
        const onData = (data, pos) => sink.write(data, pos);
        const target = isMp4 ? new Mp4Stream({ onData, chunked: true }) : new WebmStream({ onData, chunked: true });
        const muxer = isMp4
          ? new Mp4Muxer({ target, video: { codec: 'avc', width: W, height: H, frameRate: fps }, fastStart: false, firstTimestampBehavior: 'offset' })
          : new WebmMuxer({ target, video: { codec: pick.mux, width: W, height: H, frameRate: fps }, firstTimestampBehavior: 'offset' });
        let encErr = null;
        const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { encErr = e; } });
        enc.configure(pick.cfg);
        for (let i = 0; i < nFrames; i++) {
          if (this.cancel) break;
          if (encErr) throw encErr;
          const t = tOf(i);
          app.state.t = t;
          await settle(t);
          app.updateScene(t, { noStream: true });
          app.post.render(app.scene, app.camera, t, null);
          if (o.hud) app.ui.hud(app.info);
          const frame = new VideoFrame(src(), { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
          enc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
          frame.close();
          while (enc.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 2));
          if (i % 3 === 0 || i === nFrames - 1) {
            const el = (performance.now() - wall0) / 1000, eta = el / (i + 1) * (nFrames - i - 1);
            prog((i + 1) / nFrames, `Rendering frame ${(i + 1).toLocaleString('en-US')} / ${nFrames.toLocaleString('en-US')} · ${fmtBytes(sink.size)} · about ${fmtDur(eta)} left`);
            await new Promise(r => setTimeout(r, 0));
          }
        }
        if (!this.cancel) {
          await enc.flush(); enc.close(); muxer.finalize();
          const ext = isMp4 ? 'mp4' : 'webm';
          this.blob = sink.blob(isMp4 ? 'video/mp4' : 'video/webm');
          this.filename = this.filenameFor({ ...o, speed }, t0, t1, ext);
          this.msPerFrame = (performance.now() - wall0) / nFrames;
          result = { blob: this.blob, filename: this.filename, frames: nFrames, codec: pick.codec, container: pick.container, t0, t1, msPerFrame: this.msPerFrame };
        } else { try { enc.close(); } catch (e) { /* closed */ } }
      } else {
        result = await this._realtime(o, t0, t1, nFrames, fps, speed, src, settle, prog, tOf);
      }
    } finally {
      app.state.t = saved.t; app.state.speed = saved.speed; app.setCamera(saved.mode); app.setLightMode(saved.light); app.rig.yaw = saved.yaw; app.rig.pitch = saved.pitch;
      this.active = false; app.resize(); app.ui.sync();
      prog(this.cancel ? 0 : 1, this.cancel ? 'Cancelled' : null);
    }
    return result;
  }

  // Fallback when WebCodecs is unavailable: step frames at the real frame rate and capture with MediaRecorder.
  async _realtime(o, t0, t1, nFrames, fps, speed, src, settle, prog, tOf) {
    const app = this.app;
    const canvas = app.renderer.domElement;
    if (!canvas.captureStream || typeof MediaRecorder === 'undefined') throw new Error('This browser supports neither WebCodecs nor MediaRecorder');
    const stream = canvas.captureStream(fps);
    const mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm'].find(m => MediaRecorder.isTypeSupported?.(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : undefined);
    const parts = []; rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const done = new Promise(r => (rec.onstop = r));
    rec.start(250);
    for (let i = 0; i < nFrames && !this.cancel; i++) {
      const t = tOf(i); app.state.t = t;
      await settle(t);
      const due = performance.now() + 1000 / fps;
      app.updateScene(t, { noStream: true }); app.post.render(app.scene, app.camera, t, null);
      prog((i + 1) / nFrames, `Recording (real time) ${i + 1} / ${nFrames}`);
      await new Promise(r => setTimeout(r, Math.max(0, due - performance.now())));
    }
    rec.stop(); await done;
    const type = rec.mimeType || 'video/webm';
    this.blob = new Blob(parts, { type });
    this.filename = this.filenameFor({ ...o, speed }, t0, t1, type.includes('mp4') ? 'mp4' : 'webm');
    return { blob: this.blob, filename: this.filename, frames: nFrames, codec: type, container: type.includes('mp4') ? 'mp4' : 'webm' };
  }

  drawHud(g, W, H) {
    const i = this.app.info; if (!i) return;
    const s = H / 720;
    const pad = (n) => String(Math.floor(n)).padStart(2, '0');
    const clock = 6 * 3600 + i.t;
    g.save();
    g.fillStyle = 'rgba(16,18,22,0.55)';
    const bx = 18 * s, by = 18 * s, bw = 250 * s, bh = 112 * s;
    g.beginPath(); g.roundRect ? g.roundRect(bx, by, bw, bh, 10 * s) : g.rect(bx, by, bw, bh); g.fill();
    g.fillStyle = '#ece6da'; g.font = `600 ${28 * s}px system-ui, sans-serif`; g.textBaseline = 'top';
    g.fillText(`${pad(clock / 3600)}:${pad(clock / 60 % 60)}:${pad(clock % 60)}`, bx + 14 * s, by + 12 * s);
    g.font = `500 ${12 * s}px system-ui, sans-serif`; g.fillStyle = '#b9b2a4';
    g.fillText('PDT · 21 March 2026', bx + 150 * s, by + 24 * s);
    g.font = `600 ${15 * s}px system-ui, sans-serif`; g.fillStyle = '#ece6da';
    g.fillText(this.app.landmarks.placeAt(i.d / 1000) || (i.stop ? i.stop.name : '') || i.seg?.name || '', bx + 14 * s, by + 50 * s);
    g.font = `400 ${13 * s}px system-ui, sans-serif`; g.fillStyle = '#d8d1c4';
    g.fillText(`${(i.d / 1609.344).toFixed(2)} mi · ${Math.round(i.ry * 3.28084)} ft · ${Math.round(this.app.course.stream('hr', i.t))} bpm`, bx + 14 * s, by + 72 * s);
    g.fillText(`Sun ${i.sky.sunAlt.toFixed(1)}° · ${this.app.state.light === 'day' ? 'daylight preview' : twilightPhase(i.sky.sunAlt)}`, bx + 14 * s, by + 90 * s);
    const status = this.app.ui.status(i);
    if (status) {
      g.font = `600 ${13 * s}px system-ui, sans-serif`; const tw = g.measureText(status).width;
      g.fillStyle = '#e8a33d'; g.beginPath(); g.roundRect ? g.roundRect(bx, by + bh + 8 * s, tw + 20 * s, 24 * s, 6 * s) : g.rect(bx, by + bh + 8 * s, tw + 20 * s, 24 * s); g.fill();
      g.fillStyle = '#111'; g.fillText(status, bx + 10 * s, by + bh + 13 * s);
    }
    g.restore();
  }

  async save() {
    if (!this.blob) return;
    const msg = (m) => { $('exMsg').textContent = m; };
    const hosted = !!(window.claude && window.claude.use);
    if (hosted) {
      if (this.dl === undefined) msg('Preparing download…');
      const dl = this.dl !== undefined ? this.dl : await Promise.race([this._capability(), new Promise(r => setTimeout(() => r(undefined), 8000))]);
      if (dl) {
        try { await dl.save({ filename: this.filename, data: this.blob }); msg(`Saved ${this.filename}`); return; }
        catch (e) {
          const code = e && e.code;
          const text = { declined: 'Download declined. The video is kept; click “Save file” to try again.', rate_limited: 'Too many downloads just now. Wait a moment and try again.', too_large: 'This video is too large to download here. Try a lower resolution, a higher speed or a shorter range.', unavailable: 'Downloads are not available here right now. The video is kept; try again.' }[code];
          msg(text || `Download failed (${code || e}). The video is kept; try again.`); return;
        }
      }
      if (dl === undefined) { msg('Still waiting for the download service; click “Save file” again in a moment.'); return; }
    }
    // standalone: plain blob link
    const a = document.createElement('a');
    a.href = URL.createObjectURL(this.blob); a.download = this.filename; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    msg(`Saved ${this.filename}`);
  }

  // live "record what I'm watching" via MediaRecorder
  toggleLive() {
    const canvas = this.app.renderer.domElement;
    if (this.live) { this.live.stop(); return; }
    if (!canvas.captureStream || typeof MediaRecorder === 'undefined') { $('exMsg').textContent = 'Live recording is not supported in this browser.'; return; }
    const mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm'].find(m => MediaRecorder.isTypeSupported?.(m)) || '';
    const rec = new MediaRecorder(canvas.captureStream(30), mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : undefined);
    const parts = []; rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    rec.onstop = () => {
      const type = rec.mimeType || 'video/webm';
      this.blob = new Blob(parts, { type }); this.filename = `big-alta-100k-live.${type.includes('mp4') ? 'mp4' : 'webm'}`;
      this.live = null; $('btnRec').textContent = 'Record live'; $('btnExSave').disabled = false;
      $('exMsg').textContent = `Live recording ready (${(this.blob.size / 1048576).toFixed(1)} MB). Click “Save file”.`;
    };
    rec.start(500); this.live = rec; $('btnRec').textContent = 'Stop recording';
    $('exMsg').textContent = 'Recording the live view… close this panel and play; reopen Export to stop.';
  }
}
