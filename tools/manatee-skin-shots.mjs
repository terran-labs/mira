/** #1757. Run on the Nexus capture lane with node tools/manatee-skin-shots.mjs.
 * Verify the setup here. Inspect the original PNGs for grids and faceted light bands.
 */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const { NEXUS_URL: base, NEXUS_OUT: out } = process.env
assert.ok(base && out, 'Use the Nexus capture lane')
const views = [
  { name: 'neck', ahead: .62, height: .02, degrees: 52, rise: .05 },
  { name: 'belly', ahead: -.12, height: -.22, degrees: 95, rise: -.19 },
  { name: 'flank', ahead: -.4, height: .03, degrees: 90, rise: .02 },
]
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const shots = [], errors = []
try {
  for (const phone of [false, true]) {
    const page = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 },
      deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone,
    })
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => {
      if (m.type() === 'error' || /GPUValidationError|uncaptured error|\[water\] transparent mesh/i.test(m.text())) errors.push(m.text())
    })
    await page.routeWebSocket(/\/ws(?:[/?]|$)/, socket => socket.close())
    await page.addInitScript(mobile => localStorage.setItem('mira.graphics.profile', mobile ? '1' : '2'), phone)
    await page.goto(base + '?autoplay=1&world=swamp.738466&meet=manatee&bots=0&daydream=0&gfx=' + (phone ? 2 : 4),
      { waitUntil: 'domcontentloaded', timeout: 120000 })
    // Phone draw range can exclude the group until we move the camera.
    await page.waitForFunction(() => window.mira?.shell.playing && !mira.shell.transitioning && mira.game.worldInView
      && mira.game.scene.getObjectByName('Manatee mother') !== undefined, null, { timeout: 180000 })
    await page.evaluate(async () => {
      const { game, params } = mira
      game.quality.setAuto(false)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('sun.timeOfDay', 12.2)
      params.set('weather.storminess', 0)
      const { setDayClock } = await import('/src/world/sky/dayCycle.ts')
      setDayClock(() => 120)
      // The meet lens tracks the family and eases into place. Hold the final
      // pose after camera updates so frame rate cannot change the crop.
      mira.camera.releaseArm()
      game.add({ update() {
        if (!window.skinView) return
        const { eye, aim } = window.skinView
        game.camera.position.copy(eye)
        game.camera.lookAt(aim)
        game.camera.fov = 36
        game.camera.updateProjectionMatrix()
        game.camera.updateMatrixWorld(true)
      } }, 'Skin inspection camera')
      game.renderer.domElement.style.setProperty('visibility', 'visible', 'important')
    })
    await page.addStyleTag({ content: 'body * { visibility: hidden !important }' })
    const settle = async n => {
      const start = await page.evaluate(() => mira.game.frames)
      await page.waitForFunction(end => mira.game.frames >= end, start + n, { timeout: 90000 })
    }
    await settle(40)
    for (const view of views) {
      await page.evaluate(view => {
        const { game, camera } = mira
        const mother = game.scene.getObjectByName('Manatee mother')
        const origin = mother.getWorldPosition(game.camera.position.clone())
        // The mother faces local -X. Measure from the camera to each aim point.
        const fwd = origin.clone().set(-1, 0, 0).applyQuaternion(mother.quaternion)
        fwd.y = 0
        fwd.normalize()
        const right = origin.clone().set(-fwd.z, 0, fwd.x)
        const aim = origin.addScaledVector(fwd, view.ahead)
        aim.y += view.height
        const rad = view.degrees * Math.PI / 180
        const offset = right.multiplyScalar(Math.sin(rad)).addScaledVector(fwd, Math.cos(rad))
        offset.y = view.rise
        const eye = aim.clone().add(offset.setLength(1.5))
        window.skinView = { eye, aim }
        camera.setCinematicPose(eye, aim, 36)
      }, view)
      await settle(16)
      const shot = await page.evaluate(async () => {
        const { game, params } = mira
        const { resolvedQualityProfile, qualityBudget } = await import('/src/core/quality.ts')
        const mother = game.scene.getObjectByName('Manatee mother')
        const coat = game.scene.getObjectByName('Manatee mother, near coat')
        const { aim } = window.skinView
        const center = aim.clone().project(game.camera)
        return {
          seed: params.get('world.seed').value, profile: resolvedQualityProfile(), quality: qualityBudget().name,
          webgpu: !!game.renderer.backend.isWebGPUBackend, visible: !!coat?.visible && mother.visible && mother.parent.visible,
          level: mother.userData.level, distance: game.camera.position.distanceTo(aim),
          offCenter: Math.hypot(center.x, center.y), eye: game.camera.position.toArray(),
          mother: mother.getWorldPosition(game.camera.position.clone()).toArray(),
        }
      })
      console.log(view.name, JSON.stringify(shot))
      assert.equal(shot.seed, 738466)
      assert.equal(shot.profile, phone ? 'mobile' : 'desktop')
      assert.equal(shot.quality, phone ? 'Medium' : 'Cinematic')
      assert.ok(Math.abs(shot.distance - 1.5) < .01)
      assert.ok(shot.offCenter < .01, 'Camera must face the inspection point')
      assert.ok(shot.webgpu && shot.visible && shot.level === 0, 'Expected the visible L0 coat on WebGPU')
      if (phone) {
        const desktop = shots.find(s => s.view === view.name)
        for (const key of ['eye', 'mother']) {
          assert.ok(shot[key].every((x, i) => Math.abs(x - desktop[key][i]) < .01), 'Unmatched ' + key)
        }
      }
      const file = (phone ? 'phone-' : 'desktop-') + view.name + '.png'
      await page.screenshot({ path: out + '/' + file })
      shots.push({ file, view: view.name, ...shot })
    }
    await page.context().close()
  }
} finally {
  await browser.close()
  await writeFile(out + '/report.json', JSON.stringify({ shots, errors }, null, 2))
}
assert.deepEqual(errors, [])
