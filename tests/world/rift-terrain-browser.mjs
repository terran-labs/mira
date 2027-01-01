// Run against a built game with node tests/world/rift-terrain-browser.mjs <base URL>.
// Count actual WebGPU requests. Comparing materials alone missed the extra
// normal attribute that made Three compile the entire terrain graph twice.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const base = new URL(process.argv[2])
for (const seed of [102488, 373048, 42]) {
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
  })
  try {
    const page = await browser.newPage({
      viewport: { width: 412, height: 880 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 12; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
    })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.routeWebSocket(/\/ws(?:\?|$)/, socket => socket.close())
    await page.addInitScript(() => {
      window.terrainRequests = []
      const device = GPUDevice.prototype
      for (const method of ['createRenderPipeline', 'createRenderPipelineAsync']) {
        const original = device[method]
        device[method] = function (desc) {
          if (desc.fragment?.module.label === 'fragment_terrain' || /^renderPipeline_terrain_\d+$/.test(desc.label)) {
            window.terrainRequests.push({ at: performance.now(), label: desc.label, buffers: desc.vertex.buffers })
          }
          return original.call(this, desc)
        }
      }
    })
    const url = new URL(base)
    url.search = new URLSearchParams({ planet: 'ares', seed: String(seed), vehicle: 'buggy', gfx: '2', autoplay: '1', daydream: '0' })
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.miraStartup?.firstRevealMs && window.mira?.shell.playing, null, { timeout: 120000 })
    const result = await page.evaluate(() => {
      const { game, terrain } = mira
      const types = new Set()
      game.scene.traverse(o => {
        if (!o.isMesh || o.material !== terrain.clip?.look.material) return
        const g = o.geometry
        types.add([o.name.replace(/-\d+$/, ''), Object.keys(g.attributes).sort().join(','),
          g.index?.array.constructor.name, o.material.side, o.receiveShadow, o.material.customProgramCacheKey(),
          JSON.stringify(o.material.defines)].join(' '))
      })
      return {
        seed: terrain.data.seed, backend: game.backend, level: game.quality.governor.level,
        mobile: game.quality.governor.mobile, sites: terrain.outcroppings.items.length,
        requests: terrainRequests.filter(p => p.at < miraStartup.firstRevealMs), types: [...types],
      }
    })
    console.log(JSON.stringify(result))
    assert.deepEqual(errors, [])
    assert.equal(result.seed, seed)
    assert.equal(result.backend, 'webgpu')
    assert.equal(result.mobile, true)
    assert.equal(result.level, 2)
    assert.ok(result.sites > 0, 'The visit must include buttes')
    assert.equal(result.requests.length, 1, 'Buttes and cave mouths must reuse the ground pipeline')
  } finally {
    await browser.close()
  }
}
