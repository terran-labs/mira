// #1034: a graphics level step in play rebuilt every water surface in one frame, and the new meshes
// built their shaders again: a phone froze for half a second. The bugs this catches: all the water
// replaced in one frame, a mesh thrown away (its shader goes with it), water that ends up different
// from the same level entered afresh, ice that moves or is replaced under a vehicle standing on it, and a
// lake out of sight while the settings veil prepares a level, whose shader is then built in play.
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'

interface Inside {
  meshes: { mesh: THREE.Mesh; collider?: unknown }[]
  clip: { group: THREE.Group; layout: { cells: number; base: number; levels: number } } | null
  levelJob: unknown
  bodyLevel: number
}
const inside = (v: Volcanics) => v as unknown as Inside

function lay(sampler: HeightSampler) {
  const world = createWorld(-9.81), camera = new THREE.PerspectiveCamera()
  // Past half a tile, so bodies are drawn at another image and their uvs are carried with them.
  camera.position.set(sampler.data.size * 0.4, 60, sampler.data.size * 0.4)
  const water = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, camera, undefined, world)
  return { water, world, free: () => { water.dispose(); world.free() } }
}

/** Everything drawn or stood on: what must not depend on the way a level was reached. */
function drawn(water: Volcanics, world: { colliders: { len(): number } }, sampler: HeightSampler) {
  const { meshes, clip } = inside(water), half = sampler.data.size / 2, ice: number[] = []
  for (let x = -half; x < half; x += 7) for (let z = -half; z < half; z += 7) {
    const y = water.inlandIceHeightAt(x, z)
    if (y > -Infinity) ice.push(x, y, z)
  }
  return {
    layout: clip?.layout,
    rings: clip?.group.children.filter(m => m.visible).length,
    colliders: world.colliders.len(),
    ice,
    bodies: meshes.map(({ mesh, collider }) => ({
      at: mesh.position.toArray(), order: mesh.renderOrder, spacing: mesh.userData.spacing, solid: !!collider,
      index: Array.from(mesh.geometry.index!.array),
      attributes: Object.fromEntries(Object.entries(mesh.geometry.attributes).map(([name, a]) => [name, Array.from(a.array)])),
    })).sort((a, b) => a.order - b.order || a.index.length - b.index.length || a.attributes.position[0] - b.attributes.position[0]),
  }
}

/** Where two of these first differ, or null. (A deep equal prints every vertex of a lake.) */
function difference(a: unknown, b: unknown, at = ''): string | null {
  if (a === b) return null
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return `${at}: ${a} and ${b}`
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
    const found = difference(x[key], y[key], `${at}/${key}`)
    if (found) return found
  }
  return null
}

const setLevel = (level: number) => params.set(qualityLevel.def.id, level)

beforeAll(initPhysics)
afterEach(() => { setLevel(3); params.set(qualityProfile.def.id, 0) })

describe('water across a graphics level step', () => {
  it.each<[Parameters<typeof applyPlanet>[0], number]>([['alpine', 1], ['volcanic', 1], ['archipelago', 2]])('%s: keeps its meshes, replaces one surface a frame and ends as a fresh start would', (planet, profile) => {
    applyPlanet(planet, 1)
    params.set(qualityProfile.def.id, profile)
    setLevel(4)
    const sampler = new HeightSampler(generateTerrain(1, currentTerrainSettings()))
    const { water, world, free } = lay(sampler)
    try {
      const shaped = () => new Map(inside(water).meshes.map(({ mesh }) => [mesh, mesh.geometry]))
      const rings = [...(inside(water).clip?.group.children ?? [])]
      const first = [...shaped().keys()]
      // What a vehicle stands on: the ice, its collider and nothing else of the water.
      const ice = () => inside(water).meshes.filter(m => m.collider).map(m => [m.collider, m.mesh.geometry])
      const stoodOn = ice()
      if (planet === 'alpine') expect(stoodOn.length).toBeGreaterThan(1)
      for (const level of [3, 1]) {
        setLevel(level)
        let frames = 0, replaced = 0
        do {
          const before = shaped()
          water.update()
          water.renderUpdate(1 / 60)
          const changed = [...shaped()].filter(([mesh, geometry]) => before.has(mesh) && before.get(mesh) !== geometry).length
          expect(changed).toBeLessThanOrEqual(1)
          expect(ice().every(([collider, geometry], i) => collider === stoodOn[i]?.[0] && geometry === stoodOn[i][1])).toBe(true)
          replaced += changed
          expect(++frames).toBeLessThan(20_000)
        } while (inside(water).levelJob)
        expect(inside(water).bodyLevel).toBe(level)
        expect(replaced).toBeGreaterThan(2)
        expect(inside(water).clip?.group.children ?? []).toEqual(rings)
        const now = new Set(shaped().keys())
        expect(first.filter(mesh => !now.has(mesh))).toEqual([])
        const fresh = lay(sampler)
        try { expect(difference(drawn(water, world, sampler), drawn(fresh.water, fresh.world, sampler))).toBeNull() } finally { fresh.free() }
      }
    } finally { free() }
  }, 60_000)

  it('has the lakes out of sight prepared behind the cover', () => {
    applyPlanet('alpine', 1)
    setLevel(3)
    const { water, free } = lay(new HeightSampler(generateTerrain(1, currentTerrainSettings())))
    try {
      setLevel(4)
      const prepared = new Set(water.precompileQualityMeshes()), meshes = inside(water).meshes.map(m => m.mesh)
      expect(meshes.some(mesh => !mesh.visible)).toBe(true)
      expect(meshes.filter(mesh => !prepared.has(mesh))).toEqual([])
    } finally { free() }
  }, 60_000)

  it('turns back part way, and finishes at once behind a cover', () => {
    applyPlanet('alpine', 1)
    setLevel(4)
    const sampler = new HeightSampler(generateTerrain(1, currentTerrainSettings()))
    const { water, world, free } = lay(sampler)
    try {
      const start = drawn(water, world, sampler)
      setLevel(1)
      // One surface a frame at most, after the sea's rings and the spray: still under way however fast the machine.
      for (let i = 0; i < 3; i++) water.update()
      expect(inside(water).levelJob).not.toBeNull()
      setLevel(4)
      water.prepareClimb()
      expect(inside(water).levelJob).toBeNull()
      expect(difference(drawn(water, world, sampler), start)).toBeNull()
    } finally { free() }
  }, 60_000)
})
