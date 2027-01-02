/**
 * World arch (#993): the first drive. A buggy leaves the landing on Alpine, drives to the arch
 * and through it, and comes out on the world it shows.
 *
 *   node tools/dev/world-arch/first-drive.mjs <out-dir> [--clip] [--drive-on [--look]] [--night]
 *
 * With $NEXUS_URL set it uses that server and starts none (the dev server starts the room server).
 * Otherwise it starts the dev server, records its process id and stops that process at the end.
 * With no folder named it writes to $NEXUS_OUT.
 *
 * The test is the crossing, not the drive across the world to reach it. So the script places its
 * vehicle: it seats the buggy at rest on the approach, on the opening's centre line, facing the
 * opening (70 m in front, or as far as 100 m where a run-up is needed), and drives from there. (The game itself never moves a player's
 * vehicle; this is the test doing it, and drive.json says so under `seated`.)
 *
 * Saves, eye behind the buggy: approach-60.png, approach-25.png and approach-08.png (metres in
 * front of the opening), far-10s.png (10 s after control returned), and drive.json with
 * `window.mira.archTransit.lastHold`, the drive's trace, everything measured in the hold and every
 * console error. A screenshot stops the page while it is taken, so none is taken inside the hold
 * unless $ARCH_HOLD_FRAMES=1 asks for them (hold-begin.png, hold-NN.png): then the hold's time is
 * not a measurement. The interface is hidden in the frames. Every wait has a limit; a vehicle that
 * stops moving under throttle ends the run in five seconds with a STUCK line; if the vehicle never
 * crosses it saves what it has and exits non-zero.
 *
 * It prints how long the vehicle was held, the longest frame in that time and in the ten seconds after it, and when
 * the last shader that nobody waited for was there. Then where the hold went, one HOLD-PART line for each: the page's own work, the frames, the
 * pipelines and shaders (with their names, and when the last of them were asked for), the room switch
 * with its slowest settings, the longest draws, each shader graph the page made, each stage of the
 * ground's rebuild, and the room. The SPEED line is the vehicle's own speed on either side; the ROAD line
 * under it is what a driver sees: the road it covered in the time, beside what that speed makes of it. The
 * KEY line gives a hash of the settings the heights were paid for with and of those the rebuild was
 * built from, and names every setting that differs: they were used only if the two are one.
 * The driver's page runs with the game's own trace of its long frames (?hitchTrace=1), which costs it a little:
 * the HOLD-PART frame lines name what was in each. $ARCH_TRACE=0 leaves it out.
 *
 * $ARCH_PROFILE=1 also records the page's own work from 8 m out to the end of the hold
 * (hold.cpuprofile, and the busiest functions on PROFILE lines); it slows the run.
 *
 * With --clip it films the crossing instead: clip.mp4 at 30 frames a second from the game's own
 * chase camera, from 60 m in front of the opening to 40 m past the far one, the vehicle already
 * under way at its speed on the first frame and nothing of the interface in it. The game's film
 * capture (?capture=1) draws each frame of the drive a thirtieth of a second after the last, however
 * long it took. The hold is not timed like that: it is filmed as long as it lasted, though the
 * filming itself makes it longer than the HOLD line of an ordinary run. Stills are saved beside the clip.
 *
 * It is day on both sides: before the drive this world's clock is stopped with the sun well up at its
 * arch, and the far world is come to at an hour that has it so there. The SUN lines say how high each stands.
 * With --night it is night on this side and day on the other, so the vehicle's lamps are on as it comes to the plane.
 *
 * With --drive-on the vehicle is let go behind the picture as soon as the far ground is under it
 * (`worldArch.letDriveOn`, off in the game itself), and the script keeps its foot down from the plane on. It
 * works for a still run and with --clip. The switch is thrown in play, so what a driver then sees over
 * the picture is prepared behind the settings veil before the vehicle is seated. Pictures are copied from the
 * game's canvas straight after a draw, so none of them stops the page: plane-before and plane-after,
 * on-0.0s to on-2.0s after the vehicle was let go (then every two seconds), and dissolve-0.00s to
 * dissolve-1.00s after the world was shown. The light on the vehicle changes in the first half second of them.
 * Last, deck-0.6s: the test puts the vehicle back where it was let go, with the speed it had, and drives off the
 * real deck as it drove off the pictured one, for a still to lay beside on-0.6s. ON lines say when it was let go and what it waited for, how far
 * it drove behind the picture, the longest frames and its height over what it stood on; FRAME lines the
 * same for each picture, with how light it is (darkest/mean/lightest, 0 to 255). The ON light lines say what lights the
 * car as it comes to the screen, and from where on the car, and the most either changed between two draws. It is a failure, with a
 * FAIL line and a non-zero exit, when the vehicle is never let go (Ice is apart, see below), falls, loses its speed at the
 * plane, stops dead against nothing, touches anything solid the picture does not show, or is put somewhere, held again or
 * moved by anything but physics (drive-on.mjs). Lava and water that slow it or hold it are named and are no
 * failure: in-lava.png or in-water.png shows whether the picture has them. A clip shows how it looks and not how smooth it is: under
 * the film's clock the rest of the world is built between two of its frames.
 *
 * Into a frozen sea with open water nobody is let go early: the picture shows that ice whole. An ON line says so, and the
 * held crossing is judged instead, by its time, the speed, the camera and whether anything but physics moved the vehicle.
 *
 * It is a failure too when the vehicle does not come out where it went in, by the arch's own axes and with the road it drove in between
 * taken away: the ON place line, or PLACE without --drive-on, says both places, what is left between them and what may be. The world is then
 * watched for 2.5 s of physics, not of the clock, for a page that stalls takes few steps; ON watched says how much it was.
 *
 * And when the camera does not stand on the car as it did at the plane once the driver is let go; the
 * ON camera lines give both, and the length of its arm on either side. With --look the driver turns the view 50 degrees
 * aside and 14 down before the plane: seen straight from behind, a camera that starts again behind the car would pass.
 *
 * $ARCH_SPEED is the speed to hold on the way in, m/s (default 16).
 *
 * $ARCH_FROM names the world it starts on (a recipe id, default alpine) and $ARCH_TO the world to
 * expect at its front (default: the next world in the circle). $ARCH_SEED is the start world's seed (default 1). With $ARCH_WITNESS=1 a
 * second player joins the same room and watches: after the crossing the script prints PASS or
 * FAIL for the witness no longer holding the crosser's vehicle and for the room the crosser is
 * in. A witness page shares the machine, so do not read a hold time from a witnessed run.
 *
 * With --drive-on as well there are two of them, both at rest 25 m from an arch and a few metres to the side
 * of the way through it, turned a little away from it: the view stands behind a vehicle, which would hide the opening. The first stands on the near side: near-before.png is the last it had of the
 * vehicle, and near-0.0s, 0.2s, 0.4s and 0.9s.png follow its going. The second is in the far room before
 * the driver, on the side they come out: far-01.png to far-10.png are the first ten frames in which it has
 * the vehicle. It gets there by the very switch a crossing makes, so its room holds the world a driver
 * would have made. WITNESS lines say where each last or first had the vehicle, and how fast.
 *
 * The address does not set registry values, so `world.arch` is turned on in the page once the
 * world is entered, by the room's host (the only player in a room this script names). The script
 * prints the room joined and the setting as resolved, and stops within five seconds if the world
 * then has no arch site.
 *
 * The vehicle is steered through the game's own input (the stick path, `input.external`): a
 * throttle and a steer value held each tick toward a point in front of the arch, then through it.
 */
import { chromium } from 'playwright-core'
import { spawn, spawnSync } from 'node:child_process'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { approachFrames, describeApproach, describeArrival, describeFrame, describeLeave, driveOffAgain, driveOnVerdict, frameLengths, inTheWay, installShots, placeVerdict, readPicture, recordCrossing, roadLine, standSun, watchArrive, watchLeave } from './drive-on.mjs'
import { askedAhead, between, describeHold, describeParts, heightsVerdict, installProbe, longestFrame, watchHeights, watchWork } from './probe.mjs'

const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) ?? process.env.NEXUS_OUT ?? 'first-drive')
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

