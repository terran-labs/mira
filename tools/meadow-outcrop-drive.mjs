/**
 * A scripted drive at two meadow outcrops (#1033), in a real page with real key input. A report
 * for review, not a check: it says what the rock did to a Buggy, and fails only on a broken state.
 *
 *   node tools/meadow-outcrop-drive.mjs <out folder> --url=http://127.0.0.1:PORT/ [--seed=853714] [--at=851.9,-643.0;-558.8,846.9]
 *
 * It needs a dev server of the checkout (it imports the game's modules in the page). Alpine with the
 * Sierra stamps, Buggy, level 3, WebGPU, by day. For each outcrop the Buggy is set down on the fall
 * line 12 m below the rock's edge, nose on the rock, and left to rest; W is held for 6 s, so it
 * meets the rock at the pace of a car pulling away, not flat out; then the brake is held for 3 s.
 * The same again from 12 m above the rock's edge, which drives it onto the top slab and off the face.
 * The first version of this (24 December 2026) held W for 14 s from 30 m: the Buggy was at 25 to
 * 44 m/s and tumbling on the open hillside before it met anything, which says nothing about a rock.
 *
 * One line per leg. A leg fails when the Buggy never came within 2.5 m of the rock (the drive did
 * not happen), when it sat low at the middle of the rock (it is inside the rock), when it went
 * under the ground, when a value was not finite, or when a safety net moved it. Everything else
 * (how far up it got, whether it tipped, how fast it left) is reported for a person to read.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-1033/drive', ...flags] = process.argv.slice(2)
const opt = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const base = opt('url', 'http://127.0.0.1:5233/').replace(/\/*$/, '/')
const seed = Number(opt('seed', '853714'))
const sites = opt('at', '851.9,-643.0;-558.8,846.9').split(';').map(p => p.split(',').map(Number))
const RUN_UP = 12, HOLD_TICKS = 360, BRAKE_TICKS = 180, EVERY = 6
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
