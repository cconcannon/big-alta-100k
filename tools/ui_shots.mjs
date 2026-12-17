// UI screenshots: desktop with the timeline tooltip, the export dialog, phone portrait, and the no-WebGL message.
// usage: node tools/ui_shots.mjs [--out verification/tmp/app/ui] [--params "unlock=1"] [--km 19.88]
import { chromium } from './pw.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from './serve.mjs';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 || args[i + 1] === undefined ? d : args[i + 1]; };
const outDir = path.join(root, opt('out', 'verification/tmp/app/ui')); fs.mkdirSync(outDir, { recursive: true });
const params = opt('params', ''), km = +opt('km', 1.1);
const srv = await serve(0);
const BASE = `http://localhost:${srv.address().port}/index.html?test=1&${params}`;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const errors = [];
const go = async (vp, extra = '', init = null) => {
  const page = await browser.newPage({ viewport: vp, deviceScaleFactor: vp.width < 500 ? 2 : 1, isMobile: vp.width < 500, hasTouch: vp.width < 500 });
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  if (init) await page.addInitScript(init);
  await page.goto(BASE + extra);
  return page;
};
const ready = async (page) => { await page.waitForFunction(() => window.BA && window.BA.app && window.BA.app.terrain, null, { timeout: 120000 }); await page.evaluate(() => window.BA.ready); };
const at = async (page, km, cam = 'chase') => page.evaluate(async ([km, cam]) => { const BA = window.BA; BA.app.autoScale = false; BA.setCamera(cam); BA.seekKm(km); await BA.settle(90000); BA.renderOnce(); BA.renderOnce(); return BA.getState(); }, [km, cam]);
// desktop + tooltip
{
  const page = await go({ width: 1280, height: 720 }); await ready(page); await at(page, km);
  const box = await page.locator('#timeline').boundingBox();
  const st = await page.evaluate(() => ({ total: window.BA.app.course.total, stop: window.BA.app.course.stops[0] }));
  await page.mouse.move(box.x + box.width * (st.stop.d / st.total), box.y + box.height / 2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'desktop_timeline_tooltip.png') });
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2); await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'desktop_timeline_tooltip_mid.png'), clip: { x: 0, y: 560, width: 1280, height: 160 } });
  await page.evaluate(() => window.BA.app.exporter.openPanel()); await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, 'desktop_export_segment.png') });
  await page.selectOption('#exPreset', 'course'); await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, 'desktop_export_course.png') });
  await page.close();
}
// phone portrait
{
  const page = await go({ width: 390, height: 844 }); await ready(page);
  await at(page, km); await page.screenshot({ path: path.join(outDir, 'phone_portrait_chase.png') });
  await at(page, km, 'first'); await page.screenshot({ path: path.join(outDir, 'phone_portrait_first.png') });
  await page.close();
}
// no WebGL
{
  const page = await go({ width: 1280, height: 720 }, '', () => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, ...a) { return /webgl/.test(k) ? null : g.call(this, k, ...a); }; });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(outDir, 'no_webgl.png') });
  await page.close();
}
console.log('console errors:', errors.length, errors.slice(0, 5));
await browser.close(); srv.close();
