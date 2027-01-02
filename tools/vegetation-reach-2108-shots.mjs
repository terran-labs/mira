/**
 * Matched before/after WebGPU desktop Cinematic captures for issue #2108:
 *  1. Fenmoena Mire night (planet=swamp, seed=462129, solar hour 2.91, gfx.quality=4 Cinematic)
 *     from two deterministic hilltop viewpoints overlooking distant hilltops (250 to 620 m).
 *  2. Alpine daytime hilltop (planet=alpine, seed=373048, solar hour 10.5, gfx.quality=4 Cinematic)
 *     overlooking distant conifer ridges and meadow groundcover.
 *
 * Usage:
 *   node tools/vegetation-reach-2108-shots.mjs <outDir> --tag=before|after
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { chromium } from 'playwright-core'

const [out = process.env.NEXUS_OUT || '/tmp/mira2108/frames', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const tag = flag('tag', 'tip')
const VIEW = { width: 1440, height: 900 }

setTimeout(() => {
  console.log('vegetation-reach-2108-shots: deadline reached, giving up')
  process.exit(2)
}, 25 * 60 * 1000).unref()

await mkdir(out, { recursive: true })
let server = null
let base = process.env.NEXUS_URL || ''
if (!base) {
  const { createServer } = await import('vite')
  server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
  await server.listen()
  base = `http://127.0.0.1:${server.httpServer.address().port}/`
}
if (!base.endsWith('/')) base += '/'

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 240000 })
}

const sampleMetrics = async (page, frames = 45) => {
  return page.evaluate(async count => {
    const samples = []
    let lastTick = window.mira.game.tick
    const start = performance.now()
    while (samples.length < count && performance.now() - start < 15000) {
      await new Promise(r => requestAnimationFrame(r))
      const t = window.mira.game.tick
      if (t === lastTick) continue
      lastTick = t
      const p = window.mira.game.performance
      samples.push({
        frameMs: p.frameMs,
        fps: p.fps,
        drawCalls: p.drawCalls,
        triangles: p.triangles,
      })
    }
    const median = key => {
      const vals = samples.map(s => s[key]).filter(Number.isFinite).sort((a, b) => a - b)
      return vals.length ? +vals[vals.length >> 1].toFixed(2) : null
    }
    let mireInstances = 0
    let mireFarInstances = 0
    let bloomInstances = 0
    window.mira.game.scene.traverseVisible(o => {
      if (!o.isInstancedMesh) return
      if (o.name?.startsWith('Mire flora ')) {
        mireInstances += o.count
        if (o.name.endsWith(' far') || o.name.endsWith(' far edge')) mireFarInstances += o.count
      } else if (o.name?.startsWith('Mire star-bloom ')) {
        bloomInstances += o.count
      }
    })
    return {
      samples: samples.length,
      frameMsMedian: median('frameMs'),
      fpsMedian: median('fps'),
      drawCallsMedian: median('drawCalls'),
      trianglesMedian: median('triangles'),
      mireInstances,
      mireFarInstances,
      bloomInstances,
    }
  }, frames)
}

const setupScene = async (page, { planet, seed, hour, level = 4 }) => {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  const url = `${base}?planet=${planet}&seed=${seed}&autoplay=1&vehicle=buggy&daydream=0&room=veg2108-${tag}-${planet}-${Date.now().toString(36)}`
  await page.goto(url)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 300000 })
  await page.evaluate(({ hour, level }) => {
    const { params, game } = window.mira
    game.quality.setAuto(false)
    game.quality.setLevel(level)
    params.set('sun.dayLength', 0)
    params.set('sun.spatialScale', 0)
    params.set('sun.timeOfDay', hour)
    params.set('bots.keepCount', true)
    params.set('bots.count', 0)
    game.input.external.brakes = true
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) {
      if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    }
  }, { hour, level })
  await ticks(page, 180)
  return errors
}

/**
 * Deterministically find elevated hilltop poses from the terrain heightfield alone so
 * before and after builds shoot from identical world coordinates and view directions.
 */
