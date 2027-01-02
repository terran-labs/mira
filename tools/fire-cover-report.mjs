/** Count every plant triangle before sector culling, including the driver’s
 * blind side. Run with node --import tsx tools/fire-cover-report.mjs [seed] [flat|grove].
 * The flat fixture replaces every slope with dry soil at the most fertile height.
 * The grove measures crown spacing at both parked Buggy cameras on 982014.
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
const grove = process.argv[3] === 'grove'
if (grove) assert.equal(seed, 982014)
const [cx, cz] = grove ? [-163, 564] : seed === 255104 ? [-421.412, -880.648] : [370.139, -958.984]

// Use all planted roots, including those just behind the camera. Measure
// each crown at its widest detail level and apply its actual planted scale.
function rootSpacing(layers, x, z) {
  const names = [['fern','horsetail','cycad','rosette','moss'], ['fern','moss','rosette']]
  const roots = []
  for (const [i, layer] of layers.entries()) {
    const radii = layer.batches.map(forms => {
      let radius = 0
      for (const batch of [forms.close, forms.near, forms.far]) {
        if (!batch) continue
        const p = batch.shape.attributes.position
        for (let k = 0; k < p.count; k++) radius = Math.max(radius, Math.hypot(p.getX(k), p.getZ(k)))
      }
      return radius
    })
    for (const s of layer.activeSlots.subarray(0, layer.activeCount)) {
      const dx = layer.slotOrigin[3 * s] - x, dz = layer.slotOrigin[3 * s + 2] - z
      const distance = Math.hypot(dx, dz), shape = layer.slotShape[s]
      if (distance <= 24) roots.push({ dx, dz, distance, kind: names[i][shape],
        radius: radii[shape] * layer.slotParam[4 * s + 1], nearest: Infinity })
    }
  }
  let mixed = 0, same = 0, tooClose = 0
  for (let i = 0; i < roots.length; i++) for (let j = i + 1; j < roots.length; j++) {
    const a = roots[i], b = roots[j]
    const dx = a.dx - b.dx, dz = a.dz - b.dz
    const distance = Math.sqrt(dx * dx + dz * dz)
    a.nearest = Math.min(a.nearest, distance)
    b.nearest = Math.min(b.nearest, distance)
    if (distance >= .6 * (a.radius + b.radius)) continue
    if (a.kind === b.kind) same++
    else mixed++
    if (a.kind !== b.kind || !['fern', 'moss'].includes(a.kind) || distance < .4 * (a.radius + b.radius)) tooClose++
  }
  // Do not bias the percentiles with missing neighbours beyond the disc.
  const gaps = roots.filter(r => r.distance < 21).map(r => r.nearest).sort((a, b) => a - b)
  const nearestCm = [.1,.5,.9].map(p => Math.round(100 * gaps[Math.floor(p * gaps.length)]))
  return { roots: roots.length, mixed, same, tooClose, nearestCm }
}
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
  for (let i = 0; i < (flat ? 64 : grove ? 2 : 8); i++) {
    const x = grove ? cx : cx + 4.5 * i, z = cz + (grove ? -15 : 2) * i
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
    if (grove) {
      const spacing = rootSpacing(layers, x, z)
      console.log(JSON.stringify({ seed, profile, level, x, z, triangles, ...spacing }))
      assert.equal(spacing.tooClose, 0)
    }
  }
  const peak = Math.max(...counts)
  console.log(JSON.stringify({ seed, look, flat, profile, level, reach: +(.95 * 240 * reach).toFixed(2),
    parked: counts[0], peak, tallest: +tallest.toFixed(3), nearest: +nearest.toFixed(2) }))
  assert.ok(peak > 0 && tallest <= MAX_PLANT_HEIGHT + .00001)
}
cover.dispose()
