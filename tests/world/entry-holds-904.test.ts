/**
 * The spring cave's hood and the grottos wait for their place in the entry (#904). The bugs this
 * would catch are ones a player meets: a hood still missing when the cover lifts, a vehicle set down
 * by a hood that is not there, and grottos left standing as the last world or setting had them.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createWorld, initPhysics } from '../../src/core/physics'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { generateTerrain } from '../../src/world/terrain/generate'
import { Grottos, worldGrottoSeed } from '../../src/world/terrain/Grottos'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  for (const p of [terrainCaves, worldGrottoSeed]) params.set(p.def.id, p.def.default)
})

function hoods(hidden: { now: boolean }) {
  applyPlanet('archipelago', 4)
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
  const world = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
  const caves = new SpringCaves(new THREE.Scene(), world, new HeightSampler(data), new THREE.PerspectiveCamera(), look, rock, true, true)
  caves.holdNearest = () => hidden.now
  // No hood is built for the camera's view either: place() has its own reason to build one.
  caves.setDrawDistance(0)
  // Far from every cave, so that only the hold decides.
  const size = data.size, away = (x: number, z: number) => Math.min(...data.caves!.map(c => {
    const dx = c.x - x, dz = c.z - z
    return Math.hypot(dx - size * Math.round(dx / size), dz - size * Math.round(dz / size)) - c.clearRadius
  }))
  let far = { x: 0, z: 0 }
  for (let x = 0; x < size; x += size / 24) for (let z = 0; z < size; z += size / 24) if (away(x, z) > away(far.x, far.z)) far = { x, z }
  expect(away(far.x, far.z)).toBeGreaterThan(260)
  return { caves, world, data, far, close() { caves.dispose(); rock.dispose(); look.dispose(); world.free() } }
}

describe('the hood nearest the start', () => {
  it('waits for the warm-up while the world is unseen, and the warm-up builds it', async () => {
    const hidden = { now: true }, w = hoods(hidden)
    try {
      for (let i = 0; i < 3; i++) { w.caves.syncColliders(w.far.x, w.far.z); w.caves.update(1 / 60) }
      expect(w.caves.builtCount).toBe(0)
      await w.caves.warmCpuDuringBatch(async () => {})
      expect(w.caves.builtCount).toBe(1)
      expect(w.world.colliders.len()).toBe(1)
    } finally { w.close() }
  }, 60_000)

  it('waits even where the camera would see it: nobody looks yet', async () => {
    const hidden = { now: true }, w = hoods(hidden)
    try {
      w.caves.setDrawDistance(w.data.size * 2)
      w.caves.syncColliders(w.far.x, w.far.z)
      // The warm-up's own hood, by building it alone in a second world.
      const alone = hoods({ now: true })
      let at = { x: 0, z: 0 }
      try {
        await alone.caves.warmCpuDuringBatch(async () => {})
        alone.world.forEachCollider(k => { at = k.translation() })
      } finally { alone.close() }
      const standsThere = () => { let there = false; w.world.forEachCollider(k => { const t = k.translation(); if (Math.abs(t.x - at.x) < 0.01 && Math.abs(t.z - at.z) < 0.01) there = true }); return there }
      for (let i = 0; i < w.data.caves!.length + 2; i++) w.caves.update(1 / 60)
      expect(standsThere()).toBe(false)
      hidden.now = false
      w.caves.update(1 / 60)
      expect(standsThere()).toBe(true)
    } finally { w.close() }
  }, 60_000)

  it('is built by the first update in view when no warm-up came', () => {
    const hidden = { now: true }, w = hoods(hidden)
    try {
      w.caves.update(1 / 60)
      expect(w.caves.builtCount).toBe(0)
      hidden.now = false
      w.caves.update(1 / 60)
      expect(w.caves.builtCount).toBe(1)
    } finally { w.close() }
  }, 60_000)

  it('never waits with a vehicle beside it, and stands on that vehicle\'s side of the seam', () => {
    const w = hoods({ now: true })
    try {
      for (const c of w.data.caves!) {
        const x = c.x + w.data.size
        w.caves.syncColliders(x + 5, c.z)
        let beside = false
        w.world.forEachCollider(k => { const t = k.translation(); if (Math.abs(t.x - x) < 0.01 && Math.abs(t.z - c.z) < 0.01) beside = true })
        expect(beside).toBe(true)
      }
      expect(w.caves.builtCount).toBe(w.data.caves!.length)
    } finally { w.close() }
  }, 60_000)
})

describe('the grottos', () => {
  it('leave a changed setting to the rebuild that is coming, and take it up when none is', () => {
    applyPlanet('archipelago', 4)
    const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
    const sampler = new HeightSampler(data), world = createWorld(9.81)
    const grottos = new Grottos(new THREE.Scene(), world, sampler, new THREE.PerspectiveCamera(), () => 0, (x, z) => sampler.heightAt(x, z) < 0, true)
    let coming = true
    grottos.holdRebuild = () => coming
    try {
      const before = grottos.layout()
      expect(before.length).toBeGreaterThan(0)
      params.set(worldGrottoSeed.def.id, worldGrottoSeed.value + 1)
      grottos.update()
      expect(grottos.layout()).toBe(before)
      coming = false
      grottos.update()
      expect(grottos.layout()).not.toBe(before)
      // The rebuild itself never waits.
      const second = grottos.layout()
      coming = true
      grottos.rebuild()
      expect(grottos.layout()).not.toBe(second)
    } finally { grottos.dispose(); world.free() }
  }, 60_000)
})
