/**
 * Issue 1015: a drive toward a Tropic grove, filmed the same way on any build, so a level of
 * detail change can be compared before and after (a capture for review, not a check). Films
 * whatever built checkout it is given, through the game's own filming handle (?capture=1,
 * src/core/Game.ts beginCapture), so the simulation, the clock and Math.random are the same on
 * every run. Needs `npx vite build` in that checkout first.
 *
 *   node tools/lod-drive-clips.mjs --dir <built checkout> --out <folder> --tag before
 *     [--shots grove,palm] [--world tropic|desert|fire|mire|bloom|ferns|lava|talus] [--sizes desktop,phone] [--palm-sizes palm,phone] [--levels 3] [--stills] [--line <file>]
 *     [--speed 9] [--seconds 12] [--query webgl=1] [--params '{"lod.fadeSeconds":0}'] [--port 5915] [--minutes 40]
 *
 * Arriquis Tropic, seed 751482, from the owner's report of 24 December 2026.
 *
 * grove: a Buggy near (-344.4, -448.3) driving toward the plants. Which way is found by driving:
 *   lines from that spot and around it are rehearsed on a small page, most plants ahead first, and
 *   the first the Buggy drives at speed from end to end is kept in <out>/line.json. Give a second
 *   run that file with --line and it films the same drive. The Buggy is set down `back` metres
 *   short and driven for `lead` seconds first, so it is at its speed on frame 0. A take that is
 *   not, or that slows, is refused: three takes were lost to trunks before this.
 * palm: the camera moves steadily toward one tree fern standing alone, from far to near, so the
 *   plant passes every switch in the middle of the picture. Crop it to compare one plant. --world
 *   films another world's tallest kind the same way (WORLDS below), or a cascade fern, a stone on a
 *   lava bank or a block of Alpine talus among its neighbours; the grove shot is Tropic only.
 *
 * Writes <tag>-<shot>-<size>-L<level>.mp4 (or numbered .png stills once a second with --stills)
 * and a .json trace: per frame the vehicle's speed, vertical speed, throttle, wheels on the ground
 * and hub heights (metres: their change is the suspension's travel), or for palm the distance and,
 * where the build has it, the plant's own level and fade; every sixth frame the flora's counts;
 * and the pipelines built while filming, which should be none.
 */
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pageHoldLook, placeAtStart } from './lib/cinema-look.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => { const i = args.indexOf('--' + name); return i < 0 ? fallback : args[i + 1] }
const has = (name) => args.includes('--' + name)

const FPS = Number(opt('fps', 60)), SECONDS = Number(opt('seconds', 12))
const EPOCH = Date.UTC(2026, 11, 24, 12, 0, 0)
/**
 * The palm shot in each world: the kind it films, where the camera starts and ends in metres from a
 * plant of scale 1 (outside its last switch at High, inside its first), and the height it looks at.
 */
