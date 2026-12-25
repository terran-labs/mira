/**
 * Caustics land only where sunlight coming down through the water could (#1085). The owner saw the
 * network drawn on the underside of ice and on the ceilings of underwater caves: the facing test
 * read the size of the normal's height and not its sign, so a ceiling scored like a floor.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CAUSTIC_FACE_FROM, CAUSTIC_FACE_TO, CAUSTIC_SKY_FROM, causticFacing, causticSkyReach } from '../../src/world/water/waterEffectsMath'

describe('where caustics land (#1085)', () => {
  it('a downward facing wet surface receives zero caustic weight', () => {
    for (let ny = -1; ny <= 0; ny += 0.01) expect(causticFacing(ny)).toBe(0)
    expect(causticFacing(Number.NaN)).toBe(0)
  })

  it('an upward facing bed keeps its light whichever way it leans, with no step on the way to a wall', () => {
    for (let ny = CAUSTIC_FACE_TO; ny <= 1; ny += 0.01) expect(causticFacing(ny)).toBe(1)
    let previous = 0
    for (let ny = -1; ny <= 1.0001; ny += 0.005) {
      const weight = causticFacing(ny)
      expect(weight).toBeGreaterThanOrEqual(previous)
      expect(weight - previous).toBeLessThan(0.03)
      previous = weight
    }
    expect(causticFacing(CAUSTIC_FACE_FROM)).toBe(0)
  })

  it('reach the mouth of a cave and fade to nothing inside it', () => {
    expect(causticSkyReach(1)).toBe(1)
    expect(causticSkyReach(CAUSTIC_SKY_FROM)).toBe(0)
    expect(causticSkyReach(0)).toBe(0)
    let previous = 0
    for (let access = 0; access <= 1.0001; access += 0.005) {
      const reach = causticSkyReach(access)
      expect(reach).toBeGreaterThanOrEqual(previous)
      expect(reach - previous).toBeLessThan(0.03)
      previous = reach
    }
  })

  it('the shader reads the sign of the face, never the size of its height alone', () => {
    const source = readFileSync(new URL('../../src/world/water/underwater.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/flatN\.y\.abs\(\)|abs\(flatN\.y\)/)
  })
})
