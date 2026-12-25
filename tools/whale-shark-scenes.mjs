/**
 * Issue 717: whale shark behaviour and tow captures for review. Not a check.
 *
 *   tools/heavy.sh node tools/whale-shark-scenes.mjs http://127.0.0.1:5617/ /tmp/out [tow,young,breach,laser,ram,curious,vents] [--phone|--desktop]
 *
 * Archipelago seed 7, by day. Every scene is found from the plan by computation, and the sharks'
 * clock is moved (whaleSharks.shiftClock) so the moment wanted is a few seconds ahead; the scene
 * then runs on game time, a frame shot every 4 ticks (15 a second of game time), the game paused
 * for each shot. Nothing starts on frame one: the vehicle is placed and settled, and the sharks
 * are already swimming, before the first recorded frame.
 *
 *   tow      a Hovercraft grapples an adult migrating toward a vent or cave mouth and is towed;
 *            the game's own chase camera
 *   young    a grapple fired at a young shark passes through it and flies on; side camera
 *   breach   hooked to an adult seconds before its breach: the cord holds and the vehicle is
 *            flung up with it; chase camera, then a wide side camera
 *   laser    Plasma Tag shots fired through an adult: no impact, no change of course; side camera
 *   ram      a Buggy driven into an adult underwater at 20 m/s: it glances off, the shark swims on
 *   curious  the family's curious adult leaves formation, visits the player and circles
 *   vents    a family gathered at a thermal vent, circling at different depths
 *
 * Each scene writes clip-<scene>-<size>.mp4, its middle frame, and trace-<scene>-<size>.json
 * (per frame: vehicle position and speed, the shark's position, speed and mood, cord state).
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5617/', out = '/tmp/mira-717/scenes', which = 'tow,young,breach,laser,ram,curious,vents,manta', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const scenes = which.split(',')
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('whale-shark-scenes: deadline reached, giving up'); process.exit(2) }, 55 * 60 * 1000).unref()

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = {}
try {
  for (const size of sizes) {
    const phone = size === 'phone'
    for (const scene of scenes) {
      const vehicle = scene === 'ram' ? 'buggy' : 'hovercraft'
      const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=${vehicle}&world=archipelago.7&gfx=4&daydream=0`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.whaleSharks, null, { timeout: 300000 })
      await checkProfile(page, phone, 'whale-shark-scenes')
      await endArrival(page)
      await page.evaluate(() => {
        const s = window.mira
        s.game.quality.setAuto(false)
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13.9)
        s.params.set('weather.storminess', 0)
        s.params.set('bungee.allowed', true); s.params.set('bungee.vehicles', true)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      })
      const ticks = async n => {
        const from = await page.evaluate(() => window.mira.game.tick)
        await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
      }
      await ticks(200)
      // Shared helpers in the page.
      await page.evaluate(() => {
        const s = window.mira, ws = s.whaleSharks, V = s.game.camera.position.constructor
        window.V3 = V
        const plan = () => ws.currentPlan()
        /** Find (family, member, room time) where `test(pose, fam, member)` first holds, scanning the cycle. */
        window.findShark = (test, step = 2) => {
          const p = plan()
          for (let fi = 0; fi < p.families.length; fi++) {
            const fam = p.families[fi]
            for (let k = 0; k < p.cycle; k += step) {
              for (let mi = 0; mi < fam.members.length; mi++) {
                const pose = ws.poseAt(fi, mi, k - fam.phase)
                if (test(pose, fam, mi, k)) return { fi, mi, t: k - fam.phase, pose, length: fam.members[mi].length }
              }
            }
          }
          return null
        }
        /** Move the sharks' clock so room time `t` is `lead` seconds ahead of now. */
        window.aimClock = (t, lead) => { ws.shiftClock(t - lead - (ws.clock.t - ws.clockShift)) }
        /** True when no member of another family is within `r` metres of family fi at room time t. */
        window.isolated = (fi, t, r) => {
          const p = plan(), size = p.size, me = ws.poseAt(fi, 0, t)
          for (let fj = 0; fj < p.families.length; fj++) {
            if (fj === fi) continue
            for (let mj = 0; mj < p.families[fj].members.length; mj++) {
              const q = ws.poseAt(fj, mj, t)
              const dx = q.x - me.x - size * Math.round((q.x - me.x) / size), dz = q.z - me.z - size * Math.round((q.z - me.z) / size)
              if (Math.hypot(dx, dz) < r) return false
            }
          }
          return true
        }
        window.trace = []
        window.sample = (fi, mi, label) => {
          const v = s.player.body.translation(), lv = s.player.body.linvel()
          const p = fi >= 0 ? ws.poseAt(fi, mi, ws.clock.t) : null
          const c = window.miraNet?.bungee?.mine ?? window.mira.bungee?.mine ?? null
          window.trace.push({
            label, tick: s.game.tick, t: +ws.clock.t.toFixed(3),
            vehicle: [+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)], vSpeed: +Math.hypot(lv.x, lv.y, lv.z).toFixed(2), vUp: +lv.y.toFixed(2),
            shark: p ? [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)] : null, sharkSpeed: p ? +p.speed.toFixed(2) : null, mood: p?.mood ?? null,
            cord: c ? (c.hook ? 'flying' : c.mover ? `shark ${c.mover.key}` : 'ground') : 'none',
          })
        }
        /** A camera beside shark (fi, mi), `side` metres off its flank, following it. */
        window.followSide = (fi, mi, side, lift, fov) => {
          const p = ws.poseAt(fi, mi, ws.clock.t)
          const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw)
          s.camera.setCinematicPose(new V(p.x + rx * side, p.y + lift, p.z + rz * side), new V(p.x, p.y + 0.5, p.z), fov)
        }
        window.chase = () => s.camera.clearCinematicPose?.(0)
      })
      const frames = []
      let n = 0
      const shoot = async (label, fi, mi, frame) => {
        await page.evaluate(({ label, fi, mi, frame }) => { if (frame) eval(frame); window.sample(fi, mi, label) }, { label, fi, mi, frame })
        await page.evaluate(() => window.mira.game.pause?.())
        const path = `${out}/${scene}-${size}-${String(n++).padStart(3, '0')}.png`
        await page.screenshot({ path })
        frames.push(path)
        await page.evaluate(() => window.mira.game.resume?.())
      }
      const film = async (seconds, fi, mi, frame, label = scene) => {
        for (let k = 0; k < seconds * 15; k++) { await ticks(4); await shoot(label, fi, mi, frame) }
      }
      const fov = phone ? 70 : 55
      let found = null
      if (scene === 'tow' || scene === 'breach') {
        // Tow: an adult migrating, 25 s before the end of its leg at a vent or cave mouth.
        // Breach: an adult 6 s before its breach.
        found = await page.evaluate(({ scene }) => {
          // (breach: the climb begins about 6 s into the recording)
          const ws = window.mira.whaleSharks, plan = ws.currentPlan()
          if (scene === 'breach') {
            for (let fi = 0; fi < plan.families.length; fi++) for (const e of plan.families[fi].events) {
              if (e.mood !== 'breach') continue
              const t = e.start - plan.families[fi].phase
              return { fi, mi: e.member, t: t - 6, pose: ws.poseAt(fi, e.member, t - 6) }
            }
            return null
          }
          for (let fi = 0; fi < plan.families.length; fi++) {
            const fam = plan.families[fi]
            const legs = fam.legs
            for (let k = 0; k < legs.length; k++) {
              const leg = legs[k], next = legs[(k + 1) % legs.length]
              if (leg.kind !== 'travel' || next.mood !== 'gathering') continue
              const mi = fam.members.findIndex(m => m.adult)
              const t = leg.start + leg.duration - 25 - fam.phase
              return { fi, mi, t, pose: ws.poseAt(fi, mi, t) }
            }
          }
          return null
        }, { scene })
        if (!found) throw new Error(`${scene}: nothing found`)
        // Hovercraft on the surface beside the shark's path, a little ahead, settled before anything.
        await page.evaluate(f => {
          const s = window.mira, V = window.V3, p = f.pose, sea = s.whaleSharks.currentPlan().sea
          window.aimClock(f.t, 0)
          const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
          s.player.teleport(new V(p.x + fz * 6 + fx * 6, sea + 0.6, p.z - fx * 6 + fz * 6), p.yaw)
        }, found)
        await ticks(60)
        // Hook it from close range, then let the tow take up before recording.
        const ok = await page.evaluate(({ fi, mi }) => {
          const s = window.mira, ws = s.whaleSharks, b = window.miraNet?.bungee ?? null
          if (!b) return 'no bungee'
          for (let a = 0; a < 6 && !b.mine; a++) {
            const p = ws.poseAt(fi, mi, ws.physicsTime()), v = s.player.body.translation()
            b.launch([p.x - v.x, p.y + 0.8 - v.y, p.z - v.z])
          }
          return b.mine ? 'launched' : 'refused'
        }, found)
        await ticks(90)
        // Breach: reeled in short, as a player holding the reel would be, so the shark climbs
        // past the craft from beside it: the vertical yank.
        if (scene === 'breach') await page.evaluate(() => { const c = window.miraNet?.bungee?.mine; if (c?.mover) c.rest = 2 })
        await ticks(scene === 'breach' ? 60 : 0)
        const tied = await page.evaluate(() => Boolean(window.miraNet?.bungee?.mine?.mover))
        console.log(`${scene} ${size}: hook ${ok}, tied ${tied}`)
        // Underwater, off the shark's flank and tracking it: the shark, the cord and the craft on
        // the surface above in one frame. A breach is filmed wider, to hold the launch.
        if (scene === 'breach') await film(10, found.fi, found.mi, `window.followSide(${found.fi}, ${found.mi}, 30, 3, ${fov + 10})`)
        else await film(12, found.fi, found.mi, `window.followSide(${found.fi}, ${found.mi}, -20, 3, ${fov})`)
      } else if (scene === 'young') {
        found = await page.evaluate(() => window.findShark((p, fam, mi, k) => !fam.members[mi].adult && p.mood === 'migrating' && p.y > window.mira.whaleSharks.currentPlan().sea - 7 && window.isolated(fam.index, k - fam.phase, 70)))
        if (!found) throw new Error('young: nothing found')
        await page.evaluate(f => {
          const s = window.mira, V = window.V3, p = f.pose, sea = s.whaleSharks.currentPlan().sea
          window.aimClock(f.t, 3)
          const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw)
          s.player.teleport(new V(p.x + rx * 12, sea + 0.6, p.z + rz * 12), p.yaw + Math.PI / 2)
        }, found)
        await ticks(120)
        await film(1, found.fi, found.mi, `window.followSide(${found.fi}, ${found.mi}, -14, 1.5, ${fov})`)
        await page.evaluate(({ fi, mi }) => {
          const s = window.mira, ws = s.whaleSharks, v = s.player.body.translation(), p = ws.poseAt(fi, mi, ws.physicsTime())
          window.miraNet?.bungee?.launch([p.x - v.x, p.y - v.y, p.z - v.z])
        }, found)
        await film(4, found.fi, found.mi, `window.followSide(${found.fi}, ${found.mi}, -14, 1.5, ${fov})`)
      } else if (scene === 'laser' || scene === 'ram') {
        found = await page.evaluate(() => window.findShark((p, fam, mi, k) => fam.members[mi].adult && p.mood === 'migrating' && p.y > window.mira.whaleSharks.currentPlan().sea - 7 && window.isolated(fam.index, k - fam.phase, 70)))
        if (!found) throw new Error(`${scene}: nothing found`)
        await page.evaluate(({ f, scene }) => {
          const s = window.mira, V = window.V3, p = f.pose, sea = s.whaleSharks.currentPlan().sea
          window.aimClock(f.t, 3)
          const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw), fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
          // Laser: on the surface beside it. Ram: a Buggy at the shark's depth, 30 m off its flank and ahead.
          if (scene === 'laser') s.player.teleport(new V(p.x + rx * 14, sea + 0.6, p.z + rz * 14), p.yaw - Math.PI / 2)
          else s.player.teleport(new V(p.x + rx * 30 + fx * 18, p.y, p.z + rz * 30 + fz * 18), p.yaw - Math.PI / 2)
        }, { f: found, scene })
        await ticks(scene === 'ram' ? 10 : 120)
        if (scene === 'ram') {
          // Already moving before the first frame: 20 m/s at where the shark will be in 1.5 s.
          await page.evaluate(({ fi, mi }) => {
            const s = window.mira, ws = s.whaleSharks, v = s.player.body.translation()
            const p = ws.poseAt(fi, mi, ws.clock.t + 1.5)
            const d = Math.hypot(p.x - v.x, p.y - v.y, p.z - v.z) || 1
            s.player.body.setLinvel({ x: (p.x - v.x) / d * 20, y: (p.y - v.y) / d * 20, z: (p.z - v.z) / d * 20 }, true)
          }, found)
          await ticks(4)
          await film(5, found.fi, found.mi, `window.followSide(${found.fi}, ${found.mi}, -18, 3, ${fov})`)
        } else {
          for (let k = 0; k < 5; k++) {
            await page.evaluate(({ fi, mi }) => {
              const s = window.mira, ws = s.whaleSharks, net = window.miraNet
              const p = ws.poseAt(fi, mi, ws.physicsTime()), v = s.player.body.translation()
              const shot = net.lasers.aim(s.player.body, net.clock?.now?.() ?? 0)
              const d = Math.hypot(p.x - v.x, p.y - v.y, p.z - v.z) || 1
              shot.d = [(p.x - v.x) / d, (p.y - v.y) / d, (p.z - v.z) / d]
              net.lasers.spawn(net.id, shot, 0)
            }, found)
            await film(1, found.fi, found.mi, `window.followSide(${found.fi}, ${found.mi}, -16, 2, ${fov})`)
          }
        }
      } else if (scene === 'curious') {
        found = await page.evaluate(() => {
          const ws = window.mira.whaleSharks, plan = ws.currentPlan()
          for (let fi = 0; fi < plan.families.length; fi++) for (const e of plan.families[fi].events) {
            if (e.mood !== 'curious') continue
            const t = e.start - plan.families[fi].phase
            return { fi, mi: e.member, t, pose: ws.poseAt(fi, e.member, t) }
          }
          return null
        })
        if (!found) throw new Error('curious: nothing found')
        // The player waits on the surface 35 m off the family, before the visit begins.
        await page.evaluate(f => {
          const s = window.mira, V = window.V3, p = f.pose, sea = s.whaleSharks.currentPlan().sea
          window.aimClock(f.t, 5)
          const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw)
          s.player.teleport(new V(p.x + rx * 35, sea + 0.6, p.z + rz * 35), p.yaw)
        }, found)
        await ticks(120)
        // From under the player, looking out toward the family, so the visitor comes to the camera.
        await film(14, found.fi, found.mi, `(() => { const s = window.mira, V = window.V3, v = s.player.body.translation(), p = s.whaleSharks.poseAt(${found.fi}, ${found.mi}, s.whaleSharks.clock.t); s.camera.setCinematicPose(new V(v.x, v.y - 5, v.z), new V(p.x, p.y, p.z), ${fov}) })()`)
      } else if (scene === 'manta' || scene === 'mantaday') {
        // An adult beside a manta under the same light (the art guide's gold standard): night,
        // or by day for 'mantaday'.
        await page.evaluate(night => window.mira.params.set('sun.timeOfDay', night ? 22.6 : 13.9), scene === 'manta')
        const spots = await page.evaluate(() => {
          const ws = window.mira.whaleSharks, plan = ws.currentPlan(), out = []
          plan.families.forEach((f, fi) => { for (let k = 0; k < plan.cycle && out.length < 120; k += 40) { const p = ws.poseAt(fi, 0, k - f.phase); if (p.mood === 'migrating') out.push([p.x, p.y, p.z]) } })
          return out
        })
        let manta = null
        for (const at of spots) {
          await page.evaluate(at => {
            const s = window.mira, V = window.V3
            s.player.teleport(new V(at[0], s.whaleSharks.currentPlan().sea + 0.6, at[2]), 0)
            s.camera.setCinematicPose(new V(at[0], at[1], at[2]), new V(at[0] + 10, at[1], at[2]), 60)
          }, at)
          await ticks(40)
          const mantas = await page.evaluate(() => {
            const out = []
            window.mira.game.scene.traverse(o => {
              if (o.name !== 'abyssal-mantas' || !o.geometry.instanceCount) return
              const a = o.geometry.getAttribute('faunaAt').array
              for (let i = 0; i < o.geometry.instanceCount; i++) out.push([a[i * 4], a[i * 4 + 1], a[i * 4 + 2]])
            })
            return out
          })
          for (const m of mantas) {
            found = await page.evaluate(m => window.findShark((p, fam, mi) => fam.members[mi].adult && Math.hypot(p.x - m[0], p.y - m[1], p.z - m[2]) < 22, 2), m)
            if (found) { manta = m; break }
          }
          if (manta) break
        }
        if (!manta) throw new Error('manta: no adult passes within 45 m of any manta near the routes')
        await page.evaluate(({ f }) => {
          const s = window.mira, V = window.V3
          s.whaleSharks.holdClock(f.t)
          // Mantas circle on their own clock, so each framing finds the manta nearest the shark now.
          window.frameManta = () => {
            const p = s.whaleSharks.poseAt(f.fi, f.mi, s.whaleSharks.clock.t)
            let m = null, best = Infinity
            s.game.scene.traverse(o => {
              if (o.name !== 'abyssal-mantas' || !o.geometry.instanceCount) return
              const a = o.geometry.getAttribute('faunaAt').array
              for (let i = 0; i < o.geometry.instanceCount; i++) {
                const d = Math.hypot(a[i * 4] - p.x, a[i * 4 + 1] - p.y, a[i * 4 + 2] - p.z)
                if (d < best) { best = d; m = [a[i * 4], a[i * 4 + 1], a[i * 4 + 2]] }
              }
            })
            if (!m) m = [p.x + 10, p.y, p.z]
            const cx = (p.x + m[0]) / 2, cy = (p.y + m[1]) / 2, cz = (p.z + m[2]) / 2
            const dx = m[0] - p.x, dz = m[2] - p.z, d = Math.hypot(dx, dz) || 1
            const back = Math.max(12, Math.hypot(dx, m[1] - p.y, dz) * 0.8 + 6)
            s.camera.setCinematicPose(new V(cx - dz / d * back, cy + 2, cz + dx / d * back), new V(cx, cy, cz), 60)
            window.mantaGap = best
          }
        }, { f: found })
        await page.evaluate(() => window.frameManta())
        await ticks(120)
        await film(1, found.fi, found.mi, 'window.frameManta()')
        console.log(`manta ${size}: shark to manta ${(await page.evaluate(() => window.mantaGap)).toFixed(1)} m`)
      } else if (scene === 'vents') {
        found = await page.evaluate(() => window.findShark((p, fam, mi) => p.mood === 'gathering', 10))
        if (!found) throw new Error('vents: nothing found')
        const leg = await page.evaluate(f => {
          const plan = window.mira.whaleSharks.currentPlan(), fam = plan.families[f.fi]
          const tau = ((f.t + fam.phase) % plan.cycle + plan.cycle) % plan.cycle
          const l = fam.legs.find(l => l.mood === 'gathering' && tau >= l.start && tau < l.start + l.duration)
          return l ? { x: l.x, y: l.y, z: l.z, r: l.ringR } : null
        }, found)
        await page.evaluate(({ f, leg }) => {
          const s = window.mira, V = window.V3, sea = s.whaleSharks.currentPlan().sea
          window.aimClock(f.t + 40, 0)
          s.player.teleport(new V(leg.x + leg.r + 30, sea + 0.6, leg.z), 0)
        }, { f: found, leg })
        await ticks(120)
        await film(10, found.fi, found.mi, `window.mira.camera.setCinematicPose(new window.V3(${leg.x + leg.r + 9}, ${leg.y + 4}, ${leg.z + 4}), new window.V3(${leg.x}, ${leg.y - 3}, ${leg.z}), ${fov})`)
      }
      const trace = await page.evaluate(() => window.trace)
      await writeFile(`${out}/trace-${scene}-${size}.json`, JSON.stringify({ scene, size, found, errors, trace }, null, 1))
      const list = `${out}/list-${scene}-${size}.txt`
      await writeFile(list, frames.map(f => `file '${f}'\nduration 0.0667`).join('\n'))
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-r', '15', `${out}/clip-${scene}-${size}.mp4`])
      const keep = Math.floor(frames.length / 2)
      for (let k = 0; k < frames.length; k++) if (k !== keep) await rm(frames[k])
      await rm(list)
      const ups = trace.map(t => t.vUp)
      report[`${scene}-${size}`] = { frames: frames.length, still: frames[keep], maxUp: Math.max(...ups), cords: [...new Set(trace.map(t => t.cord))], moods: [...new Set(trace.map(t => t.mood))], errors: errors.length }
      console.log(`${scene} ${size}: ${JSON.stringify(report[`${scene}-${size}`])}`)
      await page.close()
    }
  }
} finally { await browser.close() }
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
