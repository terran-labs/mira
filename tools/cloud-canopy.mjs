// #737. Capture the same scene before and after changing only the cloud order.
// Arguments: output directory, vehicle (or zorb), desktop or phone, webgpu or webgl.
// A fifth argument of "quick" takes just the full graph for shader troubleshooting.
// "storm" looks down through a solid deck at sea and distant aircraft glass.
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

const [out, subject = 'hovercraft', size = 'desktop', backend = 'webgpu', mode] = process.argv.slice(2)
if (!out) throw Error('Choose an output directory outside the worktree')
const phone = size === 'phone'
const vehicle = subject === 'zorb' ? 'buggy' : subject
await mkdir(out, { recursive: true })
const server = await createServer({
  server: { port: 0, host: '127.0.0.1', allowedHosts: ['beta.localhost'] }, logLevel: 'error',
})
await server.listen()
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({
    viewport: phone ? { width: 390, height: 844 } : { width: 1816, height: 1171 },
    deviceScaleFactor: 2, isMobile: phone, hasTouch: phone,
  })
  page.setDefaultTimeout(90000)
  const errors = []
  const error = message => {
    if (errors.length < 4) console.error(message.slice(0, 1400))
    errors.push(message)
  }
  page.on('pageerror', e => error(e.message))
  page.on('console', m => {
    if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) error(m.text())
  })
  await page.addInitScript(() => {
    Date.now = () => Date.parse('2026-12-16T00:38:45.061Z')
  })
  const url = new URL('http://beta.localhost:' + server.httpServer.address().port + '/')
  url.search = new URLSearchParams({ planet: 'archipelago', seed: '8526', vehicle, autoplay: '1', daydream: '0',
    room: 'canopy' + Date.now().toString(36), ...(backend === 'webgl' ? { webgl: '1' } : {}) })
  await page.goto(url.href)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.postChain, null, { timeout: 180000 })
  const settle = async n => {
    const tick = await page.evaluate(() => window.mira.game.tick)
    await page.waitForFunction(goal => window.mira.game.tick >= goal && !document.querySelector('.quality-change-veil'), tick + n)
  }
  const actual = await page.evaluate(phone => {
    const { game, params } = window.mira
    game.quality.setAuto(false)
    params.set('bots.keepCount', true)
    params.set('bots.count', 0)
    if (phone) { params.set('gfx.profile', 1); game.quality.setLevel(0) }
    else game.quality.setResolution(0.8)
    return game.backend
  }, phone)
  if (actual !== backend) throw Error('Requested ' + backend + ', received ' + actual)
  await settle(12)
  await page.evaluate(() => {
    const { game, params } = window.mira
    Object.defineProperty(game.quality, 'postBudget', { configurable: true, get: () => window.budget ?? 1 })
    game.quality.setLevel(4)
    for (const [key, value] of Object.entries({
      'sun.dayLength': 0, 'sun.timeOfDay': 6.88, 'weather.cloudSpeed': 0, 'weather.cloudCoverage': 0.3,
      'weather.fogDensity': 0.00016, 'weather.fogBanks': 0.2, 'weather.fogBankHeight': 30,
    })) params.set(key, value)
  })
  await settle(80)
  if (subject === 'zorb') { await page.keyboard.press('KeyZ'); await settle(120) }
  await page.evaluate(async ({ subject, storm }) => {
    const { game, player, camera } = window.mira
    const cam = game.camera, V = cam.position.constructor, chain = game.postChain
    const solar = (await import('/src/world/sky/localHour.ts')).localSolarHour
    const sky = game.scene.children.find(c => c.cloudOffset)
    const owner = new V(126.7, 18.3, -784.9)
    const craft = storm ? new V(185, 300, 990) : new V(132.7, 17.6, -785.1)
    if (storm) {
      const { params } = window.mira
      params.set('weather.cloudCoverage', 1)
      params.set('weather.cloudDensity', 1)
      params.set('weather.cloudElevation', 0.5)
    }
    player.teleport(craft, 0)
    if (subject === 'hovercraft') {
      // The report has no vehicle quaternion. Approximate its nose-up stance
      // from the screenshot and hold that same transform across both draws.
      const attitude = cam.rotation.clone().set(0.18, -2.35, 0, 'YXZ')
      player.snapPose(craft, cam.quaternion.clone().setFromEuler(attitude))
    }
    player.body.setBodyType(1, true)
    const base = chain.render.bind(chain)
    const canvas = game.renderer.domElement
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    window.pose = 'owner'
    chain.render = (...args) => {
      sky.cloudOffset.value.set(0, 0)
      const horizon = window.pose === 'sea'
      const eye = horizon ? new V(185, 6, 990) : owner.clone()
      if (storm) {
        eye.copy(craft).add(window.pose === 'deck' ? new V(0, 275, -440) : new V(-60, 40, 0))
      } else if (!horizon) {
        if (subject !== 'hovercraft') eye.y -= 0.85
        if (subject === 'jet') eye.x -= 5
      }
      cam.position.copy(eye)
      if (storm) cam.lookAt(craft)
      else if (horizon) cam.lookAt(eye.clone().add(new V(0, 0.08, 1)))
      else if (subject === 'hovercraft') {
        // Diagnostics gives two XYZ Euler components. Recover forward, then
        // restore the chase camera's level horizon rather than assuming zero roll.
        const forward = new V(0, 0, -1).applyEuler(cam.rotation.clone().set(1.45, -1.41, 0, 'XYZ'))
        cam.lookAt(eye.clone().add(forward))
      }
      else cam.lookAt(craft.clone().add(new V(0, 0.7, 0)))
      cam.fov = 80
      cam.updateProjectionMatrix()
      cam.updateMatrixWorld()
      camera.setCinematicPose(eye, eye.clone().addScaledVector(cam.getWorldDirection(new V()), 10), 80)
      const result = base(...args)
      if (window.grab) {
        const { built } = chain
        const info = {
          level: game.quality.governor.level, tier: game.drawnPostTier, graph: built.key,
          active: built.clouds, split: !!built.temporalNode?.cloudBackdrop, hour: solar.value,
          camera: cam.position.toArray(), rotation: cam.rotation.toArray(), player: player.body.translation(),
          vehicle: player.kind, attitude: player.body.rotation(), zorb: !!player.zorbed, sunY: sky.sunDirection.value.y, offset: sky.cloudOffset.value.toArray(),
          buffer: [canvas.width, canvas.height], scene: [built.scenePass.renderTarget.width, built.scenePass.renderTarget.height],
        }
        window.grab({ info, png: canvas.toDataURL('image/png') })
        window.grab = null
      }
      return result
    }
  }, { subject, storm: mode === 'storm' })
  const report = []
  for (const budget of mode === 'quick' ? [1] : [1, 0]) for (const enabled of [false, true]) {
    await page.evaluate(({ budget, enabled }) => {
      window.budget = budget
      window.pose = 'owner'
      window.mira.params.set('post.cloudBeforeTaau', enabled)
    }, { budget, enabled })
    await settle(24)
    const poses = mode === 'storm' ? ['deck', 'glass'] : subject === 'hovercraft' && mode !== 'quick' ? ['owner', 'sea'] : ['owner']
    for (const pose of poses) {
      await page.evaluate(pose => { window.pose = pose }, pose)
      await settle(45)
      const { info, png } = await page.evaluate(() => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No rendered frame')), 15000)
        window.grab = result => { clearTimeout(timer); resolve(result) }
      }))
      const name = [subject, size, backend, budget ? 'full' : 'reduced', pose, enabled ? 'after' : 'before'].join('-')
      console.log(name, JSON.stringify(info))
      if (info.level !== 4 || !info.active || (info.tier === 'base') !== !budget || info.split !== enabled ||
          subject === 'zorb' && !info.zorb) throw Error('Unexpected scene or graph')
      await writeFile(out + '/' + name + '.png', Buffer.from(png.split(',')[1], 'base64'))
      report.push({ name, ...info })
      await writeFile(out + '/' + [subject, size, backend].join('-') + '.json', JSON.stringify({ report, errors }, null, 2))
    }
  }
  if (errors.length) throw Error('Browser errors: ' + errors.length)
} finally {
  await browser?.close()
  await server.close()
}
