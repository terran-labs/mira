// A vehicle switch hands the camera a new vehicle where the old one was. Bug these catch: the
// view snapping round behind the new vehicle (the owner, 25 November 2026: "The camera should
// instead just continue to smoothly orbit. There should be no hitch.").
import { beforeEach, describe, expect, it } from 'vitest'
import { BoxGeometry, Euler, InstancedMesh, Mesh, MeshBasicNodeMaterial, Object3D, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, HANDOVER_METRES, type CameraVehicle } from '../../src/core/ChaseCamera'
import { drawLobbyLook } from '../../src/core/lobbyWarm'
import { attachWaterHalf } from '../../src/world/water/sideOfSurface'
import { RIDE_HULL_LAYER, rideOverlayState, rideVisibilityMix } from '../../src/vehicles/effects/rideVisibility'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

beforeEach(() => { for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default) })

const DT = 1 / 60
/** A vehicle the camera can follow: a kind, its own clearance, a heading and a velocity. */
function vehicle(kind: string, camOffset: number, heading: number, at: Vector3, velocity = new Vector3()) {
  const object = new Object3D(); object.position.copy(at); object.rotation.set(0, heading, 0); object.updateMatrixWorld(true)
  return { kind, camOffset, object, body: { isValid: () => true, linvel: () => ({ x: velocity.x, y: velocity.y, z: velocity.z }) } } as unknown as CameraVehicle
}
function harness() {
  const camera = new PerspectiveCamera(60)
  const chase = new ChaseCamera({ camera, input: { suspended: false } } as unknown as Game, { heightAt: () => 0 } as unknown as Terrain)
  return { camera, chase }
}
const angles = (camera: PerspectiveCamera) => { const e = new Euler().setFromQuaternion(camera.quaternion, 'YXZ'); return { yaw: e.y, pitch: e.x } }
const degrees = (radians: number) => Math.abs(Math.atan2(Math.sin(radians), Math.cos(radians))) * 180 / Math.PI

describe('switching vehicles keeps the camera where it was looking', () => {
  for (const [mode, name] of [[0, 'chase'], [2, 'orbit']] as const) {
    it(`keeps yaw and pitch on the next frame (${name} camera)`, () => {
      params.set('camera.mode', mode)
      const { camera, chase } = harness()
      const buggy = vehicle('buggy', 3, 0, new Vector3(0, 1, 0))
      chase.setVehicle(buggy)
      for (let i = 0; i < 60; i++) chase.update(DT)
      // The player orbits round to one side and looks down a little, then settles.
      chase.look(300, 40)
      for (let i = 0; i < 240; i++) chase.update(DT)
      const before = angles(camera)
      // The jet arrives where the buggy was, facing another way (its own heading would be
      // "behind" for a reset), with its own clearance.
      chase.setVehicle(vehicle('jet', 5, Math.PI / 2, buggy.object.position.clone().add(new Vector3(0, 0.6, 0))))
      chase.update(DT)
      const after = angles(camera)
      expect(degrees(after.yaw - before.yaw)).toBeLessThan(0.5)
      expect(degrees(after.pitch - before.pitch)).toBeLessThan(0.5)
    })
  }

  it('moves the camera no further on the switch frame than the vehicle and the framing ease allow', () => {
    const { camera, chase } = harness()
    const velocity = new Vector3(10, 0, 0)
    const buggy = vehicle('buggy', 3, -Math.PI / 2, new Vector3(0, 1, 0), velocity)
    chase.setVehicle(buggy)
    const drive = (v: CameraVehicle) => { v.object.position.addScaledVector(velocity, DT); v.object.updateMatrixWorld(true); chase.update(DT) }
    for (let i = 0; i < 300; i++) drive(buggy)
    chase.look(200, 0)
    for (let i = 0; i < 30; i++) drive(buggy)
    // The ordinary step while driving, for comparison.
    const last = camera.position.clone(); drive(buggy)
    const ordinary = camera.position.distanceTo(last), arm = camera.position.distanceTo(buggy.object.position)
    // The hovercraft takes over in place with a different clearance (2 m more).
    const hover = vehicle('hovercraft', 5, -Math.PI / 2, buggy.object.position.clone(), velocity)
    chase.setVehicle(hover)
    const before = camera.position.clone(); drive(hover)
    const step = camera.position.distanceTo(before)
    // Its own motion, plus a fraction of the 2 m clearance change eased in at this frame rate.
    expect(step).toBeLessThan(ordinary + 0.5)
    // And it keeps easing toward the new framing rather than stopping short.
    for (let i = 0; i < 240; i++) drive(hover)
    expect(camera.position.distanceTo(hover.object.position)).toBeGreaterThan(arm + 1)
  })

  it('follows travel immediately during an offset swap and drops the offset on teleport (#1418)', () => {
    const { camera, chase } = harness()
    const velocity = new Vector3(0, 0, -60)
    const buggy = vehicle('buggy', 3, 0, new Vector3(0, 1, 0), velocity)
    const hover = vehicle('hovercraft', 3, 0, new Vector3(1.5, 1, 0), velocity)
    chase.setVehicle(buggy)
    chase.update(DT)
    const start = camera.position.z
    chase.setVehicle(hover)
    hover.object.position.addScaledVector(velocity, DT)
    chase.update(DT)
    expect(camera.position.x).toBeLessThan(0.5)
    expect(camera.position.z - start).toBeCloseTo(velocity.z * DT, 1)
    const before = camera.position.z
    hover.object.position.addScaledVector(velocity, DT)
    chase.update(DT)
    expect(camera.position.z - before).toBeCloseTo(velocity.z * DT, 1)
    hover.object.position.x = 200
    chase.update(DT)
    expect(camera.position.x).toBeCloseTo(200, 5)
    chase.dispose()
  })

  it('still starts again behind after a teleport', () => {
    const { camera, chase } = harness()
    const buggy = vehicle('buggy', 3, 0, new Vector3(0, 1, 0))
    chase.setVehicle(buggy)
    for (let i = 0; i < 60; i++) chase.update(DT)
    chase.look(300, 0)
    for (let i = 0; i < 120; i++) chase.update(DT)
    // The same vehicle respawned far away, facing +X: behind it is toward -X.
    buggy.object.position.set(200, 1, 0); buggy.object.rotation.set(0, -Math.PI / 2, 0); buggy.object.updateMatrixWorld(true)
    chase.update(DT)
    expect(camera.position.x).toBeLessThan(200 - 5)
    // A new vehicle further away than a switch places one is a teleport too.
    const far = vehicle('jet', 5, 0, new Vector3(200, 1, HANDOVER_METRES + 20))
    chase.setVehicle(far)
    chase.update(DT)
    expect(camera.position.z).toBeGreaterThan(far.object.position.z + 5)
  })
})

