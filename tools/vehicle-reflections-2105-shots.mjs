/**
 * Matched 4-mode WebGPU visual capture & GPU cost benchmark for issue #2105:
 * Photorealistic Cyber brushed 30X stainless steel & live local reflections across ALL vehicles.
 *
 * Usage (via Nexus --here capture queue):
 *   node tools/vehicle-reflections-2105-shots.mjs "$NEXUS_OUT" --url="$NEXUS_URL"
 *
 * Captures matched Desktop Cinematic (1440x900, gfx=4, gfx.vehicleShading=3) frames across all 4 modes:
 *   0 = Baseline (beta)
 *   1 = Variant C (Ultra-lean brushed 30X steel TSL + synthetic horizon band, 0 extra passes)
 *   2 = Variant A (Hybrid live 128x128 local CubeCamera probe, 1 face/frame + brushed steel TSL)
 *   3 = Variant B (All-out Forza look: live local probe + WebGPU vehicle SSR + brushed steel TSL)
 *
 * Across BOTH Cyber AND Omega at:
 *   - Fenmoena Mire dusk (Seed 462129, solar hour ~19.15 / sunY ~0.022, matching owner screenshot!)
 *   - Desert bright sunlight (Seed 462129, high-contrast daylight sun)
 *
 * Logs per-mode frame-time metrics (mean, p90, p95 ms over 90 settled frames), draw calls,
 * live pipelines, probe face/refresh counters, and builds-in-view (must be 0).
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira2105', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const baseUrl = flag('url', process.env.NEXUS_URL || '')
const modes = flag('modes', '0,1,2,3').split(',').map(Number).filter(n => Number.isFinite(n))
const vehicles = flag('vehicles', 'cyber,omega').split(',').filter(Boolean)
const scenes = flag('scenes', 'mire,desert').split(',').filter(Boolean)

if (!baseUrl) {
  console.error('vehicle-reflections-2105-shots: --url or NEXUS_URL is required')
  process.exit(2)
}

await mkdir(out, { recursive: true })

const MODE_LABELS = {
  0: 'Baseline (beta)',
  1: 'Variant C (Brushed 30X Steel + Horizon Band)',
  2: 'Variant A (Live Local Probe + Brushed Steel)',
  3: 'Variant B (Local Probe + WebGPU SSR + Brushed Steel)',
}

const SCENE_SPECS = {
  mire: {
    planet: 'swamp',
    seed: 462129,
    // Match owner's Fenmoena Mire dusk screenshot (Player XYZ -228.2, 16.9, 832.4; Camera -223.0, 19.1, 832.2; sunY ~0.022).
    hour: 17.37,
    targetX: -228.2,
    targetZ: 832.4,
    yaw: 0.48,
    camDx: 5.2,
    camDy: 2.05,
    camDz: -0.2,
    fov: 46,
  },
  desert: {
    planet: 'desert',
    seed: 462129,
    hour: 14.2,
    targetX: null,
    targetZ: null,
    yaw: 0.65,
    camDx: 4.8,
    camDy: 1.75,
    camDz: 2.6,
    fov: 46,
  },
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

const measureFrames = (page, count = 90) =>
  page.evaluate(
    n => new Promise(resolve => {
      const dts = []
      let prev = performance.now()
      const step = now => {
        dts.push(now - prev)
        prev = now
        if (dts.length >= n) {
          const sorted = [...dts].sort((a, b) => a - b)
          const mean = dts.reduce((a, b) => a + b, 0) / dts.length
          const p50 = sorted[Math.floor(sorted.length * 0.5)]
          const p90 = sorted[Math.floor(sorted.length * 0.9)]
          const p95 = sorted[Math.floor(sorted.length * 0.95)]
          resolve({ count: dts.length, meanMs: +mean.toFixed(2), p50Ms: +p50.toFixed(2), p90Ms: +p90.toFixed(2), p95Ms: +p95.toFixed(2) })
        } else {
          requestAnimationFrame(step)
        }
      }
      requestAnimationFrame(t => { prev = t; requestAnimationFrame(step) })
    }),
    count,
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
  window.installGpuCounter = () => {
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
  window.poseVehicleAndCamera = spec => {
    const v = s.player
    const t = s.terrain
    const x = spec.targetX ?? v.object.position.x
    const z = spec.targetZ ?? v.object.position.z
    const groundY = t.heightAt(x, z)
    const restH = typeof v.restHeight === 'function' ? v.restHeight() : 0.9
    const y = groundY + restH + 0.15
    const halfYaw = spec.yaw * 0.5
    v.body.setTranslation({ x, y, z }, true)
    v.body.setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) }, true)
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    s.game.input.external.brakes = true
    s.game.input.brakesLocked = true
    return { x, y, z, groundY }
  }
  window.aimHeroCamera = spec => {
    const v = s.player
    const p = v.object.position
    s.camera.releaseArm?.()
    const eye = new V(p.x + spec.camDx, p.y + spec.camDy, p.z + spec.camDz)
    const at = new V(p.x, p.y + 0.62, p.z)
    s.camera.setCinematicPose(eye, at, spec.fov)
    return {
      player: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)],
      camera: [+eye.x.toFixed(2), +eye.y.toFixed(2), +eye.z.toFixed(2)],
    }
  }
}

const report = []
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

try {
  for (const sceneKey of scenes) {
    const spec = SCENE_SPECS[sceneKey]
    if (!spec) throw new Error(`Unknown scene: ${sceneKey}`)
    for (const vehicle of vehicles) {
      for (const mode of modes) {
        const page = await browser.newPage({
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: 1,
        })
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
        await page.routeWebSocket(/\/ws/, socket => socket.close())

        const room = `r2105-${sceneKey}-${vehicle}-m${mode}-${Date.now().toString(36)}`
        const url = `${baseUrl}?planet=${spec.planet}&seed=${spec.seed}&vehicle=${vehicle}&vehicleReflections=${mode}&gfx=4&freeze=1&autoplay=1&daydream=0&room=${room}`
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 })
        await page.waitForFunction(
          () => window.mira?.shell?.playing
            && !window.mira.shell.transitioning
            && window.mira.game.tick > 10
            && window.mira.player?.object.visible === true
            && !window.mira.materialize?.isMaterializing?.(window.mira.player),
          null,
          { timeout: 240000 },
        )

        await page.evaluate(installHelpers)
        await page.evaluate(({ hour }) => {
          const { params, game } = window.mira
          game.quality.setAuto(false)
          params.set('gfx.vehicleShading', 3)
          params.set('sun.dayLength', 0)
          params.set('sun.spatialScale', 0)
          params.set('sun.timeOfDay', hour)
          params.set('bots.keepCount', true)
          params.set('bots.count', 0)
          window.hideUi()
        }, { hour: spec.hour })

        // Place vehicle & let suspension + local probe settle (>= 1 s preroll per AGENTS.md filming rules).
        await page.evaluate(sp => window.poseVehicleAndCamera(sp), spec)
        await ticks(page, 90)
        const pose = await page.evaluate(sp => window.aimHeroCamera(sp), spec)
        await ticks(page, 40)
        if (mode >= 2) {
          await page.waitForFunction(
            () => (window.mira.game.scene.userData.vehicleReflectionProbe?.fullRefreshes ?? 0) >= 2,
            null,
            { timeout: 60000 },
          )
        }

        // Install GPU build counter AFTER covered entry & preroll settle so we strictly verify 0 builds in view.
        await page.evaluate(() => {
          window.installGpuCounter()
          window.gpuBuilt.modules = 0
          window.gpuBuilt.pipelines = 0
        })

        // Measure 90 settled frames (probe runs 15 full 6-face cycles during measurement!).
        const timing = await measureFrames(page, 90)
        const stats = await page.evaluate(() => {
          const s = window.mira
          const r = s.game.renderer
          let skySunY = null
          s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) skySunY = +o.sunDirection.value.y.toFixed(4) })
          return {
            backend: s.game.backend,
            level: s.game.quality.governor.level,
            shading: s.params.get('gfx.vehicleShading')?.value,
            mode: s.params.get('gfx.vehicleReflections')?.value,
            sunY: skySunY,
            exposure: +r.toneMappingExposure.toFixed(3),
            draws: r.info.render.calls,
            triangles: r.info.render.triangles,
            buildsInView: { ...window.gpuBuilt },
            probe: s.game.scene.userData.vehicleReflectionProbe
              ? { ...s.game.scene.userData.vehicleReflectionProbe }
              : null,
          }
        })

        const file = `${vehicle}-${sceneKey}-m${mode}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const row = {
          file,
          scene: sceneKey,
          vehicle,
          mode,
          label: MODE_LABELS[mode] ?? `Mode ${mode}`,
          pose,
          timing,
          ...stats,
          errors,
        }
        report.push(row)
        console.log(JSON.stringify(row))
        await page.close()
      }
    }
  }
} finally {
  await browser.close()
}

await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2))
const bad = report.filter(r => r.errors.length > 0 || r.buildsInView.modules > 0 || r.buildsInView.pipelines > 0)
console.log(`vehicle-reflections-2105-shots: ${report.length} frames captured, ${bad.length} with errors or in-view builds`)
if (bad.length > 0) process.exit(1)
process.exit(0)
