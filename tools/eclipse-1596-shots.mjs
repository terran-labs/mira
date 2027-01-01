/**
 * Matched WebGPU captures for issue #1596 (Planetary Solar Eclipse on Glacial Sea).
 *
 * Usage (via Nexus capture queue):
 *   node tools/eclipse-1596-shots.mjs "$NEXUS_OUT" --url="$NEXUS_URL" [--mode=all|midday] [--tag=after|before]
 *
 * Captures Glacial Sea (seed 526290, ?meet=yeti) looking across the Yeti camp & frozen sea
 * toward the Sun across Desktop High (1440x900, gfx=3) and emulated Phone Medium (390x844, gfx=2):
 *   - midday:       normal midday baseline (sky.eclipsePreview = 0, regression proof)
 *   - partial50:    ~50% geometric partial occultation
 *   - totality:     100% full totality (twilight zenith, stars, Glacial aurora, pearly corona, warm 360° horizon)
 *   - diamond-ring: ~97% egress diamond-ring emergence
 *
 * Also records WebGPU shader/pipeline build deltas across eclipse state transitions (must be 0).
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira1596', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const mode = flag('mode', 'all')
const tag = flag('tag', mode === 'midday' ? 'before' : 'after')
const baseUrl = flag('url', process.env.NEXUS_URL || '')
const sizes = flag('sizes', 'desktop,phone').split(',').filter(Boolean)

if (!baseUrl) {
  console.error('eclipse-1596-shots: --url or NEXUS_URL is required')
  process.exit(2)
}

const VIEW = {
  desktop: { width: 1440, height: 900, dpr: 1, mobile: false, gfx: 3 },
  phone: { width: 390, height: 844, dpr: 2, mobile: true, gfx: 2 },
}

const SHOTS = mode === 'midday'
  ? [{ name: 'midday', target: 0, egress: false, label: 'Midday baseline' }]
  : [
      { name: 'midday', target: 0, egress: false, label: 'Midday baseline' },
      { name: 'totality', target: 1, egress: false, label: 'Full totality (100%)' },
      { name: 'partial50', target: 0.5, egress: false, label: 'Partial eclipse (~50%)' },
      { name: 'diamond-ring', target: 0.97, egress: true, label: 'Diamond-ring emergence (~97%)' },
    ]

const SUN_R = Math.acos(0.9999566769464484)
function circleOverlap(d, r1, r2) {
  if (d >= r1 + r2) return 0
  if (d <= r2 - r1) return 1
  if (d <= r1 - r2) return (r2 * r2) / (r1 * r1)
  const r1Sq = r1 * r1, r2Sq = r2 * r2, dSq = d * d
  const c1 = Math.min(1, Math.max(-1, (dSq + r1Sq - r2Sq) / (2 * d * r1)))
  const c2 = Math.min(1, Math.max(-1, (dSq + r2Sq - r1Sq) / (2 * d * r2)))
  const lens = Math.max(0, (-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2))
  return Math.min(1, Math.max(0, (r1Sq * Math.acos(c1) + r2Sq * Math.acos(c2) - 0.5 * Math.sqrt(lens)) / (Math.PI * r1Sq)))
}
function previewPhaseFor(target, rBody, egress) {
  if (target <= 0) return 0
  if (target >= 1) return 0.5
  const rb = Math.max(rBody || 0, SUN_R * 1.18)
  const span = (SUN_R + rb) * 1.25
  let lo = Math.max(0, rb - SUN_R), hi = SUN_R + rb
  for (let k = 0; k < 48; k++) {
    const mid = (lo + hi) * 0.5
    if (circleOverlap(mid, SUN_R, rb) > target) lo = mid
    else hi = mid
  }
  const half = Math.min(0.499, (((lo + hi) * 0.5) / span) * 0.5)
  return egress ? 0.5 + half : 0.5 - half
}

await mkdir(out, { recursive: true })

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

const frames = (page, n) =>
  page.evaluate(
    count => new Promise(done => {
      let left = count
      const step = () => (--left <= 0 ? done() : requestAnimationFrame(step))
      requestAnimationFrame(step)
    }),
    n,
  )

const installHelpers = () => {
  const s = window.mira
  const V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) {
      if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    }
  }
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device
    const gl = device ? null : s.game.renderer.backend?.gl
    if (window.gpuBuilt) return
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!(device || gl) }
    const wrap = (target, fn, key) => {
      const original = target[fn].bind(target)
      target[fn] = (...args) => {
        window.gpuBuilt[key]++
        return original(...args)
      }
    }
    if (gl) {
      wrap(gl, 'createShader', 'modules')
      wrap(gl, 'createProgram', 'pipelines')
    } else if (device) {
      wrap(device, 'createShaderModule', 'modules')
      wrap(device, 'createRenderPipeline', 'pipelines')
      wrap(device, 'createRenderPipelineAsync', 'pipelines')
    }
  }
  window.sunNow = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    const d = sky.sunDirection.value
    return [d.x, d.y, d.z]
  }
  window.frameEclipseAtYeti = (fov = 62) => {
    const t = s.terrain
    const [sx, sy, sz] = window.sunNow()
    const horiz = Math.hypot(sx, sz) || 1
    const bx = sx / horiz, bz = sz / horiz
    // Release any ?meet=yeti link hold so the cinematic pose owns the camera cleanly.
    s.camera.releaseArm?.()
    // Anchor at the vehicle / Yeti camp arrival point (?meet=yeti starts right beside the hearth).
    const anchor = s.vehicle?.position ?? s.game.camera.position
    const focus = window.__eclipseAnchor ?? (window.__eclipseAnchor = { x: anchor.x, z: anchor.z })
    // Place the camera behind the vehicle & camp along -sunXZ looking toward the Sun.
    // Keep the look target close (30 m, not 1000 m) so ChaseCamera's curved-planet curveOffset
    // does not bend the look target downward into the ground.
    const dist = 16
    const eyeX = focus.x - bx * dist
    const eyeZ = focus.z - bz * dist
    const campY = t.heightAt(focus.x, focus.z)
    const groundY = t.heightAt(eyeX, eyeZ)
    const eyeY = Math.max(groundY + 3.2, campY + 2.8)
    const sunElev = Math.asin(Math.max(-1, Math.min(1, sy)))
    const pitch = Math.min(0.30, Math.max(0.18, sunElev * 0.56))
    const lookDist = 30
    const eye = new V(eyeX, eyeY, eyeZ)
    const at = new V(
      eyeX + bx * Math.cos(pitch) * lookDist,
      eyeY + Math.sin(pitch) * lookDist,
      eyeZ + bz * Math.cos(pitch) * lookDist,
    )
    s.camera.setCinematicPose(eye, at, fov)
    s.game.input.external.brakes = true
  }
}

const report = []
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

try {
  for (const size of sizes) {
    const cfg = VIEW[size]
    if (!cfg) throw new Error(`Unknown size: ${size}`)
    const page = await browser.newPage({
      viewport: { width: cfg.width, height: cfg.height },
      deviceScaleFactor: cfg.dpr,
      isMobile: cfg.mobile,
      hasTouch: cfg.mobile,
    })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

    const room = `ecl1596-${tag}-${size}-${Date.now().toString(36)}`
    const url = `${baseUrl}?planet=ice&seed=526290&meet=yeti&autoplay=1&daydream=0&freeze=1&gfx=${cfg.gfx}&room=${room}`
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 })
    await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })

    const backend = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(installHelpers)
    await page.evaluate(({ isMobile }) => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      // Afternoon Glacial sun (~23 deg elevation) so Yeti camp, frozen sea, horizon, eclipsed Sun, and aurora all share one dramatic frame.
      params.set('sun.timeOfDay', 16.58)
      params.set('bots.keepCount', true)
      params.set('bots.count', 0)
      params.set('sky.planetaryAtmo', 1)
      params.set('sky.orbitalTerminator', 1)
      params.set('sky.sunLook', 4)
      if (isMobile) params.set('sky.viewLut', 1)
      window.hideUi()
      window.countBuilds()
    }, { isMobile: cfg.mobile })

    await ticks(page, 40)
    await page.evaluate(({ isMobile }) => window.frameEclipseAtYeti(isMobile ? 64 : 62), { isMobile: cfg.mobile })
    await ticks(page, 220)
    await frames(page, 30)

    // Reset build counters after initial scene warmup so every eclipse transition must build 0 new shader modules.
    await page.evaluate(() => { window.gpuBuilt.modules = 0; window.gpuBuilt.pipelines = 0 })

    let measuredOcculterR = SUN_R * 1.18
    for (const shot of SHOTS) {
      const preview = previewPhaseFor(shot.target, measuredOcculterR, shot.egress)
      const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
      await page.evaluate(({ preview }) => {
        const p = window.mira.params.get('sky.eclipsePreview')
        if (p) window.mira.params.set('sky.eclipsePreview', preview)
      }, { preview })
      await ticks(page, 180)
      await frames(page, 30)
      const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
      const info = await page.evaluate(() => {
        const s = window.mira
        const ecl = window.__miraEclipse
        return {
          sunY: +window.sunNow()[1].toFixed(3),
          exposure: +s.game.renderer.toneMappingExposure.toFixed(3),
          level: s.game.quality.governor.level,
          viewLut: s.params.get('sky.viewLut')?.value ?? 0,
          eclipse: ecl ? {
            fraction: +ecl.fraction.toFixed(3),
            occulterRadius: +ecl.occulterRadius.toFixed(5),
            directScale: +ecl.directScale.toFixed(3),
            skyScale: +ecl.skyScale.toFixed(3),
            starReveal: +ecl.starReveal.toFixed(3),
            auroraReveal: +ecl.auroraReveal.toFixed(3),
            coronaStrength: +ecl.coronaStrength.toFixed(3),
            diamondRing: +ecl.diamondRing.toFixed(3),
            bodyId: ecl.bodyId ?? null,
          } : null,
        }
      })
      if (shot.name === 'totality' && info.eclipse?.occulterRadius > 0) {
        measuredOcculterR = info.eclipse.occulterRadius
      }
      const file = `ice-${shot.name}-${size}-${tag}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const row = {
        file,
        shot: shot.name,
        label: shot.label,
        size,
        tag,
        backend,
        newModules: after.modules - before.modules,
        newPipelines: after.pipelines - before.pipelines,
        counted: after.counted,
        ...info,
        errors: errors.splice(0),
      }
      report.push(row)
      console.log(JSON.stringify(row))
    }

    await page.close()
  }
} finally {
  await browser.close()
}

await writeFile(`${out}/report-${tag}.json`, JSON.stringify(report, null, 2))
// Every shot must have 0 runtime/console errors; eclipse transitions (after midday) must build 0 new shader modules.
const bad = report.filter(r => r.errors.length > 0 || (r.shot !== 'midday' && r.newModules > 0))
console.log(`eclipse-1596-shots (${tag}): ${report.length} frames, ${bad.length} with errors or eclipse shader builds`)
if (bad.length > 0) process.exit(1)
process.exit(0)
