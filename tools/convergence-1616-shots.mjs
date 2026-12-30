/**
 * Matched before/after WebGPU captures for issue #1616 (Multi-planet celestial convergence over Glacial Sea).
 *
 * Usage (via Nexus capture queue):
 *   node tools/convergence-1616-shots.mjs "$NEXUS_OUT" --url="$NEXUS_URL" [--sizes=desktop,phone]
 *
 * Captures Glacial Sea (seed 526290, ?meet=yeti) across Desktop High (1440x900, gfx=3) and
 * emulated Phone Medium (390x844, dpr=2, gfx=2):
 *   - yeti-night-before:   normal Glacial aurora night sky over Yeti hearth (sky.convergence = 0)
 *   - yeti-night-mid:      smooth mid-convergence transition (sky.convergence = 0.55)
 *   - yeti-night-after:    grand 5-planet convergence arc crowning the Yeti hearth (sky.convergence = 1)
 *   - dusk-horizon-before: normal Glacial dusk sky along default convergence azimuth (sky.convergence = 0)
 *   - dusk-horizon-after:  default zero-config 5-planet convergence arc at dusk with aurora (sky.convergence = 1)
 *
 * Verifies zero console/page errors and zero new WebGPU shader/pipeline builds across convergence transitions.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira1616', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const baseUrl = flag('url', process.env.NEXUS_URL || '')
const sizes = flag('sizes', 'desktop,phone').split(',').filter(Boolean)

if (!baseUrl) {
  console.error('convergence-1616-shots: --url or NEXUS_URL is required')
  process.exit(2)
}

const VIEW = {
  desktop: { width: 1440, height: 900, dpr: 1, mobile: false, gfx: 3 },
  phone: { width: 390, height: 844, dpr: 2, mobile: true, gfx: 2 },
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
  // Record the ?meet=yeti arrival camera forward bearing before releasing the camera arm.
  window.captureYetiAnchor = () => {
    if (window.__yetiAnchor) return window.__yetiAnchor
    const cam = s.game.camera
    const fwd = new V(0, 0, -1).applyQuaternion(cam.quaternion)
    const h = Math.hypot(fwd.x, fwd.z) || 1
    const anchor = s.vehicle?.position ?? cam.position
    window.__yetiAnchor = {
      x: anchor.x,
      z: anchor.z,
      eyeX: cam.position.x,
      eyeZ: cam.position.z,
      bx: fwd.x / h,
      bz: fwd.z / h,
    }
    return window.__yetiAnchor
  }
  window.frameAlongBearing = (bx, bz, pitchRad, fov, pullBack = 14) => {
    const t = s.terrain
    const anchor = window.captureYetiAnchor()
    s.camera.releaseArm?.()
    const eyeX = anchor.x - bx * pullBack
    const eyeZ = anchor.z - bz * pullBack
    const campY = t.heightAt(anchor.x, anchor.z)
    const groundY = t.heightAt(eyeX, eyeZ)
    const eyeY = Math.max(groundY + 3.0, campY + 2.6)
    const lookDist = 30
    const eye = new V(eyeX, eyeY, eyeZ)
    const at = new V(
      eyeX + bx * Math.cos(pitchRad) * lookDist,
      eyeY + Math.sin(pitchRad) * lookDist,
      eyeZ + bz * Math.cos(pitchRad) * lookDist,
    )
    s.camera.setCinematicPose(eye, at, fov)
    s.game.input.external.brakes = true
  }
  window.frameYetiHearthSky = (isMobile) => {
    const a = window.captureYetiAnchor()
    // Swing slightly rightward (+16 deg) past the tall Glacial horn so the glowing Yeti hearth
    // sits in the lower-left foreground while all 5 converged planets sweep unobstructed across
    // the open emerald-violet aurora sky on both Desktop High and Phone Portrait.
    const yaw = (16 * Math.PI) / 180
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    const bx = a.bx * cy - a.bz * sy
    const bz = a.bx * sy + a.bz * cy
    window.frameAlongBearing(bx, bz, isMobile ? 0.34 : 0.31, isMobile ? 64 : 62, 13)
    return [bx, 0, bz]
  }
  window.frameDefaultDuskConvergence = (isMobile) => {
    const [sx, , sz] = window.sunNow()
    const sh = Math.hypot(sx, sz)
    const sunBearing = sh > 1e-4 ? Math.atan2(sx, -sz) : 0
    // Match CONVERGENCE_SUN_AZIMUTH_OFFSET_DEG (36 deg) so we inspect the default unpinned arc.
    const az = sunBearing + (36 * Math.PI) / 180
    const bx = Math.sin(az), bz = -Math.cos(az)
    window.frameAlongBearing(bx, bz, isMobile ? 0.32 : 0.30, isMobile ? 64 : 62, 18)
    return [bx, 0, bz]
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

    const room = `conv1616-${size}-${Date.now().toString(36)}`
    const url = `${baseUrl}?planet=ice&seed=526290&meet=yeti&autoplay=1&daydream=0&freeze=1&gfx=${cfg.gfx}&room=${room}`
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 })
    await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })

    const backend = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(installHelpers)
    await page.evaluate(({ isMobile }) => {
      const { params, game } = window.mira
      window.captureYetiAnchor()
      game.quality.setAuto(false)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true)
      params.set('bots.count', 0)
      params.set('sky.planetaryAtmo', 1)
      params.set('sky.orbitalTerminator', 1)
      params.set('sky.sunLook', 4)
      params.set('weather.cloudCoverage', 0.14)
      params.set('weather.auroraFrequency', 1)
      params.set('sky.auroraActivity', 0.85)
      if (isMobile) params.set('sky.viewLut', 1)
      window.hideUi()
      window.countBuilds()
    }, { isMobile: cfg.mobile })

    await ticks(page, 40)

    const shots = [
      {
        name: 'yeti-night-before',
        label: 'Yeti hearth night baseline (convergence 0)',
        hour: 21.8,
        convergence: 0,
        frame: 'yeti',
        aimAtCamera: false,
      },
      {
        name: 'yeti-night-mid',
        label: 'Yeti hearth night mid-sweep (convergence 0.55)',
        hour: 21.8,
        convergence: 0.55,
        frame: 'yeti',
        aimAtCamera: true,
      },
      {
        name: 'yeti-night-after',
        label: 'Yeti hearth night grand convergence (convergence 1)',
        hour: 21.8,
        convergence: 1,
        frame: 'yeti',
        aimAtCamera: true,
      },
      {
        name: 'dusk-horizon-before',
        label: 'Glacial twilight aurora baseline (convergence 0)',
        hour: 20.35,
        convergence: 0,
        frame: 'dusk',
        aimAtCamera: false,
      },
      {
        name: 'dusk-horizon-after',
        label: 'Glacial twilight aurora default convergence arc (convergence 1)',
        hour: 20.35,
        convergence: 1,
        frame: 'dusk',
        aimAtCamera: false,
      },
    ]

    // Warm up scene & reset GPU build counter before first shot transition.
    await page.evaluate(({ isMobile }) => {
      window.mira.params.set('sun.timeOfDay', 21.8)
      window.frameYetiHearthSky(isMobile)
    }, { isMobile: cfg.mobile })
    await ticks(page, 180)
    await frames(page, 30)
    await page.evaluate(() => { window.gpuBuilt.modules = 0; window.gpuBuilt.pipelines = 0 })

    for (const shot of shots) {
      const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
      await page.evaluate(({ hour }) => {
        window.mira.params.set('sun.timeOfDay', hour)
      }, { hour: shot.hour })
      await ticks(page, 10)
      await page.evaluate(({ shot, isMobile }) => {
        const { params } = window.mira
        if (shot.frame === 'yeti') {
          const fwd = window.frameYetiHearthSky(isMobile)
          if (shot.aimAtCamera && window.__miraSky) {
            // Tilt slightly downward right-to-left (-28 deg) so the higher-left planets soar cleanly
            // above the Glacial horn while the lower-right worlds sweep down into the open aurora sky.
            window.__miraSky.aimConvergenceAlong(fwd, 28, -28)
          } else {
            window.__miraSky?.aimConvergence(null)
          }
        } else {
          window.__miraSky?.aimConvergence(null)
          window.frameDefaultDuskConvergence(isMobile)
        }
        params.set('sky.convergence', shot.convergence)
      }, { shot, isMobile: cfg.mobile })

      // Give terrain worker / SkyPlanetAtlas plenty of ticks to paint all 5 planet tiles and settle exposure.
      await ticks(page, 180)
      await frames(page, 30)

      const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
      const info = await page.evaluate(() => {
        const s = window.mira
        const conv = window.__miraSky?.convergence
        const bodies = window.__miraSky?.bodies ?? []
        return {
          sunY: +window.sunNow()[1].toFixed(3),
          exposure: +s.game.renderer.toneMappingExposure.toFixed(3),
          level: s.game.quality.governor.level,
          viewLut: s.params.get('sky.viewLut')?.value ?? 0,
          convergence: conv ? {
            strength: +conv.strength.toFixed(3),
            visibleCount: conv.visibleCount,
            minSeparationDeg: Number.isFinite(conv.minSeparationDeg) ? +conv.minSeparationDeg.toFixed(2) : null,
            minLimbGapDeg: Number.isFinite(conv.minLimbGapDeg) ? +conv.minLimbGapDeg.toFixed(2) : null,
            minElevationDeg: +conv.minElevationDeg.toFixed(2),
            maxElevationDeg: +conv.maxElevationDeg.toFixed(2),
            score: +conv.score.toFixed(3),
            bodyIds: conv.bodyIds,
          } : null,
          bodies: bodies.map(b => ({
            id: b.id,
            elevDeg: +b.elevationDeg.toFixed(1),
            azDeg: +b.azimuthDeg.toFixed(1),
            radiusDeg: +(b.radius * 180 / Math.PI).toFixed(2),
            phase: +b.phase.toFixed(2),
          })),
        }
      })

      const file = `ice-${shot.name}-${size}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const row = {
        file,
        shot: shot.name,
        label: shot.label,
        size,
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

await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2))
const bad = report.filter(r => r.errors.length > 0 || (r.shot !== 'yeti-night-before' && (r.newModules > 0 || r.newPipelines > 0)))
console.log(`convergence-1616-shots: ${report.length} frames, ${bad.length} with errors or unexpected shader builds`)
if (bad.length > 0) process.exit(1)
process.exit(0)