const findHilltopPoses = async (page, { minEyeY = 12, targetMinD = 260, targetMaxD = 560 }) => {
  return page.evaluate(({ minEyeY, targetMinD, targetMaxD }) => {
    const { terrain } = window.mira
    const spawn = terrain.data.layout.spawns[0] ?? { x: 0, z: 0 }
    const candidates = []
    for (let dx = -380; dx <= 380; dx += 40) {
      for (let dz = -380; dz <= 380; dz += 40) {
        const x = spawn.x + dx
        const z = spawn.z + dz
        const y = terrain.heightAt(x, z)
        if (!(y >= minEyeY)) continue
        let bestDir = null
        let bestScore = -Infinity
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2
          const fx = Math.cos(ang), fz = Math.sin(ang)
          let blocked = false
          for (let d = 25; d <= 160; d += 25) {
            if (terrain.heightAt(x + fx * d, z + fz * d) > y + 2.5) { blocked = true; break }
          }
          if (blocked) continue
          let ridgeHills = 0
          let maxHillY = -Infinity
          for (let d = targetMinD; d <= targetMaxD; d += 40) {
            const hy = terrain.heightAt(x + fx * d, z + fz * d)
            if (hy > 2.5) ridgeHills += hy
            if (hy > maxHillY) maxHillY = hy
          }
          const score = ridgeHills + maxHillY * 3
          if (score > bestScore) {
            bestScore = score
            bestDir = { fx, fz, maxHillY }
          }
        }
        if (bestDir) candidates.push({ x, y, z, fx: bestDir.fx, fz: bestDir.fz, score: bestScore })
      }
    }
    candidates.sort((a, b) => b.score - a.score)
    const primary = candidates[0] ?? { x: spawn.x, y: terrain.heightAt(spawn.x, spawn.z), z: spawn.z, fx: 1, fz: 0, score: 0 }
    const secondary = candidates.find(c => Math.hypot(c.x - primary.x, c.z - primary.z) > 180) ?? primary
    return { primary, secondary }
  }, { minEyeY, targetMinD, targetMaxD })
}

const placeAndShoot = async (page, errors, name, pose, meta) => {
  await page.evaluate(({ pose }) => {
    const s = window.mira
    const V = s.game.camera.position.constructor
    const eyeY = pose.y + 4.5
    s.player.teleport(new V(pose.x - pose.fx * 10, s.terrain.heightAt(pose.x - pose.fx * 10, pose.z - pose.fz * 10) + 1.2, pose.z - pose.fz * 10), Math.atan2(pose.fx, pose.fz))
    s.camera.setCinematicPose(
      new V(pose.x, eyeY, pose.z),
      new V(pose.x + pose.fx * 360, pose.y - 6, pose.z + pose.fz * 360),
      72,
    )
  }, { pose })
  await ticks(page, 210)
  const metrics = await sampleMetrics(page, 45)
  const info = await page.evaluate(() => ({
    backend: window.mira.game.backend,
    level: window.mira.game.quality.governor.level,
    sunY: +(window.mira.game.scene.children.find(o => o.sunDirection?.value)?.sunDirection.value.y ?? NaN).toFixed(3),
    mireReach: window.mira.params.get('flora.mireReach')?.value ?? null,
    biomeReach: window.mira.params.get('flora.biomeReach')?.value ?? null,
    coverReach: window.mira.params.get('cover.reach')?.value ?? null,
    coniferMidReach: window.mira.params.get('trees.coniferMidReach')?.value ?? null,
  }))
  const file = `${tag}-${name}.png`
  await page.screenshot({ path: `${out}/${file}` })
  const row = { file, tag, name, ...meta, pose, ...info, ...metrics, errors: errors.splice(0) }
  console.log(JSON.stringify(row))
  return row
}

const report = []
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

try {
  // 1. Fenmoena Mire night (Seed 462129, solar hour 2.91, Cinematic level 4)
  {
    const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 })
    const errors = await setupScene(page, { planet: 'swamp', seed: 462129, hour: 2.91, level: 4 })
    const { primary, secondary } = await findHilltopPoses(page, { minEyeY: 6, targetMinD: 260, targetMaxD: 600 })
    report.push(await placeAndShoot(page, errors, 'mire-hilltop-1', primary, { planet: 'swamp', seed: 462129, hour: 2.91 }))
    report.push(await placeAndShoot(page, errors, 'mire-hilltop-2', secondary, { planet: 'swamp', seed: 462129, hour: 2.91 }))
    await page.close()
  }

  // 2. Daytime Alpine hilltop (Seed 373048, solar hour 10.5, Cinematic level 4)
  {
    const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 })
    const errors = await setupScene(page, { planet: 'alpine', seed: 373048, hour: 10.5, level: 4 })
    const { primary } = await findHilltopPoses(page, { minEyeY: 16, targetMinD: 220, targetMaxD: 560 })
    report.push(await placeAndShoot(page, errors, 'alpine-hilltop-day', primary, { planet: 'alpine', seed: 373048, hour: 10.5 }))
    await page.close()
  }
} finally {
  await browser.close()
  if (server) await server.close()
}

await writeFile(`${out}/report-${tag}.json`, JSON.stringify({ tag, load1: +loadavg()[0].toFixed(2), frames: report }, null, 2))
const bad = report.filter(r => r.errors.length > 0)
console.log(`vegetation-reach-2108-shots(${tag}): ${report.length} frames, ${bad.length} with errors, load1=${loadavg()[0].toFixed(1)}`)
process.exit(0)
