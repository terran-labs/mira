/**
 * What looks solid stops a vehicle, and what stands does not fold (issue 1011).
 *
 * The bug this catches: the owner drove a Buggy straight through a Cathedral Fig's prop roots (his
 * "mangrove"), and watched ten-metre tree ferns lie down from the ground when nudged.
 *
 * It runs over VEGETATION_KINDS, which is built from the generators' species lists: a new species
 * is driven at without an edit here. No stiffness, sway or radius is typed below. Every threshold
 * comes from the plant's recorded shape or the parameter registry.
 *
 * Each kind is planted twice, the two ways the game plants a plant: as a streamed static tree and
 * as a spring plant. A box hull is driven at walking pace at its trunk and at every root a vehicle
 * can reach, then driven back out. The fall of a real vehicle onto a root, and whether one is
 * thrown, is tests/vehicles2/vegetation-contact-1011.test.ts.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initPhysics, RAPIER, groups, GROUP_ALL, GROUP_VEHICLE } from '../../src/core/physics'
import { mainTrunk } from '../../src/world/terrain/hardParts'
import { vegBumperHeight, vegRootFloor, vegRootReach, vegStandTilt, vegetationContact } from '../../src/world/terrain/vegetationContact'
import { VEGETATION_KINDS } from '../../src/world/terrain/vegetationKinds'
import { type Planted, leanOf, plant, strutAt } from './vegetationRig'

beforeAll(initPhysics)

const DT = 1 / 60
/** Walking pace, metres a second. */
const PACE = 1.5
/** The box hull: half length (along x, its drive line), half height, half width. It spans a bumper's height. */
const HULL = { x: 1.6, y: 0.45, z: 0.9 }

/**
 * The hull runs on a rail along x: a driver holding the line. Left free it slides round a trunk,
 * which is right in the game and proves nothing here. The real vehicles in
 * tests/vehicles2/vegetation-contact-1011.test.ts are free to slide, climb and be thrown.
 */
function hull(world: RAPIER.World, x: number, y: number, z: number) {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z)
    .setGravityScale(0).lockRotations().enabledTranslations(true, false, false).setCcdEnabled(true))
  world.createCollider(RAPIER.ColliderDesc.cuboid(HULL.x, HULL.y, HULL.z).setDensity(40)
    .setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)), body)
  return body
}

/**
 * Drive the hull along +x toward `tx` for `seconds`, by a motor that only ever asks for walking
 * pace. Returns how far its nose got (0 at the target), the fastest it went, and the most the
 * plant leaned.
 */
function drive(world: RAPIER.World, planted: Planted, body: RAPIER.RigidBody, tx: number, seconds: number, sign: 1 | -1) {
  let nose = -Infinity, fastest = 0, lean = 0
  const mass = body.mass()
  for (let i = 0; i < seconds / DT; i++) {
    // A motor, not a teleport: it closes a share of the gap to walking pace each step.
    body.applyImpulse({ x: (sign * PACE - body.linvel().x) * 0.25 * mass, y: 0, z: 0 }, true)
    planted.step(body, DT)
    world.step()
    const p = body.translation(), u = body.linvel()
    expect(Number.isFinite(p.x + p.y + p.z + u.x + u.y + u.z)).toBe(true)
    nose = Math.max(nose, p.x - tx + HULL.x)
    fastest = Math.max(fastest, Math.hypot(u.x, u.y, u.z))
    lean = Math.max(lean, leanOf(planted.tilt))
  }
  return { nose, fastest, lean }
}

describe('every plant kind stops a vehicle over its visible hard extent (#1011)', () => {
  for (const kind of VEGETATION_KINDS) {
    const shape = kind.hard()
    const trunk = mainTrunk(shape)
    // A kind whose generator records no trunk is leaves and reeds: it is soft by definition.
    if (!trunk) continue
    const contact = vegetationContact(shape, 1, 1)
    if (contact.cls === 'soft') continue

    for (const how of ['static', 'spring'] as const) {
      it(`${kind.id} as a ${how} plant: trunk and roots stop a hull, it backs out, nothing launches`, () => {
        const y = vegBumperHeight.value + 0.3
        // The trunk where the hull meets it, and every root that crosses the hull's height.
        const targets: { x: number; z: number; r: number; what: string }[] = []
        const at = strutAt(trunk, y)
        if (at) targets.push({ ...at, what: 'trunk' })
        shape.struts.forEach((s, i) => {
          if (s.role !== 'root' || y > vegRootReach.value) return
          const hit = strutAt(s, y)
          if (hit) targets.push({ ...hit, r: Math.max(hit.r, vegRootFloor.value), what: 'root ' + i })
        })
        expect(targets.length, 'a solid kind has a trunk at bumper height').toBeGreaterThan(0)

        for (const target of targets) {
          const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
          world.timestep = DT
          // The plant is turned so the target lies on the hull's line, on the side it comes from.
          const d = Math.hypot(target.x, target.z)
          const yaw = d > 0.2 ? Math.atan2(-target.z, -target.x) : 0
          const tx = d > 0.2 ? -d : target.x, tz = d > 0.2 ? 0 : target.z
          const planted = plant(world, shape, how, 0, 0, yaw)
          const start = target.r + HULL.x + 2.5
          const body = hull(world, tx - start, y, tz)
          const inward = drive(world, planted, body, tx, 6, 1)
          // Its nose never gets inside the drawn surface. The slack is a contact skin and the lean it is allowed.
          const give = contact.cls === 'standing' && how === 'spring' ? Math.sin(contact.sway) * y : 0
          // A low plant on a spring is allowed to lie down under a hull, as the mushrooms do: it is held to the rest only.
          const stops = how === 'static' || contact.cls === 'standing'
          if (stops) expect(inward.nose, `${target.what}: nose passed the drawn surface`).toBeLessThanOrEqual(-target.r + 0.12 + give + 0.25 * target.r)
          // A plant never adds speed: the motor asks for walking pace and nothing sends it faster.
          expect(inward.fastest, `${target.what}: sped up on contact`).toBeLessThanOrEqual(PACE * 2)
          if (contact.cls === 'standing') {
            expect(inward.lean, `${target.what}: a standing plant folded`).toBeLessThanOrEqual(vegStandTilt.value + 0.02)
          }
          // It can always back out: reversing takes it back to where it started.
          const outward = drive(world, planted, body, tx, 6, -1)
          expect(outward.fastest, `${target.what}: thrown back`).toBeLessThanOrEqual(PACE * 2)
          expect(body.translation().x - tx, `${target.what}: trapped`).toBeLessThanOrEqual(-start + 1)
          planted.physics.dispose()
          world.free()
        }
      })
    }
  }

  it('lists kinds from every generator', () => {
    const biomes = new Set(VEGETATION_KINDS.map(k => k.id.split(':')[0]))
    expect([...biomes].sort()).toEqual(['desert', 'fire', 'forest', 'glacial', 'mire', 'tropic'])
  })
})
