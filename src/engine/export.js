// Offline, frame-exact video export (WebCodecs) with MP4/H.264 or WebM/VP9/AV1, a
// real-time MediaRecorder fallback, and saving through the host's downloads capability.
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import { twilightPhase } from '../astro.js';

const $ = (id) => document.getElementById(id);

async function pickCodec(w, h, fps) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  const br = Math.round(w * h * fps * 0.12);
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
    this._capability();
    const [a, b] = [app.builtKm[0][0], app.builtKm[app.builtKm.length - 1][1]];
    if (!this._init) {
      this._init = true;
      $('exFrom').value = a; $('exTo').value = b;
      $('exCam').value = app.state.mode; $('exLight').value = app.state.light;
      const info = () => this._info();
      for (const id of ['exFrom', 'exTo', 'exSpeed', 'exFps', 'exRes']) $(id).addEventListener('input', info);
      $('btnExStart').onclick = () => this.startFromPanel();
      $('btnExCancel').onclick = () => { this.cancel = true; };
      $('btnExSave').onclick = () => this.save();
      $('btnExClose').onclick = () => { if (!this.active) p.classList.add('hidden'); };
      $('btnRec').onclick = () => this.toggleLive();
    }
    this._info();
  }
  _opts() {
    const app = this.app;
    const lo = app.builtKm[0][0], hi = app.builtKm[app.builtKm.length - 1][1];
    const f = Math.max(lo, Math.min(hi, parseFloat($('exFrom').value) || lo));
    const t = Math.max(f, Math.min(hi, parseFloat($('exTo').value) || hi));
    const [w, h] = $('exRes').value.split('x').map(Number);
    return { fromKm: f, toKm: t, speed: +$('exSpeed').value, w, h, fps: +$('exFps').value, cam: $('exCam').value, light: $('exLight').value, hud: $('exHud').checked };
  }
  _info() {
    const o = this._opts(), c = this.app.course;
    const t0 = c.timeAtDistance(o.fromKm * 1000), t1 = c.timeAtDistance(o.toKm * 1000);
    const secs = (t1 - t0) / o.speed;
    $('exInfo').textContent = `${((t1 - t0) / 60).toFixed(1)} min of race time → ${secs.toFixed(1)} s of video, ${Math.ceil(secs * o.fps)} frames at ${o.w}×${o.h}.`;
  }
  async startFromPanel() {
    if (this.active) return;
    const o = this._opts();
    $('btnExStart').disabled = true; $('btnExCancel').disabled = false; $('btnExSave').disabled = true; $('exMsg').textContent = '';
    try {
      const r = await this.run({ ...o, onProgress: (f, msg) => { $('exBar').style.width = `${Math.round(f * 100)}%`; if (msg) $('exMsg').textContent = msg; } });
      if (r) { $('btnExSave').disabled = false; $('exMsg').textContent = `Rendered ${r.frames} frames (${(r.blob.size / 1048576).toFixed(1)} MB, ${r.codec}). Click “Save file”.`; }
    } catch (e) { $('exMsg').textContent = 'Export failed: ' + (e && e.message || e); console.error(e); }
    $('btnExStart').disabled = false; $('btnExCancel').disabled = true;
  }

  /** Render frames offline. Returns {blob, filename, frames, codec} or null if cancelled. */
  async run(o) {
    const app = this.app, c = app.course;
    const fps = o.fps || 30, speed = o.speed || 60, W = o.w || 1280, H = o.h || 720;
    const t0 = o.t0 ?? c.timeAtDistance((o.fromKm ?? app.builtKm[0][0]) * 1000);
    const t1 = o.t1 ?? c.timeAtDistance((o.toKm ?? app.builtKm[app.builtKm.length - 1][1]) * 1000);
    const nFrames = Math.max(1, Math.floor((t1 - t0) / speed * fps));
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
      for (let k = 0; k < 4000; k++) {
        app.updateScene(t);
        if (app.terrain.settled(app.focusPoints(t)) && app.features.settled()) return;
        await new Promise(r => setTimeout(r, 15));
      }
    };
    let result = null;
    try {
      if (pick) {
        const isMp4 = pick.container === 'mp4';
        const target = isMp4 ? new Mp4Target() : new WebmTarget();
        const muxer = isMp4
          ? new Mp4Muxer({ target, video: { codec: 'avc', width: W, height: H, frameRate: fps }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' })
          : new WebmMuxer({ target, video: { codec: pick.mux, width: W, height: H, frameRate: fps }, firstTimestampBehavior: 'offset' });
        let encErr = null;
        const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { encErr = e; } });
        enc.configure(pick.cfg);
        for (let i = 0; i < nFrames; i++) {
          if (this.cancel) break;
          if (encErr) throw encErr;
          const t = t0 + i * speed / fps;
          app.state.t = t;
          await settle(t);
          app.updateScene(t, { noStream: true });
          app.post.render(app.scene, app.camera, t, null);
          if (o.hud) app.ui.hud(app.info);
          const frame = new VideoFrame(src(), { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
          enc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
          frame.close();
          while (enc.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 2));
          if (i % 3 === 0) { prog((i + 1) / nFrames, `Rendering frame ${i + 1} / ${nFrames}`); await new Promise(r => setTimeout(r, 0)); }
        }
        if (!this.cancel) {
          await enc.flush(); enc.close(); muxer.finalize();
          const ext = isMp4 ? 'mp4' : 'webm';
          this.blob = new Blob([target.buffer], { type: isMp4 ? 'video/mp4' : 'video/webm' });
          const kmA = o.fromKm ?? c.distanceAt(t0) / 1000, kmB = o.toKm ?? c.distanceAt(t1) / 1000;
          this.filename = `big-alta-100k-km${kmA.toFixed(1)}-${kmB.toFixed(1)}-${o.cam || 'chase'}-${speed}x.${ext}`;
          result = { blob: this.blob, filename: this.filename, frames: nFrames, codec: pick.codec, container: pick.container };
        } else { try { enc.close(); } catch (e) { /* closed */ } }
      } else {
        result = await this._realtime(o, t0, t1, nFrames, fps, speed, src, settle, prog);
      }
    } finally {
      app.state.t = saved.t; app.state.speed = saved.speed; app.setCamera(saved.mode); app.setLightMode(saved.light); app.rig.yaw = saved.yaw; app.rig.pitch = saved.pitch;
      this.active = false; app.resize(); app.ui.sync();
      prog(1, this.cancel ? 'Cancelled' : null);
    }
    return result;
  }

  // Fallback when WebCodecs is unavailable: step frames at the real frame rate and capture with MediaRecorder.
  async _realtime(o, t0, t1, nFrames, fps, speed, src, settle, prog) {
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
      const t = t0 + i * speed / fps; app.state.t = t;
      await settle(t);
      const due = performance.now() + 1000 / fps;
      app.updateScene(t, { noStream: true }); app.post.render(app.scene, app.camera, t, null);
      prog((i + 1) / nFrames, `Recording (real time) ${i + 1} / ${nFrames}`);
      await new Promise(r => setTimeout(r, Math.max(0, due - performance.now())));
    }
    rec.stop(); await done;
    const type = rec.mimeType || 'video/webm';
    this.blob = new Blob(parts, { type });
    this.filename = `big-alta-100k-realtime.${type.includes('mp4') ? 'mp4' : 'webm'}`;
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
    g.fillText(this.app.landmarks.placeAt(i.d / 1000) || '', bx + 14 * s, by + 50 * s);
    g.font = `400 ${13 * s}px system-ui, sans-serif`; g.fillStyle = '#d8d1c4';
    g.fillText(`${(i.d / 1609.344).toFixed(2)} mi · ${Math.round(i.ry * 3.28084)} ft · ${Math.round(this.app.course.stream('hr', i.t))} bpm`, bx + 14 * s, by + 72 * s);
    g.fillText(`Sun ${i.sky.sunAlt.toFixed(1)}° · ${this.app.state.light === 'day' ? 'daylight preview' : twilightPhase(i.sky.sunAlt)}`, bx + 14 * s, by + 90 * s);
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
