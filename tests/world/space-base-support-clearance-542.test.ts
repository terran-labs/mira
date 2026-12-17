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
  const built = buildSpaceBaseGeometry(plan)
  const h = harness(9.81, true)
  try {
    const collider = attachSpaceBaseCollider(h.world, built, { x: 0, y: 0, z: 0 }, 0)
    h.world.step()
    const lateralRay = (x: number) => new RAPIER.Ray({ x, y: 2, z: -3 }, { x: 0, y: 0, z: 1 })
    expect(collider.castRay(lateralRay(0), 6, true)).toBeLessThan(0)
    expect(collider.castRay(lateralRay(-18), 6, true)).toBeGreaterThan(0)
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
