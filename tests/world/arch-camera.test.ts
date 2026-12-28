/**
 * World arch (#993): what a driver sees of their own car as it goes through. The real camera, the real
 * crossing and the real room client's answer to a new ground, together.
 *
 * What must stay true: whatever comes first, the room's answer or the new ground, a held car stays in
 * the far ring and is never put on the landing (it was, and its driver was let go with the camera
 * standing beside the car); the car stands in the view exactly as it did, also when its driver was
 * looking off to one side and down, where a camera that starts again behind the car would show; and the
 * picture in the ring never hides a driver's own car from them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Matrix4, Object3D, PerspectiveCamera, Quaternion, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { NetClient } from '../../src/net'
import type { Terrain } from '../../src/world/Terrain'
import { ArchTransit, type TransitVehicle } from '../../src/world/arch/archTransit'
import { ARCH_OPENING_HEIGHT, ARCH_RING_RADIUS, type PortalPose } from '../../src/world/arch/contract'
import { WorldArch } from '../../src/world/arch/WorldArch'

const DT = 1 / 60, SPEED = 16, REST = 0.9, FAR_GROUND = 40
const NEAR: PortalPose = { p: [0, ARCH_OPENING_HEIGHT / 2, 0], n: [0, 0, 1], up: [0, 1, 0] }
const YAW = 2.1
const FAR: PortalPose = { p: [310, FAR_GROUND + ARCH_OPENING_HEIGHT / 2, -125], n: [Math.sin(YAW), 0, Math.cos(YAW)], up: [0, 1, 0] }
/** The far world's landing: in front of its arch, facing another way. */
const LANDING = { position: new Vector3(310 + Math.sin(YAW) * 124, FAR_GROUND, -125 + Math.cos(YAW) * 124), heading: 0.4 }

const cameraDefaults = () => { for (const p of params.all()) if (p.def.group === 'Camera') params.set(p.def.id, p.def.default) }
beforeEach(cameraDefaults)
afterEach(cameraDefaults)

/** `carry`: what the crossing does with the camera. The game's own is 'carried'; 'reset' is a camera that starts again behind the car. */
function rig(carry: 'carried' | 'reset' = 'carried') {
  // The body, and the car as drawn, which follows it once a frame.
  const at = new Vector3(0, REST, 40), facing = new Quaternion(), object = new Object3D(), lin = new Vector3(0, 0, -SPEED), ang = new Vector3(), state = { type: 0, now: 0, ground: 0, swapped: false, built: false, room: false }
  const draw = () => { object.position.copy(at); object.quaternion.copy(facing); object.updateMatrixWorld(true) }
  draw()
  const vehicle = {
    object, kind: 'buggy', colors: { accent: 0xffffff, body: 0xffffff }, bottomOffset: REST, teleportSeq: 0, restHeight: () => REST,
    body: {
      isValid: () => true, translation: () => at, rotation: () => facing, linvel: () => lin, angvel: () => ang,
      setLinvel: (v: Vector3) => { lin.set(v.x, v.y, v.z) }, setAngvel: (v: Vector3) => { ang.set(v.x, v.y, v.z) },
      bodyType: () => state.type, setBodyType: (type: number) => { state.type = type },
    },
    carryThrough(turn: Matrix4) {
      const rot = new Quaternion().setFromRotationMatrix(turn)
      for (const [p, q] of [[at, facing], [object.position, object.quaternion]] as const) { p.applyMatrix4(turn); q.premultiply(rot).normalize() }
      lin.applyQuaternion(rot); ang.applyQuaternion(rot)
      vehicle.teleportSeq++
    },
    teleport(position: Vector3, heading: number) {
      at.copy(position); facing.setFromAxisAngle(new Vector3(0, 1, 0), heading)
      lin.set(0, 0, 0); ang.set(0, 0, 0)
    },
  }
  const lens = new PerspectiveCamera(60)
  const terrain = { heightAt: () => state.ground, materializationPoint: () => LANDING, spawnPoint: () => LANDING }
  const camera = new ChaseCamera({ camera: lens, input: { suspended: false } } as unknown as Game, terrain as unknown as Terrain)
  camera.setVehicle(vehicle as unknown as CameraVehicle)
  const transit = new ArchTransit({
    now: () => state.now, vehicle: () => vehicle as unknown as TransitVehicle, nearArch: () => state.swapped ? null : NEAR,
    destination: () => ({ recipe: 'ice', seed: 7 }), open: () => true, begin: () => true,
    groundReady: () => state.built, roomReady: () => state.room,
    arrivalSite: () => ({ pose: FAR, heightAt: () => state.ground }), seatAtPad: () => vehicle.teleport(LANDING.position, LANDING.heading),
    holdCamera: on => camera.hold(on),
    onCarry: (turn, exit) => { if (carry === 'carried') camera.carry(turn, exit); else camera.snapBehind(object.quaternion) },
    heldBodyType: 2,
  })
  const net = Object.assign(Object.create(NetClient.prototype), {
    pendingPadStack: null, conn: { state: 'open' }, welcomed: false, everWelcomed: false, slot: 0, zoneTimer: 0, localZoneKey: '', botRefillUntil: 0,
    seat: { rescue: { stuck: false, release: () => {} } }, remotes: new Map(), enteredWorld: () => true, resetGear: () => {},
    ctx: { player: vehicle, terrain, arrivalHeld: () => transit.arriving },
  })
  /** One frame, as the game runs it: the body moves unless it is held, the arch looks, the camera follows. */
  const frame = () => {
    if (state.type === 0) at.addScaledVector(lin, DT)
    state.now += DT * 1000
    transit.postPhysics()
    draw()
    transit.update()
    object.updateMatrixWorld(true)
    camera.update(DT)
    lens.updateMatrixWorld(true)
  }
  const answer = () => { state.room = net.welcomed = net.everWelcomed = true }
  /** The new ground, and those it is told to in the game's own order: the arch, then the room's client. */
  const swap = () => {
    state.swapped = true
    state.ground = FAR_GROUND
    if (transit.arriving) transit.onGround()
    net.onTerrainRegenerated()
  }
  /** The camera as its car has it: where it stands, and which way it looks. */
  const view = () => {
    const lensAt = new Vector3(), turn = new Quaternion()
    new Matrix4().copy(object.matrixWorld).invert().multiply(lens.matrixWorld).decompose(lensAt, turn, new Vector3())
    return { at: lensAt, turn }
  }
  const drive = (until: () => boolean) => { for (let i = 0; i < 600 && !until(); i++) frame(); expect(until()).toBe(true) }
  return { state, at, transit, camera, frame, answer, swap, view, drive }
}
const degrees = (radians: number) => radians * 180 / Math.PI
/** Metres from the far opening's middle, seen from above. */
const fromRing = (at: Vector3) => Math.hypot(at.x - FAR.p[0], at.z - FAR.p[2])

