/**
 * The build camera (#542): the roam camera with buttons. What would be a bug to a player:
 *  - turning or coming closer swings away from what they were looking at;
 *  - the first press of a button makes the view jump;
 *  - the camera goes under the ground, or never lets go once they fly or look for themselves;
 *  - the plain roam camera, which has none of this, changes with it;
 *  - on an upright phone, what they are looking at is behind the card that covers the top half, from the
 *    start or once they turn the phone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Object3D, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { CAMERA_MODE, ChaseCamera, camMode, camRoamSpeed } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

let chase: ChaseCamera, camera: PerspectiveCamera, win: EventTarget
const step = (n = 90) => { for (let i = 0; i < n; i++) chase.update(1 / 60) }
/** Where the middle of the view meets the ground, which is level at 0. */
const seen = (): Vector3 => {
  const look = camera.getWorldDirection(new Vector3())
  return camera.position.clone().addScaledVector(look, camera.position.y / -look.y)
}
const key = (type: string, code: string) => win.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code }))

beforeEach(() => {
  win = new EventTarget()
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { pointerLockElement: null })
  vi.stubGlobal('HTMLElement', class {})
  camera = new PerspectiveCamera(60)
  const target = new Object3D()
  target.position.set(100, 1, 40)
  chase = new ChaseCamera({ camera, canvas: new EventTarget(), input: { suspended: false, typing: false } } as unknown as Game, { heightAt: () => 0 } as unknown as Terrain)
  chase.target = target
  step(5)
  params.set(camMode.def.id, CAMERA_MODE.roam)
  chase.buildCamera(() => { const at = seen(); return at.distanceTo(camera.position) })
  chase.buildCameraAt(100, 0, 40, 55)
  step()
})
afterEach(() => {
  chase.dispose()
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
  vi.unstubAllGlobals()
})

