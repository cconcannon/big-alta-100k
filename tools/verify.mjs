// Standing checks: sun table, served file types, load + 30 s playback (console errors, external
// requests), street-light decode, then sampled over a stretch of the course in both cameras: runner on
// the ground, camera clearance, near block under the runner, streaming loads/unloads, draw-call and
// triangle budgets. Optional: a fast 480x memory sweep and an offline export checked with ffprobe.
//
// usage: node tools/verify.mjs [--km A B] [--step S] [--params "unlock=1"] [--skip-export] [--skip-playback]
//                              [--sweep] [--export-seconds 20] [--out verification/verify.json]
//   --km A B     sample km A..B (default: the built range); --step S km between samples (default 0.5)
//   --sweep      play the whole sampled range at 480x three times and compare renderer.info.memory
//   export       default: 20 s of 1280x720 30 fps chase video at 30x across a near-block boundary
import { chromium } from './pw.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { serve } from './serve.mjs';
// per-frame triangle budget at the app's one render setting (highest measured on the course: 1.55 M at km 50)
const TRI_BUDGET = 1.7e6;
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const has = (k) => args.includes('--' + k);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 || args[i + 1] === undefined || args[i + 1].startsWith('--') ? d : args[i + 1]; };
const kmArg = (() => { const i = args.indexOf('--km'); return i < 0 ? null : [+args[i + 1], +args[i + 2]]; })();
const step = +opt('step', 0.5);
const params = opt('params', '');
const outFile = path.join(root, opt('out', kmArg ? `verification/tmp/verify_km${kmArg[0]}-${kmArg[1]}.json` : 'verification/verify.json'));
const out = { started: new Date().toISOString(), args };
const ok = (name, pass, detail) => { out[name] = { pass, ...detail }; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`, JSON.stringify(detail)); };

// 1. sun table
try { const s = execSync('node tools/test_astro.mjs', { cwd: root }).toString(); ok('sun_table', !/FAIL/.test(s), { output: s.trim().split('\n').slice(-3) }); }
catch (e) { ok('sun_table', false, { error: String(e.stdout || e) }); }

// 2. dist contains only file types the artifact host serves
{
  const SERVED = new Set(['html','htm','css','js','mjs','cjs','json','geojson','map','md','txt','csv','xml','webmanifest','wasm','png','jpg','jpeg','webp','avif','gif','svg','ico','ttf','otf','woff','woff2','mp3','mp4','ogg','wav','webm','pdf']);
  const hist = {}, bad = []; let files = 0, bytes = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { files++; bytes += fs.statSync(p).size; const x = e.name.split('.').pop().toLowerCase(); hist[x] = (hist[x] || 0) + 1; if (!SERVED.has(x)) bad.push(path.relative(root, p)); } } };
  walk(path.join(root, 'dist'));
  ok('dist_file_types', bad.length === 0, { files, MiB: +(bytes / 1048576).toFixed(1), extensions: hist, unservable: bad.slice(0, 10) });
}
const srv = await serve(0);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const BASE = `http://localhost:${srv.address().port}/`;
const Q = (extra) => [params, extra].filter(Boolean).join('&');
const watch = (page) => {
  const errors = [], external = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('request', r => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('blob:') && !u.startsWith('data:')) external.push(u); });
  return { errors, external };
};
const open = async (ctx, query) => {
  const page = await ctx.newPage(); const w = watch(page);
  const t0 = Date.now();
  await page.goto(BASE + 'index.html' + (query ? '?' + query : ''));
  await page.waitForFunction(() => window.BA && window.BA.app, null, { timeout: 120000 });
  await page.evaluate(() => window.BA.ready);
  return { page, w, readyMs: Date.now() - t0 };
};

// 3. normal load (autoplay at the default speed) + 30 s playback, started at km A
if (!has('skip-playback')) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, w, readyMs } = await open(ctx, Q(kmArg ? `km=${kmArg[0]}` : ''));
  const s0 = await page.evaluate(() => window.BA.getState());
  await page.waitForTimeout(30000);
  const s1 = await page.evaluate(() => window.BA.getState());
  ok('load_and_playback', w.errors.length === 0 && w.external.length === 0 && s1.t > s0.t, { readyMs, startKm: +(s0.distance / 1000).toFixed(2), raceSecondsPlayed: +(s1.t - s0.t).toFixed(1), playing: s1.playing, speed: s1.speed, fpsHeadless: s1.fps && +s1.fps.toFixed(1), consoleErrors: w.errors.slice(0, 5), externalRequests: w.external.slice(0, 5) });
  await ctx.close();
}

