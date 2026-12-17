// §8 checks: sun table, offline export (+ffprobe), console errors / external requests over
// load + 30 s playback, streaming load/unload across the segment. Writes verification/verify.json.
// usage: node tools/verify.mjs [--skip-export]
import { chromium } from './pw.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { serve } from './serve.mjs';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const out = { started: new Date().toISOString() };
const ok = (name, pass, detail) => { out[name] = { pass, ...detail }; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`, JSON.stringify(detail)); };

// 1. sun table
try { const s = execSync('node tools/test_astro.mjs', { cwd: root }).toString(); ok('sun_table', !/FAIL/.test(s), { output: s.trim().split('\n').slice(-3) }); }
catch (e) { ok('sun_table', false, { error: String(e.stdout || e) }); }

// 0. dist contains only file types the artifact host serves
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
const watch = (page) => {
  const errors = [], external = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('request', r => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('blob:') && !u.startsWith('data:')) external.push(u); });
  return { errors, external };
};

// 2. normal load (no test flag: autoplay) + 30 s playback
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
  const page = await ctx.newPage(); const w = watch(page);
  const t0 = Date.now();
  await page.goto(BASE + 'index.html');
  await page.waitForFunction(() => window.BA && window.BA.app, null, { timeout: 120000 });
  await page.evaluate(() => window.BA.ready);
  const readyMs = Date.now() - t0;
  const s0 = await page.evaluate(() => window.BA.getState());
  await page.waitForTimeout(30000);
  const s1 = await page.evaluate(() => window.BA.getState());
  ok('load_and_playback', w.errors.length === 0 && w.external.length === 0 && s1.t > s0.t, { readyMs, raceSecondsPlayed: +(s1.t - s0.t).toFixed(1), playing: s1.playing, speed: s1.speed, fpsHeadless: s1.fps && +s1.fps.toFixed(1), consoleErrors: w.errors.slice(0, 5), externalRequests: w.external.slice(0, 5) });
  await ctx.close();
}

// 3. streaming + budgets across the segment, 4. export
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
  const page = await ctx.newPage(); const w = watch(page);
  await page.goto(BASE + 'index.html?test=1');
  await page.waitForFunction(() => window.BA && window.BA.app, null, { timeout: 120000 });
  await page.evaluate(() => window.BA.ready);
  // street-light container decodes byte-exact in the browser
  {
    const name = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/manifest.json'))).mid.blocks.find(b => b.lights).name;
    const j = JSON.parse(fs.readFileSync(path.join(root, `dist/data/terrain/${name}.lights.json`)));
    const buf = Buffer.from(j.b64, 'base64'); let ref = 0; for (let i = 0; i < buf.length / 2; i++) ref = (ref + buf.readInt16LE(i * 2) * ((i % 7) + 1)) % 1000000007;
    const got = await page.evaluate(async (name) => { const j = await (await fetch(`data/terrain/${name}.lights.json`)).json(); const a = window.BA.decodeLights(j); let s = 0; for (let i = 0; i < a.length; i++) s = (s + a[i] * ((i % 7) + 1)) % 1000000007; return { s, n: a.length / 4 }; }, name);
    ok('lights_decode', got.s === ref && got.n === j.n, { block: name, lights: j.n, checksum: got.s, expected: ref });
  }
  const samples = [];
  for (let t = 0; t <= 3150; t += 150) {
    for (const cam of ['chase', 'first']) {
      const s = await page.evaluate(async ([t, cam]) => { const BA = window.BA; BA.setCamera(cam); BA.seek(t); await BA.settle(90000); BA.renderOnce(); const s = BA.getState();
        return { t, cam, km: s.distance / 1000, near: s.tiles.near, mid: s.tiles.mid.length, loads: s.tiles.loads, unloads: s.tiles.unloads, nearUnder: BA.app.terrain.hasNearAt(s.world.x, s.world.z), float: s.world.y - BA.app.terrain.heightAt(s.world.x, s.world.z), span: !!BA.app.info.span, calls: s.drawCalls, tris: s.triangles, textures: s.textureCount, camAbove: s.cameraPos[1] - s.terrainUnderCamera }; }, [t, cam]);
      samples.push(s);
    }
  }
  const last = samples[samples.length - 1];
  const maxCalls = Math.max(...samples.map(s => s.calls)), maxTris = Math.max(...samples.map(s => s.tris));
  const allUnder = samples.every(s => s.nearUnder);
  const maxFloat = Math.max(...samples.filter(s => !s.span).map(s => Math.abs(s.float)));
  const minCamAbove = Math.min(...samples.map(s => s.camAbove));
  const distinctNear = new Set(samples.flatMap(s => s.near)).size;
  ok('streaming', allUnder && last.unloads > 0 && distinctNear >= 6, { samples: samples.length, distinctNearBlocksSeen: distinctNear, totalLoads: last.loads, totalUnloads: last.unloads, nearResidentAtEnd: last.near.length, nearBlockUnderRunnerEverySample: allUnder });
  ok('runner_on_ground', maxFloat < 0.05, { maxAbsRunnerMinusTerrain_m: +maxFloat.toFixed(4) });
  ok('camera_above_terrain', minCamAbove > 0.3, { minCameraClearance_m: +minCamAbove.toFixed(2) });
  ok('render_budgets', maxCalls <= 250 && maxTris <= 1.2e6, { maxDrawCalls: maxCalls, maxTriangles: maxTris, maxTextures: Math.max(...samples.map(s => s.textures)) });
  fs.writeFileSync(path.join(root, 'verification/streaming.json'), JSON.stringify(samples, null, 1));

  if (!args.includes('--skip-export')) {
    // 10 s of video: race t 330..930 at 60x, 30 fps, 640x360, chase, HUD burned in
    const t0 = Date.now();
    const r = await page.evaluate(async () => {
      const r = await window.BA.exportVideo({ t0: 330, t1: 930, speed: 60, fps: 30, w: 640, h: 360, cam: 'chase', light: 'race', hud: true });
      return r && { frames: r.frames, codec: r.codec, container: r.container, size: r.blob.size, filename: r.filename };
    });
    const ms = Date.now() - t0;
    // save via the in-page fallback path (<a download>, window.claude absent here)
    const dlP = page.waitForEvent('download', { timeout: 60000 });
    await page.evaluate(() => window.BA.app.exporter.save());
    const dl = await dlP;
    const file = path.join(root, 'verification/tmp', r.filename); fs.mkdirSync(path.dirname(file), { recursive: true });
    await dl.saveAs(file);
    let probe = null;
    try { probe = JSON.parse(execSync(`ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=codec_name,width,height,nb_read_frames,avg_frame_rate:format=duration,format_name -of json "${file}"`).toString()); } catch (e) { probe = { error: String(e) }; }
    const st = probe.streams?.[0] || {};
    ok('export', /km1\.[0-9]-2\.[0-9]/.test(r.filename) && st.nb_read_frames == r.frames && st.width === 640 && Math.abs(+probe.format.duration - 10) < 0.2, { ...r, renderMs: ms, ffprobe: { codec: st.codec_name, w: st.width, h: st.height, frames: +st.nb_read_frames, fps: st.avg_frame_rate, duration: +probe.format?.duration, format: probe.format?.format_name } });
  }
  ok('test_session_console', w.errors.length === 0 && w.external.length === 0, { consoleErrors: w.errors.slice(0, 5), externalRequests: w.external.slice(0, 5) });
  await ctx.close();
}
await browser.close(); srv.close();
out.finished = new Date().toISOString();
fs.writeFileSync(path.join(root, 'verification/verify.json'), JSON.stringify(out, null, 1));
const fails = Object.entries(out).filter(([k, v]) => v && v.pass === false).map(([k]) => k);
console.log(fails.length ? `FAILED: ${fails.join(', ')}` : 'ALL PASS');
