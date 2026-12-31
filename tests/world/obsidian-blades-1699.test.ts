import { beforeAll, expect, it } from 'vitest'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { GROUP_ALL, GROUP_LIQUID, GROUP_PROJECTILE, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { drain } from '../../src/core/sliced'
import { ObsidianField, type BladeCluster, type Shelf } from '../../src/world/terrain/obsidianBlades'
import { obsidianMap } from '../../src/world/terrain/obsidianBlades/map'
import { clearOfRocks } from '../../src/world/terrain/rockClearance'

const blade: BladeCluster = {
  x: 12, z: 24, radius: 25, lean: 0.5, ground: 0,
  blades: [{ dx: 0, dz: 0, height: 43, width: 7, depth: 15, turn: 0.5, tilt: 0.24, seed: 774 }],
}
const cap: Shelf = { x: 80, z: 0, width: 30, length: 12, heading: 0, ground: 0, rise: 8, thick: 1.4, seed: 42 }
const flat = () => 0

beforeAll(async () => { await initPhysics() })

it('keeps wrapped rock solid for a hook, makes room for a buried save and leaves a parked vehicle alone', () => {
  const scene = new Scene(), world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const field = new ObsidianField(scene, world, new PerspectiveCamera())
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
  world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.4, 1.8), body)
  const terrain = { heightAt: flat, rocksNear: field.rocksNear.bind(field), staticObstacles: field.obstacles.bind(field) }
  const seat = (x: number, z: number) => ({ x, y: 1, z })
  try {
    drain(field.rebuildSteps([blade], [cap], flat, 512))
    const { x, z } = blade
    const [rock] = field.rocksNear(x, z, 0)
    expect(rock.holds(x, 1, z)).toBe(true)
    const beside = clearOfRocks(body, terrain, seat(x, z), 0, seat)
    expect(beside).toBeTruthy()
    expect(rock.holds(beside!.x, 1, beside!.z)).toBe(false)
    const above = { x, z, y: rock.topAt(x, z) + 1 }
    expect(clearOfRocks(body, terrain, above, 0, seat)).toBeNull()
    field.syncColliders(x + 512, z)
    world.step()
    const hit = (u: number, v: number) => world.castRayAndGetNormal(
      new RAPIER.Ray({ x: u + 512, y: 100, z: v }, { x: 0, y: -1, z: 0 }),
      100, true, undefined, groups(GROUP_PROJECTILE, GROUP_ALL & ~GROUP_LIQUID), undefined, body)
    expect(100 - hit(x, z)!.timeOfImpact).toBeCloseTo(rock.topAt(x, z), 2)
    expect(hit(cap.x, cap.z - 1)!.timeOfImpact).toBeLessThan(100)
    expect(field.rocksNear(x, z, 0)[0].holds(x, 1, z)).toBe(true)
    // A second world can supersede the first while the cover is up.
    // Dropping it must keep the current terrain and discard its staged copy.
    const count = world.colliders.len()
    const next = field.rebuildSteps([blade], [cap], flat, 512)
    while (world.colliders.len() === count && !next.next().done) { /* step to staging */ }
    next.return()
    expect(world.colliders.len()).toBe(count)
    expect(rock.holds(x, 1, z)).toBe(true)
    drain(field.rebuildSteps([], [], flat, 512))
    expect(world.colliders.len()).toBe(1)
    expect(field.obstacles()).toHaveLength(0)
    expect(field.group.children).toHaveLength(0)
  } finally {
    field.dispose()
    world.free()
  }
})

it('marks the two banks on the map without painting over the gap or the next world', () => {
  const opposite = { ...cap, z: 16, heading: Math.PI }
  const map = obsidianMap([blade], [cap, opposite], 256, 256)!
  const at = (x: number, z: number) => map[(128 + z) * 256 + x + 128]
  expect(at(blade.x, blade.z)).toBeTruthy()
  expect(at(cap.x, -2)).toBeTruthy()
  expect(at(cap.x, 8)).toBeFalsy()
  expect(at(cap.x, 18)).toBeTruthy()
  expect(obsidianMap([], [], 256, 256)).toBeUndefined()
})
