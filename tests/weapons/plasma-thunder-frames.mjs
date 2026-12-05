// Frames of Plasma Thunder's plasma look (#294), for judging it by eye, and a count of what the
// renderer built while charging and firing. Evidence, not a test of the look: it exits 1 only on
// a page error, a console error, or a shader or pipeline built in play.
//
// Per backend (WebGPU, WebGL 2) and size (desktop 1440x900, phone 390x844):
//   cockpit-<aim>-<charge>   from the driver's seat at 35 %, 75 % and 100 % charge, aiming
//                            straight ahead and up and to the right;
//   chase-<aim>-<charge>     from the chase camera behind the vehicle;
//   observer-<aim>-<charge>  from a fixed camera off to the side, as another player sees it;
//   burst-<shape>            a firework mid bloom, whole and enlarged.
// Each at night and by day (by day at full charge only). sun.spatialScale is 0 so the hour asked
// for is the hour where the vehicle stands.
// The same rig as fireworks-strips.mjs: a fixed world, offline, bots off.
//
//   MIRA_URL=http://127.0.0.1:<port>/ tools/heavy.sh node tests/weapons/plasma-thunder-frames.mjs [out dir]
//   MIRA_BACKENDS=webgpu,webgl2  MIRA_SIZES=desktop,phone  MIRA_LOOK=0 (the look switched off, for comparison)
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

