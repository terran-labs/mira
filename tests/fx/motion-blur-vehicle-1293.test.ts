import { describe, expect, it } from 'vitest'
import { BoxGeometry, Group, Mesh, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { VehicleMotion } from '../../src/fx/post/motion'

function fixture(distance: number) {
  const car = new Group()
  const cab = new Mesh(new BoxGeometry(2, 1.5, 4))
  cab.position.y = 0.5
  car.add(cab)
  const wheel = { y: -0.2, radius: 0.4 }
  car.userData.vehicleTouch = () => ({ wheels: [wheel] })
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 1000)
  camera.position.set(0, 5, distance)
  camera.lookAt(car.position)
  camera.updateMatrixWorld()
  const motion = new VehicleMotion()
  motion.update(car, camera, 0, true)
  const local = (point: Vector3) => point.clone().applyMatrix4(car.matrixWorld)
    .applyMatrix4(camera.matrixWorldInverse).applyMatrix4(motion.invVehicleView)
  const inside = (point: Vector3) => {
    const p = local(point), h = motion.halfExtents
    return Math.abs(p.x) <= h.x && Math.abs(p.y) <= h.y && Math.abs(p.z) <= h.z
  }
  const project = (point: Vector3) => point.clone().applyMatrix4(car.matrixWorld).project(camera)
  const previous = (point: Vector3) => local(point).applyMatrix4(motion.prevVehicleClip)
  return { car, wheel, camera, motion, inside, project, previous }
}

describe('motion blur on the watched vehicle (#1293)', () => {
  it.each([18, 25, 32])('keeps a tracked decal still at %i m while the ground moves', distance => {
    const { car, camera, motion, inside, project, previous, wheel } = fixture(distance)
    const decal = new Vector3(0.9, 1, 1.9)
    const road = new Vector3(1, -0.75, 2)
    const before = road.clone().project(camera)
    car.position.z = -98.8 / 60
    camera.position.z = distance + car.position.z
    camera.updateMatrixWorld()
    wheel.y += 0.05
    motion.update(car, camera, 1 / 60, false)
    expect(inside(decal)).toBe(true)
    expect(previous(decal).distanceTo(project(decal))).toBeLessThan(1e-8)
    expect(inside(road)).toBe(false)
    expect(road.project(camera).distanceTo(before)).toBeGreaterThan(0)
  })

  it('follows wheel travel on a rotated chassis without capturing snow below the tread', () => {
    const { car, wheel, camera, motion, inside } = fixture(25)
    car.rotation.set(0.2, 1.1, 0.1)
    wheel.y -= 0.2
    motion.update(car, camera, 1 / 60, false)
    const tread = new Vector3(1, wheel.y - wheel.radius, 1)
    expect(inside(tread)).toBe(true)
    expect(inside(tread.add(new Vector3(0, -0.15, 0)))).toBe(false)
    expect(inside(new Vector3(1.5, 0, 0))).toBe(false)
  })

  it('preserves a spin against a fixed camera and drops old poses across cuts and swaps', () => {
    const { car, camera, motion, project, previous } = fixture(32)
    const lamp = new Vector3(0.8, 0.2, 1.8)
    const original = project(lamp)
    car.rotation.y = 0.4
    expect(motion.update(car, camera, 0.02, false)).toBe(true)
    expect(previous(lamp).distanceTo(original)).toBeLessThan(1e-8)
    expect(previous(lamp).distanceTo(project(lamp))).toBeGreaterThan(0.001)
    car.position.x = 3
    motion.update(car, camera, 0.04, true)
    expect(previous(lamp).distanceTo(project(lamp))).toBeLessThan(1e-8)
    motion.update(new Mesh(new BoxGeometry()), camera, 0.06, false)
    car.position.x = 0
    motion.update(car, camera, 0.08, false)
    expect(previous(lamp).distanceTo(project(lamp))).toBeLessThan(1e-8)
    motion.update(null, camera, 0.1, false)
    expect(motion.halfExtents.x).toBeLessThan(0)
  })
})
