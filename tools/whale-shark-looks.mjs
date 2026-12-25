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
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5617/', out = '/tmp/mira-717/looks', what = 'stills,clips', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const want = new Set(what.split(','))
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('whale-shark-looks: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

const world = flags.find(f => f.startsWith('--world='))?.split('=')[1] ?? 'archipelago.7'
const tag = world === 'archipelago.7' ? '' : `${world.split('.')[0]}-`
const url = `${base}?autoplay=1&vehicle=hovercraft&world=${world}&gfx=4&daydream=0`
const DAY = 13.9, NIGHT = 22.6, DUSK = 19.7
const summary = { url, scenes: {}, files: [], errors: {} }

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone'
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(url)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.whaleSharks, null, { timeout: 300000 })
    await checkProfile(page, phone, 'whale-shark-looks')
    await endArrival(page)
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
    // The scene, found from the plan by computation: a cruising adult and a camera place 10 to
    // 14 m off it with the most clear water from every other member of its family.
    const scene = await page.evaluate(({ phone }) => {
      const s = window.mira, ws = s.whaleSharks, plan = ws.currentPlan(), t = s.terrain
      const sea = plan.sea, size = plan.size
      // Positions on the wrapping world: every member brought to its image nearest the subject.
      const near = (v, ref) => v - size * Math.floor((v - ref) / size + 0.5)
      let pick = null, pod = null, bestRoom = -1
      for (let fi = 0; fi < plan.families.length; fi++) {
        const fam = plan.families[fi]
        for (let k = 0; k < plan.cycle; k += 6) {
          const tt = k - fam.phase
          const all = fam.members.map((_, mi) => ws.poseAt(fi, mi, tt))
          if (!pod && all[0].mood === 'pod') {
            const leg = fam.legs.find(l => l.mood === 'pod' && k >= l.start + 30 && k < l.start + l.duration - 30)
            if (leg) {
              // The ring as it is: the members' mean place (round the seam) and spread. A meeting's
              // ring orbits off the stop, so the stop itself is not where to look.
              const ref = all[0]
              let mx = 0, my = 0, mz = 0
              for (const q of all) { mx += near(q.x, ref.x); my += q.y; mz += near(q.z, ref.z) }
              mx /= all.length; my /= all.length; mz /= all.length
              let r = 0
              for (const q of all) r = Math.max(r, Math.hypot(near(q.x, mx) - mx, near(q.z, mz) - mz))
              pod = { fi, t: tt, x: mx, z: mz, y: my, r }
            }
          }
          for (let mi = 0; mi < fam.members.length; mi++) {
            const p = all[mi]
            if (!fam.members[mi].adult || p.mood !== 'migrating' || p.y > sea - 4 || p.y < sea - 8 || p.speed < 3) continue
            if (sea - t.heightAt(p.x, p.z) < 22) continue
            const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw), rx = fz, rz = -fx
            for (const side of [1, -1]) for (const dist of phone ? [14, 16, 18] : [10, 12, 14]) {
              // Phone: well ahead and a little aside, so a portrait frame holds the whole body foreshortened.
              const c = phone
                ? { x: p.x + fx * dist * 0.6 + rx * side * dist * 0.8, y: p.y + 1.5, z: p.z + fz * dist * 0.6 + rz * side * dist * 0.8 }
                : { x: p.x + rx * side * dist, y: p.y + 1.5, z: p.z + rz * side * dist }
              // Room: from the camera to every other member, and from the line of sight to them.
              let room = Infinity
              for (let o = 0; o < all.length; o++) {
                if (o === mi) continue
                const q = { x: near(all[o].x, p.x), y: all[o].y, z: near(all[o].z, p.z) }
                room = Math.min(room, Math.hypot(q.x - c.x, q.y - c.y, q.z - c.z))
                // Distance from q to the segment camera to subject.
                const sx = p.x - c.x, sy = p.y - c.y, sz = p.z - c.z, L2 = sx * sx + sy * sy + sz * sz
                const u = Math.max(0, Math.min(1, ((q.x - c.x) * sx + (q.y - c.y) * sy + (q.z - c.z) * sz) / L2))
                room = Math.min(room, Math.hypot(q.x - c.x - sx * u, q.y - c.y - sy * u, q.z - c.z - sz * u) + 2)
              }
              if (room > bestRoom) { bestRoom = room; pick = { fi, mi, t: tt, p, length: fam.members[mi].length, cam: c } }
            }
          }
        }
      }
      return { pick, pod, sea, room: bestRoom }
    }, { phone })
    if (!scene.pick) throw new Error('no cruising adult found')
    summary.scenes[size] = scene
    console.log(`${size}: room ${scene.room.toFixed(1)} m; adult ${scene.pick.fi}/${scene.pick.mi} at t=${scene.pick.t.toFixed(1)} (${scene.pick.p.x.toFixed(1)}, ${scene.pick.p.y.toFixed(1)}, ${scene.pick.p.z.toFixed(1)}) len ${scene.pick.length.toFixed(1)}; pod ${scene.pod ? `${scene.pod.fi} at ${scene.pod.t.toFixed(1)}` : 'none'}`)
    // Hovercraft on the surface beside the shark; the camera framing for this size.
    await page.evaluate(({ pick, sea, phone }) => {
      const s = window.mira, V = s.game.camera.position.constructor
      window.V3 = V
      const p = pick.p
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
      const rx = fz, rz = -fx
      s.whaleSharks.holdClock(pick.t)

      const cam = new V(pick.cam.x, pick.cam.y, pick.cam.z)
      // The Hovercraft floats on the surface just beyond the shark from the camera, for scale.
      const ax = p.x - cam.x, az = p.z - cam.z, al = Math.hypot(ax, az) || 1
      s.player.teleport(new V(p.x + ax / al * 3, sea + 0.6, p.z + az / al * 3), p.yaw)
      // Tilted up a little so the surface, and the craft on it, sit in the top of the frame.
      // Phone: aim a little ahead of the body's centre so the head stays in the portrait frame.
      const look = phone ? new V(p.x + fx * 0.32 * pick.length, p.y + 1.2, p.z + fz * 0.32 * pick.length) : new V(p.x, p.y + 3.2, p.z)
      window.frameShark = () => s.camera.setCinematicPose(cam, look, phone ? 70 : 55)
    }, { pick: scene.pick, sea: scene.sea, phone })
    // Let the camera ease into its pose before anything is shot.
    await page.evaluate(() => window.frameShark())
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
      const path = `${out}/${tag}${name}-${size}.png`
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
    if (want.has('tint')) {
      // The owner's defaults (heavy, spots 1, sea tint) by day and by night, for comparing seas.
      await look({ hour: DAY, build: 2, spots: 1, hue: 2 }); await shoot('tint-day')
      await look({ hour: NIGHT, build: 2, spots: 1, hue: 2 }); await shoot('tint-night')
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
        // Just outside the ring and a little above it, looking across it: near members large,
        // the far side of the ring still inside the water's clarity.
        const cam = new V(pod.x + pod.r + 7, pod.y + 2.5, pod.z + 3)
        const look = new V(pod.x, pod.y - 0.5, pod.z)
        window.frameClip = () => s.camera.setCinematicPose(cam, look, 62)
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
      // The pod by day: the ring and its bubbles read best in sunlight under the surface.
      if (scene.pod) await clip('pod', DAY, scene.pod.t, scene.pod)
    }
    summary.errors[size] = errors
    console.log(`${size}: ${summary.files.filter(f => f.includes(`-${size}`)).length} files, errors ${errors.length}`)
    for (const e of errors.slice(0, 5)) console.log('  ' + e.slice(0, 300))
    await page.close()
  }
} finally { await browser.close() }
await writeFile(`${out}/summary.json`, JSON.stringify(summary, null, 1))
