/**
 * World arch (#993): the far view in the game's own arch, in the game's own frame.
 *
 *   node tools/dev/world-arch/farview-ingame.mjs <out-dir> [--only alpine-into-desert,alpine-into-desert-night] [--tiers] [--eye] [--no-game] [--phone] [--shimmer]
 *
 * With $NEXUS_URL set it uses that server and starts none; with $NEXUS_OUT set it writes there.
 * Otherwise it starts the dev server, records its process id and stops that process at the end.
 *
 * Each pair is lit on purpose. Both worlds' clocks are stopped at an hour with the sun well up at its
 * own arch, and the HOURS line says which; a pair named with -night has the far world in deep night
 * instead. The game's own frame of the far world is taken at the picture's hour, and the SUN line says
 * how far apart the two suns stand: anything over a degree and the pair is not a fair one.
 *
 * The takes, desktop size, for Alpine into Desert, Alpine into Fire and Desert into the islands by day,
 * and Alpine into Desert at night (25 m only):
 *  - drive-<near>-into-<far>-<tier>-<distance>m: the player's own view. The buggy stands at rest on
 *    the approach, facing the opening, and the camera is the game's own chase camera, untouched.
 *    25 m at each tier; 40, 12 and 6 m live (every tier with --tiers).
 *  - game-<far>-from-<near>-25m: the game itself in the far world, its camera where that 25 m live
 *    picture was seen from, carried through the arch. The two are meant to be laid side by side. The
 *    far arch's own opening is left empty, so what shows through it is that world's real ground.
 *  - back-<near>-into-<far>-live-25m: the same view from the arch's other face.
 *  - ingame-<near>-into-<far>-<tier>-<distance>m, only with --eye: a level eye 1.6 m over the sill
 *    at 60, 25 and 8 m, each tier.
 *  - with --phone: a phone's own page, 412 x 915, which must resolve the mobile profile, and the painted
 *    picture a phone shows, at 60, 40, 25 and 12 m; and the game's own frame against those at 60 and 25 m.
 *    Run on two commits, it shows the same places in the same light painted two ways.
 *  - with --shimmer, for the first pair and after its other takes: the light that runs over the opening
 *    as another car leaves through it. shimmer-<near>-into-<far>-<day|night>-<tier>-25m-before is the
 *    frame just before, and -0.2s, -0.4s and -0.9s are that long after, the light held at that age while
 *    the frame is taken. The far world by day, then in deep night; this world by day both times. Live,
 *    or painted with --phone.
 *
 * For each take it prints where this world draws its sill, and where the picture puts the far sill,
 * the far deck's far edge and level far ground's horizon, as rows of the frame down its middle. The
 * two sills must be one row. Between the deck's edge and the horizon is all the level ground there is
 * to see from there: hills, trees and buildings stand above that row, open sky begins at it.
 *
 * Saves the frames and ingame.json. The interface is hidden: only the game's own canvas is drawn.
 * Every wait has a limit; a take that cannot be made is a FAILED line and a non-zero exit, and three
 * takes in a row that fail for the same reason end the run.
 */
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'farview-ingame')
const has = flag => process.argv.includes(flag)
const onlyAt = process.argv.indexOf('--only')
const only = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : null
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

