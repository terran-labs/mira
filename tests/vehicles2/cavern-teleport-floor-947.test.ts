/**
 * A vehicle with a non-standard stance placed inside a cavern stays inside it (#947).
 *
 * The bug caught: with big tyres on a buggy, or a tyre size or suspension lift on a Cyber, a
 * reload or a rebuild inside a cavern put the vehicle on the hill above. `teleport` raises such
 * a vehicle to its resting height so its tyres do not start in the ground, and it measured that
 * from `heightAt`, which over a cavern is the roof. With standard tyres there was no floor and
 * the vehicle stayed in the cavern, so the fault showed only with a setting changed.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

/** A hill 30 m high with a cavern under it whose floor is at 10 m. */
const ROOF = 30, FLOOR = 10

const CASES: readonly { kind: VehicleKind; setting: string; value: number }[] = [
  { kind: 'buggy', setting: 'buggy.tyreSize', value: 1.5 },
  { kind: 'buggy', setting: 'buggy.tyreSize', value: 0.8 },
  { kind: 'cyber', setting: 'cyber.tireScale', value: 1.5 },
  { kind: 'cyber', setting: 'cyber.suspensionLift', value: 0.4 },
]

describe('a teleport into a cavern lands on its floor, whatever the stance (#947)', () => {
  for (const { kind, setting, value } of CASES) {
    it(`${kind} with ${setting} ${value} stays under the roof, and is not left with its tyres in the floor`, () => {
      const h = harness()
      h.terrain.heightAt = () => ROOF
      h.terrain.supportBelow = (_x: number, y: number) => (y < ROOF - 5 ? FLOOR : ROOF)
      params.set(setting, value)
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, ROOF + 10, 0))
      // A saved pose low on the cavern floor, as a resume or a rebuild passes it.
      v.teleport(new THREE.Vector3(0, FLOOR + 0.2, 0), 0)
      const y = v.body.translation().y
      expect(y).toBeLessThan(ROOF - 5)
      // The guard this floor exists for still works: raised to its resting height on the floor.
      expect(y).toBeGreaterThanOrEqual(FLOOR + v.restHeight() - 1e-6)
    })
  }

  it('on open ground the floor is the ground, as before', () => {
    const h = harness()
    h.terrain.heightAt = () => 4
    params.set('buggy.tyreSize', 1.5)
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 20, 0))
    v.teleport(new THREE.Vector3(0, 4.1, 0), 0)
    expect(v.body.translation().y).toBeGreaterThanOrEqual(4 + v.restHeight() - 1e-6)
  })
})
