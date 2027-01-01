// Run from a checkout with dependencies: tools/heavy.sh node tools/gl-error-probe.mjs [snapshot] [production|beta] [desktop|phone] [from-lobby]
// Report only on Nexus: node tools/gl-error-probe.mjs SNAPSHOT beta desktop --ledger FILE [--backend webgl] [--smoke]
//
// GL errors and shaders built in play, which no other check sees. On WebGL 2 every GL call is
// followed by getError, through loading, play, a quality change down and back up, four bots
// arriving and a vehicle switch and back; on WebGPU and WebGL 2 every node graph built and
// pipeline requested after entry is counted. Manual preparation under its opaque veil is timed
// separately. Fails on GL errors and exposed builds. Written for v26.11.2601, whose WebGL 2 build polled deleted programs every
// frame (GL_INVALID_VALUE from getProgramParameter COMPLETION_STATUS_KHR).
//
// MIRA_PROBE_GFX=5 names the graphics level, MIRA_PROBE_BACKENDS=webgpu the backends, and
// MIRA_PROBE_DROP=1 also drops the post effects and brings them back, as automatic quality does on
// a slow machine: a quiet one never would, and that is when Ultra rebuilt the scenery (#882, #915).
// MIRA_PROBE_SECOND=archipelago is a run of its own: a hovercraft in Glacial, back to the lobby, down into that
// planet without a reload, and a drive there. What one world prepared is not always there for the next (#1090).
// It leaves out every other step above, and MIRA_PROBE_DROP: at the end of the long run, which starts in Alpine and has
// shown the hovercraft before, the trip found nothing on v26.12.2405, where this one finds 12 to 15 builds.
//
// MIRA_PROBE_AUTO=1 runs the Auto pass alone instead: a phone enters at Cinematic with Auto on, and
// each step automatic quality can take is forced once, over one level edge and back, then two heat
// steps (#961). It prints what each step built in view, and only reports. Every other pass names a
// level, which stops Auto, so none could see the grass and mist rebuild at a level change (#943).
import { availableParallelism, loadavg } from 'node:os'
import { installShaderProbe, probeVerdict, shaderReport, waitForProbeEntry } from './lib/shader-probe.mjs'
import { chromium } from 'playwright-core'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
const dir = process.argv[2] ?? '.'
const ledger = process.argv.includes('--ledger')
  ? await (await import('./shader-ledger.mjs')).openLedger(process.argv.slice(2)) : null
const host = process.argv[3] === "beta" ? "beta.localhost" : "127.0.0.1"
if (process.argv[4] && !['desktop', 'phone'].includes(process.argv[4])) throw new Error(`the page is desktop or phone, not ${process.argv[4]}`)
const phone = process.argv[4] === 'phone'
const level = process.env.MIRA_PROBE_GFX || (process.argv[4] ? (phone ? 2 : 4) : '')
const graphics = level === '' ? '' : `&gfx=${level}`
const backends = (process.env.MIRA_PROBE_BACKENDS || 'webgl,webgpu').split(',').map((s) => s.trim()).filter(Boolean)
const fromLobby = process.argv[5] === 'from-lobby'
// The world(s) probed: Alpine unless MIRA_PROBE_PLANET names one or a comma-separated list
// (e.g. archipelago,volcanic shares one serveStable + Chromium launch, #706).
const second = process.env.MIRA_PROBE_SECOND
// Replay a reported landing, e.g. MIRA_PROBE_SECOND_SEED=803437. Ordinary releases still roll a new seed.
const secondSeed = process.env.MIRA_PROBE_SECOND_SEED === undefined ? null : Number(process.env.MIRA_PROBE_SECOND_SEED)
if (secondSeed !== null && (!second || !Number.isInteger(secondSeed) || secondSeed < 1 || secondSeed > 999999))
  throw new Error('MIRA_PROBE_SECOND_SEED requires a second planet and a seed from 1 to 999999')