const USUAL = [{ near: 'alpine', far: 'desert', back: true }, { near: 'alpine', far: 'desert', night: true }, { near: 'alpine', far: 'volcanic' }, { near: 'desert', far: 'archipelago' }]
const nameOf = p => `${p.near}-into-${p.far}${p.night ? '-night' : ''}`
/** `--only` takes any two worlds, as near-into-far by recipe name, not only the usual three. */
const PAIRS = only?.map(name => USUAL.find(p => name === nameOf(p)) ?? { near: name.split('-into-')[0], far: name.split('-into-')[1].replace(/-night$/, ''), night: name.endsWith('-night') }) ?? USUAL
/** How high the sun may stand at an arch, degrees: well up and not overhead by day, well under by night. And the hours tried, best first. */
const DAY = { up: [20, 62], hours: [15, 9.5, 14, 10.5, 12, 16, 8, 17, 7, 18, 6, 19, 5, 20, 4, 21, 3, 22, 2, 23, 1, 0] }
const NIGHT = { up: [-90, -25], hours: [0, 23, 1, 22, 2, 21, 3, 20, 4, 19, 5, 18, 6, 17, 7, 16, 8, 15, 9, 14, 10, 13, 11, 12] }
const TIERS = [[0, 'painted'], [1, 'lowrate'], [2, 'live']]
const LIVE = TIERS[2]
const PHONE = has('--phone')
const DRIVE = PHONE ? [60, 40, 25, 12].map(d => [d, TIERS[0]]) : has('--tiers') ? [25, 40, 12, 6].flatMap(d => TIERS.map(t => [d, t])) : [...TIERS.map(t => [25, t]), [40, LIVE], [12, LIVE], [6, LIVE]]
const EYE = has('--eye') ? TIERS.flatMap(t => [60, 25, 8].map(d => [d, t])) : []
const EYE_ABOVE_SILL = 1.6
/** How far the buggy may roll from where it was put before a take is of the wrong place, metres. */
const SEAT_STRAY_M = 10
/** How long after a car has left the light is shown, seconds, and where it went through: metres over the sill and to one side. */
const SHIMMER = { at: [0.2, 0.4, 0.9], up: 1.2, side: 3 }
/** The opening's height, metres: the game's own number, read in the page once a world is up. */
let openingHeight = 0
const ENTER_LIMIT_MS = 240000, SITE_LIMIT_MS = 60000, PICTURE_LIMIT_MS = 40000, SETTLE_LIMIT_MS = 10000, FAR_SUN_LIMIT_MS = 30000
// A phone frame is a phone page: src/core/device.ts tells a phone by its user agent, not its size.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const PAGE = PHONE ? { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : { viewport: { width: 1280, height: 800 } }
/** The takes the game's own frame of the far world is laid beside: which form, from how far. */
const BESIDE = PHONE ? { label: 'painted', at: [60, 25] } : { label: 'live', at: [25] }
const seed = process.env.ARCH_SEED ?? '1'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const started = Date.now(), clock = () => `${((Date.now() - started) / 1000).toFixed(0)} s`

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let serverLog = ''
server?.stdout.on('data', d => { serverLog += d })
server?.stderr.on('data', d => { serverLog += d })

const results = { serverPid, seed, pairs: [], failures: [] }
/** Ends the run when three takes in a row fail alike: the fourth would tell nobody anything new. */
let alike = { text: '', count: 0 }
class Stop extends Error {}
function failed(name, error) {
  const text = String(error).split('\n')[0]
  results.failures.push(`${name}: ${error}`)
  console.log(`FAILED ${name}: ${text} (${clock()})`)
  alike = alike.text === text ? { text, count: alike.count + 1 } : { text, count: 1 }
  if (alike.count >= 3) throw new Stop(`three takes in a row failed the same way: ${text}`)
}
const passed = () => { alike = { text: '', count: 0 } }

/** Hide everything but the game's own canvas (the minimap is a canvas too), in the page and in every open shadow root. */
const hideInterface = page => page.evaluate(() => {
  window.mira.game.renderer.domElement.dataset.archView = '1'
  const css = '*:not(html):not(body):not([data-arch-view]) { visibility: hidden !important } canvas[data-arch-view] { visibility: visible !important }'
  let showing = 0
  const visit = root => {
    if (!root.querySelector?.('style[data-arch-hide]')) {
      const style = document.createElement('style')
      style.dataset.archHide = '1'
      style.textContent = css
      ;(root === document ? document.head : root).appendChild(style)
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) visit(el.shadowRoot)
      if (el.dataset?.archView || ['HTML', 'BODY', 'STYLE', 'SCRIPT', 'HEAD', 'META', 'LINK', 'TITLE'].includes(el.tagName)) continue
      const box = el.getBoundingClientRect()
      if (box.width > 1 && box.height > 1 && getComputedStyle(el).visibility === 'visible') showing++
    }
  }
  visit(document)
  return showing
})

