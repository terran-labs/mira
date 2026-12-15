/**
 * Issue 717: the whale shark look variants for the owner's question card. A capture for review,
 * not a check.
 *
 *   tools/heavy.sh node tools/whale-shark-looks.mjs http://127.0.0.1:5617/ /tmp/out [stills,clips] [--phone|--desktop]
 *
 * One fixed pose, Archipelago seed 7: an adult chosen by computation from the plan (cruising
 * 4 to 8 m down, over water more than 22 m deep, already under way), its clock held so every
 * variant shows the same animal in the same place, with a Hovercraft floating on the surface
 * beside it for scale. The camera is underwater 12 m off the shark: broadside at desktop
 * 1280x720, three quarters from the front at phone 390x844 (a portrait frame cannot hold a
 * broadside 14 m body at a distance the water's clarity allows).
 *
 * Stills (each at both sizes):
 *   build-0 true to life, build-1 long and elegant, build-2 heavy          (day, cyan, spots 1)
 *   spots-0.6 sparse, spots-1 true to life, spots-1.6 dense                (day, build 0, cyan)
 *   glow-0 the sea life's cyan, glow-1 moonlight white, glow-2 sea tint    (night, build 0, spots 1)
 * Clips (8 s at 15 frames a second of the sharks' clock; already moving on frame one):
 *   swim: the family cruising past the fixed camera at dusk
 *   pod: a family circled up as a pod, from beside the ring
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const [base = 'http://127.0.0.1:5617/', out = '/tmp/mira-717/looks', what = 'stills,clips', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const want = new Set(what.split(','))
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('whale-shark-looks: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

const url = `${base}?autoplay=1&vehicle=hovercraft&world=archipelago.7&gfx=4&daydream=0`
const DAY = 13.9, NIGHT = 22.6, DUSK = 19.7
const summary = { url, scenes: {}, files: [], errors: {} }

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone'
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 }, deviceScaleFactor: phone ? 2 : 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(url)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.whaleSharks, null, { timeout: 300000 })
    await page.evaluate(() => {
      const s = window.mira
      s.game.quality.setAuto(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0)
      s.params.set('weather.storminess', 0)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    })
    const ticks = async n => {
      const from = await page.evaluate(() => window.mira.game.tick)
      await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
    }
    await ticks(240)
    // The scene, found from the plan by computation.
    const scene = await page.evaluate(() => {
      const s = window.mira, ws = s.whaleSharks, plan = ws.currentPlan(), t = s.terrain
      const sea = plan.sea
      let pick = null, pod = null
      for (let fi = 0; fi < plan.families.length && !(pick && pod); fi++) {
        const fam = plan.families[fi]
        for (let mi = 0; mi < fam.members.length; mi++) {
          if (!fam.members[mi].adult) continue
          for (let k = 0; k < plan.cycle; k += 4) {
            const p = ws.poseAt(fi, mi, k - fam.phase)
            if (!pick && p.mood === 'migrating' && p.y < sea - 4 && p.y > sea - 8 && p.speed > 3 && sea - t.heightAt(p.x, p.z) > 22) pick = { fi, mi, t: k - fam.phase, p, length: fam.members[mi].length }
            if (!pod && p.mood === 'pod') {
              const leg = fam.legs.find(l => l.mood === 'pod' && (k >= l.start + 30) && k < l.start + l.duration - 30)
              if (leg) pod = { fi, mi, t: k - fam.phase, x: leg.x, z: leg.z, y: leg.y, r: leg.ringR }
            }
            if (pick && pod) break
          }
        }
      }
      return { pick, pod, sea }
    })
    if (!scene.pick) throw new Error('no cruising adult found')
    summary.scenes[size] = scene
    console.log(`${size}: adult ${scene.pick.fi}/${scene.pick.mi} at t=${scene.pick.t.toFixed(1)} (${scene.pick.p.x.toFixed(1)}, ${scene.pick.p.y.toFixed(1)}, ${scene.pick.p.z.toFixed(1)}) len ${scene.pick.length.toFixed(1)}; pod ${scene.pod ? `${scene.pod.fi} at ${scene.pod.t.toFixed(1)}` : 'none'}`)
    // Hovercraft on the surface beside the shark; the camera framing for this size.
    await page.evaluate(({ pick, sea, phone }) => {
      const s = window.mira, V = s.game.camera.position.constructor
      window.V3 = V
      const p = pick.p
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
      const rx = fz, rz = -fx
      s.whaleSharks.holdClock(pick.t)

      // Broadside at desktop; three quarters from ahead at phone. Of the candidate places, the
      // one with the most room from every family member (a formation puts adults 5 to 15 m to
      // either side), so the camera is never inside another shark.
      const fam = s.whaleSharks.currentPlan().families[pick.fi]
      const others = fam.members.map((_, mi) => s.whaleSharks.poseAt(pick.fi, mi, pick.t)).filter((_, mi) => mi !== pick.mi)
      const room = c => Math.min(...others.map(o => Math.hypot(o.x - c.x, o.y - c.y, o.z - c.z)), 1e9)
      const candidates = []
      for (const sideSign of [1, -1]) for (const dist of [12, 10, 14]) for (const lift of [1.5, 0.5, 2.5]) {
        candidates.push(phone
          ? new V(p.x + fx * dist * 0.7 + rx * sideSign * dist * 0.75, p.y + lift, p.z + fz * dist * 0.7 + rz * sideSign * dist * 0.75)
          : new V(p.x + rx * sideSign * dist, p.y + lift, p.z + rz * sideSign * dist))
      }
      let cam = candidates[0]
      for (const c of candidates) if (room(c) > room(cam)) cam = c
      window.cameraRoom = room(cam)
      // The Hovercraft floats on the surface beyond the shark from the camera, for scale.
      const ax = p.x - cam.x, az = p.z - cam.z, al = Math.hypot(ax, az) || 1
      s.player.teleport(new V(p.x + ax / al * 6 - fx * 2, sea + 0.6, p.z + az / al * 6 - fz * 2), p.yaw)
      // Tilted up a little so the surface, and the craft on it, sit in the top of the frame.
      const look = new V(p.x, p.y + 3.2, p.z)
      window.frameShark = () => s.camera.setCinematicPose(cam, look, phone ? 62 : 55)
    }, { pick: scene.pick, sea: scene.sea, phone })
    await ticks(300)
    if (flags.includes('--debug')) {
      const d = await page.evaluate(() => {
        const s = window.mira, ws = s.whaleSharks, c = s.game.camera.position, v = s.player.body.translation()
        const lods = ws.meshes.slice(0, 3).map(m => ({ n: m.geometry.instanceCount, at: Array.from(m.geometry.getAttribute('sharkAt').array.slice(0, 8)) }))
        return { camera: [c.x, c.y, c.z], vehicle: [v.x, v.y, v.z], held: ws.held, lods, sphere: ws.meshes[0].geometry.boundingSphere?.radius ?? null }
      })
      console.log('DEBUG', JSON.stringify(d), 'pick', JSON.stringify(scene.pick.p))
      await page.evaluate(() => window.frameShark())
      for (const n of [10, 60, 240]) {
        await ticks(n)
        const c = await page.evaluate(() => { const c = window.mira.game.camera; return { p: [c.position.x, c.position.y, c.position.z], fov: c.fov, near: c.near } })
        console.log('CAMERA after', n, JSON.stringify(c))
      }
      await page.screenshot({ path: `${out}/debug-${size}.png` })
    }
    const shoot = async (name) => {
      await page.evaluate(() => { window.frameShark(); window.mira.game.pause?.() })
      await page.waitForTimeout(250)
      const path = `${out}/${name}-${size}.png`
      await page.screenshot({ path })
      summary.files.push(path)
      await page.evaluate(() => window.mira.game.resume?.())
      return path
    }
    const look = async (o) => {
      await page.evaluate(o => {
        const s = window.mira
        s.params.set('sun.timeOfDay', o.hour)
        s.params.set('water.whaleSharkBuild', o.build); s.params.set('water.whaleSharkSpots', o.spots); s.params.set('water.whaleSharkHue', o.hue)
      }, o)
      await ticks(90)
    }
    if (want.has('stills')) {
      for (const build of [0, 1, 2]) { await look({ hour: DAY, build, spots: 1, hue: 0 }); await shoot(`build-${build}`) }
      for (const spots of [0.6, 1, 1.6]) { await look({ hour: DAY, build: 0, spots, hue: 0 }); await shoot(`spots-${spots}`) }
      for (const hue of [0, 1, 2]) { await look({ hour: NIGHT, build: 0, spots: 1, hue }); await shoot(`glow-${hue}`) }
    }
    /** Eight seconds at 15 frames a second of the sharks' clock, from `at`; `pod` frames the ring, else the fixed shark camera. */
    const clip = async (name, hour, at, pod) => {
      await look({ hour, build: 0, spots: 1, hue: 0 })
      await page.evaluate(pod => {
        const s = window.mira, V = window.V3
        if (!pod) { window.frameClip = window.frameShark; return }
        const cam = new V(pod.x + pod.r + 14, pod.y + 3, pod.z)
        const look = new V(pod.x, pod.y, pod.z)
        window.frameClip = () => s.camera.setCinematicPose(cam, look, 60)
      }, pod ?? null)
      const frames = []
      for (let k = 0; k < 120; k++) {
        await page.evaluate(t => { window.mira.whaleSharks.holdClock(t); window.frameClip() }, at + k / 15)
        await ticks(1)
        await page.evaluate(() => window.mira.game.pause?.())
        const path = `${out}/${name}-${size}-${String(k).padStart(3, '0')}.png`
        await page.screenshot({ path })
        frames.push(path)
        await page.evaluate(() => window.mira.game.resume?.())
      }
      const list = `${out}/list-${name}-${size}.txt`
      await writeFile(list, frames.map(f => `file '${f}'\nduration 0.0667`).join('\n'))
      const mp4 = `${out}/clip-${name}-${size}.mp4`
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-r', '15', mp4])
      // Keep the middle frame as the clip's still.
      for (let k = 0; k < frames.length; k++) if (k !== 60) await rm(frames[k])
      await rm(list)
      summary.files.push(mp4, frames[60])
    }
    if (want.has('clips')) {
      // Swim past: the fixed camera, the adult 4 s before the held pose, so it crosses the frame.
      await clip('swim', DUSK, scene.pick.t - 4, null)
      if (scene.pod) await clip('pod', DUSK, scene.pod.t, scene.pod)
    }
    summary.errors[size] = errors
    console.log(`${size}: ${summary.files.filter(f => f.includes(`-${size}`)).length} files, errors ${errors.length}`)
    for (const e of errors.slice(0, 5)) console.log('  ' + e.slice(0, 300))
    await page.close()
  }
} finally { await browser.close() }
await writeFile(`${out}/summary.json`, JSON.stringify(summary, null, 1))
