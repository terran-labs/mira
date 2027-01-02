/**
 * Matched WebGPU visual comparison capture for Issue #2094 (Universal Perfect Waterfalls).
 *
 * Usage:
 *   node tools/water/falls-2094-shots.mjs BASE OUT [LABEL] [--looks 1,2,3,0] [--only tropic|alpine]
 *
 * Captures:
 *  - Owner's exact Tropic cascade (Vessaris · Tropic, Seed 585700, Player XYZ 65.5, 38.8, -589.7,
 *    Camera XYZ 59.7, 44.1, -587.5, Yaw/Pitch -1.21 / -0.15) at dusk (19.72) and midday (14.0),
 *    plus an elevated close-up of the cascade lip & shelf pool.
 *  - An Alpine plunging waterfall (alpine.7, midday 14.0) auto-framed on its tallest liquid waterfall sheet.
 *  - Switches `water.fallLook` live (uniform-only) across Variants A (1), B (2), C (3), and Legacy (0)
 *    while verifying zero shader pipeline rebuilds and zero page/console errors.
 */
import { chromium } from 'playwright-core'
import { mkdirSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const positional = []
let looksArg = '1,2,3,0'
let onlyWorld = 'all'
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--looks' && args[i + 1]) { looksArg = args[++i]; continue }
  if (args[i] === '--only' && args[i + 1]) { onlyWorld = args[++i]; continue }
  positional.push(args[i])
}
const [base, out, label = 'after'] = positional
if (!base || !out) throw new Error('Usage: node tools/water/falls-2094-shots.mjs BASE OUT [LABEL]')
mkdirSync(out, { recursive: true })

const looks = looksArg.split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n))
const LOOK_TAG = { 0: 'legacy', 1: 'varA-crystal', 2: 'varB-filament', 3: 'varC-whitewater' }

// Owner's exact Tropic view (Camera XYZ 59.7, 44.1, -587.5, Yaw -1.21, Pitch -0.15 -> look dir (+0.925, -0.149, -0.349)).
const TROPIC_VIEWS = [
  {
    name: 'tropic-owner-dusk',
    hour: 19.72,
    cam: [59.7, 44.1, -587.5],
    look: [78.2, 41.1, -594.5],
  },
  {
    name: 'tropic-lip-dusk',
    hour: 19.72,
    cam: [67.0, 44.8, -582.0],
    look: [78.0, 39.2, -596.0],
  },
  {
    name: 'tropic-owner-day',
    hour: 14.0,
    cam: [59.7, 44.1, -587.5],
    look: [78.2, 41.1, -594.5],
  },
  {
    name: 'tropic-lip-day',
    hour: 14.0,
    cam: [67.0, 44.8, -582.0],
    look: [78.0, 39.2, -596.0],
  },
]

const report = { label, looks, errors: [], consoleErrors: [], worlds: {} }
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

async function openWorld(worldSlug) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  page.on('pageerror', e => report.errors.push(`${worldSlug}: ${e.message}`))
  page.on('console', msg => {
    if (msg.type() === 'error') report.consoleErrors.push(`${worldSlug}: ${msg.text()}`)
  })
  await page.routeWebSocket(/\/ws/, socket => socket.close())
  const url = new URL(base)
  for (const [k, v] of Object.entries({ autoplay: '1', world: worldSlug, vehicle: 'buggy', quality: '4' })) {
    url.searchParams.set(k, v)
  }
  await page.goto(url.href, { waitUntil: 'load', timeout: 120000 })
  await page.waitForFunction(() => window.mira?.game.time > 3, null, { timeout: 180000 })
  await page.evaluate(() => {
    const s = window.mira
    for (const [id, value] of Object.entries({
      'bots.count': 0,
      'sun.dayLength': 0,
      'weather.storminess': 0,
      'gfx.quality': 4,
    })) {
      s.params.set(id, value, 'local')
    }
    const held = {
      update() {
        const v = window.__falls2094View
        if (!v) return
        s.game.camera.position.set(v.cam[0], v.cam[1], v.cam[2])
        s.game.camera.lookAt(v.look[0], v.look[1], v.look[2])
      },
      fixedUpdate() {
        const v = window.__falls2094View
        if (!v) return
        const px = v.cam[0] - 85, pz = v.cam[2] + 85
        s.player.body.setTranslation({ x: px, y: s.terrain.heightAt(px, pz) + 2, z: pz }, true)
        s.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        s.player.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      },
    }
    s.game.systems.push(held)
  })
  return page
}

