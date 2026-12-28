/**
 * World arch (#993): the far view in the game's own arch, in the game's own frame.
 *
 *   node tools/dev/world-arch/farview-ingame.mjs <out-dir> [--only alpine-into-desert,alpine-into-desert-night] [--tiers] [--eye] [--no-game] [--phone] [--shimmer] [--round] [--surface] [--clip] [--parked 40,25,10] [--strengths 0,0.5,1,2] [--shade] [--solid] [--motion]
 *
 * With $NEXUS_URL set it uses that server and starts none; with $NEXUS_OUT set it writes there.
 * With --foot, park the buggy 8 and 25 m short of each ramp on Alpine, Desert, Ice and Fire.
 * Add --phone for the same approaches on a phone.
 * Otherwise it starts the dev server, records its process id and stops that process at the end.
 *
 * Each pair is lit on purpose. Both worlds' clocks are stopped at an hour with the sun well up at its
 * own arch, and the HOURS line says which; a pair named with -night has the far world in deep night
 * instead, and one named with -dusk has its sun just over the horizon, both at 25 m only. The game's own frame of the far world is taken at the picture's hour, and the SUN line says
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
 *  - with --round, in place of every other take: past the ring from its front to its back at 25 m, at 5 m/s,
 *    and back again at 20. A driver's own camera looks along the road there, with the opening out of sight
 *    most of the way, so this is the eye alone, always turned to the opening, 2.5 m over the ground; the
 *    car stands far off. round-<near>-into-<far>-<tier>-<slow|fast>-<seconds>s, a frame every half second,
 *    and every tenth while the land behind the opening is not all there. Painted, and live too unless
 *    --phone. A ROUND line for each says where the eye is, how much of the opening's width shows from
 *    there, how much of the land is in the picture (`land`), and what the picture is at (`phase`). The
 *    last line for each way gives the same over every frame drawn, not only those saved.
 *
 *  - with --land-hue alone, the live view into Alpine from Desert and Moon, buggy at 25, 15 and 7 m,
 *    strengths 0 and 1. Also a WebM from Desert parked for one swell with the eye 15 m back, then driving
 *    through. With time left in the 20 minute job, a phone page takes one painted Desert view at 25 m.
 *  - with --surface, in place of every other take: the opening's own surface at each of --strengths, the
 *    values of `arch.shimmer`, 0 being none. surface-<near>-into-<far>-<tier>-<place>-x<strength>, all from the
 *    same place in the same light, with the waves held at one point of their beat, so that nothing of the
 *    surface but its strength is different. The places: the driver's own view with the car 25 m and 8 m off,
 *    and an eye 25 m off and 65 degrees aside, where a pool mirrors most. Live, or painted with --phone. A
 *    SURFACE line for each says what the surface is at.
 *  - with --clip, in place of every other take or with --surface: the same strengths moving, for a still
 *    cannot show a sway. Frames 1/30 s apart by the game's own film capture, which draws without the
 *    interface and keeps the game's time, however long a frame takes. clip-<near>-into-<far>-<tier>-parked-x<strength>
 *    is 8 s from 25 m, square on to the middle of the opening; -drift- comes level from 40 m to 9 m in 8 s and on to 2.2 m, by
 *    when the surface lies still. Every clip begins at the same point of the waves and of the game's clock,
 *    under way for a second and a half before its first frame. The car stands behind the eye. An .mp4 each
 *    where there is an ffmpeg ($FFMPEG, or the usual places), else the frames in a folder and the command that
 *    makes one of them. A CLIP line says what the surface did, how many frames a second were taken and how
 *    long the rest will be.
 *  - with --clip --parked 40,25,10, in place of those two: 3 s from each of those distances, square on and
 *    standing still, which is how a surface has to show itself. clip-<near>-into-<far>-<tier>-parked-<distance>m-x<strength>.
 *    Every distance for the first pair, and the middle one of them for any pair after it.
 *  - with --shade, and nothing else: no arch to look through, but the real ground behind one, to find what makes it
 *    darker than the picture of it. The world, seed and hour of the drive film ($SHADE_WORLD, recipe:seed:hour, for
 *    another), the eye 28 m on from its ring the way a driver leaves it, looking along that way, everything held
 *    still. One frame as it is, then with the hills' shade off, the clouds' off, both off, the hollows' off, all three
 *    off, and as it is once more, which says how far to trust the rest. shade-<state>.png. A LIGHT line for each gives
 *    the mean light on the screen, linear, of the flattest open patch of ground on the left, in the middle and on the
 *    right, the same places every time, and what the game itself says each of the three is at.
 *  - with --solid, and nothing else: the opening as a solid thing beside the see-through one it was. Its material is
 *    switched in the page, so both are the same place, the same light and the same waves: solid-<place>-now, -before,
 *    and -again, which is the first once more and says how far to trust the rest. A DIFF line for each place gives how
 *    many pixels differ, in the opening and round it. The places: clear-25m on Alpine, the driver's own view; mist-40m
 *    on Mire in its own air, and mist-thick-40m with the most mist the settings allow, which must lie over the opening as it
 *    does over its stone; sea on the islands, from where there is water both before the ring and behind it. Then
 *    solid-range-<distance>m, 415 to 365 m off through a long lens, where the opening grows in (a GROWN line each).
 *    Last, past it at an angle at 15 m/s, for the pictures the frame before is mixed into: solid-pass-<now|before>.mp4, 60 frames
 *    a second, and solid-pass-<now|before>-moving and -standing, the same place under way and at rest, with no waves and
 *    no motion blur. The SHARP line says how much of the fine detail is left under way, in the opening and round it.
 *    Live, or painted with --phone.
 *  - with --motion, and nothing else: that last pass by alone, on a level whose temporal antialiasing is told how each
 *    pixel moved (Cinematic, and a phone's Ultra). Once as the opening is (-now), which tells it how what is seen
 *    through it moved, and once telling how its own sheet did, as before (-sheet). Judge by the two SHARP lines: with
 *    its own motion the opening should keep about as much of its detail as what is round it.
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
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'farview-ingame')
const has = flag => process.argv.includes(flag)
const onlyAt = process.argv.indexOf('--only')
const only = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : null
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

const USUAL = [{ near: 'alpine', far: 'desert', back: true }, { near: 'alpine', far: 'desert', late: 'night' }, { near: 'alpine', far: 'volcanic' }, { near: 'desert', far: 'archipelago' }]
const nameOf = p => `${p.near}-into-${p.far}${p.late ? `-${p.late}` : ''}`
/** The real ground's own light: the world, the eye and the ground it looks at, metres on from the ring and over the ground, and a patch's side; and what is off in each frame. */
const SHADE = has('--shade') ? {
  world: process.env.SHADE_WORLD ?? 'volcanic:982014:8', level: 3, eye: 28, up: 3.2, look: 46, from: 38, to: 44, patch: 3,
  states: [['as-it-is', []], ['hills-off', ['hills']], ['clouds-off', ['clouds']], ['hills-clouds-off', ['hills', 'clouds']], ['hollows-off', ['hollows']], ['all-off', ['hills', 'clouds', 'hollows']], ['as-it-is-again', []]],
} : null
const SHADES = { hills: 'light.landShadow', clouds: 'weather.cloudShadows', hollows: 'terrain.cavityAO' }
/** The solid opening's places: which world, by its public seed, or the seeds to try until one has an arch by the sea. */
const MOTION = has('--motion')
const SOLID = has('--solid') || MOTION ? {
  // The level to hold, or the one the page chose; and the two ways to draw the opening as it is passed.
  level: MOTION ? (has('--phone') ? 5 : 4) : null, ways: MOTION ? ['now', 'sheet'] : ['now', 'before'],
  scenes: MOTION ? [{ near: 'alpine', seeds: [seedOf('alpine')], far: 'desert', does: ['pass'] }] : [
    { near: 'alpine', seeds: [seedOf('alpine')], far: 'desert', does: ['clear', 'range', 'pass'] },
    { near: 'swamp', seeds: [seedOf('swamp')], far: 'desert', does: ['mist'] },
    { near: 'archipelago', seeds: ['12', '17', seedOf('archipelago')], far: 'desert', does: ['sea'] },
  ],
  // From high enough to look over the trees, which the ground's height knows nothing of.
  range: [415, 405, 395, 385, 365], lens: 8, over: { ups: [30, 40, 55, 75], clear: 6 },
  // Across the opening and out from it, metres, from one end of the way to the other.
  pass: { fps: 60, speed: 15, from: [-15, 27], to: [13, 15], up: 2.5, lead: 0.7, epoch: Date.UTC(2026, 11, 24, 20), sea: 100 },
} : null
/** The public worlds' own seeds (shared/publicWorldIdentity.ts). */
function seedOf(world) { return { alpine: '373048', swamp: '562949', archipelago: '8526' }[world] }
/** `--only` takes any two worlds, as near-into-far by recipe name, not only the usual three. */
const HUE = has('--land-hue')
const FOOT = has('--foot')
const PAIRS = FOOT ? ['alpine', 'desert', 'ice', 'volcanic'].map(near => ({ near, far: near === 'desert' ? 'alpine' : 'desert' }))
  : HUE ? [{ near: 'desert', far: 'alpine', drive: true }, { near: 'moon', far: 'alpine' }, { near: 'desert', far: 'alpine', phone: true }]
  : SHADE || SOLID ? [] : only?.map(name => USUAL.find(p => name === nameOf(p)) ?? { near: name.split('-into-')[0], far: name.split('-into-')[1].replace(/-(night|dusk)$/, ''), late: /-(night|dusk)$/.exec(name)?.[1] }) ?? USUAL
