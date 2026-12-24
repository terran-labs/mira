/**
 * What a bigger skeleton costs (#1065): frame time and upload for a crowd of animals wearing the same skin over
 * 24, 32, 48 and 64 bones, once with every bone used and once with 12 used and the rest padding, which is what a
 * small animal pays for sharing a batch with a large one. About half a minute. A measurement, not a check: run
 * it on a quiet machine and quote the load it prints.
 *
 *   node tools/bone-cost.mjs [out.json] [--animals=40] [--webgl]
 */
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const args = process.argv.slice(2), out = args.find(a => !a.startsWith('--')), animals = args.find(a => a.startsWith('--animals='))?.slice(10) ?? '40'
const { outputFiles: [script] } = await build({
  entryPoints: [fileURLToPath(new URL('./bone-cost-page.ts', import.meta.url))], write: false, bundle: true, format: 'esm', logLevel: 'error',
  define: { 'import.meta.env': '{"DEV":false}' },
  loader: Object.fromEntries(['ktx2', 'glb', 'png', 'webp', 'css', 'wasm', 'woff2', 'svg', 'jpg'].map(kind => [`.${kind}`, 'empty'])),
})
const server = createServer((request, response) => {
  const js = request.url === '/page.js'
  response.setHeader('content-type', js ? 'text/javascript' : 'text/html')
  response.end(js ? script.text : '<!doctype html><script type="module" src="/page.js"></script>')
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-dawn-features=allow_unsafe_apis'] })
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), before = loadavg()[0]
  page.on('pageerror', error => console.error(error.message))
  await page.goto(`http://localhost:${server.address().port}/?animals=${animals}${args.includes('--webgl') ? '&webgl' : ''}`)
  const result = await (await page.waitForFunction(() => window.result, null, { timeout: 180_000 })).jsonValue()
  if (result.error) throw Error(result.error)
  Object.assign(result, { date: new Date().toISOString(), machine: `${cpus()[0].model}, ${cpus().length} cores`, browser: browser.version(), load: [before, loadavg()[0]].map(v => +v.toFixed(1)) })
  console.log(`${result.machine}, Chrome ${result.browser}, ${result.backend}, ${result.date}, load ${result.load.join(' to ')}`)
  console.log(`${animals} animals, ${result.drawCalls} draws and ${result.triangles} triangles a frame, uniform limit ${result.uniformLimit ?? 'unknown'} bytes`)
  console.log('skeleton'.padEnd(26), 'main thread ms (middle half)'.padEnd(32), 'GPU ms'.padEnd(9), 'KB sent a frame')
  for (const row of result.rows) console.log(row.name.padEnd(26), `${row.cpu.toFixed(2)} (${row.spread.map(v => v.toFixed(2)).join(' to ')})`.padEnd(32), row.gpu.toFixed(2).padEnd(9), (row.bytes / 1024).toFixed(0))
  if (out) writeFileSync(out, JSON.stringify(result, null, 1))
} finally {
  await browser.close()
  server.close()
}
