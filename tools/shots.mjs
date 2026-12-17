// Verification screenshots: serves dist/, drives window.BA in headless Chromium.
// usage: node tools/shots.mjs [--quick] [--only name,name] [--w 1280 --h 720] [--speed 5] [--params "unlock=1"]
//        node tools/shots.mjs --km 0.9,1.1,19.9 [--cams chase,first] [--light race]   (race-light shots at those km)
//        --views "name:t:cam:yaw:pitch:light;..." (t may be written k<km>, e.g. k19.87)
import { chromium } from './pw.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from './serve.mjs';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); if (i < 0) return d; const v = args[i + 1]; return v === undefined || v.startsWith('--') ? true : v; };
const W = +opt('w', 1280), H = +opt('h', 720);
const outDir = path.join(root, opt('out', 'verification/shots'));
fs.mkdirSync(outDir, { recursive: true });
const only = opt('only', '') ? opt('only', '').split(',') : null;

const T = [0, 120, 330, 420, 540, 900, 1500, 1750, 2100, 2700, 3120];
let shots = [];
for (const t of T) {
  shots.push({ name: `t${String(t).padStart(4, '0')}_chase`, t, cam: 'chase' });
  shots.push({ name: `t${String(t).padStart(4, '0')}_first`, t, cam: 'first' });
}
for (const t of [0, 420, 900, 1750, 3120]) shots.push({ name: `t${String(t).padStart(4, '0')}_day_chase`, t, cam: 'chase', light: 'day' });
// looking back at the bridge / city
shots.push({ name: 'look_t0330_first_bridge', t: 330, cam: 'first', yaw: 150, pitch: 20 });
shots.push({ name: 'look_t0540_first_back', t: 540, cam: 'first', yaw: 180, pitch: 4 });
shots.push({ name: 'look_t0900_first_city', t: 900, cam: 'first', yaw: 160, pitch: 2 });
shots.push({ name: 'look_t1500_chase_back', t: 1500, cam: 'chase', yaw: 180, pitch: 10 });
shots.push({ name: 'look_t0540_day_back', t: 540, cam: 'first', yaw: 180, pitch: 4, light: 'day' });
shots.push({ name: 'look_t0120_up_bridge', t: 120, cam: 'first', yaw: 200, pitch: 35 });
if (opt('quick')) shots = shots.filter(s => ['t0000_chase', 't0420_first', 'look_t0540_first_back', 't0900_day_chase'].includes(s.name));
if (opt('views')) shots = String(opt('views')).split(';').map(v => { const [name, t, cam, yaw, pitch, light] = v.split(':'); const km = /^k/.test(t) ? +t.slice(1) : null; return { name, t: km === null ? +t : 0, km, cam: cam || 'first', yaw: +(yaw || 0), pitch: +(pitch || 0), light: light || 'race' }; });
if (opt('km')) {
  const cams = String(opt('cams', 'chase,first')).split(',');
  shots = [];
  for (const k of String(opt('km')).split(',').map(Number)) for (const cam of cams) shots.push({ name: `km${k.toFixed(2).padStart(5, '0')}_${cam}`, km: k, t: 0, cam, light: opt('light', 'race') });
}
if (only) shots = shots.filter(s => only.some(o => s.name.includes(o)));

const srv = await serve(0);
const ORIGIN = `http://localhost:${srv.address().port}/`;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
const logs = [], external = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text()}`); });
page.on('pageerror', e => logs.push('pageerror: ' + e.message));
page.on('request', r => { if (!r.url().startsWith(ORIGIN) && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) external.push(r.url()); });
await page.goto(`${ORIGIN}index.html?test=1&quality=${opt('quality', 'medium')}&speed=${opt('speed', 5)}${opt('params', '') ? '&' + opt('params') : ''}`);
await page.waitForFunction(() => window.BA && window.BA.app && window.BA.app.terrain, null, { timeout: 120000 });
await page.evaluate(() => window.BA.ready);
await page.evaluate(() => { window.BA.app.autoScale = false; });
const results = [];
for (const s of shots) {
  const t0 = Date.now();
  const st = await page.evaluate(async (s) => {
    const BA = window.BA;
    BA.setCamera(s.cam); BA.setLightMode(s.light || 'race'); BA.seek(s.km != null ? BA.app.course.timeAtDistance(s.km * 1000) : s.t); BA.setLook(s.yaw || 0, s.pitch || 0);
    await BA.settle(90000);
    BA.renderOnce(); BA.renderOnce();
    return BA.getState();
  }, s);
  await page.screenshot({ path: path.join(outDir, `${s.name}.png`) });
  results.push({ name: s.name, ms: Date.now() - t0, t: st.t, km: +(st.distance / 1000).toFixed(3), sunAlt: +st.sunAlt.toFixed(2), cam: st.cameraPos.map(v => +v.toFixed(1)), dir: st.cameraDir.map(v => +v.toFixed(2)), sun: st.sunDir.map(v => +v.toFixed(2)), camAboveGround: +(st.cameraPos[1] - st.terrainUnderCamera).toFixed(2), runnerY: +st.world.y.toFixed(2), trackY: +st.trackY.toFixed(2), calls: st.drawCalls, tris: st.triangles, near: st.tiles.near.length, exposure: st.exposure });
  console.log(JSON.stringify(results[results.length - 1]));
}
fs.writeFileSync(path.join(outDir, 'shots.json'), JSON.stringify({ results, logs, external }, null, 1));
console.log('console errors/warnings:', logs.length, logs.slice(0, 10));
console.log('external requests:', external.length, external.slice(0, 5));
await browser.close(); srv.close();