const WORLDS = {
  tropic: { planet: 'archipelago', seed: '751482', kind: 'sunscroll', from: 112, to: 22, look: 5.5, room: 1 },
  desert: { planet: 'desert', seed: '8021', kind: 'Sunvault', from: 150, to: 20, look: 5, room: 0 },
  fire: { planet: 'volcanic', seed: '1', kind: 'araucaria', from: 115, to: 22, look: 6, room: 0 },
  mire: { planet: 'swamp', seed: '1', kind: 'spire', from: 165, to: 30, look: 5.5, room: 0 },
  // These stand in groups, which is what a player meets, so there is no room to ask for beside them.
  ferns: { planet: 'archipelago', seed: '8526', kind: 'fern', from: 125, to: 25, look: 1.5, room: -99 },
  lava: { planet: 'volcanic', seed: '1', kind: 'stone', from: 60, to: 8, look: 0, room: -99 },
  talus: { planet: 'alpine', seed: '1', kind: 'stone', from: 150, to: 14, look: 0.5, room: -99 },
  bloom: { planet: 'swamp', seed: '1', kind: 'bloom', from: 110, to: 14, look: 2, room: -3 },
}
const WORLD = opt('world', 'tropic'), PLACE = WORLDS[WORLD]
if (!PLACE) throw new Error(`--world is one of ${Object.keys(WORLDS).join(', ')}`)
const SEED = opt('seed', PLACE.seed)
/** The owner's spot. */
const AT = JSON.parse(opt('at', '{"x":-344.4,"z":-448.3}'))
const SCENE = { speed: Number(opt('speed', 9)), lead: Number(opt('lead', 8)), back: Number(opt('back', 60)) }
// A phone-sized window is not a phone page: src/core/device.ts calls a page a phone by its user
// agent, so the phone takes carry one, and each take checks the profile the game chose.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const SIZES = {
  desktop: { width: 1920, height: 1080, ratio: 1, touch: false },
  phone: { width: 390, height: 844, ratio: 2, touch: true },
  palm: { width: 720, height: 900, ratio: 2, touch: false },
}
/** The palm shot: metres from the plant for one of size 1, metres a second, and the game's own field of view. */
const PALM = { from: PLACE.from, to: PLACE.to, look: PLACE.look, speed: 9, lead: 3, fov: 80 }
const out = resolve(opt('out', '/tmp/mira-1015/clips')), dir = resolve(opt('dir', join(here, '..'))), tag = opt('tag', 'now')
const port = Number(opt('port', 5915)), still = has('stills')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('lod-drive-clips: deadline reached'); process.exit(2) }, Number(opt('minutes', 40)) * 60000).unref()

const server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
console.log(`server pid ${server.pid} on ${port}: ${dir}`)
process.once('exit', () => server.kill())
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => String(d).includes('listening') && ok())
  server.once('exit', (code) => fail(new Error(`the server exited with ${code}`)))
})

/** The first second: the filming rule wants a speed held within 3%, and nothing settling. */
function firstSecond(trace) {
  const rows = trace.slice(0, FPS), span = (list) => [Math.min(...list), Math.max(...list)], [slow, fast] = span(rows.map((r) => r.speed))
  const hubs = rows[0].wheels.map((_, k) => rows.map((r) => r.wheels[k]))
  return {
    speed: [slow, fast], speedChange: fast > 0.5 ? +((fast - slow) / fast).toFixed(4) : 0, vy: Math.max(...rows.map((r) => Math.abs(r.vy))), throttle: span(rows.map((r) => r.throttle)),
    grounded: span(rows.map((r) => r.grounded)), travel: hubs.map((h) => { const [a, b] = span(h); return +(b - a).toFixed(4) }),
  }
}

/** In the page: nothing still building, streaming or arriving, for `quiet` checks in a row. */
async function settle({ quiet, max }) {
  const s = window.mira, g = s.game, wall = window.__cinemaWall, start = wall()
  let calm = 0
  while (wall() - start < max) {
    await new Promise((ok) => setTimeout(ok, 100))
    const busy = (g.performance.pipelinesFresh ?? 0) > 0 || g.quality.isLoading || s.terrain.ready === false ||
      (s.terrain.preparing?.size ?? 0) > 0 || s.player?.object?.userData?.materializing === true || document.querySelector('.quality-change-veil')
    calm = busy ? 0 : calm + 1
    if (calm >= quiet) return Math.round(wall() - start)
  }
  return -1
}

/**
 * In the page: every open line through `at`, with the plants ahead of it counted. A plant counts
 * between 40 and 260 m away and within 14 degrees of the line; the ground must be dry and gentle
 * for `ahead` metres forward and `back` metres behind, and no trunk may stand on it.
 */
