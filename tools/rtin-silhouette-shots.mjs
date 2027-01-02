/**
 * Matched before vs after WebGPU capture & triangle-count comparison for #1840
 * (silhouette-weighted RTIN error & tighter steep-wall LOD) across Alpine, Rift, Fire, and Glacial.
 *
 * Usage (via nexus-queue.py add --here capture ... --server none):
 *   node tools/rtin-silhouette-shots.mjs --before f116cb449 --out "$NEXUS_OUT"
 */
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir, loadavg } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { serveStable } from './serve-stable.mjs'

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback
}

const beforeRef = arg('before', 'f116cb449')
const afterRef = arg('after', execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
const outDir = arg('out', process.env.NEXUS_OUT || '/tmp/rtin-1840')
const gfxLevel = Number(arg('gfx', '3'))
const runnerBuild = join(homedir(), 'mira-runner', 'nexus-build.sh')

// Bound total execution cleanly so a stalled page never holds a browser slot.
setTimeout(() => { console.error('rtin-silhouette-shots: timeout reached'); process.exit(2) }, 18 * 60 * 1000).unref()

const BIOMES = [
  { key: 'alpine', planet: 'alpine', label: 'Alpine', seed: 373048, hour: 10.5 },
  { key: 'rift', planet: 'ares', label: 'Rift', seed: 4, hour: 15.5 },
  { key: 'fire', planet: 'volcanic', label: 'Fire', seed: 4, hour: 10.0 },
  { key: 'glacial', planet: 'ice', label: 'Glacial', seed: 827566, hour: 11.0 },
]

function buildSnapshot(ref) {
  const out = execFileSync('bash', [runnerBuild, ref], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const dir = out.trim().split('\n').pop()?.trim()
  if (!dir) throw new Error(`nexus-build.sh returned empty path for ${ref}`)
  return dir
}

const median = values => {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid])
}

