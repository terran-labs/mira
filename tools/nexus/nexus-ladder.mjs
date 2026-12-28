// nexus-ladder.mjs <build folder> <out folder> [1,2,4,6,8,1]: what running several captures at once does to one capture.
// Each rung opens that many browsers on the same fixed scene and reports, per browser: the quality the game chose for
// itself, the frame rate at the top level, and how far its picture is from the first single browser's. The last rung
// of 1 shows how far two single captures differ anyway (wind, clouds). Machine load and GPU use are read throughout.
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir, loadavg } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
const [dir, out, rungs = '1,2,4,6,8,1'] = process.argv.slice(2)
const tools = process.env.NEXUS_TOOLS ?? join(homedir(), 'mira-tools')
const { serveStable } = await import(pathToFileURL(join(tools, 'tools/serve-stable.mjs')).href)
const need = createRequire(join(tools, 'package.json')), { chromium } = need('playwright-core'), sharp = need('sharp')
const run = promisify(execFile), median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1]
mkdirSync(out, { recursive: true })
async function machine() {
  const gpu = Number((await run('ioreg', ['-r', '-c', 'IOAccelerator', '-d', '1'])).stdout.match(/"Device Utilization %"=(\d+)/)?.[1] ?? NaN)
  const rows = (await run('ps', ['-Ao', 'user=,%cpu=,rss=,comm='], { maxBuffer: 1 << 26 })).stdout.split('\n').map((l) => l.trim().split(/\s+/))
  const me = process.env.USER ?? 'aubrey', sum = (f, i) => rows.filter(f).reduce((s, r) => s + (Number(r[i]) || 0), 0)
  return { gpu, ours: sum((r) => r[0] === me, 1) / 100, others: sum((r) => r[0] !== me, 1) / 100, browserGiB: sum((r) => r[0] === me && /headless/.test(r.slice(3).join(' ')), 2) / 2 ** 20 }
}
const app = await serveStable({ dir, port: 0 }), origin = `http://127.0.0.1:${app.server.address().port}/`
let reference = null
const table = []
async function capture(rung, i) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 }), from = Date.now()
    await page.goto(`${origin}?planet=alpine&seed=4&autoplay=1&vehicle=buggy&daydream=0&room=ladder-${rung}-${i}-${from.toString(36)}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet?.isHost, null, { timeout: 180000 })
    const ready = (Date.now() - from) / 1000
    await page.evaluate(() => {
      const { params, terrain, camera, player } = window.mira
      params.set('bots.keepCount', true); params.set('bots.count', 0); params.set('sun.timeOfDay', 15); params.set('sun.dayLength', 0)
      const p = terrain.spawnPoint(0).position, at = (x, z, h) => p.clone().set(p.x + x, terrain.heightAt(p.x + x, p.z + z) + h, p.z + z)
      player.teleport(at(0, 0, 2), 0); camera.setCinematicPose(at(0, 32, 8), at(0, 2, 6), 60)
    })
    const rate = (s) => page.evaluate((ms) => new Promise((done) => { let n = 0; const t0 = performance.now(); const f = () => { n++; const t = performance.now() - t0; t < ms ? requestAnimationFrame(f) : done(n * 1000 / t) }; requestAnimationFrame(f) }), s * 1000)
    const own = { fps: await rate(12), ...(await page.evaluate(() => { const q = window.mira.game.quality.getQualityState(); return { level: q.name, ratio: q.pixelRatio, rung: q.rung } })) }
    await page.evaluate(() => { const q = window.mira.game.quality; q.setAuto(false); window.mira.params.set('gfx.frameCap', 0); q.setLevel(5) })
    await page.waitForFunction(() => window.mira.game.quality.governor.level === 5 && !document.querySelector('.quality-change-veil'), null, { timeout: 180000 })
    await rate(4)
    const fps = await rate(6), png = await page.screenshot({ timeout: 120000 })
    if (i === 0) writeFileSync(join(out, `rung-${rung}.png`), png)
    const raw = await sharp(png).removeAlpha().raw().toBuffer()
    let far = 0, big = 0
    if (reference) { for (let k = 0; k < raw.length; k++) { const d = Math.abs(raw[k] - reference[k]); far += d; if (d > 24) big++ } } else reference = raw
    return { ready, own, fps, diff: far / raw.length, big: big / raw.length * 100 }
  } finally { await browser.close() }
}
for (const [index, n] of rungs.split(',').map(Number).entries()) {
  const seen = []; let on = true
  const watch = (async () => { while (on) { seen.push(await machine()); await new Promise((r) => setTimeout(r, 1000)) } })()
  const from = Date.now(), results = await Promise.allSettled(Array.from({ length: n }, (_, i) => capture(`${index}x${n}`, i)))
  on = false; await watch
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value), bad = results.filter((r) => r.status === 'rejected').map((r) => String(r.reason).split('\n')[0])
  const m = (k) => median(seen.map((s) => s[k])), most = (k) => Math.max(...seen.map((s) => s[k]))
  const row = { n, seconds: (Date.now() - from) / 1000, load: loadavg()[0], gpu: m('gpu'), gpuMost: most('gpu'), ours: m('ours'), oursMost: most('ours'), others: m('others'), browserGiB: most('browserGiB'), ok, bad }
  table.push(row); writeFileSync(join(out, 'ladder.json'), JSON.stringify(table, null, 1))
  const span = (f, d = 0) => ok.length ? `${Math.min(...ok.map(f)).toFixed(d)} to ${Math.max(...ok.map(f)).toFixed(d)}` : 'none'
  console.log(`at once ${n}: ${ok.length} ok ${bad.length} failed in ${row.seconds.toFixed(0)} s | ready ${span((r) => r.ready)} s | own choice ${[...new Set(ok.map((r) => `${r.own.level} x${r.own.ratio.toFixed(2)}`))].join(', ')} at ${span((r) => r.own.fps)} fps | Cinematic ${span((r) => r.fps)} fps | picture off by ${span((r) => r.diff, 2)} levels, ${span((r) => r.big, 2)}% far off | GPU ${row.gpu}% (most ${row.gpuMost}) | our cores ${row.ours.toFixed(1)} (most ${row.oursMost.toFixed(1)}), others ${row.others.toFixed(1)}, load ${row.load.toFixed(0)} | browsers ${row.browserGiB.toFixed(1)} GiB${bad.length ? ' | ' + bad.join(' ; ') : ''}`)
}
app.server.closeAllConnections?.(); process.exit(0)
