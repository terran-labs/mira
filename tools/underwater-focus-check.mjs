/**
 * Frames, pass cost and shader builds of the underwater murk focus (post.underwaterFocus,
 * src/fx/post/PostChain.ts, issue 204). Observations for a pull request: nothing here is a gate.
 *
 *   tools/heavy.sh node tools/underwater-focus-check.mjs <checkout with dist> <out>
 *       [--frames] [--cost] [--builds] [--invariants] [--backends webgpu,webgl] [--levels 0,2,3,5]
 *       [--planet archipelago] [--seed 4]
 * --invariants checks the weight texture at the waterline, the focal range and the dry pass gates.
 *
 * Defaults to Archipelago 4 (Tropic ocean, which grows dense kelp forests after #762 rebuilt Alpine
 * into a kelp-free Sierra granite lake) with the clock stopped at the hour the sun is highest over
 * each pose, and no bots. When run on a kelp-free lake world (`--planet alpine`), the pose finder
 * falls back cleanly from kelp to seabed flora (`seabed-grass`) or open lake water. The camera is
 * held by a system placed ahead of the underwater one, at one of four poses found from the terrain:
 *   air      5 m over the water by a kelp/flora grove, looking out over the water
 *   shallow  on the bed 9 m from the densest grove in 6 to 11 m of water, the vehicle beside it
 *   across   3.5 m over a deep bed (22 to 40 m in open sea, or deepest lake basin), looking along it
 *   up       from the bed by the grove, looking up at the surface and the window overhead
 *
 * --frames  each under water pose with the effect off and on, at 1440x900 and at 390x844 (a
 *           touch phone, DPR 2) on Cinematic, the level the quality table gives the effect.
 * --cost    the pass alone, in three comparisons at each level, each in alternating blocks on
 *           one page. Under water (across) with the pass drawn 41 times a frame against once:
 *           the difference over the 40 extra pairs is one horizontal and vertical blur,
 *           read above the machine's noise. Under water with the pass at full strength against
 *           idle (a strength below the chain's cut-off: same graph, the pass not redrawn and its
 *           composite branch skipped): the whole effect, pass and composite. In air, the graph
 *           with the pass against the graph without it. GPU time is the span of the frame's
 *           passes from timestamp queries (WebGPU) or one EXT_disjoint_timer_query_webgl2 query
 *           round the frame (WebGL 2); total is the frame callback's start to the GPU's
 *           completion. Minimal draws no post chain, so there the pass cannot exist and its rows
 *           are the noise of the method. Per-pass timestamps are not used: on a tile-based GPU
 *           passes overlap and a pass's own begin-to-end time is mostly waiting.
 * --builds  node graphs built and pipelines requested from a settled view in air through a dive
 *           to the grove, a look up, back into air and a second dive: with the effect off, switched on through the settings
 *           veil, and on from a saved setting at entry (the covered entry preparation).
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, loadavg } from 'node:os'
import { pathToFileURL } from 'node:url'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

/** Parse CLI arguments (pure, exported for unit tests). */
export function parseArgs(argv) {
  const flag = (n) => argv.includes(n)
  const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
  const [dir, out] = argv
  if (!dir || !out || dir.startsWith('--') || out.startsWith('--')) {
    throw new Error('usage: underwater-focus-check.mjs <checkout> <out> [--frames] [--cost] [--builds] [--invariants] [--planet archipelago] [--seed 4]')
  }
  const backends = opt('--backends', 'webgpu,webgl').split(',')
  const levels = opt('--levels', '0,2,3,5').split(',').map(Number)
  const planet = opt('--planet', 'archipelago')
  const seed = Number(opt('--seed', '4'))
  if (!Number.isFinite(seed)) throw new Error(`invalid --seed: ${opt('--seed', '4')}`)
  const frames = flag('--frames')
  const cost = flag('--cost')
  const builds = flag('--builds')
  const invariants = flag('--invariants')
  const all = !frames && !cost && !builds && !invariants
  return { dir, out, backends, levels, planet, seed, frames, cost, builds, invariants, all }
}