/** How high the sun may stand at an arch, degrees: well up and not overhead by day, well under by night, just up at dusk. And the hours tried, best first. */
const DAY = { up: [20, 62], hours: [15, 9.5, 14, 10.5, 12, 16, 8, 17, 7, 18, 6, 19, 5, 20, 4, 21, 3, 22, 2, 23, 1, 0] }
const NIGHT = { up: [-90, -25], hours: [0, 23, 1, 22, 2, 21, 3, 20, 4, 19, 5, 18, 6, 17, 7, 16, 8, 15, 9, 14, 10, 13, 11, 12] }
const DUSK = { up: [1, 7], hours: Array.from({ length: 48 }, (_, i) => (18 + (i % 2 ? -1 : 1) * Math.ceil(i / 2) / 2 + 24) % 24) }
const LATE = { night: NIGHT, dusk: DUSK }
const TIERS = [[0, 'painted'], [1, 'lowrate'], [2, 'live']]
const LIVE = TIERS[2]
const PHONE = has('--phone')
const DRIVE = PHONE ? [60, 40, 25, 12].map(d => [d, TIERS[0]]) : has('--tiers') ? [25, 40, 12, 6].flatMap(d => TIERS.map(t => [d, t])) : [...TIERS.map(t => [25, t]), [40, LIVE], [12, LIVE], [6, LIVE]]
const EYE = has('--eye') ? TIERS.flatMap(t => [60, 25, 8].map(d => [d, t])) : []
const EYE_ABOVE_SILL = 1.6
/** The way past the ring: how far off, how high over the ground, metres, and how fast there and back, metres a second. */
const ROUND = has('--round') ? { radius: 25, up: 2.5, ways: [['slow', 5, [0, 180]], ['fast', 20, [180, 0]]], tiers: PHONE ? [TIERS[0]] : [TIERS[0], LIVE] } : null
/** Where the opening's surface is shown from: the car's distance, or the eye's and how far aside it stands, metres and degrees. */
const SURFACE = HUE ? { places: [['25m', 25, 0], ['15m', 15, 0], ['7m', 7, 0]] } : has('--surface') ? { places: [['25m', 25, 0], ['8m', 8, 0], ['25m-aside', 25, 65]] } : null
/**
 * The clips: frames a second; seconds under way before the first; how high the eye is, metres over the road; the way
 * of each take, from how far to how far off and how fast, metres and metres a second; and how far up it looks, degrees,
 * null for the middle of the opening. The capture's clock starts at `epoch` each time, and the far sea's at `sea`.
 */
const CLIP = has('--clip') ? {
  fps: 30, lead: 1.5, up: 2.5, epoch: Date.UTC(2026, 11, 24, 20), sea: 100,
  takes: [{ take: 'parked', from: 25, to: 25, speed: 0, seconds: 8, pitch: null }, { take: 'drift', from: 40, to: 2.2, speed: 31 / 8, seconds: (40 - 2.2) / (31 / 8), pitch: 10 }],
} : null
const parkedAt = process.argv.indexOf('--parked')
const PARKED = CLIP && parkedAt > 0 ? process.argv[parkedAt + 1].split(',').map(Number) : null
if (PARKED && !PARKED.every(x => x >= 3 && x <= 60)) throw new Error(`--parked takes distances from 3 to 60 metres, not ${process.argv[parkedAt + 1]}`)
/** The clips of the pair at `index`. */
const clipTakes = index => (PARKED ? (index ? [PARKED[PARKED.length >> 1]] : PARKED).map(m => ({ take: `parked-${m}m`, from: m, to: m, speed: 0, seconds: 3, pitch: null })) : CLIP.takes)
const strengthsAt = process.argv.indexOf('--strengths')
const STRENGTHS = HUE ? [0, 1] : (strengthsAt > 0 ? process.argv[strengthsAt + 1] : '0,0.5,1,2').split(',').map(Number)
if (!STRENGTHS.every(x => x >= 0 && x <= 2)) throw new Error(`--strengths takes numbers from 0 to 2, not ${process.argv[strengthsAt + 1]}`)
/** Where the waves are when a surface is shown, radians: the same for every strength. */
const BEAT = [0, 2.1, 4.4]
/** A run of one kind of take alone. */
const ALONE = FOOT || ROUND !== null || SURFACE !== null || CLIP !== null
if (ALONE) { DRIVE.length = 0; EYE.length = 0 }
/** How far the buggy may roll from where it was put before a take is of the wrong place, metres. */
const SEAT_STRAY_M = 10
/** How long after a car has left the light is shown, seconds, and where it went through: metres over the sill and to one side. */
const SHIMMER = { at: [0.2, 0.4, 0.9], up: 1.2, side: 3 }
/** The opening's height, metres: the game's own number, read in the page once a world is up. */
let openingHeight = 0
const ENTER_LIMIT_MS = 240000, SITE_LIMIT_MS = 60000, PICTURE_LIMIT_MS = 40000, SETTLE_LIMIT_MS = 10000, FAR_SUN_LIMIT_MS = 30000
// A phone frame is a phone page: src/core/device.ts tells a phone by its user agent, not its size.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const PHONE_PAGE = { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
const PAGE = PHONE ? PHONE_PAGE : { viewport: SURFACE || CLIP || SOLID ? { width: 1440, height: 900 } : { width: 1280, height: 800 } }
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
async function enter(ctx, planet, row, worldSeed, bases, phone = PHONE) {
  const page = await ctx.newPage()
  page.on('pageerror', e => row.errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') row.errors.push(`console: ${m.text()}`) })
  await page.goto(`${base}/?planet=${planet}&seed=${worldSeed}&room=archview${planet}${Date.now().toString(36)}&vehicle=buggy&autoplay=1&daydream=0${CLIP || SOLID ? '&capture=1' : ''}`, { timeout: 60000 })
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
  if (phone) {
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (profile !== 'mobile') throw new Error(`not a phone page: it resolved the ${profile} quality profile`)
    console.log(`PHONE ${planet}: quality profile ${profile}`)
  }
  await sleep(300)
  await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.() && !!window.mira.worldArch.view, null, { timeout: SITE_LIMIT_MS })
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
    return !!sun && !!lit && sun !== before && view.settled && (sun[0] * lit.x + sun[1] * lit.y + sun[2] * lit.z) / Math.hypot(...sun) > 1 - 1e-9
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
    shown: view?.apertureMesh?.visible ?? null, farView: s.params.get('arch.farView')?.value ?? null, stats: view?.stats ? { ...view.stats, shade: { ...view.shade?.work, sun: view.uHill?.value.x } } : null,
  }
}, openingHeight)
const say = (name, m) => {
  const r = m.rows
  console.log(`FRAME ${name}: eye ${m.eyeOverSill.toFixed(2)} m over the sill, ${Math.abs(m.eyeBack).toFixed(1)} m back, exposure ${Number(m.exposure).toFixed(3)} (${clock()})`)
  if (r) console.log(`SILL ${name}: this world's sill row ${r.nearSill.toFixed(1)}, far sill row ${r.farSill.toFixed(1)}, far deck ends ${r.farDeckEdge.toFixed(1)}, level far ground ends ${r.farHorizon.toFixed(1)}: ${(r.farSill - r.farDeckEdge).toFixed(1)} rows of deck, ${Math.max(0, r.farDeckEdge - r.farHorizon).toFixed(1)} of level ground beyond it`)
  if (m.stats) console.log(`STANDING ${name}: ${m.stats.standingTriangles} triangles stand on the far world in one draw, ${m.stats.baseTriangles} of them bases; its ground is ${m.stats.groundTriangles}. Its hills take ${m.stats.shade.sun?.toFixed(2)} of the sun in their shade: ${m.stats.shade.sweeps} sweeps so far, the longest stage ${m.stats.shade.longest?.toFixed(1)} ms`)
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

/** Step the arch on until it shows `far`. What it shows. */
async function lookInto(page, far) {
  let shown = null
  for (let i = 0; i < 12; i++) {
    shown = await page.evaluate(() => window.mira.worldArch.selection?.() ?? null)
    if (shown?.recipe === far) return shown
    await page.evaluate(() => window.mira.worldArch.step(1))
    await sleep(400)
  }
  throw new Error(`the arch does not offer ${far}: it shows ${JSON.stringify(shown)}`)
}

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

/**
 * Take the eye round the ring from one angle to the other, 0 straight before its front and 180 behind it, and
 * write down what the picture is at in every frame the game draws. Copies of the canvas are made straight after
 * a draw, so nothing here holds the page up; they are turned into files once the way is done (`roundPicture`).
 */
const goRound = (page, way) => page.evaluate(async ({ radius, up, speed, from, to, height }) => {
  const s = window.mira, { game, terrain: t, camera } = s, view = s.worldArch.view, V = game.camera.position.constructor, next = () => new Promise(r => requestAnimationFrame(r))
  const { p, n } = t.worldArchSite().pose, sill = p[1] - height / 2, rad = Math.PI / 180, step = Math.sign(to - from)
  const spot = angle => { const c = Math.cos(angle * rad), k = Math.sin(angle * rad); return [p[0] + (n[0] * c + n[2] * k) * radius, p[2] + (n[2] * c - n[0] * k) * radius] }
  // The ground's height along the way, evened out over a few metres, or the eye would jolt at every rock.
  const ground = Array.from({ length: 181 }, (_, i) => { const [x, z] = spot(i); return Math.max(sill, t.heightAt(x, z)) })
  const level = angle => { let sum = 0, count = 0, top = -Infinity; for (let i = Math.max(0, Math.round(angle) - 12); i <= Math.min(180, Math.round(angle) + 12); i++) { sum += ground[i]; count++; if (Math.abs(i - angle) < 3) top = Math.max(top, ground[i]) } return Math.max(sum / count, top - up + 1) + up }
  const stand = angle => {
    const [x, z] = spot(angle), y = level(angle), dx = p[0] - x, dy = p[1] - y, dz = p[2] - z, long = Math.hypot(dx, dy, dz) / 2
    camera.setCinematicPose(new V(x, y, z), new V(x + dx / long, y + dy / long, z + dz / long), 62)
  }
  // The car far off, before the front.
  const bx = p[0] + n[0] * 115, bz = p[2] + n[2] * 115
  s.player.teleport({ x: bx, y: t.heightAt(bx, bz) + 3, z: bz, clone() { return { ...this } } }, 0)
  stand(from)
  const by = performance.now() + 40000
  while (!(s.worldArch.pictureSite?.() && view.tier === s.params.get('arch.farView').value && view.settled)) { if (performance.now() > by) throw new Error(`the picture was not at rest after 40 s: phase ${view.phase}, land ${view.land}, light ${view.fade}`); await next() }
  await new Promise(r => setTimeout(r, 1500))
  const draw = game.drawPresentedWorld, own = Object.hasOwn(game, 'drawPresentedWorld'), trace = [], pictures = window.archRound = []
  let angle = from, last = null, began = 0, due = 0, done = null
  const over = new Promise(r => { done = r })
  game.drawPresentedWorld = function (...args) {
    const drawn = draw.apply(this, args), now = performance.now()
    if (last === null) began = now
    const seconds = (now - began) / 1000
    const row = {
      seconds, angle, wait: last === null ? 0 : now - last, side: view.shownFront ? 'front' : 'back', drawn: view.apertureMesh.visible, width: Math.abs(Math.cos(angle * rad)),
      land: view.tier === 0 ? view.uLand.value : 1, phase: view.phase, dim: view.dim, piece: view.painting?.next ?? null, pieces: view.stats.pieces, light: view.fade,
    }
    // The very frame the land goes, whatever the time.
    const went = row.land < 1 && trace.at(-1)?.land >= 1
    trace.push(row)
    if (now >= due || went) {
      due = now + (row.land < 1 ? 100 : 500)
      const picture = { row }
      picture.ready = createImageBitmap(game.renderer.domElement).then(b => { picture.bitmap = b }, e => { picture.error = String(e) })
      pictures.push(picture)
    } else if (row.land < 1) due = Math.min(due, now + 100)
    // On by the time that passed, but no farther than a slow frame's worth: a stall is not a leap.
    if (last !== null) angle += step * speed * Math.min(0.1, (now - last) / 1000) / radius / rad
    last = now
    if ((to - angle) * step <= 0) done(); else stand(angle)
    return drawn
  }
  const limit = setTimeout(done, 120000)
  try { await over } finally { clearTimeout(limit); if (own) game.drawPresentedWorld = draw; else delete game.drawPresentedWorld }
  await Promise.all(pictures.map(q => q.ready))
  return { trace, pictures: pictures.map(q => ({ ...q.row, error: q.error ?? null })), arrived: (to - angle) * step <= 0 }
}, way)
/** One of those frames as a file's bytes. */
const roundPicture = async (page, index) => Buffer.from(await page.evaluate(async index => {
  const { bitmap } = window.archRound[index], sheet = new OffscreenCanvas(bitmap.width, bitmap.height)
  sheet.getContext('2d').drawImage(bitmap, 0, 0)
  bitmap.close()
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: 'image/png' })).arrayBuffer())
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}, index), 'base64')

