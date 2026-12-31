/**
 * The help names only keys the game binds. Bug caught: a key changed in Input.ts or Jet.ts
 * while the help went on teaching the old one (the jet's E, Q and Space were the owner's
 * complaint, 25 November 2026).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { gearHelp } from '../../src/ui/VehicleHelp'
import { HORN } from '../../src/vehicles/accessories'
import { KEYS, keyLabel, keyFor } from '../../src/ui/help/bindings'

const input = readFileSync('src/core/Input.ts', 'utf8')

describe('the help\'s key table', () => {
  it('names only keys the shared input binds', () => {
    for (const action of ['forward', 'back', 'left', 'right', 'special', 'brake', 'fire', 'hoverStrafeLeft', 'hoverStrafeRight'] as const)
      for (const code of KEYS[action]) expect(input, `${action}: ${code}`).toContain(`'${code}'`)
  })
  it('shows the driving horn key in the HUD, Search and guide', () => {
    expect(HORN.code).toBe('KeyH')
    expect(HORN.cap).toBe('H')
    expect(keyFor('horn')).toBe(HORN.cap)
  })
  it('names the keys the jet reads for lift and thrust, the right way round', () => {
    const controls = readFileSync('src/core/ThrottleLatch.ts', 'utf8')
    expect(controls).toContain(`const up = input.held?.('${KEYS.jetUp[0]}')`)
    expect(controls).toContain(`const down = input.held?.('${KEYS.jetDown[0]}')`)
  })
  it('teaches X for Grapple payout and leaves V for vehicles', () => {
    const grapple = gearHelp.find(line => line.startsWith('Grapple:'))
    expect(grapple).toMatch(/\bX\b.*let out/)
    expect(grapple).not.toMatch(/\bV\b/)
  })
  it('writes keys as they are printed', () => {
    expect(['KeyE', 'Space', 'ShiftLeft', 'ArrowUp', 'Digit3'].map(keyLabel)).toEqual(['E', 'Space', 'Shift', '↑', '3'])
  })
})
