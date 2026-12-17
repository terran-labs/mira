import { beforeAll, expect, it } from 'vitest'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { ARCH_PALETTES, BASE_ARCHETYPE_IDS, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { SupportClearance } from '../../src/world/architecture/supportClearance'
import { harness } from '../vehicles2/harness'
import { followRoute } from './spaceBaseDriver'

beforeAll(initPhysics)

it('relocates the bridge pylon away from the lower plaza and lets Leviathan drive through', () => {
  const plan: SpaceBasePlan = {
    archetype: BASE_ARCHETYPE_IDS[0],
    title: 'Plaza Crossing',
    subtitle: '',
    seed: 0,
    palette: ARCH_PALETTES.utopian,
    footprintRadius: 45,
    scaleVehiclePose: { x: 0, y: 0.4, z: -10, yaw: 0 },
    primitives: [
      { kind: 'deck', x: 0, y: 0.4, z: 0, radius: 12, sides: 24, thickness: 0.6 },
      {
        kind: 'overpass', points: Array.from({ length: 9 }, (_, i) => [-40 + i * 10, 10, 0] as const),
        halfWidth: 5, thickness: 1, underClearance: 4, pylons: 2,
      },
    ],
  }
  const horizon = buildSpaceBaseGeometry(plan, 3, false)
  const built = buildSpaceBaseGeometry(plan)
  const footingCenters = (positions: Float32Array): number[] => {
    const occurrences = new Map<number, number>()
    for (let i = 0; i < positions.length; i += 3) {
      if (positions[i + 1] !== -6 || positions[i + 2] !== 0) continue
      const x = positions[i]
      occurrences.set(x, (occurrences.get(x) ?? 0) + 1)
    }
    return [...occurrences].filter(([, count]) => count >= 5).map(([x]) => x).sort((a, b) => a - b)
  }
  const supports = footingCenters(built.collider.vertices)
  expect(supports.length).toBeGreaterThan(0)
  expect(supports.every(x => Math.abs(x) > 12)).toBe(true)
  expect(footingCenters(horizon.meshes.shell.positions)).toEqual(supports)
  for (const lod of [0, 1, 2] as const) {
    expect(footingCenters(buildSpaceBaseGeometry(plan, lod, false).meshes.shell.positions)).toEqual(supports)
  }
  const h = harness(9.81, true)
  try {
    const collider = attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
    h.world.step()
    const lateralRay = (x: number) => new RAPIER.Ray({ x, y: 2, z: -3 }, { x: 0, y: 0, z: 1 })
    expect(collider.castRay(lateralRay(0), 6, true)).toBeLessThan(0)
    expect(supports.some(x => collider.castRay(lateralRay(x), 6, true) > 0)).toBe(true)
    expect(followRoute(h, [[0, 0.4, -10], [0, 0.4, 10]], 'lower plaza', 'cyber', 3, 9.81)).toBeNull()
  } finally {
    h.world.free()
  }
})

it('checks the sloping width of an angled road and leaves space underneath an overhead road', () => {
  const space = new SupportClearance()
  space.owner = 0
  space.addFace([0, 3, 0], [8, 7, 4], [4, 7, 12], 0.5, true)
  space.owner = 1
  expect(space.isClear(3, 4, 0.7, -2, 6)).toBe(false)
  expect(space.isClear(3, 4, 0.7, -2, 2)).toBe(true)
  expect(space.isClear(3, 4, 0.7, 12, 16)).toBe(true)
  expect(space.isClear(10, 1, 0.7, -2, 6)).toBe(true)
})

it('rejects a shaft cutting the side of a room even when its centre is outside the wall', () => {
  const space = new SupportClearance()
  space.owner = 0
  space.addFace([0, 0, 0], [0, 8, 0], [0, 8, 12])
  space.owner = 1
  expect(space.isClear(0.8, 4, 0.7, -2, 10)).toBe(false)
  expect(space.isClear(0.8, 4, 0.7, 9, 10)).toBe(true)
})

it('reserves the full footing and collar envelope before placing the next support', () => {
  const space = new SupportClearance()
  expect(space.reserve(0, 0, 1.85, -5, 7)).toBe(true)
  expect(space.reserve(3, 0, 1.32, -5, 11)).toBe(false)
  expect(space.reserve(4, 0, 1.32, -5, 11)).toBe(true)
})