/** Enter `planet` in a room of its own, turn its arch on, and wait for the ground and the arch. */
async function enter(ctx, planet, row, worldSeed, bases) {
  const page = await ctx.newPage()
  page.on('pageerror', e => row.errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') row.errors.push(`console: ${m.text()}`) })
  await page.goto(`${base}/?planet=${planet}&seed=${worldSeed}&room=archview${planet}${Date.now().toString(36)}&vehicle=buggy&autoplay=1&daydream=0`, { timeout: 60000 })
  await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.worldArch && !!window.mira.player, null, { timeout: ENTER_LIMIT_MS })
  const resolved = await page.evaluate(({ bases }) => {
    const mira = window.mira, net = window.miraChat?.net
    let setError = null
    try {
      // A public world is played with its space bases; its landing, and so its arch, is where they put it.
      if (bases) mira.params.set('world.spaceBases', 2)
      mira.params.set('world.arch', true)
    } catch (e) { setError = String(e) }
    const read = id => mira.params.get(id)?.value ?? null
    return { room: net?.room ?? null, connected: net?.connected === true, host: net?.isHost ?? null, arch: read('world.arch'), bases: read('world.spaceBases'), setError, recipe: mira.planets?.currentPlanet?.()?.id ?? null, seed: read('world.seed') }
  }, { bases })
  console.log(`WORLD ${planet}: room ${resolved.room}, connected ${resolved.connected}, world.arch ${resolved.arch}, space bases ${resolved.bases}, recipe ${resolved.recipe}, seed ${resolved.seed} (${clock()})`)
  if (resolved.arch !== true) throw new Error(`world.arch did not turn on: ${JSON.stringify(resolved)}`)
  openingHeight = await page.evaluate(async () => (await import('/src/world/arch/contract.ts')).ARCH_OPENING_HEIGHT)
  if (!(openingHeight > 0)) throw new Error(`the arch's contract gives no opening height: ${openingHeight}`)
  if (PHONE) {
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (profile !== 'mobile') throw new Error(`not a phone page: it resolved the ${profile} quality profile`)
    console.log(`PHONE ${planet}: quality profile ${profile}`)
  }
  await sleep(300)
  await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.(), null, { timeout: SITE_LIMIT_MS })
  // Turning the arch and the bases on builds the ground again, more than once, and each time puts the car
  // back where it was (as landing-view.mjs found). Wait for the last of it: the same ground for three seconds.
  await page.waitForFunction(() => {
    const w = window, data = w.mira.terrain.data, now = performance.now()
    if (w.archGroundData !== data || w.mira.terrain.ready === false) { w.archGroundData = data; w.archGroundSince = now }
    return now - w.archGroundSince > 3000
  }, null, { timeout: SITE_LIMIT_MS, polling: 200 })
  row.interfaceShowing = await hideInterface(page)
  if (row.interfaceShowing > 0) console.log(`NOTE ${planet}: ${row.interfaceShowing} interface elements still report visible: look at the frames before sending them on`)
  return { page, resolved }
}

/**
 * Stop a clock at the first of `hours` that puts the sun within `up` at the arch: this world's own
 * (`far` false), or the one the picture in the opening is lit by. The hour, and how high the sun then stands.
 */
