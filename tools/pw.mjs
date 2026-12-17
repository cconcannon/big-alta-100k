// Resolve Playwright from the project or from the global node_modules (it is not a project dependency).
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import path from 'node:path';
let pw;
try { pw = await import('playwright'); } catch {
  const g = execSync('npm root -g').toString().trim();
  pw = createRequire(path.join(g, 'noop.js'))('playwright');
}
export const chromium = pw.chromium;
