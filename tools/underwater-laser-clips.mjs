/**
 * Issue 733: clips of tag and Thunder shots under water, for review (not a check).
 *
 *   tools/heavy.sh node tools/underwater-laser-clips.mjs http://127.0.0.1:5617/ /tmp/out [fire,impact,down,up] [--phone|--desktop] [--tag=before] [--day]
 *
 * Archipelago seed 8526, the owner's #732 pose (a Hovercraft in its sub form 25 m down at 717.4,
 * -25.7, 788.7), nose to -z, at Cinematic. Each scene places the vehicle, lets it settle for a
 * second and a half off camera (nothing starts on the first frame), then films on game time at 15
 * frames a second, the game paused for each frame:
 *   fire:   three tag shots and then one Thunder shot straight ahead, under water.
 *   impact: the same aimed at the seabed 12 m ahead.
 *   down:   from the surface, a tag shot and a Thunder shot down into the sea (a crossing in).
 *   up:     from 5 m down, a tag shot and a Thunder shot up out of the sea (a crossing out).
 * `--day` shoots at solar hour 13.9; otherwise at night, 1.86.
 *
 * Writes clip-<tag>-<scene>-<time>-<size>.mp4, its middle frame, and a trace per clip of every
 * shot in flight on every frame (position, speed, under water or not).
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5617/', out = '/tmp/mira-733/clips', scenesArg = 'fire,impact,down,up', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const tag = flags.find(f => f.startsWith('--tag='))?.split('=')[1] ?? 'now'
const day = flags.includes('--day')
const time = day ? 'day' : 'night'
const scenes = scenesArg.split(',')
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('underwater-laser-clips: deadline reached'); process.exit(2) }, 50 * 60 * 1000).unref()

const V0 = { x: 717.4, y: -25.7, z: 788.7 }
const report = {}
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone'
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=hovercraft&world=archipelago.8526&daydream=0`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet, null, { timeout: 300000 })
    await checkProfile(page, phone, 'underwater-laser-clips')
    await endArrival(page)
    await page.evaluate(({ hour }) => {
      const s = window.mira
      s.game.quality.setAuto(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', hour)
      s.params.set('weather.storminess', 0)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    }, { hour: day ? 13.9 : 1.86 })
    await page.evaluate(() => window.mira.game.quality.setLevel(4))
    await page.waitForFunction(() => window.mira.game.quality.governor.level === 4 && !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
    const ticks = async n => {
      const from = await page.evaluate(() => window.mira.game.tick)
      await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
    }
    for (const scene of scenes) {
      // Where the vehicle sits and where the camera looks, per scene. Nose to -z throughout.
      const setup = await page.evaluate(({ scene, V0, phone }) => {
        const s = window.mira, V = s.game.camera.position.constructor, t = s.terrain
        const surface = t.liquidHeightAt?.(V0.x, V0.z) ?? 0
        const v = scene === 'down' ? { x: V0.x, y: surface + 1.2, z: V0.z } : scene === 'up' ? { x: V0.x, y: surface - 5, z: V0.z } : { ...V0 }
        // Fire direction: ahead; at the bed 12 m ahead; down into the sea; up out of it.
        const bed = t.heightAt(v.x, v.z - 12)
        const aim = scene === 'impact' ? [0, bed - v.y, -12] : scene === 'down' ? [0, -0.45, -0.9] : scene === 'up' ? [0, 0.5, -0.87] : [0, 0, -1]
        const len = Math.hypot(...aim); const d = aim.map(a => a / len)
        // Look at the middle of what the shots do: their run ahead, the bed, or the surface crossing.
        const look = scene === 'impact' ? { x: v.x, y: (v.y + bed) / 2, z: v.z - 8 } : scene === 'fire' ? { x: v.x, y: v.y, z: v.z - 12 } : { x: v.x, y: surface, z: v.z - 6 }
        const back = phone ? 1.25 : 1
        const cam = scene === 'down' ? { x: v.x - 12 * back, y: surface + 0.8, z: look.z + 3 }
          : scene === 'up' ? { x: v.x - 12 * back, y: surface - 2.5, z: look.z + 3 }
          : { x: v.x - 16 * back, y: v.y + 2, z: look.z + 4 }
        window.placeShooter = () => s.player.teleport(new V(v.x, v.y, v.z), 0)
        window.frameShots = () => s.camera.setCinematicPose(new V(cam.x, cam.y, cam.z), new V(look.x, look.y, look.z), phone ? 72 : 58)
        window.fireShot = (red) => window.miraNet.fire(d, undefined, red ? 'red' : undefined)
        window.shotTrace = []
        window.sampleShots = (frame) => {
          const lasers = window.miraNet.lasers
          const shots = (lasers?.shots ?? []).map(p => ({ red: !!p.red, under: !!p.under, pos: [+p.pos.x.toFixed(2), +p.pos.y.toFixed(2), +p.pos.z.toFixed(2)], speed: +p.vel.length().toFixed(2) }))
          const b = s.player.body.translation()
          window.shotTrace.push({ frame, tick: s.game.tick, vehicle: [+b.x.toFixed(2), +b.y.toFixed(2), +b.z.toFixed(2)], shots, motes: lasers?.moteCount ?? null })
        }
        window.placeShooter()
        window.frameShots()
        return { v, d, surface, bed }
      }, { scene, V0, phone })
      // Settle off camera: a second and a half, placed again half way so it holds the pose.
      await ticks(45)
      await page.evaluate(() => { window.placeShooter(); window.frameShots() })
      await ticks(45)
      const frames = []
      // Shots at these frames (15 a second): tag, tag, tag, then Thunder; two for the crossings.
      const plan = scene === 'down' || scene === 'up' ? { 3: false, 33: true } : { 3: false, 12: false, 21: false, 36: true }
      const total = scene === 'down' || scene === 'up' ? 75 : 90
      for (let k = 0; k < total; k++) {
        if (k in plan) await page.evaluate(red => window.fireShot(red), plan[k])
        await ticks(4)
        await page.evaluate(k => { window.frameShots(); window.sampleShots(k); window.mira.game.pause?.() }, k)
        const path = `${out}/${tag}-${scene}-${time}-${size}-${String(k).padStart(3, '0')}.png`
        await page.screenshot({ path })
        frames.push(path)
        await page.evaluate(() => window.mira.game.resume?.())
      }
      const name = `${tag}-${scene}-${time}-${size}`
      const list = `${out}/${name}.txt`
      await writeFile(list, frames.map(f => `file '${f}'\nduration 0.0667`).join('\n'))
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-r', '15', `${out}/clip-${name}.mp4`])
      const keep = Math.floor(frames.length / 2)
      for (let k = 0; k < frames.length; k++) if (k !== keep) await rm(frames[k])
      await rm(list)
      const trace = await page.evaluate(() => window.shotTrace)
      await writeFile(`${out}/trace-${name}.json`, JSON.stringify({ setup, trace }, null, 1))
      const speeds = { underTag: new Set(), underRed: new Set(), airTag: new Set(), airRed: new Set() }
      for (const f of trace) for (const p of f.shots) speeds[(p.under ? 'under' : 'air') + (p.red ? 'Red' : 'Tag')].add(p.speed)
      report[name] = { frames: frames.length, still: frames[keep], errors: errors.length, speeds: Object.fromEntries(Object.entries(speeds).map(([k, v]) => [k, [...v].slice(0, 4)])), firstVehicle: trace[0]?.vehicle }
      console.log(name, JSON.stringify(report[name]))
    }
    await page.close()
  }
} finally { await browser.close() }
await writeFile(`${out}/report-${tag}-${time}.json`, JSON.stringify(report, null, 1))
