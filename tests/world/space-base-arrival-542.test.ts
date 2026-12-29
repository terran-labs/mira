/**
 * The build-in sweep on a piece a player places (#542, baseArrival.ts).
 *
 * Bugs these would catch: the world's own bases, a loaded save or an undo playing the sweep; a
 * piece that cannot be driven on until its look finishes; a base left different from one loaded
 * from a save after the sweep is over; the sweep playing with the look switched off.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { ARRIVAL_KEY, buildArrival, buildArrivalSeconds } from '../../src/world/architecture/baseArrival'
import { BEACON_KEY, basesNightLights, nightLevel } from '../../src/world/architecture/baseNight'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterEach(() => {
  params.set(buildArrival.def.id, buildArrival.def.default)
  params.set(basesNightLights.def.id, basesNightLights.def.default)
})

function stage() {
  applyPlanet('desert', 1)
  const data = generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 1 })
  const sampler = new HeightSampler(data)
  const scene = new THREE.Scene()
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const system = new SpaceBaseSystem(scene, world, sampler, new THREE.PerspectiveCamera())
  const like = data.spaceBases![0]
  // A base of the player's own, set down away from the world's.
  const x = like.x + 400, z = like.z + 400
  const placement: SpaceBasePlacement = {
    ...like, x, z, y: sampler.heightAt(x, z), featured: undefined,
    plan: generateWorldSpaceBase(like.archetype, like.look, like.seed),
  }
  const roots = () => scene.getObjectByName('space-bases')!.children
  const arrivals = () => roots().filter(r => r.userData[ARRIVAL_KEY] !== undefined)
  const cue = { x, y: placement.y, z, radius: placement.plan!.footprintRadius }
  return { system, world, placement, cue, roots, arrivals }
}

describe('a placed piece arrives', () => {
  it('plays only for a piece the player has just placed', () => {
    params.set(buildArrival.def.id, 2)
    const { system, placement, cue, arrivals } = stage()
    try {
      // The world's own bases, built on load.
      expect(arrivals()).toHaveLength(0)
      // A save loading or an undo: bases with no piece named.
      system.setPlayerBases([placement])
      expect(arrivals()).toHaveLength(0)
      system.setPlayerBases([])
      // The player places it.
      system.setPlayerBases([placement], cue)
      expect(arrivals().map(r => r.name)).toEqual(['player-base-0'])
      // A rebuild of the world keeps the base and does not play it again.
      system.rebuild()
      expect(arrivals()).toHaveLength(0)
    } finally { system.dispose() }
  })

  it('never plays with the look off', () => {
    params.set(buildArrival.def.id, 0)
    const { system, placement, cue, arrivals } = stage()
    try {
      system.setPlayerBases([placement], cue)
      expect(arrivals()).toHaveLength(0)
    } finally { system.dispose() }
  })

  it('collides from the first frame and ends exactly as a base loaded from a save', () => {
    params.set(buildArrival.def.id, 3)
    const { system, world, placement, cue, roots, arrivals } = stage()
    try {
      const before = world.colliders.len()
      system.setPlayerBases([placement], cue)
      // A base brings its driving surface and, where it has them, its guard rails.
      const placed = world.colliders.len()
      expect(placed).toBeGreaterThan(before)
      const arriving = roots().find(r => r.name === 'player-base-0')!
      const meshes = arriving.children.length

      system.update(buildArrivalSeconds.value + 0.1)
      expect(arrivals()).toHaveLength(0)

      // The same placement arriving with no piece named, as a save does.
      system.setPlayerBases([])
      system.setPlayerBases([placement])
      const loaded = roots().find(r => r.name === 'player-base-0')!
      expect(Object.keys(loaded.userData).sort()).toEqual(Object.keys(arriving.userData).sort())
      expect(loaded.children.length).toBe(meshes)
      expect(world.colliders.len()).toBe(placed)
    } finally { system.dispose() }
  })
})

// Bugs these would catch: night lighting adding draws or meshes to a base, lights left on in
// daylight, and a beacon lamp hanging in the air away from its base.
describe('a base after dusk', () => {
  it('is dark by day and fully lit from sunset', () => {
    expect(nightLevel(1)).toBe(0)
    expect(nightLevel(0)).toBe(1)
    expect(nightLevel(0.5)).toBeGreaterThan(0)
    expect(nightLevel(0.5)).toBeLessThan(1)
    expect(nightLevel(NaN)).toBe(0)
  })

  it('adds no draw and no mesh, and stands its beacon on the base', () => {
    const count = (night: number) => {
      params.set(basesNightLights.def.id, night)
      const { system, roots } = stage()
      try {
        system.setDaylight(0)
        system.update(0.016)
        let meshes = 0
        for (const root of roots()) root.traverse(o => { if ((o as THREE.Mesh).isMesh) meshes++ })
        for (const root of roots()) {
          const beacon = root.userData[BEACON_KEY] as THREE.Vector4 | undefined
          if (!beacon) continue
          const box = new THREE.Box3().setFromObject(root)
          const at = root.localToWorld(new THREE.Vector3(beacon.x, beacon.y, beacon.z))
          expect(box.expandByScalar(0.01).containsPoint(at)).toBe(true)
        }
        return { draws: system.drawCallCount(), meshes }
      } finally { system.dispose() }
    }
    expect(count(1)).toEqual(count(0))
  })
})