// A production build on a busy machine compiles its pipelines in the lobby for minutes (the Mac
// arch pass of 24 December 2026 was still there at 120 s, load 33): ARCH_ENTER_LIMIT_S raises it.
const ENTER_LIMIT_MS = (Number(process.env.ARCH_ENTER_LIMIT_S) || 120) * 1000
/** Well up and not overhead, degrees, and the hours tried for it, best first: the hour at the arch goes by its longitude. */
const DAY = { up: [20, 62], hours: [15, 9.5, 14, 10.5, 12, 16, 8, 17, 7, 18, 6, 19, 5, 20, 4, 21, 3, 22, 2, 23, 1, 0], limit: 15000 }
/** The same for a side that is to be dark, down past the last of the dusk. */
const NIGHT = { ...DAY, up: [-62, -20], hours: [0, 22, 2, 20, 4, 18, 6, 16, 8, 14, 10, 12] }
const DRIVE_LIMIT_MS = 180000
const HOLD_LIMIT_MS = 30000
/** How long after the world is on show its frames are still judged: what nobody waited for comes in here. */
const AFTER_MS = 10000
// The hold's own limit, the dissolve and what is watched after it, with room for a slow machine.
const DRIVE_ON_LIMIT_MS = 40000
const PICTURE_WAIT_MS = 25000
const room = `archdrive${Date.now().toString(36)}`
const SITE_LIMIT_MS = 5000
const clip = process.argv.includes('--clip')
const driveOn = process.argv.includes('--drive-on')
const crossingLook = Math.max(0, Math.min(3, Math.round(Number(process.env.ARCH_CROSSING_LOOK) || 0)))
const reducedMotion = process.env.ARCH_REDUCED_MOTION === '1'
const phoneStills = process.env.ARCH_PHONE_STILLS === '1'
const nightStill = process.env.ARCH_NIGHT_STILL === '1'
const holdStepClip = process.env.ARCH_HOLD_STEP_CLIP === '1' || phoneStills || nightStill
// A driver who looks aside and down a second before the plane, and has not let the view swing back by the far side.
const lookAside = process.argv.includes('--look') ? { at: 16, round: 50, up: -14 } : null
const night = process.argv.includes('--night') || nightStill
if (clip && night && !nightStill) throw new Error('the clip is by day on both sides: take --night without --clip')
const holdFrames = !clip && !driveOn && process.env.ARCH_HOLD_FRAMES === '1'
const traced = process.env.ARCH_TRACE !== '0'
const profiled = !clip && process.env.ARCH_PROFILE === '1'
const speedLimit = Number(process.env.ARCH_SPEED) || 16
// A clip, or a fast crossing, needs a run-up. The furthest place is used where the vehicle rests on the line and has a clear way to the arch.
const SEATS_M = clip || speedLimit > 18 ? [100, 90, 80, 70] : [70]
/** Kept clear on either side of the line it drives, metres: half a buggy and what its steering strays. */
const WAY_HALF_M = 2.3
const CLIP_FPS = Number(process.env.ARCH_CLIP_FPS) || 30
const CLIP_BEFORE_S = Number(process.env.ARCH_CLIP_BEFORE_S) || 0
const CLIP_AFTER_S = Number(process.env.ARCH_CLIP_AFTER_S) || 0
const CLIP_FROM_M = CLIP_BEFORE_S > 0 ? speedLimit * CLIP_BEFORE_S : 60, CLIP_TO_M = 40
const SETTLE_SECONDS = 10
const STUCK_MS = 5000
const STUCK_SPEED = 0.5
// A named room with ?planet=alpine and no saved session is created as today's Alpine.
const from = process.env.ARCH_FROM ?? 'alpine'
const to = process.env.ARCH_TO ?? null
const witnessed = process.env.ARCH_WITNESS === '1'
if (clip && witnessed) throw new Error('the film capture runs only alone in its room: film without ARCH_WITNESS')
// The recipes' order (shared/recipes.ts RECIPE_IDS, which never reorders): a private room reached
// by the arch is named with one character for the home world and one for the world it holds.
const RECIPES = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp', 'ares']
const query = `planet=${from}&seed=${process.env.ARCH_SEED ?? '1'}&room=${room}&vehicle=buggy&autoplay=1${clip ? '&capture=1' : traced ? '&hitchTrace=1' : ''}`

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let serverLog = ''
server?.stdout.on('data', d => { serverLog += d })
server?.stderr.on('data', d => { serverLog += d })

const result = { room, query, from, to, witnessed, clip, driveOn, speedLimit, serverPid, crossed: false, lastHold: null, frames: [], trace: [], errors: [], failures: [], notes: [] }
const sleep = ms => new Promise(r => setTimeout(r, ms))
let browser, page, witness, greeter

/**
 * One tick of the drive, run in the page: hold the input toward the target and say where things
 * stand. `drive` goes to the opening and through it, `away` goes on in a straight line from the
 * arch just come out of, `wait` and `release` let go of everything and `look` touches nothing.
 */
function tick(command) {
  const mira = window.mira
  const vehicle = mira.player
  const site = mira.terrain.worldArchSite?.()
  const input = mira.game.input.external
  const state = (window.__archDrive ??= { lined: false, sign: -1, worst: 0, since: performance.now() })
  const t = vehicle.body.translation(), q = vehicle.body.rotation(), v = vehicle.body.linvel()
  const speed = Math.hypot(v.x, v.y, v.z)
  const report = {
    now: performance.now(), pos: [t.x, t.y, t.z], speed, vy: v.y, arriving: mira.archTransit?.arriving === true, lastHold: mira.archTransit?.lastHold ?? null,
    picture: mira.worldArch?.pictureSite?.(true) !== null, destination: mira.worldArch?.destination?.(true) ?? null,
    connected: window.miraChat?.net?.connected === true, recipe: mira.planets?.currentPlanet?.()?.id ?? null, site: !!site,
    throttle: 0, on: window.__archOn ? { phase: window.__archOn.phase, done: window.__archOn.done, watched: window.__archOn.watched } : null,
  }
  if (command === 'look') { report.throttle = input.y; if (!site) return report }
  if (!site || command === 'release') { input.x = 0; input.y = 0; return report }
  const p = site.pose.p, n = site.pose.n
  const front = (t.x - p[0]) * n[0] + (t.z - p[2]) * n[2]
  const side = (t.x - p[0]) * n[2] - (t.z - p[2]) * n[0]
  report.front = front; report.side = side; report.distance = Math.hypot(t.x - p[0], t.z - p[2])
  report.rise = t.y - p[1]; report.toward = v.x * n[0] + v.z * n[2]; report.aside = v.x * n[2] - v.z * n[0]
  if (command === 'look') return report
  if (command === 'wait') { input.x = 0; input.y = 0; report.physics = mira.game.time; return report }
  // First a point well out in front of the opening, then straight through it.
  const lineX = p[0] + n[0] * 45, lineZ = p[2] + n[2] * 45
  if (!state.lined && Math.hypot(t.x - lineX, t.z - lineZ) < 10) state.lined = true
  // Out of a far arch the way on leads away from it, on the side the vehicle came out.
  const beyond = command === 'away' ? front + Math.sign(front || -1) * 60 : -25
  const targetX = state.lined ? p[0] + n[0] * beyond : lineX, targetZ = state.lined ? p[2] + n[2] * beyond : lineZ
  // The vehicle's heading (0 faces -z) against the heading to the target.
  const fx = -2 * (q.w * q.y + q.x * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
  const heading = Math.atan2(-fx, -fz), wanted = Math.atan2(-(targetX - t.x), -(targetZ - t.z))
  let err = wanted - heading
  while (err > Math.PI) err -= 2 * Math.PI
  while (err < -Math.PI) err += 2 * Math.PI
  // If steering one way for four seconds has not brought the nose round, the sign was wrong: turn the other way.
  const now = performance.now()
  if (Math.abs(err) < 0.5) { state.since = now }
  else if (now - state.since > 4000) { state.sign = -state.sign; state.since = now }
  input.x = Math.max(-1, Math.min(1, state.sign * err * 1.6))
  const limit = state.lined ? state.limit ?? 16 : Math.abs(err) > 0.6 ? 6 : 18
  // Eased toward the speed asked for: a throttle that opens and shuts makes the vehicle nod.
  input.y = Math.max(0, Math.min(1, 0.25 + (limit - speed) * 0.5))
  report.throttle = input.y
  report.err = err; report.lined = state.lined
  return report
}

/** One frame of the clip, run in the page: the drive's tick, the game one step on, and the picture as a JPEG or PNG. */
async function filmStep({ command, grab, ms, format = 'jpeg' }) {
  const probe = window.__archProbe, { capture } = window.mira
  const now = probe.now(), length = ms ?? Math.max(1, now - window.__archStepped)
  window.__archStepped = now
  window.__archTick(command)
  const drawn = capture.step(length, { grab })
  let img = null
  if (grab && drawn) {
    const picture = await capture.frame('rgba')
    const canvas = new OffscreenCanvas(picture.width, picture.height)
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(picture.pixels), picture.width, picture.height), 0, 0)
    const blob = format === 'png' ? await canvas.convertToBlob({ type: 'image/png' }) : await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.93 })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    img = btoa(text)
  }
  // The room's messages, the workers and the browser's own frame get their turn.
  await new Promise(resolve => { const timer = setTimeout(resolve, 60); requestAnimationFrame(() => { clearTimeout(timer); resolve() }) })
  return { ...window.__archTick('look'), ms: length, jpg: img }
}