async function captureViews(page, worldKey, views) {
  const worldInfo = { views: {}, hasFallLookParam: false, waterMeshes: {}, pipelineCounts: [] }
  worldInfo.hasFallLookParam = await page.evaluate(() => Boolean(window.mira.params.get('water.fallLook')))
  worldInfo.waterMeshes = await page.evaluate(() => {
    const v = window.mira.terrain.volcanics
    const by = {}
    for (const { mesh } of v.meshes) {
      const n = mesh.geometry.name || 'unnamed'
      by[n] ??= { meshes: 0, vertices: 0, triangles: 0 }
      by[n].meshes++
      by[n].vertices += mesh.geometry.getAttribute('position').count
      by[n].triangles += Math.round((mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute('position').count) / 3)
    }
    return by
  })

  for (const view of views) {
    await page.evaluate(v => {
      window.mira.params.set('sun.timeOfDay', v.hour, 'local')
      window.__falls2094View = v
    }, view)
    // Wait for stream settling, reflection update, and waterfall flow motion preroll.
    await page.waitForTimeout(2200)
    const activeLooks = worldInfo.hasFallLookParam ? looks : [0]
    worldInfo.views[view.name] = {}
    for (const look of activeLooks) {
      if (worldInfo.hasFallLookParam) {
        await page.evaluate(l => { window.mira.params.set('water.fallLook', l, 'local') }, look)
        await page.waitForTimeout(600)
      }
      const tag = LOOK_TAG[look] ?? `look${look}`
      const filename = `${label}-${view.name}-${tag}.png`
      await page.screenshot({ path: `${out}/${filename}` })
      const stats = await page.evaluate(() => {
        const s = window.mira
        const info = s.game.renderer.info
        const backend = s.game.renderer.backend
        return {
          calls: info.render?.drawCalls ?? info.render?.calls ?? 0,
          triangles: info.render?.triangles ?? 0,
          pipelines: backend?.pipelines?.size ?? null,
          camera: s.game.camera.position.toArray(),
          fallLook: s.params.get('water.fallLook')?.value ?? null,
        }
      })
      worldInfo.views[view.name][tag] = { file: filename, ...stats }
      if (stats.pipelines != null) worldInfo.pipelineCounts.push({ view: view.name, look, pipelines: stats.pipelines })
    }
  }
  report.worlds[worldKey] = worldInfo
}

try {
  if (onlyWorld === 'all' || onlyWorld === 'tropic') {
    const page = await openWorld('archipelago.585700')
    try {
      // Also log the closest waterfall sheet near the owner's pose for verification.
      const nearFall = await page.evaluate(() => {
        const v = window.mira.terrain.volcanics
        const sheets = []
        for (const { mesh } of v.meshes) {
          if (mesh.geometry.name !== 'waterfall-sheet') continue
          mesh.geometry.computeBoundingBox()
          const bb = mesh.geometry.boundingBox
          const cx = (bb.min.x + bb.max.x) * 0.5
          const cy = (bb.min.y + bb.max.y) * 0.5
          const cz = (bb.min.z + bb.max.z) * 0.5
          const dist = Math.hypot(cx - 65.5, cz - (-589.7))
          sheets.push({ cx, cy, cz, minY: bb.min.y, maxY: bb.max.y, drop: bb.max.y - bb.min.y, dist })
        }
        sheets.sort((a, b) => a.dist - b.dist)
        return sheets.slice(0, 4)
      })
      report.tropicNearSheets = nearFall
      await captureViews(page, 'tropic', TROPIC_VIEWS)
    } finally {
      await page.close()
    }
  }

  if (onlyWorld === 'all' || onlyWorld === 'alpine') {
    const page = await openWorld('alpine.7')
    try {
      const alpineView = await page.evaluate(() => {
        const v = window.mira.terrain.volcanics
        let best = null
        for (const { mesh } of v.meshes) {
          if (mesh.geometry.name !== 'waterfall-sheet') continue
          const pos = mesh.geometry.getAttribute('position')
          const n = pos.count
          if (n < 4) continue
          const topX = (pos.getX(0) + pos.getX(1)) * 0.5
          const topY = (pos.getY(0) + pos.getY(1)) * 0.5
          const topZ = (pos.getZ(0) + pos.getZ(1)) * 0.5
          const botX = (pos.getX(n - 2) + pos.getX(n - 1)) * 0.5
          const botY = (pos.getY(n - 2) + pos.getY(n - 1)) * 0.5
          const botZ = (pos.getZ(n - 2) + pos.getZ(n - 1)) * 0.5
          const drop = topY - botY
          if (!best || drop > best.drop) {
            const dx = botX - topX, dz = botZ - topZ
            const len = Math.hypot(dx, dz) || 1
            const fx = dx / len, fz = dz / len
            // Side-front 3/4 view showing both the rounded lip crest and the plunge pool.
            const sx = -fz, sz = fx
            const midX = (topX + botX) * 0.5, midY = (topY + botY) * 0.5, midZ = (topZ + botZ) * 0.5
            const camX = botX + fx * 14 + sx * 10
            const camZ = botZ + fz * 14 + sz * 10
            const g = window.mira.terrain.heightAt(camX, camZ)
            const camY = Math.max(midY + 4, g + 3.5)
            best = {
              name: 'alpine-fall-day',
              hour: 14.0,
              drop,
              cam: [camX, camY, camZ],
              look: [midX, midY + 1.0, midZ],
            }
          }
        }
        return best
      })
      if (alpineView) {
        report.alpineChosenFall = alpineView
        await captureViews(page, 'alpine', [alpineView])
      } else {
        report.alpineChosenFall = null
      }
    } finally {
      await page.close()
    }
  }
} finally {
  writeFileSync(`${out}/${label}-report.json`, JSON.stringify(report, null, 2))
  await browser.close()
}
console.log(JSON.stringify(report, null, 2))
