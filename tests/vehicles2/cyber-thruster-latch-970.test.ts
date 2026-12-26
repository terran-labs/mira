/**
 * Cyber Standard's cold-gas thrusters burn only while the player holds their control (#970).
 *
 * Bugs caught:
 * - Gamepad Y started a burn that releasing Y never ended. Space is a hold on this truck, but the
 *   pad's Y only flipped the Space toggle on its press, so the truck kept boosting until the tank
 *   ran dry and never refilled.
 * - A menu opened with Y held left the burn running behind it, since the pad is not read while a
 *   menu is open.
 * - In the Zorb, holding and releasing Space hopped twice. The truck's own "Space was released"
 *   write cleared the toggle the ball counts presses on, and the ball read that as a second press.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { createVehicle } from '../../src/vehicles'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { harness } from './harness'

beforeAll(initPhysics)

const originalGamepads = Object.getOwnPropertyDescriptor(navigator, 'getGamepads')
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  if (originalGamepads) Object.defineProperty(navigator, 'getGamepads', originalGamepads)
  else delete (navigator as unknown as { getGamepads?: unknown }).getGamepads
})

function spawnStandard() {
  const h = harness()
  const target = new EventTarget()
  const input = new Input(target as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.standard) as Cyber
  v.isLocal = true
  /** One game frame: read the controls as the frame loop does, then one fixed step. */
  const frames = (n: number) => { for (let i = 0; i < n; i++) { input.poll(); h.step(v, 1) } }
  const key = (type: 'keydown' | 'keyup', code: string) => target.dispatchEvent(Object.assign(new Event(type), { code }))
  return { h, v, input, frames, key }
}

describe('Cyber Standard thrusters stop when the control is let go (#970)', () => {
  it('does not burn through a Space tap or a menu that fit between physics steps', () => {
    const { v, input, frames, key } = spawnStandard()
    frames(90)
    key('keydown', 'Space')
    key('keyup', 'Space')
    frames(2)
    expect(v.thrusterMode).toBe('off')
    key('keydown', 'Space')
    frames(4)
    expect(v.thrusterMode).toBe('lift')
    input.suspended = true
    input.suspended = false
    frames(2)
    expect(v.thrusterMode).toBe('off')
    key('keyup', 'Space')
    key('keydown', 'Space')
    frames(2)
    expect(v.thrusterMode).toBe('lift')
    v.dispose()
  })

  it('gamepad Y is a hold: releasing it ends the burn and the tank refills', () => {
    const { v, input, frames } = spawnStandard()
    const y = { pressed: false, value: 0 }
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [{ connected: true, axes: [0, 0, 0, 0], buttons: { 3: y } }],
    })
    frames(120)
    expect(v.thrusterMode).toBe('off')
    expect(v.thrusterFuel).toBe(1)

    y.pressed = true; y.value = 1
    frames(25)
    expect(input.state.special).toBe(true)
    expect(v.thrusterMode).not.toBe('off')
    const burning = v.thrusterFuel
    expect(burning).toBeLessThan(1)

    y.pressed = false; y.value = 0
    frames(5)
    expect(input.state.special, 'Y released: the thruster control is off').toBe(false)
    expect(v.thrusterMode).toBe('off')
    // Left alone on the ground, the tank comes back instead of draining to empty.
    frames(400)
    expect(v.thrusterMode).toBe('off')
    expect(v.thrusterFuel).toBeGreaterThan(burning)
    v.dispose()
  })

  it('opening a menu with gamepad Y held ends the burn, as it does for Space', () => {
    const { v, input, frames } = spawnStandard()
    const y = { pressed: false, value: 0 }
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [{ connected: true, axes: [0, 0, 0, 0], buttons: { 3: y } }],
    })
    frames(120)
    y.pressed = true; y.value = 1
    frames(25)
    expect(v.thrusterMode).not.toBe('off')

    input.suspended = true
    frames(5)
    expect(input.state.special).toBe(false)
    expect(v.thrusterMode).toBe('off')
    // Y is still down when the menu closes: it was let go, so only a fresh press burns again.
    input.suspended = false
    frames(5)
    expect(v.thrusterMode).toBe('off')
    v.dispose()
  })

  it('in the Zorb, holding Space and letting go is one hop, not two', () => {
    const { v, input, frames, key } = spawnStandard()
    frames(120)
    input.toggleZorb()
    frames(90)
    expect(v.zorbed).toBe(true)
    const zorb = v.zorb!
    const hops = zorb.hops

    key('keydown', 'Space')
    frames(3)
    expect(zorb.hops).toBe(hops + 1)
    // Hold through the hop, the landing and the hop cooldown, then let go.
    frames(150)
    key('keyup', 'Space')
    frames(30)
    expect(zorb.hops, 'releasing Space is not a second press').toBe(hops + 1)
    expect(v.zorbed).toBe(true)
    v.dispose()
  })
})
