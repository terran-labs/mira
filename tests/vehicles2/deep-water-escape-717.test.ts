/**
 * Whale shark tows (issue #717) may leave a player wherever a shark swims, including over the
 * deep vents. The no-reset rule (AGENTS.md) then needs every vehicle to leave deep water under
 * its own power. tests/vehicles2/no-reset.test.ts proves that to 12 m; this carries the same
 * check to the depths a family gathers at (gatherings sit 9 to 17 m down over vents up to about
 * 40 m deep).
 *
 * What this proves and what it does not: as in no-reset, the pool is a round body of liquid
 * over a level bed, so this measures moving out under the water's whole depth, from its surface
 * and from its bed. It does not model climbing a real slope out of a basin.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(vehicle => vehicle.kind)

describe('every vehicle leaves deep water under its own power (#717 tows)', () => {
  const RADIUS = 25, BOUND_S = RADIUS / 1
  for (const depth of [25, 40]) for (const start of ['surface', 'bed'] as const) {
    it.each(KINDS)(`%s from the ${start} of ${depth} m of water`, (kind) => {
      const h = harness()
      h.terrain.liquidHeightAt = (x, z) => Math.hypot(x, z) < RADIUS ? depth : -Infinity
      h.terrain.liquidKindAt = (x, z) => Math.hypot(x, z) < RADIUS ? 'water' : null
      const input = new Input(new EventTarget() as unknown as Window)
      ;(h.game as unknown as { input: Input }).input = input
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, start === 'surface' ? depth + 1 : 1.2, 0))
      v.isLocal = true
      h.step(v, 150)
      let out = Infinity
      for (let i = 0; i < BOUND_S / 0.02 && out === Infinity; i++) {
        Object.assign(input.state, kind === 'jet' ? { y: i < 150 ? 0 : 0.4, z: 1 } : { y: 1 })
        h.step(v)
        const p = v.body.translation()
        expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
        if (Math.hypot(p.x, p.z) > RADIUS + 2) out = i * 0.02
      }
      expect(out).toBeLessThan(BOUND_S)
    }, 60_000)
  }
})
