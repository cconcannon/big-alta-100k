// Build: bundle app + worker with esbuild, copy static files and pipeline data into dist/.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
const common = { bundle: true, format: 'esm', target: 'es2020', minify: true, sourcemap: false, legalComments: 'none', logLevel: 'warning' };
await esbuild.build({ ...common, entryPoints: [path.join(root, 'src/main.js')], outfile: path.join(dist, 'app.js') });
await esbuild.build({ ...common, format: 'iife', entryPoints: [path.join(root, 'src/engine/loader_worker.js')], outfile: path.join(dist, 'loader_worker.js') });
for (const f of ['index.html', 'style.css']) fs.copyFileSync(path.join(root, 'src', f), path.join(dist, f));
// data
const out = path.join(root, 'data/out');
if (!fs.existsSync(path.join(out, 'manifest.json'))) { console.error('data/out/manifest.json missing: run the pipeline first (python3 pipeline/build.py --km 0 98.65)'); process.exit(1); }
const copy = (src, dst) => { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); };
const man = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
// --scan (dev): also ship blocks that exist on disk but are not in the manifest yet (a data build in
// progress), so that ?unlock=1 can preview them. The manifest's meaning is unchanged; `scanned` lists additions.
if (process.argv.includes('--scan')) {
  const idx = (s) => (s[0] === 'm' ? -1 : 1) * parseInt(s.slice(1), 10);
  const files = new Set(fs.readdirSync(path.join(out, 'terrain')));
  const added = [];
  for (const kind of ['near', 'mid']) {
    const have = new Set(man[kind].blocks.map(b => b.name));
    for (const f of [...files].sort()) {
      const m = f.match(new RegExp(`^(${kind}_([pm]\\d+)_([pm]\\d+))\\.h\\.png$`)); if (!m || have.has(m[1])) continue;
      const need = kind === 'near' ? ['c.jpg', 'm.png'] : ['c.jpg'];
      if (!need.every(x => files.has(`${m[1]}.${x}`))) continue;
      const b = { ix: idx(m[2]), iz: idx(m[3]), name: m[1] };
      if (kind === 'near') b.f = files.has(`${m[1]}.f.json`);
      else b.lights = files.has(`${m[1]}.lights.json`) ? 1 : 0;
      man[kind].blocks.push(b); added.push(m[1]);
    }
  }
  man.scanned = added;
  console.log(`--scan: ${added.length} unlisted blocks added`);
}
fs.mkdirSync(path.join(dist, 'data'), { recursive: true });
fs.writeFileSync(path.join(dist, 'data/manifest.json'), JSON.stringify(man));
copy(path.join(out, 'course.json'), path.join(dist, 'data/course.json'));
copy(path.join(out, 'stars.json'), path.join(dist, 'data/stars.json'));
const T = (f) => copy(path.join(out, 'terrain', f), path.join(dist, 'data/terrain', f));
T('far.h.png'); T('far.c.jpg');
for (const b of man.mid.blocks) { T(`${b.name}.h.png`); T(`${b.name}.c.jpg`); if (b.lights) T(`${b.name}.lights.json`); }
for (const b of man.near.blocks) { T(`${b.name}.h.png`); T(`${b.name}.c.jpg`); T(`${b.name}.m.png`); if (b.f) T(`${b.name}.f.json`); }
for (const f of man.landmarks || []) copy(path.join(out, 'landmarks', f), path.join(dist, 'data/landmarks', f));
// only file types the artifact host serves
const SERVED = new Set(['html','htm','css','js','mjs','cjs','json','geojson','map','md','txt','csv','xml','webmanifest','wasm','png','jpg','jpeg','webp','avif','gif','svg','ico','ttf','otf','woff','woff2','mp3','mp4','ogg','wav','webm','pdf']);
// report
let files = 0, bytes = 0;
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { files++; bytes += fs.statSync(p).size; } } };
walk(dist);
const hist = {}; const bad = [];
const walk2 = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk2(p); else { const x = e.name.split('.').pop().toLowerCase(); hist[x] = (hist[x] || 0) + 1; if (!SERVED.has(x)) bad.push(p); } } };
walk2(dist);
console.log('extensions:', JSON.stringify(hist));
if (bad.length) { console.error('unservable file types:', bad); process.exit(1); }
console.log(`dist: ${files} files, ${(bytes / 1048576).toFixed(1)} MiB`);
