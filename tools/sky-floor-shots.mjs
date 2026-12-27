/**
 * Captures of the whales' sky floor (issue #1089) for review. Not a blocking check.
 *
 *   node tools/sky-floor-shots.mjs <url> <out dir> [planet:seed] [desktop,phone,dive] [night-stone-desktop,...]
 *
 * Opens the game at <url> (a server somebody else started) and finds the floor the world laid.
 *   desktop, phone  a moment within the next six hours of the room clock when the most worlds stand
 *                   high at night, and midday at the same moment's sky: the floor from above, from a
 *                   diver's eye, from its edge, and the sea and the sky from the surface over it. The phone page has a phone's user agent and touch, and the
 *                   run fails if the game does not take its phone profile.
 *   lights, lights-phone  the ways to find the floor: the thread of lights past a hovercraft at rest at set
 *                   distances by night and day, from right above, halfway down and at the stone; the map with
 *                   the floor's mark, what Search answers and what the guide's chip says. On desktop also the
 *                   lightest graphics level.
 *   site, site-phone  no picture: where the floor lies, how long the search took, and over one whole
 *                   day how fast each stone runs and how near stones come to each other.
 *   dive            a hovercraft at rest on the sea over the floor becomes the submarine by its own
 *                   key and dives by its own key: the time to the bed, and the driver's view.
 * A fourth argument keeps only the shots named there (label-view-size), and skips what none needs.
 * Writes shots.json beside the PNGs with the stones, the sky's own bodies and where each falls in
 * the frame, and compare-desktop.png: the floor from above beside the sky at the same moment, named.
 */
