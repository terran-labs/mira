/**
 * Headlights: the visible cone, the ground pool and the player's spot lights read one lamp pose
 * (effects/lamps.ts). Bug: they were three separately authored poses and drifted apart, so a
 * beam in mist pointed one way while its light lay on the ground somewhere else.
 */
import { describe, expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import { createConeBatch, createConeHaze, hasCone, writeVehicleCones } from '../../src/vehicles/effects/cones'
import { headlampMounts } from '../../src/vehicles/effects/headlampOptics'
import { GroundPools } from '../../src/vehicles/effects/pools'
import { LAMP_POSES, groundHit, lampAxis, lampPoseFor, lampRangeScale, poseSpot } from '../../src/vehicles/effects/lamps'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { REY_REST_HEIGHT } from '../../src/vehicles/rey/params'
import { VEHICLE_KINDS } from '../../shared/protocol'
import { underwaterReachScale } from '../../shared/previewParams'

const flat = () => 0
const kinds = ['buggy', 'hovercraft', 'jet', 'tank'] as const

describe('one lamp pose for every view of a headlight', () => {
  it.each(kinds)('%s: the extended spot, visible cone and remote pool land twice as far along the bed', (kind) => {
    const previous = underwaterReachScale.value
    const pools = new GroundPools(1), mesh = createConeBatch(createConeHaze()), pose = lampPoseFor(kind)
    onTestFinished(() => { underwaterReachScale.value = previous; pools.dispose(); mesh.geometry.dispose(); (mesh.material as T.Material).dispose() })
    const object = new T.Group(), lamp = new T.Object3D(), spot = new T.SpotLight()
    const bed = -60, depth = -bed - pose.restHeight
    object.position.y = bed + pose.restHeight - pose.y
    lamp.position.set(pose.x, pose.y, pose.z)
    object.add(lamp); object.updateMatrixWorld(true)
    const point = lamp.getWorldPosition(new T.Vector3()), m = new T.Matrix4()
    poseSpot(spot, pose, pose.x, 1, -Infinity)
    const dryColour = spot.color.clone()
    const measure = (setting: number) => {
      underwaterReachScale.value = setting
      const sourceGain = poseSpot(spot, pose, pose.x, 1, depth)
      expect(spot.color.clone().multiplyScalar(1 / sourceGain).toArray()).toEqual(dryColour.toArray().map(channel => expect.closeTo(channel)))
      const axis = lampAxis(pose, new T.Vector3(), lampRangeScale(depth))
      const length = groundHit(point, axis, spot.distance, () => bed)!
      writeVehicleCones(mesh, 0, object, [lamp], new T.Color(1, 1, 1), 1, m, undefined, pose, [length], [1, 1], [depth])
      mesh.getMatrixAt(0, m)
      const tip = new T.Vector3(0, 0, -1).applyMatrix4(m)
      // The shell can extend past a short axis hit. The bed clips the part below its surface.
      expect(tip.y).toBeLessThanOrEqual(bed + .005)
      const coneLanding = (point.z - tip.z) * ((point.y - bed) / (point.y - tip.y))
      pools.update([{ object, pose, size: 1, strength: 1 }], point, flat, () => {}, 4, 0, () => bed)
      const attr = pools.mesh.geometry.getAttribute('poolAxis')
      const poolLanding = pose.restHeight * attr.getZ(0) / attr.getY(0)
      return { cone: coneLanding, poolLanding, reach: attr.getW(0), face: spot.color.r }
    }
    const old = measure(1), extended = measure(underwaterReachScale.def.default)
    expect(extended.cone).toBeGreaterThanOrEqual(2 * old.cone)
    expect(extended.poolLanding).toBeGreaterThanOrEqual(2 * old.poolLanding)
    expect(extended.reach).toBeGreaterThanOrEqual(2 * old.reach)
    expect(extended.face).toBe(old.face)
    expect(lampRangeScale(-1)).toBe(1)
    const spotAxis = spot.target.position.clone().sub(spot.position)
    expect(pose.restHeight * spotAxis.z / spotAxis.y).toBeCloseTo(extended.cone, 1)
  })
  it.each(kinds)('%s: the cone runs along the spot\'s axis and ends where it lands on flat ground', (kind) => {
    const pose = lampPoseFor(kind), axis = lampAxis(pose, new T.Vector3())
    // The real spot light.
    const spot = new T.SpotLight(); poseSpot(spot, pose, 0)
    const spotAxis = spot.target.position.clone().sub(spot.position).normalize()
    expect(spotAxis.distanceTo(axis)).toBeLessThan(1e-6)
    expect(spot.angle).toBeCloseTo(pose.spread, 9); expect(spot.distance).toBe(pose.reach)
    // The cone: from a lamp at rest height, along the same axis, as long as the axis to the ground.
    const lamp = new T.Object3D(); lamp.position.set(0, pose.restHeight, 0); lamp.updateMatrixWorld(true)
    const origin = new T.Vector3(0, pose.restHeight, 0), length = groundHit(origin, axis, pose.reach, flat)!
    expect(length * Math.abs(axis.z)).toBeCloseTo(pose.landing, 1)
    const mesh = createConeBatch(createConeHaze()), m = new T.Matrix4()
    writeVehicleCones(mesh, 0, lamp, [lamp, lamp], new T.Color(1, 1, 1), 1, m, undefined, pose, [length])
    mesh.getMatrixAt(0, m)
    const tip = new T.Vector3(0, 0, -1).applyMatrix4(m), rim = new T.Vector3(1, 0, -1).applyMatrix4(m)
    // The cone's end lies on the spot's axis, on the ground; its width is the full spot including its penumbra.
    expect(tip.clone().sub(origin).normalize().distanceTo(axis)).toBeLessThan(1e-6)
    expect(tip.y).toBeCloseTo(0, 2)
    expect(rim.distanceTo(tip) / tip.distanceTo(origin)).toBeCloseTo(Math.tan(spot.angle), 6)
  })

  it.each([...kinds, 'cyber', 'omega', 'rey'] as const)('%s: the ground pool is lit by the same lamp, along the same axis', (kind) => {
    const pose = LAMP_POSES[kind], pools = new GroundPools(2), object = new T.Object3D()
    object.position.set(10, pose.restHeight - pose.y, -4); object.rotation.y = .7; object.updateMatrixWorld(true)
    pools.update([{ object, pose, size: 1, strength: 1 }], new T.Vector3(10, 5, 10), flat, (_x, _z, out) => { out.r = out.g = out.b = .5 })
    expect(pools.drawn).toBe(1)
    const g = pools.mesh.geometry, lampA = g.attributes.poolLamp, axisA = g.attributes.poolAxis
    const lamp = new T.Vector3(0, pose.y, pose.z).applyQuaternion(object.quaternion).add(object.position)
    const axis = lampAxis(pose, new T.Vector3()).applyQuaternion(object.quaternion)
    expect(new T.Vector3(lampA.getX(0), lampA.getY(0), lampA.getZ(0)).distanceTo(lamp)).toBeLessThan(1e-5)
    expect(new T.Vector3(axisA.getX(0), axisA.getY(0), axisA.getZ(0)).distanceTo(axis)).toBeLessThan(1e-5)
    expect(lampA.getW(0)).toBeCloseTo(Math.cos(pose.spread), 6); expect(axisA.getW(0)).toBe(pose.reach)
    pools.dispose()
  })

  it('keeps the light on the ground across a diagonal ridge when the vehicle turns', () => {
    const pools = new GroundPools(1), object = new T.Object3D()
    // A crease along the terrain grid's anti-diagonal exposes a patch cutting through the ridge.
    const height = (x: number, z: number) => -Math.abs(x + z)
    object.position.set(.25, 2, -.25)
    object.rotation.y = -.71
    try {
      pools.update([{ object, pose: LAMP_POSES.hovercraft, size: 1, strength: 1 }], object.position, height, () => {})
      expect(pools.drawn).toBe(1)
      const geometry = pools.mesh.geometry, pos = geometry.attributes.position, indices = geometry.index!
      const lift = pos.getY(0) - height(pos.getX(0), pos.getZ(0))
      for (let i = 0; i < geometry.drawRange.count; i += 3) {
        const a = indices.getX(i), b = indices.getX(i + 1), c = indices.getX(i + 2)
        const x = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3
        const z = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3
        const y = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3
        expect(y - height(x, z)).toBeCloseTo(lift, 4)
      }
    } finally { pools.dispose() }
  })

  // Bug: a jet high in the air drew a pool (or a cone ending at a pool) on ground its lamps cannot reach.
  it('a lamp too high for its light to reach the ground throws no pool', () => {
    const pose = LAMP_POSES.jet, pools = new GroundPools(2), object = new T.Object3D()
    object.position.set(0, 150, 0); object.updateMatrixWorld(true)
    pools.update([{ object, pose, size: 1, strength: 1 }], new T.Vector3(0, 150, 10), flat, (_x, _z, out) => { out.r = out.g = out.b = .5 })
    expect(pools.drawn).toBe(0)
    expect(groundHit(new T.Vector3(0, 150, 0), lampAxis(pose, new T.Vector3()), pose.reach, flat)).toBeNull()
    pools.dispose()
  })

  it('gives every registered vehicle an explicit LAMP_POSES entry and seats Rey\'s lamp on Rey\'s drawn body (#663)', () => {
    for (const kind of VEHICLE_KINDS) {
      const key = kind.startsWith('buggy') ? 'buggy' : kind
      expect(key in LAMP_POSES, `LAMP_POSES must declare '${key}' for '${kind}'`).toBe(true)
      const pose = lampPoseFor(kind)
      if (!kind.startsWith('buggy')) expect(pose, `${kind} must not silently fall back to LAMP_POSES.buggy`).not.toBe(LAMP_POSES.buggy)
    }

    const rey = lampPoseFor('rey')
    expect(rey).toBe(LAMP_POSES.rey)
    expect(hasCone('rey')).toBe(false)
    expect(headlampMounts('rey', rey)).toBeNull()
    expect(rey.restHeight).toBeCloseTo(REY_REST_HEIGHT + rey.y, 6)

    const rig = new ReyRig()
    try {
      rig.object.updateMatrixWorld(true)
      // Inactive detail levels include the folded-away deck. Only the visible
      // rider should determine how far the lamp sits from the front of the suit.
      const box = new T.Box3()
      rig.object.traverseVisible(part => {
        if (part instanceof T.Mesh) box.expandByObject(part, true)
      })
      // Within Rey's torso/shoulder width, vertical body span, and flush with Rey's front face (not Buggy z = -1.74).
      expect(rey.x).toBeGreaterThan(0)
      expect(rey.x).toBeLessThan(0.315)
      expect(rey.x).toBeLessThan(box.max.x)
      expect(rey.y).toBeGreaterThan(box.min.y)
      expect(rey.y).toBeLessThan(box.max.y)
      expect(rey.z).toBeLessThan(0)
      expect(Math.abs(rey.z - box.min.z)).toBeLessThan(0.15)

      // SpotLight aimed from Rey's chest lands cleanly on flat ground ahead of Rey.
      const spot = new T.SpotLight()
      poseSpot(spot, rey, rey.x)
      const axis = spot.target.position.clone().sub(spot.position).normalize()
      const hit = groundHit(new T.Vector3(0, rey.restHeight, 0), axis, rey.reach, flat)
      expect(hit).not.toBeNull()
      expect(hit! * Math.abs(axis.z)).toBeCloseTo(rey.landing, 1)
    } finally {
      rig.dispose()
    }
  })

  it('keeps pool slopes finite when a narrow downward beam fits inside a single terrain cell', () => {
    const pools = new GroundPools(1), object = new T.Object3D()
    object.position.set(0, 2, 0); object.updateMatrixWorld(true)
    const straightDown = { x: 0, y: 0, z: 0, restHeight: 2, landing: 0, spread: 0, reach: 10 }
    try {
      pools.update([{ object, pose: straightDown, size: 1, strength: 1 }], object.position, flat, () => {})
      expect(pools.drawn).toBe(1)
      const slopes = pools.mesh.geometry.attributes.poolSlope as T.BufferAttribute
      for (let i = 0; i < slopes.count; i++) {
        expect(Number.isFinite(slopes.getX(i))).toBe(true)
        expect(Number.isFinite(slopes.getY(i))).toBe(true)
      }
    } finally { pools.dispose() }
  })
})
