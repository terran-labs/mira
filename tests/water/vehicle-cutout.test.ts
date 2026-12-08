/**
 * The dry cockpit (issue 424), what must stay true:
 *
 *  - Water inside the cockpit of the vehicle being driven is not drawn, however the vehicle is
 *    turned or pitched. The bug: a sheet of sea across the driver's lap as the buggy sank.
 *  - Water outside the hull is never cut, so the sea still meets the bodywork.
 *  - A sunk vehicle does not open a hole in the surface over it.
 *  - Off, nothing is cut.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  COCKPIT_VOLUMES, cockpitDistance, cockpitVolumeOf, insideCockpit, refreshCutout, setCutoutSubject,
} from '../../src/world/water/vehicleCutout'
import { waterVehicleCutout } from '../../src/world/water/params'

const buggy = COCKPIT_VOLUMES.buggy
/** The driver's eye in each vehicle's frame (MiraBuggy RIDE_HEIGHT, GameJet eye, lowwing eye). */
const EYES: Record<string, [number, number, number]> = { buggy: [0, 0.94, 0], jet: [0, 0.362, -1.379], hovercraft: [0, 0.82, -0.63] }

/** A vehicle at `position`, turned `heading` and pitched `pitch` (radians, nose down positive). */
function vehicleAt(position: THREE.Vector3, heading = 0, pitch = 0): THREE.Object3D {
  const o = new THREE.Object3D()
  o.position.copy(position)
  o.rotation.set(-pitch, heading, 0, 'YXZ')
  o.updateMatrixWorld(true)
  return o
}
const inverseOf = (o: THREE.Object3D) => o.matrixWorld.clone().invert().elements
const world = (o: THREE.Object3D, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(o.matrixWorld)

let frame = 1000
afterEach(() => { setCutoutSubject(null); waterVehicleCutout.value = waterVehicleCutout.def.default; refreshCutout(++frame) })

describe('the cockpit volume', () => {
  it('holds the driver\'s eye and the lap below it, in every vehicle with a cockpit', () => {
    for (const kind of ['buggy', 'jet', 'hovercraft']) {
      const v = cockpitVolumeOf(kind)!
      const [x, y, z] = EYES[kind]
      expect(cockpitDistance(x, y, z, v), `${kind}, eye`).toBeLessThan(0)
      expect(cockpitDistance(x, y - 0.3, z, v), `${kind}, lap`).toBeLessThan(0)
      // The rounding never exceeds the box, or the distance would not be a box's.
      expect(v.radius).toBeLessThanOrEqual(Math.min(...v.half))
    }
    expect(cockpitVolumeOf('buggy-syn3h')).toBe(buggy)
    expect(cockpitVolumeOf('tank')).toBeNull()
  })

  it('stays inside the bodywork: the fenders, nose, tail and the sea beside the hull are outside it', () => {
    // Buggy body: fenders out past x 0.55, nose at z -1.96, tail at z 2.05, floor at y -0.08.
    for (const [x, y, z] of [[0.6, 0.6, 0], [-0.6, 0.6, 0], [0, 0.6, -1.2], [0, 0.6, 1.4], [0, 0.1, 0], [0, 1.2, 0], [1.5, 0.7, 0.1]]) {
      expect(cockpitDistance(x, y, z, buggy), `${x}, ${y}, ${z}`).toBeGreaterThan(0)
    }
  })
})

describe('water in and around a sinking buggy', () => {
  const sea = 10

  it('is cut inside the cockpit as the waterline passes through it', () => {
    // The origin from 0.5 to 0.9 m under the surface: the waterline crosses the tub and canopy.
    for (const sunk of [0.5, 0.7, 0.9]) {
      const o = vehicleAt(new THREE.Vector3(40, sea - sunk, -25), 1.1)
      const inv = inverseOf(o)
      const lap = world(o, 0, sunk, 0)
      expect(lap.y).toBeCloseTo(sea, 6)
      expect(insideCockpit(lap.x, lap.y, lap.z, inv, buggy), `sunk ${sunk}`).toBe(true)
      // The same waterline at the fenders and a metre off the side is left alone.
      for (const x of [0.7, -0.7, 1.6]) {
        const p = world(o, x, sunk, 0)
        expect(insideCockpit(p.x, p.y, p.z, inv, buggy), `sunk ${sunk}, x ${x}`).toBe(false)
      }
    }
  })

  it('follows the vehicle through a 35 degree nose dive and any heading', () => {
    for (const heading of [0, 0.9, 2.4, -1.7]) {
      const o = vehicleAt(new THREE.Vector3(-12, sea - 0.7, 31), heading, 35 * Math.PI / 180)
      const inv = inverseOf(o)
      // Points of the vehicle's own frame, carried into the world and back.
      const inside = world(o, 0.1, 0.75, 0.2), fender = world(o, 0.7, 0.6, 0.2), ahead = world(o, 0, 0.7, -1.3)
      expect(insideCockpit(inside.x, inside.y, inside.z, inv, buggy)).toBe(true)
      expect(insideCockpit(fender.x, fender.y, fender.z, inv, buggy)).toBe(false)
      expect(insideCockpit(ahead.x, ahead.y, ahead.z, inv, buggy)).toBe(false)
      // A point in the back of the level cockpit is outside the pitched one:
      // the test must use the vehicle's frame, not the world's axes.
      const unpitched = vehicleAt(o.position, heading)
      const lapLevel = world(unpitched, 0, 0.71, 0.7)
      expect(insideCockpit(lapLevel.x, lapLevel.y, lapLevel.z, inverseOf(unpitched), buggy)).toBe(true)
      expect(insideCockpit(lapLevel.x, lapLevel.y, lapLevel.z, inv, buggy)).toBe(false)
    }
  })

  it('leaves the surface whole over a vehicle 2 m under', () => {
    const o = vehicleAt(new THREE.Vector3(5, sea - 2 - 1.05, 5), 0.4, 0.2)
    const inv = inverseOf(o)
    for (let x = -3; x <= 3; x += 0.25) for (let z = -3; z <= 3; z += 0.25) {
      expect(insideCockpit(5 + x, sea, 5 + z, inv, buggy)).toBe(false)
    }
  })

  it('cuts nothing when off, with no volume, or for a point that is not finite', () => {
    const o = vehicleAt(new THREE.Vector3(0, sea - 0.7, 0))
    const inv = inverseOf(o), lap = world(o, 0, 0.7, 0)
    expect(insideCockpit(lap.x, lap.y, lap.z, inv, buggy)).toBe(true)
    expect(insideCockpit(lap.x, lap.y, lap.z, inv, buggy, false)).toBe(false)
    expect(insideCockpit(lap.x, lap.y, lap.z, inv, null)).toBe(false)
    expect(insideCockpit(Number.NaN, lap.y, lap.z, inv, buggy)).toBe(false)
  })
})

describe('what the water\'s shader is given each frame', () => {
  it('is inactive at 0 and for a vehicle without a cockpit, active for the driven buggy', () => {
    const o = vehicleAt(new THREE.Vector3(3, 9.3, -4), 0.7, 0.3)
    setCutoutSubject(() => ({ kind: 'buggy', object: o }))
    waterVehicleCutout.value = 0
    expect(refreshCutout(++frame).box.w).toBe(0)
    waterVehicleCutout.value = 1
    const live = refreshCutout(++frame)
    expect(live.box.w).toBe(1)
    expect([live.box.x, live.box.y, live.box.z]).toEqual([...buggy.half])
    expect(live.offset.w).toBe(buggy.radius)
    // The matrix it carries takes the world back to the vehicle's frame.
    const back = world(o, 0.2, 0.7, -0.1).applyMatrix4(live.inverse)
    expect(back.x).toBeCloseTo(0.2, 6); expect(back.y).toBeCloseTo(0.7, 6); expect(back.z).toBeCloseTo(-0.1, 6)
    setCutoutSubject(() => ({ kind: 'tank', object: o }))
    expect(refreshCutout(++frame).box.w).toBe(0)
    setCutoutSubject(null)
    expect(refreshCutout(++frame).box.w).toBe(0)
  })

  it('is inactive for a vehicle whose position is not finite', () => {
    const o = vehicleAt(new THREE.Vector3(0, 9, 0))
    o.matrixWorld.elements[13] = Number.NaN
    setCutoutSubject(() => ({ kind: 'buggy', object: o }))
    waterVehicleCutout.value = 1
    expect(refreshCutout(++frame).box.w).toBe(0)
  })
})