function aim({ at, back, ahead }) {
  const s = window.mira, t = s.terrain, sites = [...s.terrain.tropicFlora.getLayout().canopy, ...s.terrain.tropicFlora.getLayout().lagoon]
  const open = (fx, fz, far) => {
    let last = t.heightAt(at.x, at.z)
    for (let d = 4; d <= far; d += 4) {
      const x = at.x + fx * d, z = at.z + fz * d, h = t.heightAt(x, z), liquid = t.liquidHeightAt?.(x, z)
      if ((Number.isFinite(liquid) && liquid > h - 0.3) || Math.abs(h - last) / 4 > 0.35) return d - 4
      last = h
    }
    return far
  }
  const found = []
  for (let k = 0; k < 72; k++) {
    const heading = k * Math.PI / 36, fx = -Math.sin(heading), fz = -Math.cos(heading)
    let plants = 0, nearest = Infinity
    for (const site of sites) {
      const dx = site.x - at.x, dz = site.z - at.z, d = Math.hypot(dx, dz)
      if (d < 40 || d > 260) continue
      if ((dx * fx + dz * fz) / d > Math.cos(14 * Math.PI / 180)) { plants++; nearest = Math.min(nearest, d) }
    }
    // Nothing planted on the line itself: a trunk in the way stops the Buggy dead (the first take
    // of 24 December drove into a tree fern eighteen metres from where it was set down).
    let clear = Infinity
    for (const site of s.terrain.tropicFlora.getLayout().canopy) {
      const dx = site.x - at.x, dz = site.z - at.z, along = dx * fx + dz * fz
      if (along < -back - 6 || along > ahead + 6) continue
      // A fig's prop roots stand well out from its trunk.
      clear = Math.min(clear, Math.abs(dx * fz - dz * fx) - (site.kind === 'cathedral-fig' ? 4 : 1.2) * site.scale)
    }
    found.push({ heading: +heading.toFixed(4), plants, nearest: +nearest.toFixed(1), ahead: open(fx, fz, ahead), behind: open(-fx, -fz, back), clear: +Math.min(99, clear).toFixed(1) })
  }
  return found.filter((f) => f.ahead >= ahead && f.behind >= back && f.clear >= 0.3).map((f) => ({ ...f, x: at.x, z: at.z }))
}

/**
 * In the page: a world's plants as the shots need them. `field` is the plants' own levels and fades
 * (LodField), on builds that have it; `mobile` the profile the plants were built for, which a built
 * page offers no other way to read.
 */
