/**
 * Issue 710, slice 2: the tall kelp nearest the owner's reef on Archipelago seed 8526, with an Omega
 * driven north through it, the stalk by its right front wheel. A capture for review, not a check.
 * Same timing and output as kelp-press-shots.mjs (frames, clip, trace); the camera stands 9 m east
 * of the kelp, 2 m up, looking at it. Trace `lean` is empty here: kelp bends by the sea wake.
 *
 *   tools/heavy.sh node tools/kelp-press-shots.mjs http://127.0.0.1:5613/ /tmp/out [after|before] [--phone|--desktop] [--webgl]
 *
 * `before` is the same build with `world.plantChain=0`: the soft reef as on beta v26.12.1409, drawn
 * by the sea wake and pressed to the keel. `after` is the jointed springs. Both: the Omega starts
 * 14 m south, already rolling north at about 2 m/s before the first frame (the filming rule: nothing
 * starts on frame one), drives into the coral, holds against it, then backs away. Frames are taken
 * from the owner's own camera (217.6, -57.6, 651.2, looking at his Omega's place), with the game
 * paused for each. Writes frames, a clip (clip-<size>.mp4 at 15 frames a second of game time)
 * and trace-<size>.json: per frame the Omega's position and speed and the coral's spring lean.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

/** The tall kelp (6 to 14 m) nearest the owner's reef, on open bed, from the running game. */
const findKelp = () => {
  const s = window.mira, life = s.terrain.seabed
  let best = null
  for (const bucket of life.kelpBuckets ?? []) for (const k of bucket) {
    if (k.height < 6 || k.height > 14) continue
    const d = Math.hypot(k.x - 208, k.z - 652)
    if (!best || d < best.d) best = { d, x: k.x, y: k.y, z: k.z, height: k.height, girth: k.girth }
  }
  return best
}

const [base = 'http://127.0.0.1:5613/', out = '/tmp/mira-710/shots', mode = 'after', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const webgl = flags.includes('--webgl')
await mkdir(out, { recursive: true })
// A hung page must not hold a heavy slot.
setTimeout(() => { console.log('kelp-press-shots: deadline reached, giving up'); process.exit(2) }, 20 * 60 * 1000).unref()

const chain = mode === 'before' ? '~world.plantChain=0' : ''
const url = `${base}?autoplay=1&vehicle=omega&world=archipelago.8526${chain}&gfx=4&daydream=0${webgl ? '&webgl=1' : ''}`

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone'
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    // The static server answers no POST (the game's own reports home): not the page's fault.
    page.on('console', m => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(url)
    // Entry done (the veil lifted and the arrival over): a pose set before it is put back at the pad.
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await page.evaluate(() => {
      const s = window.mira
      s.game.quality.setAuto(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13.9)
      s.params.set('weather.storminess', 0)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    })
    const ticks = async n => {
      const from = await page.evaluate(() => window.mira.game.tick)
      await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
    }
    await ticks(480)
    const ROOT = await page.evaluate(findKelp)
    if (!ROOT) throw new Error('no tall kelp found')
    console.log(`kelp ${JSON.stringify(ROOT)}`)
    // Start 16 m east of the root, nose west, and let it settle on the bed before rolling.
    await page.evaluate(root => {
      const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
      window.V3 = V
      // The stalk by the right front wheel, 1 m off the Omega's line, 14 m back.
      const x = root.x - 1, z = root.z - 14
      s.player.teleport(new V(x, t.heightAt(x, z) + 1.2, z), Math.PI)
      window.trace = []
      window.springLean = () => {
        const springs = t.benthic?.springs
        if (!springs) return null
        let best = null
        for (const e of springs.activeList ?? []) {
          const d = Math.hypot(e.x - root.x, e.z - root.z)
          if (d < 2 && (!best || d < best.d)) best = { d, lean: Math.hypot(e.lean.x, e.lean.z) }
        }
        return best ? +best.lean.toFixed(3) : 0
      }
      window.sample = (label) => {
        const p = s.player.body.translation(), v = s.player.body.linvel()
        window.trace.push({ label, tick: s.game.tick, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), speed: +Math.hypot(v.x, v.z).toFixed(2), lean: window.springLean() })
      }
      window.frame = () => {
        s.camera.setCinematicPose(new V(root.x + 9.5, root.y + 2.2, root.z - 0.4), new V(root.x - 1, root.y + root.height * 0.35, root.z - 0.4), 60)
      }
      /** Throttle toward `speed` m/s; negative backs up. */
      window.drive = (speed) => {
        clearInterval(window.driver)
        const input = s.game.input.external
        delete input.brakes; input.x = 0
        window.driver = setInterval(() => {
          const v = s.player.body.linvel(), now = Math.hypot(v.x, v.z)
          input.y = speed >= 0 ? Math.max(0, Math.min(1, (speed - now) * 0.6)) : -Math.max(0, Math.min(1, (-speed - now) * 0.6))
        }, 30)
      }
    }, ROOT)
    await ticks(120)
    const at = await page.evaluate(() => { const p = window.mira.player.body.translation(); return [p.x, p.y, p.z] })
    if (Math.hypot(at[0] - (ROOT.x - 1), at[2] - (ROOT.z - 14)) > 3) throw new Error(`not at the start: ${at}`)
    // Rolling before anything is recorded.
    await page.evaluate(() => window.drive(2))
    await ticks(150)
    const frames = []
    let n = 0
    const shoot = async (label, keep) => {
      await page.evaluate(() => { window.frame(); window.mira.game.pause?.() })
      await page.evaluate(label => window.sample(label), label)
      const path = `${out}/${mode}-${size}-${String(n++).padStart(3, '0')}${keep ? `-${label}` : ''}.png`
      await page.screenshot({ path })
      frames.push({ path, label, keep })
      await page.evaluate(() => window.mira.game.resume?.())
    }
    // In and against it (about 7 s), then back out and leave it (about 6 s): a frame every 4 ticks (15 a second of game time).
    const plan = [['approach', 2, 300, 'contact'], ['hold', 2, 120, 'pressed'], ['back', -2, 150, 'leaving'], ['after', 0, 240, 'recovered']]
    for (const [phase, speed, length, key] of plan) {
      await page.evaluate(sp => sp === 0 ? (clearInterval(window.driver), Object.assign(window.mira.game.input.external, { y: 0, brakes: true })) : window.drive(sp), speed)
      for (let k = 0; k < length; k += 4) {
        await ticks(4)
        await shoot(phase, k + 4 >= length ? key : '')
      }
    }
    const trace = await page.evaluate(() => window.trace)
    await writeFile(`${out}/trace-${mode}-${size}.json`, JSON.stringify({ url, mode, size, errors, trace }, null, 1))
    // The clip from every frame, the stills kept by name.
    const list = `${out}/list-${mode}-${size}.txt`
    await writeFile(list, frames.map(f => `file '${f.path}'\nduration 0.0667`).join('\n'))
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-r', '15', `${out}/clip-${mode}-${size}.mp4`])
    for (const f of frames) if (!f.keep) await rm(f.path)
    await rm(list)
    const leans = trace.map(t => t.lean ?? 0)
    console.log(`${mode} ${size}: ${frames.length} frames, peak lean ${Math.max(...leans)}, last lean ${leans.at(-1)}, furthest z ${Math.max(...trace.map(t => t.z))}, errors ${errors.length}`)
    for (const e of errors.slice(0, 5)) console.log('  ' + e)
    await page.close()
  }
} finally { await browser.close() }
