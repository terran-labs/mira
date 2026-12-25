// #737. Capture the same scene before and after changing only the cloud order.
// Arguments: output directory, vehicle (or zorb), desktop or phone, webgpu or webgl.
// A fifth argument of "quick" takes just the full graph for shader troubleshooting.
// "storm" looks down through a solid deck at sea and distant aircraft glass.
// "water" compares the horizon, a submerged craft and a moving wake.
// "splash" adds a controlled water entry next to the craft to isolate spray.
// "offsets" checks wind positions when the original phase is unknown.
// Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
// compare across that date.
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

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
    ...(phone ? PHONE : { viewport: { width: 1816, height: 1171 }, deviceScaleFactor: 2 }),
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
  await checkProfile(page, phone, 'cloud-canopy')
  await endArrival(page)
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
      sky.cloudOffset.value.set(window.windX ?? 0, 0)
      const pose = window.pose
      const eye = owner.clone()
      const target = craft.clone()
      let fov = 80
      if (storm) {
        eye.copy(craft).add(pose === 'deck' ? new V(0, 275, -440) : new V(-60, 40, 0))
      } else if (pose === 'sea') {
        eye.set(-1012.6, 6, -109.6)
        target.copy(eye).add(new V(0, 0.08, 1))
      } else if (pose === 'under') {
        eye.set(-1012.6, 8.6, -109.6)
        target.set(-1006.3, -10.5, -110.5)
        fov = 55
      } else if (pose === 'wake' || pose === 'splash') {
        target.copy(player.body.translation())
        eye.copy(target).add(new V(-7, 2.5, 9))
      } else if (pose === 'far') {
        target.copy(player.body.translation())
        fov = 15
      } else if (subject === 'hovercraft') {
        // Diagnostics gives two XYZ Euler components. Recover forward, then
        // restore the chase camera's level horizon rather than assuming zero roll.
        const forward = new V(0, 0, -1).applyEuler(cam.rotation.clone().set(1.45, -1.41, 0, 'XYZ'))
        target.copy(eye).add(forward)
      } else {
        eye.y -= 0.85
        if (subject === 'jet') eye.x -= 5
        target.y += 0.7
      }
      cam.position.copy(eye)
      cam.lookAt(target)
      cam.fov = fov
      cam.updateProjectionMatrix()
      cam.updateMatrixWorld()
      camera.setCinematicPose(eye, eye.clone().addScaledVector(cam.getWorldDirection(new V()), 10), fov)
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
  const poses = mode === 'storm' ? ['deck', 'glass'] : mode === 'water' ? ['sea', 'under', 'wake', 'splash']
    : mode === 'splash' ? ['splash']
    : mode === 'offsets' ? ['owner'] : subject === 'jet' ? ['owner', 'far'] : ['owner']
  for (const pose of poses) {
    await page.evaluate(({ pose, mode }) => {
      const { game, player } = window.mira
      const V = game.camera.position.constructor
      window.pose = pose
      if (pose === 'far') player.teleport(new V(198.7, 22.3, -786.3), 0)
      if (mode === 'water' || mode === 'splash') {
        // A half-world from the chase shot, use local daylight to see below the sea.
        window.mira.params.set('sun.spatialScale', 0)
        window.mira.params.set('sun.timeOfDay', 9)
        const wake = pose === 'wake'
        player.body.setBodyType(wake ? 0 : 1, true)
        player.teleport(new V(-1006.3, wake || pose === 'splash' ? 0.15 : -10.5, -110.5), 0)
        if (wake) player.body.setLinvel({ x: 0, y: 0, z: -27 }, true)
      }
      game.resume()
    }, { pose, mode })
    await settle(pose === 'wake' ? 34 : 120)
    if (pose === 'splash') {
      await page.evaluate(async () => {
        const { game } = window.mira
        const V = game.camera.position.constructor
        const { bodySplash } = await import('/src/world/water/splash.ts')
        bodySplash(game, new V(-1008, 0, -108), new V(0, -22, 0), 1.5, 1500)
      })
      await settle(12)
    }
    // Advance render history with physics, particles, waves and camera stopped.
    await page.evaluate(() => window.mira.game.pause())
    const scan = mode === 'offsets'
    const winds = scan ? [0, -0.001, -0.002, -0.003, -0.004, 0.001, 0.002] : [Number(process.env.MIRA_CLOUD_X || 0)]
    for (const x of winds) for (const budget of mode === 'quick' || scan ? [1] : [1, 0]) for (const enabled of scan ? [false] : [false, true]) {
      const { info, png } = await page.evaluate(({ budget, enabled, x }) => {
        const { game, params } = window.mira
        window.budget = budget
        window.windX = x
        params.set('post.cloudBeforeTaau', enabled)
        game.drawWorldCapture(1)
        game.postChain.invalidateHistory()
        game.drawWorldCapture(12)
        let frame
        window.grab = result => { frame = result }
        game.drawWorldCapture(1)
        if (!frame) throw Error('No rendered frame')
        return frame
      }, { budget, enabled, x })
      const name = [subject, size, backend, budget ? 'full' : 'reduced', scan ? x : pose, enabled ? 'after' : 'before'].join('-')
      console.log(name, info.tier, info.split, info.hour, info.scene, info.vehicle)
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
