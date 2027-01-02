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
const { PuddleField, PUDDLE_N, PUDDLE_CELL } = await import('../src/world/terrain/vegBlend.ts')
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
  // Estimate plan coverage by the measured crown discs, never by their
  // summed areas. Count bare gaps once. This is an upper bound on leaf area.
  const cells = new Map()
  for (const root of roots) {
    const key = Math.floor((x + root.dx) / 4) + '/' + Math.floor((z + root.dz) / 4)
    if (!cells.has(key)) cells.set(key, [])
    cells.get(key).push(root)
  }
  const groups = [...cells.values()].filter(g => g.length >= 5 && g.every(r => r.distance < 21))
  const cover = groups.map(g => {
    const minX = Math.min(...g.map(r => r.dx - r.radius)), maxX = Math.max(...g.map(r => r.dx + r.radius))
    const minZ = Math.min(...g.map(r => r.dz - r.radius)), maxZ = Math.max(...g.map(r => r.dz + r.radius))
    let hit = 0, total = 0
    for (let x = minX + .05; x < maxX; x += .1) for (let z = minZ + .05; z < maxZ; z += .1) {
      total++
      if (g.some(r => (x-r.dx)**2 + (z-r.dz)**2 <= r.radius**2)) hit++
    }
    return Math.round(100 * hit / total)
  }).sort((a,b) => a-b)
  return { roots: roots.length, mixed, same, tooClose, nearestCm,
    near12: roots.filter(r => r.distance <= 12).length, groups: groups.length,
    maxGroup: Math.max(0,...groups.map(g => g.length)), medianDiscCover: cover[cover.length >> 1] }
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
// Turn the actual draw list through a full circle, including small
// turns that reuse the previous upload. Any root inside the frustum and
// still in range must be submitted, whatever the previous heading.
function checkTurns(cover, camera, layers) {
  const layer = layers.find(l => l.spec.fireFloor === 'drift')
  const frustum = new THREE.Frustum(), point = new THREE.Vector3()
  let checked = 0, missing = 0, peak = 0
  const n = layer.spec.n * layer.spec.spacing / 2 * params.get('cover.reach').value
  let cutRoots = 0, cutMisses = 0
  // The chase camera and link camera run after the planting update.
  // Include an abrupt reverse on the last frame, with no settling draws.
  for (let i = 0; i <= 121; i++) {
    const a = i === 121 ? Math.PI : i * Math.PI / 60
    cover.update()
    const {x,y,z} = camera.position
    camera.lookAt(x + Math.sin(a), y - .08, z + Math.cos(a))
    camera.updateMatrixWorld()
    cover.renderUpdate()
    frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    const submitted = new Set()
    let cost = 0
    for (const l of layers) for (const b of l.allBatches) {
      cost += b.drawn * (b.shape.index?.count ?? b.shape.attributes.position.count) / 3
      if (l === layer) for (let j = 0; j < b.drawn; j++)
        submitted.add(b.originArr[3*j] + '/' + b.originArr[3*j + 2])
    }
    peak = Math.max(peak, cost)
    for (const s of layer.activeSlots.subarray(0,layer.activeCount)) {
      point.fromArray(layer.slotOrigin, 3*s)
      const end = n * (.81 + .14 * ((layer.slotParam[s*4] * 1.37) % 1))
      if (point.distanceTo(camera.position) >= end || !frustum.containsPoint(point)) continue
      checked++
      if (i === 121) cutRoots++
      if (!submitted.has(point.x + '/' + point.z)) {
        missing++
        if (i === 121) cutMisses++
      }
    }
  }
  console.log(JSON.stringify({ checked, missing, peak, cutRoots, cutMisses }))
  assert.ok(checked > 0 && missing === 0 && cutRoots > 0)
}

