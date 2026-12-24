/**
 * Bundles and runs creature-vertices.ts, which imports the game's own modules (some read Vite's `import.meta.env`
 * or name asset files). Arguments pass through; see that file.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const folder = mkdtempSync(join(tmpdir(), 'creature-vertices-')), outfile = join(folder, 'run.mjs')
try {
  await build({
    entryPoints: [fileURLToPath(new URL('./creature-vertices.ts', import.meta.url))], outfile, bundle: true, platform: 'node', format: 'esm',
    define: { 'import.meta.env': '{"DEV":false}' }, logLevel: 'error',
    loader: Object.fromEntries(['ktx2', 'glb', 'png', 'webp', 'css', 'wasm', 'woff2', 'svg', 'jpg'].map(kind => [`.${kind}`, 'empty'])),
  })
  process.exitCode = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1
} finally { rmSync(folder, { recursive: true }) }