import { chromium } from 'playwright-core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const [url = 'http://127.0.0.1:5173/', out = './sky-floor-shots', world = 'archipelago:7', partsArg = 'desktop,phone,dive', onlyArg = ''] = process.argv.slice(2)
const [planet, seed] = world.split(':'), parts = partsArg.split(',')
const only = onlyArg ? new Set(onlyArg.split(',')) : null, wants = (label, view, size) => !only || only.has(`${label}-${view}-${size}`)
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT },
}
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a browser slot.
setTimeout(() => { console.log('sky-floor-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

/** The floor as the game holds it now, and where each stone and light falls in the frame. Runs in the page. */
const read = async () => {
  const { localSolarHour } = await import('/src/world/sky/localHour.ts')
  const { curveOffset } = await import('/src/world/curve.ts')
  const s = window.mira, site = s.skyFloor.site(), camera = s.game.camera, V = camera.position.constructor
  const pixel = v => {
    const p = v.clone().project(camera)
    const front = v.clone().sub(camera.position).dot(camera.getWorldDirection(new V())) > 0
    return front && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 ? [Math.round((p.x + 1) / 2 * innerWidth), Math.round((1 - p.y) / 2 * innerHeight)] : null
  }
  // A small round world draws the bed about 12 per cent closer in at 60 m down (curve.ts).
  const drawn = v => { const o = curveOffset(v.x, v.y, v.z, { x: 0, y: 0, z: 0 }); return v.add(new V(o.x, o.y, o.z)) }
  const sky = s.shell?.skyEnvironment?.().celestialBodies ?? []
  const at = s.skyFloor.floor.group.position
  return {
    site, localHour: +(+localSolarHour.value).toFixed(2), daylight: s.params.get('sun.timeOfDay')?.value,
    camera: camera.position.toArray().map(v => +v.toFixed(1)),
    sea: s.params.get('world.lavaAltitude')?.value ?? 0,
    radius: s.params.get('water.skyFloorRadius')?.value,
    stones: s.skyFloor.floor.placed.map(p => ({ id: p.id, kind: p.kind, x: +p.x.toFixed(2), z: +p.z.toFixed(2), radius: +p.radius.toFixed(2), glow: +p.glow.toFixed(2), pixel: site && pixel(drawn(new V(at.x + p.x, site.y + p.radius * 0.6, at.z + p.z))) })),
    drawn: { stones: s.skyFloor.floor.stones.reduce((sum, m) => sum + m.count, 0), chart: s.skyFloor.floor.near.count, contactCorners: s.skyFloor.floor.contact.geometry.drawRange.count, near: s.skyFloor.floor.near.visible, visible: s.skyFloor.floor.group.visible, lights: s.skyFloor.floor.lights.mesh.visible ? s.skyFloor.floor.lights.mesh.geometry.instanceCount : 0 },
    sky: [...sky].map(b => ({ id: b.id, kind: b.kind, direction: b.direction.map(v => +v.toFixed(4)), pixel: pixel(new V(...b.direction).multiplyScalar(1000).add(camera.position)) })),
  }
}

/** Hold the camera at a place exactly, after the game's own camera each frame, or let go with null. Runs in the page. */
const pose = view => {
  const s = window.mira, V = s.game.camera.position.constructor
  if (!window.__floorShot) {
    const own = s.camera.update
    window.__floorShot = { view: null }
    s.camera.update = function (...args) {
      own.apply(this, args)
      const v = window.__floorShot.view, c = s.game.camera
      if (!v) return
      c.position.set(v.from.x, v.from.y, v.from.z)
      c.up.set(0, 1, 0)
      c.lookAt(new V(v.to.x, v.to.y, v.to.z))
      c.fov = v.fov
      c.updateProjectionMatrix()
      c.updateMatrixWorld()
    }
  }
  window.__floorShot.view = view
  if (view?.car) s.player.teleport(new V(view.car.x, s.terrain.heightAt(view.car.x, view.car.z) + 1, view.car.z), 0)
}
const setParam = (page, id, value) => page.evaluate(([id, value]) => window.mira.params.set(id, value), [id, value])


const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = { world, shots: [], dives: [] }
let failed = false, hours = null

async function open(size, vehicle, gfx = size === 'phone' ? 3 : 4) {
  const page = await browser.newPage(SIZES[size])
  page.faults = []
  page.on('pageerror', e => page.faults.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') page.faults.push(`console: ${m.text()}`) })
  await page.goto(`${url}?autoplay=1&vehicle=${vehicle}&planet=${planet}&seed=${seed}&gfx=${gfx}&daydream=0&room=skyfloor-${size}-${Date.now().toString(36)}`)
  await page.waitForFunction(() => window.mira?.game.tick > 10 && window.mira.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
  if (profile !== (size === 'phone' ? 'mobile' : 'desktop')) throw new Error(`the ${size} page runs the ${profile} profile`)
  await page.waitForFunction(() => { const s = window.mira; return s.player.object.visible && !s.materialize.isMaterializing(s.player) }, null, { timeout: 60000 })
  await page.evaluate(() => {
    const s = window.mira
    for (const [id, v] of [['bots.count', 0], ['daydream.seconds', 0], ['gfx.auto', false], ['sun.dayLength', 0], ['weather.storminess', 0], ['weather.cloudCoverage', 0]]) s.params.set(id, v)
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  })
  await ticks(page, 60)
  const first = await page.evaluate(read)
  console.log(`${size} ${vehicle} profile=${profile} site ${JSON.stringify(first.site)} sea ${first.sea} radius ${first.radius}`)
  if (!first.site) throw new Error('this world laid no sky floor')
  return { page, first }
}

/**
 * The night moment with the most worlds high in the sky, and midday, read once from the floor's own
 * stones, which follow the game's ephemeris. The room clock is then run on from that moment.
 */
async function findMoment(page, site, R) {
  hours ??= await page.evaluate(async ({ site, R, planet }) => {
    const s = window.mira, { stonesAt } = await import('/src/world/seabed/skyFloor/stones.ts')
    const { dayNow } = await import('/src/world/sky/dayCycle.ts')
    const place = { x: site.x, z: site.z, size: s.terrain.size }, from = dayNow(), out = []
    let night = null, day = null
    for (let hour = 0; hour < 24; hour += 0.5) {
      s.params.set('sun.timeOfDay', hour)
      for (let k = 0; k < 180; k++) {
        const now = from + k * 120, at = stonesAt(planet, place, R, out, now)
        const zenith = p => { const t = Math.hypot(p.x, p.z) / R; return 90 * (t <= 1 ? t : 1 + (t - 1) / 0.22) }
        const below = zenith(at.find(p => p.kind === 'sun')) - 90
        const up = at.filter(p => p.kind === 'world').map(p => ({ id: p.id, zenith: +zenith(p).toFixed(1) })).filter(p => p.zenith < 85)
        const score = up.reduce((sum, p) => sum + (p.zenith < 60 ? 3 : 1), 0)
        if (below > 14 && (!night || score > night.score)) night = { hour, now, score, sunBelow: +below.toFixed(1), up }
      }
    }
    for (let hour = 0; hour < 24; hour += 0.5) {
      s.params.set('sun.timeOfDay', hour)
      const at = stonesAt(planet, place, R, out, night.now), sun = at.find(p => p.kind === 'sun')
      const high = Math.hypot(sun.x, sun.z)
      if (!day || high < day.high) day = { hour, high }
    }
    return { night, day, ahead: +((night.now - from) / 60).toFixed(0) }
  }, { site, R, planet })
  await page.evaluate(async now => {
    const { setDayClock } = await import('/src/world/sky/dayCycle.ts'), start = performance.now()
    setDayClock(() => now + (performance.now() - start) / 1000)
  }, hours.night.now)
  console.log(`moment ${JSON.stringify(hours)}`)
  report.moment = hours
  return hours
}

/** The world's stone on the steepest ground now, and the way down from it. Runs in the page. */
const steepest = ({ x, z }) => {
  const s = window.mira, ground = (a, b) => s.terrain.heightAt(a, b)
  return s.skyFloor.floor.placed.filter(p => p.kind !== 'home' && p.kind !== 'moon').map(p => {
    const sx = x + p.x, sz = z + p.z
    const dx = (ground(sx - 2, sz) - ground(sx + 2, sz)) / 4, dz = (ground(sx, sz - 2) - ground(sx, sz + 2)) / 4, slope = Math.hypot(dx, dz)
    const fx = slope > 0.001 ? dx / slope : 0.87, fz = slope > 0.001 ? dz / slope : 0.5
    return { id: p.id, slope: +slope.toFixed(3), x: sx, z: sz, y: ground(sx, sz), radius: p.radius, fx, fz, low: ground(sx + fx * 6, sz + fz * 6) }
  }).sort((a, b) => b.slope - a.slope)[0]
}

async function shoot(page, size, label, name) {
  if (!wants(label, name, size)) return page.evaluate(read)
  const file = `${out}/${label}-${name}-${size}.png`
  await page.screenshot({ path: file })
  const state = await page.evaluate(read)
  const errors = page.faults.splice(0)
  report.shots.push({ file, size, label, view: name, ...state, errors })
  console.log(`${file} local=${state.localHour} stones=${state.drawn.stones} chart=${state.drawn.chart} sky=${state.sky.length} errors=${errors.length}`)
  for (const e of errors) { failed = true; console.log(`  ${e.slice(0, 300)}`) }
  return state
}

async function stills(size) {
  const { page, first } = await open(size, 'buggy')
  const { x, z, y } = first.site, sea = first.sea, R = first.radius
  // Parked out of every frame.
  const car = { x: x + 170, z: z + 40 }
  await page.evaluate(pose, { from: { x, y: y + 20, z: z + 0.5 }, to: { x, y, z }, fov: 60, car })
  await ticks(page, 60)
  const { night, day } = await findMoment(page, first.site, R)
  const nearest = first.stones.filter(s => s.kind === 'world').sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0]
  const wide = size === 'phone' ? 100 : 78
  const views = (now, f) => {
    // A diver beside a marker: the stone's own surface has to hold up at arm's length.
    const s = now.stones.filter(s => s.kind === 'world' && s.glow > 0.8)[0] ?? nearest
    const sx = x + s.x, sz = z + s.z
    const high = [...now.sky].sort((a, b) => b.direction[1] - a.direction[1])[0]
    return [
      { name: 'above', from: { x, y: y + 24, z: z + 0.5 }, to: { x, y, z }, fov: wide },
      { name: 'eye', from: { x, y: y + 7, z: z + 4 }, to: { x, y: y + 0.5, z: z - R * 0.45 }, fov: 72 },
      { name: 'edge', from: { x: x + R * 0.75, y: y + 5, z: z + R * 0.75 }, to: { x, y: y + 0.5, z }, fov: 64 },
      { name: 'stone', from: { x: sx + 4.2, y: y + 2.4, z: sz + 2.4 }, to: { x: sx, y: y + 1, z: sz }, fov: 50 },
      // From downhill, close on the foot of the stone on the steepest ground: its dark must follow the bed.
      { name: 'foot', from: { x: f.x + f.fx * 6, y: Math.max(f.low, f.y) + 2.6, z: f.z + f.fz * 6 }, to: { x: f.x + f.fx * f.radius, y: f.y + 0.2, z: f.z + f.fz * f.radius }, fov: 46 },
      { name: 'boat', from: { x, y: sea + 5, z: z + 9 }, to: { x, y: sea - 20, z: z - 6 }, fov: 70 },
      // North at the top, as the floor is drawn from above. Clear of a 2.4 m sea. A phone held
      // upright is too narrow for the whole sky, so it looks at the highest world.
      size === 'phone'
        ? { name: 'sky', from: { x, y: sea + 7, z }, to: { x: x + high.direction[0] * 100, y: sea + 7 + high.direction[1] * 100, z: z + high.direction[2] * 100 + 0.01 }, fov: 80 }
        : { name: 'sky', from: { x, y: sea + 7, z }, to: { x, y: sea + 107, z: z + 0.5 }, fov: 126 },
    ]
  }
  for (const [label, hour] of [['night', night.hour], ['day', day.hour]]) {
    if (only && ![...only].some(n => n.startsWith(`${label}-`) && n.endsWith(`-${size}`) && !n.includes('dive'))) continue
    await setParam(page, 'sun.timeOfDay', hour)
    await ticks(page, 260) // The eye settles.
    const foot = await page.evaluate(steepest, first.site)
    if (wants(label, 'foot', size)) console.log(`foot ${JSON.stringify(foot)}`)
    for (const view of views(await page.evaluate(read), foot)) {
      if ((label === 'day' && view.name === 'sky') || !wants(label, view.name, size)) continue
      await page.evaluate(pose, view)
      await ticks(page, view.name === 'sky' || view.name === 'boat' ? 260 : 90)
      const shot = await shoot(page, size, label, view.name)
      if (Math.abs(shot.camera[1] - view.from.y) > 0.2) { failed = true; console.log(`  the camera is at ${shot.camera[1]} m, not ${view.from.y}`) }
      if (wants(label, 'stone-unlit', size) && label === 'day' && view.name === 'stone') {
        // The same stone with its light off: what the light itself adds by day.
        await setParam(page, 'water.skyFloorGlow', 0)
        await ticks(page, 10)
        await shoot(page, size, label, 'stone-unlit')
        await setParam(page, 'water.skyFloorGlow', 1)
      }
    }
  }
  await page.close()
  if (size === 'desktop') await compare(size)
}

/** The floor from above beside the sky at the same moment, each light named on both, with a grown whale's length for scale. */
async function compare(size) {
  const of = view => report.shots.find(s => s.size === size && s.label === 'night' && s.view === view)
  const floor = of('above'), sky = of('sky')
  if (!floor || !sky) return
  const { width, height } = SIZES[size].viewport
  const names = { archipelago: 'Tropic (you are here)', swamp: 'Mire', alpine: 'Alpine', desert: 'Desert', volcanic: 'Fire', ice: 'Glacial', ares: 'Mars', moon: 'Moon', sun: 'Sun' }
  const tag = (p, text, down = 0) => p ? `<i style="left:${p[0]}px;top:${p[1]}px"></i><b style="left:${Math.min(p[0] + 14, width - 90)}px;top:${p[1] - 9 + down}px">${text}</b>` : ''
  // 28 m on the bed, from the frame's own scale: the camera is 24 m up and looks straight down.
  const fov = size === 'phone' ? 100 : 78, metre = height / 2 / Math.tan(fov * Math.PI / 360) / 24
  const pane = async (shot, title, tags, extra = '') => `<div style="position:relative;width:${width}px;height:${height}px"><img style="width:100%;height:100%" src="data:image/png;base64,${(await readFile(shot.file)).toString('base64')}">${tags}${extra}<h1>${title}</h1></div>`
  const whale = `<u style="left:${width / 2 - 14 * metre}px;width:${28 * metre}px"></u><b style="left:${width / 2 - 60}px;bottom:14px">28 m, a grown whale</b>`
  const page = await browser.newPage({ viewport: { width: width * 2 + 8, height } })
  await page.setContent(`<style>body{margin:0;background:#111;display:flex;gap:8px;font:14px system-ui}b,h1{position:absolute;color:#fff;text-shadow:0 0 4px #000,0 0 2px #000;font-weight:600;white-space:nowrap}h1{left:14px;top:10px;margin:0;font-size:18px}i{position:absolute;width:22px;height:22px;margin:-12px;border:1px solid #fff9;border-radius:50%}u{position:absolute;bottom:38px;height:6px;border:1px solid #fff;border-top:0}</style>`
    + await pane(floor, 'The floor from above. North up, east right.', floor.stones.map(s => tag(s.pixel, names[s.id] ?? s.id, s.kind === 'moon' ? 20 : 0)).join(''), whale)
    + await pane(sky, 'The sky, same moment. North up, east left.', sky.sky.map(b => tag(b.pixel, names[b.id] ?? b.id)).join('')))
  await page.screenshot({ path: `${out}/compare-${size}.png` })
  await page.close()
}

/** Numbers only: the site, its latitude, the search, and one day of the stones' motion at the default day length. */
async function site(size) {
  const { page, first } = await open(size, 'buggy')
  const numbers = await page.evaluate(async () => {
    const s = window.mira, { stonesAt } = await import('/src/world/seabed/skyFloor/stones.ts')
    const { solarCoordinates } = await import('/src/world/sky/skyMath.ts')
    const { dayNow } = await import('/src/world/sky/dayCycle.ts')
    const { planetDayLength } = await import('/src/world/sky/dayCycle.ts')
    const site = s.skyFloor.site(), at = { longitude: 0, latitude: 0 }
    s.params.set('sun.dayLength', -1) // The planet's own.
    solarCoordinates(site.x, site.z, s.terrain.size, s.params.get('sun.spatialScale')?.value ?? 1, s.params.get('sun.tilt').value, at)
    const place = { x: site.x, z: site.z, size: s.terrain.size }, R = s.params.get('water.skyFloorRadius').value, from = dayNow()
    const seconds = Math.round(planetDayLength('archipelago')), fastest = {}, over = {}, slow = {}
    let last = null
    for (let t = 0; t <= seconds; t++) {
      const now = stonesAt('archipelago', place, R, [], from + t)
      for (const p of now) {
        const was = last?.find(q => q.id === p.id)
        if (was && p.kind !== 'home') fastest[p.id] = Math.max(fastest[p.id] ?? 0, Math.hypot(p.x - was.x, p.z - was.z))
        if (was && Math.hypot(p.x - was.x, p.z - was.z) > 1) slow[p.id] = (slow[p.id] ?? 0) + 1
        for (const q of now) if (q.id < p.id && p.kind !== 'moon' && q.kind !== 'moon' && Math.hypot(p.x - q.x, p.z - q.z) < (p.radius + q.radius) * 0.8) over[`${q.id}+${p.id}`] = (over[`${q.id}+${p.id}`] ?? 0) + 1
      }
      last = now
    }
    const round = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +v.toFixed(2)]))
    return { latitude: +(at.latitude * 180 / Math.PI).toFixed(1), searchMs: Math.round(s.skyFloor.searchMs), seconds, fastestMetresPerSecond: round(fastest), secondsOverOneMetrePerSecond: slow, secondsOverlapping: over }
  })
  report.sites ??= []
  report.sites.push({ size, site: first.site, ...numbers })
  console.log(`site ${size} ${world} ${JSON.stringify(first.site)} ${JSON.stringify(numbers)}`)
  await page.close()
}

async function dive() {
  const { page, first } = await open('desktop', 'hovercraft')
  const { x, z, y } = first.site, sea = first.sea
  const { night, day } = await findMoment(page, first.site, first.radius)
  const hz = await page.evaluate(async () => (await import('/src/core/physics.ts')).FIXED_HZ)
  const craft = () => page.evaluate(() => { const s = window.mira, p = s.player.object.position, v = s.player.body.linvel(); return { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1), speed: +Math.hypot(v.x, v.y, v.z).toFixed(2), sub: s.player.wingsOpen === true, time: s.game.tick } })
  for (const [label, hour] of [['day', day.hour], ['night', night.hour]]) {
    if (only && ![...only].some(n => n.startsWith(`${label}-dive`))) continue
    await setParam(page, 'sun.timeOfDay', hour)
    // Afloat over the floor's south edge, facing north, at rest before the dive.
    await page.evaluate(([x, y, z]) => { const s = window.mira; s.player.teleport(new s.game.camera.position.constructor(x, y, z), 0) }, [x, sea + 1.5, z + 14])
    await ticks(page, 400)
    const start = await craft()
    if (Math.hypot(start.x - x, start.z - z) > 30) throw new Error(`the hovercraft is not over the floor: ${JSON.stringify(start)}`)
    await shoot(page, 'desktop', label, 'dive-start')
    await page.keyboard.press('Space')
    await ticks(page, 30)
    if (!(await craft()).sub) await page.evaluate(() => { console.log('the hovercraft did not take the key') })
    await page.keyboard.down('KeyF')
    const from = (await craft()).time, path = []
    let half = false, last = null
    for (let i = 0; i < 240; i++) {
      await ticks(page, 30)
      const now = await craft()
      path.push({ t: +((now.time - from) / hz).toFixed(1), y: now.y, speed: now.speed })
      if (!half && now.y < y + 26) { half = true; await shoot(page, 'desktop', label, 'dive-26m-up') }
      if (now.y < y + 4 || (last && now.y < y + 12 && Math.abs(now.y - last.y) < 0.05)) break
      last = now
    }
    await page.keyboard.up('KeyF')
    await ticks(page, 120)
    await shoot(page, 'desktop', label, 'dive-arrived')
    if (wants(label, 'dive-arrived-unlit', 'desktop')) {
      // The same view with the craft's lamps off: what the stones' own light does.
      const lamps = await page.evaluate(() => window.mira.params.get('light.headlightBrightness').value)
      await setParam(page, 'light.headlightBrightness', 0)
      await ticks(page, 120)
      await shoot(page, 'desktop', label, 'dive-arrived-unlit')
      await setParam(page, 'light.headlightBrightness', lamps)
    }
    const end = await craft()
    report.dives.push({ label, start, end, seconds: path.at(-1)?.t, path })
    console.log(`dive ${label}: start ${JSON.stringify(start)} end ${JSON.stringify(end)} seconds of game time ${path.at(-1)?.t}`)
    console.log(`  path ${JSON.stringify(path.filter((_, i) => i % 6 === 0))}`)
    if (!end.sub || end.y > y + 15) { failed = true; console.log('  the dive did not reach the floor') }
  }
  await page.close()
}

