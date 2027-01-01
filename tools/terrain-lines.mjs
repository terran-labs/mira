/** Render continuous surfaces in WebGPU and check for single-pixel jumps (#1684).
 * Run with node tools/terrain-lines.mjs <Vite URL> on the capture lane.
 */
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { chromium } from 'playwright-core'

// Follow shallow slopes in the upper hillside, clear of the vehicle and grass.
// Compare adjacent strips over a long enough run to reject isolated texture detail.
function hillsideEdge(pixels, width) {
  const length = 120
  let edge = 0, crease = 0
  for (let rise = -32; rise <= 32; rise += 4) {
    const offsets = Int32Array.from({ length }, (_, i) => Math.round((i - length / 2) * rise / length) * width + i)
    for (let x = 10; x < width - length - 10; x += 20) {
      for (let y = 36; y < 414; y++) {
        let sum = 0, above = 0, below = 0
        for (let j = 0; j < length; j++) {
          const i = y * width + x + offsets[j]
          sum += pixels[i + 2 * width] - pixels[i - 2 * width]
          above += pixels[i - 16 * width] - pixels[i]
          below += pixels[i + 16 * width] - pixels[i]
        }
        edge = Math.max(edge, Math.abs(sum) / length)
        // A broad dark joint can pass the four-pixel check. Both sides
        // rise around a crease, while a slope is brighter on one side.
        crease = Math.max(crease, Math.min(above, below) / length)
      }
    }
  }
  return { edge, crease }
}

