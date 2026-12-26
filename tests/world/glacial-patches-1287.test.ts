import { expect, it, vi } from 'vitest'
import { Camera, InstancedMesh, Matrix4, Scene } from 'three/webgpu'
import { MAX_ROOM_PLAYERS } from '../../shared/protocol'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { campArrivalSlots, meetCampApproach, MEET_CAMERA_BACK } from '../../src/world/creatures/meet'
import { plantClearance } from '../../src/world/creatures/plantClearance'
import { AstraFloraPhysics } from '../../src/world/terrain/astraFloraPhysics'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { GlacialFlora } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { FESTIVE_CAMP_LAYOUT } from '../../src/world/yetiCamp/celebration'
import { campClearing } from '../../src/world/yetiCamp/life/site'
import { nearestImage, wrapDelta } from '../../shared/wrap'
import { glacialFissure } from '../../src/world/flora/glacialFissure'
import { glacialFieldPhases, sampleGlacialField } from '../../src/world/terrain/glacialFields'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain, SEA_LEVEL } from '../../src/world/terrain/generate'
import { GLACIAL_GROVE, planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

it('leaves drivable gaps between small groups of Glacial plants on the public meadow', () => {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  const plants = planGlacialFlora(new HeightSampler(data))
  const phases = glacialFieldPhases(data.seed)
  for (const p of plants) {
    if (sampleGlacialField(p.x, p.z, data.size, phases) >= .01) {
      expect(glacialFissure(p.x, p.z, data.size, phases)).toBe(false)
    }
  }
  // Use the public meadow even on branches that still choose the previous home.
  const meadow = plants.filter(p => Math.hypot(p.x + 580.5, p.z + 199.48) < 150)
  const arrival = meadow.filter(p => Math.hypot(p.x + 580.5, p.z + 199.48) < 40)
  expect(arrival.some(p => p.x < -580.5)).toBe(true)
  expect(arrival.some(p => p.x > -580.5)).toBe(true)
  const remaining = new Set(meadow)
  const distance = (p: typeof plants[number], q: typeof plants[number]) =>
    Math.hypot(wrapDelta(p.x, q.x, data.size), wrapDelta(p.z, q.z, data.size))
  let groups = 0
  for (const p of remaining) {
    remaining.delete(p)
    const group = [p]
    // Follow chains of neighbours so a thin bridge cannot join two patches.
    for (const member of group) for (const q of remaining) {
      if (distance(member, q) >= GLACIAL_GROVE.minRadius) continue
      group.push(q)
      remaining.delete(q)
    }
    expect(group.length).toBeLessThanOrEqual(GLACIAL_GROVE.maxPlants)
    for (const q of group) expect(distance(p, q)).toBeLessThanOrEqual(2 * GLACIAL_GROVE.maxRadius)
    if (group.length > 1) groups++
  }
  expect(groups).toBeGreaterThan(1)
  expect(planGlacialFlora(new HeightSampler({ ...data, settings: { ...data.settings, look: 2 } }))).toEqual([])
})

it.each([2, 33, 34])('keeps moved flowers out of the drive to the fire on ice %i', seed => {
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const ground = new HeightSampler(data)
  const plants = planGlacialFlora(ground).map(glacialFootprint)
  const site = planResidents(data, ground, 1, undefined, undefined, plants).gathering!
  expect(campClearing(data.size, plants)(site)).toBe(true)
})

it.each([526290, 1, 13])('keeps every arrival open and the same plants solid after rebuilding ice %i', seed => {
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const ground = new HeightSampler(data), camera = new Camera()
  const sites = vi.spyOn(AstraFloraPhysics.prototype, 'setSites')
  // A lobby entry defers the meshes. A rebuild replaces a live set.
  vi.stubGlobal('document', { querySelector: () => null })
  const flora = new GlacialFlora(new Scene(), ground, camera)
  function enter() {
    const plants = flora.plan.map(glacialFootprint)
    const site = planResidents(data, ground, 1, undefined, undefined, plants).gathering!
    const { hearth: h, approach: a } = site
    const up = { x: 0, y: 1, z: 0 }
    const terrain = {
      size: data.size, heightAt: (x: number, z: number) => ground.heightAt(x, z),
      upAt: (x: number, z: number) => ground.normalAt(x, z, up).y,
      liquidHeightAt: () => SEA_LEVEL, lavaAt: () => false,
      clear: plantClearance(data.size, plants, 'trunkRadius').circle,
    }
    const camp = { ...site, seated: true }
    const hero = meetCampApproach(camp, terrain)
    const starts = campArrivalSlots(camp, terrain, undefined, undefined, hero).slice(0, MAX_ROOM_PLAYERS)
    expect(starts.length).toBe(MAX_ROOM_PLAYERS)
    const crowns = plantClearance(data.size, plants, 'reach')
    const tents = [FESTIVE_CAMP_LAYOUT.leftTent, FESTIVE_CAMP_LAYOUT.rightTent]
    const targets = [h, ...site.seats, ...tents.map(({ x, z }) =>
      ({ x: h.x + x*a.z + z*a.x, z: h.z + z*a.z - x*a.x }))]
    for (const start of starts) {
      const dx = wrapDelta(h.x, start.x, data.size), dz = wrapDelta(h.z, start.z, data.size)
      const k = MEET_CAMERA_BACK / Math.hypot(dx, dz)
      for (const p of targets) expect(crowns.leg(start.x + dx*k, start.z + dz*k, p.x, p.z, 0)).toBe(true)
    }
    camera.position.set(h.x, h.y + 10, h.z)
    vi.unstubAllGlobals()
    flora.update()
    const pos = ({ x, y, z }: { x: number; y: number; z: number }) => [x, y, z]
    const [, trunks, springs] = sites.mock.calls.at(-1)!
    const solid = [...trunks, ...springs].map(pos).sort()
    expect(solid).toEqual(flora.plan.map(pos).sort())
    expect(flora.plan.map(glacialFootprint)).toEqual(plants)
    const matrix = new Matrix4(), drawn = []
    for (const mesh of flora.group.children) if (mesh instanceof InstancedMesh) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix)
        drawn.push(matrix.elements.slice(12, 15))
      }
    }
    expect(drawn.length).toBeGreaterThan(0)
    // A camera near the seam draws the closest tile copy of each collider.
    // Plant data and instance matrices each store single precision coordinates.
    const near = (v: number, eye: number) => Math.fround(nearestImage(Math.fround(v), eye, data.size))
    const positions = new Set(solid.map(([x, y, z]) => [near(x, h.x), Math.fround(y), near(z, h.z)].join()))
    for (const p of drawn) expect(positions.has(p.join())).toBe(true)
    return { drawn, solid, hearth: h }
  }
  try {
    const first = enter()
    flora.rebuild()
    expect(enter()).toEqual(first)
  } finally {
    vi.unstubAllGlobals()
    sites.mockRestore()
    flora.dispose()
  }
})