// Time only the late CPU refresh after the camera moves, excluding
// earlier planting, camera work and GPU submission. Ten full turns.
function turnCost(cover, camera, step) {
  const frames = 360 / step
  const ms = new Float64Array(frames * 10)
  const saved = camera.quaternion.clone(), {x,y,z} = camera.position
  const buffer = cover.mergedDraw.plants
  let total = 0, changed = 0
  for (let i = -frames; i < ms.length; i++) {
    cover.update(1 / 60)
    const angle = Math.PI * i * step / 180
    camera.lookAt(x + Math.sin(angle),y - .08,z + Math.cos(angle))
    camera.updateMatrixWorld()
    buffer.clearUpdateRanges()
    const start = performance.now()
    cover.renderUpdate()
    const elapsed = performance.now() - start
    if (i < 0) continue
    if (buffer.updateRanges.length) changed++
    ms[i] = elapsed
    total += elapsed
  }
  ms.sort()
  console.log(JSON.stringify({ step, frames:ms.length, changed, cpuMeanMs:total / ms.length,
    cpuMedianMs:ms[ms.length / 2], cpuP95Ms:ms[Math.floor(.95 * ms.length)] }))
  camera.quaternion.copy(saved)
  camera.updateMatrixWorld()
  cover.renderUpdate()
}

