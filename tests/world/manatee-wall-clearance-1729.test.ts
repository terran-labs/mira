import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { params } from '../../shared/params'
import { worldSeaKind } from '../../src/world/terrain/settings'
import { Arrival } from '../../src/world/creatures/arrival'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { drain } from '../../src/core/sliced'
import { plantBedSteps } from '../../src/world/creatures/waft/plant'
import { gardenRoute, planGarden } from '../../src/world/creatures/waft/route'
import { nearAnyManateeCave, POOL_BUFFER, POOL_RADIUS, poolSteps } from '../../src/world/creatures/mireFauna/manateeSite'
import { animateManatee, CIRCUIT, swim, swimmer, SWIM_SPEED, type WaterObstacleCheck } from '../../src/world/creatures/mireFauna/manateeRound'
import { buildManateeObstacleGuard, MANATEE_FAR_START, MANATEE_NEAR_DESKTOP, MANATEE_NEAR_MOBILE, manateeSteps } from '../../src/world/creatures/mireFauna/manatees'
import { lengths, manateeSkeleton } from '../../src/world/creatures/mireFauna/manateeBody'
import { sharedTerrain } from './sharedTerrain'

const settings = settingsForRecipe(PLANETS.find(p => p.id === 'swamp')!)

function marsh(seed: number) {
  const sampler = new HeightSampler(sharedTerrain(seed, settings))
  const { data } = sampler
  const n = new T.Vector3()
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const level = () => 0
  const wild = buildGrottoLayout(
    data,
    ground,
    (x, z) => 1 - sampler.normalAt(x, z, n).y,
    level,
    (x, z) => ground(x, z) <= 0,
    1,
    0,
    0.5,
  )
  const garden = { layout: () => wild, plantGarden: () => true, tend() {}, lantern() {} }
  const ctx = {
    data,
    sampler,
    arrival: new Arrival(data, sampler),
    game: {} as Game,
    liquidHeightAt: level,
    grove: { waterAt: level, grottos: wild },
    garden,
  }
  const bed = drain(plantBedSteps(ctx, wild))
  const waft = bed
    ? gardenRoute(seed, settings.look, bed, ground, level)
    : planGarden(seed, settings.look, wild, ground, level)
  return { ctx, ground, waft }
}

describe('Mire manatee wall clearance, anatomy, and LOD ship-gate invariants (#1729)', () => {
  it.each([738466, 562949, 373048, 1, 4242])(
    'keeps all four manatees clear of walls, cliffs, slopes, and caves across full circuit on Mire seed %i',
    seed => {
      const { ctx, ground, waft } = marsh(seed)
      const home = drain(poolSteps(ctx, waft))
      expect(home).toBeDefined()
      if (!home) return

      const outer = POOL_RADIUS + POOL_BUFFER
      expect(nearAnyManateeCave(ctx.data, home.x, home.z, outer)).toBe(false)

      const solidClear = buildManateeObstacleGuard(ctx, home.water)
      const models = lengths.map((_, age) => manateeSkeleton(age))
      const poses = lengths.map(swimmer)

      for (let t = 0; t < CIRCUIT; t += 1) {
        for (const m of models) {
          const p = swim(poses[m.age], home, m.age, t, [], undefined, solidClear)
          expect(p.clear).toBe(true)
          const ok = animateManatee(m, p, home, ground, ctx.liquidHeightAt)
          expect(ok).toBe(true)
          const wx = home.x + p.x
          const wz = home.z + p.z
          const bedY = ground(wx, wz)
          expect(m.root.position.y).toBeGreaterThan(bedY + 0.5 * m.root.scale.x)
          expect(home.water - bedY).toBeGreaterThan(2.0)
        }
      }
    },
  )

  it('steers around an injected underwater wall/boulder obstacle in real time without penetrating or exceeding SWIM_SPEED', () => {
    const home = { x: 0, z: 0, water: 0, size: 2048, phase: 0 }
    // Synthetic submerged rock wall sitting at (+7.5, 0) with 2.4 m radius right across the swim ring.
    const wallX = 7.5, wallZ = 0, wallR = 2.4
    const solidClear: WaterObstacleCheck = (wx, wz, radius) => {
      return Math.hypot(wx - wallX, wz - wallZ) >= wallR + radius
    }
    const pose = swimmer()
    const hz = 15
    for (let f = 0; f <= hz * CIRCUIT; f++) {
      const t = f / hz
      const prevX = pose.x, prevZ = pose.z
      swim(pose, home, 1, t, [], undefined, solidClear)
      expect(pose.clear).toBe(true)
      expect(Math.hypot(pose.x - wallX, pose.z - wallZ)).toBeGreaterThanOrEqual(wallR + 1.91 * (lengths[1] / lengths[0]) - 1e-4)
      if (f > 0) {
        expect(Math.hypot(pose.x - prevX, pose.z - prevZ)).toBeLessThanOrEqual(SWIM_SPEED / hz + 1e-4)
      }
    }
  })

  it('enforces hero >= 25 m close LOD threshold and procedural dermal normalNode on Manatee skin', () => {
    expect(MANATEE_NEAR_DESKTOP).toBeGreaterThanOrEqual(25)
    expect(MANATEE_NEAR_MOBILE).toBeGreaterThanOrEqual(25)
    expect(MANATEE_FAR_START).toBeGreaterThanOrEqual(42)

    const { ctx, waft } = marsh(738466)
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera()
    const game = { scene, camera, worldInView: true, landingSettled: true, isPaused: false }
    ctx.game = game as unknown as Game
    const prevSea = worldSeaKind.value
    params.set(worldSeaKind.def.id, 1)
    const family = drain(manateeSteps(ctx, { route: waft, update() {}, dispose() {}, round: () => undefined }))
    try {
      const home = family.home!
      expect(home).toBeDefined()
      camera.position.set(home.x + 18, -1.5, home.z)
      family.update(1)
      expect(family.bodies.done).toBe(true)
      // At 18 m from pool center, the nearest manatee must remain at LOD 0 (never drop to coarse LOD inside 25 m).
      const levels = family.roots.map(r => r.userData.level)
      expect(levels).toContain(0)
      // Material carries procedural dermal normalNode and matte-wet roughnessNode.
      const skinned = scene.children
        .flatMap(g => g.children)
        .find((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh)
      expect(skinned).toBeDefined()
      const mat = skinned!.material as T.MeshStandardNodeMaterial
      expect(mat.normalNode).toBeTruthy()
      expect(mat.roughnessNode).toBeTruthy()
    } finally {
      family.dispose()
      params.set(worldSeaKind.def.id, prevSea)
    }
  })
})
