import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { Arrival } from '../../src/world/creatures/arrival'
import { planMire } from '../../src/world/creatures/mireFauna/bank'
import { animateManatee, CIRCUIT, swim, swimmer } from '../../src/world/creatures/mireFauna/manateeRound'
import { poolSteps } from '../../src/world/creatures/mireFauna/manateeSite'
import { plantBedSteps } from '../../src/world/creatures/waft/plant'
import { planGarden } from '../../src/world/creatures/waft/route'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { drain } from '../../src/core/sliced'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { FAMILY_BONES, lengths, manateeBody, manateeSkeleton } from '../../src/world/creatures/mireFauna/manateeBody'

function rig(mobile: boolean) {
  const top = new T.Group(), far = new T.Group(), batch = new FaunaBatch()
  const animals = lengths.map((_, i) => manateeSkeleton(i))
  const material = new T.MeshStandardMaterial()
  top.add(far, ...animals.map(m => m.root))
  batch.standIn(top, material, material, false, FAMILY_BONES)
  for (const m of animals) drain(manateeBody(batch, far, m, mobile))
  batch.build(top, material, material, false)
  const meshes = top.children.filter((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh)
  function show(level: number) {
    far.userData.level = 2
    far.visible = level === 2
    for (const m of animals) m.root.userData.level = level
    batch.sync()
    top.updateMatrixWorld(true)
    return meshes.filter(m => m.visible)
  }
  return { animals, batch, show, dispose() { batch.dispose(); material.dispose() } }
}

it.each([true, false])('keeps four distinct bodies, paddle tips and flippers when changing detail, phone %s', mobile => {
  const family = rig(mobile)
  try {
    const p = new T.Vector3()
    family.animals.forEach(({root}, i) => { root.position.z = i * 5 })
    for (const level of [0, 1, 2]) {
      const boxes = lengths.map(() => new T.Box3())
      const visible = family.show(level)
      expect(visible.length).toBe(level === 2 ? 1 : 4)
      for (const mesh of visible) {
        expect(mesh.skeleton.bones.length).toBeLessThanOrEqual(32)
        const at = skinPlacer(mesh, new T.Matrix4())
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          at(i, p)
          boxes[Math.round(p.z / 5)].expandByPoint(p)
        }
      }
      boxes.forEach((box, i) => {
        const size = box.getSize(p)
        expect(Math.abs(size.x - lengths[i])).toBeLessThan(.08)
        expect(size.z / lengths[i]).toBeGreaterThan(.335)
        expect(size.y / lengths[i]).toBeGreaterThan(.29)
      })
    }
    console.info('Mire family', { mobile, triangles: family.batch.triangles, bones: FAMILY_BONES })
  } finally { family.dispose() }
})

const settings = settingsForRecipe(PLANETS.find(p => p.id === 'swamp')!)
function marsh(seed: number) {
  const sampler = new HeightSampler(sharedTerrain(seed, settings))
  const { data } = sampler, n = new T.Vector3()
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const level = () => 0
  const wild = buildGrottoLayout(data, ground, (x,z) => 1 - sampler.normalAt(x,z,n).y,
    level, (x,z) => ground(x,z) <= 0, 1, 0, .5)
  const garden = { layout: () => wild, plantGarden: () => true, tend() {}, lantern() {} }
  const ctx = { data, sampler, arrival: new Arrival(data, sampler), game: {} as Game, liquidHeightAt: level,
    grove: { waterAt: level, grottos: wild }, garden }
  const waft = drain(plantBedSteps(ctx, wild)) ?? planGarden(seed, settings.look, wild, ground, level)
  return { ctx, ground, waft }
}

it.each([562949, 373048, 1, 4242])('swims only in deep water away from the bank and garden on Mire %i', seed => {
  const { ctx, ground, waft } = marsh(seed)
  const bank = planMire(ctx)?.bank
  const start = performance.now()
  const home = drain(poolSteps(ctx, waft))
  if (!home) throw Error('no deep pool')
  const elapsed = performance.now() - start
  const at = swimmer()
  let water = Infinity, clear = Infinity
  for (let i = 0; i < lengths.length; i++) for (let t = 0; t < CIRCUIT; t += .25) {
    swim(at, home, i, t, [])
    const x = home.x + at.x, z = home.z + at.z
    water = Math.min(water, home.water - ground(x, z))
    for (const site of [bank, waft?.site, ...(waft?.caps ?? [])]) {
      if (site) clear = Math.min(clear, wrapDistance(x, z, site.x, site.z, home.size) - lengths[i] * .61)
    }
  }
  console.info('Feeding bed', { seed, ...home, water, clear, bank: !!bank, garden: !!waft, elapsed })
  expect(water).toBeGreaterThan(2)
  expect(clear).toBeGreaterThanOrEqual(25)
})

it('keeps the calf below its mother’s moving flipper and opens the valves at the surface', () => {
  const family = rig(false), { animals } = family
  const home = { x: 0, z: 0, water: 0, size: 2000, phase: 0 }
  const pose = swimmer(), at = new T.Vector3(), into = new T.Matrix4()
  let least = Infinity
  try {
    const [parent,,, calf] = family.show(0)
    const joints = parent.skeleton.bones
    const indices = parent.geometry.attributes.skinIndex
    const fin = Array.from({ length: indices.count }, (_, i) => i).filter(i =>
      [indices.getX(i), indices.getY(i)].some(j => ['arm1', 'elbow1', 'palm1'].includes(joints[j].name)))
    expect(fin.length).toBeGreaterThan(0)
    for (let frame = 0; frame <= 64; frame++) {
      const time = 12 + frame / 8
      for (const m of [animals[0], animals[3]]) {
        animateManatee(m, swim(pose, home, m.age, time, []), home, () => -4, () => 0)
        m.root.updateMatrixWorld(true)
      }
      const finAt = skinPlacer(parent, into), calfAt = skinPlacer(calf, into)
      let low = Infinity, high = -Infinity
      for (const i of fin) low = Math.min(low, finAt(i, at).y)
      for (let i = 0; i < calf.geometry.attributes.position.count; i++) high = Math.max(high, calfAt(i, at).y)
      least = Math.min(least, low - high)
    }
    console.info('Minimum flipper clearance', least)
    expect(least).toBeGreaterThan(0)
    const mother = animals[0]
    animateManatee(mother, swim(pose, home, 0, 48, []), home, () => -4, () => 0)
    mother.root.updateMatrixWorld(true)
    const bent = skinPlacer(parent, into)
    let top = -Infinity
    for (let i = 0; i < indices.count; i++) top = Math.max(top, bent(i, at).y)
    expect(top).toBeGreaterThan(0)
    expect(top).toBeLessThan(.09)
  } finally { family.dispose() }
})
