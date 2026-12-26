#!/usr/bin/env node
/**
 * Build meshy-dev/ThreeRT's browser WebGPU path tracer (`renderer/web` wasm32) into
 * `.runtime/threert-web/` (gitignored, never committed, outside `dist/` size gate).
 *
 * Applies the two minimal upstream Chrome 159 WebGPU compatibility fixes discovered during the
 * Mira ThreeRT probe:
 *   1. `renderer/src/gpu/mod.rs` + `compiler.rs`: skip synchronous `device.poll(wait)` on wasm32
 *      (`wgpu 31` WebGPU backend returns Err("The backend doesn't support synchronously waiting.")).
 *   2. `renderer/shaders/live/post_optics.wgsl`: remove the redundant non-uniform early return
 *      before `workgroupBarrier()` in `lum_down` (rejected by Chrome Tint uniformity analysis).
 *
 * License: meshy-dev/ThreeRT is MIT Licensed (Copyright (c) 2026 Meshy LLC).
 *
 * Usage:
 *   node tools/build-threert-web.mjs [--repo /tmp/ThreeRT] [--out .runtime/threert-web]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (flag, fallback) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? resolve(args[i + 1]) : fallback
}

const repoDir = opt('--repo', '/tmp/ThreeRT')
const outDir = opt('--out', join(root, '.runtime/threert-web'))

if (!existsSync(join(repoDir, 'renderer/web/Cargo.toml'))) {
  console.log(`[threert-web] Cloning meshy-dev/ThreeRT (MIT) into ${repoDir}...`)
  execFileSync('git', ['clone', '--depth', '1', 'https://github.com/meshy-dev/ThreeRT', repoDir], { stdio: 'inherit' })
}

// 1. Apply minimal wasm32 + Chrome Tint WebGPU compatibility patches (idempotent).
for (const rel of ['renderer/src/gpu/mod.rs', 'renderer/src/gpu/compiler.rs']) {
  const p = join(repoDir, rel)
  const src = readFileSync(p, 'utf8')
  const patched = src.replaceAll(
    '        self.device.poll(wgpu::PollType::wait_indefinitely())?;',
    '        #[cfg(not(target_arch = "wasm32"))]\n        self.device.poll(wgpu::PollType::wait_indefinitely())?;',
  )
  if (patched !== src) {
    writeFileSync(p, patched)
    console.log(`[threert-web] Patched wasm32 poll() in ${rel}`)
  }
}

{
  const p = join(repoDir, 'renderer/shaders/live/post_optics.wgsl')
  const src = readFileSync(p, 'utf8')
  const target = '    if (!in_bounds && !auto_ae) { return; }\n'
  if (src.includes(target)) {
    writeFileSync(p, src.replace(target, ''))
    console.log('[threert-web] Patched lum_down WGSL uniformity in renderer/shaders/live/post_optics.wgsl')
  }
}

const webCrate = join(repoDir, 'renderer/web')
console.log('[threert-web] Compiling renderer/web (wasm32-unknown-unknown, release)...')
execFileSync('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown'], {
  cwd: webCrate,
  stdio: 'inherit',
})

mkdirSync(outDir, { recursive: true })
const wasmIn = join(webCrate, 'target/wasm32-unknown-unknown/release/threert_web.wasm')
console.log(`[threert-web] Running wasm-bindgen (stripped) -> ${outDir}...`)
execFileSync('wasm-bindgen', [
  '--target', 'web',
  '--remove-name-section',
  '--remove-producers-section',
  '--out-dir', outDir,
  wasmIn,
], { stdio: 'inherit' })

for (const file of ['threert_web_bg.wasm', 'threert_web.js']) {
  const buf = readFileSync(join(outDir, file))
  const gz = gzipSync(buf, { level: 6 }).length
  const br = brotliCompressSync(buf).length
  console.log(
    `[threert-web] ${file}: ${(buf.length / 1048576).toFixed(2)} MiB raw | ${(gz / 1048576).toFixed(2)} MiB gzip | ${(br / 1048576).toFixed(2)} MiB brotli`,
  )
}
