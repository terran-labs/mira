import { afterAll, beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { initPhysics, type RAPIER } from '../../src/core/physics'
import { onRescue } from '../../src/core/rescueLog'
import { createWorldEntry, seatAfterRebuild } from '../../src/core/worldEntry'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from '../world/sharedTerrain'
import { harness } from './harness'

const previous = params.snapshot('world')
beforeAll(initPhysics)
afterAll(() => { params.applySnapshot(previous, 'preset'); snapSeaLevel() })

// The lobby changes the settings first. A fixed step can still run on the old
// heightfield before the worker replies. Use the real ice, pad and guard queries.
it.each(['hovercraft', 'buggy', 'omega', 'rey'] as const)('keeps %s on its own ground until Glacial is ready', kind => {
  const h = harness(9.81, false)
  const ground = Object.assign(Object.create(ProceduralTerrain.prototype), {
    game: h.game, staged: true, spreadsSlowWork: false, building: 0, groundOf: 0, version: 0,
    colliderX: 0, colliderZ: 0, ice: [], iceTop: -Infinity, leads: new LeadKeeper(),
    syncLeads(this: { leads: LeadKeeper; data: TerrainData; version: number }, frozen: boolean) {
      this.leads.sync(this.data, this.version, frozen) // No renderer to receive the shelf geometry.
    },
  }) as Pick<ProceduralTerrain, 'heightAt' | 'guardSupport' | 'materializationPoint' | 'iceSurfaceLevel'> & {
    data: TerrainData; sampler: HeightSampler; building: number; groundOf: number; version: number; syncIce(): void
  }
  let colliders: RAPIER.Collider[] = []
  const adopt = (seed: number) => {
    ground.data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
    ground.sampler = new HeightSampler(ground.data)
    Object.assign(h.terrain, { size: ground.data.size })
    for (const c of colliders) h.world.removeCollider(c, true)
    colliders = createTerrainColliders(h.world, ground.data)
    snapSeaLevel()
    ground.groundOf = ground.building
    ground.version++
    ground.syncIce()
  }
  applyPlanet('ice', 406384, { fresh: true })
  adopt(406384)
  h.terrain.heightAt = ground.heightAt.bind(ground)
  h.terrain.guardSupport = ground.guardSupport.bind(ground)
  h.terrain.materializationPoint = ground.materializationPoint.bind(ground)
  const entered = createWorldEntry()
  const v = createVehicle(h.game, h.terrain, kind, ground.materializationPoint().position)
  v.isLocal = true
  const rescues: string[] = []
  const off = onRescue(cause => rescues.push(cause))
  try {
    for (const [planet, seed] of [['archipelago', 803437], ['ice', 406384]] as const) {
      if (planet === 'ice') {
        // Pose from #1903, below sea level but clear of the Tropic bed.
        const p = new Vector3(-892.19696, -4.02966, 578.04736)
        expect(ground.heightAt(p.x, p.z)).toBeLessThan(p.y)
        v.teleport(p)
      }
      const ice = ground.iceSurfaceLevel
      applyPlanet(planet, seed, { fresh: true })
      ground.building++
      ground.syncIce()
      h.step(v)
      expect(rescues).toEqual([])
      expect.soft(ground.iceSurfaceLevel).toBe(ice)
      adopt(seed)
      seatAfterRebuild(v, h.terrain, entered(), 0)
      expect(Number.isFinite(ground.iceSurfaceLevel)).toBe(planet === 'ice')
      const pad = ground.materializationPoint().position
      const p = v.body.translation()
      expect(p.x).toBeCloseTo(pad.x)
      expect(p.z).toBeCloseTo(pad.z)
      expect(p.y).toBeGreaterThan(ground.heightAt(p.x, p.z))
      h.step(v, 3)
      expect(v.groundGuardHits).toBe(0)
      expect(rescues).toEqual([])
    }
  } finally {
    off()
    v.dispose()
    h.world.free()
  }
})