/**
 * Pick the densest underwater target grove from flora instances (pure, exported for unit tests).
 * Prefers ocean kelp in 6 to 11 m of open sea; on kelp-free lake worlds (post-#762 Alpine), falls
 * back to other seabed flora (`seabed-grass`, etc.) in 6 to 11 m, then 4 to 14 m, and finally
 * relaxes the open-sea check for perched freshwater lakes.
 */
export function selectTargetGrove(candidates, radius = 14) {
  const pickDensest = (points) => {
    let grove = null, most = -1
    for (const p of points) {
      let n = 0
      for (const o of points) if (Math.hypot(o.x - p.x, o.z - p.z) < radius) n++
      if (n > most) { most = n; grove = p }
    }
    return grove ? { grove, plantsWithin14m: most, candidatesInRange: points.length } : null
  }
  const tiers = [
    { kind: 'kelp', filter: (c) => c.isKelp && c.openSea && c.depth >= 6 && c.depth <= 11 },
    { kind: 'kelp', filter: (c) => c.isKelp && c.depth >= 6 && c.depth <= 11 },
    { kind: 'flora', filter: (c) => c.openSea && c.depth >= 6 && c.depth <= 11 },
    { kind: 'flora', filter: (c) => c.depth >= 6 && c.depth <= 11 },
    { kind: 'flora', filter: (c) => c.depth >= 4 && c.depth <= 14 },
  ]
  for (const tier of tiers) {
    const found = pickDensest(candidates.filter(tier.filter))
    if (found) return { ...found, targetKind: tier.kind }
  }
  return null
}

const PARAM = 'post.underwaterFocus'
/** Below the chain's 0.001 cut-off: the graph keeps the pass, which is neither redrawn nor read. */
const IDLE = 0.0005

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()

async function main() {
const cfg = parseArgs(process.argv.slice(2))
const { dir, out, backends, levels, planet, seed, all } = cfg
const flag = (n) => (n === '--frames' ? cfg.frames : n === '--cost' ? cfg.cost : n === '--builds' ? cfg.builds : n === '--invariants' ? cfg.invariants : false)
await mkdir(out, { recursive: true })

const app = await serveStable({ dir, port: 0 })
const port = app.server.address().port
if (Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).toString().trim().split('\n')[0]) !== process.pid) throw new Error(`port ${port} is not ours`)
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] })
const report = { dir, planet, seed, chrome: browser.version(), cpu: cpus()[0].model, loadAtStart: loadavg(), errors: [], frames: [], cost: [], builds: [] }

