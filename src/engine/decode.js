// Decoders shared by the loader worker and the main-thread fallback.
import { decode as decodePng } from 'fast-png';

export async function fetchBuf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return await r.arrayBuffer();
}

/** 16-bit height PNG -> Float32Array of heights (m) */
export function decodeHeights(buf, scale, offset) {
  const p = decodePng(new Uint8Array(buf));
  const src = p.data, n = p.width * p.height, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = src[i] / scale + offset;
  return { data: out, w: p.width, h: p.height };
}

/** 8-bit grey PNG -> Uint8Array */
export function decodeMask(buf) {
  const p = decodePng(new Uint8Array(buf));
  if (p.channels === 1 && p.depth === 8) return { data: p.data, w: p.width, h: p.height };
  const n = p.width * p.height, out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = p.data[i * p.channels];
  return { data: out, w: p.width, h: p.height };
}

/** JPEG -> RGBA Uint8Array via ImageBitmap + (Offscreen)Canvas. Optional alpha source. */
export async function decodeJpeg(buf, alpha) {
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const w = bmp.width, h = bmp.height;
  let ctx;
  if (typeof OffscreenCanvas !== 'undefined') ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  else { const c = document.createElement('canvas'); c.width = w; c.height = h; ctx = c.getContext('2d', { willReadFrequently: true }); }
  ctx.drawImage(bmp, 0, 0); bmp.close?.();
  const d = ctx.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(d.buffer.byteLength === d.length ? d.buffer : d.slice().buffer);
  if (alpha) { for (let i = 0, n = w * h; i < n; i++) out[i * 4 + 3] = alpha[i]; }
  else { for (let i = 0, n = w * h; i < n; i++) out[i * 4 + 3] = 0; }
  return { data: out, w, h };
}

/** box-downsample RGBA by 2 */
export function halveRGBA(src, w, h) {
  const w2 = w >> 1, h2 = h >> 1, out = new Uint8Array(w2 * h2 * 4);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const o = (y * w2 + x) * 4, a = ((2 * y) * w + 2 * x) * 4, b = a + 4, c = a + w * 4, d = c + 4;
    for (let k = 0; k < 4; k++) out[o + k] = (src[a + k] + src[b + k] + src[c + k] + src[d + k] + 2) >> 2;
  }
  return { data: out, w: w2, h: h2 };
}

/** normals (RGBA8: nx, nz, ny packed 0..255) from a vertex height grid with spacing res */
export function computeNormals(hd, w, h, res) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1), y1 = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1), x1 = Math.min(w - 1, x + 1);
      const dx = (hd[y * w + x1] - hd[y * w + x0]) / ((x1 - x0) * res);
      const dz = (hd[y1 * w + x] - hd[y0 * w + x]) / ((y1 - y0) * res);
      const l = Math.hypot(dx, 1, dz);
      const o = (y * w + x) * 4;
      out[o] = Math.round((-dx / l * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((-dz / l * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((1 / l) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}

/** box-average the RGB of an RGBA image down by f each way: the small copy of the imagery kept on the CPU (Terrain.albedoAt) */
export function thumbRGB(src, w, h, f) {
  const w2 = Math.floor(w / f), h2 = Math.floor(h / f), out = new Uint8Array(w2 * h2 * 3), k = 1 / (f * f);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < f; j++) { let a = ((y * f + j) * w + x * f) * 4; for (let i = 0; i < f; i++, a += 4) { r += src[a]; g += src[a + 1]; b += src[a + 2]; } }
    const o = (y * w2 + x) * 3; out[o] = r * k + 0.5; out[o + 1] = g * k + 0.5; out[o + 2] = b * k + 0.5;
  }
  return { data: out, w: w2 };
}

export async function loadBlock(job) {
  const { kind, base, name, enc, res, half } = job;
  const hb = await fetchBuf(`${base}/${name}.h.png`);
  const H = decodeHeights(hb, enc.scale, enc.offset);
  const N = computeNormals(H.data, H.w, H.h, res);
  let mask = null;
  if (kind === 'near') mask = decodeMask(await fetchBuf(`${base}/${name}.m.png`)).data;
  let C = await decodeJpeg(await fetchBuf(`${base}/${name}.c.jpg`), mask);
  if (half) C = halveRGBA(C.data, C.w, C.h);
  const out = { name, kind, h: H.data, hw: H.w, n: N, c: C.data, cw: C.w };
  if (kind === 'near') { const t = thumbRGB(C.data, C.w, C.h, 4); out.ca = t.data; out.caw = t.w; }
  return out;
}
