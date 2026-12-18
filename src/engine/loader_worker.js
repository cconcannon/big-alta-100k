// Web Worker: fetch + decode terrain blocks off the main thread.
import { loadBlock } from './decode.js';
self.onmessage = async (e) => {
  const job = e.data;
  try {
    const r = await loadBlock(job);
    self.postMessage({ id: job.id, ok: true, r }, [r.h.buffer, r.n.buffer, r.c.buffer, ...(r.ca ? [r.ca.buffer] : [])]);
  } catch (err) {
    self.postMessage({ id: job.id, ok: false, error: String(err && err.message || err) });
  }
};
