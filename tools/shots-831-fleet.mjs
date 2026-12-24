// Issue 831: what each seat sees through a vehicle arrival. Usage: node tools/shots-831-fleet.mjs <url> <out> [desktop|phone]
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire(process.cwd() + '/package.json')('playwright-core')

const [base, out, sizes = 'desktop,phone'] = process.argv.slice(2)
const ORBIT = 0, RIDE = 1
// In order: every swap changes kind, and each runs to 4 s so its arrival is over before the next.
const TAKES = [
  { kind: 'rey', cam: RIDE, hour: 18.6, at: [66, 146, 240] },
  { kind: 'buggy', cam: RIDE, hour: 18.6, at: [146, 240] },
  { kind: 'jet', cam: RIDE, hour: 18.6, at: [146, 240] },
  { kind: 'hovercraft', cam: RIDE, hour: 18.6, at: [146, 240] },
  { kind: 'cyber', cam: RIDE, hour: 18.6, at: [146, 240] },
  { kind: 'omega', cam: RIDE, hour: 18.6, at: [146, 240] },
  { kind: 'rey', cam: RIDE, hour: 15, at: [66, 146, 240] },
  { kind: 'jet', cam: ORBIT, hour: 18.6, at: [] },
  { kind: 'rey', cam: ORBIT, hour: 18.6, at: [146] },
]
const results = [], messages = []
// The page answers before its room server listens. Wait for the room, or the first requests fail with a 502.
const roomBy = Date.now() + 90000
for (;;) {
  const ok = await fetch(new URL('presence', base), { signal: AbortSignal.timeout(3000) }).then(r => r.ok, () => false)
  if (ok) break
  if (Date.now() > roomBy) throw new Error('the room server did not answer within 90 s')
  await new Promise(r => setTimeout(r, 300))
}
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes.split(',')) {
    const phone = size === 'phone', gfx = phone ? 2 : 3
    const page = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: phone, hasTouch: phone,
      ...phone ? { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36' } : {},
    })
    page.on('pageerror', e => messages.push({ size, kind: 'pageerror', text: e.stack || e.message }))
    page.on('console', m => { if (['warning', 'error'].includes(m.type())) messages.push({ size, kind: m.type(), text: m.text() }) })
    const url = new URL('?capture=1&autoplay=1&world=alpine.894493~terrain.alpineRevision=2,terrain.alpineAscent=1,terrain.alpineGeomorph=1,terrain.alpineRelief=4&gfx=' + gfx + '&vehicle=buggy-syn3h&bots=0&daydream=0&room=ride831' + Date.now(), base)
    await page.goto(url.href, { timeout: 120000, waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 150000 })
    const info = await page.evaluate(async gfx => {
      const { game: g, params: p } = mira
      g.quality.setAuto(false); g.quality.setLevel(gfx)
      p.set('gfx.quality', gfx); p.set('sun.dayLength', 0); p.set('sun.spatialScale', 0)
      p.set('bots.keepCount', true); p.set('bots.count', 0)
      await g.beginCapture({ seed: 'ride831' })
      window.step831 = async n => {
        for (let i = 0; i < n; i++) { g.stepFrame(1000 / 60); if (i % 8 === 0) await g.renderer.backend.device.queue.onSubmittedWorkDone() }
      }
      window.shot831 = () => {
        const cv = document.createElement('canvas'); cv.width = innerWidth; cv.height = innerHeight
        cv.getContext('2d').drawImage(g.renderer.domElement, 0, 0, cv.width, cv.height)
        return cv.toDataURL().split(',')[1]
      }
      window.beam831 = () => {
        let beam = null
        g.scene.traverseVisible(o => { if (o.isMesh && o.material?.name === 'arrival-beam') beam = o })
        return beam
      }
      return { webgpu: !!g.renderer.backend.device, quality: p.get('gfx.quality').value, seed: p.get('world.seed')?.value }
    }, gfx)
    console.log(size, JSON.stringify(info))
    if (!info.webgpu || info.quality !== gfx) throw new Error('unexpected rendering path')
    await page.evaluate(() => step831(240))
    for (const take of TAKES) {
      const rows = await page.evaluate(async ({ kind, cam, hour, at }) => {
        const { game: g, params: p } = mira
        p.set('camera.mode', cam); p.set('sun.timeOfDay', hour); g.input.external.brakes = true
        await step831(30)
        if (!mira.swapVehicle(kind) || !mira.player.kind.startsWith(kind)) throw new Error('swap failed: ' + kind)
        const rows = []
        let done = 0
        const row = tag => {
          const beam = beam831(), eye = g.camera.position
          rows.push({
            tag, png: shot831(), held: mira.materialize.isMaterializing(mira.player), column: beam ? beam.userData.arrival.column ?? 'no fix' : null, release: beam?.userData.arrival.release,
            eyeFromAxis: beam ? Math.hypot(eye.x - beam.position.x, eye.z - beam.position.z) : null, radius: beam?.scale.x, eye: eye.toArray(),
          })
        }
        for (const f of at) {
          await step831(f - done); done = f
          row('f' + f)
        }
        await step831(240 - done)
        return rows
      }, take)
      for (const { png, ...row } of rows) {
        const name = [size, take.kind, take.cam === RIDE ? 'ride' : 'orbit', 'h' + take.hour, row.tag].join('-')
        writeFileSync(join(out, name + '.png'), Buffer.from(png, 'base64'))
        results.push({ name, ...row })
        console.log(name, JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
  writeFileSync(join(out, 'shots-831.json'), JSON.stringify({ results, messages }, null, 2))
  console.log('messages', messages.length, JSON.stringify(messages.slice(0, 5)).slice(0, 1500))
}