function plantsOf(world) {
  const t = window.mira.terrain, lean = (material) => material.userData.leanFog === 'fx'
  if (world === 'ferns' || world === 'lava' || world === 'talus') {
    // Each instance of a mesh as a place and a size, for builds that keep no list of their own.
    const placed = (mesh, x, z, kind, unit) => Array.from({ length: mesh.count }, (_, i) => {
      const e = mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16), wide = (k) => Math.hypot(e[k], e[k + 1], e[k + 2])
      return { x: e[12] + x, y: e[13], z: e[14] + z, kind, scale: Math.max(wide(0), wide(4), wide(8)) / unit }
    })
    const ferns = t.cascadeFerns, rocks = t.volcanics.bankRocks, { talus, talusStones } = t.outcroppings
    const from = {
      ferns: () => ferns.stands.flatMap((s) => (s.sites ? s.sites.map((p) => ({ x: p.x, y: p.y, z: p.z, kind: 'fern', scale: p.scale / 1.86 })) : placed(s.meshes[0], s.x, s.z, 'fern', 1.86))),
      lava: () => (rocks.stones ? rocks.stones.map((p) => ({ x: p.x, y: p.y, z: p.z, kind: 'stone', scale: Math.max(p.sx, p.sy, p.sz) })) : rocks.blocks.flatMap((b) => placed(b.fine, b.x, b.z, 'stone', 1))),
      talus: () => talusStones.filter((p) => p.kind === 0).map((p) => ({ x: p.x, y: p.y, z: p.z, kind: 'stone', scale: p.radius / 2.5 })),
    }[world]
    const sites = window.__places ??= from()
    return { sites, field: world === 'ferns' ? ferns.field : world === 'lava' ? rocks.field : undefined, stats: {},
      mobile: world === 'ferns' ? lean(ferns.material) : world === 'lava' ? rocks.material.userData.leanFog === 'underwater' : lean(talus.material) }
  }
  if (world === 'desert') {
    const { forest, mobile } = t.biomeFlora.resources
    return { sites: t.biomeFlora.layout().sites.map((p) => ({ x: p.x, y: p.y, z: p.z, kind: p.species, scale: Math.max(p.height, p.girth) })), field: forest.field, stats: forest.stats, mobile }
  }
  if (world === 'fire') return { sites: t.fireFlora.sites, field: t.fireFlora.field, stats: t.fireFlora.stats, mobile: lean(t.fireFlora.surface.material) }
  if (world === 'mire') { const { sites, field, skin } = t.mireFlora.grove; return { sites, field, stats: {}, mobile: lean(skin.material) } }
  // A star-bloom stands about four metres tall, so the tall plants of the Mire can hide it.
  if (world === 'bloom') return { sites: (t.starBlooms?.sites ?? []).map((p) => ({ x: p.x, y: p.y, z: p.z, kind: 'bloom', scale: p.scale })), blocks: (t.mireFlora.grove?.sites ?? []).filter((p) => ['spire', 'crown', 'lantern'].includes(p.kind)), stats: {}, mobile: t.tropicFlora.mobile === true }
  return { sites: t.tropicFlora.getLayout().canopy, field: t.tropicFlora.fields?.[0], stats: t.tropicFlora.getStats(), mobile: t.tropicFlora.mobile === true }
}

/** In the page: the plant of its kind that stands most alone, seen from the side with the clearest view of it. */
function lonePalm({ near, from, kind, roomNeeded, world }) {
  const s = window.mira, t = s.terrain, { sites: canopy, blocks = [] } = window.__plantsOf(world), H = (x, z) => t.heightAt(x, z)
  let best = null
  canopy.forEach((site, index) => {
    if (site.kind !== kind || site.scale < 0.9 || (near && Math.hypot(site.x - near.x, site.z - near.z) > 700)) return
    const others = [...canopy, ...blocks].filter((o) => o !== site && Math.hypot(o.x - site.x, o.z - site.z) < from * site.scale + 40)
    for (let k = 0; k < 24; k++) {
      const a = k * Math.PI / 12, fx = Math.sin(a), fz = Math.cos(a), far = from * site.scale + 30
      // Room beside the line of sight, wider at the plant, and no ground in the way or water under the camera.
      let room = 99
      for (const o of others) {
        const dx = o.x - site.x, dz = o.z - site.z, along = dx * fx + dz * fz
        if (along < -30 || along > far) continue
        room = Math.min(room, Math.abs(dx * fz - dz * fx) - 5 * o.scale)
      }
      if (room < roomNeeded || (best && room <= best.room)) continue
      let open = true
      for (let d = 5; d < far && open; d += 5) {
        const x = site.x + fx * d, z = site.z + fz * d, h = H(x, z), liquid = t.liquidHeightAt?.(x, z)
        if ((Number.isFinite(liquid) && liquid > h - 0.3) || h > site.y + 2.5 || h < site.y - 14) open = false
      }
      if (open) best = { index, x: site.x, y: site.y, z: site.z, scale: site.scale, fx, fz, room: +room.toFixed(1) }
    }
  })
  return best
}

