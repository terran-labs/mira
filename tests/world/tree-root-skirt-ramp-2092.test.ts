/**
 * Real Rapier physics regression tests for flared giant tree root-skirt ramps (#2092).
 *
 * Verifies:
 *  1. Before (sheer vertical capsule/cylinder) vs After (flared conical root-skirt ramp) on
 *     Tropic Cathedral Fig and Alpine Giant Redwood: tires climb the smooth root skirt and
 *     launch cleanly into the air (vy > 2.5 m/s, real lift) instead of dead-stopping.
 *  2. All flared Astra giant trunks (Cathedral Fig, Desert Sunvault, Mire Spire, Fire Araucaria,
 *     Glacial Frost Bristlecone) build buried low-friction drivable root-skirt cones, while slim
 *     and flexible stems (Sunscroll, Mire Crown, Ember Harp, Young Redwood, Alpine Fir) stay unchanged.
 *  3. Streaming and disposal remove every skirt and trunk collider with zero Rapier leaks.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER, TIMBER_GROUPS } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { AstraFloraPhysics } from '../../src/world/terrain/astraFloraPhysics'
import { grow as growDesert } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { grow as growFire } from '../../src/world/terrain/fireFlora/plants'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { grow as growGlacial } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { grow as growMire } from '../../src/world/terrain/mireFlora/flora'
import {
  plantTimber,
  ROOT_SKIRT_GROUPS,
  ROOT_SKIRT_SINK,
  rootSkirtOf,
  timberImpact,
  timberOf,
  timberSite,
} from '../../src/world/terrain/timber'
import { blankSolid, treeCollider, treeSolidsOf, type TreeSolid } from '../../src/world/terrain/trees'
import { grow as growTropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

interface DriveResult {
  approachSpeed: number
  maxVy: number
  maxRise: number
  minAirWheels: number
  minSpeedAfterHit: number
  maxSpeedAfterHit: number
  finalZ: number
  finite: boolean
}

/**
 * Drive a real MiraBuggy straight toward a tree at (0, 0, 0) from `startZ` at target approach
 * speed `speed` (m/s), offset laterally by `offsetX`, and measure peak vertical launch & motion.
 */
function driveIntoTree(
  setupTree: (world: RAPIER.World) => void,
  speed = 17,
  offsetX = 0.45,
  startZ = 14,
): DriveResult {
  const h = harness()
  try {
    setupTree(h.world)
    const car = new MiraBuggy(h.game, h.terrain, new Vector3(offsetX, 0.9, startZ), 0)
    car.isLocal = false
    h.step(car, 35)
    const restY = car.body.translation().y
    car.body.setLinvel({ x: 0, y: 0, z: -speed }, true)
    let approachSpeed = 0
    let maxVy = 0
    let maxRise = 0
    let minAirWheels = 4
    let minSpeedAfterHit = Infinity
    let maxSpeedAfterHit = 0
    let hitStarted = false
    let finite = true
    for (let i = 0; i < 160; i++) {
      car.input.y = 1
      timberImpact(h.world, car.body, FIXED_DT)
      h.step(car)
      const p = car.body.translation()
      const v = car.body.linvel()
      if (!Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)) {
        finite = false
        break
      }
      const horiz = Math.hypot(v.x, v.z)
      if (!hitStarted && p.z > 4.5) approachSpeed = Math.max(approachSpeed, -v.z)
      if (p.z < 5.5) hitStarted = true
      if (hitStarted) {
        maxVy = Math.max(maxVy, v.y)
        maxRise = Math.max(maxRise, p.y - restY)
        minAirWheels = Math.min(minAirWheels, car.wheelsGrounded)
        minSpeedAfterHit = Math.min(minSpeedAfterHit, horiz)
        maxSpeedAfterHit = Math.max(maxSpeedAfterHit, horiz)
      }
    }
    return {
      approachSpeed,
      maxVy,
      maxRise,
      minAirWheels,
      minSpeedAfterHit,
      maxSpeedAfterHit,
      finalZ: car.body.translation().z,
      finite,
    }
  } finally {
    h.world.free()
  }
}