// 4. sampled checks, sweep, export
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
  const { page, w } = await open(ctx, Q('test=1'));
  const meta = await page.evaluate(() => ({ builtKm: window.BA.app.builtKm, total: window.BA.app.course.total }));
  const [A, B] = kmArg || [meta.builtKm[0][0], meta.builtKm[meta.builtKm.length - 1][1]];
  // street-light container decodes byte-exact in the browser
  {
    const name = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/manifest.json'))).mid.blocks.find(b => b.lights).name;
    const j = JSON.parse(fs.readFileSync(path.join(root, `dist/data/terrain/${name}.lights.json`)));
    const buf = Buffer.from(j.b64, 'base64'); let ref = 0; for (let i = 0; i < buf.length / 2; i++) ref = (ref + buf.readInt16LE(i * 2) * ((i % 7) + 1)) % 1000000007;
    const got = await page.evaluate(async (name) => { const j = await (await fetch(`data/terrain/${name}.lights.json`)).json(); const a = window.BA.decodeLights(j); let s = 0; for (let i = 0; i < a.length; i++) s = (s + a[i] * ((i % 7) + 1)) % 1000000007; return { s, n: a.length / 4 }; }, name);
    ok('lights_decode', got.s === ref && got.n === j.n, { block: name, lights: j.n, checksum: got.s, expected: ref });
  }
  const samples = [];
  const t0s = Date.now();
  const kms = []; for (let k = A; k <= B + 1e-6; k += step) kms.push(+k.toFixed(3)); if (kms[kms.length - 1] < B - 0.01) kms.push(B);
  for (const km of kms) {
    for (const cam of ['chase', 'first']) {
      const s = await page.evaluate(async ([km, cam]) => { const BA = window.BA; BA.setCamera(cam); const ts = performance.now(); BA.seekKm(km); await BA.settle(90000); const readyMs = performance.now() - ts; BA.renderOnce(); const s = BA.getState(); const T = BA.app.terrain;
        return { km: +(s.distance / 1000).toFixed(3), t: +s.t.toFixed(1), cam, readyMs: Math.round(readyMs), near: s.tiles.near, mid: s.tiles.mid.length, loads: s.tiles.loads, unloads: s.tiles.unloads, nearUnder: T.hasNearAt(s.world.x, s.world.z), nearExists: s.nearPendingUnderRunner || T.hasNearAt(s.world.x, s.world.z), float: s.world.y - T.heightAt(s.world.x, s.world.z), span: !!BA.app.info.span, calls: s.drawCalls, tris: s.triangles, textures: s.textureCount, geometries: s.geometries, camAbove: s.cameraPos[1] - s.terrainUnderCamera, cover: BA.app.rig.debug?.cover ?? 0, terrainTris: T.stats.triangles, shadowTris: BA.app.shadowStats?.().triangles ?? 0 }; }, [km, cam]);
      samples.push(s);
    }
  }
  const sampleMs = Date.now() - t0s;
  const last = samples[samples.length - 1];
  const maxCalls = Math.max(...samples.map(s => s.calls)), maxTris = Math.max(...samples.map(s => s.tris));
  const withData = samples.filter(s => s.nearExists);
  const allUnder = withData.every(s => s.nearUnder);
  const grounded = samples.filter(s => !s.span && s.nearUnder);
  const maxFloat = grounded.length ? Math.max(...grounded.map(s => Math.abs(s.float))) : 0;
  const clear = (cam) => Math.min(...samples.filter(s => s.cam === cam).map(s => s.camAbove));
  const distinctNear = new Set(samples.flatMap(s => s.near)).size;
  const heavy = samples.reduce((a, s) => (s.tris > a.tris ? s : a), samples[0]);
  ok('streaming', allUnder && (B - A < 4 || last.unloads > 0), { range: [A, B], step, samples: samples.length, sampleSeconds: Math.round(sampleMs / 1000), samplesWithoutNearData: samples.length - withData.length, distinctNearBlocksSeen: distinctNear, totalLoads: last.loads, totalUnloads: last.unloads, nearResidentAtEnd: last.near.length, nearBlockUnderRunnerEverySample: allUnder, maxSeekReadyMs: Math.max(...samples.map(s => s.readyMs)), medianSeekReadyMs: (() => { const r = samples.filter(s => s.cam === 'chase').map(s => s.readyMs).sort((a, b) => a - b); return r[r.length >> 1]; })() });
  ok('runner_on_ground', maxFloat < 0.05, { maxAbsRunnerMinusTerrain_m: +maxFloat.toFixed(4), samples: grounded.length });
  ok('camera_above_terrain', clear('chase') > 0.3 && clear('first') > 0.3, { minChaseClearance_m: +clear('chase').toFixed(2), minFirstClearance_m: +clear('first').toFixed(2) });
  ok('render_budgets', maxCalls <= 250 && maxTris <= TRI_BUDGET, { maxDrawCalls: maxCalls, maxTriangles: maxTris, samplesOverTriangleBudget: samples.filter(s => s.tris > TRI_BUDGET).length, maxTerrainTriangles: Math.max(...samples.map(s => s.terrainTris || 0)), maxShadowPassTriangles: Math.max(...samples.map(s => s.shadowTris || 0)), heaviest: { km: heavy.km, cam: heavy.cam, calls: heavy.calls, tris: heavy.tris }, maxTextures: Math.max(...samples.map(s => s.textures)) });
  // Texture units and uniform storage per shader stage, against what WebGL2 guarantees: 16 texture units per
  // stage (32 combined), 256 vertex and 224 fragment uniform vectors. Phones and most desktop drivers offer
  // exactly 16 units per stage; the software renderer this runs on offers 32, so a program over the limit links
  // here and silently fails on real hardware (the ground once vanished that way). Per-stage use is measured
  // exactly: each program is relinked twice with the other stage's main() emptied, so only one stage's uniforms
  // stay active. Runs after the sweep, when the night, twilight and day programs have all been compiled.
  {
    const progs = await page.evaluate(() => {
      const r = window.BA.app.renderer, gl = r.getContext();
      const SAMPLER = new Set(['SAMPLER_2D', 'SAMPLER_3D', 'SAMPLER_CUBE', 'SAMPLER_2D_SHADOW', 'SAMPLER_2D_ARRAY', 'SAMPLER_2D_ARRAY_SHADOW', 'SAMPLER_CUBE_SHADOW', 'INT_SAMPLER_2D', 'INT_SAMPLER_3D', 'INT_SAMPLER_CUBE', 'INT_SAMPLER_2D_ARRAY', 'UNSIGNED_INT_SAMPLER_2D', 'UNSIGNED_INT_SAMPLER_3D', 'UNSIGNED_INT_SAMPLER_CUBE', 'UNSIGNED_INT_SAMPLER_2D_ARRAY'].map(n => gl[n]));
      const rows = (t) => (t === gl.FLOAT_MAT4 || t === gl.FLOAT_MAT4x2 || t === gl.FLOAT_MAT4x3) ? 4 : (t === gl.FLOAT_MAT3 || t === gl.FLOAT_MAT3x2 || t === gl.FLOAT_MAT3x4) ? 3 : (t === gl.FLOAT_MAT2 || t === gl.FLOAT_MAT2x3 || t === gl.FLOAT_MAT2x4) ? 2 : 1;
      const emptied = (src) => src.replace(/void\s+main\s*\(\s*(void)?\s*\)/, 'void baUnusedMain()') + '\nvoid main() {}\n';
      const use = (vsSrc, fsSrc) => {
        const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); return x; };
        const vs = sh(gl.VERTEX_SHADER, vsSrc), fs = sh(gl.FRAGMENT_SHADER, fsSrc), p = gl.createProgram();
        gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
        let out;
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) out = { error: (gl.getProgramInfoLog(p) || gl.getShaderInfoLog(vs) || gl.getShaderInfoLog(fs) || 'link failed').slice(0, 200) };
        else {
          out = { samplers: 0, vectors: 0, names: [] };
          for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const u = gl.getActiveUniform(p, i); if (SAMPLER.has(u.type)) { out.samplers += u.size; out.names.push(u.name); } else out.vectors += rows(u.type) * u.size; }
        }
        gl.deleteProgram(p); gl.deleteShader(vs); gl.deleteShader(fs); return out;
      };
      return r.info.programs.map(p => {
        const vsSrc = gl.getShaderSource(p.vertexShader), fsSrc = gl.getShaderSource(p.fragmentShader);
        return { name: p.name || p.type, vertex: use(vsSrc, emptied(fsSrc)), fragment: use(emptied(vsSrc), fsSrc) };
      });
    });
    const glState = await page.evaluate(() => window.BA.getState().gl);
    const unmeasured = progs.filter(p => p.vertex.error || p.fragment.error);
    const over = progs.filter(p => !p.vertex.error && !p.fragment.error && (p.fragment.samplers > 16 || p.vertex.samplers > 16 || p.fragment.samplers + p.vertex.samplers > 32 || p.fragment.vectors > 224 || p.vertex.vectors > 256));
    const max = (f) => Math.max(0, ...progs.map(p => f(p) || 0));
    const top = progs.filter(p => !p.fragment.error).reduce((a, p) => (!a || p.fragment.samplers > a.fragment.samplers ? p : a), null);
    ok('webgl2_guaranteed_limits', progs.length > 0 && over.length === 0 && unmeasured.length === 0 && glState.errors.length === 0, {
      programs: progs.length, maxFragmentSamplers: max(p => p.fragment.samplers), maxVertexSamplers: max(p => p.vertex.samplers), maxFragmentUniformVectors: max(p => p.fragment.vectors), maxVertexUniformVectors: max(p => p.vertex.vectors),
      guaranteed: { fragmentSamplers: 16, vertexSamplers: 16, combinedSamplers: 32, fragmentUniformVectors: 224, vertexUniformVectors: 256 }, thisRenderer: { textureUnits: glState.textureUnits },
      heaviest: top && { name: top.name, fragmentSamplers: top.fragment.names, vertexSamplers: top.vertex.names },
      overLimit: over.map(p => ({ name: p.name, fragment: p.fragment.names, vertex: p.vertex.names })).slice(0, 4), unmeasured: unmeasured.map(p => ({ name: p.name, error: p.vertex.error || p.fragment.error })).slice(0, 4), shaderErrors: glState.errors,
    });
  }
  fs.mkdirSync(path.join(root, 'verification/tmp'), { recursive: true });
  fs.writeFileSync(kmArg ? outFile.replace(/\.json$/, '_samples.json') : path.join(root, 'verification/streaming.json'), JSON.stringify(samples, null, 1));

  if (has('sweep')) {
    // fast playback sweep at 480x over [A, B], three passes, then back to A: GPU memory must return to the baseline
    const r = await page.evaluate(async ([A, B]) => {
      const BA = window.BA, app = BA.app, mem = () => { const s = BA.getState(); return { ...s.memory, nearResident: s.tiles.near.length, midResident: s.tiles.mid.length, featureBlocks: s.features.blocks, landmarks: s.landmarks.length }; };
      BA.setCamera('chase'); BA.seekKm(A); await BA.settle(90000); BA.renderOnce();
      const before = mem(); const passes = []; const t0 = performance.now();
      const tA = app.course.timeAtDistance(A * 1000), tB = app.course.timeAtDistance(B * 1000);
      let frames = 0, stalled = 0;
      for (let pass = 0; pass < 3; pass++) {
        BA.seek(tA); BA.setSpeed(480);
        // emulate the frame loop with a fixed 0.25 s step so the sweep does not depend on headless frame rate
        while (app.state.t < tB) {
          const p = app.course.at(app.course.distanceAt(app.state.t));
          if (app.nearPending(p.x, p.z)) { stalled++; app.updateScene(app.state.t); await new Promise(r => setTimeout(r, 30)); continue; }
          app.state.t = Math.min(tB, app.state.t + 0.25 * 480); app.renderOnce(); frames++;
          await new Promise(r => setTimeout(r, 0));
        }
        passes.push(mem());
      }
      BA.setSpeed(5); BA.seekKm(A); await BA.settle(90000); BA.renderOnce(); BA.renderOnce();
      return { before, passes, after: mem(), frames, stalledFrames: stalled, seconds: Math.round((performance.now() - t0) / 1000) };
    }, [A, B]);
    const same = ['geometries', 'textures', 'nearResident', 'featureBlocks'].every(k => r.after[k] <= r.before[k]);
    ok('memory_sweep_480x', same && r.after.programs <= r.before.programs + 2, r);
  }

  if (!has('skip-export')) {
    // 20 s of 1280x720 30 fps chase video at 30x, centred on the first near-block boundary crossing after km A + 1
    const secs = +opt('export-seconds', 20);
    const plan = await page.evaluate(([A, B, secs]) => {
      const app = window.BA.app, c = app.course, S = app.terrain.nearSize, speed = 30, half = secs * speed / 2;
      const key = (t) => { const p = c.at(c.distanceAt(t)); return `${Math.floor(p.x / S)},${Math.floor(p.z / S)}`; };
      const tA = c.timeAtDistance(Math.min(B, A + 1) * 1000) + half, tB = c.timeAtDistance(B * 1000) - half;
      for (let t = tA; t < tB; t += 1) if (key(t) !== key(t + 1)) return { t0: t - half, t1: t + half, cross: t, blocks: [key(t), key(t + 1)], speed };
      return { t0: tA - half, t1: tA + half, cross: null, speed };
    }, [A, B, secs]);
    const t0 = Date.now();
    const r = await page.evaluate(async (pl) => {
      const r = await window.BA.exportVideo({ t0: pl.t0, t1: pl.t1, speed: pl.speed, fps: 30, w: 1280, h: 720, cam: 'chase', light: 'race', hud: true });
      return r && { frames: r.frames, codec: r.codec, container: r.container, size: r.blob.size, filename: r.filename, msPerFrame: Math.round(r.msPerFrame) };
    }, plan);
    const ms = Date.now() - t0;
    // save via the in-page fallback path (<a download>, window.claude absent here)
    const dlP = page.waitForEvent('download', { timeout: 120000 });
    await page.evaluate(() => window.BA.app.exporter.save());
    const dl = await dlP;
    const file = path.join(root, 'verification/tmp', r.filename); fs.mkdirSync(path.dirname(file), { recursive: true });
    await dl.saveAs(file);
    let probe = null;
    try { probe = JSON.parse(execSync(`ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=codec_name,profile,width,height,nb_read_frames,avg_frame_rate,pix_fmt:format=duration,format_name,size -of json "${file}"`).toString()); } catch (e) { probe = { error: String(e) }; }
    const st = probe.streams?.[0] || {};
    fs.writeFileSync(file + '.ffprobe.json', JSON.stringify(probe, null, 1));
    ok('export', plan.cross !== null && /^big-alta-100k_km\d+\.\d-\d+\.\d_chase_30x_720p\.(mp4|webm)$/.test(r.filename) && +st.nb_read_frames === r.frames && st.width === 1280 && st.height === 720 && Math.abs(+probe.format.duration - secs) < 0.2,
      { plan, ...r, renderMs: ms, file: path.relative(root, file), ffprobe: { codec: st.codec_name, profile: st.profile, w: st.width, h: st.height, frames: +st.nb_read_frames, fps: st.avg_frame_rate, duration: +probe.format?.duration, format: probe.format?.format_name, bytes: +probe.format?.size } });
  }
  ok('test_session_console', w.errors.length === 0 && w.external.length === 0, { consoleErrors: w.errors.slice(0, 5), externalRequests: w.external.slice(0, 5) });
  await ctx.close();
}
await browser.close(); srv.close();
out.finished = new Date().toISOString();
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
const fails = Object.entries(out).filter(([k, v]) => v && v.pass === false).map(([k]) => k);
console.log(fails.length ? `FAILED: ${fails.join(', ')}` : 'ALL PASS');
process.exit(fails.length ? 1 : 0);