const planets = (process.env.MIRA_PROBE_PLANET || (second ? 'ice' : 'alpine')).split(',').map((s) => s.trim()).filter(Boolean)
const seed = second ? 406384 : 4, vehicle = second ? 'hovercraft' : 'buggy'
// The whole run is bounded: a page that stops answering must not hold a release or a heavy slot.
// Leave room for the Auto steps and diagnostics after the four minute entry wait.
const LIMIT_MIN = process.env.MIRA_PROBE_AUTO ? 6 : 40
setTimeout(() => { console.log(`GL ERROR PROBE: gave up after ${LIMIT_MIN} minutes`); process.exit(2) }, LIMIT_MIN * 60 * 1000).unref()
let failed = false, unmeasured = false
const app = await serveStable({ dir, port: 0 })
let browser
try {
browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
if (process.env.MIRA_PROBE_AUTO) await autoPass()
else for (const planet of ledger?.planets ?? planets) {
for (const backend of ledger ? [ledger.backend] : backends) {
// GL error polling serializes the driver. Repeat the same route on a fresh
// page with only the build hooks for pacing. Both passes enforce draw safety.
let errorCounts
for (const errorPass of !ledger && backend === 'webgl' ? [true, false] : [false]) {
const label = (planets.length > 1 ? `${planet}/${backend}` : backend) + (errorPass ? '-errors' : '')
const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 } })
const before = loadavg()[0]
await page.addInitScript(installShaderProbe)
await page.addInitScript((pollGL) => {
  const log = window.__glErrors = []
  window.__phase = 'loading'
  const proto = WebGL2RenderingContext.prototype
  window.__gpuErrors = []
  if (globalThis.GPUDevice) {
    const request = GPUAdapter.prototype.requestDevice
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await request.apply(this, args)
      device.addEventListener('uncapturederror', e => window.__gpuErrors.push(e.error.message))
      return device
    }
    for (const name of ['createShaderModule', 'createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync']) {
      const original = GPUDevice.prototype[name]
      GPUDevice.prototype[name] = function (descriptor, ...rest) {
        const result = original.call(this, descriptor, ...rest)
        window.__shaderProbe.native(name, descriptor.label, result)
        return result
      }
    }
  }
  const builds = new Set(['createShader', 'compileShader', 'createProgram', 'linkProgram'])
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (!pollGL && !builds.has(name)) continue
    if (name === 'getError' || name === 'constructor') continue
    const d = Object.getOwnPropertyDescriptor(proto, name)
    if (!d || typeof d.value !== 'function') continue
    const f = d.value
    proto[name] = function (...args) {
      if (builds.has(name)) window.__shaderProbe.native(name, this.canvas.className)
      const r = f.apply(this, args)
      if (!pollGL) return r
      const e = proto.getError.call(this)
      const inPhase = log.filter((x) => x.phase === window.__phase).length
      if (e !== 0 && inPhase < 400) {
        const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
        log.push({ phase: window.__phase, name, error: e, frame: window.mira?.game?.frames ?? -1, t: Math.round(performance.now()), centre: top ? `${top.tagName.toLowerCase()}${top.className && typeof top.className === 'string' ? '.' + top.className.split(' ').join('.') : ''}` : 'none', playing: !!window.mira?.shell?.playing, transitioning: !!window.mira?.shell?.transitioning })
      }
      return r
    }
  }
}, errorPass)
const errors = []
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
page.on('pageerror', (e) => errors.push(e.message))
const start = ledger?.start(planet) ?? { seed, vehicle }
await page.goto(`http://${host}:${app.server.address().port}/?planet=${planet}&seed=${start.seed}${fromLobby ? '' : '&autoplay=1'}&vehicle=${start.vehicle}&daydream=0${graphics}&room=glp2-${planet}-${backend}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
// window.mira exists before game.renderer does: without the `?.` this wait threw in its first second about
// two runs in three ("Cannot read properties of undefined (reading 'backend')"), on a probe that gates production.
await page.waitForFunction(() => window.mira?.game?.renderer?._pipelines, null, { timeout: 90000 })
await page.evaluate(() => {
  window.__shaderProbe.attach()
  const { shell } = window.mira
  const veilMounted = () => shell.qualityVeil?.isConnected && shell.qualityVeil.matches('.quality-change-veil')
  let shownAt = null
  window.__qualityWaits = []
  const measureVeil = () => {
    if (veilMounted()) shownAt ??= performance.now()
    else if (shownAt !== null) {
      window.__qualityWaits.push(Math.round(performance.now() - shownAt))
      shownAt = null
    }
  }
  new MutationObserver(measureVeil).observe(shell.element, { childList: true })
  measureVeil()
})
if (fromLobby) {
  await page.waitForFunction(() => window.mira.game.startupFrames >= 3 && !window.mira.game.startupWarm && !window.mira.game.quality.isLoading, null, { timeout: 90000 })
  await page.evaluate(() => window.mira.shell.play(false, true))
}
await waitForProbeEntry(page, label, errors)
const entry = await page.evaluate(() => ({ frame: window.mira.game.frames, t: Math.round(performance.now()) }))
const preparation = await page.evaluate(() => {
  const report = window.mira.shell.performanceSource.diagnosticReport()
  return { ms: Math.round(window.miraStartup.entryPrecompileMs), timedOut: report.includes('Entry warm-up timed out'), incomplete: window.mira.game.incompleteEntryLevel !== undefined }
})
console.log(`${label}: covered entry ${JSON.stringify({ route: fromLobby ? 'lobby' : 'autoplay', ...preparation })}`)
const actualBackend = await page.evaluate(() => window.mira.game.renderer.backend.device ? 'webgpu' : 'webgl')
if (actualBackend !== backend) throw new Error(`Expected ${backend}, got ${actualBackend}`)
await checkProfile(page, phone, label)
if (ledger) {
  await ledger.visit(page, planet, errors)
  await page.close()
  continue
}
await page.evaluate(() => { window.__phase = 'entry dwell' })
await page.waitForTimeout(26000)
// Keep observing through all interactions. A dwell request may finish in a later phase.
// Before night falls and the bots leave: with those two done first the cockpit glass rebuild (#911)
// never showed, and a longer dwell did not help. Auto is off, or it moves the rung back itself.
if (process.env.MIRA_PROBE_DROP && !second) {
  await page.evaluate(() => { window.__phase = 'play'; window.mira.game.quality.setAuto(false) })
  await page.waitForTimeout(2000)
  const setPost = (rung) => { window.mira.game.quality.governor.rung = rung }
  for (const [name, rung, tier] of [['effects dropped', 1, 'base'], ['effects back', 0, 'full']]) {
    await page.evaluate((n) => { window.__phase = n }, name)
    await page.evaluate(setPost, rung)
    await page.waitForTimeout(3000)
    const drawnTier = await page.evaluate(() => window.mira.game.postChain?.built?.tier)
    // A drop that never happened proves nothing, so it fails instead of passing quietly.
    if (drawnTier !== tier) { failed = true; console.log(`${label}: ${name} did not happen (post effects are ${drawnTier}, expected ${tier})`) }
  }
}
await page.evaluate((asPlayed) => { window.__phase = 'play'; const { params, game } = window.mira; game.quality.setAuto(false); params.set('daydream.seconds', 0); if (!asPlayed) { params.set('sun.timeOfDay', 23); params.set('bots.count', 0) } }, !!second)
await page.waitForTimeout(5000)
// Settled: which named materials draw, and with a linked program, over 30 frames.
const NAMES = ['paint showroom 1', 'Smooth tyres and chrome rings showroom 1', 'Stators showroom 1', 'Shocks showroom 1', 'Suspension arms showroom 1']
const drawn = !errorPass ? {} : await page.evaluate(async (names) => {
  const b = window.mira.game.renderer.backend, gl = b.gl, draw = b.draw, seen = {}
  // Linked programs are a WebGL question; on WebGPU the build counts below cover it.
  if (!gl) return seen
  b.draw = function (ro, ...a) {
    const r = draw.call(this, ro, ...a)
    const m = ro.material?.name ?? ''
    // The buggy's own materials, whatever tier they are at now.
    const key = names.find((n) => m === n) ?? (/mira buggy skin/.test(ro.object?.parent?.name ?? '') || /mira buggy skin/.test(ro.object?.parent?.parent?.name ?? '') ? m : null)
    if (key) { const p = gl.getParameter(gl.CURRENT_PROGRAM); const s = seen[key] ??= { draws: 0, linked: 0 }; s.draws++; if (p && gl.getProgramParameter(p, gl.LINK_STATUS)) s.linked++ }
    return r
  }
  for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(r))
  b.draw = draw
  return seen
}, NAMES)
const quality = await page.evaluate(() => window.mira.game.quality.governor.level)
// Repeats.
const phase = async (name, run, settleMs = 6000) => { await page.evaluate((n) => { window.__phase = n }, name); await page.evaluate(run); await page.waitForTimeout(settleMs) }
// A player cannot start the next interaction until graphics preparation releases input.
const waitForQuality = () => page.waitForFunction(() => !window.mira.shell.qualityVeil, null, { timeout: 120000 })
const qualityPhase = async (name, run) => {
  await page.evaluate((n) => { window.__phase = n }, name)
  await page.evaluate(run)
  await page.waitForTimeout(150)
  await waitForQuality()
  await page.waitForTimeout(2500)
}
if (!second) {
await qualityPhase('quality change', () => window.mira.game.quality.setLevel(Math.max(0, window.mira.game.quality.governor.level - 1)))
await qualityPhase('quality back', () => window.mira.game.quality.setLevel(window.mira.game.quality.governor.level + 1))
await phase('bots arrive', () => { window.mira.params.set('bots.fleet', 1); window.mira.params.set('bots.count', 4) })
await phase('switch to hovercraft', () => window.mira.swapVehicle('hovercraft'))
await phase('switch back to buggy', () => window.mira.swapVehicle('buggy'))
} else {
  // As a player does it: the lobby, a tap on the planet, the flight down, then driving. In the hovercraft, whose glass
  // the live beta built in the second world (24 December 2026).
  const look = await page.evaluate(() => {
    window.__originLook = window.mira.params.get('terrain.look').value
    window.__phase = 'second world'
    window.mira.shell.openMenu()
    return window.__originLook
  })
  await page.waitForTimeout(3000)
  await page.evaluate(({ id, seed }) => {
    const { shell } = window.mira
    // Both the dive and the covered world change read this selection.
    if (seed !== null) shell.galaxyWorlds.find(world => world.id === id).seed = seed
    shell.tapWorld(id)
  }, { id: second, seed: secondSeed })
  const arrived = await page.waitForFunction((was) => window.mira.params.get('terrain.look').value !== was && window.mira.shell.playing && !window.mira.shell.transitioning, look, { timeout: 120000 }).then(() => true, () => false)
  // A world that was never entered proves nothing, so it fails instead of passing quietly.
  if (!arrived) { failed = true; console.log(`${label}: second world did not happen (${second} was not entered in 120 s)`) }
  const place = () => page.evaluate(() => { const { x, y, z } = window.mira.player.body.translation(); return { x, y, z, look: window.mira.params.get('terrain.look').value, seed: window.mira.params.get('world.seed')?.value } })
  const from = await place()
  if (arrived && secondSeed !== null && from.seed !== secondSeed)
    throw new Error(`Expected ${second} seed ${secondSeed}, arrived on ${from.seed}`)
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(30000)
  await page.keyboard.up('KeyW')
  const to = await place()
  // Said out loud, so a release reads that it happened and not only that nobody complained.
  if (arrived) console.log(`${label}: second world entered: ${second} (look ${to.look}, seed ${to.seed}), ${await page.evaluate(() => window.mira.player.kind)}, throttle held 30 s, ended ${Math.round(Math.hypot(to.x - from.x, to.z - from.z))} m from the start`)
}
// Leave a full neighbour on each side of the last completion.
const { log, lastError, gpuErrors, snapshot, waits, veilStillUp } = await page.evaluate(async () => {
  for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r))
  return {
    lastError: window.mira.game.renderer.backend.gl?.getError(),
    log: window.__glErrors, gpuErrors: window.__gpuErrors, snapshot: window.__shaderProbe.snapshot(),
    waits: window.__qualityWaits, veilStillUp: !!window.mira.shell.qualityVeil?.isConnected,
  }
})
if (lastError) log.push({ phase: 'end', name: 'getError', error: lastError })
errors.push(...gpuErrors)
const load = { before, after: loadavg()[0], cores: availableParallelism() }
const { failures, lines, counts, unmeasured: needsRerun } = shaderReport(snapshot, load, errorPass, errorCounts)
if (errorPass) errorCounts = counts
unmeasured ||= needsRerun
const byPhase = {}
for (const e of log) { const k = `${e.phase}: ${e.name} ${e.error}`; byPhase[k] = byPhase[k] ?? { count: 0, firstFrame: e.frame, centre: e.centre, playing: e.playing, transitioning: e.transitioning }; byPhase[k].count++; byPhase[k].lastFrame = e.frame; byPhase[k].lastTransitioning = e.transitioning }
console.log(`${label}: entry (play, no transition) at frame ${entry.frame}, ${(entry.t / 1000).toFixed(1)} s after navigation; quality level ${quality}`)
console.log(`${label}: GL errors by phase ${JSON.stringify(byPhase, null, 1)}`)
console.log(`${label}: buggy materials over 30 frames, settled ${JSON.stringify(drawn)}`)
console.log(`${label}: quality preparation ${snapshot.covered} covered builds; veil durations (ms) ${JSON.stringify(waits)}; still mounted ${veilStillUp}`)
for (const line of lines) console.log(`${label}: ${line}`)
console.log(`${label}: page errors ${errors.length} ${JSON.stringify(errors.slice(0, 3))}`)
if (veilStillUp || log.length || failures.length || errors.length || Object.values(drawn).some((d) => d.draws !== d.linked)) failed = true
await page.close()
}
}
}
} finally {
  try { await browser?.close() } finally { await app.close() }
}
if (ledger) { await ledger.save(); process.exit(0) }
if (process.env.MIRA_PROBE_AUTO) { console.log('AUTO PASS: finished'); process.exit(0) }
const verdict = probeVerdict(failed, unmeasured)
console.log(verdict.marker)
process.exit(verdict.code)

/** Every step Auto can take in play from Cinematic on a phone, each forced once (#961). Prints one line of JSON. */
async function autoPass() {
  const page = await browser.newPage({
    viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 11 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  // Saved settings, not ?gfx=: a level in the address is pinned, and Auto then never crosses a level.
  await page.addInitScript(() => {
    localStorage.setItem('mira.quality.v2', JSON.stringify({ level: 4, auto: true, pinned: false, overrides: {} }))
    window.__gap = 0
    let last = performance.now()
    const tick = () => { const now = performance.now(); window.__gap = Math.max(window.__gap, Math.round(now - last)); last = now; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  })
  await page.goto(`http://${host}:${app.server.address().port}/?planet=archipelago&seed=4&autoplay=1&vehicle=buggy&daydream=0&room=auto-${Date.now().toString(36)}`)
  await waitForProbeEntry(page, 'auto', errors)
  await page.evaluate(() => {
    const { game } = window.mira, b = game.renderer.backend, builder = b.createNodeBuilder, veil = () => !!document.querySelector('.quality-change-veil')
    window.__step = { built: [], cover: false }
    b.createNodeBuilder = function (...args) {
      const node = builder.apply(this, args), build = node.build
      node.build = function (...a) { if (!veil()) window.__step.built.push(this.object?.name || this.material?.name || this.object?.type); return build.apply(this, a) }
      return node
    }
    setInterval(() => { if (veil()) window.__step.cover = true }, 16)
    // Its own judgement is held still, so a busy machine cannot add steps between these.
    game.quality.governor.sample = () => null
  })
  await page.waitForTimeout(3000)
  const start = await page.evaluate(() => { const g = window.mira.game.quality.governor; return { level: g.level, auto: g.auto, pinned: g.levelPinned, mobile: g.mobile, webgpu: !!window.mira.game.renderer.backend.device } })
  const steps = []
  /** The levels a climb was asked for and the game would not take in play. */
  const refused = []
  const step = async (act, settleMs) => {
    const took = await page.evaluate(async (act) => {
      const { game } = window.mira, q = game.quality, g = q.governor, from = g.level, frames = game.performance.draws
      window.__gap = 0
      if (act === 'hot' || act === 'very hot') window.dispatchEvent(new CustomEvent('mira:thermal', { detail: { status: act === 'hot' ? 3 : 4 } }))
      else {
        const up = act === 'up' ? g.climbTarget() : null
        // Auto climbs a level in play only when that level is prepared; it is not asked to here either.
        if (act === 'up' && !up) return null
        if (up && up.level !== from && !(g.canClimbVisible?.(up.level) ?? true)) return { refused: up.level }
        if (act === 'down' && from === 0 && !g.nextShedStep()) return null
        const change = act === 'down' ? g.shed() : g.climb()
        if (!change) return null
        q.lastReason = change.reason; q.apply('governor')
      }
      return { from, frames, kind: act.includes('hot') ? act : g.settings.kind }
    }, act)
    if (!took) return false
    if (took.refused !== undefined) { refused.push(took.refused); return false }
    await page.waitForTimeout(settleMs)
    // Read and cleared in one call, so a build that comes late is counted with the next step and never lost.
    const saw = await page.evaluate(() => {
      const { game } = window.mira, { built, cover } = window.__step
      window.__step = { built: [], cover: false }
      // Draws, not turns of the loop: after a lost device the loop goes on and draws nothing.
      return { to: game.quality.governor.level, frames: game.performance.draws, built: [...new Set(built)], cover, gapMs: window.__gap }
    })
    steps.push({ act, ...took, ...saw, frames: saw.frames - took.frames })
    return true
  }
  for (let i = 0; i < 20 && steps.every((s) => s.to === start.level); i++) if (!await step('down', 1100)) break
  for (let i = 0; i < 2; i++) await step('down', 1100)
  for (let i = 0; i < 20; i++) if (!await step('up', 1100)) break
  await step('hot', 2000)
  await step('very hot', 2000)
  const webgpuAtEnd = await page.evaluate(() => !!window.mira.game.renderer.backend.device)
  console.log(`auto steps ${JSON.stringify({ start, steps, refused, errors: errors.slice(0, 5), webgpuAtEnd })}`)
  await page.close()
}
