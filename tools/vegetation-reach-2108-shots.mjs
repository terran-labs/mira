/**
 * Matched before/after WebGPU desktop Cinematic captures for issue #2108:
 *  1. Fenmoena Mire night (planet=swamp, seed=462129, solar hour 2.91, gfx.quality=4 Cinematic)
 *     from two deterministic elevated hilltop viewpoints overlooking distant hilltops (240 to 580 m).
 *  2. Alpine daytime hilltop (planet=alpine, seed=373048, solar hour 10.5, gfx.quality=4 Cinematic)
 *     with an unobstructed valley view over distant conifer ridges and meadow groundcover.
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

const waitReadyRender = async (page, level) => {
  await page.waitForFunction(
    lvl => {
      const g = window.mira?.game
      if (!g) return false
      const calls = g.performance?.drawCalls || g.renderer?.info?.render?.drawCalls || 0
      return g.quality.governor.level === lvl && !document.querySelector('.quality-change-veil') && calls > 10
    },
    level,
    { timeout: 240000 },
  )
}

const sampleMetrics = async (page, frames = 40) => {
  return page.evaluate(async count => {
    const samples = []
    let lastTick = window.mira.game.tick
    const start = performance.now()
    while (samples.length < count && performance.now() - start < 25000) {
      await new Promise(r => requestAnimationFrame(r))
      const t = window.mira.game.tick
      if (t === lastTick) continue
      lastTick = t
      const g = window.mira.game
      const p = g.performance
      const calls = p.drawCalls || g.renderer?.info?.render?.drawCalls || 0
      const tris = p.triangles || g.renderer?.info?.render?.triangles || 0
      if (calls <= 0) continue
      samples.push({
        frameMs: p.frameMs,
        fps: p.fps,
        drawCalls: calls,
        triangles: tris,
      })
    }
    const median = key => {
      const vals = samples.map(s => s[key]).filter(Number.isFinite).sort((a, b) => a - b)
      return vals.length ? +vals[vals.length >> 1].toFixed(2) : null
    }
    let mireInstances = 0
    let mireFarInstances = 0
    let bloomInstances = 0
    let coniferInstances = 0
    let coniferImpostors = 0
    window.mira.game.scene.traverseVisible(o => {
      if (!o.isInstancedMesh || !(o.count > 0)) return
      const name = `${o.name || ''} ${o.material?.name || ''}`
      if (name.includes('Mire star-bloom')) {
        bloomInstances += o.count
      } else if (name.includes('Mire foliage') || name.includes('Mire floating foliage') || name.includes('Mire rain cups') || name.includes('Mire flora')) {
        mireInstances += o.count
        if (name.includes(' far') || name.includes('Mire rain cups')) mireFarInstances += o.count
      } else if (name.includes('Conifer impostors')) {
        coniferImpostors += o.count
      } else if (name.includes('Conifer')) {
        coniferInstances += o.count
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
      coniferInstances,
      coniferImpostors,
    }
  }, frames)
}

const setupScene = async (page, { planet, seed, hour, level = 4 }) => {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text())
  })
  const url = `${base}?planet=${planet}&seed=${seed}&autoplay=1&vehicle=buggy&daydream=0&room=veg2108-${tag}-${planet}-${Date.now().toString(36)}`
  await page.goto(url)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 300000 })
  await page.evaluate(({ hour, level }) => {
    const { params, game } = window.mira
    game.quality.setAuto(false)
    game.quality.manualChange = (_level, apply) => apply()
    game.quality.setLevel(level)
    params.set('gfx.auto', false)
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
  await waitReadyRender(page, level)
  await ticks(page, 180)
  return errors
}

/**
 * Deterministically find open elevated hilltop viewpoints from the terrain heightfield alone so
 * before and after builds shoot from identical world coordinates and view directions with zero
 * foreground terrain wall blocking the +/- 35 degree horizontal view cone.
 */