async function captureArm(browser, dir, arm, ref) {
  const app = await serveStable({ dir, port: 0 })
  const port = app.server.address().port
  const baseUrl = `http://127.0.0.1:${port}/`
  const results = []
  try {
    for (const biome of BIOMES) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      try {
        const room = `rtin1840-${arm}-${biome.key}-${Date.now().toString(36)}`
        const url = `${baseUrl}?planet=${biome.planet}&seed=${biome.seed}&autoplay=1&vehicle=buggy&daydream=0&room=${room}`
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
        await page.waitForFunction(
          () => Boolean(window.mira?.shell?.playing && !window.mira.shell.transitioning && window.mira?.terrain?.rtin?.stats?.chunks > 0),
          null,
          { timeout: 180000 },
        )
        const backend = await page.evaluate(() => window.mira.game.backend)
        if (backend !== 'webgpu') throw new Error(`${arm} ${biome.key}: expected webgpu backend, got ${backend}`)

        await page.evaluate(({ gfxLevel, hour }) => {
          const { game, params } = window.mira
          game.quality.setAuto(false)
          game.quality.manualChange = (_level, apply) => apply()
          game.quality.setLevel(gfxLevel)
          params.set('sun.timeOfDay', hour)
          params.set('sun.dayLength', 0)
          params.set('bots.count', 0)
          if (params.get('post.cloudHandover')) params.set('post.cloudHandover', 0)
          const canvas = document.querySelector('canvas')
          for (const el of document.body.querySelectorAll('*')) {
            if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
          }
          game.input.external.brakes = true
        }, { gfxLevel, hour: biome.hour })

        // Wait a few ticks after quality/hour settlement so RTIN chunks and material settle.
        await page.waitForFunction(
          (from) => window.mira.game.tick >= from + 20 && window.mira.terrain.rtin.stats.chunks > 0,
          await page.evaluate(() => window.mira.game.tick),
          { timeout: 120000 },
        )

        // Compute deterministic poses directly from heightfield (identical on before and after).
        const poses = await page.evaluate(() => {
          const t = window.mira.terrain
          const d = t.data
          const h = d.heights, n = d.resolution, period = n - 1, cell = d.cell, half = d.size * 0.5
          const sea = Number(window.mira.params.get('world.lavaAltitude')?.value ?? 0)
          const at = (ix, iz) => h[(((iz % period) + period) % period) * n + (((ix % period) + period) % period)]
          const hAt = (wx, wz) => t.heightAt(wx, wz)

          // 1) Tallest peak for sky-silhouette vista.
          let peakX = 0, peakZ = 0, peakH = -Infinity
          for (let iz = 0; iz < period; iz += 2) {
            for (let ix = 0; ix < period; ix += 2) {
              const v = at(ix, iz)
              if (v > peakH) { peakH = v; peakX = -half + ix * cell; peakZ = -half + iz * cell }
            }
          }
          let bestPeakView = null
          for (let k = 0; k < 24; k++) {
            const ang = (k / 24) * Math.PI * 2
            const dx = Math.cos(ang), dz = Math.sin(ang)
            const dist = 880
            const ex = peakX + dx * dist, ez = peakZ + dz * dist
            const ground = Math.max(hAt(ex, ez), sea + 2)
            const eyeY = ground + 24
            const targetY = peakH - 18
            // Prefer open approach without an intervening ridge blocking the peak.
            let blocked = false
            for (let f = 0.15; f <= 0.85; f += 0.1) {
              const sx = ex + (peakX - ex) * f, sz = ez + (peakZ - ez) * f
              const lineY = eyeY + (targetY - eyeY) * f
              if (hAt(sx, sz) > lineY + 12) { blocked = true; break }
            }
            const score = (peakH - ground) - (blocked ? 500 : 0)
            if (!bestPeakView || score > bestPeakView.score) {
              bestPeakView = {
                name: 'peaks',
                score,
                eye: [ex, eyeY, ez],
                target: [peakX, targetY, peakZ],
                fov: 54,
              }
            }
          }

          // 2) Steep cliff wall positioned right at the ~256 m clipmap-to-RTIN transition.
          let bestWall = null
          const inv2 = 1 / (2 * cell)
          for (let iz = 4; iz < period - 4; iz += 4) {
            for (let ix = 4; ix < period - 4; ix += 4) {
              const v = at(ix, iz)
              if (v < sea + 28) continue
              const gx = (at(ix + 1, iz) - at(ix - 1, iz)) * inv2
              const gz = (at(ix, iz + 1) - at(ix, iz - 1)) * inv2
              const grad = Math.hypot(gx, gz)
              if (grad < 0.82) continue
              // Outward downhill horizontal direction points down the wall.
              const nx = -gx / grad, nz = -gz / grad
              const wx = -half + ix * cell, wz = -half + iz * cell
              const back = 248
              const ex = wx + nx * back, ez = wz + nz * back
              const ground = Math.max(hAt(ex, ez), sea + 2)
              const eyeY = ground + 26
              if (v - ground < 35) continue
              let blocked = false
              for (let f = 0.2; f <= 0.8; f += 0.15) {
                const sx = ex + (wx - ex) * f, sz = ez + (wz - ez) * f
                const lineY = eyeY + (v - eyeY) * f
                if (hAt(sx, sz) > lineY + 10) { blocked = true; break }
              }
              const score = grad * 60 + Math.min(120, v - ground) - (blocked ? 400 : 0)
              if (!bestWall || score > bestWall.score) {
                bestWall = {
                  name: 'steep',
                  score,
                  eye: [ex, eyeY, ez],
                  target: [wx, v - 8, wz],
                  fov: 58,
                }
              }
            }
          }
          return [bestPeakView, bestWall].filter(Boolean)
        })

        for (const pose of poses) {
          await page.evaluate(p => {
            const { camera, game } = window.mira
            const V = game.camera.position.constructor
            camera.setCinematicPose(new V(...p.eye), new V(...p.target), p.fov)
          }, pose)

          // Settle 25 ticks so RTIN LOD and TAAU converge cleanly.
          const startTick = await page.evaluate(() => window.mira.game.tick)
          await page.waitForFunction(
            (target) => window.mira.game.tick >= target,
            startTick + 25,
            { timeout: 120000 },
          )

          // Sample 20 rAF intervals and RTIN/renderer stats.
          const metrics = await page.evaluate(async () => {
            const times = []
            let prev = performance.now()
            for (let i = 0; i < 20; i++) {
              await new Promise(r => requestAnimationFrame(r))
              const now = performance.now()
              times.push(now - prev)
              prev = now
            }
            const { terrain, game } = window.mira
            const rtin = terrain.rtin.stats
            const info = game.renderer.info?.render ?? {}
            const sceneTriangles = (typeof info.triangles === 'number' && info.triangles > 0)
              ? info.triangles
              : (game.metrics?.triangles ?? info.triangles ?? null)
            const sceneCalls = (typeof info.calls === 'number' && info.calls > 0)
              ? info.calls
              : (game.metrics?.drawCalls ?? info.calls ?? null)
            return {
              times,
              rtinDrawn: rtin.drawn,
              rtinTriangles: rtin.triangles,
              rtinByBound: { ...rtin.byBound },
              rtinBytes: rtin.bytes,
              rtinBuildMs: Number(rtin.buildMs.toFixed(1)),
              sceneTriangles,
              sceneCalls,
            }
          })

          const pngName = `${biome.key}-${pose.name}-${arm}.png`
          await page.screenshot({ path: join(outDir, pngName) })
          results.push({
            arm,
            ref: ref.slice(0, 9),
            biome: biome.key,
            label: biome.label,
            pose: pose.name,
            png: pngName,
            rtinDrawn: metrics.rtinDrawn,
            rtinTriangles: metrics.rtinTriangles,
            rtinByBound: metrics.rtinByBound,
            rtinBytes: metrics.rtinBytes,
            rtinBuildMs: metrics.rtinBuildMs,
            sceneTriangles: metrics.sceneTriangles,
            sceneCalls: metrics.sceneCalls,
            frameMsMedian: Number((median(metrics.times) ?? 0).toFixed(2)),
            load1m: Number(loadavg()[0].toFixed(2)),
            errors: [...errors],
          })
          console.log(`[${arm}] ${biome.label} ${pose.name}: RTIN tris=${metrics.rtinTriangles} drawn=${metrics.rtinDrawn} byBound=${JSON.stringify(metrics.rtinByBound)} sceneTris=${metrics.sceneTriangles} frameMs=${median(metrics.times)?.toFixed(2)}`)
        }
      } finally {
        await page.close()
      }
    }
  } finally {
    await app.close()
  }
  return results
}

