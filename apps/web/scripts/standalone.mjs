// Next's file tracer cannot discover platform-specific native binaries or
// Playwright's dynamic helper files. Materialize them at their runtime paths.
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve('../..');
const standalone = resolve('.next/standalone');
const app = join(standalone, 'apps/web');
const copy = (from, to) => cpSync(from, to, { recursive: true });

// Environment files belong to the runtime. Do not distribute local secrets
// if a build was started with a misplaced app-level environment file.
for (const dir of [standalone, app]) {
  for (const file of [
    '.env',
    '.env.local',
    '.env.production',
    '.env.production.local',
  ]) {
    if (existsSync(join(dir, file))) {
      throw new Error(
        'Unexpected environment file in standalone output: ' + file,
      );
    }
  }
}

for (const dir of ['public', '.next/static', 'drizzle'])
  copy(dir, join(app, dir));
const require = createRequire(import.meta.url);
const playwright = createRequire(require.resolve('playwright/package.json'));
const core = dirname(playwright.resolve('playwright-core/package.json'));
copy(core, join(standalone, relative(root, core)));

const canvas = require.resolve('@napi-rs/canvas/package.json');
const deps = JSON.parse(readFileSync(canvas, 'utf8')).optionalDependencies;
const native = createRequire(canvas);
for (const name of ['@napi-rs/canvas', ...Object.keys(deps)]) {
  let path;
  try {
    path = dirname(native.resolve(name + '/package.json'));
  } catch {
    continue; // Optional bindings for other platforms.
  }
  copy(path, join(app, 'node_modules', name));
}
for (const file of [
  'package.json',
  'legacy/build/pdf.mjs',
  'legacy/build/pdf.worker.mjs',
  'cmaps',
  'standard_fonts',
  'wasm',
]) {
  if (!existsSync(join(app, 'node_modules/pdfjs-dist', file)))
    throw new Error('Missing PDF.js asset ' + file);
}
