// Run from a checkout with dependencies: tools/heavy.sh node tools/gl-error-probe.mjs [snapshot] [production|beta] [desktop|phone] [from-lobby]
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
// MIRA_PROBE_SECOND=archipelago ends with a second world: back to the lobby, down into that planet
// without a reload, and a drive there. What one world prepared is not always there for the next (#1090).
// MIRA_PROBE_DIRECT=1 goes there straight from the first world, with nothing changed on the way, and
// MIRA_PROBE_SEED and MIRA_PROBE_VEHICLE name the first world's seed and the vehicle: the route #1090 measured.
import { chromium } from 'playwright-core'
import { serveStable } from './serve-stable.mjs'
const dir = process.argv[2] ?? '.'
const host = process.argv[3] === "beta" ? "beta.localhost" : "127.0.0.1"
if (process.argv[4] && !['desktop', 'phone'].includes(process.argv[4])) throw new Error(`the page is desktop or phone, not ${process.argv[4]}`)
const phone = process.argv[4] === 'phone'
// A small window is not a phone page: src/core/device.ts goes by the user agent (#1032). It reads the
// Android and Mobile words only, so the Chrome version below need not match the installed one.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const level = process.env.MIRA_PROBE_GFX || (process.argv[4] ? (phone ? 2 : 4) : '')
const graphics = level === '' ? '' : `&gfx=${level}`
const backends = (process.env.MIRA_PROBE_BACKENDS || 'webgl,webgpu').split(',').map((s) => s.trim()).filter(Boolean)
const fromLobby = process.argv[5] === 'from-lobby'
// The world(s) probed: Alpine unless MIRA_PROBE_PLANET names one or a comma-separated list
// (e.g. archipelago,volcanic shares one serveStable + Chromium launch, #706).
const planets = (process.env.MIRA_PROBE_PLANET || 'alpine').split(',').map((s) => s.trim()).filter(Boolean)
const direct = !!process.env.MIRA_PROBE_DIRECT
const seed = process.env.MIRA_PROBE_SEED || '4', vehicle = process.env.MIRA_PROBE_VEHICLE || 'buggy'
let failed = false
const app = await serveStable({ dir, port: 0 })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
for (const planet of planets) {
for (const backend of backends) {
const label = planets.length > 1 ? `${planet}/${backend}` : backend
const page = await browser.newPage(phone
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
  : { viewport: { width: 1440, height: 900 } })
await page.addInitScript(() => {
  const log = window.__glErrors = []
  window.__phase = 'loading'
  const proto = WebGL2RenderingContext.prototype
  window.__built = []
  window.__dwellBuilds = []
  const inDwell = () => (window.__phase === 'loading' || window.__phase === 'entry dwell') && window.mira?.shell.playing && !window.mira.shell.transitioning
  if (globalThis.GPUDevice) {
    for (const name of ['createShaderModule', 'createRenderPipeline', 'createRenderPipelineAsync']) {
      const original = GPUDevice.prototype[name]
      GPUDevice.prototype[name] = function (descriptor, ...rest) {
        if (inDwell()) window.__dwellBuilds.push(`${name} ${descriptor.label || ''}`)
        return original.call(this, descriptor, ...rest)
      }
    }
  }
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === 'getError' || name === 'constructor') continue
    const d = Object.getOwnPropertyDescriptor(proto, name)
    if (!d || typeof d.value !== 'function') continue
    const f = d.value
    proto[name] = function (...args) {
      if ((name === 'createShader' || name === 'createProgram') && inDwell()) window.__dwellBuilds.push(`${name}@${window.mira.game.tick} ${this.canvas.className}`)
      const r = f.apply(this, args)
      const e = proto.getError.call(this)
      const inPhase = log.filter((x) => x.phase === window.__phase).length
      if (e !== 0 && inPhase < 400) {
        const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
        log.push({ phase: window.__phase, name, error: e, frame: window.mira?.game?.frames ?? -1, t: Math.round(performance.now()), centre: top ? `${top.tagName.toLowerCase()}${top.className && typeof top.className === 'string' ? '.' + top.className.split(' ').join('.') : ''}` : 'none', playing: !!window.mira?.shell?.playing, transitioning: !!window.mira?.shell?.transitioning })
      }
      return r
    }
  }
})
const errors = []
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
page.on('pageerror', (e) => errors.push(e.message))
await page.goto(`http://${host}:${app.server.address().port}/?planet=${planet}&seed=${seed}${fromLobby ? '' : '&autoplay=1'}&vehicle=${vehicle}&daydream=0${graphics}&room=glp2-${planet}-${backend}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
// window.mira exists before game.renderer does: without the `?.` this wait threw in its first second about
// two runs in three ("Cannot read properties of undefined (reading 'backend')"), on a probe that gates production.
await page.waitForFunction(() => window.mira?.game?.renderer?.backend, null, { timeout: 90000 })
await page.evaluate(() => {
  const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
  const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
  const { game, shell } = window.mira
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
  // The way through the lobby into a second world is covered, as the first loading is: only what comes after counts.
  const covering = () => window.__phase === 'loading' || window.__phase === 'second world'
  const record = what => (!covering() || (shell.playing && !shell.transitioning)) && window.__built.push({
    phase: window.__phase, what, covered: game.applyingQuality === true && !!veilMounted(),
  })
  b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { record('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
  b.createRenderPipeline = function (ro, ...args) { record('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
})
if (fromLobby) {
  await page.waitForFunction(() => window.mira.game.startupFrames >= 3 && !window.mira.game.startupWarm && !window.mira.game.quality.isLoading, null, { timeout: 90000 })
  await page.evaluate(() => window.mira.shell.play(false, true))
}
await page.waitForFunction(() => window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 90000 })
const entry = await page.evaluate(() => ({ frame: window.mira.game.frames, t: Math.round(performance.now()) }))
const preparation = await page.evaluate(() => {
  const report = window.mira.shell.performanceSource.diagnosticReport()
  return { ms: Math.round(window.miraStartup.entryPrecompileMs), timedOut: report.includes('Entry warm-up timed out'), incomplete: window.mira.game.incompleteEntryLevel !== undefined }
})
console.log(`${label}: covered entry ${JSON.stringify({ route: fromLobby ? 'lobby' : 'autoplay', ...preparation })}`)
const actualBackend = await page.evaluate(() => window.mira.game.renderer.backend.device ? 'webgpu' : 'webgl')
if (actualBackend !== backend) throw new Error(`Expected ${backend}, got ${actualBackend}`)
// A built page has no module to ask, so read the profile the quality governor runs.
const mobile = await page.evaluate(() => window.mira.game.quality.governor.mobile)
console.log(`${label}: profile ${mobile === undefined ? 'unknown' : mobile ? 'mobile' : 'desktop'}`)
if (mobile === undefined) throw new Error('the probe cannot read the profile: governor.mobile is gone (src/core/quality.ts)')
if (mobile !== phone) throw new Error(`the game does not run its ${phone ? 'mobile' : 'desktop'} profile on a ${phone ? 'phone' : 'desktop'} page`)
await page.evaluate(() => { window.__phase = 'entry dwell' })
await page.waitForTimeout(26000)
const dwellBuilds = await page.evaluate(() => window.__dwellBuilds)
console.log(`${label}: 26 s dwell, ${dwellBuilds.length} native builds ${JSON.stringify(dwellBuilds)}`)
if (dwellBuilds.length) failed = true
await page.evaluate((asPlayed) => { window.__phase = 'play'; const { params, game } = window.mira; game.quality.setAuto(false); params.set('daydream.seconds', 0); if (!asPlayed) { params.set('sun.timeOfDay', 23); params.set('bots.count', 0) } }, direct)
await page.waitForTimeout(5000)
// Settled: which named materials draw, and with a linked program, over 30 frames.
const NAMES = ['paint showroom 1', 'Smooth tyres and chrome rings showroom 1', 'Stators showroom 1', 'Shocks showroom 1', 'Suspension arms showroom 1']
const drawn = await page.evaluate(async (names) => {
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
if (process.env.MIRA_PROBE_DROP && !direct) {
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
if (!direct) {
await qualityPhase('quality change', () => window.mira.game.quality.setLevel(Math.max(0, window.mira.game.quality.governor.level - 1)))
await qualityPhase('quality back', () => window.mira.game.quality.setLevel(window.mira.game.quality.governor.level + 1))
await phase('bots arrive', () => { window.mira.params.set('bots.fleet', 1); window.mira.params.set('bots.count', 4) })
await phase('switch to hovercraft', () => window.mira.swapVehicle('hovercraft'))
await phase('switch back to buggy', () => window.mira.swapVehicle('buggy'))
}
const second = process.env.MIRA_PROBE_SECOND
if (second) {
  // As a player does it: the lobby, a tap on the planet, the flight down, then driving. In the hovercraft, whose glass
  // the live beta built in the second world (24 December 2026).
  if (!direct) await phase('hovercraft again', () => window.mira.swapVehicle('hovercraft'))
  const look = await page.evaluate(() => { window.__phase = 'second world'; window.mira.shell.openMenu(); return window.mira.params.get('terrain.look').value })
  await page.waitForTimeout(3000)
  await page.evaluate((id) => window.mira.shell.tapWorld(id), second)
  const arrived = await page.waitForFunction((was) => window.mira.params.get('terrain.look').value !== was && window.mira.shell.playing && !window.mira.shell.transitioning, look, { timeout: 120000 }).then(() => true, () => false)
  // A world that was never entered proves nothing, so it fails instead of passing quietly.
  if (!arrived) { failed = true; console.log(`${label}: second world did not happen (${second} was not entered in 120 s)`) }
  const place = () => page.evaluate(() => { const { x, y, z } = window.mira.player.body.translation(); return { x, y, z, look: window.mira.params.get('terrain.look').value, seed: window.mira.params.get('world.seed')?.value } })
  const from = await place()
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(30000)
  await page.keyboard.up('KeyW')
  const to = await place()
  // Said out loud, so a release reads that it happened and not only that nobody complained.
  if (arrived) console.log(`${label}: second world entered: ${second} (look ${to.look}, seed ${to.seed}), ${await page.evaluate(() => window.mira.player.kind)}, throttle held 30 s, ended ${Math.round(Math.hypot(to.x - from.x, to.z - from.z))} m from the start`)
}
const log = await page.evaluate(() => window.__glErrors)
const byPhase = {}
for (const e of log) { const k = `${e.phase}: ${e.name} ${e.error}`; byPhase[k] = byPhase[k] ?? { count: 0, firstFrame: e.frame, centre: e.centre, playing: e.playing, transitioning: e.transitioning }; byPhase[k].count++; byPhase[k].lastFrame = e.frame; byPhase[k].lastTransitioning = e.transitioning }
console.log(`${label}: entry (play, no transition) at frame ${entry.frame}, ${(entry.t / 1000).toFixed(1)} s after navigation; quality level ${quality}`)
console.log(`${label}: GL errors by phase ${JSON.stringify(byPhase, null, 1)}`)
console.log(`${label}: buggy materials over 30 frames, settled ${JSON.stringify(drawn)}`)
const { built, covered, waits, veilStillUp } = await page.evaluate(() => ({
  built: window.__built.filter(event => !event.covered),
  covered: window.__built.filter(event => event.covered).length,
  waits: window.__qualityWaits,
  veilStillUp: !!window.mira.shell.qualityVeil?.isConnected,
}))
console.log(`${label}: quality preparation ${covered} covered builds; veil durations (ms) ${JSON.stringify(waits)}; still mounted ${veilStillUp}`)
const builtByPhase = {}
for (const b of built) (builtByPhase[b.phase] ??= []).push(b.what)
console.log(`${label}: built in play ${built.length} ${JSON.stringify(builtByPhase)}`)
console.log(`${label}: page errors ${errors.length} ${JSON.stringify(errors.slice(0, 3))}`)
if (veilStillUp || log.length || built.length || errors.length || Object.values(drawn).some((d) => d.draws !== d.linked)) failed = true
await page.close()
}
}
await browser.close()
await app.close?.()
console.log(failed ? 'GL ERROR PROBE: FAILED' : 'GL ERROR PROBE: clean')
process.exit(failed ? 1 : 0)
