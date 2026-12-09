// RayCaster (vehicles/rayCast.ts) casts a vehicle's rays one level below the world's
// castRayAndGetNormal to skip its per-call garbage. Bugs it catches: any ray it answers
// differently, to the bit (a hit missed or added, a different collider, distance or normal),
// a filter (groups, sensors, the excluded body) lost on the way down, or a hit overwritten in
// another slot.
import { beforeAll, expect, it } from 'vitest'
import { createWorld, GROUP_TERRAIN, GROUP_VEHICLE, GROUP_ALL, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { RayCaster } from '../../src/vehicles/rayCast'
import { island } from '../bots/island'

beforeAll(async () => { await initPhysics() })

/** A small deterministic generator, so a failure names a ray that can be cast again. */
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = Math.imul(s, 1664525) + 1013904223 >>> 0) / 4294967296) }

it('answers every ray as the world does, to the bit, with each filter', () => {
  const world = createWorld(9.81)
  const terrain = island(world, 1, { kind: 0 })
  const rand = lcg(7)
  const at = (x: number, z: number) => terrain.heightAt(x, z)
  // Boxes in the terrain group, vehicles in theirs, a sensor, and the body to exclude.
  const centre = terrain.spawnPoint(0).position
  const bodies: RAPIER.RigidBody[] = []
  for (let i = 0; i < 40; i++) {
    const x = centre.x + (rand() - .5) * 60, z = centre.z + (rand() - .5) * 60
    const dynamic = i % 3 === 0
    const body = world.createRigidBody((dynamic ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.fixed()).setTranslation(x, at(x, z) + .5 + rand() * 2, z))
    const desc = RAPIER.ColliderDesc.cuboid(.4 + rand(), .3 + rand() * .5, .4 + rand())
      .setCollisionGroups(i % 4 === 0 ? groups(GROUP_VEHICLE, GROUP_ALL) : groups(GROUP_TERRAIN, GROUP_ALL))
    if (i % 7 === 0) desc.setSensor(true)
    world.createCollider(desc, body)
    bodies.push(body)
  }
  world.step()
  const caster = new RayCaster(2)
  const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  const filters: [RAPIER.QueryFilterFlags, number | undefined][] = [
    [RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_VEHICLE, GROUP_TERRAIN)],
    [RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined],
    [0 as RAPIER.QueryFilterFlags, groups(GROUP_VEHICLE, GROUP_ALL)],
  ]
  let hits = 0
  for (let i = 0; i < 6000; i++) {
    const x = centre.x + (rand() - .5) * 70, z = centre.z + (rand() - .5) * 70
    const origin = { x, y: at(x, z) + .2 + rand() * 4, z }
    const down = i % 4 !== 0
    const dir = down ? { x: 0, y: -1, z: 0 } : (() => { const a = rand() * 6.283, y = -rand(); const h = Math.sqrt(1 - y * y); return { x: Math.cos(a) * h, y, z: Math.sin(a) * h } })()
    const [flags, g] = filters[i % filters.length]
    const exclude = i % 2 ? bodies[i % bodies.length] : undefined
    const reach = 1 + rand() * 8
    ray.origin = origin; ray.dir = dir
    const want = world.castRayAndGetNormal(ray, reach, true, flags, g, undefined, exclude)
    const got = caster.cast(world, origin, dir, reach, true, flags, g, exclude, i & 1)
    if (!want) { expect(got, `ray ${i}`).toBeNull(); continue }
    hits++
    expect(got, `ray ${i}`).not.toBeNull()
    expect(got!.collider.handle).toBe(want.collider.handle)
    expect(Object.is(got!.timeOfImpact, want.timeOfImpact)).toBe(true)
    expect([got!.normal.x, got!.normal.y, got!.normal.z]).toEqual([want.normal.x, want.normal.y, want.normal.z])
    expect(got!.featureType).toBe(want.featureType)
    expect(got!.featureId).toBe(want.featureId)
  }
  // Most rays land, on the ground or a box: the comparison is not of misses alone.
  expect(hits).toBeGreaterThan(4000)
  caster.dispose()
  world.free()
})

it('keeps a hit in its slot while another slot is cast', () => {
  const world = createWorld(9.81)
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  world.createCollider(RAPIER.ColliderDesc.cuboid(50, 1, 50), body)
  world.step()
  const caster = new RayCaster(2)
  const down = { x: 0, y: -1, z: 0 }
  const a = caster.cast(world, { x: 0, y: 3, z: 0 }, down, 10, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, 0)!
  const b = caster.cast(world, { x: 0, y: 6, z: 0 }, down, 10, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, 1)!
  expect(a.timeOfImpact).toBeCloseTo(2, 5)
  expect(b.timeOfImpact).toBeCloseTo(5, 5)
  expect(a).not.toBe(b)
  // The excluded body's own collider is skipped, as by the world.
  expect(caster.cast(world, { x: 0, y: 3, z: 0 }, down, 10, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, body)).toBeNull()
  caster.dispose()
  world.free()
})

it('falls back to the world call on a stand-in world without a raw broad phase', () => {
  const seen: unknown[] = []
  const world = { castRayAndGetNormal: (...args: unknown[]) => { seen.push(args); return null } } as unknown as RAPIER.World
  const caster = new RayCaster()
  expect(caster.cast(world, { x: 1, y: 2, z: 3 }, { x: 0, y: -1, z: 0 }, 4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, 5, undefined)).toBeNull()
  expect(seen).toHaveLength(1)
})
