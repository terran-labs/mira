/** Render continuous surfaces in WebGPU and check for single-pixel jumps (#1684).
 * Run with node tools/terrain-lines.mjs <Vite URL> on the capture lane.
 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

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
} finally {
  await browser.close()
}