/** In the page: the whole clip. Frames go to the sink as RGB; the trace comes back. */
async function film({ scene, start, fps, seconds, epoch, hour, sink, still, palm, rehearse, world }) {
  const s = window.mira, g = s.game, wall = window.__cinemaWall
  s.params.set('camera.mode', 0)
  await s.capture.begin({ epochMs: epoch, seed: 'mira-1015' })
  s.params.set('sun.timeOfDay', hour)
  window.__placeAtStart(s, start)
  // Behind the body as just placed: the drawn car still has its old pose here, and a camera that starts
  // in front stays there, taking the drive for reversing (the drives of 24 December, 3:10 PM).
  if (!palm) s.camera.snapBehind(s.player.body.rotation())
  const ext = g.input.external, dt = 1000 / fps, trace = []
  // Hold the scene's speed with the throttle, and the line with the wheel, as a driver would:
  // left alone the Buggy drifts metres off a 60 m run-up on a cross slope, and into a trunk
  // (the third take of 24 December). It steers at a point 15 m further along the line.
  let sum = 0
  const fx = -Math.sin(start.heading), fz = -Math.cos(start.heading)
  const drive = () => {
    const pos = s.player.body.translation(), q = s.player.body.rotation()
    const along = (pos.x - start.x) * fx + (pos.z - start.z) * fz + 15
    const dx = start.x + fx * along - pos.x, dz = start.z + fz * along - pos.z
    const hx = -2 * (q.x * q.z + q.y * q.w), hz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    ext.x = Math.max(-1, Math.min(1, Math.atan2(hx * dz - hz * dx, hx * dx + hz * dz) / 0.35))
    const v = s.player.body.linvel(), short = scene.speed - Math.hypot(v.x, v.y, v.z), clamp = (n) => Math.max(0, Math.min(1, n))
    if (Math.abs(short) < 1.5) sum = clamp(sum + short * 0.4 / fps)
    ext.z = clamp(sum + short * 0.5)
  }
  // The palm: a straight move at one speed, already under way at frame 0, looking at the plant's middle.
  const V = g.camera.position.constructor
  let at = -scene.lead
  const dolly = () => {
    at += 1 / fps
    const d = scene.from * palm.scale - scene.speed * at, x = palm.x + palm.fx * d, z = palm.z + palm.fz * d
    ext.brakes = true
    s.camera.setCinematicPose(new V(x, s.terrain.heightAt(x, z) + 3, z), new V(palm.x, palm.y + scene.look * palm.scale, palm.z), scene.fov)
  }
  const act = palm ? dolly : drive
  const waitBuilt = async () => {
    const t = wall()
    while (((g.performance.pipelinesFresh ?? 0) > 0 || (s.terrain.preparing?.size ?? 0) > 0 || s.terrain.ready === false) && wall() - t < 10000) await new Promise((ok) => setTimeout(ok, 15))
  }
  if (rehearse) {
    // No picture kept: is the Buggy at its speed by frame 0, and all the way to the last one?
    let slowest = Infinity, i = 0
    const total = (scene.lead + seconds) * fps
    try {
      for (; i < total; i++) {
        drive(); s.capture.step(dt); if (i % 30 === 0) await waitBuilt()
        const v = s.player.body.linvel(), speed = Math.hypot(v.x, v.y, v.z)
        if (i >= scene.lead * fps) slowest = Math.min(slowest, speed)
        if ((i > scene.lead * fps * 0.6 && speed < scene.speed * 0.5) || slowest < scene.speed * 0.85) break
      }
    } finally { for (const k of Object.keys(ext)) delete ext[k]; s.capture.end() }
    return { clean: i >= total, stopped: +(i / fps).toFixed(1), slowest: Number.isFinite(slowest) ? +slowest.toFixed(2) : null }
  }
  for (let i = 0; i < scene.lead * fps; i++) { act(); s.capture.step(dt); if (i % 6 === 0) await waitBuilt() }
  const socket = new WebSocket(sink); socket.binaryType = 'arraybuffer'
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error('no sink')) })
  let ack = null; socket.onmessage = () => { const a = ack; ack = null; a?.() }
  const send = (data) => new Promise((ok) => { ack = ok; socket.send(data) })
  let sending = null, built = 0
  const before = window.__built?.length ?? 0
  try {
    for (let i = 0; i < seconds * fps; i++) {
      const shoot = !still || i % fps === 0
      act()
      if (!s.capture.step(dt, { grab: shoot })) throw new Error(`frame ${i} was not drawn`)
      built += g.performance.pipelinesFresh ?? 0
      const v = s.player.body.linvel(), row = { i, speed: +Math.hypot(v.x, v.y, v.z).toFixed(3), vy: +v.y.toFixed(3), throttle: +(ext.z ?? 0).toFixed(3),
        grounded: s.player.wheelsGrounded, wheels: s.player.getWaterWheels().map((w) => +w.y.toFixed(4)) }
      if (!palm) {
        // How squarely the camera looks along the line: 1 is straight ahead, below 0 is backward.
        const e = g.camera.matrixWorld.elements
        row.ahead = +((-e[8] * fx - e[10] * fz) / Math.hypot(e[8], e[10])).toFixed(3)
      }
      if (palm) {
        const c = g.camera.position, { field } = window.__plantsOf(world)
        row.distance = +Math.hypot(c.x - palm.x, c.y - palm.y, c.z - palm.z).toFixed(2)
        if (field) { row.plantLevel = field.level[palm.index]; row.plantMix = +field.mix[palm.index].toFixed(3) }
      }
      if (i % 6 === 0) {
        const p = s.player.body.translation(); row.at = [p.x, p.y, p.z].map((n) => +n.toFixed(2))
        row.flora = Object.fromEntries(Object.entries(window.__plantsOf(world).stats).filter(([, n]) => typeof n === 'number').map(([k, n]) => [k, +n.toFixed(2)]))
      }
      if (shoot) {
        const f = await s.capture.frame('rgb')
        if (sending) await sending
        sending = send(f.pixels); if (!window.__size) window.__size = [f.width, f.height]
      }
      trace.push(row)
    }
    await sending
  } finally {
    for (const k of Object.keys(ext)) delete ext[k]
    socket.close(); s.capture.end()
  }
  return { trace, built, names: window.__built?.slice(before) ?? null, builtBefore: before, backend: g.backend, level: g.quality.governor.level }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] })