const setHour = (page, far, { up, hours }) => page.evaluate(async ({ far, up, hours, limit }) => {
  const s = window.mira, arch = s.worldArch, frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  const height = () => { const y = far ? arch.view?.uSun?.value?.y : window.__miraTerminator?.sun?.[1]; return typeof y === 'number' ? Math.asin(Math.max(-1, Math.min(1, y))) * 180 / Math.PI : null }
  // The far sky, light and haze change together some frames after a sun is handed in. On show is the day for the last one, with none on its way.
  const farDayShown = before => {
    const view = arch.view, sun = view?.sun, lit = view?.uSun?.value
    return !!sun && !!lit && sun !== before && !view.daySteps && !view.day && (sun[0] * lit.x + sun[1] * lit.y + sun[2] * lit.z) / Math.hypot(...sun) > 1 - 1e-9
  }
  const set = async hour => {
    if (far && arch.view) {
      const before = arch.view.sun, end = performance.now() + limit
      arch.options.hour = () => hour; arch.farSun = null; arch.sunLook = 0
      while (!farDayShown(before)) {
        if (performance.now() > end) throw new Error(`the far day at ${hour} h was not on show after ${limit / 1000} s: ${arch.view.sun === before ? 'its sun was never handed in' : 'its sun was handed in'}`)
        await frame()
      }
      return height()
    }
    if (!far) { s.params.set('sun.dayLength', 0); s.params.set('sun.timeOfDay', hour) }
    // The clock on show runs after the one that was set: wait until the sun stands still.
    const until = performance.now() + 6000
    let last = null, now = null, still = 0
    while (performance.now() < until && still < 3) { await frame(); last = now; now = height(); still = now !== null && last !== null && Math.abs(now - last) < 0.01 ? still + 1 : 0 }
    return now
  }
  let best = null
  for (const hour of hours) {
    const high = await set(hour)
    if (high === null) return { hour, high: null, off: Infinity }
    const off = Math.max(up[0] - high, high - up[1], 0)
    if (!best || off < best.off) best = { hour, high, off }
    if (off === 0) return best
  }
  best.high = await set(best.hour)
  return best
}, { far, up, hours, limit: FAR_SUN_LIMIT_MS })
const sayHour = (world, h) => `${world} at ${h.hour} h with its sun ${h.high === null ? 'UNKNOWN' : `${h.high.toFixed(0)} deg up`}${h.off > 0 ? ' (the nearest there is)' : ''}`

/** What the page says of the frame on screen: the camera, and the rows its sight lines fall on. */
const measure = page => page.evaluate(height => {
  const s = window.mira, cam = s.game.camera, f = cam.getWorldDirection(cam.position.clone()), view = s.worldArch.view
  const h = window.innerHeight, focal = h / 2 / Math.tan(cam.fov * Math.PI / 360), pitch = Math.asin(f.y)
  const row = fall => h / 2 - focal * Math.tan(Math.atan(-fall) - pitch)
  const site = s.terrain.worldArchSite(), p = site.pose.p, n = site.pose.n, c = cam.position, sill = p[1] - height / 2
  const lines = view?.lines ? { ...view.lines } : null
  const t = s.player?.body?.translation?.()
  return {
    exposure: s.game.renderer.toneMappingExposure, camera: [c.x, c.y, c.z], forward: [f.x, f.y, f.z], fov: cam.fov, focal,
    eyeOverSill: c.y - sill, eyeBack: (c.x - p[0]) * n[0] + (c.z - p[2]) * n[2], vehicleBack: t ? (t.x - p[0]) * n[0] + (t.z - p[2]) * n[2] : null,
    lines, rows: lines ? { nearSill: row(lines.nearSill), farSill: row(lines.sill), farDeckEdge: row(lines.deck), farHorizon: row(lines.horizon), level: row(0) } : null,
    sun: window.__miraTerminator?.sun ? [...window.__miraTerminator.sun] : null, farSun: view?.uSun?.value?.toArray?.() ?? null,
    farEye: view?.farEye?.toArray?.() ?? null, farLook: view?.farLook?.toArray?.() ?? null, pictureSite: s.worldArch.pictureSite?.() ?? null,
    shown: view?.apertureMesh?.visible ?? null, farView: s.params.get('arch.farView')?.value ?? null, stats: view?.stats ? { ...view.stats } : null,
  }
}, openingHeight)
const say = (name, m) => {
  const r = m.rows
  console.log(`FRAME ${name}: eye ${m.eyeOverSill.toFixed(2)} m over the sill, ${Math.abs(m.eyeBack).toFixed(1)} m back, exposure ${Number(m.exposure).toFixed(3)} (${clock()})`)
  if (r) console.log(`SILL ${name}: this world's sill row ${r.nearSill.toFixed(1)}, far sill row ${r.farSill.toFixed(1)}, far deck ends ${r.farDeckEdge.toFixed(1)}, level far ground ends ${r.farHorizon.toFixed(1)}: ${(r.farSill - r.farDeckEdge).toFixed(1)} rows of deck, ${Math.max(0, r.farDeckEdge - r.farHorizon).toFixed(1)} of level ground beyond it`)
  if (m.stats) console.log(`STANDING ${name}: ${m.stats.standingTriangles} triangles stand on the far world in one draw, ${m.stats.baseTriangles} of them bases; its ground is ${m.stats.groundTriangles}`)
}

