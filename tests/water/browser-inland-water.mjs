// Run against a built checkout: tools/heavy.sh node tests/water/browser-inland-water.mjs [checkout]
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { serveStable } from '../../tools/serve-stable.mjs'

const app = await serveStable({ dir: process.argv[2] ?? '.', port: 0, channel: 'beta' })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.routeWebSocket(/.*/, socket => socket.close())
  const url = `http://beta.localhost:${app.server.address().port}/?world=archipelago.7&weather=0&gfx=2&webgl=1&autoplay=1&vehicle=hovercraft&daydream=0&freeze=1`
  await page.goto(url)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 120_000 })

  const camera = [-103.39, 22.18, -149.99]
  const aim = [-85.69, 15.18, -136.93]
  const tick = await page.evaluate(({ camera, aim }) => {
    const { game, camera: controller, params, terrain } = window.mira
    if (game.renderer.backend.isWebGLBackend !== true) throw new Error('Expected WebGL 2')
    if (terrain.liquidKindAt(-94, -143) !== 'water') throw new Error('The river fixture has moved')
    params.set('bots.count', 0)
    params.set('sun.dayLength', 0, 'remote')
    params.set('sun.timeOfDay', 11, 'remote')
    const eye = game.camera.position.clone().set(...camera)
    controller.setCinematicPose(eye, eye.clone().set(...aim), 55)
    game.camera.position.copy(eye)
    return game.tick + 120
  }, { camera, aim })
  await page.waitForFunction(({ tick, camera }) => {
    const { game } = window.mira
    const p = game.camera.position
    return game.tick >= tick && Math.hypot(p.x - camera[0], p.y - camera[1], p.z - camera[2]) < 0.1 && Math.abs(game.camera.fov - 55) < 0.3
  }, { tick, camera }, { timeout: 90_000 })

  async function capture(visible) {
    const tick = await page.evaluate(visible => {
      const { game } = window.mira
      let found = false
      game.scene.traverse(object => {
        if (object.material?.name !== 'Inland water') return
        object.material.visible = visible
        found = true
      })
      if (!found) throw new Error('No inland water material')
      return game.tick + 8
    }, visible)
    await page.waitForFunction(tick => window.mira.game.tick >= tick, tick, { timeout: 30_000 })
    return (await page.screenshot({ clip: { x: 600, y: 366, width: 80, height: 60 } })).toString('base64')
  }

  const dryBefore = await capture(false)
  const wet = await capture(true)
  const dryAfter = await capture(false)
  const difference = await page.evaluate(async frames => {
    const pixels = await Promise.all(frames.map(async frame => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${frame}`)).blob())
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
      ctx.drawImage(bitmap, 0, 0)
      return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
    }))
    const rgbDelta = (a, b) => {
      let total = 0
      for (let i = 0; i < a.length; i += 4) {
        for (let c = 0; c < 3; c++) total += Math.abs(a[i + c] - b[i + c])
      }
      return total / (a.length * 0.75)
    }
    return { water: Math.min(rgbDelta(pixels[1], pixels[0]), rgbDelta(pixels[1], pixels[2])), drift: rgbDelta(pixels[0], pixels[2]) }
  }, [dryBefore, wet, dryAfter])
  assert.ok(difference.water > Math.max(2, difference.drift * 2), `Inland water should contribute visible color: ${JSON.stringify(difference)}`)
  console.log(`WebGL 2 inland water contributes visible color: ${JSON.stringify(difference)}`)
} finally {
  await browser?.close()
  await app.close?.()
}