/**
 * What makes the opening's frames differ by its strength alone, put in the page: the level the page chose for
 * itself is kept and no longer eased (a film's frames would read as slow ones and cost it its sharpness).
 */
const holdQuality = async (page, wanted = null) => {
  const level = await page.evaluate(wanted => { const { params, game } = window.mira; params.set('gfx.auto', false); if (wanted !== null) params.set('gfx.quality', wanted); return wanted ?? game.quality.governor.level }, wanted)
  await sleep(500)
  await page.waitForFunction(() => !window.mira.game.quality.isLoading, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
  const now = await page.evaluate(() => { const g = window.mira.game; return { auto: window.mira.params.get('gfx.auto').value, level: g.quality.governor.level, rung: g.quality.governor.rung, ratio: g.renderer.getPixelRatio(), canvas: [g.canvas.width, g.canvas.height] } })
  if (now.auto || now.level !== level) throw new Error(`the quality level would not be held: ${JSON.stringify(now)}`)
  return now
}
/** Set how strong the opening's surface is, and say what the page took. */
const setStrength = async (page, strength) => {
  const took = await page.evaluate(strength => {
    const { params, worldArch } = window.mira
    if (!worldArch.view?.pool) throw new Error('this build has no surface in the opening')
    params.set('arch.shimmer', strength)
    return params.get('arch.shimmer').value
  }, strength)
  if (Math.abs(took - strength) > 1e-6) throw new Error(`arch.shimmer did not take ${strength}: it reads ${took}`)
}

/** Film the live draw. The frame stepping capture ends on a terrain rebuild, just as the car crosses. */
async function landDrive(page, name) {
  await setStrength(page, 1)
  await seat(page, 15, 1)
  await sleep(2000)
  // The parked clip is 15 m from the eye. Leave the player in the ordinary chase camera through the crossing.
  const { eyeBack, vehicleBack } = await measure(page)
  await seat(page, 15 - (eyeBack - vehicleBack), 1)
  await page.waitForFunction(() => window.mira.worldArch.view.settled && window.miraChat?.net?.connected, null, { timeout: PICTURE_LIMIT_MS })
  await sleep(3000)
  const start = await measure(page)
  if (Math.abs(start.eyeBack - 15) > 1 || !(start.vehicleBack > 0) || !start.shown) throw new Error(`bad parked eye at ${start.eyeBack} m, car at ${start.vehicleBack} m`)
  const { video, ...report } = await page.evaluate(async () => {
    const s = window.mira, { game, archTransit, worldArch: { view } } = s, input = game.input.external
    const canvas = game.renderer.domElement, stream = canvas.captureStream(30)
    const film = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 12000000 }), chunks = []
    const saved = new Promise((resolve, reject) => {
      film.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      film.onerror = event => reject(event.error)
      film.onstop = resolve
    })
    const began = performance.now()
    let drove = 0, shown = 0, wave = 0, phase = view.pool.beat[0]
    try {
      film.start()
      // Wait for a whole swell even if the game takes short steps on slow frames.
      while (!shown || performance.now() - shown < 1500) {
        await new Promise(resolve => setTimeout(resolve, 20))
        const now = performance.now()
        if (now - began > 45000) throw new Error(`drive timed out after ${wave} radians of swell and ${drove ? now - drove : 0} ms driving`)
        if (!drove) {
          const next = view.pool.beat[0]
          wave += (next - phase + Math.PI * 2) % (Math.PI * 2)
          phase = next
          if (wave < Math.PI * 2 || now - began < 7000) continue
          drove = now
        }
        const v = s.player.body.linvel()
        input.y = Math.max(0, Math.min(1, 0.25 + (15 - Math.hypot(v.x, v.y, v.z)) * 0.5))
        if (!shown && archTransit.lastHold && !archTransit.changingWorlds && s.terrain.ready) shown = now
      }
    } finally {
      input.y = 0
      if (film.state !== 'inactive') film.stop()
      stream.getTracks().forEach(track => track.stop())
    }
    await saved
    const blob = new Blob(chunks, { type: film.mimeType })
    if (!blob.size) throw new Error('the game canvas produced no video')
    const reader = new FileReader()
    const video = await new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
    return { video, parkedMs: drove - began, wave, hold: archTransit.lastHold, recipe: s.planets.currentPlanet().id, revision: s.terrain.data.settings.alpineRevision }
  })
  const file = path.join(out, `${name}.webm`)
  await writeFile(file, Buffer.from(video, 'base64'))
  console.log(`DRIVE ${name} from ${start.eyeBack.toFixed(2)} m, parked ${report.parkedMs} ms, ${report.wave.toFixed(2)} radians, arrived by ${report.hold.how} in ${report.recipe} revision ${report.revision}`)
  if (report.hold.how !== 'arch' || report.recipe !== 'alpine' || report.revision !== 2) throw new Error('the drive did not exit through the Alpine Sierra arch')
  return { file, start, ...report }
}

/**
 * The film's eye and its frames, put in the page. The eye goes along the middle of the approach, over a road
 * evened out so it does not jolt. `begin` hands the game's loop to its film capture and puts the eye, the waves and
 * the far sea where every clip starts; `frame` steps the game once and returns what the opening was at, with the
 * picture as a JPEG if it is to be kept.
 */
