/**
 * Matched WebGPU visual comparison capture for Issue #2094 (Universal Perfect Waterfalls).
 *
 * Usage:
 *   node tools/water/falls-2094-shots.mjs BASE OUT [LABEL] [--looks 1,2,3,0] [--only tropic|alpine]
 *
 * Captures:
 *  - Owner's exact Tropic shelf/cascade view (Vessaris · Tropic, Seed 585700,
 *    Camera XYZ 59.7, 44.1, -587.5, Yaw/Pitch -1.21 / -0.15 -> Look 78.2, 41.1, -594.5)
 *    at dusk (19.72) and midday (14.0).
 *  - Auto-framed Tropic 585700 plunging waterfall-sheet close-up (dusk 19.72 and midday 14.0)
 *    so Variants A (1), B (2), C (3), and Legacy (0) are compared directly on the plunging curtain.
 *  - Auto-framed Alpine plunging waterfall-sheet (alpine.7, midday 14.0) across Variants A, B, C.
 *  - Switches `water.fallLook` live (uniform-only) and records renderer draw/pipeline stats.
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
const OWNER_TROPIC_VIEWS = [
  {
    name: 'tropic-owner-dusk',
    hour: 19.72,
    cam: [59.7, 44.1, -587.5],
    look: [78.2, 41.1, -594.5],
    singleLook: true,
  },
  {
    name: 'tropic-owner-day',
    hour: 14.0,
    cam: [59.7, 44.1, -587.5],
    look: [78.2, 41.1, -594.5],
    singleLook: true,
  },
]

const report = { label, looks, errors: [], consoleErrors: [], worlds: {} }
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--enable-unsafe-webgpu',
    '--use-angle=metal',
    '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})

async function waitForLiveRender(page) {
  await page.waitForFunction(() => {
    const s = window.mira
    if (!s?.game || s.game.time < 2) return false
    const calls = s.game.renderer?.info?.render?.drawCalls ?? s.game.renderer?.info?.render?.calls ?? 0
    return calls > 20 && !s.game.coveredIdle
  }, null, { timeout: 180000 })
}

async function installCameraHold(page) {
  await page.evaluate(() => {
    const s = window.mira
    if (window.__falls2094Installed) return
    window.__falls2094Installed = true
    const applyCam = () => {
      const v = window.__falls2094View
      if (!v) return
      s.game.camera.position.set(v.cam[0], v.cam[1], v.cam[2])
      s.game.camera.lookAt(v.look[0], v.look[1], v.look[2])
      s.game.camera.updateMatrixWorld(true)
      s.terrain.volcanics?.afterCamera?.()
    }
    const held = {
      update() { applyCam() },
      renderUpdate() { applyCam() },
      fixedUpdate() {
        const v = window.__falls2094View
        if (!v) return
        const px = v.cam[0] - 85, pz = v.cam[2] + 85
        s.player.body.setTranslation({ x: px, y: s.terrain.heightAt(px, pz) + 2, z: pz }, true)
        s.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        s.player.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      },
    }
    // Splice right after ChaseCamera (before WaterEffects) so camera holds override ChaseCamera cleanly.
    const idx = s.game.systems.findIndex(sys => sys?.underwater)
    if (idx >= 0) s.game.systems.splice(idx, 0, held)
    else s.game.systems.push(held)
  })
}

async function findBestFallView(page, namePrefix, preferNear, hours) {
  const sheet = await page.evaluate((near) => {
    const v = window.mira.terrain.volcanics
    const candidates = []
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
      const midX = (topX + botX) * 0.5, midY = (topY + botY) * 0.5, midZ = (topZ + botZ) * 0.5
      const distNear = near ? Math.hypot(midX - near[0], midZ - near[1]) : 0
      candidates.push({ topX, topY, topZ, botX, botY, botZ, midX, midY, midZ, drop, distNear })
    }
    if (!candidates.length) return null
    if (near) candidates.sort((a, b) => a.distNear - b.distNear)
    else candidates.sort((a, b) => b.drop - a.drop)
    const c = candidates[0]
    const dx = c.botX - c.topX, dz = c.botZ - c.topZ
    const len = Math.hypot(dx, dz) || 1
    const fx = dx / len, fz = dz / len
    const sx = -fz, sz = fx
    // Front 3/4 framing close enough to read the rounded crest roll, filament curtain, and plunge pool clearly.
    const camX = c.botX + fx * 11.5 + sx * 6.5
    const camZ = c.botZ + fz * 11.5 + sz * 6.5
    const g = window.mira.terrain.heightAt(camX, camZ)
    const camY = Math.max(c.midY + 2.2, g + 2.8)
    return {
      ...c,
      cam: [camX, camY, camZ],
      look: [c.midX, c.midY + 0.35, c.midZ],
    }
  }, preferNear)
  if (!sheet) return []
  return hours.map(([suffix, hour]) => ({
    name: `${namePrefix}-${suffix}`,
    hour,
    cam: sheet.cam,
    look: sheet.look,
    drop: sheet.drop,
    singleLook: false,
  }))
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
    await page.waitForTimeout(2000)
    const activeLooks = !worldInfo.hasFallLookParam
      ? [0]
      : view.singleLook
        ? [looks[0]]
        : looks
    worldInfo.views[view.name] = {}
    for (const look of activeLooks) {
      if (worldInfo.hasFallLookParam) {
        await page.evaluate(l => { window.mira.params.set('water.fallLook', l, 'local') }, look)
        await page.waitForTimeout(700)
      }
      const tag = LOOK_TAG[look] ?? `look${look}`
      const filename = `${label}-${view.name}-${tag}.png`
      await page.screenshot({ path: `${out}/${filename}`, timeout: 60000 })
      const stats = await page.evaluate(() => {
        const s = window.mira
        const info = s.game.renderer.info
        const backend = s.game.renderer.backend
        return {
          calls: info.render?.drawCalls ?? info.render?.calls ?? 0,
          triangles: info.render?.triangles ?? 0,
          pipelines: backend?.pipelines?.size ?? null,
          camera: s.game.camera.position.toArray().map(v => +v.toFixed(2)),
          fallLook: s.params.get('water.fallLook')?.value ?? null,
        }
      })
      worldInfo.views[view.name][tag] = { file: filename, ...stats }
      if (stats.pipelines != null) worldInfo.pipelineCounts.push({ view: view.name, look, pipelines: stats.pipelines })
    }
  }
  report.worlds[worldKey] = worldInfo
}

const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
page.on('pageerror', e => report.errors.push(e.message))
page.on('console', msg => {
  if (msg.type() === 'error') report.consoleErrors.push(msg.text().slice(0, 300))
})
await page.routeWebSocket(/\/ws/, socket => socket.close())

try {
  const startWorld = onlyWorld === 'alpine' ? 'alpine.7' : 'archipelago.585700'
  const url = new URL(base)
  for (const [k, v] of Object.entries({ autoplay: '1', world: startWorld, vehicle: 'buggy', quality: '4' })) {
    url.searchParams.set(k, v)
  }
  await page.goto(url.href, { waitUntil: 'load', timeout: 120000 })
  await waitForLiveRender(page)
  await page.evaluate(() => {
    const s = window.mira
    for (const [id, value] of Object.entries({
      'bots.count': 0,
      'sun.dayLength': 0,
      'weather.storminess': 0,
      'gfx.auto': false,
      'gfx.quality': 4,
    })) {
      s.params.set(id, value, 'local')
    }
  })
  await page.waitForTimeout(2500)
  await waitForLiveRender(page)
  await installCameraHold(page)

  if (onlyWorld === 'all' || onlyWorld === 'tropic') {
    const sheetViews = await findBestFallView(page, 'tropic-fall', [65.5, -589.7], [['day', 14.0], ['dusk', 19.72]])
    report.tropicSheetViews = sheetViews
    await captureViews(page, 'tropic', [...OWNER_TROPIC_VIEWS, ...sheetViews])
  }

  if (onlyWorld === 'all' || onlyWorld === 'alpine') {
    if (onlyWorld === 'all') {
      await page.evaluate(async () => {
        window.__falls2094View = null
        const { applyPlanet } = await import('/src/world/planets.ts')
        applyPlanet('alpine', 7)
        window.mira.params.set('bots.count', 0, 'local')
        window.mira.params.set('sun.dayLength', 0, 'local')
        window.mira.params.set('weather.storminess', 0, 'local')
      })
      await page.waitForTimeout(4000)
      await waitForLiveRender(page)
    }
    const alpineViews = await findBestFallView(page, 'alpine-fall', null, [['day', 14.0]])
    report.alpineSheetViews = alpineViews
    if (alpineViews.length) await captureViews(page, 'alpine', alpineViews)
  }
} finally {
  writeFileSync(`${out}/${label}-report.json`, JSON.stringify(report, null, 2))
  await browser.close()
}
console.log(JSON.stringify(report, null, 2))
if (report.errors.length) process.exit(1)
