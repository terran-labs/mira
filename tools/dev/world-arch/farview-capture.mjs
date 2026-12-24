/**
 * World arch (#993): frames of the far view from its bench page, at desktop and phone size.
 *
 *   node tools/dev/world-arch/farview-capture.mjs <out-dir> [--only name1,name2]
 *
 * With $NEXUS_URL set it uses that server and starts none; with $NEXUS_OUT set it writes there.
 *
 * Starts the dev server, records its process id, takes the frames, and stops that process.
 * Three takes carry a magenta post in the far world, 8 m left of the far arch's axis: the run
 * fails unless it shows left of the opening's centre and standing on its base, at every tier.
 *
 * Then the comparison, at desktop size: for each destination the game's own frame of that world,
 * from the eye the far view is seen from at the same hour, beside the far view over the whole
 * screen at each tier. `results.json` holds, for every one, the mean colour of three bands of the
 * frame (high sky, low sky, ground) and the exposure in use. `--no-compare` leaves this out.
 *
 * Writes <out-dir>/<name>-<size>.png and <out-dir>/results.json (timings, counters and page errors
 * for each frame). Every wait has a limit. A page that reports an uncaught error before it settles
 * fails at once with that error's text, and three takes in a row that fail alike end the run.
 */
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// On Nexus the capture runner starts the dev server and names the output folder.
const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'farview-frames')
const onlyAt = process.argv.indexOf('--only')
const only = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : null
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

