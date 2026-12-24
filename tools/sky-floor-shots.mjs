/**
 * Captures of the whales' sky floor (issue #1089) for review. Not a blocking check.
 *
 *   node tools/sky-floor-shots.mjs <url> <out dir> [planet:seed]
 *
 * Opens the game at <url> (a server somebody else started), finds the floor the world laid, picks
 * the night hour with the most worlds above the horizon, and takes, at desktop and phone size:
 * the floor from above, a downward and an upward look from one spot over its centre, and the
 * sky from the surface over it. Writes shots.json beside the PNGs with the stones and the sky's
 * own bodies at that moment, so the two can be compared by number as well as by eye.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [url = 'http://127.0.0.1:5173/', out = './sky-floor-shots', world = 'archipelago:7'] = process.argv.slice(2)
const [planet, seed] = world.split(':')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a browser slot.
setTimeout(() => { console.log('sky-floor-shots: deadline reached, giving up'); process.exit(2) }, 20 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

/** The floor as the game holds it now. Runs in the page. */
const read = () => {
  const s = window.mira, site = s.skyFloor.site()
  // The discs the sky is drawing this frame (Shell keeps the environment for its sky tooltips).
  const sky = s.shell?.skyEnvironment?.().celestialBodies ?? []
  return {
    site,
    sea: s.params.get('world.lavaAltitude')?.value ?? 0,
    radius: s.params.get('water.skyFloorRadius')?.value,
    stones: s.skyFloor.floor.placed.map(p => ({ id: p.id, kind: p.kind, x: +p.x.toFixed(2), z: +p.z.toFixed(2), radius: +p.radius.toFixed(2), glow: +p.glow.toFixed(2) })),
    drawn: { stones: s.skyFloor.floor.stones.count, chart: s.skyFloor.floor.near.count, visible: s.skyFloor.floor.group.visible },
    sky: [...sky].map(b => ({ id: b.id, kind: b.kind, direction: b.direction.map(v => +v.toFixed(4)) })),
  }
}

/** Put the camera somewhere. Runs in the page. */
const pose = ({ from, to, fov, car }) => {
  const s = window.mira, V = s.game.camera.position.constructor
  if (car) s.player.teleport(new V(car.x, s.terrain.heightAt(car.x, car.z) + 1, car.z), 0)
  s.camera.setCinematicPose(new V(from.x, from.y, from.z), new V(to.x, to.y, to.z), fov)
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = { world, shots: [] }
let failed = false
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.goto(`${url}?autoplay=1&vehicle=buggy&planet=${planet}&seed=${seed}&gfx=4&daydream=0&room=skyfloor-${Date.now().toString(36)}`)
  await page.waitForFunction(() => window.mira?.game.tick > 10 && window.mira.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  await page.evaluate(() => {
    const s = window.mira
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
    s.params.set('sun.dayLength', 0); s.params.set('weather.storminess', 0); s.params.set('weather.cloudCoverage', 0)
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  })
  await ticks(page, 60)
  const first = await page.evaluate(read)
  console.log(`site ${JSON.stringify(first.site)} sea ${first.sea} radius ${first.radius}`)
  if (!first.site) throw new Error('this world laid no sky floor')
  const { x, z, y } = first.site, sea = first.sea, R = first.radius
  const car = { x: x + 170, z: z + 40 }
  // Stand over the floor so it is placed, then find the night hour with the most lights up.
  await page.evaluate(pose, { from: { x, y: y + 20, z: z + 0.5 }, to: { x, y, z }, fov: 60, car })
  let best = { hour: 0, lit: -1 }
  const hours = []
  for (let hour = 0; hour < 24; hour += 1) {
    await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), hour)
    await ticks(page, 6)
    const now = await page.evaluate(read)
    const sun = now.stones.find(s => s.kind === 'sun')
    const sunDown = sun ? Math.hypot(sun.x, sun.z) > R * 1.06 : false
    const lit = now.stones.filter(s => s.kind === 'world' && s.glow > 0.9).length
    hours.push({ hour, lit, sunDown })
    if (sunDown && lit > best.lit) best = { hour, lit }
  }
  console.log(`hours ${JSON.stringify(hours)}`)
  console.log(`night hour ${best.hour} with ${best.lit} worlds up`)
  report.hours = hours
  const noon = hours.filter(h => !h.sunDown).sort((a, b) => b.lit - a.lit)[0]?.hour ?? 12

  const views = [
    { name: 'above', from: { x, y: y + 24, z: z + 0.5 }, to: { x, y, z }, fov: 78 },
    { name: 'down', from: { x, y: y + 7, z: z + 4 }, to: { x, y: y + 0.5, z: z - R * 0.45 }, fov: 72 },
    { name: 'up', from: { x, y: y + 7, z: z + 4 }, to: { x, y: y + 60, z: z + 3.5 }, fov: 100 },
    { name: 'surface-up', from: { x, y: sea + 1.8, z }, to: { x, y: sea + 60, z: z - 0.5 }, fov: 110 },
    { name: 'low', from: { x: x + R * 0.9, y: y + 2.2, z: z + R * 0.9 }, to: { x, y: y + 0.8, z }, fov: 60 },
  ]
  for (const [label, hour] of [['night', best.hour], ['day', noon]]) {
    await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), hour)
    await ticks(page, 30)
    for (const size of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
      await page.setViewportSize({ width: size.width, height: size.height })
      for (const view of views) {
        if (label === 'day' && view.name !== 'above' && view.name !== 'low') continue
        await page.evaluate(pose, { ...view, car })
        await ticks(page, view === views[0] && size.name === 'desktop' ? 200 : 50)
        await page.evaluate(pose, { ...view })
        await ticks(page, 6)
        const file = `${out}/${label}-${view.name}-${size.name}.png`
        await page.screenshot({ path: file })
        const state = await page.evaluate(read)
        report.shots.push({ file, hour, view: view.name, size: size.name, ...state, errors: errors.splice(0) })
        console.log(`${file} hour=${hour} stones=${state.drawn.stones} chart=${state.drawn.chart} sky=${state.sky.length} errors=${report.shots.at(-1).errors.length}`)
        for (const e of report.shots.at(-1).errors) { failed = true; console.log(`  ${e.slice(0, 300)}`) }
      }
    }
  }
  const last = report.shots.find(s => s.view === 'above')
  console.log(`stones ${JSON.stringify(last?.stones)}`)
  console.log(`sky ${JSON.stringify(last?.sky)}`)
  await page.close()
} catch (e) {
  failed = true
  console.log(`sky-floor-shots failed: ${e?.stack ?? e}`)
} finally {
  await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
process.exit(failed ? 1 : 0)
