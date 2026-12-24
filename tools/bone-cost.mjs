/**
 * What a bigger skeleton costs (#1065): frame time and upload for a crowd of animals wearing the same skin over
 * 24, 32, 48 and 64 bones, once with every bone used and once with 12 used and the rest padding, which is what a
 * small animal pays for sharing a batch with a large one. About half a minute. A measurement, not a check: run
 * it on a quiet machine and quote the load it prints.
 *
 *   node tools/bone-cost.mjs [out.json] [--animals=40] [--webgl]
 *   node tools/bone-cost.mjs [out.json] --phone[=adb serial]    (Chrome on a phone, awake and unlocked; 16 animals)
 */
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const args = process.argv.slice(2), out = args.find(a => !a.startsWith('--')), given = name => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const phone = args.includes('--phone') || given('phone') !== undefined, animals = given('animals') ?? (phone ? '16' : '40')
const adb = (...rest) => execFileSync('adb', [...(given('phone') ? ['-s', given('phone')] : []), ...rest], { encoding: 'utf8', timeout: 20_000 }).trim()
const heat = () => adb('shell', 'dumpsys thermalservice | grep -m1 "Thermal Status"').replace(/\D+/, '')
const { outputFiles: [script] } = await build({
  entryPoints: [fileURLToPath(new URL('./bone-cost-page.ts', import.meta.url))], write: false, bundle: true, format: 'esm', logLevel: 'error',
  define: { 'import.meta.env': '{"DEV":false}' },
  loader: Object.fromEntries(['ktx2', 'glb', 'png', 'webp', 'css', 'wasm', 'woff2', 'svg', 'jpg'].map(kind => [`.${kind}`, 'empty'])),
})
const server = createServer((request, response) => {
  const js = request.url === '/page.js'
  response.setHeader('content-type', js ? 'text/javascript' : 'text/html')
  // A page on its own gets a clock of five millionths of a second and not a hundred.
  response.setHeader('cross-origin-opener-policy', 'same-origin')
  response.setHeader('cross-origin-embedder-policy', 'require-corp')
  response.end(js ? script.text : '<!doctype html><script type="module" src="/page.js"></script>')
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const { port } = server.address(), CDP = 9337
let browser, page, forwarded = false, reversed = false
try {
  if (phone) {
    // This machine's own port on the phone, so its page is on localhost there and may use WebGPU.
    adb('reverse', `tcp:${port}`, `tcp:${port}`); reversed = true
    adb('forward', '--no-rebind', `tcp:${CDP}`, 'localabstract:chrome_devtools_remote'); forwarded = true
    adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main')
    await new Promise(done => setTimeout(done, 2500))
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`)
    page = await browser.contexts()[0].newPage()
    await page.bringToFront()
  } else {
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-dawn-features=allow_unsafe_apis'] })
    page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  }
  const state = () => phone ? heat() : loadavg()[0].toFixed(1), before = state()
  page.on('pageerror', error => console.error(error.message))
  await page.goto(`http://localhost:${port}/?animals=${animals}${args.includes('--webgl') ? '&webgl' : ''}`)
  const done = await page.waitForFunction(() => window.result, null, { timeout: 180_000 })
    .catch(error => { throw phone ? Error(`${error.message}\nIs the phone awake and unlocked, with Chrome in front?`) : error })
  const result = await done.jsonValue()
  if (result.error) throw Error(result.error)
  const machine = phone ? `${adb('shell', 'getprop', 'ro.product.model')}, Android ${adb('shell', 'getprop', 'ro.build.version.release')}` : `${cpus()[0].model}, ${cpus().length} cores`
  Object.assign(result, { date: new Date().toISOString(), machine, browser: browser.version(), [phone ? 'thermalStatus' : 'load']: [before, state()].map(Number) })
  console.log(`${machine}, Chrome ${result.browser}, ${result.backend}, ${result.date}, ${phone ? 'thermal status' : 'load'} ${(result.load ?? result.thermalStatus).join(' to ')}`)
  console.log(`${animals} animals, ${result.drawCalls} draws and ${result.triangles} triangles a frame, uniform limit ${result.uniformLimit ?? 'unknown'} bytes`)
  console.log('skeleton'.padEnd(26), 'main thread ms (middle half)'.padEnd(32), 'GPU ms'.padEnd(9), 'KB sent a frame')
  for (const row of result.rows) console.log(row.name.padEnd(26), `${row.cpu.toFixed(2)} (${row.spread.map(v => v.toFixed(2)).join(' to ')})`.padEnd(32), (row.gpu ? row.gpu.toFixed(2) : 'no clock').padEnd(9), result.backend === 'WebGPU' ? (row.bytes / 1024).toFixed(0) : 'not counted')
  if (out) writeFileSync(out, JSON.stringify(result, null, 1))
} finally {
  if (phone) await page?.close().catch(() => {})
  await browser?.close()
  if (forwarded) adb('forward', '--remove', `tcp:${CDP}`)
  if (reversed) adb('reverse', '--remove', `tcp:${port}`)
  server.closeAllConnections()
  server.close()
}
