/**
 * Space inside the Zorb is the ball's on every vehicle that has one (issue 527). Each press pulses and hops, and the
 * player stays in the ball. To change the vehicle's own Space mode (wings, flight, sub, roof) they turn the
 * Zorb off first. Bugs caught: Space leaving the ball (the old 30 November rule), or reaching the vehicle.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { Rey } from '../../src/vehicles/rey/Rey'
import { harness } from '../vehicles2/harness'
import { vehicleHelp } from '../../src/ui/VehicleHelp'

const input = () => new Input({ addEventListener: () => {} } as unknown as Window)

beforeAll(initPhysics)

describe('Space in the Zorb', () => {
  it('stays in the ball: each press is one change of the toggle the ball reads as a hop', () => {
    const i = input()
    i.toggleZorb()
    expect(i.state.zorb).toBe(true)
    i.pressSpecial()
    expect(i.state.zorb).toBe(true)
    expect(i.state.special).toBe(true)
    i.pressSpecial()
    expect(i.state.zorb).toBe(true)
    expect(i.state.special).toBe(false)
  })

  it('still toggles the vehicle\'s own mode outside the Zorb, and a fresh Zorb starts with it off', () => {
    const i = input()
    i.pressSpecial(); expect(i.state.special).toBe(true)
    i.pressSpecial(); expect(i.state.special).toBe(false)
    i.pressSpecial(); i.toggleZorb()
    expect(i.state.special).toBe(false)
  })

  it('uses the Zorb control to mount and stow Rey’s board without entering the ball', () => {
    const h = harness()
    const i = input()
    i.jumpOnSpace = true
    Object.assign(h.game, { input: i, time: 0 })
    const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 2, 0))
    try {
      h.step(rey, 120)
      for (const mounted of [true, false]) {
        i.toggleZorb()
        h.step(rey, 3)
        expect(rey.isHoverboarding).toBe(mounted)
        expect(i.state.zorb).toBe(false)
        expect(rey.zorbed).toBe(false)
      }
    } finally {
      rey.dispose()
      h.world.free()
    }
  })

  it.each(VEHICLE_KINDS.map(k => k.kind).filter(kind => kind !== 'rey'))('%s hops and pulses on Space in the ball, keeps its own Space mode stowed, and gets it back after', kind => {
    const h = harness()
    const i = input()
    const game = h.game as unknown as { input: Input; time: number }
    game.input = i; game.time = 0
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 2, 0), 0)
    v.isLocal = true
    h.step(v, 120)
    i.toggleZorb()
    h.step(v, 90)
    expect(v.zorbed).toBe(true)
    const zorb = v.zorb!
    const hops = zorb.hops
    i.pressSpecial()
    h.step(v, 3)
    expect(zorb.hops).toBe(hops + 1)
    expect(v.zorbed).toBe(true)
    // Wait out the cooldown and landing, then a second press hops again.
    h.step(v, 150)
    i.pressSpecial()
    h.step(v, 3)
    expect(zorb.hops).toBe(hops + 2)
    // Off: the vehicle's own Space mode was never set by those presses.
    i.toggleZorb()
    h.step(v, 90)
    expect(v.zorbed).toBe(false)
    expect(i.state.special).toBe(false)
    if (kind !== 'tank' && kind !== 'cyber') expect(vehicleHelp(kind).join(' ')).toContain('Space hops')
    v.dispose()
  })
})
