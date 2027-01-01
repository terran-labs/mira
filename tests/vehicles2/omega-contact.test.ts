import { beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { RAPIER, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics } from '../../src/core/physics'
import { Omega, OMEGA_MASS } from '../../src/vehicles/omega/Omega'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS, wheelZ } from '../../src/vehicles/omega/omegaChassis'
import { harness } from './harness'

beforeAll(initPhysics)

const ribHeight = .05
const ribHalfLength = .7
const ribAngle = Math.atan(ribHeight / ribHalfLength)

function descend(config: number, roll: number, heading: number, friction: number, rib: boolean, slopeAngle = 1.02) {
  const h = harness(9.81, false)
  const lateral = new Vector3(0, 0, 1)
  const slope = new Quaternion().setFromAxisAngle(lateral, slopeAngle)
  const along = new Vector3(-1, 0, 0).applyQuaternion(slope)
  const at = (x: number, y: number, z: number) => new Vector3(x, y, z).applyQuaternion(slope).add(new Vector3(0, 65, 0))
  const mount = (shape: RAPIER.ColliderDesc, x: number, y: number, z: number) => {
    const p = at(x, y, z)
    h.world.createCollider(shape.setTranslation(p.x, p.y, p.z).setRotation(slope)
      .setFriction(friction).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  }
  mount(RAPIER.ColliderDesc.cuboid(65, .2, 12), 0, -.2, 0)
  if (rib) {
    const points: number[] = []
    for (const z of [-.45, .45]) {
      points.push(-ribHalfLength, -.15, z, -ribHalfLength, -.002, z, 0, ribHeight, z,
        ribHalfLength, -.002, z, ribHalfLength, -.15, z)
    }
    mount(RAPIER.ColliderDesc.convexHull(new Float32Array(points))!, 1, 0, .73)
  }
  const start = at(6, roll === Math.PI ? 1.065 : 1.115, 0)
  const v = new Omega(h.game, h.terrain, start, 0, config)
  const rotation = slope.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), heading))
    .multiply(new Quaternion().setFromAxisAngle(lateral, roll))
  const drawn = new Quaternion()
  try {
    v.isLocal = false
    v.body.setRotation(rotation, true)
    v.body.setLinvel(along.clone().multiplyScalar(slopeAngle === 0 ? 0 : 7), true)
    let turn = 0, controllerTorque = 0, clearWheels = false
    for (let i = 0; i < 100; i++) {
      h.step(v)
      turn = Math.max(turn, rotation.angleTo(drawn.copy(v.body.rotation())))
      if (v.wheelsGrounded === 0) {
        clearWheels = true
        const t = v.body.userTorque()
        controllerTorque = Math.max(controllerTorque, Math.hypot(t.x, t.y, t.z))
      }
    }
    return { turn, controllerTorque, clearWheels, travel: new Vector3().copy(v.body.translation()).sub(start).dot(along) }
  } finally {
    v.dispose()
    h.world.free()
  }
}

describe('Omega chassis contact (#578)', () => {
  it.each(OMEGA_BUILDS.map(build => [build.name, build.id] as const))('%s catches a rock rib from either heading with its wheels clear', (_name, config) => {
    for (const heading of [0, Math.PI]) {
      const result = descend(config, Math.PI / 2, heading, 1, true)
      expect(result.clearWheels).toBe(true)
      expect(result.controllerTorque).toBe(0)
      expect(result.turn).toBeGreaterThan(ribAngle)
    }
  })

  it('lets the roof catch a rock rib, slide on ice, and settle on flat ground', () => {
    const rock = descend(0, Math.PI, 0, 1, true)
    const ice = descend(0, Math.PI, 0, .06, false)
    const level = descend(0, Math.PI, 0, 1, false, 0)

    expect(rock.turn).toBeGreaterThan(ribAngle)
    expect(rock.controllerTorque).toBe(0)
    expect(ice.travel).toBeGreaterThan(rock.travel)
    expect(ice.turn).toBeLessThan(ribAngle)
    expect(level.travel).toBeCloseTo(0, 2)
    expect(level.turn).toBeLessThan(ribAngle)
  })

  it.each(OMEGA_BUILDS.map(build => [build.name, build.id] as const))(
    '%s preserves exact mass, CoM, principal inertia, and 4-collider Min friction setup',
    (_name, config) => {
      const h = harness()
      const v = new Omega(h.game, h.terrain, new Vector3(0, 2, 0), 0, config)
      try {
        h.world.step()
        const extra = v.build.is6x6 ? OMEGA.stretch : 0
        expect(v.body.collider(0).shapeType()).toBe(RAPIER.ShapeType.ConvexPolyhedron)
        expect(v.body.numColliders()).toBe(4)

        const m = OMEGA_MASS * v.build.weight
        const long = OMEGA.length + extra
        let centre = 0
        for (const w of v.build.wheels) centre += wheelZ(w) / v.build.wheels.length

        expect(v.body.mass()).toBeCloseTo(m, 3)
        const com = v.body.localCom()
        expect(com.x).toBeCloseTo(0, 5)
        expect(com.y).toBeCloseTo(-0.28, 5)
        expect(com.z).toBeCloseTo(centre, 5)

        const pi = v.body.principalInertia()
        const pf = new Quaternion().copy(v.body.principalInertiaLocalFrame())
        // Project principal inertia back to body axes so axis permutation in Rapier's eigensolver is invariant.
        const bodyMoment = (axis: Vector3) => {
          const local = axis.clone().applyQuaternion(pf.clone().invert())
          return local.x * local.x * pi.x + local.y * local.y * pi.y + local.z * local.z * pi.z
        }
        expect(bodyMoment(new Vector3(1, 0, 0))).toBeCloseTo(m / 12 * (1.6 * 1.6 + long * long), 2)
        expect(bodyMoment(new Vector3(0, 1, 0))).toBeCloseTo(m / 12 * (OMEGA.width * OMEGA.width + long * long), 2)
        expect(bodyMoment(new Vector3(0, 0, 1))).toBeCloseTo(m / 12 * (OMEGA.width * OMEGA.width + 1.6 * 1.6) * 1.5, 2)

        const frictions: number[] = []
        for (let i = 0; i < v.body.numColliders(); i++) {
          const c = v.body.collider(i)
          expect(c.frictionCombineRule()).toBe(RAPIER.CoefficientCombineRule.Min)
          frictions.push(c.friction())
        }
        frictions.sort((a, b) => a - b)
        const expected = [0.35, 0.35, 1, 1]
        for (let i = 0; i < expected.length; i++) expect(frictions[i]).toBeCloseTo(expected[i], 5)
      } finally {
        v.dispose()
        h.world.free()
      }
    },
  )
})
