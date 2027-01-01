/**
 * A link's lens that turns with its animal (#1065), with something solid where it has to go. The bug this would catch: it waited there
 * until the animal had turned its tail to it, then flew to its place at a hundred metres a second.
 */
import { expect, it } from 'vitest'
import { linkCameraHold } from '../../src/core/linkCamera'
import type { MeetPose } from '../../src/world/Terrain'

/** An animal goes round a circle of 20 m at 2 m/s, and its lens 11 m outside that, abreast of it. */
const RING = 31
const at = (t: number) => ({ x: 20 * Math.sin(t / 10), y: -8, z: 20 * Math.cos(t / 10), hx: Math.cos(t / 10), hz: -Math.sin(t / 10) })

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
