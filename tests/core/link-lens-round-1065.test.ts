/**
 * A link's lens that turns with its animal (#1065), with something solid where it has to go. The bug this would catch: it waited there
 * until the animal had turned its tail to it, then flew to its place at a hundred metres a second.
 */
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { linkCameraHold, type LinkLensWorld } from '../../src/core/linkCamera'
import { FIXED_DT } from '../../src/core/physics'
import type { MeetPose } from '../../src/world/Terrain'

/** An animal goes round a circle of 20 m at 2 m/s, and its lens 11 m outside that, abreast of it. */
const RING = 31
const at = (t: number) => ({ x: 20 * Math.sin(t / 10), y: -8, z: 20 * Math.cos(t / 10), hx: Math.cos(t / 10), hz: -Math.sin(t / 10) })

// A bird flies past a trunk at 14 m/s. Its camera crosses the trunk's footprint.
function fly(height: number, turn: boolean, world: LinkLensWorld = {}, carY?: number) {
  const y = 100 + height, animal = { x: -7, y, z: 0 }, way = { hx: 1, hz: 0 }
  let lens: MeetPose = { ...animal, z: 4, yaw: 0, pitch: 0, near: .05, turn: turn ? { ...way, car: true } : undefined }
  const clear = (x: number, z: number, r: number) => Math.hypot(x, z - 4) > 1 + r
  const hold = linkCameraHold({
    armHeld: true, holdArm() {}, holdLine() {}, releaseArm() {}, holdPose(p) { if (p) lens = { ...p } },
  }, () => 0, { ground: () => 100, clear, ...world })
  hold.take({ heading: 0, animal, pose: lens }, 0)
  let nearest = Infinity, lag = 0
  for (let i = 0; i <= 60 && hold.held; i++) {
    const x = animal.x + 14 * i / 60
    hold.step(1 / 60, 1, carY === undefined ? 20 : 0, 4, false, { ...way, x, y, z: 0 }, carY)
    nearest = Math.min(nearest, Math.hypot(lens.x, lens.z - 4))
    lag = Math.max(lag, Math.hypot(lens.x - x, lens.z - 4))
  }
  return { held: hold.held, nearest, lag }
}

it('keeps pace over a trunk and steers round it at head height', () => {
  expect(fly(60, true).lag).toBeLessThan(.01)
  const low = fly(2, true)
  expect(low.held).toBe(true)
  expect(low.nearest).toBeGreaterThan(1)
  expect(fly(60, false).held).toBe(true)
  expect(fly(2, false).held).toBe(false)
})

it('keeps a passing eagle in the portrait picture at eight frames a second without moving closer', () => {
  const frame = 1 / 8, camera = new PerspectiveCamera(80, 390 / 844, .12, 1000)
  const bird = (time: number) => ({ x: 14 * time, y: 110, z: 0, hx: 1, hz: 0, span: 2.7 })
  const back = 8.6 * Math.cos(.73), up = 8.6 * Math.sin(.73)
  let lens: MeetPose = { x: 0, y: 110 + up, z: back, yaw: 0, pitch: -.73, near: .12, turn: { hx: 1, hz: 0 } }
  const hold = linkCameraHold({
    armHeld: true, holdArm() {}, holdLine() {}, releaseArm() {}, holdPose(p) { if (p) lens = { ...p } },
  }, () => 0, { ground: () => 0, frameSeconds: () => frame })
  hold.take({ heading: 0, pose: lens, animal: bird(0) }, 0)
  // Game.step takes at most five physics steps. Alpine sky catches up with room time gradually.
  const dt = Math.min(frame, 5 * FIXED_DT)
  let shown = 0
  for (let i = 1; i <= 80; i++) {
    // The game puts the camera down, updates the link, then advances the animal.
    camera.position.set(lens.x, lens.y, lens.z)
    camera.rotation.set(lens.pitch, lens.yaw, 0, 'YXZ')
    camera.updateMatrixWorld()
    const previous = bird(shown)
    hold.step(dt, 1, 0, 0, false, previous)
    shown += dt * (1 + Math.max(-.5, Math.min(.5, (i * frame - shown - dt) * .5)))
    const target = bird(shown)
    const p = new Vector3(target.x, target.y, target.z).project(camera)
    expect(Math.max(Math.abs(p.x), Math.abs(p.y)), `portrait frame ${i}`).toBeLessThan(1)
    expect(lens.z).toBeCloseTo(back)
    expect(lens.y).toBeCloseTo(110 + up)
    expect(lens.x).toBeCloseTo(previous.x)
  }
})

it('still avoids high granite and giant redwoods, and keeps underwater checks even over a deep bed', () => {
  const cliff = { x: 0, z: 4, radius: 1, topY: 175 }
  expect(fly(60, true, { solids: { staticObstacles: () => [cliff] } }).nearest).toBeGreaterThan(1)
  expect(fly(60, true, { solids: { forEachSolidObstacleNear: (_x, _z, _r, visit) => visit(0, 4, 2.6, 2) } }).nearest).toBeGreaterThan(1)
  expect(fly(60, true, { ceiling: () => 165 }).nearest).toBeGreaterThan(1)
})

it.each([true, false])('passes above its own car but avoids one at lens height with turn %s', turn => {
  const clear = () => true
  expect(fly(300, turn, { clear }, 100).nearest).toBeLessThan(.2)
  expect(fly(300, turn, { clear }, 400).nearest).toBeGreaterThan(2)
})

it.each([
  ['a rock', [[RING, 0, 3]], [500, 500]],
  ['a wide rock', [[RING, 0, 7]], [500, 500]],
  ['its own vehicle', [], [0, RING]],
  ['three rocks', [[RING, 0, 3], [0, RING, 5], [-RING, 0, 3]], [500, 500]],
])('goes round %s and keeps beside its animal', (_, rocks, [carX, carZ]) => {
  const clear = (x: number, z: number, r: number) => rocks.every(([a, b, c]) => Math.hypot(x - a, z - b) >= c + r)
  const start = at(-8), pose = { x: start.x * RING / 20, y: -8, z: start.z * RING / 20, yaw: 0, pitch: 0, turn: { hx: start.hx, hz: start.hz, car: true } } as MeetPose
  let lens = pose, freed = 0
  const hold = linkCameraHold({ armHeld: true, holdArm() {}, holdLine() {}, releaseArm() { freed++ }, holdPose(p) { if (p) lens = { ...p } } }, () => 0, { clear })
  hold.take({ heading: 0, pose, animal: start }, 0)
  for (let f = 0; f <= 1400; f++) {
    const she = at(f / 20 - 8), was = lens
    hold.step(.05, 1, carX, carZ, false, she)
    const dx = lens.x - she.x, dz = lens.z - she.z, say = `after ${f / 20} s`
    expect(freed, `${say}: let go`).toBe(0)
    expect(Math.acos((dx * she.hx + dz * she.hz) / Math.hypot(dx, dz)), `${say}: seen from behind`).toBeLessThan(1.95)
    // Faster than the animal, never a jump: at 20 pictures a second here, less than half a metre from one to the next.
    if (f) expect(Math.hypot(lens.x - was.x, lens.z - was.z), `${say}: it jumps`).toBeLessThan(.5)
    expect(clear(lens.x, lens.z, 0) && Math.hypot(lens.x - carX, lens.z - carZ) > 2.1, `${say}: inside something solid`).toBe(true)
  }
})