describe('a held car', () => {
  for (const first of ['the room answers', 'the ground comes'] as const) it(`stays in the far ring until it is let go, when ${first} first`, () => {
    const { state, at, transit, frame, answer, swap, drive } = rig()
    drive(() => transit.arriving)
    if (first === 'the room answers') answer()
    frame()
    swap()
    expect(fromRing(at)).toBeLessThan(ARCH_RING_RADIUS)
    if (first === 'the ground comes') answer()
    for (let i = 0; i < 5; i++) { frame(); expect(fromRing(at)).toBeLessThan(ARCH_RING_RADIUS) }
    state.built = true
    frame()
    expect(transit.arriving).toBe(false)
    expect(fromRing(at)).toBeLessThan(ARCH_RING_RADIUS)
  })

  it('is the only one spared: a new world under anybody else puts them on its landing', () => {
    const { at, answer, swap } = rig()
    answer()
    swap()
    expect(at.distanceTo(LANDING.position)).toBeLessThan(5)
  })
})

describe('the picture in the ring', () => {
  it('does not hide a car from its own driver, who parks or backs up with the ring between them', () => {
    const lens = new PerspectiveCamera(60), object = new Object3D(), opening = new Object3D()
    const car = { object, hullPlanRadius: () => 2.5, zorb: { active: false, radius: 0 } }
    const arch = Object.assign(Object.create(WorldArch.prototype), {
      options: { vehicle: () => car }, game: { camera: lens }, terrain: {}, v: new Vector3(), aperture: NEAR, face: NEAR, front: true, entered: true,
      view: { apertureMesh: opening, isReleasing: false, setSide: () => {}, update: () => { opening.visible = true } },
    }) as WorldArch
    /** Whether the picture is drawn, for a camera and a car this far right of the ring's middle and out of its front, metres. */
    const pictured = (camera: [right: number, out: number], parked: [right: number, out: number]) => {
      lens.position.set(camera[0], 4, camera[1])
      object.position.set(parked[0], REST, parked[1])
      arch.update(DT)
      return opening.visible
    }
    for (const side of [1, -1]) {
      expect(pictured([0, 19 * side], [0, 10 * side])).toBe(true)
      // More than once: it was right only until the camera had come out for the first time.
      for (let i = 0; i < 2; i++) {
        expect(pictured([0, 5 * side], [0, -4 * side])).toBe(false)
        expect(pictured([0, -5 * side], [0, -14 * side])).toBe(true)
      }
      // The car's middle is behind the ring's stone, and its near side is still in the opening.
      expect(pictured([0, 10 * side], [23, -10 * side])).toBe(false)
      // Past the ring altogether.
      expect(pictured([0, 10 * side], [30, -10 * side])).toBe(true)
      expect(pictured([40, 5 * side], [40, -4 * side])).toBe(true)
    }
  })
})

describe('the view through a crossing', () => {
  /** Drive through with the view turned aside and down, and say how far the camera moves against its car, metres and degrees. */
  const cross = (carry: 'carried' | 'reset') => {
    const { state, at, transit, camera, frame, answer, swap, view, drive } = rig(carry)
    // The driver looks aside a second before the plane: long enough to settle, and too short for the view to swing back by itself.
    drive(() => at.z < SPEED)
    camera.look(-130, 35)
    let before = view()
    const behind = before
    drive(() => { if (!transit.arriving) before = view(); return transit.arriving })
    const aside = degrees(before.turn.angleTo(behind.turn))
    answer()
    frame()
    swap()
    let moved = 0, turned = 0
    const look = () => { const now = view(); moved = Math.max(moved, now.at.distanceTo(before.at)); turned = Math.max(turned, degrees(now.turn.angleTo(before.turn))) }
    for (let i = 0; i < 5; i++) { frame(); look() }
    state.built = true
    for (let i = 0; i < 20; i++) { frame(); look() }
    expect(transit.arriving).toBe(false)
    return { aside, moved, turned }
  }

  it('keeps the car where it is on screen, with the view turned aside and down', () => {
    const { aside, moved, turned } = cross('carried')
    expect(aside).toBeGreaterThan(30)
    // Not a tuned bound: a tenth of what a camera that starts again would move.
    expect(turned).toBeLessThan(aside / 10)
    expect(moved).toBeLessThan(0.5)
  })

  it('would show a camera that started again behind the car instead', () => {
    const { aside, turned } = cross('reset')
    expect(turned).toBeGreaterThan(aside / 2)
  })
})