/** The lights from the water and on the way down, then the map, Search and the chip, as a player meets them. */
async function lights(size) {
  const { page, first } = await open(size, 'hovercraft')
  const { x, z, y } = first.site, sea = first.sea
  const { night, day } = await findMoment(page, first.site, first.radius)
  // Seen from the south west, so neither the stones' ring nor the frame lines up with the compass.
  const from = d => ({ x: x - d * 0.8, z: z + d * 0.6 }), wide = size === 'phone' ? 82 : 64
  const past = d => {
    const eye = from(d + 9), craft = from(d)
    // The craft stands a little to one side of the line of sight.
    return { name: `boat-${d}m`, from: { x: eye.x, y: sea + 4.5, z: eye.z }, to: { x, y: sea - 1, z }, fov: wide, craft: { x: craft.x + 2.6, z: craft.z + 3.4 } }
  }
  // A place on the bed from which the ground hides the thread's foot and not the rest of it.
  const ridge = await page.evaluate(({ x, y, z }) => {
    const ground = (a, b) => window.mira.terrain.heightAt(a, b)
    let best = null
    for (let r = 24; r <= 64; r += 4) for (let k = 0; k < 48; k++) {
      const a = k / 48 * 2 * Math.PI, fx = x + Math.cos(a) * r, fz = z + Math.sin(a) * r, fy = ground(fx, fz) + 1.2
      let top = -Infinity // How high up the thread the ground covers.
      for (let t = 0.05; t < 0.9; t += 0.025) top = Math.max(top, fy + (ground(fx + (x - fx) * t, fz + (z - fz) * t) - fy) / t)
      if (top < y + 22 && (!best || top > best.top)) best = { from: { x: fx, y: fy, z: fz }, top }
    }
    return best && best.top > y + 1.5 ? best : null
  }, { x, y, z })
  console.log(`ridge ${JSON.stringify(ridge)}`)
  const views = [
    ...[12, 25, 40, 60, 80, 110, 140].map(past),
    { name: 'over', from: { x: x - 3, y: sea + 6, z: z + 4 }, to: { x, y: sea - 12, z: z - 1 }, fov: wide, craft: { x: x + 9, z: z + 12 } },
    // What stands in front must hide them: a hull, and rising ground.
    { name: 'hull', from: { x: x - 9, y: sea + 9, z: z + 6 }, to: { x, y: sea - 3, z }, fov: wide, craft: { x: x - 1.5, z: z + 1 } },
    ...ridge ? [{ name: 'ridge', from: ridge.from, to: { x, y: ridge.top, z }, fov: 64, craft: { x: x + 60, z } }] : [],
    // The same place a moment before and after going under: the thread must not seem to go out.
    { name: 'dip-over', from: { x: x - 7, y: sea + 1.8, z: z + 5 }, to: { x, y: sea - 14, z }, fov: 72, craft: { x: x + 60, z } },
    { name: 'dip-under', from: { x: x - 7, y: sea - 1.8, z: z + 5 }, to: { x, y: sea - 14, z }, fov: 72, craft: { x: x + 60, z } },
    { name: 'under-surface', from: { x: x - 7, y: sea - 5, z: z + 5 }, to: { x, y: sea - 22, z }, fov: 72, craft: { x: x + 60, z } },
    { name: 'halfway', from: { x: x - 9, y: y + 30, z: z + 7 }, to: { x, y: y + 18, z }, fov: 72, craft: { x: x + 60, z } },
    { name: 'arrive', from: { x: x - 11, y: y + 7, z: z + 8 }, to: { x, y: y + 2, z }, fov: 68, craft: { x: x + 60, z } },
    { name: 'look-up', from: { x: x - 5, y: y + 2, z: z + 3.5 }, to: { x, y: y + 16, z }, fov: 78, craft: { x: x + 60, z } },
  ]
  for (const [label, hour] of [['night', night.hour], ['day', day.hour]]) {
    if (only && ![...only].some(n => n.startsWith(`${label}-`))) continue
    await setParam(page, 'sun.timeOfDay', hour)
    for (const view of views) {
      if (!wants(label, view.name, size)) continue
      await page.evaluate(([x, y, z, yaw]) => { const s = window.mira; s.player.teleport(new s.game.camera.position.constructor(x, y, z), yaw) }, [view.craft.x, sea + 1.5, view.craft.z, -0.93])
      await page.evaluate(pose, view)
      await ticks(page, 300) // The craft at rest and the eye used to the dark.
      const shot = await shoot(page, size, label, view.name)
      if (!shot.drawn.lights) { failed = true; console.log('  the lights are not drawn') }
    }
  }
  if (wants('day', 'map', size)) {
    await page.evaluate(pose, null)
    // Afloat on open water some way off: deep all round, so the craft lies at rest.
    const afloat = await page.evaluate(({ x, z, sea }) => {
      const ground = (a, b) => window.mira.terrain.heightAt(a, b)
      for (let r = 120; r <= 260; r += 20) for (let k = 0; k < 24; k++) {
        const a = k / 24 * 2 * Math.PI, at = { x: x + Math.cos(a) * r, z: z + Math.sin(a) * r }
        let top = -Infinity
        for (let j = 0; j < 12; j++) for (const d of [0, 10, 25]) top = Math.max(top, ground(at.x + Math.cos(j) * d, at.z + Math.sin(j) * d))
        if (top < sea - 6) return at
      }
      return null
    }, { x, z, sea })
    if (!afloat) throw new Error('no open water near the floor')
    console.log(`the map is read from ${JSON.stringify(afloat)}`)
    await page.evaluate(([x, y, z]) => { const s = window.mira; s.player.teleport(new s.game.camera.position.constructor(x, y, z), 0.6) }, [afloat.x, sea + 1.5, afloat.z])
    const found = await page.evaluate(() => {
      const map = document.querySelector('.shell-minimap')
      for (const el of [...map.querySelectorAll('*'), ...document.querySelectorAll('.guide-chip *')]) el.style.visibility = ''
      // Said outright: what they stand in is still hidden, and they would take after it.
      for (const el of [map, ...document.querySelectorAll('.guide-chip')]) el.style.visibility = 'visible'
      const s = window.mira, guide = s.shell.guide, rows = {}
      for (const words of ['sky floor', 'star map', 'whales', 'seabed', 'constellation']) rows[words] = guide.find(words).slice(0, 3).map(f => [f.name, +f.x.toFixed(1), +f.y.toFixed(1), +f.z.toFixed(1)])
      const whales = guide.find('whales').map(f => f.name)
      return { rows, whales: `${whales.indexOf('Sky floor') + 1} of ${whales.length}`, mark: s.terrain.landmarks().filter(l => l.kind === 'skyfloor').map(l => [l.x, l.z]), site: [s.skyFloor.site().x, s.skyFloor.site().z] }
    })
    console.log(`search ${JSON.stringify(found)}`)
    if (found.mark.length !== 1 || found.mark[0].join() !== found.site.join()) { failed = true; console.log('  the map and the stone disagree') }
    await ticks(page, 240)
    const close = async name => { const box = await page.locator('.shell-minimap').boundingBox(); if (box) await page.screenshot({ path: `${out}/${name}-${size}.png`, clip: box }) }
    // The floor's own mark, with nothing guiding to it.
    await close('map-close')
    await shoot(page, size, 'day', 'map')
    await page.evaluate(() => { const { guide } = window.mira.shell; guide.pick(guide.find('sky floor')[0]) })
    await ticks(page, 60)
    const chip = () => page.evaluate(() => document.querySelector('.guide-chip')?.innerText.replace(/\s+/g, ' ').trim())
    await close('map-close-guided')
    await shoot(page, size, 'day', 'map-guided')
    const afar = await chip()
    console.log(`chip from afar: ${afar}`)
    await page.evaluate(([x, y, z]) => { const s = window.mira; s.player.teleport(new s.game.camera.position.constructor(x, y, z), 0.6) }, [x + 4, sea + 1.5, z + 3])
    await ticks(page, 240)
    await shoot(page, size, 'day', 'map-over')
    const over = await chip()
    console.log(`chip right over it: ${over}`)
    if (!afar || !over?.includes('below')) { failed = true; console.log('  the chip does not lead down to the floor') }
  }
  await page.close()
  if (size !== 'desktop' || !wants('night', 'arrive-least', size)) return
  const low = await open('desktop', 'hovercraft', 0)
  await setParam(low.page, 'sun.timeOfDay', night.hour)
  await low.page.evaluate(pose, views.find(v => v.name === 'arrive'))
  await ticks(low.page, 300)
  await shoot(low.page, size, 'night', 'arrive-least')
  await low.page.close()
}

try {
  for (const part of parts) await (part === 'dive' ? dive() : part === 'lights' ? lights('desktop') : part === 'lights-phone' ? lights('phone') : part === 'site' ? site('desktop') : part === 'site-phone' ? site('phone') : stills(part))
} catch (e) {
  failed = true
  console.log(`sky-floor-shots failed: ${e?.stack ?? e}`)
} finally {
  await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
process.exit(failed ? 1 : 0)
