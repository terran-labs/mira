/** Count every plant triangle before sector culling, including the driver’s
 * blind side. Run with node --import tsx tools/fire-cover-report.mjs [seed] [flat].
 * The flat fixture replaces every slope with dry soil at the most fertile height.
 * Run in its own process so presets and the temporary location belong to this probe. */
import assert from 'node:assert/strict'
import * as THREE from 'three/webgpu'
import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export {}', shortCircuit: true }
    const module = next(url, context)
    if (url.includes('/src/') && module.source)
      module.source = String(module.source).replaceAll('import.meta.env.DEV', 'false')
    return module
  },
})

const look = process.env.FIRE_LOOK ?? 'B'
globalThis.window = { location: { search: '?study1999=forest&fireLook=' + look } }
const { fireLook } = await import('../src/world/terrain/fireLook.ts')
delete globalThis.window
assert.equal(fireLook(), look)
const { applyPlanet } = await import('../src/world/planets.ts')
const { snapSeaLevel } = await import('../src/world/seaLevel.ts')
const { currentTerrainSettings } = await import('../src/world/terrain/settings.ts')
const { generateTerrain } = await import('../src/world/terrain/generate.ts')
const { HeightSampler, sealSeam } = await import('../src/world/terrain/sampler.ts')
const { fireSites, fireBaseGround, fireParents } = await import('../src/world/terrain/fireFlora/layout.ts')
const { plantGrottos } = await import('./lib/plantGround.ts')
const { applyRealHoleOpenings } = await import('../src/world/terrain/caves/realHoles.ts')
const { GroundCover, fireFloorReach, MAX_PLANT_HEIGHT, plantTop } = await import('../src/world/terrain/groundcover.ts')
const { presetFor } = await import('../src/core/quality.ts')
const { params } = await import('../shared/params.ts')

const seed = Number(process.argv[2] ?? 982014), flat = process.argv[3] === 'flat'
const [cx, cz] = seed === 255104 ? [-421.412, -880.648] : [370.139, -958.984]
applyPlanet('volcanic', seed)
snapSeaLevel()
const d = generateTerrain(seed, { ...currentTerrainSettings(), study1999: 'forest' })
sealSeam(d)
applyRealHoleOpenings(d)
if (flat) {
  d.heights.fill(15)
  d.roadDist.fill(999)
  d.fireSoil.fill(255)
  d.fireCountry.corridors = []
  d.lava.rivers = []
  d.lava.pools = []
  d.lava.lake = null
}
const sampler = new HeightSampler(d), camera = new THREE.PerspectiveCamera()
if (!flat) {
  const { liquid, banks } = fireBaseGround(sampler)
  fireSites(sampler, liquid, banks, undefined, { grottos: plantGrottos(sampler, liquid) })
  assert.ok(fireParents(d)?.length, 'Missing canopy for the ground plants')
}
const scene = new THREE.Scene()
let cover
for (const [profile, level] of [['mobile', 2], ['desktop', 2], ['desktop', 3], ['desktop', 4]]) {
  const preset = presetFor(level, profile)
  params.set('gfx.profile', profile === 'mobile' ? 1 : 2, 'preset')
  for (const [name, value] of Object.entries(preset)) if (name.startsWith('cover.')) params.set(name, value, 'preset')
  const reach = fireFloorReach(preset['cover.reach'], profile === 'mobile')
  const counts = []
  let nearest = Infinity, tallest = 0
  for (let i = 0; i < (flat ? 64 : 8); i++) {
    const x = cx + 4.5 * i, z = cz + 2 * i
    camera.position.set(x, sampler.heightAt(x, z) + 1.4, z)
    cover ??= new GroundCover(scene, sampler, camera, () => 1, null, undefined, true)
    cover.sliceMs = Infinity
    cover.update()
    const layers = cover.layers.filter(l => l.spec.fireFloor)
    assert.equal(layers.length, 2)
    let triangles = 0
    for (const layer of layers) for (const forms of layer.batches) {
      for (const batch of [forms.close, forms.near, forms.far]) {
        if (!batch?.drawn) continue
        const g = batch.shape, height = plantTop(g)
        triangles += batch.drawn * (g.index?.count ?? g.attributes.position.count) / 3
        for (let j = 0; j < batch.drawn; j++) {
          if (batch === forms.far) nearest = Math.min(nearest,
            Math.hypot(batch.originArr[j * 3] - x, batch.originArr[j * 3 + 2] - z))
          tallest = Math.max(tallest, height * batch.paramArr[j * 4 + 1])
        }
      }
    }
    counts.push(triangles)
  }
  const peak = Math.max(...counts)
  console.log(JSON.stringify({ seed, look, flat, profile, level, reach: +(.95 * 240 * reach).toFixed(2),
    parked: counts[0], peak, tallest: +tallest.toFixed(3), nearest: +nearest.toFixed(2) }))
  assert.ok(peak > 0 && tallest <= MAX_PLANT_HEIGHT + .00001)
}
cover.dispose()
