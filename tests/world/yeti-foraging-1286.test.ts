import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, SEA_LEVEL } from '../../src/world/terrain/generate'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { addFootprints, foragingTrails } from '../../src/world/yetiCamp/footprints'
import { buildStages } from '../lib/shaderScope'

it('leads the family around real blooms on public Glacial', () => {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const plants = planGlacialFlora(sampler).map(glacialFootprint)
  const ctx = { data, sampler, plants, liquidHeightAt: () => SEA_LEVEL }
  const site = planResidents(data, sampler, 1, undefined, undefined, plants).gathering!
  const { hearth: h, approach: a } = site
  const delta = (x: number, y: number) => wrapDelta(x, y, data.size)
  const trails = foragingTrails(ctx, site)
  expect(trails.some(t => t.target && t.steps[0].scale < 1)).toBe(true)
  const trips = trails.filter(t => t.target && t.steps[0].scale === 1)
  expect(trips.length).toBeGreaterThan(0)
  for (const { steps, target } of trips) {
    const { x, z } = target!
    const wx = h.x + x * a.z + z * a.x, wz = h.z - x * a.x + z * a.z
    expect(plants.some(p => !p.trunkRadius && Math.hypot(delta(wx, p.x), delta(wz, p.z)) < .001)).toBe(true)
    expect(steps.every((s, i) => !i || s.side === -steps[i - 1].side)).toBe(true)
    // A straight path ending beside the flower would leave a quadrant empty.
    const around = steps.filter(s => Math.hypot(s.x - x, s.z - z) < 14)
    expect(new Set(around.map(s => Number(s.x < x) + 2 * Number(s.z < z))).size).toBe(4)
  }
  const camp = new THREE.Group()
  const off = { ...data, settings: { ...data.settings, look: 2 } }
  expect(addFootprints(camp, { ...ctx, data: off }, site, true)).toBeUndefined()
  expect(camp.children).toHaveLength(0)

  // Check the actual mesh, including the toe edge. A clear path centre can
  // still leave a print underneath a sitter after the alternating offsets.
  const layer = addFootprints(camp, ctx, site, true)!
  try {
    const p = (camp.children[0] as THREE.Mesh).geometry.getAttribute('position')
    let nearest = Infinity, byFire = false
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i)
      if (Math.hypot(x, z) < 4) byFire = true
      const wx = h.x + x * a.z + z * a.x, wz = h.z - x * a.x + z * a.z
      for (const seat of site.seats) nearest = Math.min(nearest, Math.hypot(delta(wx, seat.x), delta(wz, seat.z)))
    }
    expect(byFire).toBe(true)
    expect(nearest).toBeGreaterThan(1.5)
  } finally { layer.dispose() }
})

it.each([true, false])('follows drawn snow in one mesh with no texture sampling (WebGPU %s)', webgpu => {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!), { resolution: 65 })
  const site = { seats: [], hearth: { x: -580.5, y: 12, z: -199.48 }, approach: { x: .6, z: .8 }, seed: data.seed }
  const camp = new THREE.Group()
  camp.position.set(-580.5, 12, -199.48)
  let lift = 0
  const heightAt = (x: number, z: number) => 12 + .08 * (x - site.hearth.x) - .09 * (z - site.hearth.z) + lift
  data.heights.fill(12)
  const ctx = { data, sampler: new HeightSampler(data), liquidHeightAt: () => SEA_LEVEL,
    drawnGround: { heightAt, patchAt: () => true } }
  expect(addFootprints(camp, { ...ctx, liquidHeightAt: () => 15 }, site, webgpu)).toBeUndefined()
  expect(camp.children).toHaveLength(0)
  const layer = addFootprints(camp, ctx, site, webgpu)!
  try {
    expect(camp.children).toHaveLength(1)
    const mesh = camp.children[0] as THREE.Mesh
    expect(Array.isArray(mesh.material)).toBe(false)
    expect(mesh.geometry.groups).toHaveLength(0)
    const p = mesh.geometry.getAttribute('position')
    expect(p.count).toBeGreaterThan(0)
    lift = .25
    layer.update(0, camp.position)
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i)
      const bias = p.getY(i) + 12 - heightAt(site.hearth.x + .8*x + .6*z, site.hearth.z - .6*x + .8*z)
      expect(bias).toBeGreaterThan(0)
      expect(bias).toBeLessThan(.01)
    }
    const { vertex, fragment } = buildStages(mesh, webgpu ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder)
    expect(vertex + fragment).not.toMatch(/:\s*sampler\b|uniform\s+\w*sampler\w*|\btextureSample\w*\b/)
    if (webgpu) expect(fragment).toContain('var<storage')
    layer.update(data.size, camp.position)
    expect(mesh.visible).toBe(false)
  } finally { layer.dispose() }
})
