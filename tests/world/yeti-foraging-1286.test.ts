import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { drain } from '../../src/core/sliced'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { hourWhere } from '../../src/world/sky/hourWhere'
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
import { syncSnowIndents } from '../../src/world/terrain/snowIndents'
import { addFootprints, footprintSteps, foragingTrails } from '../../src/world/yetiCamp/footprints'
import { buildStages } from '../lib/shaderScope'

function publicMeadow() {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const plants = planGlacialFlora(sampler).map(glacialFootprint)
  const ctx = { data, sampler, plants, liquidHeightAt: () => SEA_LEVEL }
  const plans = planResidents(data, sampler, 1, undefined, undefined, plants)
  return { ctx, hall: plans.hall, campRest: plans.campRest!, harp: plans.harp, homeX: plans.yeti!.x, syncCamp: plans.syncCamp!, site: plans.gathering!, plan: plans.yetiPlan, members: plans.yeti!.group.members }
}

let meadow: ReturnType<typeof publicMeadow>
beforeAll(() => { meadow = publicMeadow() })

it('leaves the walkers’ own footprints in both directions and stops at the leaves', () => {
  const { ctx, site, plan, members } = meadow
  const { data, plants } = ctx
  const { hearth: h, approach: a } = site
  const delta = (x: number, y: number) => wrapDelta(x, y, data.size)
  const trails = foragingTrails(ctx, site, members)
  const camp = new THREE.Group()
  const off = { ...data, settings: { ...data.settings, look: 2 } }
  expect(addFootprints(camp, { ...ctx, data: off }, site, members, true)).toBeUndefined()
  expect(camp.children).toHaveLength(0)

  // Check the actual mesh, including the toe edge. A clear path centre can
  // still leave a print underneath a sitter after the alternating offsets.
  const layer = addFootprints(camp, ctx, site, members, true, undefined, { hall: meadow.hall })!
  try {
    const p = (camp.children[0] as THREE.Mesh).geometry.getAttribute('position')
    expect(p.count / 12).toBeLessThanOrEqual(245)
    const nearby = plants.filter(b => Math.hypot(delta(h.x, b.x), delta(h.z, b.z)) < 65)
    let nearest = Infinity, bloomGap = Infinity
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i)
      const wx = h.x + x * a.z + z * a.x, wz = h.z - x * a.x + z * a.z
      for (const b of nearby) {
        const gap = Math.hypot(delta(wx, b.x), delta(wz, b.z)) - b.reach
        nearest = Math.min(nearest, gap)
        if (!b.trunkRadius) bloomGap = Math.min(bloomGap, gap)
      }
      site.seats.forEach((seat, j) => {
        nearest = Math.min(nearest, Math.hypot(delta(wx, seat.x), delta(wz, seat.z)) - coatRadius(j))
      })
    }
    expect(nearest).toBeGreaterThan(0)
    expect(bloomGap).toBeLessThan(2)
    const printed = (s: { x: number; z: number }) => {
      for (let i = 4; i < p.count; i += 12) {
        if (Math.hypot(p.getX(i) - s.x, p.getZ(i) - s.z) < .0001) return true
      }
      return false
    }
    // Every printed heel must belong to a planted foot. An invented circle
    // at a picking stop would leave extra prints beyond the end of the walk.
    for (let i = 4; i < p.count; i += 12) {
      const x = p.getX(i), z = p.getZ(i)
      const trail = trails.find(t => t.steps.some(s => Math.hypot(x - s.x, z - s.z) < .0001))
      expect(trail).toBeDefined()
      const hall = meadow.hall
      if (!hall?.trip.active || !hall.trip.includes(members.indexOf(trail!.member))) continue
      // Even the toes of a visitor must stay off the roof and the cut entrance.
      for (let j = i - 4; j < i + 8; j++) {
        const wx = h.x + p.getX(j) * a.z + p.getZ(j) * a.x
        const wz = h.z - p.getX(j) * a.x + p.getZ(j) * a.z
        expect(hall.access.inside(wx, wz)).toBe(false)
        expect(hall.access.floorAt(wx, wz)).toEqual(ctx.sampler.heightAt(wx, wz))
      }
    }
    // Compare with the live animation at room time. Checking only distance
    // to the centreline would miss a swapped foot or an adult stride on a child.
    const group = plan.groups[0], pose = newCreaturePose(2)
    for (const [index, member] of members.entries()) {
      const paths = new Set(member.legs.filter(l => !l.still).map(l => l.path))
      const walks = trails.filter(t => t.member === member)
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

it('shows tracks when the clock starts after opening at a stopped dusk', () => {
  const { ctx, site, members, homeX, syncCamp } = meadow
  const day = sunDayLength.value, hour = sunTimeOfDay.value
  const camp = new THREE.Group()
  let layer: ReturnType<typeof addFootprints>
  try {
    params.set(sunDayLength.def.id, 0)
    sunTimeOfDay.value = (19 - (hourWhere(homeX, ctx.data.size) - hour) + 24) % 24
    syncCamp()
    const walks = foragingTrails(ctx, site, members)
    const player = meadow.harp!.player
    expect(walks.map(w => w.path)).toEqual([player.out.path, player.back.path])
    layer = addFootprints(camp, ctx, site, members, true, undefined, meadow)
    const mesh = camp.children[0] as THREE.Mesh
    layer!.update(0, camp.position, 0)
    expect(mesh.visible).toBe(false)
    expect(mesh.geometry.drawRange.count).toBe(0)
    const prepared = mesh.geometry
    layer!.update(0, camp.position, walks[0].end)
    expect(mesh.visible).toBe(true)
    const outward = mesh.geometry.drawRange.count
    expect(outward).toBeGreaterThan(0)
    layer!.update(0, camp.position, walks[1].end)
    expect(mesh.geometry).toBe(prepared)
    expect(mesh.geometry.drawRange.count).toBeGreaterThan(outward)
    expect(mesh.geometry.drawRange.count).toBe(mesh.geometry.index!.count)
    params.set(sunDayLength.def.id, 1200)
    layer!.update(0, camp.position)
    expect(camp.children).toHaveLength(1)
    expect(mesh.visible).toBe(true)
    expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(0)
  } finally {
    layer?.dispose()
    sunTimeOfDay.value = hour
    params.set(sunDayLength.def.id, day)
    syncCamp()
  }
})

it('leaves the same prints and snow dents when the room shortens the day while the camp is being built', () => {
  const { ctx, site, members, syncCamp } = meadow
  const original = sunDayLength.value
  function snow(day: number) {
    params.set(sunDayLength.def.id, day)
    syncCamp()
    const work = footprintSteps(new THREE.Group(), ctx, site, members, true, undefined, meadow)
    work.next()
    params.set(sunDayLength.def.id, 360)
    const layer = drain(work)!
    try {
      return {
        prints: layer.mesh.geometry.getAttribute('position').array,
        dents: syncSnowIndents(site.hearth.x, site.hearth.z, ctx.data.size),
      }
    } finally { layer.dispose() }
  }
  try {
    expect(snow(1620)).toEqual(snow(360))
  } finally {
    params.set(sunDayLength.def.id, original)
    syncCamp()
  }
})

it('drops cancelled walks when the room supplies a shorter day after camp construction', () => {
  const { ctx, site, members, syncCamp } = meadow
  const original = sunDayLength.value
  const camp = new THREE.Group()
  const setDay = (seconds: number) => params.set(sunDayLength.def.id, seconds)
  setDay(1620)
  syncCamp()
  const layer = addFootprints(camp, ctx, site, members, true, undefined, { syncCamp, hall: meadow.hall })!
  const mesh = camp.children[0] as THREE.Mesh
  const positions = () => mesh.geometry.getAttribute('position').array
  const before = positions()
  try {
    setDay(360)
    const settled = positions()
    expect(settled).not.toEqual(before)
    const reference = new THREE.Group()
    const short = addFootprints(reference, ctx, site, members, true, undefined, { hall: meadow.hall })!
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
  const { members, site: { hearth } } = meadow
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!), { resolution: 65 })
  const site = { seats: [], hearth: { ...hearth, y: 12 }, approach: { x: .6, z: .8 }, seed: data.seed }
  const camp = new THREE.Group()
  camp.position.set(hearth.x, 12, hearth.z)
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
      // The walk to the hall extends past the fade distance. Approach
      // each strip before checking that it follows a clipmap change.
      const wx = hearth.x + .8*x + .6*z, wz = hearth.z - .6*x + .8*z
      if (i % 12 === 0) layer.update(0, new THREE.Vector3(wx, 12, wz))
      const bias = p.getY(i) + 12 - heightAt(wx, wz)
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