it('isolates opaque hulls onto RIDE_HULL_LAYER without cloning shaders and restores cleanly across vehicle switches (#653)', () => {
  const { chase } = harness()
  const active = vehicle('buggy', 3, 0, new Vector3())
  const jet = vehicle('jet', 3, 0, new Vector3())
  Object.assign(jet, { colors: { body: 0xffffff, accent: 0xffffff } })
  jet.object.userData.cockpit = true
  const material = new MeshBasicNodeMaterial()
  const source = new InstancedMesh(new BoxGeometry(), material, 2)
  source.castShadow = source.receiveShadow = true
  source.layers.enable(1)
  const hidden = new Mesh(source.geometry, material)
  hidden.visible = false
  const glow = new MeshBasicNodeMaterial({ transparent: true })
  const plume = new Mesh(source.geometry, glow), far = new Mesh(source.geometry, glow)
  const detach = attachWaterHalf(plume, far, 0)
  far.visible = false
  jet.object.add(source, hidden, plume)
  chase.setVehicle(active)
  try {
    // Parked draw keeps opaque hulls untouched (zero cloned fade/depth children) and restores non-inline transparent warm copies on failure.
    expect(() => chase.drawParkedRide(jet.object, () => {
      expect(chase.target).toBe(active.object)
      expect(source.material).toBe(material)
      expect(source.children).toHaveLength(0)
      expect(jet.object.userData.rideSolid).toBeUndefined()
      expect(hidden.visible || hidden.children.some(o => o.visible)).toBe(false)
      throw new Error('draw interrupted')
    })).toThrow('draw interrupted')

    const draw = (check: () => void) => drawLobbyLook(jet.object, jet.object, [], check)
    chase.drawParkedRide(jet.object, () => draw(() => {
      expect(far.visible && far.children.some(o => o.visible && o.userData.waterFarHalf && o.renderOrder === far.renderOrder)).toBe(true)
    }))
    draw(() => {
      expect(far.visible).toBe(true)
      expect(far.children.some(o => o.visible)).toBe(false)
    })
    expect(far.visible).toBe(false)

    chase.setVehicle(jet)
    params.set('camera.mode', 1)
    params.set('camera.rideVehicleVisibility', 25)
    chase.update(DT)
    expect(source.material).toBe(material)
    expect(source.layers.mask).toBe(1 << RIDE_HULL_LAYER)
    expect(source.castShadow).toBe(false)
    expect(source.receiveShadow).toBe(true)
    expect(rideOverlayState.active).toBe(true)
    expect(jet.object.userData.rideSolid).toBeCloseTo(rideVisibilityMix(25).solid, 6)

    params.set('camera.rideVehicleVisibility', 75)
    chase.update(DT)
    expect(source.material).toBe(material)
    expect(source.layers.mask).toBe(1 << RIDE_HULL_LAYER)
    expect(rideOverlayState.active).toBe(true)
    expect(jet.object.userData.rideSolid).toBeCloseTo(rideVisibilityMix(75).solid, 6)

    params.set('camera.rideVehicleVisibility', 100)
    chase.update(DT)
    expect(source.layers.mask).toBe(3)
    expect(source.castShadow).toBe(true)
    expect(rideOverlayState.active).toBe(false)
    expect(jet.object.userData.rideSolid).toBeUndefined()

    params.set('camera.rideVehicleVisibility', 50)
    chase.update(DT)
    expect(source.layers.mask).toBe(1 << RIDE_HULL_LAYER)
    chase.setVehicle(active)
    expect(source.material).toBe(material)
    expect(source.layers.mask).toBe(3)
    expect(source.castShadow).toBe(true)
    expect(rideOverlayState.active).toBe(false)
    expect(jet.object.userData.rideSolid).toBeUndefined()
  } finally {
    chase.dispose()
    params.set('camera.mode', 0)
    detach()
    glow.dispose()
    source.dispose()
    source.geometry.dispose()
    material.dispose()
  }
})