const installFilm = (page, settings) => page.evaluate(({ height, fps, up, epoch, sea, beat }) => {
  const s = window.mira, { game, terrain: t, camera, capture } = s, V = game.camera.position.constructor, { p, n } = t.worldArchSite().pose, sill = p[1] - height / 2
  const STEP = 0.25, REACH = 60, count = REACH / STEP, clampAt = i => Math.min(count, Math.max(0, i))
  // The deck and the ramp off it, or the ground where that is higher; its highest within 2 m, then the mean of that over 6 m either way.
  const road = Array.from({ length: count + 1 }, (_, i) => { const d = i * STEP; return Math.max(t.heightAt(p[0] + n[0] * d, p[2] + n[2] * d), sill - Math.max(0, d - 15) * 0.2) })
  const over = (list, metres, how) => list.map((_, i) => { const span = []; for (let k = -metres / STEP; k <= metres / STEP; k++) span.push(list[clampAt(i + k)]); return how(span) })
  const even = over(over(road, 2, a => Math.max(...a)), 6, a => a.reduce((x, y) => x + y, 0) / a.length)
  const eyeAt = d => { const at = Math.min(count - 1e-6, Math.max(0, d / STEP)), i = Math.floor(at); return new V(p[0] + n[0] * d, even[i] + (even[i + 1] - even[i]) * (at - i) + up, p[2] + n[2] * d) }
  const lookFrom = (eye, pitch) => {
    if (pitch === null) return new V(...p).sub(eye).normalize().multiplyScalar(2).add(eye)
    const a = pitch * Math.PI / 180
    return new V(eye.x - n[0] * 2 * Math.cos(a), eye.y + 2 * Math.sin(a), eye.z - n[2] * 2 * Math.cos(a))
  }
  // The film camera follows its pose at two a second (ChaseCamera): a pose this many seconds ahead has the eye where it is wanted.
  const keep = Math.exp(-2 / fps), ahead = keep / (1 - keep) / fps
  // A way is along the approach, or a straight line past the opening at one height, or one place; the eye looks one way all along the last two.
  const along = (way, seconds) => (way.line ? new V(...way.line.start).addScaledVector(new V(...way.line.step), seconds) : eyeAt(way.from - way.speed * seconds))
  const look = (way, eye) => (way.line ? eye.clone().addScaledVector(new V(...way.line.look), 2) : lookFrom(eye, way.pitch))
  const pose = (way, seconds) => { const eye = along(way, seconds + ahead); camera.setCinematicPose(eye, look(way, eye), 62); return eye }
  let last = null
  window.archFilm = {
    stand(way, seconds) {
      camera.clearCinematicPose()
      const asked = pose(way, seconds), eye = along(way, seconds), c = camera.cinematic, copy = c.position.clone().sub(asked).setY(0)
      c.look.copy(look(way, eye)).add(copy)
      game.camera.position.copy(eye).add(copy); game.camera.fov = 62
      last = null
    },
    async begin(way, seconds) {
      await capture.begin({ epochMs: epoch, seed: 'world arch' })
      this.stand(way, seconds)
      const { view } = s.worldArch, { pool } = view
      pool.beat = [...beat]; pool.level = 1; pool.wake = 0
      view.lastEye.x = NaN; view.uTime.value = sea
    },
    async frame(way, seconds, grab) {
      pose(way, seconds)
      const drawn = capture.step(1000 / fps, { grab: !!grab }), { view } = s.worldArch, { pool } = view, eye = game.camera.position
      const off = (eye.x - p[0]) * n[0] + (eye.z - p[2]) * n[2], body = s.player.body.linvel()
      const row = {
        drawn, off, speed: last ? Math.hypot(eye.x - last.x, eye.z - last.z) * fps : null, rise: last ? (eye.y - last.y) * fps : null, whole: view.settled, shown: view.apertureMesh.visible,
        strength: s.params.get('arch.shimmer').value, mirror: pool.mirror, lean: pool.lean * 180 / Math.PI, beat: [...pool.beat], coming: view.crossingIn, car: Math.hypot(body.x, body.y, body.z), at: [eye.x, eye.y, eye.z], jpg: null,
      }
      last = eye.clone()
      if (grab && drawn) {
        const picture = await capture.frame('rgba'), sheet = new OffscreenCanvas(picture.width, picture.height)
        sheet.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(picture.pixels), picture.width, picture.height), 0, 0)
        const bytes = new Uint8Array(await (await sheet.convertToBlob(grab === 'png' ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.95 })).arrayBuffer())
        let text = ''
        for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        row.jpg = btoa(text)
        row.size = [picture.width, picture.height]
      }
      // The room's messages, the workers and the browser's own frame get their turn.
      await new Promise(resolve => { const timer = setTimeout(resolve, 60); requestAnimationFrame(() => { clearTimeout(timer); resolve() }) })
      return row
    },
  }
  return { steepest: Math.max(...even.slice(1).map((y, i) => Math.abs(y - even[i]) / STEP)) }
}, { height: openingHeight, beat: BEAT, ...settings })

/**
 * Stand the eye behind the ring and choose the ground to measure: of the open ground ahead the flattest patch on each
 * side and in the middle, out of the ring's own shadow, so that only the land, the clouds and the hollows are left to
 * darken it. Kept in the page for `lightOf`; where each lies is returned.
 */
const standForShade = (page, settings) => page.evaluate(async ({ eye, up, look, from, to, patch }) => {
  const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor, { archExitPose, ARCH_RING_CENTRE_Y, ARCH_RING_OUTER_RADIUS } = await import('/src/world/arch/contract.ts')
  const { p, n } = archExitPose(t.worldArchSite().pose, true), at = (on, aside) => [p[0] + n[0] * on - n[2] * aside, p[2] + n[2] * on + n[0] * aside]
  // The car waits on the other side of the ring, at the eye's back.
  const [bx, bz] = at(-60, 0)
  s.player.teleport({ x: bx, y: t.heightAt(bx, bz) + 3, z: bz, clone() { return { ...this } } }, 0)
  const [ex, ez] = at(eye, 0), [lx, lz] = at(look, 0), here = new V(ex, t.heightAt(ex, ez) + up, ez), way = new V(lx, t.heightAt(lx, lz), lz).sub(here).normalize()
  s.camera.setCinematicPose(here, here.clone().addScaledVector(way, 2), 62)
  window.archShade = { spots: null, choose() {
    const sun = window.__miraTerminator.sun, sz = sun[0] * n[0] + sun[2] * n[2], sx = sun[2] * n[0] - sun[0] * n[2]
    const inRing = (on, aside, y) => { const k = -on / sz; return k > 0 && Math.hypot(aside + sx * k, y - p[1] + sun[1] * k - ARCH_RING_CENTRE_Y) < ARCH_RING_OUTER_RADIUS + 2 }
    this.spots = [['left', -6.5, -4], ['middle', -2, 2], ['right', 4, 6.5]].map(([name, a, b]) => {
      let best = null
      for (let on = from; on <= to; on++) for (let aside = a; aside <= b; aside += 0.5) {
        const points = [], heights = []
        for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) { const [x, z] = at(on + (i / 11 - 0.5) * patch, aside + (j / 11 - 0.5) * patch), y = t.heightAt(x, z); points.push([x, y, z]); heights.push(y) }
        const rise = Math.max(...heights) - Math.min(...heights)
        if (!inRing(on, aside, heights[0]) && (!best || rise < best.rise)) best = { name, on, aside, rise, points }
      }
      return best
    }).filter(Boolean)
    return this.spots.map(({ points, ...spot }) => spot)
  } }
}, { ...settings })
/** Turn the named ones off and the others on, and wait until the game itself says so and has drawn them for a while. What it says. */
const setShades = (page, off) => page.evaluate(async ({ off, ids, limit }) => {
  const s = window.mira, { landShadowNow } = await import('/src/world/weather/terrainShade.ts'), { cloudShadowUniforms } = await import('/src/world/weather/cloudShadow.ts')
  for (const [name, id] of Object.entries(ids)) s.params.set(id, off.includes(name) ? 0 : 1)
  const now = () => ({ hills: landShadowNow.value, clouds: cloudShadowUniforms.strength.value, hollows: s.terrain.clip?.field.cavity.value ?? null })
  const until = performance.now() + limit
  for (let calm = 0; calm < 90;) {
    await new Promise(r => requestAnimationFrame(r))
    const is = now(), done = off.every(name => !(is[name] > 0)) && (off.includes('hills') || is.hills > 0) && (off.includes('hollows') || is.hollows > 0)
    calm = done && !s.game.quality.isLoading && !s.shell.transitioning && s.terrain.ready !== false ? calm + 1 : 0
    if (performance.now() > until) throw new Error(`the ground's light did not come to rest with ${off.join(' and ') || 'nothing'} off: ${JSON.stringify(is)}`)
  }
  return now()
}, { off, ids: SHADES, limit: PICTURE_LIMIT_MS })
/** The light on the screen at the chosen ground, linear, over four frames; the last of them as a file's bytes. */
const lightOf = page => page.evaluate(async () => {
  const { game } = window.mira, draw = game.drawPresentedWorld, own = Object.hasOwn(game, 'drawPresentedWorld'), { spots } = window.archShade, canvas = game.renderer.domElement
  const linear = v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }, sums = spots.map(() => [0, 0, 0, 0])
  let sheet = null
  for (let k = 0; k < 4; k++) {
    // Straight after a draw, while the canvas still holds it, with the camera that drew it.
    const { bitmap, camera } = await new Promise((resolve, reject) => {
      const limit = setTimeout(() => reject(new Error('no frame was drawn in 10 s')), 10000)
      game.drawPresentedWorld = function (...args) {
        const drawn = draw.apply(this, args)
        if (own) game.drawPresentedWorld = draw; else delete game.drawPresentedWorld
        clearTimeout(limit)
        const camera = game.camera.clone()
        createImageBitmap(canvas).then(bitmap => resolve({ bitmap, camera }), reject)
        return drawn
      }
    })
    camera.updateMatrixWorld(); camera.updateProjectionMatrix()
    sheet = new OffscreenCanvas(bitmap.width, bitmap.height)
    const pen = sheet.getContext('2d', { willReadFrequently: true })
    pen.drawImage(bitmap, 0, 0)
    bitmap.close()
    const { data } = pen.getImageData(0, 0, sheet.width, sheet.height)
    spots.forEach((spot, i) => {
      const seen = spot.points.map(([x, y, z]) => { const v = camera.position.clone().set(x, y, z).project(camera); return [Math.round((v.x + 1) / 2 * sheet.width), Math.round((1 - v.y) / 2 * sheet.height)] })
      if (k === 0) spot.box = [Math.min(...seen.map(q => q[0])), Math.min(...seen.map(q => q[1])), Math.max(...seen.map(q => q[0])), Math.max(...seen.map(q => q[1]))]
      for (const [x, y] of seen) {
        if (x < 0 || y < 0 || x >= sheet.width || y >= sheet.height) continue
        const o = (y * sheet.width + x) * 4
        for (let c = 0; c < 3; c++) sums[i][c] += linear(data[o + c])
        sums[i][3]++
      }
    })
    await new Promise(r => setTimeout(r, 120))
  }
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: 'image/png' })).arrayBuffer())
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  const p = game.camera.position
  return { png: btoa(text), camera: [p.x, p.y, p.z], exposure: game.renderer.toneMappingExposure, sun: [...window.__miraTerminator.sun], light: spots.map((spot, i) => ({ name: spot.name, box: spot.box, points: sums[i][3], rgb: sums[i].slice(0, 3).map(v => v / Math.max(1, sums[i][3])) })) }
})

/**
 * Draw the opening as it is, or see-through and sorted against the water as it was before it was made solid (it had a
 * dissolve too, at the end of its range alone), or solid with its sheet's motion in place of its picture's. What the page then says of it.
 */