let failed = 0
let line = opt('line') !== undefined ? JSON.parse(await readFile(resolve(opt('line')), 'utf8')) : null
const shots = String(opt('shots', 'grove')).split(','), levels = String(opt('levels', '3')).split(',').map(Number)
const takes = [
  ...(shots.includes('grove') && !line ? [{ shot: 'rehearsal', sizeName: 'rehearsal', levels: [0] }] : []),
  ...(shots.includes('grove') ? String(opt('sizes', 'desktop,phone')).split(',').map((sizeName) => ({ shot: 'grove', sizeName, levels })) : []),
  ...(shots.includes('palm') ? String(opt('palm-sizes', 'palm')).split(',').map((sizeName) => ({ shot: 'palm', sizeName, levels })) : []),
]
if (WORLD !== 'tropic' && shots.includes('grove')) throw new Error('the grove drive is a Tropic shot')
SIZES.rehearsal = { width: 480, height: 270, ratio: 1, touch: false }
try {
  for (const { shot, sizeName, levels } of takes) {
    const size = SIZES[sizeName]
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.ratio, isMobile: size.touch, hasTouch: size.touch, ...(size.touch ? { userAgent: PHONE_AGENT } : {}) })
    await context.addInitScript(() => { const now = performance.now.bind(performance); window.__cinemaWall = () => now()
      // Every pipeline the page builds, by name, so one built in view can be told.
      const built = window.__built = [], D = window.GPUDevice?.prototype
      for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) if (D?.[name]) { const make = D[name]; D[name] = function (d) { built.push(d.label); return make.call(this, d) } }
    })
    for (const level of levels) {
      const clip = shot === 'grove' ? `${tag}-grove-${sizeName}-L${level}` : `${tag}-${WORLD === 'tropic' ? shot : WORLD}${sizeName === 'palm' ? '' : `-${sizeName}`}-L${level}`, t0 = Date.now()
      const w = size.width * size.ratio, h = size.height * size.ratio
      const page = await context.newPage(), errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (m.type() === 'error' || /validation|device lost/i.test(m.text())) errors.push(m.text().slice(0, 300)) })
      const room = `lod1015-${Date.now().toString(36)}-${sizeName}`
      await page.goto(`http://127.0.0.1:${port}/?capture=1&autoplay=1&planet=${PLACE.planet}&seed=${SEED}&vehicle=buggy&daydream=0&gfx=${level}&room=${room}${opt('query') ? `&${opt('query')}` : ''}`)
      try {
        await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 300000 })
        const held = await page.evaluate(pageHoldLook, { look: {
          'gfx.auto': false, 'gfx.quality': level, 'daydream.seconds': 0, 'bots.count': 0, 'weather.storminess': 0,
          'sun.dayLength': 0, 'sun.spatialScale': 0, 'sun.timeOfDay': Number(opt('hour', 14)), 'camera.autoFollow': false, 'camera.distance': 6, ...JSON.parse(opt('params', '{}')) } })
        await page.evaluate(`window.__placeAtStart = ${placeAtStart}`)
        console.log(`${clip}: room after ${held.waitedMs} ms, missing ${held.missing.join(',') || 'none'}, settled ${await page.evaluate(settle, { quiet: 15, max: 120000 })} ms`)
        await page.evaluate(`window.__plantsOf = ${plantsOf}`)
        const profile = await page.evaluate((world) => (window.__plantsOf(world).mobile ? 'mobile' : 'desktop'), WORLD)
        if (profile !== (size.touch ? 'mobile' : 'desktop')) throw new Error(`the game runs its ${profile} profile on a ${sizeName} page`)
        // Stand at the owner's spot first, so the layout around it is the one in play.
        if (WORLD === 'tropic') await page.evaluate(({ at }) => window.__placeAtStart(window.mira, at), { at: AT })
        await page.evaluate(settle, { quiet: 10, max: 60000 })
        const palm = shot === 'palm' ? await page.evaluate(lonePalm, { near: WORLD === 'tropic' ? AT : null, from: PALM.from, kind: PLACE.kind, roomNeeded: PLACE.room, world: WORLD }) : null
        if (shot === 'palm' && !palm) throw new Error(`no ${PLACE.kind} stands alone here`)
        if (palm) console.log(`${clip}: palm ${JSON.stringify(palm)}`)
        if (shot === 'rehearsal') {
          const spots = [AT, ...[0, 1, 2, 3, 4, 5].map((k) => ({ x: AT.x + Math.sin(k * Math.PI / 3) * 28, z: AT.z + Math.cos(k * Math.PI / 3) * 28 }))]
          const lines = (await Promise.all(spots.map((at) => page.evaluate(aim, { at, back: SCENE.back + 8, ahead: SCENE.speed * SECONDS + 12 })))).flat().sort((a, b) => b.plants - a.plants).slice(0, 24)
          for (const one of lines) {
            const start = { x: one.x + Math.sin(one.heading) * SCENE.back, z: one.z + Math.cos(one.heading) * SCENE.back, heading: one.heading }
            const r = await page.evaluate(film, { scene: SCENE, start, fps: FPS, seconds: SECONDS, epoch: EPOCH, hour: 14, rehearse: true, world: WORLD })
            console.log(`rehearsal: ${JSON.stringify({ ...one, ...r })}`)
            if (r.clean) { line = one; break }
          }
          if (!line) throw new Error(`none of ${lines.length} lines could be driven at speed`)
          await writeFile(join(out, 'line.json'), JSON.stringify(line))
          await page.close()
          continue
        }
        if (shot === 'grove' && !line) throw new Error('no line was rehearsed')
        const heading = palm ? Math.atan2(palm.fx, palm.fz) : line.heading
        const start = palm ? { x: palm.x + palm.fx * (PALM.from * palm.scale + PALM.speed * PALM.lead + 14), z: palm.z + palm.fz * (PALM.from * palm.scale + PALM.speed * PALM.lead + 14), heading }
          : { x: line.x + Math.sin(heading) * SCENE.back, z: line.z + Math.cos(heading) * SCENE.back, heading }
        // Another world's plant may be far from the arrival pad: let its ground load before the run-up.
        if (WORLD !== 'tropic') {
          await page.evaluate((at) => window.__placeAtStart(window.mira, at), start)
          await page.evaluate(settle, { quiet: 10, max: 60000 })
        }
        const seconds = palm ? Math.round((PALM.from - PALM.to) * palm.scale / PALM.speed) : SECONDS
        await page.evaluate((r) => window.mira.game.renderer.setPixelRatio(r), size.ratio)
        const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: w * h * 3 + 1024 })
        await new Promise((ok) => wss.once('listening', ok))
        const input = ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-r', String(FPS), '-i', '-']
        const ff = spawn(process.env.FFMPEG ?? 'ffmpeg', still ? [...input, '-fps_mode', 'passthrough', join(out, `${clip}-%02d.png`)]
          : [...input, '-c:v', 'libx264', '-preset', 'fast', '-crf', '15', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, `${clip}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
        const ended = new Promise((ok) => ff.once('exit', ok))
        wss.on('connection', (ws) => ws.on('message', (data) => { const next = () => ws.send('ok'); ff.stdin.write(data) ? next() : ff.stdin.once('drain', next) }))
        try {
          const r = await page.evaluate(film, { scene: palm ? PALM : SCENE, palm, start, fps: FPS, seconds, epoch: EPOCH, hour: Number(opt('hour', 14)), sink: `ws://127.0.0.1:${wss.address().port}`, still, world: WORLD })
          ff.stdin.end(); const code = await ended
          const off = Math.max(...r.trace.filter((x) => x.at).map((x) => Math.abs((x.at[0] - start.x) * -Math.cos(heading) - (x.at[2] - start.z) * -Math.sin(heading))))
          const report = { clip, code, profile, ...(palm ? { palm } : { offLine: +off.toFixed(2) }), backend: r.backend, level: r.level, heading, start, seconds: (Date.now() - t0) / 1000, builtInView: r.built, builtNames: r.names, builtBefore: r.builtBefore,
            at: r.trace[0].at, firstSecond: firstSecond(r.trace), floraFirst: r.trace[0].flora, floraLast: r.trace.filter((x) => x.flora).at(-1).flora, errors: errors.splice(0) }
          console.log(JSON.stringify(report))
          // The filming rule: already under way on frame 0, at the scene's speed, and not slowing.
          const slowest = Math.min(...r.trace.map((x) => x.speed))
          if (!palm && slowest < SCENE.speed * 0.8) { failed++; console.log(`${clip} REFUSED: ${slowest} m/s at its slowest, the scene asks for ${SCENE.speed}`) }
          const ahead = Math.min(...r.trace.map((x) => x.ahead ?? 1))
          if (ahead < 0.8) { failed++; console.log(`${clip} REFUSED: the camera looks away from the drive (${ahead})`) }
          await writeFile(join(out, `${clip}.json`), JSON.stringify({ ...report, line, trace: r.trace }))
        } finally { ff.stdin.end(); wss.close() }
      } catch (e) { failed++; console.log(`${clip} FAILED ${e.message} ${errors.splice(0).join(' | ')}`) }
      await page.close()
    }
    await context.close()
  }
} finally { await browser.close(); server.kill() }
process.exitCode = failed ? 1 : 0