const findHilltopPoses = async (page, opts) => {
  return page.evaluate(({ minEyeY, maxEyeY, targetMinD, targetMaxD, targetMinY, targetMaxY, maxSlope }) => {
    const { terrain } = window.mira
    const spawn = terrain.data.layout.spawns[0] ?? { x: 0, z: 0 }
    const slopeAt = (x, z) => {
      const h = 4
      const dx = (terrain.heightAt(x + h, z) - terrain.heightAt(x - h, z)) / (2 * h)
      const dz = (terrain.heightAt(x, z + h) - terrain.heightAt(x, z - h)) / (2 * h)
      return Math.hypot(dx, dz)
    }
    const candidates = []
    for (let dx = -440; dx <= 440; dx += 40) {
      for (let dz = -440; dz <= 440; dz += 40) {
        const x = spawn.x + dx
        const z = spawn.z + dz
        const y = terrain.heightAt(x, z)
        if (!(y >= minEyeY && y <= maxEyeY)) continue
        if (slopeAt(x, z) > 0.35) continue
        const eyeY = y + 5.5
        let bestDir = null
        let bestScore = -Infinity
        for (let k = 0; k < 16; k++) {
          const baseAng = (k / 16) * Math.PI * 2
          const fx = Math.cos(baseAng), fz = Math.sin(baseAng)
          // Verify an unobstructed +/- 35 deg foreground cone out to 160 m.
          let blocked = false
          for (const deg of [-35, -18, 0, 18, 35]) {
            const ang = baseAng + (deg * Math.PI) / 180
            const rx = Math.cos(ang), rz = Math.sin(ang)
            for (let d = 15; d <= 160; d += 20) {
              const hy = terrain.heightAt(x + rx * d, z + rz * d)
              if (hy > eyeY - 1.5) { blocked = true; break }
            }
            if (blocked) break
          }
          if (blocked) continue
          // Reward broad views across rolling distant hills where vegetation actually grows.
          let score = 0
          let farHills = 0
          for (const deg of [-20, -10, 0, 10, 20]) {
            const ang = baseAng + (deg * Math.PI) / 180
            const rx = Math.cos(ang), rz = Math.sin(ang)
            for (let d = targetMinD; d <= targetMaxD; d += 40) {
              const px = x + rx * d, pz = z + rz * d
              const hy = terrain.heightAt(px, pz)
              if (hy >= targetMinY && hy <= targetMaxY && slopeAt(px, pz) <= maxSlope) {
                score += hy + (d >= 260 ? 12 : 4)
                if (d >= 260) farHills++
              }
            }
          }
          // Prefer a valley dip in the 60..180 m midrange so distant hilltops stand out cleanly.
          const midY = terrain.heightAt(x + fx * 120, z + fz * 120)
          if (midY < y - 3) score += 80
          if (farHills >= 8 && score > bestScore) {
            bestScore = score
            bestDir = { fx, fz, farHills }
          }
        }
        if (bestDir) candidates.push({ x, y, z, fx: bestDir.fx, fz: bestDir.fz, score: bestScore })
      }
    }
    candidates.sort((a, b) => b.score - a.score)
    const primary = candidates[0] ?? { x: spawn.x, y: terrain.heightAt(spawn.x, spawn.z), z: spawn.z, fx: 1, fz: 0, score: 0 }
    const secondary = candidates.find(c => Math.hypot(c.x - primary.x, c.z - primary.z) > 220) ?? primary
    return { primary, secondary }
  }, opts)
}

const placeAndShoot = async (page, errors, name, pose, meta, level = 4) => {
  await page.evaluate(({ pose, level }) => {
    const s = window.mira
    const V = s.game.camera.position.constructor
    if (s.game.quality.governor.level !== level) {
      s.game.quality.setAuto(false)
      s.game.quality.manualChange = (_level, apply) => apply()
      s.game.quality.setLevel(level)
    }
    const eyeY = pose.y + 5.5
    const backX = pose.x - pose.fx * 12
    const backZ = pose.z - pose.fz * 12
    s.player.teleport(new V(backX, s.terrain.heightAt(backX, backZ) + 1.2, backZ), Math.atan2(pose.fx, pose.fz))
    s.camera.setCinematicPose(
      new V(pose.x, eyeY, pose.z),
      new V(pose.x + pose.fx * 380, pose.y - 4, pose.z + pose.fz * 380),
      70,
    )
  }, { pose, level })
  await waitReadyRender(page, level)
  await ticks(page, 210)
  await waitReadyRender(page, level)
  const metrics = await sampleMetrics(page, 40)
  const info = await page.evaluate(() => ({
    backend: window.mira.game.backend,
    level: window.mira.game.quality.governor.level,
    sunY: +(window.mira.game.scene.children.find(o => o.sunDirection?.value)?.sunDirection.value.y ?? NaN).toFixed(3),
    mireReach: window.mira.params.get('flora.mireReach')?.value ?? null,
    biomeReach: window.mira.params.get('flora.biomeReach')?.value ?? null,
    coverReach: window.mira.params.get('cover.reach')?.value ?? null,
    coniferMidReach: window.mira.params.get('trees.coniferMidReach')?.value ?? null,
  }))
  if (info.level !== level || !(metrics.drawCallsMedian > 10)) {
    throw new Error(`Invalid capture frame ${name}: level=${info.level} (want ${level}), drawCalls=${metrics.drawCallsMedian}`)
  }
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
    const { primary, secondary } = await findHilltopPoses(page, {
      minEyeY: 10,
      maxEyeY: 60,
      targetMinD: 220,
      targetMaxD: 560,
      targetMinY: 4,
      targetMaxY: 60,
      maxSlope: 0.38,
    })
    report.push(await placeAndShoot(page, errors, 'mire-hilltop-1', primary, { planet: 'swamp', seed: 462129, hour: 2.91 }, 4))
    report.push(await placeAndShoot(page, errors, 'mire-hilltop-2', secondary, { planet: 'swamp', seed: 462129, hour: 2.91 }, 4))
    await page.close()
  }

  // 2. Daytime Alpine hilltop (Seed 373048, solar hour 10.5, Cinematic level 4)
  {
    const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 })
    const errors = await setupScene(page, { planet: 'alpine', seed: 373048, hour: 10.5, level: 4 })
    const { primary } = await findHilltopPoses(page, {
      minEyeY: 18,
      maxEyeY: 75,
      targetMinD: 180,
      targetMaxD: 500,
      targetMinY: 8,
      targetMaxY: 95,
      maxSlope: 0.42,
    })
    report.push(await placeAndShoot(page, errors, 'alpine-hilltop-day', primary, { planet: 'alpine', seed: 373048, hour: 10.5 }, 4))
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