const drawOpening = (page, how) => page.evaluate(async how => {
  const { registerAcrossWater, unregisterAcrossWater } = await import('/src/world/water/acrossSurface.ts')
  const mesh = window.mira.worldArch.view.apertureMesh, m = mesh.material, before = how === 'before'
  // Its own motion hangs on a `setup` of its own. Without that the material is built as any other, and it is a new program.
  const own = (m.userData.ownSetup ??= Object.hasOwn(m, 'setup') ? m.setup : null)
  if (how === 'sheet') { if (!own) throw new Error('this build gives the opening no motion of its own'); delete m.setup } else if (own) m.setup = own
  // three's own numbers: NoBlending 0, CustomBlending 5, ZeroFactor 200, OneFactor 201.
  if (!before && (m.userData.wasSolid ??= !m.transparent) !== true) throw new Error('this build has no solid opening')
  unregisterAcrossWater(mesh); mesh.renderOrder = 0
  m.transparent = before; m.blending = before ? 5 : 0; m.blendSrc = before ? 201 : 204; m.blendDst = before ? 200 : 205
  m.needsUpdate = true
  if (before) registerAcrossWater(mesh, 'auto')
  for (let i = 0; i < 90; i++) await new Promise(r => requestAnimationFrame(r))
  if (mesh.material !== m || m.transparent !== before) throw new Error('the opening was given another material meanwhile')
  return { transparent: m.transparent, order: mesh.renderOrder }
}, how)
/** Hold the waves at one point of their beat, or let them go. */
const holdWaves = (page, on) => page.evaluate(({ on, beat }) => { const { pool } = window.mira.worldArch.view; pool.beat = on ? new Proxy([...beat], { set: () => true }) : [...beat]; pool.level = 1; pool.wake = 0 }, { on, beat: BEAT })
/** Where the opening's ring is on the screen: its middle, and a radius across and up, in shares of the frame. */
const ringOnScreen = page => page.evaluate(async height => {
  const { ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS } = await import('/src/world/arch/contract.ts'), { terrain, game } = window.mira, { p, n } = terrain.worldArchSite().pose, V = game.camera.position.constructor
  const on = (x, y) => { const v = new V(p[0] + n[2] * x, p[1] + y, p[2] - n[0] * x).project(game.camera); return [(v.x + 1) / 2, (1 - v.y) / 2] }
  const c = on(0, ARCH_RING_CENTRE_Y), a = on(ARCH_RING_RADIUS, ARCH_RING_CENTRE_Y), b = on(0, ARCH_RING_CENTRE_Y + ARCH_RING_RADIUS)
  return { c, a: [a[0] - c[0], a[1] - c[1]], b: [b[0] - c[0], b[1] - c[1]], sill: on(0, -height / 2)[1] }
}, openingHeight)
/** For each pixel of a frame: 1 in the opening, 2 round it, 0 on the ring's stone, which neither counts. */
function maskOf({ c, a, b, sill }, w, h) {
  const mask = new Uint8Array(w * h), det = a[0] * b[1] - a[1] * b[0]
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (x + 0.5) / w - c[0], dy = (y + 0.5) / h - c[1], u = (dx * b[1] - dy * b[0]) / det, v = (a[0] * dy - a[1] * dx) / det, r = Math.hypot(u, v)
    mask[y * w + x] = r < 0.93 && (y + 0.5) / h < sill - 0.01 ? 1 : r > 1.35 ? 2 : 0
  }
  return mask
}
const pixelsOf = async file => { const { default: sharp } = await import('sharp'), { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, w: info.width, h: info.height } }
/** How two frames differ in the opening and round it: the share of pixels over 8 of 255 apart in any colour, and the mean difference. */
function differ(one, two, mask) {
  const sums = [0, 1, 2].map(() => ({ n: 0, over: 0, sum: 0 }))
  for (let i = 0; i < mask.length; i++) {
    const d = Math.max(...[0, 1, 2].map(k => Math.abs(one.data[i * 3 + k] - two.data[i * 3 + k]))), s = sums[mask[i]]
    s.n++; s.sum += d; if (d > 8) s.over++
  }
  return [1, 2].map(k => ({ over: 100 * sums[k].over / Math.max(1, sums[k].n), mean: sums[k].sum / Math.max(1, sums[k].n) }))
}
const sayDiff = ([inside, round]) => `${inside.over.toFixed(2)}% of the opening's pixels by over 8 of 255 (mean ${inside.mean.toFixed(2)}), ${round.over.toFixed(2)}% round it (${round.mean.toFixed(2)})`
/** How much fine detail a frame has in the opening and round it: the mean of how far each pixel's lightness is from its four neighbours'. */
function detail({ data, w, h }, mask) {
  const sums = [0, 0, 0], counts = [0, 0, 0], l = i => 0.2126 * data[i * 3] + 0.7152 * data[i * 3 + 1] + 0.0722 * data[i * 3 + 2]
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x, k = mask[i]; sums[k] += Math.abs(4 * l(i) - l(i - 1) - l(i + 1) - l(i - w) - l(i + w)); counts[k]++ }
  return [1, 2].map(k => sums[k] / Math.max(1, counts[k]))
}

/**
 * The eye alone, looking at the middle of the opening from `radius` metres off, `angle` degrees round from its front,
 * at the least of the heights `ups` from which the land leaves it free, by `clear` metres. Null where none does.
 */
const standOff = (page, way) => page.evaluate(({ radius, angle, ups, clear, fov, height }) => {
  const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor, { p, n } = t.worldArchSite().pose, rad = angle * Math.PI / 180, c = Math.cos(rad), k = Math.sin(rad)
  const x = p[0] + (n[0] * c + n[2] * k) * radius, z = p[2] + (n[2] * c - n[0] * k) * radius, top = (x, z) => Math.max(t.heightAt(x, z), t.liquidHeightAt?.(x, z) ?? -Infinity), ground = top(x, z)
  for (const up of ups) {
    const y = ground + up, foot = p[1] - height / 2 + 1 + clear
    let free = true
    for (let i = 1; i < 60 && free; i++) { const at = i / 60, r = radius * (1 - at); if (r > 22) free = y + (foot - y) * at - top(x + (p[0] - x) * at, z + (p[2] - z) * at) > Math.min(clear, up * 0.8) }
    if (!free) continue
    const long = Math.hypot(p[0] - x, p[1] - y, p[2] - z) / 2
    s.camera.setCinematicPose(new V(x, y, z), new V(x + (p[0] - x) / long, y + (p[1] - y) / long, z + (p[2] - z) / long), fov)
    return { up, ground, eye: [x, y, z], away: long * 2 }
  }
  return null
}, { ups: [2.5, 4, 6, 9, 13, 18, 25], clear: 1, fov: 62, height: openingHeight, ...way })
/** Where round the ring there is water both between the eye and it and beyond it: the best of all ways, and how much of each. */
const findSea = page => page.evaluate(() => {
  const t = window.mira.terrain, { p, n } = t.worldArchSite().pose, wet = (x, z) => (t.liquidHeightAt?.(x, z) ?? -Infinity) > t.heightAt(x, z) + 0.3
  let best = null
  // Both faces show the far world. On a headland only one may have water close enough for the foreground.
  for (const radius of [45, 60, 80, 105]) for (const face of [0, 180]) for (let angle = face - 70; angle <= face + 70; angle += 5) {
    const rad = angle * Math.PI / 180, c = Math.cos(rad), k = Math.sin(rad), ux = n[0] * c + n[2] * k, uz = n[2] * c - n[0] * k
    let before = 0, behind = 0
    for (let d = 18; d < radius - 4; d += 3) before += wet(p[0] + ux * d, p[2] + uz * d) ? 3 : 0
    for (let d = 18; d < 220; d += 3) behind += wet(p[0] - ux * d, p[2] - uz * d) ? 3 : 0
    const score = Math.min(before, 30) + Math.min(behind, 60) / 2
    if (before >= 9 && behind >= 24 && (!best || score > best.score)) best = { radius, angle, before, behind, score }
  }
  return best
})

