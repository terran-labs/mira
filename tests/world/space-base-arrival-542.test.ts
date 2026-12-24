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
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterEach(() => { params.set(buildArrival.def.id, buildArrival.def.default) })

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
      expect(world.colliders.len()).toBe(before + 1)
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
      expect(world.colliders.len()).toBe(before + 1)
    } finally { system.dispose() }
  })
})