/** Enter play on a fresh page. `saved` is written as the device's saved quality before the game reads it. */
async function enter(backend, context, saved) {
  const ctx = await browser.newContext(context)
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(`${backend}: ${e.message}`))
  if (saved) await page.addInitScript((state) => { localStorage.setItem('mira.quality.v2', JSON.stringify(state)) }, saved)
  await page.goto(`http://127.0.0.1:${port}/?autoplay=1&vehicle=hovercraft&planet=${encodeURIComponent(planet)}&seed=${seed}&daydream=0&room=uf${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
  await page.waitForFunction(() => window.mira?.game.tick > 30 && window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  await checkProfile(page, Boolean(context?.isMobile), 'underwater-focus-check')
  const drawn = await page.evaluate(() => window.mira.game.backend)
  if (drawn !== backend) throw new Error(`asked for ${backend}, drawing with ${drawn}`)
  await page.evaluate(() => {
    const s = window.mira
    for (const [id, value] of Object.entries({ 'bots.count': 0, 'sun.dayLength': 0, 'daydream.seconds': 0 })) s.params.set(id, value)
    s.game.quality.setAuto(false)
  })
  return page
}

/** Find the poses and hold the camera and the vehicle at the one named in window.focusRig.pose. */
async function rig(page) {
  return page.evaluate(() => {
    const s = window.mira, t = s.terrain, size = t.wrapSize
    const wet = (x, z) => t.liquidKindAt(x, z) === 'water'
    const sea = (x, z) => t.liquidHeightAt(x, z), bed = (x, z) => t.heightAt(x, z)
    const depth = (x, z) => (wet(x, z) ? sea(x, z) - bed(x, z) : -1)
    // Open sea matches world.lavaAltitude; perched Sierra lakes (#762) sit above sea level.
    const seaLevel = Number(s.params.get('world.lavaAltitude').value)
    const openSea = (x, z) => Math.abs(sea(x, z) - seaLevel) < 0.5
    // Collect seabed flora origins: prefer kelp in 6 to 11 m of open sea, falling back cleanly
    // to seabed-grass or other flora (or open lake water) on kelp-free lakes like post-#762 Alpine.
    const candidates = [], names = new Set()
    s.game.scene.traverse((o) => {
      const origin = o.geometry?.getAttribute?.('floraOrigin')
      if (!origin) return
      names.add(o.name)
      const isKelp = /kelp/i.test(o.name)
      // Cap dense seagrass sampling to keep O(n^2) grove density lookup fast.
      const step = isKelp ? 1 : Math.max(1, Math.floor(origin.count / 1200))
      for (let i = 0; i < origin.count; i += step) {
        const x = origin.getX(i), z = origin.getZ(i), d = depth(x, z)
        if (d >= 4 && d <= 14) candidates.push({ x, z, depth: d, isKelp, openSea: openSea(x, z) })
      }
    })
    const pickDensest = (points) => {
      let best = null, most = -1
      for (const p of points) {
        let n = 0
        for (const o of points) if (Math.hypot(o.x - p.x, o.z - p.z) < 14) n++
        if (n > most) { most = n; best = p }
      }
      return best ? { grove: best, most, count: points.length } : null
    }
    const tiers = [
      ['kelp', (c) => c.isKelp && c.openSea && c.depth >= 6 && c.depth <= 11],
      ['kelp', (c) => c.isKelp && c.depth >= 6 && c.depth <= 11],
      ['flora', (c) => c.openSea && c.depth >= 6 && c.depth <= 11],
      ['flora', (c) => c.depth >= 6 && c.depth <= 11],
      ['flora', (c) => c.depth >= 4 && c.depth <= 14],
    ]
    let picked = null, targetKind = 'basin'
    for (const [kind, fn] of tiers) {
      const res = pickDensest(candidates.filter(fn))
      if (res) { picked = res; targetKind = kind; break }
    }
    let grove = picked?.grove ?? null, most = picked?.most ?? 0, inRange = picked?.count ?? 0
    if (!grove) {
      // Fallback for worlds with deep water but no flora in 4 to 14 m: scan a clear basin point.
      for (let gx = -size / 2; gx < size / 2 && !grove; gx += 16) for (let gz = -size / 2; gz < size / 2 && !grove; gz += 16) {
        const d = depth(gx, gz)
        if (d >= 6 && d <= 11) grove = { x: gx, z: gz }
      }
    }
    if (!grove) throw new Error(`no underwater target in 4 to 14 m of water; flora meshes: ${[...names].join(', ')}`)
    let stand = null
    for (const minStandDepth of [5, 3.5]) {
      for (let a = 0; a < 16 && !stand; a++) {
        const h = (a / 16) * Math.PI * 2, x = grove.x + Math.cos(h) * 9, z = grove.z + Math.sin(h) * 9
        if (depth(x, z) >= minStandDepth) stand = { x, z, h }
      }
    }
    if (!stand) throw new Error(`no place to stand by the ${targetKind} grove`)
    let deep = null, deepDir = [1, 0]
    for (let gx = -size / 2; gx < size / 2 && !deep; gx += 24) for (let gz = -size / 2; gz < size / 2 && !deep; gz += 24) {
      const d = depth(gx, gz)
      if (d < 22 || d > 40) continue
      let ok = true
      for (let k = 12; k <= 120 && ok; k += 12) ok = depth(gx + k, gz) > 15
      if (ok) deep = { x: gx, z: gz }
    }
    if (!deep) {
      // Fallback for shallower freshwater lakes (post-#762 Alpine): find deepest clear underwater sightline.
      let bestDepth = -1
      for (let gx = -size / 2; gx < size / 2; gx += 16) for (let gz = -size / 2; gz < size / 2; gz += 16) {
        const d = depth(gx, gz)
        if (d < 8 || d <= bestDepth) continue
        for (let a = 0; a < 8; a++) {
          const ang = (a / 8) * Math.PI * 2, dx = Math.cos(ang), dz = Math.sin(ang)
          let ok = true
          for (let k = 10; k <= 60 && ok; k += 10) ok = depth(gx + dx * k, gz + dz * k) > 5
          if (ok) { bestDepth = d; deep = { x: gx, z: gz }; deepDir = [dx, dz]; break }
        }
      }
    }
    if (!deep) throw new Error('no deep water with a long view along the bed')
    const toGrove = { x: (grove.x - stand.x) / 9, z: (grove.z - stand.z) / 9 }
    const standWaterY = sea(stand.x, stand.z)
    const poses = {
      split: {
        eye: [stand.x, standWaterY, stand.z], look: [grove.x, standWaterY, grove.z],
        vehicle: [stand.x, bed(stand.x, stand.z) + 1, stand.z],
      },
      air: {
        eye: [stand.x, standWaterY + 5, stand.z], look: [grove.x + toGrove.x * 60, standWaterY + 1, grove.z + toGrove.z * 60],
        vehicle: [stand.x + toGrove.x * 7, standWaterY + 0.4, stand.z + toGrove.z * 7],
      },
      shallow: {
        eye: [stand.x, Math.min(bed(stand.x, stand.z) + 1.6, standWaterY - 2), stand.z], look: [grove.x, bed(grove.x, grove.z) + 2.5, grove.z],
        // The vehicle 4.5 m ahead and to one side, on the bed.
        vehicle: [stand.x + toGrove.x * 4.5 - toGrove.z * 2.2, bed(stand.x + toGrove.x * 4.5, stand.z + toGrove.z * 4.5) + 1.2, stand.z + toGrove.z * 4.5 + toGrove.x * 2.2],
      },
      across: {
        eye: [deep.x, bed(deep.x, deep.z) + 3.5, deep.z], look: [deep.x + deepDir[0] * 40, bed(deep.x + deepDir[0] * 40, deep.z + deepDir[1] * 40) + 1, deep.z + deepDir[1] * 40],
        vehicle: [deep.x + deepDir[0] * 6 - deepDir[1] * 2.5, bed(deep.x + deepDir[0] * 6, deep.z + deepDir[1] * 6) + 2, deep.z + deepDir[1] * 6 + deepDir[0] * 2.5],
      },
      // From the bed by the grove, up through the water at the surface: the window overhead.
      up: {
        eye: [stand.x, Math.min(bed(stand.x, stand.z) + 1.6, standWaterY - 2), stand.z], look: [stand.x + toGrove.x * 3.2, standWaterY, stand.z + toGrove.z * 3.2],
        vehicle: [stand.x + toGrove.x * 5 - toGrove.z * 2.5, standWaterY - 2.2, stand.z + toGrove.z * 5 + toGrove.x * 2.5],
      },
    }
    window.focusRig = { pose: 'air', poses }
    const hold = {
      update() {
        const p = window.focusRig.poses[window.focusRig.pose]
        s.game.camera.position.set(...p.eye)
        s.game.camera.lookAt(...p.look)
      },
      fixedUpdate() {
        const [x, y, z] = window.focusRig.poses[window.focusRig.pose].vehicle
        const body = s.player.body
        body.setTranslation({ x, y, z }, true)
        body.setLinvel({ x: 0, y: 0, z: 0 }, true); body.setAngvel({ x: 0, y: 0, z: 0 }, true)
        body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true)
      },
    }
    const index = s.game.systems.findIndex((system) => system.underwater)
    if (index < 0) throw new Error('no underwater system to place the camera ahead of')
    s.game.add(hold, s.game.systems[index])
    return { seaLevel, groveSea: sea(grove.x, grove.z), targetKind, floraMeshes: [...names], targetsInRange: inRange, kelpInRange: targetKind === 'kelp' ? inRange : 0, grove: { ...grove, plantsWithin14m: most, depth: depth(grove.x, grove.z) }, deep: { ...deep, depth: depth(deep.x, deep.z) } }
  })
}

const pose = (page, name) => page.evaluate((name) => { window.focusRig.pose = name }, name)
/**
 * Set the hour that puts the sun highest over where the camera is now. The world is curved and
 * the sun's height follows the place, so one hour is day at one pose and night at another.
 */
async function noon(page) {
  let best = { hour: 0, sunY: -2 }
  for (let hour = 0; hour < 24; hour += 1.5) {
    const sunY = await page.evaluate(async (hour) => {
      const s = window.mira
      s.params.set('sun.timeOfDay', hour)
      for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r))
      return s.game.scene.children.find((o) => 'sunDirection' in o && 'betaR' in o)?.sunDirection?.value?.y ?? -2
    }, hour)
    if (sunY > best.sunY) best = { hour, sunY }
  }
  await page.evaluate((hour) => window.mira.params.set('sun.timeOfDay', hour), best.hour)
  await page.waitForTimeout(3000)
  return best
}
const frames = (page, n) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) }, n)
const veilGone = (page) => page.waitForFunction(() => !window.mira.shell.qualityVeil && !window.mira.game.applyingQuality, null, { timeout: 180000 })
async function setLevel(page, level) {
  await page.evaluate((l) => window.mira.game.quality.setLevel(l), level)
  await page.waitForFunction((l) => window.mira.game.quality.governor.level === l, level, { timeout: 180000 })
  await veilGone(page)
}
async function setFocus(page, value) {
  await page.evaluate(([id, v]) => window.mira.params.set(id, v), [PARAM, value])
  await page.waitForTimeout(300)
  await veilGone(page)
}
/** What the chain is doing, to show a frame or a block had the pass in the state it claims. */
const chainState = (page) => page.evaluate((id) => {
  const s = window.mira, chain = s.game.postChain
  return {
    level: s.game.quality.governor.level, param: s.params.get(id)?.value, tier: chain?.tier,
    strength: chain?.u?.focus?.value ?? null, passInGraph: !!chain?.built?.focusTex, passRedrawn: !!chain?.built?.focusTex?.autoUpdate,
    underwater: s.game.systems.find((system) => system.underwater)?.underwater?.amount ?? null,
  }
}, PARAM)

// --- frames ---------------------------------------------------------------------------------
// Read the first pass's actual CoC weights. A dry source tap entering this
// texture could bleed into neighbouring water even when the final air mix is zero.
if (flag('--invariants')) for (const backend of backends) {
  const page = await enter(backend, { viewport: { width: 960, height: 640 } })
  try {
    await page.evaluate(() => window.mira.params.set('water.waveHeight', 0))
    await rig(page)
    await setLevel(page, 3)
    await setFocus(page, 1)
    const weights = () => page.evaluate(async () => {
      const { renderer, postChain } = window.mira.game
      const { renderTarget: target } = postChain.built.focusHorizontal
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height)
      let sum = 0, top = 0, bottom = 0
      for (let y = 0; y < target.height; y++) for (let x = 0; x < target.width; x++) {
        const raw = pixels[(y * target.width + x) * 4 + 3]
        // The target stores positive half floats; zero and ordering are identical
        // for their unsigned bit patterns. Only zero and relative sums are used.
        sum += raw
        if (y < target.height / 8) top += raw
        if (y > target.height * 7 / 8) bottom += raw
      }
      return { sum, top, bottom }
    })
    await pose(page, 'across')
    async function focalRange(near, far) {
      await page.evaluate(([n, f]) => {
        window.mira.params.set('post.underwaterFocusNear', n)
        window.mira.params.set('post.underwaterFocusFar', f)
      }, [near, far])
      await frames(page, 6)
      return (await weights()).sum
    }
    const long = await focalRange(40, 150), short = await focalRange(1, 10)
    assert.ok(short > long, 'Moving the focal range closer softens more of the underwater view')
    await pose(page, 'split')
    await frames(page, 6)
    const split = await weights()
    // Readback row order differs across renderers. Only the water side may
    // contain samples; a completely empty target would hide a missing effect.
    assert.equal(Math.min(split.top, split.bottom), 0, 'The dry side contributes zero blur weight')
    assert.ok(Math.max(split.top, split.bottom) > 0, 'The submerged side contains blur samples')
    await pose(page, 'air')
    await frames(page, 6)
    assert.deepEqual(await page.evaluate(() => {
      const graph = window.mira.game.postChain.built
      return [graph.focusHorizontal.autoUpdate, graph.focusTex.autoUpdate]
    }), [false, false])
    console.log('Underwater focus invariants passed', backend)
  } finally { await page.context().close() }
}

if (all || flag('--frames')) {
  const sizes = [{ name: 'desktop-1440x900', context: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
    { name: 'phone-390x844', context: PHONE }]
  for (const backend of backends) for (const size of sizes) {
    // WebGL 2 at desktop size only: it is there to show the two backends draw the same picture.
    if (backend === 'webgl' && size.name.startsWith('phone')) continue
    const page = await enter(backend, size.context)
    try {
      const found = await rig(page)
      await setLevel(page, 4)
      await page.evaluate(() => {
        const canvas = window.mira.game.canvas ?? document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (el !== canvas && !el.contains(canvas)) el.style.visibility = 'hidden'
      })
      for (const view of ['across', 'up', 'shallow']) {
        await pose(page, view)
        await frames(page, 10)
        const sun = await noon(page)
        for (const [label, value] of [['off', 0], ['on', 1]]) {
          await setFocus(page, value)
          await page.waitForTimeout(2500)
          const file = `${out}/${size.name}-${backend}-${view}-${label}.png`
          await page.screenshot({ path: file })
          report.frames.push({ file, backend, size: size.name, view, effect: label, sun, ...(await chainState(page)), found })
          console.error('frame', file)
        }
      }
    } finally { await page.context().close().catch(() => {}) }
  }
}

// --- cost -----------------------------------------------------------------------------------
/**
 * Draw `n` frames by hand, one an animation frame, timing each: total (callback start to the GPU's
 * completion, ms) and the GPU's own time (ms). With `repeat`, the murk focus's pass is drawn that
 * many more times in each frame, into its own target, so its cost can be read above the noise.
 */
const timedBlock = (page, n, repeat = 0) => page.evaluate(async ([n, repeat]) => {
  const { game } = window.mira, b = game.renderer.backend, device = b.device, gl = b.gl
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const pixel = new Uint8Array(4)
  const readCanvas = () => {
    const saved = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
    if (saved) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    try { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel) } finally { if (saved) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved) }
  }
  const drain = device ? () => device.queue.onSubmittedWorkDone() : readCanvas
  const timer = device ? device.features.has('timestamp-query') : !!b.disjoint
  const pool = timer && device ? device.createQuerySet({ type: 'timestamp', count: 512 }) : null
  const resolved = pool && device.createBuffer({ size: 4096, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
  const read = pool && device.createBuffer({ size: 4096, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const original = game.frame, tracking = b.trackTimestamp, init = b.initTimestampQuery
  let slots = 0
  const stamp = (_type, _uid, descriptor) => {
    if (slots >= pool.count) throw Error('too many passes for one timestamp sample')
    descriptor.timestampWrites = { querySet: pool, beginningOfPassWriteIndex: slots++, endOfPassWriteIndex: slots++ }
  }
  const total = [], gpu = []
  let passes = 0, extraDraws = 0
  const focusNode = game.postChain?.built?.focusTex ?? null
  const drawFocus = focusNode?.updateBefore
  if (repeat && focusNode && typeof drawFocus === 'function') focusNode.updateBefore = function (...args) {
    const result = drawFocus.apply(this, args)
    if (this.autoUpdate) for (let i = 0; i < repeat; i++) {
      game.postChain.built.focusHorizontal?.updateBefore(...args)
      drawFocus.apply(this, args)
      extraDraws++
    }
    return result
  }
  game.frame = () => {}
  try {
    await drain()
    for (let i = 0; i < n; i++) {
      await frame()
      b.trackTimestamp = false
      slots = 0
      if (pool) b.initTimestampQuery = stamp
      const query = timer && !device ? gl.createQuery() : null
      if (query) gl.beginQuery(b.disjoint.TIME_ELAPSED_EXT, query)
      const previous = game.lastDraw
      const start = performance.now()
      original.call(game)
      if (query) gl.endQuery(b.disjoint.TIME_ELAPSED_EXT)
      if (previous === game.lastDraw || document.hidden || game.holdDraws || game.applyingQuality) throw Error('the sampled callback did not draw an ordinary play frame')
      await drain()
      total.push(performance.now() - start)
      if (pool && slots) {
        passes = slots / 2
        const encoder = device.createCommandEncoder()
        encoder.resolveQuerySet(pool, 0, slots, resolved, 0)
        encoder.copyBufferToBuffer(resolved, 0, read, 0, slots * 8)
        device.queue.submit([encoder.finish()])
        await read.mapAsync(GPUMapMode.READ, 0, slots * 8)
        const stamps = new BigUint64Array(read.getMappedRange(0, slots * 8))
        let first = stamps[0], last = stamps[1]
        for (let j = 2; j < slots; j += 2) { if (stamps[j] < first) first = stamps[j]; if (stamps[j + 1] > last) last = stamps[j + 1] }
        if (first > 0n && last > first) gpu.push(Number(last - first) / 1e6)
        read.unmap()
      } else if (query) {
        await frame()
        if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) && !gl.getParameter(b.disjoint.GPU_DISJOINT_EXT)) { const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6; if (ms > 0) gpu.push(ms) }
        gl.deleteQuery(query)
      }
    }
  } finally {
    game.frame = original; b.trackTimestamp = tracking; b.initTimestampQuery = init
    if (repeat && focusNode) delete focusNode.updateBefore
    pool?.destroy(); resolved?.destroy(); read?.destroy()
  }
  return { total, gpu, passes, extraDrawsPerFrame: extraDraws / n, timer: device ? (timer ? 'webgpu timestamp-query, span of the frame\'s passes' : 'none') : (timer ? 'EXT_disjoint_timer_query_webgl2, whole frame' : 'none') }
}, [n, repeat])
const median = (values) => { if (!values.length) return null; const o = values.toSorted((x, y) => x - y); return o[Math.floor(o.length / 2)] }
const round = (v) => (v === null || v === undefined ? null : Number(v.toFixed(3)))
/** Extra draws of the pass in each frame of the amplified arm. */
const REPEAT = 40

if (all || flag('--cost')) {
  for (const backend of backends) {
    const page = await enter(backend, { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    try {
      await rig(page)
      // As tools/quality-frame-cost.mjs: measure settled presets, without the veil's preparation
      // of other variants running into a block.
      await page.evaluate(() => { window.mira.game.quality.manualChange = (_level, apply) => apply() })
      for (const level of levels) {
        await setLevel(page, level)
        // Each scene: [name, pose, arm A, arm B], an arm being [strength, extra draws of the pass].
        const scenes = [
          ['under water: the pass drawn 41 times against once', 'across', [1, REPEAT], [1, 0]],
          ['under water: the pass drawn against idle', 'across', [1, 0], [IDLE, 0]],
          ['in air: the graph with the pass against the graph without', 'air', [1, 0], [0, 0]],
        ]
        for (const [scene, view, armA, armB] of scenes) {
          await pose(page, view)
          await frames(page, 10)
          const sun = await noon(page)
          const a = { total: [], gpu: [] }, b = { total: [], gpu: [] }, pairs = []
          let stateA = null, stateB = null, passesA = 0, passesB = 0, timer = null, extra = 0
          for (let turn = 0; turn < 6; turn++) {
            // ABBA within a level, so a drifting machine load lands on both arms.
            const order = turn % 2 === 0 ? [[armA, a], [armB, b]] : [[armB, b], [armA, a]]
            const medians = new Map()
            for (const [[strength, repeat], sink] of order) {
              await setFocus(page, strength)
              await frames(page, 30)
              const block = await timedBlock(page, 30, repeat)
              sink.total.push(...block.total); sink.gpu.push(...block.gpu)
              timer = block.timer
              medians.set(sink, { gpu: median(block.gpu), total: median(block.total) })
              if (sink === a) { stateA = await chainState(page); passesA = block.passes; extra = block.extraDrawsPerFrame } else { stateB = await chainState(page); passesB = block.passes }
            }
            const ma = medians.get(a), mb = medians.get(b)
            pairs.push({ gpu: ma.gpu !== null && mb.gpu !== null ? round(ma.gpu - mb.gpu) : null, total: round(ma.total - mb.total) })
          }
          const gpuDelta = a.gpu.length && b.gpu.length ? median(a.gpu) - median(b.gpu) : null, totalDelta = median(a.total) - median(b.total)
          const row = {
            backend, level, levelName: await page.evaluate(() => window.mira.game.quality.getQualityState().name), scene, timer,
            gpuWith: round(median(a.gpu)), gpuWithout: round(median(b.gpu)), totalWith: round(median(a.total)), totalWithout: round(median(b.total)),
            gpuDelta: round(gpuDelta), totalDelta: round(totalDelta),
            // The amplified scene: one draw of the pass is the difference over the extra draws.
            extraDrawsPerFrame: extra, gpuPerDraw: extra && gpuDelta !== null ? round(gpuDelta / extra) : null, totalPerDraw: extra ? round(totalDelta / extra) : null,
            pairDeltas: pairs, framesPerArm: a.total.length, gpuSamplesPerArm: [a.gpu.length, b.gpu.length], passesWith: passesA, passesWithout: passesB,
            stateWith: stateA, stateWithout: stateB, sun, load: loadavg()[0],
          }
          report.cost.push(row)
          console.error('cost', backend, row.levelName, '|', scene, '| gpu', row.gpuWith, row.gpuWithout, 'delta', row.gpuDelta, 'per draw', row.gpuPerDraw, '| total delta', row.totalDelta, 'per draw', row.totalPerDraw, '| extra', extra, 'passes', passesA, passesB, 'drawn', stateA.passRedrawn, stateB.passRedrawn)
        }
        await setFocus(page, 0)
      }
    } finally { await page.context().close().catch(() => {}) }
  }
}

// --- builds on a dive -----------------------------------------------------------------------
if (all || flag('--builds')) {
  const base = { level: 4, auto: false, pinned: true, overrides: {} }
  const arms = [
    { name: 'off', saved: base, after: null },
    { name: 'on, switched on through the settings veil', saved: base, after: 1 },
    { name: 'on from a saved setting at entry', saved: { ...base, overrides: { [PARAM]: 1 } }, after: null },
  ]
  for (const backend of backends) for (const arm of arms) {
    const page = await enter(backend, { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 }, arm.saved)
    try {
      await rig(page)
      await veilGone(page)
      const sun = await noon(page)
      if (arm.after !== null) await setFocus(page, arm.after)
      await page.waitForTimeout(8000)
      await veilGone(page)
      const before = await chainState(page)
      await page.evaluate(() => {
        const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
        const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
        window.focusBuilt = []
        window.focusPhase = 'air'
        const record = (what) => window.focusBuilt.push({ phase: window.focusPhase, what })
        b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { record('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
        b.createRenderPipeline = function (ro, ...args) { record('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
      })
      await page.waitForTimeout(3000)
      const states = {}
      for (const view of ['shallow', 'up', 'air', 'shallow']) {
        await page.evaluate((v) => { window.focusPhase = `dive to ${v}`; window.focusRig.pose = v }, view)
        await page.waitForTimeout(4000)
        states[view] = await chainState(page)
      }
      const built = await page.evaluate(() => window.focusBuilt)
      const byPhase = {}
      for (const b of built) (byPhase[b.phase] ??= []).push(b.what)
      const row = { backend, arm: arm.name, level: before.level, builtAfterSettling: built.length, byPhase, before, states, sun }
      report.builds.push(row)
      console.error('builds', backend, arm.name, built.length, JSON.stringify(Object.fromEntries(Object.entries(byPhase).map(([k, v]) => [k, v.length]))), 'pass in graph', states.shallow.passInGraph, 'strength', states.shallow.strength)
    } finally { await page.context().close().catch(() => {}) }
  }
}

report.loadAtEnd = loadavg()
await browser.close()
await app.close()
await writeFile(`${out}/report${flag('--frames') ? '-frames' : flag('--cost') ? '-cost' : flag('--builds') ? '-builds' : ''}.json`, JSON.stringify(report, null, 1))
console.log(JSON.stringify({ planet, seed, errors: report.errors, frames: report.frames.length, cost: report.cost.length, builds: report.builds.length }))
process.exit(report.errors.length ? 1 : 0)
}