/** The solid opening's takes on one page. `shoot(name)` saves a frame and returns its file. */
async function solidTakes(page, scene, row, take) {
  const tier = PHONE ? 0 : 2, whole = () => page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null && window.mira.worldArch.view.settled && !window.mira.game.quality.isLoading, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
  /** One place drawn solid, as before, and solid again. */
  const compare = async (stem, more = {}) => {
    const files = [], ring = await ringOnScreen(page)
    await holdWaves(page, true)
    try {
      for (const how of ['now', 'before', 'again']) {
        const is = await drawOpening(page, how)
        await sleep(1200)
        const file = path.join(out, `${stem}-${how}.png`)
        await page.screenshot({ path: file })
        files.push(file)
        console.log(`FRAME ${stem}-${how}: ${is.transparent ? `see-through, at order ${is.order}` : 'solid'} (${clock()})`)
      }
    } finally { await drawOpening(page, 'now').catch(() => {}); await holdWaves(page, false) }
    const [now, before, again] = await Promise.all(files.map(pixelsOf)), mask = maskOf(ring, now.w, now.h), changed = differ(now, before, mask), noise = differ(now, again, mask)
    console.log(`DIFF ${stem}: solid against see-through ${sayDiff(changed)}; solid against itself ${sayDiff(noise)}`)
    return { files, changed, noise, ...more }
  }
  for (const what of scene.does) {
    if (what === 'clear') await take('solid-clear-25m', async () => { const placed = await seat(page, 25, 1); await whole(); await sleep(3500); return compare('solid-clear-25m', { placed }) })
    if (what === 'mist') for (const [stem, thick] of [['solid-mist-40m', false], ['solid-mist-thick-40m', true]]) await take(stem, async () => {
      const id = 'post.volumetricFogDensity', was = await page.evaluate(({ id, thick }) => { const { params } = window.mira, p = params.get(id), was = p.value; if (thick) params.set(id, p.def.max); return { was, now: params.get(id).value, banks: params.get('weather.fogBanks')?.value ?? null } }, { id, thick })
      try {
        const placed = await seat(page, 40, 1)
        await whole(); await sleep(4000)
        console.log(`MIST ${stem}: ${id} at ${was.now}, the world's own fog banks at ${was.banks}`)
        return await compare(stem, { placed, mist: was })
      } finally { await page.evaluate(({ id, was }) => window.mira.params.set(id, was), { id, was: was.was }) }
    })
    if (what === 'sea') await take('solid-sea', async () => {
      const at = scene.sea
      const stood = await standOff(page, { radius: at.radius, angle: at.angle })
      if (!stood) throw new Error('the land hides the opening from there')
      console.log(`SEA solid-sea: ${at.before} m of water between the eye and the ring and ${at.behind} m behind it, ${at.radius} m off, ${at.angle} deg round, the eye ${stood.up} m up`)
      // The eye follows its pose at two a second: from the car's place it is there to the millimetre after seven.
      await whole(); await sleep(7000)
      return compare('solid-sea', { at, stood })
    })
    if (what === 'range') {
      let from = null
      for (const angle of [0, 10, -10, 20, -20, 35, -35, 50, -50]) { const stood = await standOff(page, { radius: Math.min(...SOLID.range), angle, ...SOLID.over }); if (stood && (!from || stood.up < from.up)) from = { angle, up: stood.up } }
      for (const radius of SOLID.range) await take(`solid-range-${radius}m`, async () => {
        if (!from) throw new Error('the land hides the opening from everywhere tried')
        const stood = await standOff(page, { radius, angle: from.angle, ...SOLID.over, fov: SOLID.lens })
        if (!stood) throw new Error('the land hides the opening from there')
        await sleep(radius === SOLID.range[0] ? 6000 : 2500)
        const is = await page.evaluate(() => { const { view } = window.mira.worldArch, m = view.apertureMesh; return { shown: m.visible, scale: m.matrixWorld.getMaxScaleOnAxis(), solid: !m.material.transparent } }), ring = await ringOnScreen(page), file = path.join(out, `solid-range-${radius}m.png`)
        await page.screenshot({ path: file })
        const wide = Math.hypot(ring.a[0] * PAGE.viewport.width, ring.a[1] * PAGE.viewport.height) * 2 * Math.tan(SOLID.lens * Math.PI / 360) / Math.tan(62 * Math.PI / 360)
        console.log(`GROWN solid-range-${radius}m: ${is.shown ? `at ${(is.scale * 100).toFixed(1)}% of its size` : 'not drawn'}, the eye ${stood.away.toFixed(0)} m from it, ${stood.up} m up and ${from.angle} deg round; its whole width would be ${wide.toFixed(0)} pixels of the game's own view (${clock()})`)
        return { file, ...is, stood }
      })
    }
    if (what === 'pass') await passBy(page, take)
  }
  await page.evaluate(() => { window.mira.camera.clearCinematicPose?.() })

  async function passBy(page, take) {
    const { fps, speed, from, to, up, lead, epoch, sea } = SOLID.pass
    await setTier(page, tier)
    await seat(page, 100, 1)
    await installFilm(page, { fps, up, epoch, sea })
    const line = await page.evaluate(({ from, to, up, speed, lead }) => {
      const { terrain: t } = window.mira, { p, n } = t.worldArchSite().pose, at = ([side, off]) => [p[0] + n[2] * side + n[0] * off, p[2] - n[0] * side + n[2] * off], a = at(from), b = at(to), long = Math.hypot(b[0] - a[0], b[1] - a[1])
      let top = -Infinity
      for (let d = -speed * lead - 8; d <= long + 8; d += 0.5) top = Math.max(top, t.heightAt(a[0] + (b[0] - a[0]) * d / long, a[1] + (b[1] - a[1]) * d / long))
      const y = top + up, mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], look = [p[0] - mid[0], p[1] - y, p[2] - mid[1]], far = Math.hypot(...look)
      return { start: [a[0], y, a[1]], step: [(b[0] - a[0]) / long * speed, 0, (b[1] - a[1]) / long * speed], look: look.map(v => v / far), seconds: long / speed }
    }, { from, to, up, speed, lead })
    const before = Math.round(lead * fps), count = Math.floor(line.seconds * fps), half = count >> 1
    /** Film `way`: every frame to `frames`, or only the last of `count`. */
    const film = async (way, count, frames) => {
      await page.evaluate(({ way, lead }) => window.archFilm.stand(way, -lead), { way, lead })
      await sleep(2500)
      await page.waitForFunction(() => window.mira.worldArch.view.settled && window.mira.terrain.ready !== false && !window.mira.game.quality.isLoading, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
      let got = null
      try {
        await page.evaluate(({ way, at }) => window.archFilm.begin(way, at), { way, at: -(before + 1) / fps })
        for (let i = -before; i < count; i++) {
          const last = i === count - 1, at = await page.evaluate(({ way, seconds, grab }) => window.archFilm.frame(way, seconds, grab), { way, seconds: i / fps, grab: frames ? i >= 0 : last ? 'png' : false })
          if (frames && i >= 0) { if (!at.jpg) throw new Error(`frame ${i} was not drawn`); await writeFile(path.join(frames, `${String(i).padStart(5, '0')}.jpg`), Buffer.from(at.jpg, 'base64')) }
          if (last) got = at
        }
        return { ...got, ring: await ringOnScreen(page) }
      } finally { await page.evaluate(() => window.mira.capture.end()).catch(() => {}) }
    }
    const keeps = await page.evaluate(() => window.mira.game.postChain?.built?.hasVelocityMrt === true)
    if (MOTION && !keeps) throw new Error('the pass keeps no motion on this level: there is nothing to compare')
    for (const how of SOLID.ways) {
      await take(`solid-pass-${how}`, async () => {
        const stem = `solid-pass-${how}`, frames = path.join(out, stem), file = path.join(out, `${stem}.mp4`)
        await rm(frames, { recursive: true, force: true }); await mkdir(frames, { recursive: true })
        await setStrength(page, 1)
        await drawOpening(page, how)
        const end = await film({ line }, count, frames), made = FFMPEG ? spawnSync(FFMPEG, encodeWith(frames, file, fps), { timeout: 300000 }) : null
        if (made?.status === 0) await rm(frames, { recursive: true })
        else console.log(`NOT ENCODED, the frames are kept. To encode: ffmpeg ${encodeWith(stem, `${stem}.mp4`, fps).join(' ')}`)
        console.log(`CLIP ${stem}: ${(count / fps).toFixed(1)} s, ${count} frames, past at ${speed} m/s (the last frame at ${end.speed?.toFixed(1)}), ${from[1]} to ${to[1]} m off (${clock()})`)
        return { file: made?.status === 0 ? file : frames }
      })
      await take(`solid-pass-${how}-sharp`, async () => {
        const stem = `solid-pass-${how}`, blur = await page.evaluate(() => { const { params } = window.mira, was = params.get('post.motionBlur')?.value ?? null; if (was !== null) params.set('post.motionBlur', 0); return was })
        try {
          await setStrength(page, 0)
          await sleep(1500)
          await drawOpening(page, how)
          const moving = await film({ line }, half, null)
          // The same place at rest: what the frame looks like when the frames before it were all alike.
          const standing = await film({ line: { start: moving.at, step: [0, 0, 0], look: line.look } }, half, null)
          const files = []
          for (const [name, got] of [['moving', moving], ['standing', standing]]) { const file = path.join(out, `${stem}-${name}.png`); await writeFile(file, Buffer.from(got.jpg, 'base64')); files.push(file) }
          const [a, b] = await Promise.all(files.map(pixelsOf)), mask = maskOf(standing.ring, b.w, b.h), [inA, roundA] = detail(a, mask), [inB, roundB] = detail(b, mask), apart = Math.hypot(...moving.at.map((v, i) => v - standing.at[i]))
          console.log(`SHARP ${stem}: under way at ${moving.speed.toFixed(1)} m/s the opening keeps ${(100 * inA / inB).toFixed(0)}% of its fine detail at rest, what is round it ${(100 * roundA / roundB).toFixed(0)}%; the two eyes ${(apart * 100).toFixed(1)} cm apart, motion ${keeps ? 'told by each pixel' : 'worked out from depth'} (${clock()})`)
          return { files, inside: inA / inB, round: roundA / roundB, apart }
        } finally { if (blur !== null) await page.evaluate(v => window.mira.params.set('post.motionBlur', v), blur); await setStrength(page, 1); await drawOpening(page, 'now').catch(() => {}) }
      })
    }
  }
}