assert.ok(process.env.MIRA_URL, 'MIRA_URL is required')
const base = process.env.MIRA_URL.replace(/\/+$/, '') + '/'
const out = process.argv[2] ?? '/tmp/pico/plasma-thunder-294'
const BACKENDS = (process.env.MIRA_BACKENDS ?? 'webgpu,webgl2').split(',')
const SIZES = (process.env.MIRA_SIZES ?? 'desktop,phone').split(',')
const look = process.env.MIRA_LOOK !== '0'
// Each time of day is its own entry: the hour is the world's, set in the link.
const WHEN = [['night', 22], ['day', 13]].filter(([k]) => !process.env.MIRA_HOURS || process.env.MIRA_HOURS.split(',').includes(k))
const tag = look ? '' : 'old-'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  for (const want of BACKENDS) for (const size of SIZES) for (const [when, hour] of WHEN) {
    const phone = size === 'phone'
    const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1440, height: 900 } })
    await context.routeWebSocket(/\/ws(?:\?|$)/, socket => socket.close())
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(`page: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error' && !/WebSocket|ERR_CONNECTION|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`) })
    const url = new URL(base)
    url.searchParams.set('world', `alpine.7~sun.dayLength=0,sun.spatialScale=0,sun.timeOfDay=${hour}`)
    url.searchParams.set('autoplay', '1')
    url.searchParams.set('room', `plasma-thunder-${Date.now()}`)
    if (want === 'webgl2') url.searchParams.set('webgl', '1')
    await page.goto(url.href)
    await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.game.input.suspended && window.miraNet?.bigRed && window.miraNet?.lasers?.fireworks && window.mira.game.tick > 60, null, { timeout: 180000 })
    const backend = await page.evaluate(() => window.mira.game.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2')
    const name = `${tag}${backend}-${size}-${when}`
    if (backend !== want) report.push(`${name}: asked for ${want}, the browser gave ${backend}`)
    await page.evaluate(look => {
      const s = window.mira, p = s.params
      p.set('gfx.auto', false); p.set('bots.count', 0); p.set('daydream.seconds', 0); p.set('thunder.plasmaLook', look)
      s.bots.remote = false
      window.miraNet.gear.select('red')
    }, look)
    await page.waitForTimeout(3000)
    const totals = () => page.evaluate(async () => {
      const line = (await import('/src/core/diagnosticShaders.ts')).shaderReportLines().find(l => l.startsWith('Whole session')) ?? ''
      const n = kind => Number(line.match(new RegExp(`${kind} ×(\\d+)`))?.[1] ?? NaN)
      return { builds: n('Node build'), pipelines: n('Render pipeline') }
    })

    // What the renderer builds in play: idle, then a real charge held to full and let go, and the
    // bolt's firework. Before anything below touches the camera or the interface.
    const start = await totals()
    await page.waitForTimeout(3000)
    const idle = await totals()
    const fired = await page.evaluate(async () => {
      const s = window.mira, red = window.miraNet.bigRed, charge = s.params.get('bigRed.charge').value
      const wait = sec => new Promise(r => { const until = s.game.time + sec; const f = () => s.game.time >= until ? r() : requestAnimationFrame(f); f() })
      s.game.input.external.fire = true; await wait(charge + 0.4)
      s.game.input.external.fire = false; await wait(0.2)
      return red.stats.sent
    })
    await page.waitForTimeout(8000)
    const after = await totals()
    const built = { idle: idle.builds - start.builds + idle.pipelines - start.pipelines, play: after.builds - idle.builds + after.pipelines - idle.pipelines }
    report.push(`${name}: built while idle ${built.idle}; while charging, firing and bursting ${built.play} (node builds ${after.builds - idle.builds}, pipelines ${after.pipelines - idle.pipelines}); shots sent ${fired}`)
    if (!(built.play === 0) || fired !== 1) failed = true

    // From here the script holds the charge and places the aim and the camera.
    await page.evaluate(() => {
      const s = window.mira, red = window.miraNet.bigRed
      for (const node of document.body.children) if (node.tagName !== 'CANVAS' && node.tagName !== 'SCRIPT') node.style.visibility = 'hidden'
      s.shell.closeMenu?.()
      red.fixedUpdate = () => { red.charge = window.__charge ?? -1 }
      const takeAim = red.takeAim.bind(red)
      red.takeAim = (body, o) => {
        const a = window.__aim
        if (!a) return takeAim(body, o)
        // Up and to the right of the vehicle's own nose.
        red.aim.set(a[0], a[1], -1).normalize().applyQuaternion(o.quaternion)
      }
      s.game.add({ update() {
        const c = window.__cam
        if (!c) return
        const o = s.player.object, at = v => o.position.clone().add(o.position.clone().set(...v).applyQuaternion(o.quaternion))
        s.game.camera.position.copy(at(c.eye)); s.game.camera.up.set(0, 1, 0); s.game.camera.lookAt(at(c.look)); s.game.camera.updateMatrixWorld()
      } })
    })
    const AIMS = { straight: [0, 0], upright: [0.55, 0.42] }
    const shoot = async file => { await page.waitForTimeout(700); await writeFile(`${out}/${name}-${file}.png`, await page.screenshot()) }
    for (const [view, mode, cam] of [['cockpit', 1, null], ['chase', 0, null], ['observer', 0, { eye: [9, 3.2, -1], look: [0, 1.6, -3] }]]) {
      await page.evaluate(([mode, cam]) => { window.mira.params.set('camera.mode', mode); window.__cam = cam }, [mode, cam])
      await page.waitForTimeout(1200)
      for (const [aim, [right, up]] of Object.entries(AIMS)) {
        // From the seat the driver turns their view to aim: the camera looks where the charge points.
        if (view === 'cockpit') {
          await page.evaluate(([right, up]) => {
            const s = window.mira, o = s.player.object
            const eye = s.game.camera.position.clone(), d = eye.clone().set(right, up, -1).normalize().applyQuaternion(o.quaternion)
            window.__aimWorld = d.toArray()
            const local = eye.clone().sub(o.position).applyQuaternion(o.quaternion.clone().invert())
            window.__cam = right || up ? { eye: local.toArray(), look: local.clone().add(local.clone().set(right, up, -1).normalize().multiplyScalar(20)).toArray() } : null
          }, [right, up])
        }
        await page.evaluate(a => { window.__aim = a }, [right, up])
        // By day one frame of each view, at full charge: the question there is only whether it shows.
        for (const charge of when === 'day' ? [1] : [0.35, 0.75, 1]) {
          await page.evaluate(c => { window.__charge = c }, charge)
          await shoot(`${view}-${aim}-${Math.round(charge * 100)}`)
        }
      }
      await page.evaluate(() => { window.__charge = -1; window.__cam = null })
    }

    // A firework mid bloom: the whole burst from 60 m, and its stars enlarged.
    await page.evaluate(() => {
      const F = window.miraNet.lasers.fireworks, update = F.update.bind(F)
      window.__freeze = on => { F.update = on ? () => {} : update }
      window.__step = seconds => { for (let t = 0; t < seconds - 1e-6; t += 1 / 120) update(Math.min(1 / 120, seconds - t)) }
      window.mira.params.set('camera.mode', 0)
    })
    {
      for (const [seed, shape] of [[0, 'peony'], [1, 'chrysanthemum'], [3, 'willow']]) {
        const mid = await page.evaluate(seed => {
          const s = window.mira, t = s.terrain, o = s.player.object
          const f = o.position.clone().set(0, 0, -1).applyQuaternion(o.quaternion).setY(0).normalize()
          const at = o.position.clone().addScaledVector(f, 60); at.y = t.heightAt(at.x, at.z) + 0.3
          const climb = s.params.get('thunder.flareHeight')?.value ?? 40
          const eye = at.clone().addScaledVector(f, -60); eye.y = Math.max(t.heightAt(eye.x, eye.z), o.position.y) + 3
          const local = v => v.clone().sub(o.position).applyQuaternion(o.quaternion.clone().invert()).toArray()
          window.__cam = { eye: local(eye), look: local(at.clone().setY(at.y + climb)) }
          window.__freeze(true)
          window.miraNet.lasers.fireworks.burst({ at, climb, ground: at.y - 0.3, colors: [{ r: 0.9, g: 0.08, b: 0.05 }, { r: 1, g: 0.75, b: 0.3 }], seed, heightAt: (x, z) => t.heightAt(x, z) })
          window.__step(1.75)
          // Where the burst's centre lands on the screen, for the enlarged frame.
          const p = at.clone().setY(at.y + climb)
          s.game.camera.position.copy(eye); s.game.camera.lookAt(p); s.game.camera.updateMatrixWorld()
          return true
        }, seed)
        assert.ok(mid)
        await page.waitForTimeout(400)
        await writeFile(`${out}/${name}-burst-${shape}.png`, await page.screenshot())
        const view = page.viewportSize(), w = Math.round(view.width / 3), h = Math.round(view.height / 3)
        const clip = { x: Math.round(view.width / 2 - w * 0.9), y: Math.round(view.height / 2 - h * 0.9), width: w, height: h }
        await writeFile(`${out}/${name}-burst-${shape}-detail.png`, await page.screenshot({ clip, scale: 'device' }))
        await page.evaluate(() => { window.__step(6); window.__freeze(false); window.__cam = null })
      }
    }
    report.push(`${name}: page and console errors ${errors.length}${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`)
    if (errors.length) failed = true
    await context.close()
  }
} finally {
  await browser.close()
}
console.log(report.join('\n'))
await writeFile(`${out}/${tag}report.txt`, report.join('\n') + '\n')
console.log(failed ? 'PLASMA THUNDER FRAMES: FAILED' : 'PLASMA THUNDER FRAMES OK')
process.exit(failed ? 1 : 0)