// Count the actual ranges offered to the merged WebGPU plant buffer,
// before the backend combines any writes. Exclude shader uniforms and
// the other cover layers. Use a fixed path so repeat runs agree.
function uploads(cover, camera, layers, turn) {
  const m = cover.mergedDraw, buffer = m.plants
  const drift = layers.find(l => l.spec.fireFloor === 'drift')
  const slots = drift.allBatches.map(b => m.batches.indexOf(b))
  const starts = slots.map(i => m.plantAt[i] * 16)
  const reusable = new Map()
  const saved = camera.position.clone(), angle = camera.quaternion.clone()
  const trace = { kind: turn ? 'turn360' : 'drive20m', frames: 60, changes: 0, writes: 0, bytes: 0, peakBytes: 0 }
  for (let frame = 0; frame <= 60; frame++) {
    buffer.clearUpdateRanges()
    cover.update(1 / 60)
    const a = turn ? frame * Math.PI / 30 : 0
    const x = saved.x, z = saved.z + (turn ? 0 : frame / 3)
    const y = sampler.heightAt(x,z) + 1.4
    camera.position.set(x,y,z)
    camera.lookAt(x + Math.sin(a),y - .08,z + Math.cos(a))
    camera.updateMatrixWorld()
    cover.renderUpdate()
    m.layOutFor(camera)
    if (!frame) continue
    let bytes = 0
    for (const range of buffer.updateRanges) {
      if (!starts.includes(range.start)) continue
      if (reusable.has(range.start)) assert.equal(range, reusable.get(range.start), 'Plant upload range was allocated again')
      else reusable.set(range.start, range)
      bytes += range.count * buffer.array.BYTES_PER_ELEMENT
      trace.writes++
    }
    if (bytes) trace.changes++
    trace.bytes += bytes
    trace.peakBytes = Math.max(trace.peakBytes, bytes)
  }
  console.log(JSON.stringify(trace))
  camera.position.copy(saved)
  camera.quaternion.copy(angle)
  camera.updateMatrixWorld()
  cover.update(0)
}
const scene = new THREE.Scene()
let cover
for (const [profile, level] of [['mobile', 2], ['desktop', 2], ['desktop', 3], ['desktop', 4]]) {
  const preset = presetFor(level, profile)
  params.set('gfx.profile', profile === 'mobile' ? 1 : 2, 'preset')
  for (const [name, value] of Object.entries(preset)) if (name.startsWith('cover.')) params.set(name, value, 'preset')
  const reach = fireFloorReach(preset['cover.reach'], profile === 'mobile')
  const counts = [], views = []
  let nearest = Infinity, tallest = 0
  for (let i = 0; i < (flat ? 64 : grove ? 2 : 8); i++) {
    const x = grove ? cx : cx + 4.5 * i, z = cz + (grove ? -15 : 2) * i
    camera.position.set(x, sampler.heightAt(x, z) + 1.4, z)
    camera.fov = grove && i ? 63 : 70
    camera.aspect = profile === 'mobile' ? 844 / 390 : 16 / 9
    camera.lookAt(x, camera.position.y - (grove && i ? .1 : 0), z + 1)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    cover ??= new GroundCover(scene, sampler, camera, () => 1, null, undefined, true)
    cover.sliceMs = Infinity
    cover.update()
    const layers = cover.layers.filter(l => l.spec.fireFloor)
    assert.equal(layers.length, 2)
    let triangles = 0, submitted12 = 0, front12 = 0, inView12 = 0
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4()
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const zones = { ahead: 0, sides: 0, behind: 0, outer: 0, distant: 0 }
    const shapes = layers.map(() => 0)
    for (const layer of layers) for (const forms of layer.batches) {
      for (const batch of [forms.close, forms.near, forms.far]) {
        if (!batch?.drawn) continue
        const g = batch.shape, height = plantTop(g)
        triangles += batch.drawn * (g.index?.count ?? g.attributes.position.count) / 3
        for (let j = 0; j < batch.drawn; j++) {
          const dx = batch.originArr[j * 3] - x, dz = batch.originArr[j * 3 + 2] - z
          const cost = (g.index?.count ?? g.attributes.position.count) / 3
          shapes[layers.indexOf(layer)] += cost
          const zone = batch === forms.far ? 'distant' : dx * dx + dz * dz > 144 ? 'outer'
            : dz < 0 ? 'behind' : Math.abs(dx) < dz ? 'ahead' : 'sides'
          zones[zone] += cost
          if (dx * dx + dz * dz <= 144) {
            submitted12++
            if (Math.abs(dx) < dz) front12++
            const root = new THREE.Vector3(x + dx, batch.originArr[j * 3 + 1], z + dz)
            const band = layer.spec.n * layer.spec.spacing / 2
              * (layer.spec.fireFloor === 'stand' ? reach : preset['cover.reach'])
            const end = (.81 + .14 * ((batch.paramArr[4 * j] * 1.37) % 1)) * band
            if (frustum.containsPoint(root) && camera.position.distanceTo(root) < end) inView12++
          }
          if (batch === forms.far) nearest = Math.min(nearest,
            Math.hypot(batch.originArr[j * 3] - x, batch.originArr[j * 3 + 2] - z))
          tallest = Math.max(tallest, height * batch.paramArr[j * 4 + 1])
        }
      }
    }
    // Draw the same rows with and without the two layers. Keep the
    // full count too, for backends that cannot skip hidden sectors.
    const m = cover.mergedDraw
    let rendered = triangles
    if (m) {
      const batches = layers.flatMap(l => l.allBatches).filter(b => b.shown)
      m.layOutFor(camera)
      const vertices = m.drawnVertices
      for (const b of batches) b.setLayerVisible(false)
      m.layOutFor(camera)
      rendered = (vertices - m.drawnVertices) / 3
      for (const b of batches) b.setLayerVisible(true)
    }
    counts.push(triangles)
    views.push(rendered)
    if (grove) {
      const spacing = rootSpacing(layers, x, z)
      // Isolate the shade left by these two layers. Disabled cover would
      // otherwise read the shadows of trees as evidence of contact.
      const field = new PuddleField()
      field.begin(x, z)
      for (const layer of layers) layer.shadeGround(field, cover.cover, camera.position.y)
      const shadeM2 = field.data.filter(v => v >= 128).length * PUDDLE_CELL ** 2
      assert.equal(field.data.length, PUDDLE_N ** 2)
      field.texture.dispose()
      console.log(JSON.stringify({ seed, profile, level, x, z, triangles, rendered, submitted12, front12, inView12, zones, shapes, shadeM2: +shadeM2.toFixed(1), ...spacing }))
      assert.equal(spacing.tooClose, 0)
      if (profile === 'mobile' && process.env.FIRE_TURNS) {
        checkTurns(cover, camera, layers)
        turnCost(cover, camera, 3)
        turnCost(cover, camera, 6)
        uploads(cover, camera, layers, true)
        uploads(cover, camera, layers, false)
      }
    }
  }
  const peak = Math.max(...counts)
  console.log(JSON.stringify({ seed, look, flat, profile, level, reach: +(.95 * 240 * reach).toFixed(2),
    parked: counts[0], peak, drawPeak: Math.max(...views), tallest: +tallest.toFixed(3), nearest: +nearest.toFixed(2) }))
  assert.ok(peak > 0 && tallest <= MAX_PLANT_HEIGHT + .00001)
}
cover.dispose()
