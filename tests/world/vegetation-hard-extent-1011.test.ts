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
 * can reach, then driven back out.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, groups, GROUP_ALL, GROUP_VEHICLE } from '../../src/core/physics'
import { mainTrunk } from '../../src/world/terrain/hardParts'
import { vegBumperHeight, vegRootFloor, vegRootReach, vegStandTilt, vegetationContact } from '../../src/world/terrain/vegetationContact'
import { VEGETATION_KINDS } from '../../src/world/terrain/vegetationKinds'
import { type Planted, leanOf, plant, strutAt } from './vegetationRig'

beforeAll(initPhysics)

const DT = 1 / 60
/** Walking pace, metres a second. */
const PACE = 1.5
/** The box hull: half width, half height, half length. It spans a bumper's height. */
const HULL = { x: 0.9, y: 0.45, z: 1.6 }

function hull(world: RAPIER.World, x: number, y: number, z: number, heading: number) {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z)
    .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading))
    .setGravityScale(0).setAngularDamping(6).setCcdEnabled(true))
  world.createCollider(RAPIER.ColliderDesc.cuboid(HULL.x, HULL.y, HULL.z).setDensity(40)
    .setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)), body)
  return body
}

/**
 * Drive the hull from `reach` metres out along the level line through (tx, tz) for `seconds`, by a
 * motor that only ever asks for walking pace. Returns how far its nose got along that line (0 at
 * the target), the fastest it went, and the most the plant leaned.
 */
function drive(world: RAPIER.World, planted: Planted, body: RAPIER.RigidBody, dirX: number, dirZ: number, tx: number, tz: number, seconds: number, sign: 1 | -1) {
  let nose = -Infinity, fastest = 0, lean = 0, rise = 0
  const mass = body.mass()
  for (let i = 0; i < seconds / DT; i++) {
    const v = body.linvel()
    const along = v.x * dirX + v.z * dirZ
    // A motor, not a teleport: it closes a share of the gap to walking pace each step.
    const push = (sign * PACE - along) * 0.25 * mass
    body.applyImpulse({ x: dirX * push, y: 0, z: dirZ * push }, true)
    planted.step(body, DT)
    world.step()
    const p = body.translation(), u = body.linvel()
    expect(Number.isFinite(p.x + p.y + p.z + u.x + u.y + u.z)).toBe(true)
    nose = Math.max(nose, (p.x - tx) * dirX + (p.z - tz) * dirZ + HULL.z)
    fastest = Math.max(fastest, Math.hypot(u.x, u.y, u.z))
    rise = Math.max(rise, Math.abs(u.y))
    lean = Math.max(lean, leanOf(planted.tilt))
  }
  return { nose, fastest, lean, rise }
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
          const planted = plant(world, shape, how)
          // Along the line from outside the plant through the target, toward the plant's axis.
          const d = Math.hypot(target.x, target.z)
          const dirX = d > 0.2 ? -target.x / d : 1, dirZ = d > 0.2 ? -target.z / d : 0
          const start = target.r + HULL.z + 2.5
          const body = hull(world, target.x - dirX * start, y, target.z - dirZ * start, Math.atan2(-dirX, -dirZ))
          const inward = drive(world, planted, body, dirX, dirZ, target.x, target.z, 6, 1)
          // Its nose never gets inside the drawn surface. The slack is a contact skin and the lean it is allowed.
          const give = contact.cls === 'standing' && how === 'spring' ? Math.sin(contact.sway) * y : 0
          expect(inward.nose, `${target.what}: nose passed the drawn surface`).toBeLessThanOrEqual(-target.r + 0.12 + give + 0.25 * target.r)
          // A plant never adds speed: the motor asks for walking pace and nothing sends it faster or upward.
          expect(inward.fastest, `${target.what}: sped up on contact`).toBeLessThanOrEqual(PACE * 2)
          expect(inward.rise, `${target.what}: thrown upward`).toBeLessThanOrEqual(PACE)
          if (contact.cls === 'standing') {
            expect(inward.lean, `${target.what}: a standing plant folded`).toBeLessThanOrEqual(vegStandTilt.value + 0.02)
          }
          // It can always back out: reversing takes it back to where it started.
          drive(world, planted, body, dirX, dirZ, target.x, target.z, 6, -1)
          const p = body.translation()
          const back = (p.x - target.x) * dirX + (p.z - target.z) * dirZ
          expect(back, `${target.what}: trapped`).toBeLessThanOrEqual(-start + 1)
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