/** Save the pictures a page took of itself, and say what is in them. */
async function savePictures(of, leftAt) {
  const count = await of.evaluate(() => window.__archShots?.pictures.length ?? 0)
  for (let i = 0; i < count; i++) {
    const picture = await of.evaluate(readPicture, i)
    if (picture.png) {
      const file = path.join(out, `${picture.name}.png`)
      await writeFile(file, Buffer.from(picture.png, 'base64'))
      result.frames.push(file)
      delete picture.png
      if (picture.light[2] - picture.light[0] < 4) fail(`the picture ${picture.name} is one flat colour`)
    }
    ;(result.pictures ??= []).push(picture)
    console.log(describeFrame(picture, leftAt))
  }
  const broken = await of.evaluate(() => window.__archShots?.error ?? null)
  if (broken) fail(`the recorder broke, so its lines are not to be trusted: ${broken}`)
}

function fail(why) {
  console.log(`FAIL ${why}`)
  result.failures.push(why)
}

async function frame(name, of = page) {
  const file = path.join(out, `${name}.png`)
  try {
    await of.screenshot({ path: file, timeout: 10000 })
    result.frames.push(file)
  } catch (e) { result.notes.push(`frame ${name} not saved: ${e}`) }
}

try {
  const base = nexusUrl ? nexusUrl.replace(/\/$/, '') : `http://127.0.0.1:${port}`
  const up = Date.now() + 60000
  for (;;) {
    try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
    if (Date.now() > up) throw new Error('dev server did not answer in 60 s:\n' + serverLog.slice(-2000))
    await sleep(400)
  }
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: clip ? 720 : 800 },
    ...(reducedMotion ? { reducedMotion: 'reduce' } : {}),
  })
  page = await ctx.newPage()
  await page.addInitScript(installProbe)
  page.on('pageerror', e => result.errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') result.errors.push(`console: ${m.text()}`) })

  await page.goto(`${base}/?${query}`, { timeout: 60000 })
  try {
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.archTransit && !!window.mira.player, null, { timeout: ENTER_LIMIT_MS })
  } catch {
    // Which of the four was false, so a slow entry is told from a missing handle.
    const at = await page.evaluate(() => ({ mira: !!window.mira, playing: window.mira?.shell?.playing ?? null, transitioning: window.mira?.shell?.transitioning ?? null, archTransit: !!window.mira?.archTransit, player: !!window.mira?.player, status: document.querySelector('[role=status]')?.textContent?.trim().slice(0, 80) ?? null })).catch(e => ({ page: String(e) }))
    throw new Error(`NOT IN PLAY ${ENTER_LIMIT_MS / 1000} s after the page opened: ${JSON.stringify(at)}`)
  }
  // The interface is not part of these frames: only the game's canvas is drawn. The rule goes
  // into every open shadow root too, and what is still showing is counted before any frame.
  const HIDE = '*:not(html):not(body):not(canvas) { visibility: hidden !important } canvas { visibility: visible !important }'
  const hideInterface = async (of = page) => (await of.addStyleTag({ content: HIDE }), of.evaluate(css => {
    let showing = 0
    const visit = root => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          if (!el.shadowRoot.querySelector('style[data-arch-drive]')) {
            const style = document.createElement('style')
            style.dataset.archDrive = '1'
            style.textContent = css
            el.shadowRoot.appendChild(style)
          }
          visit(el.shadowRoot)
        }
        if (el.tagName === 'CANVAS' || el.tagName === 'STYLE' || el.tagName === 'SCRIPT') continue
        const box = el.getBoundingClientRect()
        if (box.width > 1 && box.height > 1 && getComputedStyle(el).visibility === 'visible') showing++
      }
    }
    visit(document.body)
    return showing
  }, HIDE))
  result.interfaceShowing = await hideInterface()
  if (result.interfaceShowing > 0) result.notes.push(`${result.interfaceShowing} interface elements still report visible after hiding: look at the frames before sending them on`)

  // Turn the arch on as the room's host, then say what the page resolved before waiting on anything.
  const resolved = await page.evaluate(() => {
    const mira = window.mira, net = window.miraChat?.net
    const before = mira.params?.get?.('world.arch')?.value ?? null
    let setError = null
    try { mira.params.set('world.arch', true) } catch (e) { setError = String(e) }
    return {
      room: net?.room ?? null, connected: net?.connected === true, host: net?.isHost ?? null,
      archBefore: before, arch: mira.params?.get?.('world.arch')?.value ?? null, setError,
      relief: mira.params?.get?.('terrain.alpineRelief')?.value ?? null, revision: mira.params?.get?.('terrain.alpineRevision')?.value ?? null,
      seed: mira.params?.get?.('world.seed')?.value ?? null, terrainReady: mira.terrain.ready !== false,
    }
  })
  result.resolved = resolved
  console.log(`ROOM joined ${resolved.room}, connected ${resolved.connected}, host ${resolved.host}`)
  console.log(`WORLD world.arch ${resolved.archBefore} -> ${resolved.arch}, seed ${resolved.seed}, alpine relief ${resolved.relief} revision ${resolved.revision}`)
  if (resolved.arch !== true) throw new Error(`world.arch did not turn on: ${JSON.stringify(resolved)}`)
  // A rebuild in progress is waited for; a ready world with no site is a failure now, not in 30 s.
  await page.waitForFunction(() => window.mira.terrain.ready !== false, null, { timeout: ENTER_LIMIT_MS })
  try {
    // The ground has its site at once, and the ring stands when its own file has come (archSlot.ts).
    await page.waitForFunction(() => !!window.mira.terrain.worldArchSite?.() && !!window.mira.worldArch.view, null, { timeout: SITE_LIMIT_MS })
  } catch {
    const now = await page.evaluate(() => ({ arch: window.mira.params?.get?.('world.arch')?.value ?? null, ready: window.mira.terrain.ready !== false, hasSiteFn: typeof window.mira.terrain.worldArchSite === 'function', site: !!window.mira.terrain.worldArchSite?.() }))
    throw new Error(`${now.site ? 'A SITE BUT NO RING ON IT' : 'NO ARCH SITE'} ${SITE_LIMIT_MS / 1000} s after the world was ready: world.arch ${now.arch}, terrain ready ${now.ready}, worldArchSite present ${now.hasSiteFn}, room ${resolved.room}`)
  }

  // A front approach always goes to the next world in the circle.
  if (to) {
    const shown = await page.evaluate(() => window.mira.worldArch.destination(true)?.recipe)
    if (shown !== to) throw new Error(`the front of ${from} leads to ${shown}, expected ${to}`)
  }

  if (crossingLook > 0) {
    const unveiled = () => page.waitForFunction(() => !window.mira.shell.qualityVeil && !window.mira.shell.queuedPost, null, { timeout: ENTER_LIMIT_MS })
    await unveiled()
    await page.evaluate(look => { window.mira.params.set('arch.crossingLook', look) }, crossingLook)
    await unveiled()
    console.log(`CROSSING LOOK ${crossingLook} prepared behind veil`)
  }

  if (clip) {
    const botsBefore = await page.evaluate(() => {
      const m = window.mira
      const before = m.params?.get?.('bots.count')?.value ?? null
      const vehiclesBefore = m.bots?.vehicles?.length ?? null
      m.params.set('bots.count', 0)
      return { before, after: m.params?.get?.('bots.count')?.value ?? null, vehiclesBefore }
    })
    await page.waitForFunction(() => (window.mira.bots?.vehicles?.length ?? 0) === 0 && (window.mira.bots?.leaving?.size ?? 0) === 0, null, { timeout: 30000 })
    const botsAfter = await page.evaluate(() => ({
      param: window.mira.params?.get?.('bots.count')?.value ?? null,
      vehicles: window.mira.bots?.vehicles?.length ?? 0,
      leaving: window.mira.bots?.leaving?.size ?? 0,
    }))
    console.log(`BOTS cleared for film: bots.count ${botsBefore.before} -> ${botsAfter.param}, vehicles ${botsBefore.vehiclesBefore} -> ${botsAfter.vehicles}, leaving ${botsAfter.leaving}`)
  }

  if (driveOn) {
    // Thrown after the entry, so what it needs has not been drawn yet: once behind the veil, as a change of settings is.
    const unveiled = () => page.waitForFunction(() => !window.mira.shell.qualityVeil && !window.mira.shell.queuedPost, null, { timeout: ENTER_LIMIT_MS })
    await unveiled()
    await page.evaluate(() => {
      window.mira.worldArch.letDriveOn = true
      window.mira.game.quality.preparePostChange('Letting a driver on', () => {})
    })
    await unveiled()
    result.prepared = await page.evaluate(() => ({ ring: window.mira.worldArch.ring?.meshes.length ?? 0, shade: !!window.mira.worldArch.shadow }))
    console.log(`DRIVE ON switched on: ${result.prepared.ring} levels of the ring cut, the shade ${result.prepared.shade ? 'made' : 'NOT MADE'}`)
  }

  // The heights the approach pays for and the ones the rebuild takes, by their whole settings.
  result.heightsWatched = await page.evaluate(watchHeights)
  result.workWatched = await page.evaluate(watchWork)
  if (!result.heightsWatched) result.notes.push('the terrain has no prepared store to watch: whether the rebuild used the prepared heights is not known')
  // Nothing was watching when the arch first asked for the world it shows: ask again, now that something is.
  await page.evaluate(() => { const m = window.mira; if (m.archTransit) m.archTransit.preparedFor = null })

  // The test places its vehicle: at rest on the approach, on the centre line, facing the opening.
  const seat = (front, turn) => page.evaluate(({ front, turn, limit }) => {
    const mira = window.mira
    const site = mira.terrain.worldArchSite()
    const p = site.pose.p, n = site.pose.n
    const x = p[0] + n[0] * front, z = p[2] + n[2] * front
    const ground = mira.terrain.heightAt(x, z)
    // Heading 0 faces -z; the opening is back along the arch's normal.
    const heading = Math.atan2(n[0], n[2]) + turn
    const at = mira.player.body.translation()
    mira.player.teleport({ x, y: ground + 1.5, z, clone() { return { ...this } } }, heading)
    window.__archDrive = { lined: true, sign: -1, worst: 0, since: performance.now(), limit }
    return { from: [at.x, at.y, at.z], to: [x, ground + 1.5, z], ground, heading, front }
  }, { front, turn, limit: speedLimit })
  const settle = async (of = page) => {
    // On a cold Alpine entry ten wall seconds once bought eight physics steps. Give the wheels
    // ten seconds of simulation and keep a separate deadline for a page that stops altogether.
    const by = Date.now() + 60000
    let start, quiet, last, still = 0, at = null
    while (Date.now() < by) {
      at = await of.evaluate(tick, 'wait')
      start ??= at.physics
      if (at.physics - start > SETTLE_SECONDS) break
      if (at.physics !== last) {
        last = at.physics
        if (at.speed < 0.3) {
          if (!still) quiet = last
          if (++still >= 5 && last - quiet >= 1) return at
        } else still = 0
      }
      await sleep(250)
    }
    throw new Error(`the seated vehicle did not come to rest after ${(at.physics - start).toFixed(2)} s of physics: ${JSON.stringify(at)}`)
  }
  const facing = () => page.evaluate(() => {
    const mira = window.mira, q = mira.player.body.rotation(), n = mira.terrain.worldArchSite().pose.n
    const fx = -2 * (q.w * q.y + q.x * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    // 1 when the nose points into the opening, -1 when it points away.
    return -(fx * n[0] + fz * n[2])
  })
  // The game's arrival effect holds a landing vehicle on its pad and puts it back there every
  // frame (first drive four, 24 December 2026: seated 70 m out, found on the pad). Wait it out.
  try {
    await page.waitForFunction(() => window.mira.terrain.ready !== false && !window.mira.materialize.isMaterializing(window.mira.player) && window.mira.player.object.visible === true, null, { timeout: 60000 })
  } catch {
    throw new Error('ARRIVAL HELD the vehicle on its pad for 60 s after entry: the test cannot seat it')
  }
  let rest = null, seatFront = SEATS_M[0]
  const refused = []
  for (const front of SEATS_M) {
    seatFront = front
    try {
      const met = await page.evaluate(inTheWay, { front, half: WAY_HALF_M })
      if (met) {
        const what = `something solid stands in the way to the arch ${met.front.toFixed(1)} m in front and ${met.side.toFixed(1)} m off the line, ${met.radius.toFixed(1)} m round`
        // The nearest seat is tried all the same: a vehicle that does get stuck says so.
        if (front !== SEATS_M.at(-1)) throw new Error(what)
        result.notes.push(`seated ${front} m out although ${what}`)
        refused.push(`${what}, tried all the same`)
      }
      result.seated = await seat(front, 0)
      rest = await settle()
      if (Math.abs(rest.front - front) < 8 && Math.abs(rest.side) < 3) break
      throw new Error(`SEAT UNDONE: asked for ${front} m in front on the line, came to rest ${rest.front?.toFixed(1)} m in front and ${rest.side?.toFixed(1)} m off it: something moved the vehicle after the test placed it, or the ground there does not hold it`)
    } catch (e) {
      if (front === SEATS_M.at(-1)) throw e
      result.notes.push(`no seat ${front} m out: ${e.message}`)
      refused.push(`not from ${front} m, ${e.message}`)
    }
  }
  let nose = await facing()
  if (nose < 0) {
    // The heading convention was the other way round: turn the vehicle about and settle again.
    result.seated = await seat(seatFront, Math.PI)
    rest = await settle()
    nose = await facing()
  }
  result.seated.nose = nose
  result.seated.rest = { pos: rest.pos, front: rest.front, side: rest.side, speed: rest.speed }
  console.log(`SEATED by the test ${rest.front?.toFixed(1)} m in front, ${rest.side?.toFixed(2)} m off the line, facing ${nose.toFixed(2)}, speed ${rest.speed.toFixed(2)}${refused.map(why => `; ${why}`).join('')}`)
  if (!(nose > 0.9)) throw new Error(`the seated vehicle does not face the opening: ${nose}`)
  try { await page.evaluate(() => window.mira.camera?.snapBehind?.(window.mira.player.body.rotation())) } catch { /* the chase camera catches up by itself */ }

  // The far world in the opening before the drive starts, waited for at rest.
  const pictureBy = Date.now() + PICTURE_WAIT_MS
  let last = rest
  while (!last.picture && Date.now() < pictureBy) { await sleep(500); last = await page.evaluate(tick, 'wait') }
  if (!last.picture) result.notes.push('the far world was not ready in the opening before the drive')
  result.start = last
  if (!last.connected) result.notes.push('not connected to a room at the start: the arch stays shut without one')
  result.destination = last.destination
  console.log(`FROM ${last.recipe} TO ${last.destination?.recipe ?? 'nothing'} (seed ${last.destination?.seed ?? '-'}), far world in the opening ${last.picture}`)
  // By day here and there, unless a night was asked for. The game's own clocks would have it night on one side or the other most of the time.
  const farHours = last.destination?.recipe === 'alpine' && !nightStill
    ? { ...DAY, hours: [19, ...DAY.hours.filter(h => h !== 19)] }
    : (nightStill ? NIGHT : DAY)
  result.daylight = { near: await page.evaluate(standSun, { ...(night ? NIGHT : DAY), far: false }), far: await page.evaluate(standSun, { ...farHours, far: true }) }
  if (result.daylight.far) await page.evaluate(hour => {
    const { params } = window.mira, net = window.miraNet ?? window.miraChat?.net, change = net?.switchRoom
    if (net && typeof change === 'function') {
      net.switchRoom = (room, before, ...rest) => change.call(net, room, () => {
        before?.()
        // A new Alpine takes its own morning: stand the day still at the hour in the opening, before the room is told of this world.
        params.set('sun.dayLength', 0); params.set('sun.timeOfDay', hour)
      }, ...rest)
    }
  }, result.daylight.far.hour)
  const day = d => (d ? `${d.high === null ? 'unknown' : d.high.toFixed(0)} degrees up at ${d.hour} h${d.off > 0 ? ' (the best there is)' : ''}` : 'NOT SET')
  console.log(`SUN stood still for the drive: here ${day(result.daylight.near)}, in the opening ${day(result.daylight.far)}`)

  /** Another player's page, in the driver's room. */
  const join = async () => {
    const other = await browser.newContext({ viewport: { width: 960, height: 600 } }), of = await other.newPage()
    of.on('pageerror', e => result.errors.push(`witness pageerror: ${e.message}`))
    await of.goto(`${base}/?room=${room}&vehicle=buggy&autoplay=1`, { timeout: 60000 })
    await of.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning, null, { timeout: ENTER_LIMIT_MS })
    return of
  }
  /** Until that player is in `room`, on the ground of `recipe` with its arch up, and their own arrival is over. */
  const landed = (of, recipe, room) => of.waitForFunction(({ recipe, room }) => {
    const mira = window.mira, net = window.miraNet ?? window.miraChat?.net
    return net?.connected === true && net.room === room && mira.terrain.ready !== false && mira.planets.currentPlanet().id === recipe && !!mira.worldArch.standing
      && !mira.materialize.isMaterializing(mira.player) && mira.player.object.visible === true
  }, { recipe, room }, { timeout: ENTER_LIMIT_MS })
  /** How far a witness is turned from the opening, away from the way through it: the view stands behind their vehicle, which would hide who comes out. */
  const ASIDE = 22 * Math.PI / 180
  /** Put that player's vehicle at rest near the arch, facing its opening but for that: `front` metres in front of it, or behind it when negative. */
  const stand = async (of, front) => {
    for (const [out, side] of [[1, 8], [1, -8], [1.15, 9], [0.9, -8]]) {
      const placed = await of.evaluate(({ front, side, aside }) => {
        const mira = window.mira, { p, n } = mira.terrain.worldArchSite().pose
        const x = p[0] + n[0] * front + n[2] * side, z = p[2] + n[2] * front - n[0] * side, over = mira.terrain.heightAt(x, z) + 40
        // On whatever carries a vehicle there: a ramp of the arch as well as the ground.
        const hit = mira.game.world.castRay({ origin: { x, y: over, z }, dir: { x: 0, y: -1, z: 0 } }, 80, true, 8, (0xffff << 16) | 1)
        const y = hit ? over - hit.timeOfImpact : over - 40
        if ((mira.terrain.liquidHeightAt?.(x, z) ?? -Infinity) > y + 0.3) return false
        mira.player.teleport({ x, y: y + 1.5, z, clone() { return { ...this } } }, Math.atan2(x - p[0], z - p[2]) - aside * Math.sign(front * side))
        return true
      }, { front: front * out, side, aside: ASIDE })
      const rest = placed ? await settle(of).catch(() => null) : null
      if (!rest || Math.hypot(rest.front - front * out, rest.side - side) > 4) continue
      try { await of.evaluate(() => window.mira.camera?.snapBehind?.(window.mira.player.body.rotation())) } catch { /* the chase camera catches up by itself */ }
      return rest
    }
    throw new Error(`no dry place for a witness to rest ${Math.abs(front)} m ${front < 0 ? 'behind' : 'in front of'} the arch`)
  }

  // A second player in the same room, who stays and watches.
  let crosserId = null
  if (witnessed) {
    crosserId = await page.evaluate(() => (window.miraNet ?? window.miraChat?.net)?.id ?? null)
    witness = await join()
    let saw = false
    try {
      await witness.waitForFunction(id => (window.miraNet ?? window.miraChat?.net)?.remotes?.has(id) === true, crosserId, { timeout: 30000 })
      saw = true
    } catch { /* reported below */ }
    console.log(`${saw ? 'PASS' : 'FAIL'} the witness holds the crosser's vehicle before the crossing (player ${crosserId})`)
    if (!saw) result.failures.push('the witness never saw the crosser before the crossing')
    await hideInterface(witness)
    if (driveOn) {
      const { recipe } = last.destination, farHour = result.daylight.far?.hour ?? null, far = `${room}__${RECIPES.indexOf(from).toString(36)}${RECIPES.indexOf(recipe).toString(36)}`
      await landed(witness, from, room)
      const near = await stand(witness, 25)
      await witness.evaluate(installShots)
      await witness.evaluate(watchLeave, { id: crosserId, marks: [0, 0.2, 0.4, 0.9] })
      // And a third, who goes ahead through the room switch alone, with no drive.
      greeter = await join()
      await landed(greeter, from, room)
      const gone = await greeter.evaluate(({ recipe, hour }) => {
        const mira = window.mira, { terrain, worldArch, archTransit } = mira
        if (hour !== null) worldArch.options.hour = () => hour
        const to = worldArch.destination(true), staged = terrain.staged
        if (to?.recipe !== recipe || !archTransit.hooks.begin(to, true)) return false
        // The crossing would give the rebuild its share of each frame, and set it back at the end.
        terrain.stagedBudgetMs = () => 32
        window.__archUnstage = () => { terrain.staged = staged; terrain.stagedBudgetMs = undefined }
        return true
      }, { recipe, hour: farHour })
      if (!gone) throw new Error(`the second witness could not go ahead to ${recipe}`)
      await landed(greeter, recipe, far)
      await greeter.evaluate(() => window.__archUnstage())
      // First in that room, so its day is theirs to stop: the driver comes later, to the day in the picture.
      if (farHour !== null) await greeter.evaluate(hour => { const { params } = window.mira; params.set('sun.dayLength', 0); params.set('sun.timeOfDay', hour) }, farHour)
      const beyond = await stand(greeter, -25)
      await hideInterface(greeter)
      await greeter.evaluate(installShots)
      await greeter.evaluate(watchArrive, { frames: 10 })
      console.log(`WITNESSES at rest: ${near.front.toFixed(1)} m in front of the near arch and ${Math.abs(near.side).toFixed(1)} m off the line, ${Math.abs(beyond.front).toFixed(1)} m behind the far one and ${Math.abs(beyond.side).toFixed(1)} m off it, in ${far}`)
      last = await page.evaluate(tick, 'wait')
      if (!last.picture) throw new Error('the far world went out of the opening while the witnesses came')
    }
  }
  await sleep(1000)

  const quality = () => page.evaluate(() => { const g = window.mira.game.quality?.governor; return g ? { level: g.level, rung: g.rung, ratio: window.mira.game.renderer.getPixelRatio() } : null })
  /** Up the far sun stands in the picture, and up the light the game then casts, degrees. */
  const sunUp = () => page.evaluate(() => {
    const deg = v => Math.asin(Math.max(-1, Math.min(1, v.y / Math.hypot(v.x, v.y, v.z)))) * 180 / Math.PI
    let light = null
    window.mira.game.scene.traverse(o => { if (o.isDirectionalLight && (!light || o.intensity > light.intensity)) light = o })
    const seen = window.mira.worldArch.view?.uSun?.value
    return { picture: seen ? deg(seen) : null, game: light ? deg(light.position.clone().sub(light.target.position)) : null, light: light?.intensity ?? 0, hour: window.mira.params.get('sun.timeOfDay')?.value ?? null }
  })
  result.qualityBefore = await quality()
  let speedIn = null
  if (driveOn) {
    await page.evaluate(`void (window.__archTick = ${tick})`)
    await page.evaluate(installShots)
    await page.evaluate(recordCrossing, { approach: [60, 25, 8], on: [0, 0.1, 0.2, 0.3, 0.45, 0.6, 1, 1.5, 2], dissolve: [0, 0.15, 0.3, 0.45, 0.6, 1], look: lookAside })
  }
  if (clip) await film()
  else await drive()
  result.crossed = true
  if (driveOn) await tellDriveOn()
  result.speedIn = speedIn
  result.lastHold = last.lastHold
  result.qualityAfter = await quality()
  result.sunAfter = await sunUp()
  result.end = await page.evaluate(tick, 'release')

  /** Whether the picture moved all through the hold, and for ten seconds after the world came on show, or as many of them as have passed. */
  async function moved({ startedAt, released, drove }) {
    const shown = startedAt + (drove?.shown ?? released), now = await page.evaluate(() => window.__archProbe.now()), afterMs = Math.min(AFTER_MS, now - shown)
    const longest = (from, to) => page.evaluate(longestFrame, { from, to })
    result.moved = { hold: { startedAt, released }, held: await longest(startedAt, startedAt + released), after: await longest(shown, shown + afterMs), afterMs, ahead: await page.evaluate(askedAhead) }
    return describeHold(result.moved)
  }

  /** The last five seconds of the way in, up to the plane. */
  async function approached(startedAt) {
    const length = 5000
    return describeApproach(await page.evaluate(approachFrames, { from: startedAt - length, to: startedAt }), length)
  }

  async function drive() {
    const driveBy = Date.now() + DRIVE_LIMIT_MS
    const marks = [[60, 'approach-60'], [25, 'approach-25'], [8, 'approach-08']]
    let movedAt = Date.now(), plane = null
    result.framesAt = {}
    const cdp = profiled ? await page.context().newCDPSession(page) : null
    if (cdp) await cdp.send('Profiler.enable')
    while (Date.now() < driveBy) {
      last = await page.evaluate(tick, 'drive')
      if (result.trace.length < 2000) result.trace.push({ t: Date.now(), ...last, lastHold: undefined })
      if (last.arriving || last.lastHold) break
      speedIn = last.speed; plane = last
      if (last.speed >= STUCK_SPEED || !(last.throttle > 0)) movedAt = Date.now()
      else if (Date.now() - movedAt > STUCK_MS) {
        await frame('STUCK')
        throw new Error(`STUCK under throttle for ${STUCK_MS / 1000} s: front ${last.front?.toFixed(1)} side ${last.side?.toFixed(2)} pos ${last.pos.map(v => v.toFixed(2)).join(', ')} speed ${last.speed.toFixed(2)}`)
      }
      if (marks.length && last.front <= marks[0][0]) {
        const [, name] = marks.shift()
        result.framesAt[name] = { front: last.front, side: last.side, speed: last.speed }
        if (!driveOn) await frame(name)
        if (!marks.length) { result.sunBefore = await sunUp(); await cdp?.send('Profiler.start') }
      } else await sleep(last.front < 12 ? 30 : 100)
    }
    if (!last?.arriving && !last?.lastHold) throw new Error(`the vehicle never crossed in ${DRIVE_LIMIT_MS / 1000} s: ${JSON.stringify(last)}`)

    if (driveOn) {
      // The page drives and records by itself from here. Nothing is asked of it but whether it is over.
      const by = Date.now() + DRIVE_ON_LIMIT_MS
      while (Date.now() < by && !last.on.done) { await sleep(100); last = await page.evaluate(tick, 'look') }
      if (!last.on.done) throw new Error(`the crossing was not over after ${DRIVE_ON_LIMIT_MS / 1000} s: ${JSON.stringify(last)}`)
      if (cdp) await saveProfile(cdp)
      const { startedAt, released, drove } = last.lastHold
      const stretch = async (name, from, to) => describeParts(name, await page.evaluate(between, { from: startedAt + from, to: startedAt + to }), to - from)
      result.partLines = [await approached(startedAt), ...await moved(last.lastHold), ...await stretch('HOLD-PART', 0, released)]
      if (drove) result.partLines.push(...await stretch('ON-PART', released, drove.shown), ...(await stretch('AFTER-PART', drove.shown, drove.shown + 2500)).filter(line => line.includes(' pipelines') || line.includes(' frames')))
      return
    }

    // Held. Nothing is asked of the page but whether it is over, unless frames were wanted.
    let taken = 0
    if (holdFrames && last.arriving) await frame('hold-begin')
    const holdBy = Date.now() + HOLD_LIMIT_MS
    while (Date.now() < holdBy) {
      last = await page.evaluate(tick, 'release')
      if (last.lastHold && !last.arriving) break
      if (holdFrames) await frame(`hold-${String(taken++).padStart(2, '0')}`)
      await sleep(holdFrames ? 150 : 50)
    }
    if (!last.lastHold) throw new Error(`control did not return in ${HOLD_LIMIT_MS / 1000} s`)
    result.speedOut = last.speed
    if (cdp) await saveProfile(cdp)
    // How it comes down off the far deck, before a screenshot stops anything.
    result.after = []
    const until = Date.now() + 2500
    while (Date.now() < until) { const at = await page.evaluate(tick, 'look'); result.after.push({ t: Date.now(), now: at.now, pos: at.pos, vy: at.vy, speed: at.speed, front: at.front, side: at.side, rise: at.rise, toward: at.toward, aside: at.aside }); await sleep(40) }
    // Nobody counted the physics steps here. There were none in the hold, and at most what the clock left beside it and one frame's worth, 0.1 s.
    const place = placeVerdict(plane, result.after[0], 0, (result.after[0].now - plane.now - last.lastHold.released) / 1000 + 0.1)
    console.log(`PLACE ${place.line}. Physics steps were estimated from the clock. A shift along the way through can fit that estimate and go undetected.`)
    place.failures.forEach(fail)
    // The shaders nobody waited for come in here. A screenshot stops the page, so it is taken after.
    await sleep(AFTER_MS - 2500)
    const movedLines = await moved(last.lastHold)
    await frame('far-10s')
    const parts = await page.evaluate(between, { from: last.lastHold.startedAt, to: last.lastHold.startedAt + last.lastHold.released })
    result.holdParts = { ...parts, pipelines: parts.pipelines.slice(0, 600), modules: parts.modules.length }
    result.partLines = [await approached(last.lastHold.startedAt), ...movedLines, ...describeParts('HOLD-PART', parts, last.lastHold.released)]
    // Pipelines the game still builds once the driver has control again are built in view.
    const later = await page.evaluate(between, { from: last.lastHold.startedAt + last.lastHold.released, to: last.lastHold.startedAt + last.lastHold.released + 2500 })
    result.partLines.push(...describeParts('AFTER-PART', later, 2500).filter(line => line.includes(' pipelines') || line.includes(' frames')))
  }

  /** What the drive behind the picture came to, from what the page recorded of it. */
  async function tellDriveOn() {
    await page.evaluate(() => { window.__archOn.driving = false })
    const record = await page.evaluate(() => window.__archOn), hold = await page.evaluate(() => window.mira.archTransit.lastHold)
    result.onward = record
    result.speedOut = record.speedOut ?? record.samples.at(-1)?.speed
    speedIn = record.speedIn
    const lengths = async (from, to) => (clip || !hold.drove ? null : page.evaluate(frameLengths, { from: hold.startedAt + from, to: hold.startedAt + to }))
    const { lines, failures } = driveOnVerdict({ record, hold, during: await lengths(hold.released, hold.drove?.shown), after: await lengths(hold.drove?.shown, hold.drove?.shown + 2500) })
    // Each of these moved the vehicle for a broken state, which is never right (src/core/rescueLog.ts).
    for (const error of result.errors) if (error.includes('a safety net moved the vehicle')) failures.push(error)
    for (const line of lines) console.log(line)
    failures.forEach(fail)
    if (!clip) {
      // Not part of the crossing, and nothing it does is judged: the record was read above.
      const wrong = record.leftAt === null ? 'it was never let go' : await page.evaluate(driveOffAgain, { like: 'on-0.6s', name: 'deck-0.6s', limit: 5000 })
      if (wrong) result.notes.push(`no still of the real deck: ${wrong}`)
      console.log(wrong ? `ON real deck: NO STILL, ${wrong}` : 'ON real deck: put back by the test where it was let go, and driven off it again for deck-0.6s')
    }
    await savePictures(page, record.leftAt)
    if (!failures.length) console.log(record.leftAt === null ? 'PASS nobody is let go early into this world: the vehicle was held until it was on show, came out where and as it went in, and nothing but physics moved it for 2.5 s of physics after' : 'PASS the vehicle was let go behind the picture, and nothing but physics moved it until the world was on show')
  }

  /** The page's own work, and the functions that took most of it. */
  async function saveProfile(cdp) {
    const { profile } = await cdp.send('Profiler.stop')
    await writeFile(path.join(out, 'hold.cpuprofile'), JSON.stringify(profile))
    const own = new Map(), at = new Map(profile.nodes.map(n => [n.id, n]))
    profile.samples.forEach((id, i) => {
      const f = at.get(id).callFrame, name = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop().split('?')[0]}:${f.lineNumber + 1}`
      own.set(name, (own.get(name) ?? 0) + profile.timeDeltas[i] / 1000)
    })
    result.profile = [...own].sort((a, b) => b[1] - a[1]).slice(0, 25)
  }

  /** The crossing as a clip. Each frame is the game's own, drawn and read back by its film capture. */
  async function film() {
    const dir = path.join(out, 'clip-frames'), shots = []
    await mkdir(dir, { recursive: true })
    await page.evaluate(`void (window.__archTick = ${tick})`)
    await page.evaluate(async () => {
      const { game, capture } = window.mira, end = game.endCapture.bind(game)
      // The game ends a capture when its world is rebuilt under it. A crossing is just that.
      game.endCapture = (reason, restart) => { if (reason !== 'the world was rebuilt') end(reason, restart) }
      await capture.begin({ epochMs: Date.now(), seed: 'world arch' })
      window.__archStepped = window.__archProbe.now()
    })
    const step = (command, grab, ms, format = 'jpeg') => page.evaluate(filmStep, { command, grab, ms, format })
    const drawn = 1000 / CLIP_FPS
    let still = 0
    const moving = at => { still = at.speed < STUCK_SPEED ? still + 1 : 0; if (still > STUCK_MS / drawn) throw new Error(`STUCK in the clip ${at.front?.toFixed(1)} m in front, speed ${at.speed.toFixed(2)}`) }
    // The run-up is driven like the rest and not kept.
    do { last = await step('drive', false, drawn); moving(last); if (last.arriving) throw new Error('crossed before the clip began') } while (last.front > CLIP_FROM_M)
    result.sunBefore = await sunUp()
    result.clipTrace = []
    let part = 'in', late = 0, holdCount = 0, outCount = 0
    const phoneHoldBuf = []
    const outLimit = CLIP_AFTER_S > 0 ? Math.round(CLIP_AFTER_S * CLIP_FPS) : 0
    const stillOnly = phoneStills || nightStill
    for (let i = 0; i < 4500; i++) {
      // The hold is filmed as it passes unless fixed-step hold capture was requested for smooth crossing-look playback.
      const wantGrab = !stillOnly
        || (nightStill && part === 'hold' && (holdCount === 8 || (holdCount >= 14 && holdCount % 8 === 0)))
        || (phoneStills && ((part === 'hold' && (holdCount === 4 || (holdCount >= 8 && holdCount % 6 === 0))) || (part === 'out' && outCount === Math.max(4, Math.round(CLIP_FPS * 0.27)))))
      const at = await step(part === 'in' ? 'drive' : part === 'out' || driveOn ? 'away' : 'release', wantGrab, part === 'hold' && !holdStepClip ? null : drawn, stillOnly ? 'png' : 'jpeg')
      if (!stillOnly) {
        if (shots.length) shots.at(-1).seconds += at.ms / 1000
        if (at.jpg) {
          const file = `${String(shots.length).padStart(5, '0')}.jpg`
          await writeFile(path.join(dir, file), Buffer.from(at.jpg, 'base64'))
          shots.push({ file, seconds: 0, part })
        }
      } else if (at.jpg) {
        if (part === 'hold') {
          if (phoneStills && holdCount === 4) {
            const file = path.join(out, 'phone-01-crossing.png')
            await writeFile(file, Buffer.from(at.jpg, 'base64'))
            result.frames.push(file)
          } else {
            phoneHoldBuf.push(Buffer.from(at.jpg, 'base64'))
          }
        } else if (phoneStills && part === 'out') {
          const file = path.join(out, 'phone-03-release.png')
          await writeFile(file, Buffer.from(at.jpg, 'base64'))
          result.frames.push(file)
        }
      }
      delete at.jpg
      last = at
      result.clipTrace.push({ part, ms: at.ms, front: at.front, speed: at.speed, vy: at.vy, throttle: at.throttle })
      if (part === 'in') {
        if (at.arriving) part = 'hold'
        else if (at.lastHold) part = 'out'
        else { speedIn = at.speed; moving(at); if (at.front < -5) throw new Error(`went past the opening without crossing: front ${at.front.toFixed(1)}, side ${at.side.toFixed(2)}`) }
      } else if (part === 'hold') {
        holdCount++
        if (!at.arriving) { part = 'out'; still = 0; result.speedOut = at.speed }
      } else if (driveOn) {
        // What stopped it, if anything did, is for the verdict to say. Lava may keep it short of the last mark: then four seconds more.
        if (at.on.done && (Math.abs(at.front) >= CLIP_TO_M || ++late > 4 * CLIP_FPS)) break
      } else {
        outCount++
        moving(at)
        if (nightStill && outCount > 2) break
        if (phoneStills && outCount > Math.round(CLIP_FPS * 0.7)) break
        if (outLimit > 0 ? outCount >= outLimit : Math.abs(at.front) >= CLIP_TO_M) break
      }
    }
    if (!last.lastHold) throw new Error('the clip ran out of frames before control returned')
    await page.evaluate(() => window.mira.capture.end())
    if (stillOnly) {
      if (phoneHoldBuf.length) {
        const mid = phoneHoldBuf[Math.floor(phoneHoldBuf.length / 2)]
        const file = path.join(out, nightStill ? 'night-hold.png' : 'phone-02-hold.png')
        await writeFile(file, mid)
        result.frames.push(file)
      }
      await rm(dir, { recursive: true }).catch(() => {})
      console.log(`CLIP ${nightStill ? 'night' : 'phone'} stills saved: ${result.frames.map(f => path.basename(f)).join(', ')} (${holdCount} hold frames)`)
      return
    }
    if (!shots.length) throw new Error('the film capture drew no frame')
    shots.at(-1).seconds = 1 / CLIP_FPS
    // The first second must already be the shot: steady speed, no settling, no throttle opening.
    const second = result.clipTrace.slice(0, CLIP_FPS), range = (key, digits = 1) => `${Math.min(...second.map(r => r[key])).toFixed(digits)} to ${Math.max(...second.map(r => r[key])).toFixed(digits)}`
    console.log(`CLIP first second: speed ${range('speed')} m/s, up and down ${range('vy', 2)} m/s, throttle ${range('throttle', 2)}`)
    const keep = (name, shot) => (shot ? copyFile(path.join(dir, shot.file), path.join(out, `${name}.jpg`)).then(() => result.frames.push(path.join(out, `${name}.jpg`))) : null)
    const of = name => shots.filter(s => s.part === name)
    const ins = of('in'), holds = of('hold'), outs = of('out')
    await keep('clip-first', shots[0])
    await keep('clip-approach', ins[Math.max(0, ins.length - Math.round(CLIP_FPS * 0.40))])
    await keep('clip-before', ins.at(-1))
    await keep('clip-hold-first', holds[0])
    await keep('clip-hold-early', holds[Math.min(holds.length - 1, Math.round(CLIP_FPS * 0.35))])
    await keep('clip-hold', holds[Math.floor(holds.length / 2)])
    await keep('clip-hold-end', holds.at(-1))
    await keep('clip-after', outs[0])
    await keep('clip-release-mid', outs[Math.min(outs.length - 1, Math.round(CLIP_FPS * 0.3))])
    await keep('clip-release-end', outs[Math.min(outs.length - 1, Math.round(CLIP_FPS * 0.65))])
    await keep('clip-tail-mid', outs[Math.min(outs.length - 1, Math.round(CLIP_FPS * 0.95))])
    await keep('clip-last', shots.at(-1))
    const total = shots.reduce((a, s) => a + s.seconds, 0), held = of('hold').reduce((a, s) => a + s.seconds, 0)
    const listed = path.join(dir, 'frames.txt'), film = path.join(out, 'clip.mp4')
    await writeFile(listed, shots.map(s => `file '${s.file}'\nduration ${s.seconds.toFixed(5)}`).join('\n') + `\nfile '${shots.at(-1).file}'\n`)
    const encoder = [process.env.FFMPEG, '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'].find(f => f && spawnSync(f, ['-version'], { timeout: 10000 }).status === 0)
    const made = encoder ? spawnSync(encoder, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listed, '-vf', `fps=${CLIP_FPS},scale=trunc(iw/2)*2:trunc(ih/2)*2`, '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film], { timeout: 300000 }) : null
    if (made?.status === 0) {
      await rm(dir, { recursive: true })
      console.log(`CLIP ${film}: ${total.toFixed(1)} s, ${shots.length} frames, ${held.toFixed(1)} s of it held`)
    } else {
      result.notes.push(encoder ? `the clip was not encoded: ${String(made?.stderr).slice(0, 300)}` : 'no ffmpeg here')
      console.log(`CLIP NOT ENCODED (${encoder ? 'ffmpeg failed' : 'no ffmpeg found'}): ${shots.length} frames and frames.txt kept in ${dir}`)
    }
  }
  if (witnessed) {
    // Those left behind: the crosser's vehicle is gone from the witness, with no copy left standing.
    let view = null
    const by = Date.now() + 10000
    while (Date.now() < by) {
      view = await witness.evaluate(id => ({
        vehicle: (window.miraNet ?? window.miraChat?.net)?.remotes?.has(id) === true, listed: (window.miraNet ?? window.miraChat?.net)?.players?.has(id) === true,
        remotes: [...((window.miraNet ?? window.miraChat?.net)?.remotes?.keys() ?? [])], connected: (window.miraNet ?? window.miraChat?.net)?.connected === true,
      }), crosserId)
      if (!view.vehicle && !view.listed) break
      await sleep(250)
    }
    result.witness = view
    const gone = view.connected && !view.vehicle && !view.listed
    console.log(`${gone ? 'PASS' : 'FAIL'} the witness no longer holds the crosser's vehicle or lists the player (vehicle ${view.vehicle}, listed ${view.listed}, remotes ${JSON.stringify(view.remotes)}, witness connected ${view.connected})`)
    if (!gone) result.failures.push('the witness still holds the crosser after the crossing')
    const arrived = result.end.recipe
    const home = RECIPES.indexOf(from), held = RECIPES.indexOf(arrived)
    const expected = home >= 0 && held >= 0 ? `${room}__${home.toString(36)}${held.toString(36)}` : null
    const joined = await page.evaluate(() => ({ room: (window.miraNet ?? window.miraChat?.net)?.room ?? null, connected: (window.miraNet ?? window.miraChat?.net)?.connected === true }))
    result.crosserRoom = { ...joined, expected }
    const right = expected !== null && joined.connected && joined.room === expected
    console.log(`${right ? 'PASS' : 'FAIL'} the crosser is in ${joined.room} (expected ${expected}, connected ${joined.connected})`)
    if (!right) result.failures.push(`the crosser is in ${joined.room}, expected ${expected}`)
    if (driveOn) {
      const told = async (of, name, describe) => {
        await of.waitForFunction(name => window[name].done, name, { timeout: 15000 }).catch(() => {})
        const seen = (result[name] = await of.evaluate(name => window[name], name)), { lines, failures } = describe(seen, result.onward, last.lastHold)
        for (const line of lines) console.log(line)
        failures.forEach(fail)
        await savePictures(of, null)
      }
      await told(witness, '__archLeave', describeLeave)
      await told(greeter, '__archArrive', describeArrival)
    }
    await frame('witness-after', witness)
  }
  const hold = last.lastHold
  const load = os.loadavg()[0]
  result.load = load
  const ms = v => (typeof v === 'number' ? `${Math.round(v)} ms` : 'not reached')
  const { keys, crossedAt } = await page.evaluate(() => ({ keys: window.__archProbe.keys, crossedAt: window.mira.archTransit.lastHold.startedAt }))
  // Under the film capture the crossing's clock is the film's, so there the first key noted in the hold marks it.
  result.heights = result.heightsWatched ? heightsVerdict(keys, clip ? keys.find(k => k.held)?.at ?? Infinity : crossedAt, hold.destination.seed) : null
  console.log(`HOLD ${from} to ${result.end.recipe}, machine load ${load.toFixed(1)}${result.onward?.leftAt ? ', then let go behind the picture' : ''}${witnessed ? ', WITNESSED RUN: not a timing' : ''}${clip ? ', FILMED: not a timing' : ''}${holdFrames ? ', SCREENSHOTS TAKEN IN IT: not a timing' : ''}${profiled ? ', PROFILED: slower than it is' : ''}`)
  console.log(`HOLD total ${ms(hold.released)} (${hold.how}): ground swapped at ${ms(hold.groundSwapped)}, room answered at ${ms(hold.roomReady)}, ground fully built at ${ms(hold.groundReady)}, everything drawable at ${ms(hold.drawn)}, longest stall ${ms(hold.stall?.ms)} from ${ms(hold.stall?.at)}, ground swapped ${hold.swaps} time${hold.swaps === 1 ? '' : 's'}`)
  for (const line of result.partLines ?? []) console.log(line)
  for (const [name, took] of result.profile ?? []) console.log(`PROFILE ${took.toFixed(0)} ms ${name}`)
  console.log(`SPEED in ${speedIn === null ? 'unknown' : speedIn.toFixed(1)} m/s, out ${typeof result.speedOut === 'number' ? result.speedOut.toFixed(1) : 'unknown'} m/s`)
  // Never the one without the other: behind long frames a vehicle keeps its speed and covers less road.
  const free = result.onward?.samples?.filter(s => s.phase === 'on' || s.at === result.onward.shownAt)
  if (free?.length) console.log(roadLine(free, 'from when it was let go to the world on show', { frames: true }))
  else if (result.after?.length) console.log(roadLine(result.after.map(a => ({ ...a, at: a.t, y: a.pos[1] })), 'after it was let go'))
  if (result.after?.length) console.log(`LANDING deepest fall ${Math.min(...result.after.map(a => a.vy)).toFixed(1)} m/s, speed 2.5 s after ${result.after.at(-1).speed.toFixed(1)} m/s, ${Math.abs(result.after.at(-1).front ?? 0).toFixed(0)} m past the far arch`)
  const h = result.heights
  console.log(h ? `KEY paid for on the approach ${h.paid ?? 'none seen'}, rebuilt from ${h.built ?? 'none seen'}: prepared heights ${h.used === null ? 'UNKNOWN' : h.used ? `USED (stored ${(h.storedBefore / 1000).toFixed(1)} s before the crossing)` : 'NOT USED'}${h.differ.length ? `; settings that differ: ${h.differ.slice(0, 20).join(', ')}` : ''}` : 'KEY unknown: nothing to watch')
  const high = v => (typeof v === 'number' ? `${v.toFixed(0)} degrees` : 'unknown')
  const openHour = result.daylight?.far?.hour, arrivalHour = result.sunAfter?.hour
  console.log(`SUN stood ${high(result.sunBefore?.picture)} up in the opening (planet hour ${typeof openHour === 'number' ? openHour.toFixed(1) : 'unknown'}), the light on arrival ${high(result.sunAfter?.game)} (planet hour ${typeof arrivalHour === 'number' ? arrivalHour.toFixed(1) : 'unknown'}); before the crossing it was ${high(result.sunBefore?.game)} here`)
  if (clip && !nightStill && !(result.sunBefore?.picture > 14 && result.sunBefore.game > 14 && result.sunAfter?.game > 14)) fail('the film is not by day on both sides')
  if (clip && typeof openHour === 'number' && typeof arrivalHour === 'number') {
    const hourDiff = Math.abs((((arrivalHour - openHour) % 24) + 36) % 24 - 12)
    if (hourDiff > 0.3) fail(`the planet hour shifted across the crossing: ${openHour.toFixed(1)} h in the opening vs ${arrivalHour.toFixed(1)} h on arrival`)
  }
  const q = v => (v ? `level ${v.level} rung ${v.rung} scale ${v.ratio.toFixed(2)}` : 'unknown')
  console.log(`QUALITY before ${q(result.qualityBefore)}, after ${q(result.qualityAfter)}`)
  if (hold.pictureOffset) console.log(`PICTURE drawn ${hold.pictureOffset.flat.toFixed(1)} m and ${hold.pictureOffset.turn.toFixed(1)} degrees from the true far arch`)
  console.log(`DROVE THROUGH to ${result.end.recipe}, frames: ${result.frames.map(f => path.basename(f)).join(', ')}`)
} catch (e) {
  result.failures.push(String(e))
  console.log('FAILED first drive: ' + e)
  if (page) {
    await frame('FAILED')
    // What was recorded up to there says how far it came.
    try {
      const record = driveOn && !result.onward ? await page.evaluate(() => window.__archOn ?? null) : null
      if (record) { result.onward = record; await savePictures(page, record.leftAt) }
    } catch { /* page gone */ }
    try { result.end = await page.evaluate(tick, 'release') } catch { /* page gone */ }
    try { result.lastHold ??= await page.evaluate(() => window.mira?.archTransit?.lastHold ?? null) } catch { /* page gone */ }
  }
} finally {
  await browser?.close().catch(() => {})
  // Stop the one process this script started, by its recorded id.
  if (serverPid) try { process.kill(serverPid) } catch { /* already gone */ }
  result.errors = result.errors.slice(0, 200)
  await writeFile(path.join(out, 'drive.json'), JSON.stringify(result, null, 2))
  console.log(`frames ${result.frames.length}, console errors ${result.errors.length}, results ${path.join(out, 'drive.json')}`)
}
process.exit(result.failures.length ? 1 : 0)
