/**
 * A scripted drive over and round meadow outcrops (#1033), in a real page with real key input. A report
 * for review, not a check: it says what the rock did to a Buggy, and fails only on a broken state.
 *
 *   node tools/meadow-outcrop-drive.mjs <out folder> --url=http://127.0.0.1:PORT/ [--seed=853714] [--at=x,z;x,z] [--legs=below,above,round]
 *
 * It needs a dev server of the checkout (it imports the game's modules in the page). Alpine with the
 * Sierra stamps, Buggy, level 3, WebGPU, by day. For each outcrop the Buggy is set down on the fall
 * line 12 m below the rock's edge, nose on the rock, and left to rest; W is held for 7 s, so it
 * meets the rock at the pace of a car pulling away, not flat out; then the brake is held for 4 s.
 * The same again from 12 m above the rock's edge, which drives it onto the top slab and off the face.
 * The first version of this (24 December 2026) held W for 14 s from 30 m: the Buggy was at 25 to
 * 44 m/s and tumbling on the open hillside before it met anything, which says nothing about a rock.
 *
 * Then once round it: from rest beside the rock, A, D, W and Shift are pressed toward points on a ring
 * 5 m off the rock's edge, at 6 to 10 m/s. Across the face the ring closes to 2.4 m, because that is
 * where the loose blocks lie and the wheels are to go over them. The edge is the rock standing out of
 * the ground, read from the shape the game collides with, so the same lap is driven round an outcrop
 * of any build. Wheel and body contacts are counted on every physics step.
 *
 * To run it on a build that lacks this file, copy it into that checkout's tools folder. It imports
 * only modules the older outcrops have too.
 *
 * One line per leg. A leg fails when the drive did not happen (the Buggy never came within 2.5 m of
 * the rock, or did not finish the lap), when it sat low at the middle of the rock (it is inside the
 * rock), when it went under the ground, when a value was not finite, or when a safety net moved it.
 * Everything else (how far up it got, whether it tipped, how fast it left, what it touched) is
 * reported for a person to read.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-1033/drive', ...flags] = process.argv.slice(2)
const opt = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const base = opt('url', 'http://127.0.0.1:5233/').replace(/\/*$/, '/')
const seed = Number(opt('seed', '853714'))
const sites = opt('at', '851.9,-643.0;-760.5,366.1;-558.8,846.9').split(';').map(p => p.split(',').map(Number))
const legs = opt('legs', 'below,above,round').split(',')
const RUN_UP = 12, HOLD_TICKS = 360, BRAKE_TICKS = 180, EVERY = 6
// The physics runs 50 steps a second. A lap is 100 to 160 m, so 60 s is far more than one takes.
const HZ = 50, LAP_TICKS = 60 * HZ
setTimeout(() => { console.log('meadow-outcrop-drive: deadline reached'); process.exit(2) }, 25 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const sierraSource = await readFile(new URL('../shared/alpineSierra.ts', import.meta.url), 'utf8')
const world = [...sierraSource.matchAll(/'([a-zA-Z]+\.[a-zA-Z]+)':\s*([-0-9.]+)/g)]
  .filter(m => m[1] !== 'sun.timeOfDay').map(m => `${m[1]}=${m[2]}`).join(',')

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
let bad = 0
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
  const errors = [], nets = []
  page.on('pageerror', e => errors.push(e.message))
  // src/core/rescueLog.ts: any net that moves the player's vehicle says so on the console.
  page.on('console', m => { const t = m.text(); if (/safety net moved/i.test(t)) nets.push(t.slice(0, 200)) })
  await page.goto(`${base}?world=alpine.${seed}~${world}&autoplay=1&vehicle=buggy&daydream=0&gfx=3&room=drive1033-${Date.now().toString(36)}`)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  const ticks = async n => {
    const from = await page.evaluate(() => window.mira.game.tick)
    await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
  }
  // The entry's materialisation owns the vehicle until it ends, and undoes a teleport made before then.
  await ticks(30)
  await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.player.object.visible, null, { timeout: 120000 })
  await ticks(30)
  await page.evaluate(() => {
    const { params, game } = window.mira
    game.quality.setAuto(false); game.quality.setLevel(3)
    params.set('bots.keepCount', true); params.set('bots.count', 0)
    params.set('sun.dayLength', 0); params.set('sun.timeOfDay', 11)
  })

  /** Once round the rock, steered by key presses. Returns what the Buggy met. */
  const lap = async (site, shot) => {
    const start = await page.evaluate(({ site, HZ }) => {
      const m = window.mira, V = m.game.camera.position.constructor, E = m.game.camera.rotation.constructor
      const ground = (x, z) => m.terrain.heightAt(x, z)
      // The outcrop drawer's own list of solid things: this rock, and every loose stone with a collider.
      const solids = m.terrain.outcroppings.solidSpecs
      const rock = solids.find(o => 'archetype' in o.item && Math.hypot(o.item.x - site.x, o.item.z - site.z) < 2)
      if (!rock) return null
      const stones = solids.filter(o => 'kind' in o.item && Math.hypot(o.item.x - site.x, o.item.z - site.z) < 45)
      const it = rock.item, turn = new E(it.pitch, it.yaw, it.roll, 'YXZ'), pos = rock.geometry.getAttribute('position'), shown = []
      for (let i = 0; i < pos.count; i++) {
        const v = new V(pos.getX(i) * it.sx, pos.getY(i) * it.sy, pos.getZ(i) * it.sz).applyEuler(turn)
        if (it.y + v.y > ground(it.x + v.x, it.z + v.z)) shown.push([it.x + v.x, it.z + v.z])
      }
      if (!shown.length) return null
      const gap = (x, z) => { let d = Infinity; for (const q of shown) d = Math.min(d, (q[0] - x) ** 2 + (q[1] - z) ** 2); return Math.sqrt(d) }
      // Angles are measured from straight downhill. The ring is the outermost place at each angle
      // that is as near to the rock as asked.
      const TAU = Math.PI * 2, N = 96, side = [-site.down[1], site.down[0]]
      const spot = (a, r) => [site.x + (site.down[0] * Math.cos(a) + side[0] * Math.sin(a)) * r, site.z + (site.down[1] * Math.cos(a) + side[1] * Math.sin(a)) * r]
      const ring = []
      for (let i = 0; i < N; i++) {
        const a = i / N * TAU, front = Math.min(a, TAU - a) * 180 / Math.PI
        const off = 2.4 + 2.6 * Math.max(0, Math.min(1, (front - 50) / 30))
        let r = 50
        while (r > 0.5 && gap(...spot(a, r)) > off) r -= 0.25
        ring.push(r)
      }
      const radius = a => { const f = ((a / TAU) % 1 + 1) % 1 * N, i = Math.floor(f) % N; return ring[i] + (ring[(i + 1) % N] - ring[i]) * (f - Math.floor(f)) }
      const angle = (x, z) => Math.atan2((x - site.x) * side[0] + (z - site.z) * side[1], (x - site.x) * site.down[0] + (z - site.z) * site.down[1])
      // Rest beside the rock, on the level, and set off toward the face.
      const a0 = Math.PI / 2, from = spot(a0, radius(a0)), next = spot(a0 - 0.2, radius(a0 - 0.2))
      m.player.teleport(new V(from[0], ground(from[0], from[1]) + 1, from[1]), Math.atan2(-(next[0] - from[0]), -(next[1] - from[1])))
      m.game.input.external.brakes = true
      const L = window.__lap = {
        going: false, done: false, turned: 0, last: a0, ticks: 0, lapTicks: 0, stopped: 0, longestStop: 0, moved: false,
        nearest: Infinity, nearestFront: Infinity, least: 1, lowest: Infinity, fastest: 0, inBand: 0, sum: 0, finite: true, startSpeed: null, startUpright: null,
        wheelRock: 0, wheelStone: 0, bodyRock: 0, bodyStone: 0, airborne: 0, touched: new Set(),
      }
      const fwd = new V(), up = new V()
      /** Whether a collider's surface is under this point, within 8 cm. */
      const under = (c, q) => { if (!c) return false; const t = c.castRay({ origin: { x: q.x, y: q.y + 0.5, z: q.z }, dir: { x: 0, y: -1, z: 0 } }, 0.6, true); return t >= 0 && Math.abs(t - 0.5) < 0.08 }
      const touching = (a, b) => { let hit = false; m.game.world.contactPair(a, b, f => { for (let i = f.numContacts() - 1; i >= 0; i--) if (f.contactDist(i) < 0.01) hit = true }); return hit }
      L.system = {
        postPhysics() {
          if (!L.going || L.done) return
          const o = m.player.object, body = m.player.body, at = body.translation(), v = body.linvel(), speed = Math.hypot(v.x, v.y, v.z)
          up.set(0, 1, 0).applyQuaternion(o.quaternion)
          L.ticks++
          if (![at.x, at.y, at.z, speed, up.y].every(Number.isFinite)) { L.finite = false; L.done = true; return }
          L.least = Math.min(L.least, up.y); L.lowest = Math.min(L.lowest, at.y - ground(at.x, at.z))
          L.fastest = Math.max(L.fastest, speed); L.sum += speed; if (speed >= 6 && speed <= 10) L.inBand++
          if (speed > 3) L.moved = true
          L.stopped = L.moved && speed < 0.5 ? L.stopped + 1 : 0
          L.longestStop = Math.max(L.longestStop, L.stopped)
          const a = angle(at.x, at.z)
          let step = L.last - a; if (step > Math.PI) step -= TAU; if (step < -Math.PI) step += TAU
          L.turned += step; L.last = a
          const front = Math.abs(a) < 50 * Math.PI / 180
          let wheels = 0, onRock = false, onStone = false
          for (const w of m.player.wheelEffects) {
            if (!w.grounded) continue
            wheels++
            const d = gap(w.point.x, w.point.z)
            L.nearest = Math.min(L.nearest, d); if (front) L.nearestFront = Math.min(L.nearestFront, d)
            if (under(rock.collider, w.point)) onRock = true
            for (const o of stones) if (Math.hypot(o.item.x - w.point.x, o.item.z - w.point.z) < o.item.radius && under(o.collider, w.point)) { onStone = true; L.touched.add(o) }
          }
          if (!wheels) L.airborne++
          let hitRock = false, hitStone = false
          for (let i = 0; i < body.numColliders(); i++) {
            const c = body.collider(i)
            m.game.world.contactPairsWith(c, other => {
              if (rock.collider && other.handle === rock.collider.handle) { if (touching(c, other)) hitRock = true; return }
              const o = stones.find(q => q.collider && q.collider.handle === other.handle)
              if (o && touching(c, other)) { hitStone = true; L.touched.add(o) }
            })
          }
          L.wheelRock += onRock; L.wheelStone += onStone; L.bodyRock += hitRock; L.bodyStone += hitStone
          if (L.turned >= TAU) { L.done = true; L.lapTicks = L.ticks }
        },
      }
      m.game.add(L.system)
      /** The keys a driver would hold now to reach the ring a little way ahead. */
      L.keys = () => {
        const o = m.player.object, v = m.player.body.linvel(), w = m.player.body.angvel(), speed = Math.hypot(v.x, v.z)
        const at = o.position, a = angle(at.x, at.z), ahead = a - (4 + speed * 0.3) / Math.max(6, radius(a)), to = spot(ahead, radius(ahead))
        fwd.set(0, 0, -1).applyQuaternion(o.quaternion)
        const f = Math.hypot(fwd.x, fwd.z) || 1, dx = to[0] - at.x, dz = to[1] - at.z
        // Right of the nose is positive. The turn already under way counts for a fifth of a second.
        const miss = Math.atan2((-fwd.z * dx + fwd.x * dz) / f, (fwd.x * dx + fwd.z * dz) / f) + w.y * 0.2
        return { KeyA: miss < -0.06, KeyD: miss > 0.06, KeyW: speed < 7.6, ShiftLeft: speed > 9.2 }
      }
      L.begin = () => {
        const v = m.player.body.linvel(); up.set(0, 1, 0).applyQuaternion(m.player.object.quaternion)
        L.startSpeed = Math.hypot(v.x, v.y, v.z); L.startUpright = up.y
        L.last = angle(m.player.object.position.x, m.player.object.position.z)
        L.going = true; m.game.input.external.brakes = false
      }
      L.row = () => {
        const n = (q, d = 2) => Number.isFinite(q) ? +q.toFixed(d) : null
        return {
          lapDone: L.finite && L.turned >= TAU, roundDegrees: Math.round(L.turned * 180 / Math.PI), seconds: n((L.lapTicks || L.ticks) / HZ, 1),
          meanSpeed: n(L.sum / Math.max(1, L.ticks), 1), fastest: n(L.fastest, 1), shareAt6To10: n(L.inBand / Math.max(1, L.ticks)),
          closestWheelToRock: n(L.nearest), closestWheelToRockBelowFace: n(L.nearestFront),
          stepsWheelOnRock: L.wheelRock, stepsWheelOnStones: L.wheelStone, stepsBodyOnRock: L.bodyRock, stepsBodyOnStones: L.bodyStone,
          stonesTouched: L.touched.size, solidStonesNear: stones.filter(o => gap(o.item.x, o.item.z) < 8).length, stepsInTheAir: L.airborne,
          worstTiltDegrees: Math.round(Math.acos(Math.max(-1, Math.min(1, L.least))) * 180 / Math.PI), longestStopSeconds: n(L.longestStop / HZ, 1),
          lowestOverGround: n(L.lowest), finite: L.finite, startSpeed: n(L.startSpeed), startUpright: n(L.startUpright),
          ringMetres: [Math.min(...ring), Math.max(...ring)],
        }
      }
      return { ring: ring.length }
    }, { site, HZ })
    if (!start) return null
    await ticks(240)
    await page.evaluate(() => window.__lap.begin())
    const held = new Set()
    for (let t = 0; t < LAP_TICKS; t += 3) {
      const want = await page.evaluate(() => window.__lap.done ? null : window.__lap.keys())
      if (!want) break
      for (const [key, on] of Object.entries(want)) {
        if (on && !held.has(key)) { held.add(key); await page.keyboard.down(key) }
        if (!on && held.has(key)) { held.delete(key); await page.keyboard.up(key) }
      }
      await ticks(3)
    }
    for (const key of held) await page.keyboard.up(key)
    await page.screenshot({ path: shot })
    return page.evaluate(() => {
      const m = window.mira, L = window.__lap, row = L.row()
      L.done = true; m.game.remove(L.system); m.game.input.external.brakes = true
      return row
    })
  }

  for (const [k, [x, z]] of sites.entries()) {
    const site = await page.evaluate(async ({ x, z }) => {
      const s = window.mira
      const { plantAlpineOutcroppings } = await import('/src/world/terrain/outcropRecipes.ts')
      const { composeBands } = await import('/src/world/terrain/alpineCliffs/bands.ts')
      const { HeightSampler } = await import('/src/world/terrain/sampler.ts')
      const sampler = new HeightSampler(s.terrain.data)
      const piece = composeBands(sampler, plantAlpineOutcroppings(s.terrain.data, sampler)).find(p => Math.hypot(p.x - x, p.z - z) < 2)
      if (!piece) return null
      const d = 6, h = (a, b) => s.terrain.heightAt(a, b)
      const gx = (h(x + d, z) - h(x - d, z)) / (2 * d), gz = (h(x, z + d) - h(x, z - d)) / (2 * d), g = Math.hypot(gx, gz) || 1
      return { x: piece.x, z: piece.z, sx: piece.sx, sz: piece.sz, yaw: piece.yaw, top: piece.topY, ground: h(piece.x, piece.z), knob: piece.variant ?? 0, slope: g, down: [-gx / g, -gz / g] }
    }, { x, z })
    if (!site) { console.log(`DRIVE rock ${k + 1}: seed ${seed} has no outcrop at ${x}, ${z}`); bad = 1; continue }
    const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
    // The rock's footprint is an ellipse in its own frame; how far it reaches along the fall line.
    const lx = c * site.down[0] - s * site.down[1], lz = s * site.down[0] + c * site.down[1]
    const reach = 1 / Math.hypot(lx / site.sx, lz / site.sz)

    for (const [leg, sign] of [['from below', 1], ['from above', -1]]) {
      if (!legs.includes(leg.slice(5))) continue
      const from = [site.x + site.down[0] * sign * (reach + RUN_UP), site.z + site.down[1] * sign * (reach + RUN_UP)]
      await page.evaluate(({ from, site }) => {
        const m = window.mira, V = m.game.camera.position.constructor
        m.player.teleport(new V(from[0], m.terrain.heightAt(from[0], from[1]) + 1, from[1]), Math.atan2(-(site.x - from[0]), -(site.z - from[1])))
        m.game.input.external.brakes = true
        const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
        window.__trace = []
        window.__watch = () => {
          const at = m.player.object.position, v = m.player.body.linvel()
          const up = at.clone().set(0, 1, 0).applyQuaternion(m.player.object.quaternion).y
          const dx = at.x - site.x, dz = at.z - site.z, off = Math.hypot(dx, dz)
          // 1 on the footprint's edge, less inside it.
          const e = Math.hypot((c * dx - s * dz) / site.sx, (s * dx + c * dz) / site.sz)
          window.__trace.push({ x: at.x, y: at.y, z: at.z, over: at.y - m.terrain.heightAt(at.x, at.z), vy: v.y, speed: Math.hypot(v.x, v.y, v.z), up, off, e, toEdge: e > 1 ? off * (1 - 1 / e) : 0 })
        }
      }, { from, site })
      await ticks(240)
      await page.evaluate(() => { window.__watch(); window.mira.game.input.external.brakes = false })
      await page.keyboard.down('KeyW')
      for (let i = 0; i < HOLD_TICKS / EVERY; i++) { await ticks(EVERY); await page.evaluate(() => window.__watch()) }
      await page.keyboard.up('KeyW')
      await page.evaluate(() => { window.mira.game.input.external.brakes = true })
      for (let i = 0; i < BRAKE_TICKS / EVERY; i++) { await ticks(EVERY); await page.evaluate(() => window.__watch()) }
      await page.screenshot({ path: `${out}/drive-rock${k + 1}-${leg.replace(' ', '-')}.png` })
      const row = await page.evaluate(() => {
        const t = window.__trace, on = t.filter(p => p.e < 1), r = n => +n.toFixed(2)
        const first = t.findIndex(p => p.toEdge < 2.5)
        return {
          samples: t.length,
          finite: t.every(p => [p.x, p.y, p.z, p.vy, p.speed, p.up].every(Number.isFinite)),
          startFromEdge: r(t[0].toEdge), startSpeed: r(t[0].speed), startUpright: r(t[0].up),
          nearestToEdge: r(Math.min(...t.map(p => p.toEdge))),
          speedOnArrival: first < 0 ? null : r(t[first].speed),
          samplesOnTheRock: on.length,
          highestOnTheRock: on.length ? r(Math.max(...on.map(p => p.over))) : null,
          // Low at the middle of a rock that stands metres above its ground: the Buggy is inside it.
          samplesInsideTheRock: t.filter(p => p.e < 0.35 && p.over < 1.2).length,
          lowestOverGround: r(Math.min(...t.map(p => p.over))),
          fastest: r(Math.max(...t.map(p => p.speed))),
          fastestUpward: r(Math.max(...t.map(p => p.vy))), fastestDownward: r(Math.min(...t.map(p => p.vy))),
          leastUpright: r(Math.min(...t.map(p => p.up))),
          endFromEdge: r(t[t.length - 1].toEdge), endOnTheRock: t[t.length - 1].e < 1, endSpeed: r(t[t.length - 1].speed), endUpright: r(t[t.length - 1].up),
        }
      })
      const why = []
      if (!row.finite) why.push('a value was not finite')
      if (row.nearestToEdge > 2.5) why.push('it never reached the rock')
      if (row.samplesInsideTheRock) why.push('it sat inside the rock')
      if (row.lowestOverGround < -1.5) why.push('it went under the ground')
      if (Math.abs(row.startFromEdge - RUN_UP) > 3 || row.startSpeed > 0.5) why.push('it did not start at rest where it was put')
      if (why.length) bad = 1
      console.log(`DRIVE rock ${k + 1} at ${x}, ${z} (${site.knob ? 'knob' : 'old seat'}, crown ${(site.top - site.ground).toFixed(1)} m, widths ${(2 * site.sx).toFixed(1)} by ${(2 * site.sz).toFixed(1)} m, slope ${site.slope.toFixed(2)}) ${leg}: ${why.length ? 'FAULT ' + why.join('; ') : 'ok'} ${JSON.stringify(row)}`)
    }

    if (legs.includes('round')) {
      const netsBefore = nets.length
      const row = await lap(site, `${out}/drive-rock${k + 1}-round.png`)
      const why = []
      if (!row) why.push('the rock is not in the game\'s list of solid things')
      else {
        if (!row.finite) why.push('a value was not finite')
        if (!row.lapDone) why.push('it did not finish the lap')
        if (row.lowestOverGround < -1.5) why.push('it went under the ground')
        if (row.startSpeed > 0.5) why.push('it did not start at rest where it was put')
      }
      if (nets.length > netsBefore) why.push('a safety net moved it')
      if (why.length) bad = 1
      console.log(`DRIVE rock ${k + 1} at ${x}, ${z} (${site.knob ? 'knob' : 'old seat'}, slope ${site.slope.toFixed(2)}) round: ${why.length ? 'FAULT ' + why.join('; ') : 'ok'} nets ${nets.length - netsBefore} ${JSON.stringify(row)}`)
    }
  }
  console.log(`DRIVE page errors ${errors.length} ${JSON.stringify(errors.slice(0, 3))}; safety nets ${nets.length} ${JSON.stringify(nets.slice(0, 4))}`)
  if (errors.length || nets.length) bad = 1
} catch (e) {
  console.log(`DRIVE FAILED ${e.message.split('\n')[0]}`); bad = 1
} finally {
  await browser.close()
}
console.log(`DRIVE 1033 bad=${bad}`)
process.exit(bad)