const A = 'near=alpine&nearSeed=4', D = 'near=desert&nearSeed=7'
const SHOTS = [
  // The two pairs asked for, painted and live.
  { name: 'alpine-into-desert-painted', query: `${A}&far=desert&farSeed=7&tier=0` },
  { name: 'alpine-into-desert-live', query: `${A}&far=desert&farSeed=7&tier=2` },
  { name: 'desert-into-tropic-painted', query: `${D}&far=archipelago&farSeed=3&tier=0` },
  { name: 'desert-into-tropic-live', query: `${D}&far=archipelago&farSeed=3&tier=2` },
  { name: 'alpine-into-moon-painted', query: `${A}&far=moon&farSeed=5&tier=0` },
  { name: 'alpine-into-moon-live', query: `${A}&far=moon&farSeed=5&tier=2` },
  // Desktop only from here: the other tier, the other worlds, and the states in between.
  { name: 'alpine-into-desert-lowrate', query: `${A}&far=desert&farSeed=7&tier=1`, desktop: true },
  { name: 'alpine-into-fire-live', query: `${A}&far=volcanic&farSeed=2&tier=2`, desktop: true },
  { name: 'alpine-into-glacial-live', query: `${A}&far=ice&farSeed=2&tier=2`, desktop: true },
  { name: 'alpine-into-mire-live', query: `${A}&far=swamp&farSeed=2&tier=2`, desktop: true },
  { name: 'desert-into-alpine-live', query: `${D}&far=alpine&farSeed=4&tier=2`, desktop: true },
  { name: 'close-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=11&side=2`, desktop: true },
  { name: 'close-painted', query: `${A}&far=desert&farSeed=7&tier=0&dist=11&side=2`, desktop: true },
  { name: 'oblique-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=24&side=17`, desktop: true },
  { name: 'oblique-painted', query: `${A}&far=desert&farSeed=7&tier=0&dist=24&side=17`, desktop: true },
  { name: 'before-ground-live', query: `${A}&far=desert&farSeed=7&tier=2&hold=1`, desktop: true, hold: true },
  { name: 'before-ground-painted', query: `${A}&far=desert&farSeed=7&tier=0&hold=1`, desktop: true, hold: true },
  { name: 'fill-half-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=9&side=0&fill=0.5&held=1`, desktop: true },
  { name: 'fill-full-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=9&side=0&fill=1&held=1`, desktop: true },
  { name: 'fill-full-lowrate', query: `${A}&far=desert&farSeed=7&tier=1&dist=9&side=0&fill=1&held=1`, desktop: true },
  { name: 'fill-full-painted', query: `${A}&far=desert&farSeed=7&tier=0&dist=9&side=0&fill=1&held=1`, desktop: true },
  { name: 'dissolve-half-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=9&side=0&fill=1&dissolve=0.5&held=1`, desktop: true },
  { name: 'bench-site-live', query: `${A}&far=desert&farSeed=7&tier=2&farSite=bench`, desktop: true },
  { name: 'after-change-live', query: `${A}&far=desert&farSeed=7&tier=2&change=archipelago:3`, desktop: true },
  { name: 'sliced-live', query: `${A}&far=desert&farSeed=7&tier=2&noworker=1`, desktop: true },
  // The post: left of centre and upright, or the picture is mirrored or upturned.
  { name: 'marker-painted', query: `${A}&far=desert&farSeed=7&tier=0&dist=11&side=0&marker=1`, desktop: true, marker: true },
  { name: 'marker-lowrate', query: `${A}&far=desert&farSeed=7&tier=1&dist=11&side=0&marker=1`, desktop: true, marker: true },
  { name: 'marker-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=11&side=0&marker=1`, desktop: true, marker: true },
].filter(s => !only || only.includes(s.name))
// The comparison: every destination, seen from just inside the opening with the far view over the whole screen.
const compare = !process.argv.includes('--no-compare')
const WORLDS = [['volcanic', 2], ['desert', 7], ['alpine', 4], ['archipelago', 3], ['ice', 2], ['moon', 5], ['swamp', 2]]
  .filter(([recipe]) => !only || only.includes(`compare-${recipe}`))
const TIERS = [[0, 'painted'], [1, 'lowrate'], [2, 'live']]
const BANDS = { highSky: [0.04, 0.2], lowSky: [0.28, 0.42], ground: [0.7, 0.94] }

/**
 * Read a saved frame's pixels in a blank page. `what` 'bands': the mean sRGB colour (0 to 255) of
 * each band of BANDS. `what` 'marker': where the magenta post is, as shares of the frame, and its
 * width at its top and bottom quarter.
 */
async function readFrame(ctx, file, what) {
  const page = await ctx.newPage()
  try {
    const data = 'data:image/png;base64,' + (await readFile(file)).toString('base64')
    return await page.evaluate(async ({ data, what, bands }) => {
      const img = new Image()
      img.src = data
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width; c.height = img.height
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      const px = g.getImageData(0, 0, c.width, c.height).data
      if (what === 'bands') {
        const out = {}
        for (const [name, [from, to]] of Object.entries(bands)) {
          const sum = [0, 0, 0]
          let n = 0
          for (let y = Math.floor(from * c.height); y < Math.floor(to * c.height); y++) for (let x = 0; x < c.width; x += 2) { const o = (y * c.width + x) * 4; sum[0] += px[o]; sum[1] += px[o + 1]; sum[2] += px[o + 2]; n++ }
          out[name] = sum.map(v => Math.round(v / n))
        }
        return out
      }
      let n = 0, sx = 0, sy = 0, top = c.height, bottom = 0
      const rows = new Uint32Array(c.height)
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const o = (y * c.width + x) * 4
        if (px[o] > 150 && px[o + 2] > 150 && px[o + 1] < 110 && px[o] - px[o + 1] > 80) { n++; sx += x; sy += y; rows[y]++; if (y < top) top = y; if (y > bottom) bottom = y }
      }
      return { pixels: n, x: n ? sx / n / c.width : -1, y: n ? sy / n / c.height : -1, top: top / c.height, bottom: bottom / c.height }
    }, { data, what, bands: BANDS })
  } finally { await page.close() }
}

const SIZES = [{ label: 'desktop', width: 1280, height: 800 }, { label: 'phone', width: 390, height: 844 }]
// A phone-sized window is not a phone page: the game calls a page a phone by its user agent (src/core/device.ts).
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let serverLog = ''
server?.stdout.on('data', d => { serverLog += d })
server?.stderr.on('data', d => { serverLog += d })
const results = { port, serverPid, frames: [], comparison: [], failures: [] }
/** Ends the run when three takes in a row fail alike: a page that cannot load fails every take the same way. */
let alike = { text: '', count: 0 }
function failedTake(name, error, messages = []) {
  const text = String(error).split('\n')[0]
  console.log(`FAILED ${name}: ${text}`)
  for (const m of [...new Set(messages)].slice(0, 5)) console.log(`PAGE ${name}: ${String(m).slice(0, 400)}`)
  alike = alike.text === text ? { text, count: alike.count + 1 } : { text, count: 1 }
  if (alike.count >= 3) throw new Error(`three takes in a row failed the same way: ${text}`)
}
/** Wait for the bench, but no longer than its first uncaught error: a module that will not load never settles. */
async function ready(page, body, limit, errors) {
  const broken = new Promise((_, reject) => page.once('pageerror', e => reject(new Error(`page error: ${e.message}`))))
  broken.catch(() => {})
  const early = errors.find(m => m.startsWith('pageerror: '))
  if (early) throw new Error(`page error: ${early.slice(11)}`)
  await Promise.race([page.waitForFunction(body, null, { timeout: limit }), broken])
}
let browser
try {
  const base = `${nexusUrl ? nexusUrl.replace(/\/$/, '') : `http://127.0.0.1:${port}`}/src/world/arch/farViewHarness.html`
  const deadline = Date.now() + 60000
  for (;;) {
    try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('dev server did not start in 60 s:\n' + serverLog)
    await new Promise(r => setTimeout(r, 400))
  }
  // Chrome: over CDP at $NEXUS_CDP if set, else the binary at $NEXUS_CHROME or $CHROME_PATH, else the installed Chrome.
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  for (const size of SIZES) {
    const phone = size.label === 'phone'
    const ctx = await browser.newContext(phone ? { viewport: { width: size.width, height: size.height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: PHONE_AGENT } : { viewport: size })
    for (const shot of SHOTS) {
      // On a phone the tier is the level's own (High here), never forced: only the painted takes are phone takes.
      if (phone && (shot.desktop || !shot.query.includes('tier=0'))) continue
      const query = phone ? shot.query.replace('&tier=0', '&level=3') : shot.query
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`) })
      const file = path.join(out, `${shot.name}-${size.label}.png`)
      const row = { name: shot.name, size: size.label, file, ok: false }
      try {
        await page.goto(`${base}?${query}`, { timeout: 60000 })
        if (shot.hold) { await ready(page, () => window.farViewBench?.stats?.paints + window.farViewBench?.stats?.renders > 0, 60000, errors); await page.waitForTimeout(2500) }
        else await ready(page, () => window.farViewBench?.settled === true, 90000, errors)
        if (phone) {
          const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
          const bench = await page.evaluate(() => ({ profile: window.farViewBench.profile, tier: window.farViewBench.tier }))
          if (profile !== 'mobile' || bench.profile !== 'mobile' || bench.tier !== 0) throw new Error(`not a phone page: profile ${profile}, bench ${JSON.stringify(bench)}`)
          console.log(`PHONE ${shot.name}: quality profile ${profile}, tier ${bench.tier} from the level's own row`)
        }
        await page.screenshot({ path: file })
        Object.assign(row, await page.evaluate(() => window.farViewBench), { ok: true })
        if (shot.marker) {
          // The post stands 8 m left of the axis, 30 m out, its base on the far arch's ground line: left of
          // the frame's centre (the eye is on the axis), and below the opening's middle.
          const post = row.marker = await readFrame(ctx, file, 'marker')
          if (post.pixels < 40) throw new Error(`marker not seen (${post.pixels} magenta pixels)`)
          if (post.x >= 0.5) throw new Error(`picture mirrored: marker at ${post.x.toFixed(3)} of the width, expected left of 0.5`)
          if (post.y <= 0.5) throw new Error(`picture upturned: marker at ${post.y.toFixed(3)} of the height, expected below 0.5`)
        }
      } catch (e) {
        row.error = String(e)
        try { Object.assign(row, { bench: await page.evaluate(() => window.farViewBench) }) } catch { /* page gone */ }
        try { await page.screenshot({ path: file.replace('.png', '-FAILED.png') }) } catch { /* nothing to show */ }
        results.failures.push(`${shot.name} ${size.label}: ${row.error}`)
      }
      row.pageErrors = errors.slice(0, 20)
      results.frames.push(row)
      await page.close()
      if (row.ok) {
        alike = { text: '', count: 0 }
        console.log(`FRAME ${shot.name} ${size.label}`)
        for (const m of [...new Set(errors)].slice(0, 5)) console.log(`PAGE ${shot.name} ${size.label}: ${String(m).slice(0, 400)}`)
      } else failedTake(`${shot.name} ${size.label}`, row.error, errors)
    }
    await ctx.close()
  }
  if (compare) await comparison(base)
} catch (e) {
  results.failures.push(String(e))
  console.log('FAILED capture: ' + e)
} finally {
  await browser?.close().catch(() => {})
  // Stop the one process this script started, by its recorded id.
  if (serverPid) try { process.kill(serverPid) } catch { /* already gone */ }
  await writeFile(path.join(out, 'results.json'), JSON.stringify(results, null, 2))
}
process.exit(results.failures.length ? 1 : 0)

/** Sum of the channel differences of two band colours: how unlike two parts of a frame are. */
const unlike = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])

/** A comparison frame must have ground in its lower part: a frame of sky alone compares nothing. */
function hasGround(bands, what) {
  if (unlike(bands.ground, bands.highSky) < 36) throw new Error(`${what}: the lower part of the frame is the colour of its sky (${bands.ground} against ${bands.highSky}); the eye is not looking at ground`)
}

/**
 * For each destination: the far view's eye (1.6 m above the far sill, level, facing out along the
 * far arch's heading), the game's own frame of that world from that eye, the game's sun and
 * exposure there, then the far view over the whole screen at each tier under that same sun.
 */
async function comparison(base) {
  const origin = new URL(base).origin
  const ctx = await browser.newContext({ viewport: SIZES[0] })
  for (const [recipe, seed] of WORLDS) {
    const near = recipe === 'alpine' ? 'near=desert&nearSeed=7' : 'near=alpine&nearSeed=4'
    const pose = `${near}&far=${recipe}&farSeed=${seed}&dist=0.3&side=0&sill=1.6&fill=1`
    const row = { recipe, seed, tiers: {}, game: null }
    let eye = null, sun = null
    // The eye, from the bench: where the far view looks out from.
    {
      const page = await ctx.newPage()
      try {
        await page.goto(`${base}?${pose}&tier=0`, { timeout: 60000 })
        await page.waitForFunction(() => window.farViewBench?.settled === true, null, { timeout: 90000 })
        const bench = await page.evaluate(() => window.farViewBench)
        eye = { eye: bench.farEye, look: bench.farLook, hour: bench.farHour, fov: bench.fov }
        row.eye = eye
        row.horizon = bench.horizon
      } catch (e) { results.failures.push(`compare-${recipe}-eye: ${e}`); console.log(`FAILED compare-${recipe}-eye`) }
      await page.close()
    }
    // The game itself, in that world, its camera at that eye.
    if (eye) {
      const page = await ctx.newPage()
      const file = path.join(out, `compare-${recipe}-game.png`)
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      try {
        await page.goto(`${origin}/?autoplay=1&vehicle=buggy&planet=${recipe}&seed=${seed}&room=fv${recipe}${Date.now().toString(36)}&daydream=0`, { timeout: 60000 })
        await page.waitForFunction(() => window.mira?.game.tick > 30 && window.mira.shell.playing, null, { timeout: 240000 })
        const placed = await page.evaluate(({ eye, look, fov }) => {
          const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
          // The far view's ground is a coarse copy: where the true ground stands higher, the camera rides 1.6 m over it.
          const ground = t.heightAt(eye[0], eye[2])
          const y = Math.max(eye[1], ground + 1.6)
          // The vehicle waits behind the camera, out of the frame.
          const bx = eye[0] - look[0] * 40, bz = eye[2] - look[2] * 40
          s.player.teleport({ x: bx, y: t.heightAt(bx, bz) + 3, z: bz }, 0)
          s.camera.setCinematicPose(new V(eye[0], y, eye[2]), new V(eye[0] + look[0] * 100, y + look[1] * 100, eye[2] + look[2] * 100), fov)
          // Only the game's own picture: no interface in the frame.
          const style = document.createElement('style')
          style.textContent = '*:not(html):not(body):not(canvas) { visibility: hidden !important } canvas { visibility: visible !important }'
          document.head.append(style)
          return { ground, y, lifted: y - eye[1], relief: s.params.get('terrain.alpineRelief')?.value ?? null, revision: s.params.get('terrain.alpineRevision')?.value ?? null }
        }, eye)
        await page.waitForFunction(() => { const s = window.mira, c = s.camera.cinematic, cam = s.game.camera; return !c || (Math.hypot(cam.position.x - c.position.x, cam.position.z - c.position.z) < 0.05 && c.look.distanceTo(c.target) < 0.1) }, null, { timeout: 60000, polling: 250 }).catch(() => {})
        // The ground's detail arrives round the new place, and the eye's adaptation settles.
        await page.waitForTimeout(8000)
        const state = await page.evaluate(() => {
          const s = window.mira
          let d = null
          s.game.scene.traverse((o) => { if (!d && o.isDirectionalLight) { o.updateMatrixWorld(); o.target.updateMatrixWorld(); d = o.getWorldPosition(o.position.clone()).sub(o.target.getWorldPosition(o.position.clone())).normalize() } })
          const cam = s.game.camera, f = cam.getWorldDirection(cam.position.clone())
          const pick = id => s.params.get(id)?.value ?? null
          return {
            exposure: s.game.renderer.toneMappingExposure, light: d ? [d.x, d.y, d.z] : null, camera: [cam.position.x, cam.position.y, cam.position.z], forward: [f.x, f.y, f.z],
            settings: Object.fromEntries(['sun.timeOfDay', 'sun.tilt', 'sun.azimuth', 'sun.intensity', 'sun.ambient', 'sky.exposure', 'sky.autoExposure', 'sky.turbidity', 'sky.rayleigh', 'sky.mieCoefficient', 'sky.planetaryAtmo', 'sky.atmoHeight', 'sky.atmoDensity', 'world.atmosphere', 'weather.fogDensity', 'weather.hazeDensity', 'weather.cloudCoverage', 'terrain.planetSize'].map(id => [id, pick(id)])),
          }
        })
        if (Math.abs(state.forward[1]) > 0.08) throw new Error(`the game camera is not level: forward ${state.forward.map(v => v.toFixed(3))}`)
        await page.screenshot({ path: file })
        const bands = await readFrame(ctx, file, 'bands')
        row.game = { file, exposure: state.exposure, placed, state, bands, errors: errors.slice(0, 10) }
        // By day the scene's directional light is the sun. (At night it is the moon or the starlight key: then the far view keeps its hour.)
        if (state.light && state.light[1] > 0.02) sun = state.light
        hasGround(bands, `compare-${recipe}-game`)
        console.log(`FRAME compare-${recipe}-game`)
      } catch (e) {
        row.game = { ...(row.game ?? {}), error: String(e), errors: errors.slice(0, 10) }
        try { await page.screenshot({ path: file.replace('.png', '-FAILED.png') }) } catch { /* nothing to show */ }
        results.failures.push(`compare-${recipe}-game: ${e}`)
        console.log(`FAILED compare-${recipe}-game`)
      }
      await page.close()
    }
    for (const [tier, label] of TIERS) {
      const page = await ctx.newPage()
      const file = path.join(out, `compare-${recipe}-${label}.png`)
      try {
        await page.goto(`${base}?${pose}&tier=${tier}${sun ? `&sun=${sun.map(v => v.toFixed(5)).join(',')}` : ''}`, { timeout: 60000 })
        await page.waitForFunction(() => window.farViewBench?.settled === true, null, { timeout: 90000 })
        await page.screenshot({ path: file })
        const bench = await page.evaluate(() => window.farViewBench)
        const bands = await readFrame(ctx, file, 'bands')
        row.tiers[label] = { file, exposure: bench.farExposure, bands, sunFromGame: !!sun, errors: bench.errors }
        hasGround(bands, `compare-${recipe}-${label}`)
        console.log(`FRAME compare-${recipe}-${label}`)
      } catch (e) {
        row.tiers[label] = { ...(row.tiers[label] ?? {}), error: String(e) }
        results.failures.push(`compare-${recipe}-${label}: ${e}`)
        console.log(`FAILED compare-${recipe}-${label}`)
      }
      await page.close()
    }
    // Lines a reader can take in: exposure and band colours, the game's beside each tier's, and the horizon's numbers.
    const show = v => (v?.bands ? `exposure ${Number(v.exposure).toFixed(3)} high sky ${v.bands.highSky} low sky ${v.bands.lowSky} ground ${v.bands.ground}` : 'no frame')
    console.log(`COMPARE ${recipe} game: ${show(row.game)}${sun ? ` sun ${sun.map(v => v.toFixed(2))}` : ' sun not read'}${row.game?.placed ? ` camera lifted ${row.game.placed.lifted.toFixed(1)} m` : ''}`)
    for (const [, label] of TIERS) console.log(`COMPARE ${recipe} ${label}: ${show(row.tiers[label])}`)
    const hz = row.horizon
    if (hz) console.log(`HORIZON ${recipe}: level line at row ${hz.levelRow.toFixed(3)} of the frame for both worlds; near eye ${hz.nearEyeAboveSill.toFixed(2)} m above its sill, far eye ${Number(hz.farEyeAboveSill).toFixed(2)} m above its sill, ${Number.isFinite(hz.farEyeAboveSea) ? `${hz.farEyeAboveSea.toFixed(1)} m above its sea; planet radius ${Number(hz.farRadius).toFixed(0)} m: the game puts that sea's edge ${hz.gameSeaDipDegrees.toFixed(2)} degrees under level, the far view draws it ${hz.drawnSeaDipDegrees.toFixed(2)} under, residual ${(hz.gameSeaDipDegrees - hz.drawnSeaDipDegrees).toFixed(2)}` : `no sea, planet radius ${Number(hz.farRadius).toFixed(0)} m`}`)
    results.comparison.push(row)
  }
  await ctx.close()
}
