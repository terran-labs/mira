import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { sunDayLength } from '../../src/world/sky/dayParams'
import { wrapDelta } from '../../shared/wrap'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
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

function publicMeadow() {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const plants = planGlacialFlora(sampler).map(glacialFootprint)
  const ctx = { data, sampler, plants, liquidHeightAt: () => SEA_LEVEL }
  const plans = planResidents(data, sampler, 1, undefined, undefined, plants)
  return { ctx, syncCamp: plans.syncCamp!, site: plans.gathering!, plan: plans.yetiPlan, members: plans.yeti!.group.members }
}

let meadow: ReturnType<typeof publicMeadow>
beforeAll(() => { meadow = publicMeadow() })

it('leaves the walkers’ own footprints in both directions and circles flowers at their stops', () => {
  const { ctx, site, plan, members } = meadow
  const { data, plants } = ctx
  const { hearth: h, approach: a } = site
  const delta = (x: number, y: number) => wrapDelta(x, y, data.size)
  const trails = foragingTrails(ctx, site, members)
  const trips = trails.filter(t => t.target)
  expect(trips.length).toBeGreaterThan(0)
  for (const { steps, target, path } of trips) {
    const { x, z } = target!
    const wx = h.x + x * a.z + z * a.x, wz = h.z - x * a.x + z * a.z
    const bloom = plants.find(p => Math.hypot(delta(wx, p.x), delta(wz, p.z)) < .001)!
    expect(bloom.trunkRadius).toBe(0)
    expect(Math.hypot(delta(wx, path.x[path.n - 1]), delta(wz, path.z[path.n - 1]))).toBeLessThan(bloom.reach + 2)
    expect(steps.every((s, i) => !i || s.side === -steps[i - 1].side)).toBe(true)
  }
  const camp = new THREE.Group()
  const off = { ...data, settings: { ...data.settings, look: 2 } }
  expect(addFootprints(camp, { ...ctx, data: off }, site, members, true)).toBeUndefined()
  expect(camp.children).toHaveLength(0)

  // Check the actual mesh, including the toe edge. A clear path centre can
  // still leave a print underneath a sitter after the alternating offsets.
  const layer = addFootprints(camp, ctx, site, members, true)!
  try {
    const p = (camp.children[0] as THREE.Mesh).geometry.getAttribute('position')
    expect(p.count / 12).toBeLessThanOrEqual(245)
    let nearest = Infinity
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i)
      const wx = h.x + x * a.z + z * a.x, wz = h.z - x * a.x + z * a.z
      site.seats.forEach((seat, j) => {
        nearest = Math.min(nearest, Math.hypot(delta(wx, seat.x), delta(wz, seat.z)) - coatRadius(j))
      })
    }
    expect(nearest).toBeGreaterThan(0)
    const printed = (s: { x: number; z: number }) => {
      for (let i = 4; i < p.count; i += 12) {
        if (Math.hypot(p.getX(i) - s.x, p.getZ(i) - s.z) < .0001) return true
      }
      return false
    }
    // Check the loop that actually survived the snow and overlap filters.
    for (const { target, steps } of trips) {
      const around = steps.filter(printed)
      const quadrants = around.map(s => Number(s.x < target!.x) + 2 * Number(s.z < target!.z))
      expect(new Set(quadrants).size).toBe(4)
    }
    // Compare with the live animation at room time. Checking only distance
    // to the centreline would miss a swapped foot or an adult stride on a child.
    const group = plan.groups[0], pose = newCreaturePose(2)
    for (const [index, member] of members.entries()) {
      const paths = new Set(member.legs.filter(l => !l.still).map(l => l.path))
      const walks = trails.filter(t => t.member === member && !t.target)
      expect(walks.length).toBe(paths.size)
      for (const { path, steps } of walks) {
        const leg = member.legs.find(l => l.path === path)!
        const feet = []
        for (let t = 0; t < leg.pre + leg.move + leg.post; t += .1) {
          creaturePose(plan, 0, index, leg.start - group.phase + t, () => 0, pose)
          for (const [j, foot] of pose.feet.entries()) if (foot.stance) {
            feet.push({ x: foot.x, z: foot.z, side: Math.sign(member.spec.species.legs[j].footZ) })
          }
        }
        const visible = steps.filter(printed)
        expect(visible.length).toBeGreaterThan(0)
        for (const s of visible) {
          const x = h.x + s.x * a.z + s.z * a.x, z = h.z - s.x * a.x + s.z * a.z
          expect(s.scale).toBe(member.spec.scale)
          expect(feet.some(f => f.side === s.side && Math.hypot(delta(x, f.x), delta(z, f.z)) < .001)).toBe(true)
        }
      }
    }
  } finally { layer.dispose() }
})

it('drops cancelled walks when the room supplies a shorter day after camp construction', () => {
  const { ctx, site, members, syncCamp } = meadow
  const original = sunDayLength.value
  const camp = new THREE.Group()
  const setDay = (seconds: number) => params.set(sunDayLength.def.id, seconds)
  setDay(1620)
  syncCamp()
  const layer = addFootprints(camp, ctx, site, members, true, undefined, syncCamp)!
  const mesh = camp.children[0] as THREE.Mesh
  const positions = () => mesh.geometry.getAttribute('position').array
  const before = positions()
  try {
    setDay(1035)
    const settled = positions()
    expect(settled).not.toEqual(before)
    const reference = new THREE.Group()
    const short = addFootprints(reference, ctx, site, members, true)!
    try {
      expect(settled).toEqual((reference.children[0] as THREE.Mesh).geometry.getAttribute('position').array)
    } finally { short.dispose() }
    setDay(0)
    expect(positions()).toBe(settled)
  } finally {
    layer.dispose()
    setDay(original)
    syncCamp()
  }
})

it.each([true, false])('follows drawn snow in one mesh with no texture sampling (WebGPU %s)', webgpu => {
  const { members } = meadow
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!), { resolution: 65 })
  const site = { seats: [], hearth: { x: -580.5, y: 12, z: -199.48 }, approach: { x: .6, z: .8 }, seed: data.seed }
  const camp = new THREE.Group()
  camp.position.set(-580.5, 12, -199.48)
  let lift = 0
  const heightAt = (x: number, z: number) => 12 + .08 * (x - site.hearth.x) - .09 * (z - site.hearth.z) + lift
  data.heights.fill(12)
  const ctx = { data, sampler: new HeightSampler(data), liquidHeightAt: () => SEA_LEVEL,
    drawnGround: { heightAt, patchAt: () => true } }
  expect(addFootprints(camp, { ...ctx, liquidHeightAt: () => 15 }, site, members, webgpu)).toBeUndefined()
  expect(camp.children).toHaveLength(0)
  const layer = addFootprints(camp, ctx, site, members, webgpu)!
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