describe('Flared tree root-skirt ramp colliders (#2092)', () => {
  it('Tropic Cathedral Fig ramps Buggy cleanly into the air vs sheer vertical capsule dead-stop', () => {
    const before = driveIntoTree(world => {
      // Old sheer vertical Cathedral Fig capsule (radius = 0.85, height = 6.2).
      world.createCollider(
        RAPIER.ColliderDesc.capsule(3.1, 0.85)
          .setTranslation(0, 3.1, 0)
          .setCollisionGroups(TIMBER_GROUPS)
          .setFriction(0.05)
          .setRestitution(0),
      )
    }, 17, 0.45)

    const figShape = timberOf(growTropic, 1, 803)
    const afterOffset = driveIntoTree(world => {
      const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, figShape, 1.05, 1.05)
      plantTimber(world, site, 0, 0)
    }, 17, 0.45)

    const afterCenter = driveIntoTree(world => {
      const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, figShape, 1.05, 1.05)
      plantTimber(world, site, 0, 0)
    }, 17, 0)

    console.info('[2092 Cathedral Fig]', { before, afterOffset, afterCenter })

    expect(before.finite).toBe(true)
    expect(afterOffset.finite).toBe(true)
    expect(afterCenter.finite).toBe(true)

    // Before: sheer vertical wall slams horizontal speed down with minimal vertical pop.
    expect(before.maxVy).toBeLessThan(2.0)
    expect(before.minSpeedAfterHit).toBeLessThan(3.0)

    // After: flared root-skirt ramp launches Buggy upward into clear air.
    expect(afterOffset.maxVy).toBeGreaterThan(2.5)
    expect(afterOffset.maxRise).toBeGreaterThan(0.6)
    expect(afterOffset.minAirWheels).toBeLessThan(4)
    expect(afterOffset.maxVy).toBeGreaterThan(before.maxVy + 1.5)

    expect(afterCenter.maxVy).toBeGreaterThan(2.5)
    expect(afterCenter.maxRise).toBeGreaterThan(0.5)
  })

  it('Alpine Giant Redwood ramps Buggy cleanly up its flared buttress skirt vs sheer foot cylinder', () => {
    const before = driveIntoTree(world => {
      // Old sheer vertical Giant Redwood foot cylinder (radius = 2.6, height = 3.0) + stem.
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(2.0, 2.6)
          .setTranslation(0, 1.0, 0)
          .setCollisionGroups(TIMBER_GROUPS)
          .setFriction(0.05)
          .setRestitution(0),
      )
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(15, 2.0)
          .setTranslation(0, 14, 0)
          .setCollisionGroups(TIMBER_GROUPS)
          .setFriction(0.05)
          .setRestitution(0),
      )
    }, 17, 1.2, 16)

    const after = driveIntoTree(world => {
      const trees = new Float32Array(TREE_STRIDE)
      trees.set([0, 0, 0, 1.0, SPECIES.redwood])
      const out: TreeSolid[] = [blankSolid(), blankSolid(), blankSolid()]
      const count = treeSolidsOf({ trees, seed: 7, treeOriginalSlots: undefined }, 0, 0, 0, true, out)
      expect(count).toBe(3)
      expect(out.some(s => s.ramp && s.shape === 'cone')).toBe(true)
      for (let i = 0; i < count; i++) world.createCollider(treeCollider(out[i], true))
    }, 17, 1.2, 16)

    const afterCenter = driveIntoTree(world => {
      const trees = new Float32Array(TREE_STRIDE)
      trees.set([0, 0, 0, 1.0, SPECIES.redwood])
      const out: TreeSolid[] = [blankSolid(), blankSolid(), blankSolid()]
      const count = treeSolidsOf({ trees, seed: 7, treeOriginalSlots: undefined }, 0, 0, 0, true, out)
      for (let i = 0; i < count; i++) world.createCollider(treeCollider(out[i], true))
    }, 17, 0, 16)

    console.info('[2092 Giant Redwood]', { before, after, afterCenter })

    expect(before.finite && after.finite && afterCenter.finite).toBe(true)
    expect(before.maxVy).toBeLessThan(2.0)
    expect(after.maxVy).toBeGreaterThan(2.5)
    expect(after.maxRise).toBeGreaterThan(0.6)
    expect(after.minAirWheels).toBeLessThan(4)
    expect(afterCenter.maxVy).toBeGreaterThan(2.5)
  })

  it('applies flared root-skirt ramps to all flared Astra giant trunks and leaves slim stems unchanged', () => {
    const flared = [
      ['Tropic Cathedral Fig', timberOf(growTropic, 1, 803)],
      ['Desert Sunvault', timberOf(growDesert, 'Sunvault')],
      ['Mire Spire', timberOf(growMire, 'spire')],
      ['Fire Araucaria', timberOf(growFire, 'araucaria')],
      ['Glacial Bristlecone', timberOf(growGlacial, 'bristlecone')],
    ] as const

    for (const [name, shape] of flared) {
      const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, shape, 1)
      const skirt = rootSkirtOf(site.timber!)
      expect(skirt, `${name} should detect a flared root skirt`).not.toBeNull()
      expect(skirt!.groundRadius, `${name} skirt wider than shaft`).toBeGreaterThan(skirt!.shaftRadius + 0.25)

      const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
      try {
        const colliders = plantTimber(world, site, 0, 0)
        const ramp = colliders.find(c => c.collisionGroups() === ROOT_SKIRT_GROUPS)
        expect(ramp, `${name} creates drivable root-skirt collider`).toBeDefined()
        // Buried below ground y = 0 so sloped terrain exposes no snagging lip.
        const coneShape = ramp!.shape as RAPIER.Cone
        const bottomY = ramp!.translation().y - coneShape.halfHeight
        expect(bottomY, `${name} skirt buried below ground`).toBeCloseTo(-ROOT_SKIRT_SINK, 3)
      } finally {
        world.free()
      }
    }

    // Non-flared / slim / flexible / low species must NOT get a flared root-skirt ramp.
    const unchanged = [
      ['Desert Ember Harp', timberOf(growDesert, 'Ember Harp')],
      ['Mire Crown', timberOf(growMire, 'crown')],
    ] as const
    for (const [name, shape] of unchanged) {
      const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, shape, 1)
      expect(rootSkirtOf(site.timber!), `${name} must not get a root-skirt ramp`).toBeNull()
    }
    const sunscrollSite = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, timberOf(growTropic, 0, 802), 1)
    sunscrollSite.timber!.core = 0.14
    expect(rootSkirtOf(sunscrollSite.timber!), 'springy stem with core must not get a skirt').toBeNull()

    // Non-flared Alpine forest species (Young Redwood, Alpine Fir) stay upright without a ramp cone.
    for (const species of [SPECIES.redwoodYoung, SPECIES.alpineFir]) {
      const trees = new Float32Array(TREE_STRIDE)
      trees.set([0, 0, 0, 1.0, species])
      const out: TreeSolid[] = [blankSolid(), blankSolid(), blankSolid()]
      const count = treeSolidsOf({ trees, seed: 7, treeOriginalSlots: undefined }, 0, 0, 0, true, out)
      expect(out.slice(0, count).some(s => s.ramp)).toBe(false)
    }

    // Verify real Buggy pop on Desert Sunvault and Glacial Bristlecone too.
    const sunvaultHit = driveIntoTree(world => {
      const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, timberOf(growDesert, 'Sunvault'), 1)
      plantTimber(world, site, 0, 0)
    }, 17, 0.5)
    const bristleHit = driveIntoTree(world => {
      const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, timberOf(growGlacial, 'bristlecone'), 1)
      plantTimber(world, site, 0, 0)
    }, 17, 0.35)
    console.info('[2092 Sunvault & Bristlecone]', { sunvaultHit, bristleHit })
    expect(sunvaultHit.finite && bristleHit.finite).toBe(true)
    expect(sunvaultHit.maxVy).toBeGreaterThan(2.0)
    expect(bristleHit.maxVy).toBeGreaterThan(2.0)
  })

  it('streams and disposes every root-skirt and trunk collider with zero Rapier leaks', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const flora = new AstraFloraPhysics(world, 1024)
    try {
      const sites = [
        timberSite({ x: 0, y: 0, z: 0, yaw: 0.4 }, timberOf(growTropic, 1, 803), 1),
        timberSite({ x: 18, y: 0, z: 0, yaw: 1.1 }, timberOf(growDesert, 'Sunvault'), 1),
        timberSite({ x: -18, y: 0, z: 0, yaw: 2.0 }, timberOf(growGlacial, 'bristlecone'), 1),
      ]
      flora.setSites(1024, sites, [])
      for (let i = 0; i < 20; i++) flora.syncColliders(0, 0)
      expect(flora.activeTrunkColliderCount).toBe(3)
      const activeColliders = world.colliders.len()
      expect(activeColliders).toBeGreaterThan(3)

      // Move beyond wake radius (90 m) -> every skirt + trunk collider is removed.
      flora.syncColliders(300, 300)
      expect(flora.activeTrunkColliderCount).toBe(0)
      expect(world.colliders.len()).toBe(0)

      // Re-wake and dispose -> zero leaked colliders.
      for (let i = 0; i < 20; i++) flora.syncColliders(0, 0)
      expect(world.colliders.len()).toBe(activeColliders)
    } finally {
      flora.dispose()
    }
    expect(flora.activeTrunkColliderCount).toBe(0)
    expect(world.colliders.len()).toBe(0)
    world.free()
  })
})
