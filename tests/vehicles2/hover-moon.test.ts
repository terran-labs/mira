/**
 * The hovercraft on the Moon (issue 523): its drive no longer shrinks with gravity on beta, so it is lively there.
 * Bugs caught: a Moon craft that crawls (its duct scaled to a sixth with gravity), one that the stronger drive
 * flips, runs away past its top speed, or can no longer turn; and any change to it on Earth.
 * How fast it gets going is compared with the shipped craft, never pinned.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { Hovercraft, hoverDriveScale, hoverLowGravityDrive, hoverTopSpeedParam } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const MOON = 1.62

function craft(gravity: number, keep: number) {
  params.set(hoverLowGravityDrive.def.id, keep)
  const h = harness(gravity)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const v = new Hovercraft(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
  v.isLocal = true
  h.step(v, 240)
  const up = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
  const speed = () => { const l = v.body.linvel(); return Math.hypot(l.x, l.z) }
  const heading = () => { const q = v.body.rotation(); return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)) }
  return { h, v, input, up, speed, heading }
}

/** Seconds of full throttle to reach `target` m/s (Infinity if not within `limit`), and the lowest the up axis fell. */
function launch(gravity: number, keep: number, target: number, limit = 30) {
  const t = craft(gravity, keep)
  Object.assign(t.input.state, { y: 1 })
  let lowest = 1
  for (let k = 0; k < limit * 60; k++) {
    t.h.step(t.v, 1)
    lowest = Math.min(lowest, t.up())
    if (t.speed() >= target) { t.v.dispose(); return { seconds: k / 60, lowest } }
  }
  t.v.dispose()
  return { seconds: Infinity, lowest }
}

describe('the hovercraft on the Moon', () => {
  it('keeps its Earth drive on Earth and heavier worlds whatever the setting', () => {
    for (const keep of [0, 0.5, 1]) {
      expect(hoverDriveScale(1, keep)).toBe(1)
      expect(hoverDriveScale(2.4, keep)).toBe(2.4)
    }
    expect(hoverDriveScale(MOON / 9.81, 0)).toBeCloseTo(MOON / 9.81, 12)
    expect(hoverDriveScale(MOON / 9.81, 1)).toBe(1)
  })

  it('gets going on beta far sooner than the shipped craft, and stays upright doing it', () => {
    const keep = hoverLowGravityDrive.def.betaDefault!
    const shipped = launch(MOON, 0, 20), beta = launch(MOON, keep, 20)
    expect(beta.seconds).toBeLessThan(shipped.seconds / 2)
    expect(beta.lowest).toBeGreaterThan(0.8)
  })

  it('on beta never runs past its top speed on the Moon, and still turns there', () => {
    const t = craft(MOON, hoverLowGravityDrive.def.betaDefault!)
    Object.assign(t.input.state, { y: 1 })
    let fastest = 0
    for (let k = 0; k < 40 * 60; k++) { t.h.step(t.v, 1); fastest = Math.max(fastest, t.speed()) }
    expect(fastest).toBeLessThan(hoverTopSpeedParam.value * 1.1)
    const h0 = t.heading()
    Object.assign(t.input.state, { y: 0.6, x: 1 })
    let lowest = 1
    for (let k = 0; k < 120; k++) { t.h.step(t.v, 1); lowest = Math.min(lowest, t.up()) }
    expect(Math.abs(t.heading() - h0)).toBeGreaterThan(0.3)
    expect(lowest).toBeGreaterThan(0.5)
    t.v.dispose()
  })
})