/** Seat the buggy at rest `distance` m off the opening, facing it (`face` 1 before the front, -1 behind), and wait until it is still. */
async function seat(page, distance, face) {
  const placed = await page.evaluate(({ distance, face, height }) => {
    const s = window.mira, p = s.terrain.worldArchSite().pose.p, n = s.terrain.worldArchSite().pose.n, sill = p[1] - height / 2
    s.camera.clearCinematicPose?.()
    const nx = n[0] * face, nz = n[2] * face, x = p[0] + nx * distance, z = p[2] + nz * distance, ground = s.terrain.heightAt(x, z)
    // On the deck or the ramp off it where the ground is lower: a fifth down for each metre past the deck.
    const deck = face > 0 ? 15 : 7
    const y = Math.max(ground, sill - Math.max(0, distance - deck) * 0.2) + 1.2
    s.player.teleport({ x, y, z, clone() { return { ...this } } }, Math.atan2(nx, nz))
    return { x, y, z, ground, sill }
  }, { distance, face, height: openingHeight })
  const until = Date.now() + SETTLE_LIMIT_MS
  let still = 0
  while (Date.now() < until && still < 6) {
    const speed = await page.evaluate(() => { const v = window.mira.player.body.linvel(); return Math.hypot(v.x, v.y, v.z) })
    still = speed < 0.3 ? still + 1 : 0
    await sleep(250)
  }
  // A frame of a car somewhere else shows an opening with nothing in it, or another place altogether.
  const strayed = await page.evaluate(({ x, z }) => {
    const s = window.mira, t = s.player.body.translation(), size = s.terrain.wrapSize ?? 0, wrap = v => (size > 0 ? v - Math.round(v / size) * size : v)
    return Math.hypot(wrap(t.x - x), wrap(t.z - z))
  }, placed)
  if (strayed > SEAT_STRAY_M) throw new Error(`the buggy is ${strayed.toFixed(0)} m from where it was seated, ${distance} m off the arch`)
  return { ...placed, strayed, settled: still >= 6 }
}

/**
 * Put the sun over a far world's own frame where the picture has it. The game's sun follows the camera round
 * the globe, one turn to a tile, so 34 m back from the arch is some 6 degrees of sun away from the arch, where
 * the picture is lit. The clock makes up the longitude and the tilt the latitude, as far as it goes.
 */
const sunAsAtArch = (page, eye, site) => page.evaluate(async ({ eye, site }) => {
  const s = window.mira, { solarCoordinates } = await import('/src/world/sky/skyMath.ts')
  const read = id => Number(s.params.get(id).value), tilt = window.archTilt ??= read('sun.tilt'), at = (p, t) => { const o = { longitude: 0, latitude: 0 }; solarCoordinates(p[0], p[2], s.terrain.size, read('sun.spatialScale'), t, o); return o }
  const there = at(site, tilt), here = at(eye, 1)
  if (Math.abs(here.latitude) > 1e-4) s.params.set('sun.tilt', there.latitude / here.latitude)
  return (there.longitude - here.longitude) * 12 / Math.PI
}, { eye, site })

async function setTier(page, tier) {
  const set = await page.evaluate(tier => { window.mira.params.set('arch.farView', tier); return window.mira.params.get('arch.farView')?.value ?? null }, tier)
  if (set !== tier) throw new Error(`arch.farView did not take ${tier}: it reads ${set}`)
}

/**
 * Send a car out through the opening and hold the light of it at `age` seconds, however long the frame
 * takes; `null` lets it go. Where in the opening it began, how far on it is (0 to 1) and how strong.
 */