await mkdir(outDir, { recursive: true })
console.log(`Building before=${beforeRef} and after=${afterRef}...`)
const beforeDir = buildSnapshot(beforeRef)
const afterDir = buildSnapshot(afterRef)
console.log(`Snapshots ready:\n  before: ${beforeDir}\n  after:  ${afterDir}`)

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})
try {
  const beforeRows = await captureArm(browser, beforeDir, 'before', beforeRef)
  const afterRows = await captureArm(browser, afterDir, 'after', afterRef)

  const lines = [
    `# #1840 RTIN Silhouette-Weighted LOD Comparison (WebGPU, High, 1440x900)`,
    ``,
    `- Before: \`${beforeRef.slice(0, 9)}\` (\`${beforeDir}\`)`,
    `- After:  \`${afterRef.slice(0, 9)}\` (\`${afterDir}\`)`,
    `- Load (1m at end): ${loadavg()[0].toFixed(2)}`,
    ``,
    `| Biome | Pose | RTIN tris (before -> after) | Delta | byBound before | byBound after | Scene tris (before -> after) | Frame ms p50 (before -> after) |`,
    `|---|---|---:|---:|---|---|---:|---:|`,
  ]
  for (let i = 0; i < beforeRows.length; i++) {
    const b = beforeRows[i], a = afterRows[i]
    const pct = b.rtinTriangles > 0 ? (((a.rtinTriangles - b.rtinTriangles) / b.rtinTriangles) * 100).toFixed(1) : 'n/a'
    lines.push(`| ${b.label} | ${b.pose} | ${b.rtinTriangles} -> ${a.rtinTriangles} | ${pct}% | \`${JSON.stringify(b.rtinByBound)}\` | \`${JSON.stringify(a.rtinByBound)}\` | ${b.sceneTriangles} -> ${a.sceneTriangles} | ${b.frameMsMedian} -> ${a.frameMsMedian} |`)
  }
  const md = lines.join('\n') + '\n'
  await writeFile(join(outDir, 'report.md'), md)
  await writeFile(join(outDir, 'report.json'), JSON.stringify({ beforeRef, afterRef, beforeRows, afterRows }, null, 2) + '\n')
  console.log('\n' + md)
  const afterErrors = afterRows.flatMap(r => r.errors.map(e => `${r.biome}/${r.pose}: ${e}`))
  if (afterErrors.length) {
    console.error('After-arm errors:\n' + afterErrors.join('\n'))
    process.exitCode = 1
  }
} finally {
  await browser.close()
}