describe('the build camera', () => {
  it('glides back to orbit and takes off again without cutting on either toggle', () => {
    const high = camera.position.clone()
    chase.buildCamera(null)
    params.set(camMode.def.id, CAMERA_MODE.orbit)
    step(1)
    expect(camera.position.distanceTo(high)).toBeLessThan(1)
    step()
    const low = camera.position.clone()
    expect(low.y).toBeLessThan(high.y)
    params.set(camMode.def.id, CAMERA_MODE.roam)
    chase.buildCamera(() => 55)
    chase.buildCameraAt(100, 0, 40, 55)
    step(1)
    expect(camera.position.distanceTo(low)).toBeLessThan(1)
    step()
    expect(camera.position.y).toBeGreaterThan(low.y)
  })

  it('turns and tilts around the site with Q, E, R and F', () => {
    const site = seen(), start = camera.position.clone()
    const press = (code: string) => { key('keydown', code); step(18); key('keyup', code); step() }
    press('KeyQ')
    expect(camera.position.distanceTo(start)).toBeGreaterThan(1)
    press('KeyE')
    expect(camera.position.distanceTo(start)).toBeLessThan(1)
    press('KeyR')
    expect(camera.position.y).toBeGreaterThan(start.y)
    press('KeyF')
    expect(seen().distanceTo(site)).toBeLessThan(1)
    expect(camera.position.distanceTo(start)).toBeLessThan(1)
  })

  it('starts over the vehicle, looking down at it, clear of the ground', () => {
    expect(seen().distanceTo(new Vector3(100, 0, 40))).toBeLessThan(1)
    expect(camera.position.y).toBeGreaterThan(15)
  })

  it('turns round and closes in on what is in the middle of the view', () => {
    // Somewhere else first: flying lets go of the vehicle, and the next press takes hold of the ground ahead.
    key('keydown', 'KeyD'); step(120); key('keyup', 'KeyD'); step(30)
    const at = seen(), from = camera.position.clone(), far = from.distanceTo(at)
    chase.buildCameraMove(1, 0); chase.buildCameraMove(0, 0); step(5)
    expect(camera.position.distanceTo(from)).toBeLessThan(0.05)
    chase.buildCameraMove(1, 0); step(60); chase.buildCameraMove(0, 0); step()
    expect(camera.position.distanceTo(from)).toBeGreaterThan(10)
    expect(seen().distanceTo(at)).toBeLessThan(0.5)
    chase.buildCameraMove(0, -1); step(30); chase.buildCameraMove(0, 0); step(30)
    expect(camera.position.distanceTo(at)).toBeLessThan(far * 0.8)
    expect(seen().distanceTo(at)).toBeLessThan(0.5)
    chase.buildCameraAbove(); step()
    expect(camera.getWorldDirection(new Vector3()).y).toBeLessThan(-0.99)
    expect(seen().distanceTo(at)).toBeLessThan(2)
    chase.buildCameraAbove(); step()
    expect(camera.getWorldDirection(new Vector3()).y).toBeGreaterThan(-0.8)
  })

  it('never goes through the ground however long a button is held', () => {
    chase.buildCameraMove(0, -1); step(600)
    expect(camera.position.y).toBeGreaterThan(0)
    chase.buildCameraMove(1, 1); step(600)
    expect(camera.position.y).toBeGreaterThan(0)
    expect(camera.position.distanceTo(new Vector3(100, 0, 40))).toBeLessThan(500)
  })

  it('looks where the player looks, from where it stands', () => {
    const from = camera.position.clone()
    chase.look(200, 0); step()
    expect(camera.position.distanceTo(from)).toBeLessThan(0.01)
    expect(seen().distanceTo(new Vector3(100, 0, 40))).toBeGreaterThan(5)
  })

  it('keeps what it looks at in the middle of the screen a phone\'s card leaves clear', () => {
    const middle = -0.57, vehicle = new Vector3(100, 0, 40)
    const shown = (at: Vector3) => { camera.updateMatrixWorld(); return at.clone().project(camera) }
    const under = () => {
      camera.updateMatrixWorld()
      const ray = new Vector3(0, middle, 0.5).unproject(camera).sub(camera.position).normalize()
      return camera.position.clone().addScaledVector(ray, camera.position.y / -ray.y)
    }
    const stays = (at: Vector3) => { const p = shown(at); expect(Math.abs(p.x)).toBeLessThan(0.05); expect(Math.abs(p.y - middle)).toBeLessThan(0.05) }
    chase.buildCamera(() => under().distanceTo(camera.position), () => middle)
    chase.buildCameraAt(vehicle.x, vehicle.y, vehicle.z, 55); step(); stays(vehicle)
    chase.buildCameraMove(1, 0); step(60); chase.buildCameraMove(0, 0); step(); stays(vehicle)
    chase.buildCameraMove(0, -1); step(20); chase.buildCameraMove(0, 0); step(); stays(vehicle)
    chase.buildCameraAbove(); step(); stays(vehicle)
    expect(camera.getWorldDirection(new Vector3()).y).toBeLessThan(-0.99)
    chase.buildCameraAbove(); step()
    // Flown somewhere else, the first press takes hold of the ground there without moving the view.
    key('keydown', 'KeyD'); step(120); key('keyup', 'KeyD'); step(30)
    const from = camera.position.clone(), at = under()
    chase.buildCameraMove(1, 0); chase.buildCameraMove(0, 0); step(5)
    expect(camera.position.distanceTo(from)).toBeLessThan(0.05)
    chase.buildCameraMove(1, 0); step(60); chase.buildCameraMove(0, 0); step(); stays(at)
  })

  it('keeps what it looks at clear of the card when the phone is turned', () => {
    const vehicle = new Vector3(100, 0, 40), upright = () => camera.aspect < 1
    const up = () => { step(); camera.updateMatrixWorld(); return vehicle.clone().project(camera).y }
    const turn = (aspect: number) => { camera.aspect = aspect; camera.updateProjectionMatrix() }
    turn(844 / 390)
    chase.buildCamera(() => seen().distanceTo(camera.position), () => upright() ? -0.57 : 0)
    chase.buildCameraAt(vehicle.x, vehicle.y, vehicle.z, 55)
    expect(up()).toBeCloseTo(0, 1)
    turn(390 / 844)
    expect(up()).toBeCloseTo(-0.57, 1)
    chase.buildCameraMove(1, 0); step(60); chase.buildCameraMove(0, 0)
    expect(up()).toBeCloseTo(-0.57, 1)
    turn(844 / 390)
    expect(up()).toBeCloseTo(0, 1)
  })

  it('leaves the roam camera as it was once it is handed back', () => {
    chase.buildCamera(null)
    const from = camera.position.clone(), speed = camRoamSpeed.value
    chase.buildCameraMove(1, 1); chase.buildCameraAbove(); step()
    expect(camera.position.distanceTo(from)).toBeLessThan(0.01)
    chase.zoom(-120)
    expect(camRoamSpeed.value).not.toBe(speed)
  })
})