const FFMPEG = CLIP || SOLID ? [process.env.FFMPEG, '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'].find(f => f && spawnSync(f, ['-version'], { timeout: 10000 }).status === 0) : null
/** What turns a folder of frames into a clip: the picture's colours said outright, or a player guesses them from its size. */
const encodeWith = (frames, film, fps = CLIP.fps) => ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(frames, '%05d.jpg'), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709', '-c:v', 'libx264', '-crf', '17', '-movflags', '+faststart', film]
/** Frames stepped by the film so far and the seconds they took, and how many the whole run has. */
const pace = { frames: 0, seconds: 0, all: 0 }
if (CLIP) pace.all = STRENGTHS.length * PAIRS.flatMap((_, index) => clipTakes(index)).reduce((sum, { seconds }) => sum + Math.round((seconds + CLIP.lead) * CLIP.fps), 0)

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

  if (SHADE) {
    const [planet, seedText, hourText] = SHADE.world.split(':'), row = { name: `shade-${planet}`, takes: [], errors: [] }
    results.pairs.push(row)
    try {
      const { page } = await enter(ctx, planet, row, seedText, true), q = row.quality = await holdQuality(page, SHADE.level)
      console.log(`QUALITY ${row.name}: held at level ${q.level}, rung ${q.rung}, scale ${q.ratio.toFixed(2)}, canvas ${q.canvas.join(' x ')}`)
      // The clouds stand where they are, or the last frame's shade is not the first's.
      await page.evaluate(() => { window.mira.params.set('weather.cloudSpeed', 0) })
      await standForShade(page, SHADE)
      await sleep(5000)
      const hour = await setHour(page, false, { up: [-90, 90], hours: [Number(hourText)] })
      row.spots = await page.evaluate(() => window.archShade.choose())
      if (!row.spots.length) throw new Error("all of the ground ahead lies in the ring's own shadow")
      console.log(`LIGHT ${row.name}: seed ${seedText}, ${hour.hour} h, the sun ${hour.high.toFixed(1)} deg up; the eye ${SHADE.eye} m on from the ring; ${row.spots.map(p => `${p.name} is ${p.on} m on and ${p.aside} to the right, flat to ${(p.rise * 100).toFixed(0)} cm in ${SHADE.patch} m`).join('; ')}`)
      await hideInterface(page)
      let first = null
      for (const [state, off] of SHADE.states) {
        const entry = { name: `shade-${state}`, ok: false }
        row.takes.push(entry)
        try {
          const is = await setShades(page, off)
          await sleep(1500)
          const { png, ...seen } = await lightOf(page)
          entry.file = path.join(out, `shade-${state}.png`)
          await writeFile(entry.file, Buffer.from(png, 'base64'))
          Object.assign(entry, { is, ...seen, ok: seen.light.every(l => l.points > 0) })
          first ??= seen
          const moved = Math.hypot(...seen.camera.map((v, i) => v - first.camera[i])), turned = Math.acos(Math.min(1, seen.sun.reduce((sum, v, i) => sum + v * first.sun[i], 0) / Math.hypot(...seen.sun) / Math.hypot(...first.sun))) * 180 / Math.PI
          console.log(`LIGHT shade-${state}: hills at ${is.hills.toFixed(2)}, clouds at ${is.clouds.toFixed(2)}, hollows at ${is.hollows}; ${seen.light.map((l, i) => `${l.name} ${l.rgb.map(v => v.toFixed(3)).join(' ')} (${(l.rgb[0] / Math.max(first.light[i].rgb[0], 1e-6)).toFixed(2)} times the first in red)`).join('; ')}; exposure ${seen.exposure.toFixed(3)}, since the first the eye moved ${moved.toFixed(3)} m and the sun ${turned.toFixed(2)} deg (${clock()})`)
          if (!entry.ok) throw new Error('a patch is out of the frame')
        } catch (e) { entry.ok = false; entry.error = String(e); failed(entry.name, e) }
      }
      console.log(`LIGHT ${row.name}: in the frames ${first?.light.map(l => `${l.name} is ${l.box.join(' ')}`).join('; ') ?? 'nothing was measured'} (left top right bottom)`)
    } catch (e) { if (e instanceof Stop) throw e; row.error = String(e); failed(row.name, e) }
    for (const text of new Set(row.errors)) console.log(`PAGE ${row.name}: ${text.slice(0, 300)}`)
  }

  for (const scene of SOLID?.scenes ?? []) {
    const row = { name: `solid-${scene.near}`, takes: [], errors: [] }
    results.pairs.push(row)
    const take = async (name, body) => {
      const entry = { name, ok: false }
      row.takes.push(entry)
      try { Object.assign(entry, await body(), { ok: true }); passed() } catch (e) { entry.error = String(e); failed(name, e) }
    }
    let page = null
    try {
      for (const seed of scene.seeds) {
        ({ page } = await enter(ctx, scene.near, row, seed, false))
        if (!scene.does.includes('sea')) break
        scene.sea = await findSea(page)
        if (scene.sea) break
        console.log(`NOTE ${row.name}: seed ${seed} has no water both before its ring and behind it`)
        await page.close(); page = null
      }
      if (!page) throw new Error(`no arch by the sea in seeds ${scene.seeds.join(', ')}`)
      row.destination = await lookInto(page, scene.far)
      await setTier(page, PHONE ? 0 : 2)
      await seat(page, 25, 1)
      await page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
      const hours = row.hours = { near: await setHour(page, false, DAY), far: await setHour(page, true, DAY) }, q = row.quality = await holdQuality(page, SOLID.level)
      console.log(`HOURS ${row.name}: ${sayHour(scene.near, hours.near)}; ${sayHour(scene.far, hours.far)}; quality held at level ${q.level}, scale ${q.ratio.toFixed(2)}, canvas ${q.canvas.join(' x ')} (${clock()})`)
      await setStrength(page, 1)
      await hideInterface(page)
      await solidTakes(page, scene, row, take)
    } catch (e) { if (e instanceof Stop) throw e; row.error = String(e); failed(row.name, e) } finally { await page?.close().catch(() => {}) }
    for (const text of new Set(row.errors.slice(0, 30))) console.log(`PAGE ${row.name}: ${text.slice(0, 300)}`)
  }

  let near = null, farWorld = null
  for (const [index, pair] of PAIRS.entries()) {
    if (pair.phone && Date.now() - started > 600000) { console.log('Skipping the optional phone still to stay within the job limit'); break }
    const phone = PHONE || pair.phone
    const name = nameOf(pair) + (pair.phone ? '-phone' : '')
    const row = { name, takes: [], errors: [] }
    results.pairs.push(row)
    const take = async (label, body) => {
      const entry = { name: label, ok: false }
      row.takes.push(entry)
      const file = path.join(out, `${label}.png`)
      try {
        Object.assign(entry, { file }, await body(), { ok: true })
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
        const context = pair.phone ? await browser.newContext(PHONE_PAGE) : ctx
        near = { planet: pair.near, ...(await enter(context, pair.near, row, seed, false, phone)) }
      }
      const { page } = near
      const shown = row.destination = await lookInto(page, pair.far)

      // The picture's ground first, with nothing else loading beside it: a wait that runs out here is the picture's own fault.
      const asked = Date.now()
      await setTier(page, phone ? 0 : 2)
      await seat(page, 25, 1)
      await page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
      console.log(`PICTURE ${name}: its ground is there after ${((Date.now() - asked) / 1000).toFixed(1)} s`)
      // The far world loads behind the takes: its own frame is the last take and need not wait for it.
      if (!has('--no-game') && !ALONE && farWorld?.key !== `${pair.far}:${shown.seed}`) farWorld = { key: `${pair.far}:${shown.seed}`, entry: enter(ctx, pair.far, row, shown.seed, true) }
      const farEntry = has('--no-game') || ALONE ? null : farWorld.entry
      farEntry?.catch(() => {})
      // This world by day either way: what is judged is the picture.
      const hours = row.hours = { near: await setHour(page, false, DAY), far: await setHour(page, true, LATE[pair.late] ?? DAY) }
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
      if (FOOT) {
        const feet = row.feet = await page.evaluate(async () => {
          const { ARCH_DECK_FRONT, ARCH_DECK_BACK, ARCH_OPENING_HEIGHT, archRampRun, archCausewayFoot } = await import('/src/world/arch/contract.ts')
          const terrain = window.mira.terrain, site = terrain.worldArchSite(), { p, n } = site.pose
          return [1, -1].map(face => {
            const ground = d => terrain.heightAt(p[0] + face * n[0] * d, p[2] + face * n[2] * d) - p[1] + ARCH_OPENING_HEIGHT / 2
            const deck = face > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK
            const end = site.wet ? archCausewayFoot(deck, ground) : deck + archRampRun(d => ground(deck + d)).length
            return { face, end }
          })
        })
        for (const { face, end } of feet) for (const back of [8, 25]) {
          await drive(`foot-${pair.near}-${phone ? 'phone' : 'desktop'}-${face > 0 ? 'front' : 'back'}-${back}m`, end + back, phone ? 0 : 2, face)
        }
      }
      const beside = []
      for (const [distance, [tier, label]] of pair.late ? DRIVE.filter(([d]) => d === 25) : DRIVE) {
        const got = await drive(`drive-${name}-${label}-${distance}m`, distance, tier, 1)
        if (label === BESIDE.label && BESIDE.at.includes(distance) && got.ok) beside.push([distance, got])
      }
      if (pair.back && !ALONE) await drive(`back-${name}-live-25m`, 25, 2, -1)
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

      for (const [tier, label] of ROUND?.tiers ?? []) for (const [pace, speed, [from, to]] of ROUND.ways) await take(`round-${name}-${label}-${pace}`, async () => {
        const stem = `round-${name}-${label}-${pace}`
        await setTier(page, tier)
        const { trace, pictures, arrived } = await goRound(page, { radius: ROUND.radius, up: ROUND.up, speed, from, to, height: openingHeight })
        const files = [], where = r => `${r.angle.toFixed(0)} deg round, ${r.drawn ? `${(r.width * 100).toFixed(0)}% of the opening's width` : 'the opening behind its stone'}`
        for (const [i, r] of pictures.entries()) {
          if (r.error) { console.log(`NOTE ${stem}: no picture at ${r.seconds.toFixed(1)} s: ${r.error}`); continue }
          const file = path.join(out, `${stem}-${r.seconds.toFixed(2).padStart(5, '0')}s.png`)
          await writeFile(file, await roundPicture(page, i))
          files.push(file)
          console.log(`ROUND ${path.basename(file, '.png')}: ${where(r)}, picture of the ${r.side}, land ${r.land.toFixed(2)}, phase ${r.phase}, dim ${r.dim.toFixed(2)}${r.piece === null ? '' : `, piece ${r.piece} next`}`)
        }
        // What a driver could have seen of it: only frames with the opening drawn count.
        const seen = trace.filter(r => r.drawn), bare = seen.filter(r => r.land < 1), none = seen.filter(r => r.land === 0), waits = trace.slice(1).map(r => r.wait).sort((a, b) => a - b)
        const most = trace.reduce((m, r, i) => Math.max(m, i ? r.pieces - trace[i - 1].pieces : 0), 0), turn = trace.findIndex((r, i) => i && r.side !== trace[i - 1].side)
        console.log(`ROUND ${stem} in all: ${trace.length} frames, ${waits.length ? waits[waits.length >> 1].toFixed(0) : '?'} ms apart, at most ${waits.length ? waits.at(-1).toFixed(0) : '?'}; the picture changed sides ${turn < 0 ? 'NEVER' : `at ${where(trace[turn])}`}; ${bare.length ? `land missing or clearing in ${bare.length} drawn frames, ${bare[0].seconds.toFixed(2)} to ${bare.at(-1).seconds.toFixed(2)} s, none of it in ${none.length}, at most ${(Math.max(...bare.map(r => r.width)) * 100).toFixed(0)}% of the opening's width showing meanwhile` : 'all of the land in every drawn frame'}; at most ${most} pieces painted in a frame; dim never under ${Math.min(...seen.map(r => r.dim)).toFixed(2)} (${clock()})`)
        if (!arrived) throw new Error('the way round was not done after two minutes')
        if (most > 1) throw new Error(`a frame painted ${most} pieces`)
        if (turn < 0) throw new Error('the picture never changed to the other side')
        if (tier === 0 && !(trace.at(-1).land >= 1)) throw new Error(`the land was not all there at the end: ${trace.at(-1).land}`)
        return { files, trace }
      })

      if (SURFACE || CLIP) {
        const q = row.quality = await holdQuality(page)
        console.log(`QUALITY ${name}: held at level ${q.level}, rung ${q.rung}, scale ${q.ratio.toFixed(2)}, canvas ${q.canvas.join(' x ')}`)
      }
      for (const [place, distance, aside] of pair.phone ? SURFACE.places.slice(0, 1) : SURFACE?.places ?? []) {
        const [tier, label] = phone ? TIERS[0] : LIVE, stem = `surface-${name}-${label}-${place}`
        let stood = null
        for (const strength of pair.phone ? [1] : STRENGTHS) await take(`${stem}-x${strength}`, async () => {
          if (!stood) {
            await setTier(page, tier)
            const placed = await seat(page, aside ? 60 : distance, 1)
            if (aside) await page.evaluate(({ distance, aside, height }) => {
              const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor, { p, n } = t.worldArchSite().pose, c = Math.cos(aside * Math.PI / 180), k = Math.sin(aside * Math.PI / 180)
              const x = p[0] + (n[0] * c + n[2] * k) * distance, z = p[2] + (n[2] * c - n[0] * k) * distance, y = Math.max(p[1] - height / 2, t.heightAt(x, z)) + 2.5, long = Math.hypot(p[0] - x, p[1] - y, p[2] - z) / 2
              s.camera.setCinematicPose(new V(x, y, z), new V(x + (p[0] - x) / long, y + (p[1] - y) / long, z + (p[2] - z) / long), 62)
            }, { distance, aside, height: openingHeight })
            await page.waitForFunction(() => window.mira.worldArch.view.settled, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
            await sleep(3500)
            stood = placed
          }
          await setStrength(page, strength)
          const at = await page.evaluate(async beat => {
            const { pool } = window.mira.worldArch.view
            // The waves stand at one point of their beat: what the view counts on is not taken.
            pool.beat = new Proxy([...beat], { set: () => true })
            pool.level = 1; pool.wake = 0
            for (let i = 0; i < 4; i++) await new Promise(r => requestAnimationFrame(r))
            const { uPoolSky, lessMotion, crossingIn } = window.mira.worldArch.view
            return { lean: pool.lean * 180 / Math.PI, mirror: pool.mirror, beat: [...pool.beat], sky: uPoolSky.value.toArray(), coming: crossingIn, calm: lessMotion?.matches ?? null }
          }, BEAT)
          if (Math.abs(at.mirror - strength) > 0.02 * strength) throw new Error(`the surface is not at rest at strength ${strength}: it mirrors at ${at.mirror}`)
          const seen = await measure(page)
          await page.screenshot({ path: path.join(out, `${stem}-x${strength}.png`) })
          say(`${stem}-x${strength}`, seen)
          console.log(`SURFACE ${stem}-x${strength}: leans a sight line ${at.lean.toFixed(2)} deg at most, mirrors at ${at.mirror.toFixed(2)} a sky of ${at.sky.map(v => v.toFixed(3)).join(' ')}, waves at ${at.beat.map(v => v.toFixed(1)).join(' ')}${at.calm ? ', less motion asked for' : ''}`)
          return { strength, placed: stood, ...at, ...seen }
        })
        await page.evaluate(beat => { window.mira.camera.clearCinematicPose?.(); window.mira.worldArch.view.pool.beat = [...beat] }, BEAT)
      }

      if (pair.drive) {
        const stem = `drive-${name}-live-15m-x1`
        await take(stem, () => landDrive(page, stem))
      }

      if (CLIP) {
        const [tier, label] = PHONE ? TIERS[0] : LIVE
        await setTier(page, tier)
        // The car stands behind the eye all the way, at rest.
        await seat(page, 100, 1)
        const { steepest } = await installFilm(page, { fps: CLIP.fps, up: CLIP.up, epoch: CLIP.epoch, sea: CLIP.sea })
        console.log(`ROAD ${name}: the eye's way rises or falls at most ${(steepest * 100).toFixed(0)} in 100`)
        for (const way of clipTakes(index)) for (const strength of STRENGTHS) await take(`clip-${name}-${label}-${way.take}-x${strength}`, async () => {
          const stem = `clip-${name}-${label}-${way.take}-x${strength}`, frames = path.join(out, stem), film = path.join(out, `${stem}.mp4`)
          await rm(frames, { recursive: true, force: true })
          await mkdir(frames, { recursive: true })
          await setStrength(page, strength)
          // The ground round the eye's first place, the picture and the eye's adaptation, while the game still runs by itself.
          await page.evaluate(({ way, lead }) => window.archFilm.stand(way, -lead), { way, lead: CLIP.lead })
          await sleep(3000)
          await page.waitForFunction(() => window.mira.worldArch.view.settled && window.mira.terrain.ready !== false && !window.mira.game.quality.isLoading, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
          const before = Math.round(CLIP.lead * CLIP.fps), count = Math.round(way.seconds * CLIP.fps), trace = [], from = Date.now()
          try {
            await page.evaluate(({ way, at }) => window.archFilm.begin(way, at), { way, at: -(before + 1) / CLIP.fps })
            for (let i = -before; i < count; i++) {
              const at = await page.evaluate(({ way, seconds, grab }) => window.archFilm.frame(way, seconds, grab), { way, seconds: i / CLIP.fps, grab: i >= 0 })
              if (i < 0) continue
              if (!at.jpg) throw new Error(`frame ${i} was not drawn`)
              await writeFile(path.join(frames, `${String(i).padStart(5, '0')}.jpg`), Buffer.from(at.jpg, 'base64'))
              delete at.jpg
              trace.push(at)
            }
          } finally { await page.evaluate(() => window.mira.capture.end()).catch(() => {}) }
          const took = (Date.now() - from) / 1000, [first, end] = [trace[0], trace.at(-1)], second = trace.slice(0, CLIP.fps), range = (key, digits) => `${Math.min(...second.map(r => r[key])).toFixed(digits)} to ${Math.max(...second.map(r => r[key])).toFixed(digits)}`
          pace.frames += before + count; pace.seconds += took
          const made = FFMPEG ? spawnSync(FFMPEG, encodeWith(frames, film), { timeout: 300000 }) : null, encoded = made?.status === 0
          // One still to look at first, whatever became of the clip.
          if (encoded) { await rename(path.join(frames, '00000.jpg'), path.join(out, `${stem}-first.jpg`)); await rm(frames, { recursive: true }) }
          const calmed = trace.findIndex(r => strength > 0 && r.mirror < 0.99 * strength), gone = trace.findIndex(r => strength > 0 && r.mirror === 0), unfinished = trace.filter(r => !r.whole).length, hidden = trace.filter(r => !r.shown).length
          console.log(`CLIP ${encoded ? film : frames}: ${(count / CLIP.fps).toFixed(1)} s, ${count} frames of ${first.size.join(' x ')}, the eye from ${first.off.toFixed(1)} to ${end.off.toFixed(1)} m off; the surface leans ${first.lean.toFixed(2)} deg and mirrors at ${first.mirror.toFixed(2)}${calmed < 0 ? ' throughout' : `, calms from ${trace[calmed].off.toFixed(1)} m${gone < 0 ? ' and is not gone at the end' : `, gone at ${trace[gone].off.toFixed(1)} m`}`}`)
          console.log(`CLIP ${stem} first second: the eye at ${range('speed', 2)} m/s, up and down ${range('rise', 2)} m/s, the car at ${range('car', 2)} m/s, waves begin at ${first.beat.map(v => v.toFixed(2)).join(' ')}; the far world not whole in ${unfinished} frames, the opening not drawn in ${hidden}`)
          console.log(`PACE ${(pace.frames / pace.seconds).toFixed(1)} frames a second; ${pace.all - pace.frames} left, ${((pace.all - pace.frames) / pace.frames * pace.seconds / 60).toFixed(1)} min of them (${clock()})`)
          if (!encoded) console.log(`NOT ENCODED (${FFMPEG ? `ffmpeg failed: ${String(made?.stderr || made?.error).slice(0, 200)}` : 'no ffmpeg here'}), the frames are kept. To encode: ffmpeg ${encodeWith(stem, `${stem}.mp4`).join(' ')}`)
          if (!first.whole || hidden) throw new Error(`the far world was ${first.whole ? '' : 'not '}whole on the first frame, and the opening not drawn in ${hidden} frames`)
          return { file: encoded ? film : frames, strength, trace }
        })
        await page.evaluate(() => { window.mira.camera.clearCinematicPose?.() })
      }

      // The far world itself, from the same eye.
      for (const [i, [distance, seenThere]] of farEntry ? beside.entries() : []) {
        const gameName = `game-${pair.far}-from-${pair.near}${pair.late ? `-${pair.late}` : ''}-${distance}m`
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
