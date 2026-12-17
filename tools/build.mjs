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
if (!fs.existsSync(path.join(out, 'manifest.json'))) { console.error('data/out/manifest.json missing: run the pipeline first (python3 pipeline/build.py --km 0 10.4)'); process.exit(1); }
const copy = (src, dst) => { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); };
const man = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
copy(path.join(out, 'manifest.json'), path.join(dist, 'data/manifest.json'));
copy(path.join(out, 'course.json'), path.join(dist, 'data/course.json'));
copy(path.join(out, 'stars.json'), path.join(dist, 'data/stars.json'));
const T = (f) => copy(path.join(out, 'terrain', f), path.join(dist, 'data/terrain', f));
T('far.h.png'); T('far.c.jpg');
for (const b of man.mid.blocks) { T(`${b.name}.h.png`); T(`${b.name}.c.jpg`); if (b.lights) T(`${b.name}.lights.bin`); }
for (const b of man.near.blocks) { T(`${b.name}.h.png`); T(`${b.name}.c.jpg`); T(`${b.name}.m.png`); if (b.f) T(`${b.name}.f.json`); }
for (const f of man.landmarks || []) copy(path.join(out, 'landmarks', f), path.join(dist, 'data/landmarks', f));
// report
let files = 0, bytes = 0;
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { files++; bytes += fs.statSync(p).size; } } };
walk(dist);
console.log(`dist: ${files} files, ${(bytes / 1048576).toFixed(1)} MiB`);
