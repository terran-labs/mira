/**
 * A car put back by a safety net is at its pad at once on every screen (#1201).
 *
 * The bug it catches: the nets for a car that fell out of the world, or whose position broke, did not
 * say they had moved it. Other screens slid their copy the whole way to the pad in a tenth of a
 * second, through any car on the line; in Tag that touch passes "it".
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import type { WireState } from '../../shared/protocol'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { BoundsGuard } from '../../src/modes/Tag'
import { RemotePlayer } from '../../src/net/RemotePlayer'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => { vi.restoreAllMocks(); for (const p of params.all()) params.set(p.def.id, p.def.default) })

const LOST = new THREE.Vector3(40, -400, 0)
const info = { id: 2, name: 'Remote', slot: 1, score: 0, kind: 'buggy' as const, colors: ['#ffffff', '#000000'] as [string, string] }

/** The state its owner sends, marked as the network client marks it (src/net/index.ts, sendState). */
function sender(v: Vehicle) {
  let seen = v.teleportSeq
  return (t: number): WireState => {
    const jumped = v.teleportSeq !== seen
    seen = v.teleportSeq
    return { id: 2, t, ...v.getState(), ...(jumped ? { teleported: true } : {}) }
  }
}

describe('a car put back by a safety net', () => {
  it.each(['its own net', 'the bounds guard'] as const)('counts as a jump: %s', net => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = harness()
    const v = createVehicle(h.game, h.terrain, 'buggy', LOST.clone())
    v.isLocal = true
    try {
      v.body.setTranslation(LOST, true)
      const before = v.teleportSeq
      if (net === 'its own net') h.step(v)
      else new BoundsGuard(v, h.terrain).postPhysics()
      expect(v.body.translation().y, 'back above the ground').toBeGreaterThan(-1)
      expect(v.teleportSeq).toBe(before + 1)
      // Setting a car down where it stands is not a jump: the camera and the cords keep hold of it.
      v.teleport(new THREE.Vector3(3, 1, 0), 0)
      expect(v.teleportSeq).toBe(before + 1)
    } finally { v.dispose(); h.world.free() }
  })

  it('pushes nobody who stands on the way, on another screen', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // The owner's screen: the car falls out of the world and is put back.
    const own = harness(), car = createVehicle(own.game, own.terrain, 'buggy', LOST.clone())
    car.isLocal = true
    car.body.setTranslation({ x: 40, y: 1, z: 0 }, true)
    const state = sender(car), sent = [state(1), state(1.05)]
    car.body.setTranslation(LOST, true)
    own.step(car)
    const pad = car.body.translation()
    sent.push(state(1.1), state(1.15), state(1.2))
    // Another player's screen: a parked car halfway along the straight line to the pad. The copy last
    // seen on the ground 40 m off, so the line runs along the ground.
    const other = harness(), parked = createVehicle(other.game, other.terrain, 'buggy', new THREE.Vector3((40 + pad.x) / 2, 1, pad.z / 2))
    const copy = createVehicle(other.game, other.terrain, 'buggy', new THREE.Vector3(40, 1, 0))
    parked.isLocal = true; copy.isLocal = false
    try {
      other.step(parked, 100)
      const remote = new RemotePlayer(info, copy), stood = { ...parked.body.translation() }
      for (const s of sent) remote.push(s, s.t, 20)
      let nearest = Infinity
      for (let t = 1; t < 1.4; t += FIXED_DT) {
        remote.steer(t, 0.1, parked.body.translation(), 40, 0.1)
        copy.fixedUpdate(FIXED_DT); parked.fixedUpdate(FIXED_DT); other.world.step()
        copy.postPhysics(FIXED_DT); parked.postPhysics(FIXED_DT)
        const a = copy.body.translation(), b = parked.body.translation()
        nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.z - b.z))
      }
      const at = copy.body.translation(), after = parked.body.translation()
      expect(Math.hypot(at.x - pad.x, at.z - pad.z), 'the copy is at the pad').toBeLessThan(1)
      expect(nearest, 'and was never beside the parked car').toBeGreaterThan(10)
      expect(Math.hypot(after.x - stood.x, after.y - stood.y, after.z - stood.z), 'which has not moved').toBeLessThan(0.1)
    } finally { car.dispose(); own.world.free(); copy.dispose(); parked.dispose(); other.world.free() }
  })
})