// Run both the packed ground and its procedural fallback. The latter makes a
// good control because a rock texture cannot hide the contours in this view.
async function checkMire(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1835, height: 1059 }, deviceScaleFactor: 2 })
  await page.routeWebSocket(/\/ws(?:[/?]|$)/, socket => socket.close())
  await page.goto(new URL('/?autoplay=1&world=swamp.83514&vehicle=hovercraft&gfx=4&bots=0&daydream=0&freeze=1', url).href, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForFunction(() => window.mira?.shell.playing && !mira.shell.transitioning && mira.game.worldInView
    && mira.terrain.ready && mira.player?.object.visible && !mira.player.object.userData.materializing, null, { timeout: 120000 })
  await page.evaluate(async () => {
    const { game, camera, player, params } = mira
    if (!game.renderer.backend.isWebGPUBackend || params.get('world.seed').value !== 83514) throw Error('Expected WebGPU on Mire 83514')
    game.quality.setAuto(false)
    game.renderer.domElement.style.setProperty('visibility', 'visible', 'important')
    game.quality.setResolution(0.5)
    Object.defineProperty(game.quality, 'postBudget', { get: () => 0 })
    params.set('sun.dayLength', 0)
    params.set('sun.timeOfDay', 20.94)
    for (let i = 0; i < 75; i++) await new Promise(resolve => requestAnimationFrame(resolve))
    const c = game.camera
    const pos = c.position.clone().set(-762.8, 11.3, -826.8)
    player.teleport(pos, 0.54)
    player.body.setBodyType(2, true)
    player.body.setNextKinematicTranslation(pos)
    const eye = c.position.clone().set(-766.7, 16.9, -818.5)
    const aim = eye.clone().set(0, 0, -1).applyEuler(c.rotation.clone().set(-0.44, -0.41, 0)).add(eye)
    const update = camera.update.bind(camera)
    camera.update = (...args) => {
      update(...args)
      c.position.copy(eye)
      c.lookAt(aim)
      c.fov = 80
      c.updateProjectionMatrix()
      c.updateMatrixWorld(true)
    }
  })
  await page.addStyleTag({ content: 'body * {visibility:hidden!important}' })
  for (const pack of [1, 0]) {
    await page.evaluate(value => mira.params.set('terrain.pbrRocks', value), pack)
    await page.evaluate(async () => {
      for (let i = 0; i < 150; i++) await new Promise(resolve => requestAnimationFrame(resolve))
    })
    await page.waitForFunction(() => !mira.shell.transitioning && !document.querySelector('.quality-change-veil'))
    const frame = await page.screenshot({ scale: 'css' })
    const { data, info } = await sharp(frame).greyscale().raw().toBuffer({ resolveWithObject: true })
    const { edge, crease } = hillsideEdge(data, info.width)
    console.log('Mire 83514', pack ? 'pack' : 'procedural', { edge, crease })
    // Four pixels straddled over 20 grey levels for an entire 120 px run
    // on the original hill. Keep room for grain and softly lit contours.
    assert.ok(edge > 0 && edge < 12, 'blank frame or horizontal stripe on Mire 83514')
    // Without the pack, even a four-level trough is visible against the smooth moss.
    if (!pack) assert.ok(crease < 4, 'visible joint across the moss on Mire 83514')
  }
}

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('**/terrain-lines.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Terrain contact</title>' }))
  await page.goto(new URL('/terrain-lines.html', process.argv[2] ?? process.env.NEXUS_URL).href)
  const rows = await page.evaluate(async () => {
    const { heightFog } = await import('/src/world/weather/fog.ts')
    const { createConeBatch, createConeHaze, writeVehicleCones } = await import('/src/vehicles/effects/cones.ts')
    const { lampPoseFor } = await import('/src/vehicles/effects/lamps.ts')
    const { setCopyDeviceForTest } = await import('/src/core/midPassCopy.ts')
    const { setWaterSplitBed, setWaterSplitSurface } = await import('/src/world/water/sideOfSurface.ts')
    const { buildBedTexture } = await import('/src/world/water/bed.ts')
    const module = name => performance.getEntriesByType('resource').find(r => r.name.includes('/' + name + '.js')).name
    const T = await import(module('three_webgpu')), { uniform, vec3, texture } = await import(module('three_tsl'))
    const renderer = new T.WebGPURenderer()
    await renderer.init()
    if (!renderer.backend.isWebGPUBackend) throw Error('WebGPU required')
    const width = 1024, height = 512
    const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
    const rows = []
    const measure = async (label, scene, camera) => {
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      renderer.setRenderTarget(null)
      const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
      let peak = 0, step = 0
      for (let y = 1; y < height; y++) for (let x = 1; x < width; x++) {
        const i = (y * width + x) * 4
        const v = T.DataUtils.fromHalfFloat(data[i])
        peak = Math.max(peak, v)
        step = Math.max(step, Math.abs(v - T.DataUtils.fromHalfFloat(data[i - 4])),
          Math.abs(v - T.DataUtils.fromHalfFloat(data[i - 4 * width])))
      }
      rows.push({ label, peak, step, fraction: step / peak })
    }

    // A smooth bank strongest halfway to the hill. The old two-tap rule missed
    // the whole bank inside 28 m. The same wall straddles that distance on both sides.
    const fog = new T.Scene(), eye = new T.PerspectiveCamera(24, 2, 0.1, 100)
    const field = new Uint16Array(8 * 8 * 4)
    for (let i = 0; i < 64; i++) {
      const row = Math.floor(i / 8)
      field[i * 4 + 1] = T.DataUtils.toHalfFloat(row === 1 || row === 2 ? 1 : 0)
      field[i * 4 + 2] = T.DataUtils.toHalfFloat(18)
    }
    const map = new T.DataTexture(field, 8, 8, T.RGBAFormat, T.HalfFloatType)
    map.magFilter = map.minFilter = T.LinearFilter
    map.needsUpdate = true
    const layers = heightFog(vec3(1), uniform(0.00044), undefined, {
      map: texture(map), weights: uniform(new T.Vector2(0, 0.01)), invSize: uniform(1 / 64),
      height: uniform(18), detail: uniform(2), atCamera: uniform(new T.Vector3(0, 0, 18)), glow: uniform(1),
    })
    const material = new T.MeshBasicNodeMaterial()
    // Red sees the bank plus height haze. No lighting or texture detail can make an edge.
    material.colorNode = vec3(layers.bankFactor.add(layers.hazeFactor.x))
    const wall = new T.Mesh(new T.PlaneGeometry(80, 80), material)
    wall.position.set(0, 16, -27)
    fog.add(wall)
    for (const y of [10, 16.9, 23]) {
      eye.position.set(0, y, 0)
      wall.rotation.x = (y - 16) * 0.04
      await measure('valley ' + y, fog, eye)
    }

    // Look down through a cone. The lower wall meets the black slope well
    // before the axis, where a depth test alone cuts off bright fragments.
    setWaterSplitSurface(false, -100, false)
    const view = new T.PerspectiveCamera(60, 2, 0.1, 100)
    view.position.set(0, 7, -3)
    view.rotation.x = -Math.PI / 2
    const lamp = new T.Object3D()
    lamp.position.set(0, 1.05, 0)
    lamp.updateMatrixWorld()
    for (const touch of [true, false]) {
      setCopyDeviceForTest({ touch, webkit: false })
      const scene = new T.Scene(), haze = createConeHaze()
      haze.hazeD.value = 0.002
      const cones = createConeBatch(haze)
      cones.count = 1
      const ground = new T.Mesh(new T.PlaneGeometry(40, 40), new T.MeshBasicMaterial({ color: 0 }))
      scene.add(ground, cones)
      for (const slope of [0, 0.14]) {
        const heights = Float32Array.from({ length: 65 * 65 }, (_, i) => (32 - Math.floor(i / 65)) * slope)
        const bed = buildBedTexture({ heights, resolution: 65, size: 64 }, 0)
        setWaterSplitBed(bed)
        ground.rotation.x = -Math.PI / 2 + Math.atan(slope)
        writeVehicleCones(cones, 0, lamp, [lamp], new T.Color(1, 1, 1), 1, new T.Matrix4(), view.position,
          lampPoseFor('hovercraft'), [1.05 / (slope + 1.09 / 14)])
        cones.instanceMatrix.needsUpdate = true
        for (const a of Object.values(cones.geometry.attributes)) if (a.isInstancedBufferAttribute) a.needsUpdate = true
        await measure((touch ? 'touch' : 'desktop') + ' beam ' + slope, scene, view)
        setWaterSplitBed(null)
        bed.texture.dispose()
      }
    }
    return rows
  })
  console.table(rows)
  assert.deepEqual(errors, [])
  // At this sampling density even the shortest beam has dozens of pixels
  // across its fade. A single step taking a quarter of the peak is a cut.
  for (const { label, peak, fraction } of rows) {
    assert.ok(peak > 0 && Number.isFinite(peak), label + ' missing or invalid')
    assert.ok(fraction < 0.25, label + ' has a hard intersection')
  }
  await page.close()
  await checkMire(browser, process.argv[2] ?? process.env.NEXUS_URL)
} finally {
  await browser.close()
}