const holdShimmer = (page, age) => page.evaluate(async ({ age, height, up, side }) => {
  const s = window.mira, view = s.worldArch.view, { p, n } = s.terrain.worldArchSite().pose
  if (typeof view?.shimmer !== 'function') throw new Error('this build has no light for a car that leaves')
  const clock = how => Object.defineProperty(view, 'shimmerAge', { configurable: true, enumerable: true, ...how })
  clock({ value: Infinity, writable: true })
  if (age === null) return null
  view.shimmer({ x: p[0] + n[2] * side, y: p[1] - height / 2 + up, z: p[2] - n[0] * side })
  if (view.shimmerAge !== 0) throw new Error('the view took no notice of the car: the opening is not drawn')
  clock({ get: () => age, set: () => {} })
  for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r))
  return view.uShimmer.value.toArray()
}, { age, height: openingHeight, up: SHIMMER.up, side: SHIMMER.side })

let base = '', browser
try {
  base = nexusUrl ? nexusUrl.replace(/\/$/, '') : `http://127.0.0.1:${port}`
  const up = Date.now() + 60000
  for (;;) {
    try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
    if (Date.now() > up) throw new Error('dev server did not answer in 60 s:\n' + serverLog.slice(-2000))
    await sleep(400)
  }
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  const ctx = await browser.newContext(PAGE)

  let near = null, farWorld = null
  for (const [index, pair] of PAIRS.entries()) {
    const name = nameOf(pair)
    const row = { name, takes: [], errors: [] }
    results.pairs.push(row)
    const take = async (label, body) => {
      const entry = { name: label, ok: false }
      row.takes.push(entry)
      const file = path.join(out, `${label}.png`)
      try {
        Object.assign(entry, await body(), { file, ok: true })
        passed()
      } catch (e) {
        entry.error = String(e)
        failed(label, e)
      }
      return entry
    }
    try {
      // One entry into each near world serves every world looked into from it.
      if (near?.planet !== pair.near) {
        await near?.page.close()
        near = null
        near = { planet: pair.near, ...(await enter(ctx, pair.near, row, seed, false)) }
      }
      const { page } = near
      let shown = null
      for (let i = 0; i < 12; i++) {
        shown = await page.evaluate(() => window.mira.worldArch.destination?.() ?? null)
        if (shown?.recipe === pair.far) break
        await page.evaluate(() => window.mira.worldArch.step(1))
        await sleep(400)
      }
      if (shown?.recipe !== pair.far) throw new Error(`the arch does not offer ${pair.far}: it shows ${JSON.stringify(shown)}`)
      row.destination = shown

      // The picture's ground first, with nothing else loading beside it: a wait that runs out here is the picture's own fault.
      const asked = Date.now()
      await setTier(page, PHONE ? 0 : 2)
      await seat(page, 25, 1)
      await page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
      console.log(`PICTURE ${name}: its ground is there after ${((Date.now() - asked) / 1000).toFixed(1)} s`)
      // The far world loads behind the takes: its own frame is the last take and need not wait for it.
      if (!has('--no-game') && farWorld?.key !== `${pair.far}:${shown.seed}`) farWorld = { key: `${pair.far}:${shown.seed}`, entry: enter(ctx, pair.far, row, shown.seed, true) }
      const farEntry = has('--no-game') ? null : farWorld.entry
      farEntry?.catch(() => {})
      // This world by day either way: what is judged is the picture.
      const hours = row.hours = { near: await setHour(page, false, DAY), far: await setHour(page, true, pair.night ? NIGHT : DAY) }
      console.log(`HOURS ${name}: ${sayHour(pair.near, hours.near)}; ${sayHour(pair.far, hours.far)} (${clock()})`)
      const drive = (label, distance, tier, face) => take(label, async () => {
        await setTier(page, tier)
        const placed = await seat(page, distance, face)
        // The far world's ground arrives in the opening; then the picture clears and the eye's adaptation settles.
        await page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
        await sleep(3500)
        const seen = await measure(page)
        await page.screenshot({ path: path.join(out, `${label}.png`) })
        say(label, seen)
        if (!placed.settled) console.log(`NOTE ${label}: the buggy was not still after ${SETTLE_LIMIT_MS / 1000} s`)
        if (seen.shown === false) console.log(`NOTE ${label}: the opening is not drawn from this side`)
        return { placed, ...seen }
      })
      const beside = []
      for (const [distance, [tier, label]] of pair.night ? DRIVE.filter(([d]) => d === 25) : DRIVE) {
        const got = await drive(`drive-${name}-${label}-${distance}m`, distance, tier, 1)
        if (label === BESIDE.label && BESIDE.at.includes(distance) && got.ok) beside.push([distance, got])
      }
      if (pair.back) await drive(`back-${name}-live-25m`, 25, 2, -1)
      for (const [distance, [tier, label]] of EYE) await take(`ingame-${name}-${label}-${distance}m`, async () => {
        await setTier(page, tier)
        const placed = await page.evaluate(({ distance, above, height }) => {
          const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
          const p = t.worldArchSite().pose.p, n = t.worldArchSite().pose.n, sill = p[1] - height / 2
          const x = p[0] + n[0] * distance, z = p[2] + n[2] * distance, ground = t.heightAt(x, z)
          // 1.6 m above the sill; where the approach's ground stands higher than that, 1.6 m above the ground.
          const y = Math.max(sill, ground) + above
          // The vehicle waits well behind the eye, out of the frame.
          const bx = p[0] + n[0] * (distance + 90), bz = p[2] + n[2] * (distance + 90)
          s.player.teleport({ x: bx, y: t.heightAt(bx, bz) + 3, z: bz, clone() { return { ...this } } }, 0)
          // The point looked at is close by: the round planet lowers one 100 m off by 6 m, which tilts the eye.
          s.camera.setCinematicPose(new V(x, y, z), new V(x - n[0] * 2, y, z - n[2] * 2), 62)
          return { eye: [x, y, z], sill, ground }
        }, { distance, above: EYE_ABOVE_SILL, height: openingHeight })
        await page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
        await sleep(4500)
        const seen = await measure(page)
        await page.screenshot({ path: path.join(out, `ingame-${name}-${label}-${distance}m.png`) })
        say(`ingame-${name}-${label}-${distance}m`, seen)
        return { placed, ...seen }
      })

      // The far world itself, from the same eye.
      for (const [i, [distance, seenThere]] of farEntry ? beside.entries() : []) {
        const gameName = `game-${pair.far}-from-${pair.near}${pair.night ? '-night' : ''}-${distance}m`
        await take(gameName, async () => {
          const far = await farEntry
          try {
            const placed = await far.page.evaluate(({ eye, look, fov, picture }) => {
              const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor, site = t.worldArchSite().pose, size = t.wrapSize ?? 0
              const wrap = v => (size > 0 ? v - Math.round(v / size) * size : v)
              // This world's own arch shows another world still: left out, its opening is clear onto the ground behind it.
              s.worldArch.view.apertureMesh.layers.mask = 0
              const bx = eye[0] - look[0] * 60, bz = eye[2] - look[2] * 60
              s.player.teleport({ x: bx, y: t.heightAt(bx, bz) + 3, z: bz, clone() { return { ...this } } }, 0)
              s.camera.setCinematicPose(new V(...eye), new V(eye[0] + look[0] * 2, eye[1] + look[1] * 2, eye[2] + look[2] * 2), fov)
              return { ground: t.heightAt(eye[0], eye[2]), site: site.p, off: Math.hypot(wrap(site.p[0] - picture.p[0]), wrap(site.p[2] - picture.p[2])), up: site.p[1] - picture.p[1], turned: Math.acos(Math.max(-1, Math.min(1, site.n[0] * picture.n[0] + site.n[2] * picture.n[2]))) * 180 / Math.PI }
            }, { eye: seenThere.farEye, look: seenThere.farLook, fov: seenThere.fov, picture: seenThere.pictureSite })
            console.log(`PLACE ${pair.far}: the picture's arch is ${placed.off.toFixed(1)} m from the one standing in that world, ${placed.up.toFixed(1)} m up, turned ${placed.turned.toFixed(0)} deg`)
            // The ground's detail arrives round the new place, and the eye's adaptation settles.
            await sleep(1000)
            const later = await sunAsAtArch(far.page, seenThere.farEye, seenThere.pictureSite.p)
            await setHour(far.page, false, { up: [-90, 90], hours: [(hours.far.hour + later + 24) % 24] })
            await sleep(8000)
            await hideInterface(far.page)
            const seen = await measure(far.page)
            await far.page.screenshot({ path: path.join(out, `${gameName}.png`) })
            const a = seen.sun, b = seenThere.farSun, apart = a && b ? Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI : null
            console.log(`SUN ${gameName}: the game's sun and the picture's are ${apart === null ? 'UNKNOWN' : apart.toFixed(2)} deg apart${apart === null || apart > 1 ? ': NOT A FAIR PAIR' : ''}`)
            console.log(`FRAME ${gameName}: eye ${(seenThere.farEye[1] - placed.ground).toFixed(2)} m over the ground there, exposure ${Number(seen.exposure).toFixed(3)} (${clock()})`)
            return { placed, ...seen }
          } finally { if (i === beside.length - 1 && PAIRS[index + 1]?.far !== pair.far) { await far.page.close(); farWorld = null } }
        })
      }

      for (const [light, sun] of has('--shimmer') && index === 0 ? [['day', DAY], ['night', NIGHT]] : []) {
        const [tier, label] = PHONE ? TIERS[0] : LIVE, stem = `shimmer-${pair.near}-into-${pair.far}-${light}-${label}-25m`
        const shoot = async (name, more = {}) => {
          const seen = await measure(page)
          await page.screenshot({ path: path.join(out, `${name}.png`) })
          say(name, seen)
          return { ...more, ...seen }
        }
        const first = await take(`${stem}-before`, async () => {
          await setTier(page, tier)
          const placed = await seat(page, 25, 1), hour = await setHour(page, true, sun)
          console.log(`HOURS ${stem}: ${sayHour(pair.far, hour)} (${clock()})`)
          await sleep(3500)
          return shoot(`${stem}-before`, { placed, hour })
        })
        try {
          for (const age of first.ok ? SHIMMER.at : []) await take(`${stem}-${age}s`, async () => {
            const [x, y, share, strength] = await holdShimmer(page, age)
            if (!(strength > 0)) throw new Error(`the light is out at ${age} s`)
            console.log(`SHIMMER ${stem}-${age}s: held ${age} s after the car, ${(share * 100).toFixed(0)}% of its time gone, strength ${strength.toFixed(2)}, begun ${x.toFixed(1)} m across and ${(y + openingHeight / 2).toFixed(1)} m over the sill`)
            return shoot(`${stem}-${age}s`, { strength })
          })
        } finally { await holdShimmer(page, null).catch(() => {}) }
      }
    } catch (e) {
      if (e instanceof Stop) throw e
      row.error = String(e)
      if (near) try { await near.page.screenshot({ path: path.join(out, `${name}-FAILED.png`) }) } catch { /* nothing to show */ }
      failed(name, e)
    }
    row.errors = row.errors.slice(0, 30)
    for (const text of new Set(row.errors)) console.log(`PAGE ${name}: ${text.slice(0, 300)}`)
  }
} catch (e) {
  results.failures.push(String(e))
  console.log('STOPPED capture: ' + e)
} finally {
  await browser?.close().catch(() => {})
  // Stop the one process this script started, by its recorded id.
  if (serverPid) try { process.kill(serverPid) } catch { /* already gone */ }
  await writeFile(path.join(out, 'ingame.json'), JSON.stringify(results, null, 2))
}
console.log(`${results.pairs.flatMap(p => p.takes).filter(t => t.ok).length} takes made, ${results.failures.length} failures, ${clock()}`)
process.exit(results.failures.length ? 1 : 0)
