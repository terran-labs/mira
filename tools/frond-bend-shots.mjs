/**
 * Bend captures (#229): the buggy driven through a meadow and through a kelp forest, to see
 * that plants lean the way it travels and stand back up. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/frond-bend-shots.mjs http://127.0.0.1:5613/ /tmp/out [grass,sea,grass-top,grass-chase,sea-close,sea-grass,sea-top,sea-chase,tuft,swap,approach,cost] [--phone|--desktop] [--brief] [--uncapped] [--headed]
 *
 * Each scenario drives two passes in different directions past one fixed camera, holding a
 * steady speed with the throttle, and takes a frame at set distances along each (the game is
 * paused for the instant of each screenshot, so a slow machine still catches the buggy where
 * it should be), then waits for the plants to recover. It prints the direction the grass
 * track recorded against the direction driven, the frame interval with the camera still, and
 * how many shader modules and pipelines were built during the drive (none is right). Both
 * 1440x900 and 390x844 by default. Writes shots-<size>.json beside the PNGs.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5613/', out = '/tmp/pico/frond-bend', list = 'grass,sea', ...flags] = process.argv.slice(2)
const uncapped = flags.includes('--uncapped')
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const planet = flags.find(f => f.startsWith('--planet='))?.split('=')[1] ?? 'archipelago'
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('frond-bend-shots: deadline reached, giving up'); process.exit(2) }, 42 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 60000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, t = s.terrain
  const V = s.game.camera.position.constructor
  window.V3 = V
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.frameStats = (ms = 3000) => new Promise(done => {
    const times = []; let last = performance.now(); const end = last + ms
    const tick = now => { times.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else { times.sort((a, b) => a - b); done({ frames: times.length, median: +times[times.length >> 1].toFixed(2), p90: +times[Math.floor(times.length * 0.9)].toFixed(2) }) } }
    requestAnimationFrame(tick)
  })
  /** Start the buggy at (x, z), nose along (dx, dz), `lift` above the ground. Its forward is -z turned by the heading. */
  window.startAt = (x, z, dx, dz, lift = 1) => s.player.teleport(new V(x, t.heightAt(x, z) + lift, z), Math.atan2(-dx, -dz))
  /** Flat stretches of dry ground, flattest first: each a centre with 16 m of level ground round it. */
  window.findMeadows = (want = 6) => {
    const sea = t.liquidHeightAt?.(0, 0) ?? -Infinity, p = s.player.body.translation()
    const found = []
    for (let r = 20; r < 900 && found.length < want * 3; r += 14) for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r
      const h = t.heightAt(x, z)
      if (t.liquidKindAt?.(x, z) || h < sea + 2.5 || h > sea + 30) continue
      let rough = 0
      for (let k = 0; k < 12; k++) {
        const b = (k / 12) * Math.PI * 2
        for (const d of [6, 12, 16]) {
          const qx = x + Math.cos(b) * d, qz = z + Math.sin(b) * d
          if (t.liquidKindAt?.(qx, qz)) rough += 100
          rough = Math.max(rough, Math.abs(t.heightAt(qx, qz) - h) / d)
        }
      }
      if (rough < 0.07 && !found.some(f => Math.hypot(f.x - x, f.z - z) < 40)) found.push({ x, z, rough, h })
    }
    return found.sort((a, b) => a.rough - b.rough).slice(0, want)
  }
  /** Plants of the ground cover drawn within `radius` of a point (the camera must be near it). */
  window.plantsNear = (x, z, radius = 9) => {
    let n = 0
    s.game.scene.traverse(o => {
      const a = o.geometry?.getAttribute?.('aOrigin')
      if (!a || !o.visible) return
      const count = Math.min(a.count, o.geometry.instanceCount ?? 0)
      for (let i = 0; i < count; i++) if (Math.hypot(a.getX(i) - x, a.getZ(i) - z) < radius) n++
    })
    return n
  }
  /** Hold `speed` m/s along the ground with the throttle, until stopDrive. */
  window.drive = (speed) => {
    clearInterval(window.driver)
    const input = s.game.input.external
    delete input.brakes; input.x = 0
    window.driver = setInterval(() => {
      const v = s.player.body.linvel()
      input.y = Math.max(0, Math.min(1, (speed - Math.hypot(v.x, v.z)) * 0.6))
    }, 8)
  }
  window.stopDrive = () => { clearInterval(window.driver); const input = s.game.input.external; input.y = 0; input.brakes = true }
  /** Every kelp plant drawn: its foot and height. */
  window.kelp = () => {
    const outList = []
    for (const e of t.seabed?.patches ?? []) {
      if (e.mesh.name !== 'seabed-kelp') continue
      const a = e.mesh.geometry.getAttribute('floraOrigin')
      for (let i = 0; i < a.count; i++) outList.push({ x: a.getX(i), y: a.getY(i), z: a.getZ(i), h: a.getW(i) })
    }
    return outList
  }
  /** The seagrass tuft with the most neighbours within 7 m, in water 3 to 9 m deep: the middle of a meadow. */
  window.findSeagrass = () => {
    // Near the kelp grove: a world's far side can be in night (the sun turns with the tile).
    const home = window.findGrove() ?? s.player.body.translation()
    const all = []
    for (const e of t.seabed?.patches ?? []) {
      if (e.mesh.name !== 'seabed-grass') continue
      const a = e.mesh.geometry.getAttribute('grassOrigin')
      for (let i = 0; i < a.count; i++) all.push({ x: a.getX(i), y: a.getY(i), z: a.getZ(i), h: 1.1 * a.getW(i) })
    }
    let best = null
    for (let i = 0; i < all.length; i += 2) {
      const k = all[i], depth = t.liquidHeightAt(k.x, k.z) - k.y
      if (depth < 3 || depth > 9 || Math.hypot(k.x - home.x, k.z - home.z) > 220) continue
      let near = 0
      for (const o of all) if (Math.hypot(o.x - k.x, o.z - k.z) < 7) near++
      if (!best || near > best.near) best = { ...k, near }
    }
    return best
  }
  /** The kelp plant with the most neighbours on level seabed: the middle of a grove. */
  window.findGrove = () => {
    const all = window.kelp()
    let best = null
    for (let i = 0; i < all.length; i++) {
      const k = all[i]
      if (k.h < 3.5) continue
      let near = 0, spread = 0
      for (const o of all) {
        const d = Math.hypot(o.x - k.x, o.z - k.z)
        if (d < 9) { near++; spread = Math.max(spread, Math.abs(o.y - k.y)) }
      }
      const score = near - spread * 3
      if (!best || score > best.score) best = { ...k, near, spread, score }
    }
    return best
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: !flags.includes('--headed') && !uncapped,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', ...(uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [])] })
try {
  for (const size of sizes) {
    const phone = size === 'phone', report = {}
    for (const name of list.split(',')) {
      const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=${planet}&seed=1&gfx=4`)
      await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
      await checkProfile(page, phone, 'frond-bend-shots')
      await endArrival(page)
      await page.evaluate(helpers)
      await page.evaluate(() => {
        const s = window.mira
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.timeOfDay', 13); s.params.set('sun.dayLength', 0)
        s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
        window.hideUi()
      })
      if (name === 'cost') {
        // What the kelp costs: a still camera on the bed where kelp is densest, at High and at
        // Medium, with water.kelpDetail at 0 (every kelp plain) and at its default, by turns,
        // five samples each. On a build without that setting both columns are the same thing.
        const view = await page.evaluate(() => {
          const s = window.mira, V = window.V3, all = window.kelp()
          let best = null
          for (let i = 0; i < all.length; i += 2) {
            const k = all[i]
            let n = 0, sx = 0, sz = 0
            for (const o of all) if (Math.hypot(o.x - k.x, o.z - k.z) < 70) { n++; sx += o.x; sz += o.z }
            if (!best || n > best.n) best = { ...k, n, tx: sx / n, tz: sz / n }
          }
          if (!best) return null
          const d = Math.hypot(best.tx - best.x, best.tz - best.z) || 1
          // Looking through the grove toward its middle, from just above the bed.
          s.camera.setCinematicPose(new V(best.x, best.y + 2.5, best.z), new V(best.x + (best.tx - best.x) / d * 30, best.y + 4, best.z + (best.tz - best.z) / d * 30), 60)
          return { kelp: all.length, within70: best.n, at: [best.x, best.y, best.z].map(n => +n.toFixed(1)), hasSetting: !!s.params.get('water.kelpDetail') }
        })
        console.log(`cost ${size} view ${JSON.stringify(view)}`)
        const rows = []
        if (view) for (const [quality, label] of [[3, 'High'], [2, 'Medium']]) {
          await page.evaluate((q) => window.mira.params.set('gfx.quality', q), quality)
          await ticks(page, 360)
          const samples = { plain: [], full: [] }
          for (let round = 0; round < 5; round++) for (const [key, metres] of [['plain', 0], ['full', null]]) {
            await page.evaluate((metres) => {
              const p = window.mira.params.get('water.kelpDetail')
              if (p) window.mira.params.set('water.kelpDetail', metres ?? p.def.default)
            }, metres)
            await ticks(page, 45)
            samples[key].push(await page.evaluate(async () => {
              const f = await window.frameStats(2000), m = window.mira.game.performance
              let near = 0
              window.mira.game.scene.traverse(o => { if (o.name === 'seabed-kelp-detail' && o.visible) near += o.geometry.instanceCount })
              return { ms: f.median, p90: f.p90, triangles: m.triangles, draws: m.drawCalls, kelpInDetail: near }
            }))
          }
          for (const key of ['plain', 'full']) {
            const ms = samples[key].map(x => x.ms).sort((a, b) => a - b)
            const row = { size, quality: label, kelp: key, triangles: samples[key].map(x => x.triangles), draws: samples[key].map(x => x.draws), kelpInDetail: samples[key][0].kelpInDetail, frameMsMedian: ms[2], frameMsRange: [ms[0], ms[4]] }
            rows.push(row)
            console.log(`cost ${JSON.stringify(row)}`)
          }
        }
        report[name] = { view, rows, errors: errors.slice(0, 8) }
        await page.close()
        continue
      }
      if (name === 'approach') {
        // A camera moved toward one kelp plant from 50 m to 28 m, a frame every 2 m: the
        // plant changing form across the detail distance, as a player nearing it would see.
        // Then, at 39 m (inside the change), the same view with shadows on kelp turned off
        // (a look at the speckle on the stalks) and two frames a moment apart at night.
        const shots = []
        const plant = await page.evaluate(() => window.findGrove())
        const pose = (back) => page.evaluate(({ g, back }) => {
          const s = window.mira, t = s.terrain, V = window.V3
          if (window.approachWay === undefined) {
            let best = null
            for (let i = 0; i < 16; i++) {
              const a = i / 16 * Math.PI * 2
              let top = -Infinity
              for (let k = 1; k <= 10; k++) top = Math.max(top, t.heightAt(g.x + Math.cos(a) * 5 * k, g.z + Math.sin(a) * 5 * k))
              if (!best || top < best.top) best = { a, top }
            }
            window.approachWay = best
          }
          const w = window.approachWay, y = Math.max(Math.min(t.liquidHeightAt(g.x, g.z) - 0.8, g.y + g.h * 0.5 + 1), w.top + 0.8)
          s.camera.setCinematicPose(new V(g.x + Math.cos(w.a) * back, y, g.z + Math.sin(w.a) * back), new V(g.x, g.y + g.h * 0.5, g.z), 24)
        }, { g: plant, back })
        const counts = () => page.evaluate(() => {
          let whole = 0, changing = 0
          window.mira.game.scene.traverse(o => {
            if (o.name !== 'seabed-kelp-detail' || !o.visible) return
            const spin = o.geometry.getAttribute('floraSpin')
            for (let i = 0; i < o.geometry.instanceCount; i++) if (spin.getW(i) === 0) whole++; else changing++
          })
          return { whole, changing, triangles: window.mira.game.performance.triangles }
        })
        const shoot = async (label) => {
          const path = `${out}/approach-${size}-${label}.png`
          await page.screenshot({ path })
          shots.push(path)
          console.log(`approach ${size} ${label} ${JSON.stringify(await counts())}`)
        }
        if (plant) {
          await pose(50)
          await ticks(page, 420)
          for (let back = 50; back >= 28; back -= 2) {
            await pose(back)
            await ticks(page, 90)
            await shoot(`${String(50 - back).padStart(2, '0')}-at-${back}m`)
          }
          await pose(12)
          await ticks(page, 240)
          await shoot('stalks-12m-shadowed')
          await page.evaluate(() => window.mira.game.scene.traverse(o => { if (o.name.startsWith('seabed-kelp')) { o.receiveShadow = false; o.material.needsUpdate = true } }))
          await ticks(page, 240)
          await shoot('stalks-12m-unshadowed')
          await page.evaluate(() => window.mira.params.set('sun.timeOfDay', 23))
          await pose(39)
          await ticks(page, 420)
          await shoot('night-39m-a')
          await ticks(page, 6)
          await shoot('night-39m-b')
        }
        report[name] = { plant, shots, errors: errors.slice(0, 8) }
        for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
        await page.close()
        continue
      }
      if (name === 'swap') {
        // The kelp's change of form at water.kelpDetail metres: one plant from 34 m, just
        // inside that distance, drawn plain and then in full, from the same place. What
        // differs between the two frames is what a player could see change as they approach.
        const shots = []
        const plant = await page.evaluate(() => {
          const s = window.mira, t = s.terrain, V = window.V3, g = window.findGrove()
          if (!g) return null
          const back = 34, y = Math.min(t.liquidHeightAt(g.x, g.z) - 0.8, g.y + g.h * 0.5 + 1)
          // Out along whichever way has the lowest bed between, so the bed does not hide the plant.
          let best = null
          for (let i = 0; i < 16; i++) {
            const a = i / 16 * Math.PI * 2
            let top = -Infinity
            for (let k = 1; k <= 8; k++) top = Math.max(top, t.heightAt(g.x + Math.cos(a) * back * k / 8, g.z + Math.sin(a) * back * k / 8))
            if (!best || top < best.top) best = { x: g.x + Math.cos(a) * back, z: g.z + Math.sin(a) * back, top }
          }
          s.camera.setCinematicPose(new V(best.x, Math.max(y, best.top + 0.8), best.z), new V(g.x, g.y + g.h * 0.5, g.z), 30)
          return g
        })
        // The camera's own move to a far pose takes a few seconds, and draws nothing meanwhile.
        if (plant) await ticks(page, 420)
        if (plant) for (const [label, metres] of [['plain', 0], ['full', null]]) {
          await page.evaluate((metres) => { const p = window.mira.params.get('water.kelpDetail'); if (p) window.mira.params.set('water.kelpDetail', metres ?? p.def.default) }, metres)
          await ticks(page, 240)
          await page.evaluate(() => window.mira.game.pause())
          const path = `${out}/swap-${size}-${label}.png`
          await page.screenshot({ path })
          await page.evaluate(() => window.mira.game.resume())
          const detailed = await page.evaluate(() => { let n = 0; window.mira.game.scene.traverse(o => { if (o.name === 'seabed-kelp-detail' && o.visible) n += o.geometry.instanceCount }); return n })
          shots.push(path)
          console.log(`swap ${size} ${label} ${JSON.stringify({ kelpInDetail: detailed })}`)
        }
        report[name] = { plant, shots, errors: errors.slice(0, 8) }
        await page.close()
        continue
      }
      // A scenario is a place (grass or sea) and a view of it: side (the default), top, chase
      // or, for grass, tuft (one plant, close, from the side). `grass-top`, `sea-chase`, ...
      const [place, view = 'side'] = name.split('-')
      let scene = null
      if (place === 'grass' || place === 'tuft') {
        // The densest of the flat places: the cover is only planted round the camera, so look at each.
        const meadows = await page.evaluate(() => window.findMeadows())
        let best = null
        for (const m of meadows) {
          await page.evaluate((m) => { const V = window.V3; window.mira.camera.setCinematicPose(new V(m.x, m.h + 5, m.z + 6), new V(m.x, m.h, m.z), 55) }, m)
          await ticks(page, 150)
          const plants = await page.evaluate((m) => window.plantsNear(m.x, m.z), m)
          if (!best || plants > best.plants) best = { ...m, plants }
        }
        if (best) scene = await page.evaluate(({ m, place, view }) => {
          const s = window.mira, t = s.terrain, V = window.V3
          // In every fixed view +x is to the right of the frame.
          if (place === 'tuft') {
            // One tuft on the line the buggy drives, seen close from the side; the buggy
            // passes left to right, then right to left.
            s.camera.setCinematicPose(new V(m.x, m.h + 5, m.z + 6), new V(m.x, m.h, m.z), 55)
            let tuft = null
            s.game.scene.traverse(o => {
              const a = o.geometry?.getAttribute?.('aOrigin')
              if (!a || !o.visible || tuft) return
              const count = Math.min(a.count, o.geometry.instanceCount ?? 0)
              for (let i = 0; i < count && !tuft; i++) if (Math.abs(a.getZ(i) - m.z) < 0.2 && Math.abs(a.getX(i) - m.x) < 5) tuft = { x: a.getX(i), z: a.getZ(i) }
            })
            if (!tuft) return null
            const h = t.heightAt(tuft.x, tuft.z)
            s.camera.setCinematicPose(new V(tuft.x, h + 1.5, tuft.z + 2.6), new V(tuft.x, h + 0.2, tuft.z), 42)
            return { centre: { ...m, tuft }, speed: 5, lift: 1, shotsAt: [0.45, 0.6, 0.72, 0.85], passes: [{ from: [tuft.x - 10, m.z], dir: [1, 0], length: 16 }, { from: [tuft.x + 10, m.z], dir: [-1, 0], length: 16 }] }
          }
          if (view === 'top') {
            // Straight down on the line it drives, left to right.
            s.camera.setCinematicPose(new V(m.x, m.h + 6.5, m.z + 0.4), new V(m.x, m.h, m.z), 50)
            return { centre: m, speed: 5, lift: 1, shotsAt: [0.35, 0.5, 0.65, 0.85], passes: [{ from: [m.x - 11, m.z], dir: [1, 0], length: 20 }] }
          }
          if (view === 'chase') {
            // The game's own camera, behind the buggy.
            s.camera.clearCinematicPose(0)
            return { centre: m, speed: 5, lift: 1, passes: [{ from: [m.x - 14, m.z], dir: [1, 0], length: 26 }] }
          }
          // Pass one runs across the view; pass two drives away from the camera through its track.
          const cam = new V(m.x - 3, 0, m.z + 9.5)
          cam.y = Math.max(t.heightAt(cam.x, cam.z), m.h) + 2.7
          s.camera.setCinematicPose(cam, new V(m.x, m.h + 0.2, m.z - 1), 55)
          return { centre: m, speed: 5, lift: 1, passes: [{ from: [m.x - 11, m.z], dir: [1, 0], length: 21 }, { from: [m.x + 2.5, m.z + 6.5], dir: [0, -1], length: 17 }] }
        }, { m: best, place, view })
      } else {
        scene = await page.evaluate((view) => {
          const s = window.mira, t = s.terrain, V = window.V3
          const g = view === 'grass' ? window.findSeagrass() : window.findGrove()
          if (!g) return null
          // Along the level of the seabed, so the buggy stays at the fronds' depth.
          const e = 3, gx = t.heightAt(g.x + e, g.z) - t.heightAt(g.x - e, g.z), gz = t.heightAt(g.x, g.z + e) - t.heightAt(g.x, g.z - e)
          const n = Math.hypot(gx, gz), dx = n > 1e-4 ? -gz / n : 1, dz = n > 1e-4 ? gx / n : 0
          const base = { centre: g, surface: t.liquidHeightAt(g.x, g.z), speed: 6, lift: 0.9 }
          // The line passes 2.8 m to one side of the plant, clear of its holdfast collider (a
          // buggy that strikes it is turned aside and drives out of the scene) and well inside
          // the 8 m within which a vehicle moves a frond.
          // Seagrass has no collider: the line goes straight through the meadow.
          const ox = view === 'grass' ? 0 : -dz * 2.8, oz = view === 'grass' ? 0 : dx * 2.8
          // A short run: a buggy in water does not hold a line for long (it lifts under throttle
          // and the bed slopes), so it starts 7 m short of the plant and stops 7 m past it.
          const shotsAt = [0.3, 0.45, 0.6, 0.8]
          const one = [{ from: [g.x + ox - dx * 7, g.z + oz - dz * 7], dir: [dx, dz], length: 14 }]
          if (view === 'top') {
            // From above the surface, looking straight down through it: under water there is
            // not the height to see the plant and the buggy together.
            s.camera.setCinematicPose(new V(g.x - dz * 0.4, t.liquidHeightAt(g.x, g.z) + 7, g.z + dx * 0.4), new V(g.x, g.y, g.z), 50)
            return { ...base, shotsAt, passes: one }
          }
          if (view === 'chase') {
            s.camera.clearCinematicPose(0)
            return { ...base, shotsAt, passes: one }
          }
          // `sea-close` stands 5 m off, to see the shape of the blades and pods; `sea` 11 m, to see the buggy pass.
          // (the close camera is on the far side of the plant from the buggy's line, so the buggy does not hide it)
          const off = view === 'close' ? -5 : view === 'grass' ? 6 : 11
          const cam = new V(g.x - dz * off, 0, g.z + dx * off)
          cam.y = Math.min(t.liquidHeightAt(cam.x, cam.z) - 0.4, Math.max(t.heightAt(cam.x, cam.z) + 1.3, g.y + (view === 'close' ? g.h * 0.55 : view === 'grass' ? 3 : 2.2)))
          s.camera.setCinematicPose(cam, new V(g.x, g.y + (view === 'close' ? g.h * 0.55 : Math.min(3.5, g.h * 0.5)), g.z), 62)
          return { ...base, shotsAt, passes: [one[0], { from: [g.x + ox + dx * 7, g.z + oz + dz * 7], dir: [-dx, -dz], length: 14 }] }
        }, view)
      }
      if (!scene) { report[name] = { error: 'no place found' }; console.log(`${name} ${size}: no place found`); await page.close(); continue }
      console.log(`${name} ${size} place ${JSON.stringify(scene.centre)}`)
      // Park the buggy at the start and let the start-up's shader work finish before counting.
      await page.evaluate(({ scene }) => { const p = scene.passes[0]; window.startAt(p.from[0], p.from[1], p.dir[0], p.dir[1], scene.lift); window.stopDrive() }, { scene })
      await page.evaluate(() => {
        const device = window.mira.game.renderer.backend?.device
        window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!device }
        if (device) for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
          const original = device[fn].bind(device)
          device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
        }
      })
      for (let i = 0, last = -1, quiet = 0; i < 20 && quiet < 3; i++) {
        await ticks(page, 120)
        const now = await page.evaluate(() => window.gpuBuilt.modules + window.gpuBuilt.pipelines)
        quiet = now === last ? quiet + 1 : 0
        last = now
      }
      const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
      const shots = []
      /** One frame of the game as it stands: paused for the screenshot, then running again. */
      const shoot = async (label, paused = false) => {
        if (!paused) await page.evaluate(() => window.mira.game.pause())
        const path = `${out}/${name}-${size}-${label}.png`
        await page.screenshot({ path })
        shots.push(path)
        await page.evaluate(() => window.mira.game.resume())
      }
      await shoot('0-before')
      const still = await page.evaluate(() => window.frameStats(3000))
      const probes = []
      for (let pass = 0; pass < scene.passes.length; pass++) {
        const p = scene.passes[pass]
        await page.evaluate(({ p, scene }) => { window.startAt(p.from[0], p.from[1], p.dir[0], p.dir[1], scene.lift); window.drive(scene.speed) }, { p, scene })
        for (let k = 1; k <= 4; k++) {
          // Pause in the very frame it gets there.
          const reached = await page.waitForFunction(({ p, far }) => {
            const s = window.mira, at = s.player.body.translation()
            // Knocked off its line and gone: stop waiting for it.
            const lost = Math.hypot(at.x - p.from[0], at.z - p.from[1]) > p.length + 12
            if (!lost && (at.x - p.from[0]) * p.dir[0] + (at.z - p.from[1]) * p.dir[1] < far) return false
            s.game.pause()
            return true
          }, { p, far: p.length * (scene.shotsAt?.[k - 1] ?? 0.1 + 0.2 * k) }, { timeout: 45000 }).then(() => true, () => false)
          if (!reached) { console.log(`${name} ${size} pass ${pass + 1}: did not reach shot ${k}`); await page.evaluate(() => window.mira.game.pause()) }
          await shoot(`${pass + 1}-pass-${k}`, true)
        }
        await page.waitForFunction(({ p }) => {
          const at = window.mira.player.body.translation()
          return Math.hypot(at.x - p.from[0], at.z - p.from[1]) > p.length + 12 || (at.x - p.from[0]) * p.dir[0] + (at.z - p.from[1]) * p.dir[1] >= p.length
        }, { p }, { timeout: 30000 }).catch(() => {})
        // Stop, and read back what was left behind.
        probes.push(await page.evaluate(({ p, name }) => {
          const s = window.mira
          window.stopDrive()
          const at = s.player.body.translation(), v = s.player.body.linvel()
          const row = { vehicle: [at.x, at.y, at.z].map(n => +n.toFixed(2)), speed: +Math.hypot(v.x, v.y, v.z).toFixed(2) }
          if (name.startsWith('grass') && s.terrain.cover?.tracked) {
            // In its track a third and two thirds of the way along: 1 is laid exactly along the drive.
            row.track = [0.33, 0.66].map(f => {
              const tr = s.terrain.cover.tracked(p.from[0] + p.dir[0] * p.length * f, p.from[1] + p.dir[1] * p.length * f), n = Math.hypot(tr.push.x, tr.push.z) || 1
              return { bend: +tr.bend.toFixed(2), alongTravel: +((tr.push.x * p.dir[0] + tr.push.z * p.dir[1]) / n).toFixed(2) }
            })
          }
          if (name.startsWith('sea') && s.terrain.seabed?.sweep) row.sweep = { dir: [+s.terrain.seabed.sweep.dir.x.toFixed(2), +s.terrain.seabed.sweep.dir.y.toFixed(2)], drove: p.dir.map(n => +n.toFixed(2)) }
          return row
        }, { p, name }))
        console.log(`${name} ${size} pass ${pass + 1} ${JSON.stringify(probes[pass])}`)
        await ticks(page, 30)
        await shoot(`${pass + 1}-after-0.5s`)
      }
      // Recovery: nothing drives; the plants stand back up.
      for (const [label, wait] of flags.includes('--brief') ? [['4s', 210]] : [['2s', 90], ['4s', 120], ['7s', 180]]) {
        await ticks(page, wait)
        await shoot(`3-recover-${label}`)
      }
      const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
      const built = { modules: after.modules - before.modules, pipelines: after.pipelines - before.pipelines, counted: after.counted }
      report[name] = { scene, still, probes, built, shots, errors: errors.slice(0, 8) }
      console.log(`${name} ${size} still ${JSON.stringify(still)} built during drive ${JSON.stringify(built)} errors=${errors.length}`)
      for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
      await page.close()
    }
    await writeFile(`${out}/shots-${size}.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
}
