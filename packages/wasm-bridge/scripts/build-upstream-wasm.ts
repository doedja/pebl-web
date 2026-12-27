import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Optional helper script to compile the upstream C++/SDL2 PEBL interpreter
 * from `.upstream-cache/pebl` into WebAssembly (`apps/web/public/wasm/`).
 *
 * Requires:
 *  - `emcc` / Emscripten SDK installed on PATH
 *  - Full upstream repo (run `pnpm sync:upstream` first)
 */
function main() {
  const root = process.cwd();
  const upstreamDir = path.join(root, '.upstream-cache', 'pebl');
  const outDir = path.join(root, 'apps', 'web', 'public', 'wasm');

  try {
    const emccVer = execFileSync('emcc', ['--version'], { encoding: 'utf8' }).split('\n')[0];
    console.log(`[build:wasm] Found ${emccVer}`);
  } catch {
    console.error('[build:wasm] emcc not found on PATH. Install Emscripten SDK (emsdk) first.');
    process.exit(1);
  }

  if (!fs.existsSync(upstreamDir)) {
    console.error('[build:wasm] .upstream-cache/pebl not found. Run `pnpm sync:upstream` first.');
    process.exit(1);
  }

  console.log('[build:wasm] Preparing full upstream C++ checkout for Emscripten build...');
  execFileSync('git', ['sparse-checkout', 'disable'], { cwd: upstreamDir, stdio: 'inherit' });
  execFileSync('git', ['checkout'], { cwd: upstreamDir, stdio: 'inherit' });

  console.log('[build:wasm] Building upstream PEBL WebAssembly target (make em-opt)...');
  console.log('  Note: Ensure libs/emsdk and libs/SDL2_gfx-1.0.4 are configured per upstream doc/EMSDK_SETUP.md.');
  console.log('  Note: For direct dynamic ES import, add -s EXPORT_ES6=1 when linking pebl2.js.');
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync('make', ['em-opt'], { cwd: upstreamDir, stdio: 'inherit' });

  for (const name of ['pebl2.js', 'pebl2.wasm', 'pebl2.data']) {
    const src = path.join(upstreamDir, 'bin', name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(outDir, name));
      console.log(`  Copied ${name} -> apps/web/public/wasm/${name}`);
    }
  }
  console.log('[build:wasm] Done! Reload Settings in PEBL Web to select the Emscripten WASM engine.');
}

main();
