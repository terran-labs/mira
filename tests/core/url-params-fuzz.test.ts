import { describe, expect, it } from 'vitest'
import { params, sanitize, worldGravity, worldSeed } from '../../shared/params'
import { frozenResourceURL, initializeFrozenResources } from '../../src/core/frozenResources'
import { linkSeed } from '../../src/core/resume'
import { applyPlanet, applyWorldLink, encodeWorld } from '../../src/world/planets'

describe('adversarial URL deep-link and parameter fuzz resilience', () => {
  it('initializeFrozenResources degrades gracefully on malformed ?v= selectors instead of crashing boot', () => {
    expect(() => initializeFrozenResources('https://mira.cc/?v=nonexistent')).not.toThrow()
    expect(frozenResourceURL('/welcome/lava-night-640.webp')).toBe('/welcome/lava-night-640.webp')
  })

  it('sanitizes string booleans and integer seeds cleanly', () => {
    const boolDef = { id: 'test.bool', label: 'Bool', group: 'Test', scope: 'world' as const, default: true }
    expect(sanitize(boolDef, 'false')).toBe(false)
    expect(sanitize(boolDef, '0')).toBe(false)
    expect(sanitize(boolDef, 'true')).toBe(true)
    expect(sanitize(boolDef, '1')).toBe(true)
    expect(sanitize(boolDef, 'notabool')).toBe(true)

    expect(sanitize(worldSeed.def, 123.75)).toBe(124)
    expect(sanitize(worldSeed.def, -999999999999)).toBe(1)
    expect(sanitize(worldSeed.def, Number.NaN)).toBe(worldSeed.def.default)
    expect(sanitize(worldSeed.def, Number.POSITIVE_INFINITY)).toBe(worldSeed.def.default)
  })

  it('linkSeed rejects NaN/Infinity/non-numeric seeds and clamps/rounds valid finite seeds', () => {
    expect(linkSeed(new URLSearchParams('seed=NaN'))).toBeNull()
    expect(linkSeed(new URLSearchParams('seed=abc'))).toBeNull()
    expect(linkSeed(new URLSearchParams('seed=Infinity'))).toBeNull()
    expect(linkSeed(new URLSearchParams('seed='))).toBeNull()
    expect(linkSeed(new URLSearchParams('seed=123.75'))).toBe(124)
    expect(linkSeed(new URLSearchParams('seed=-999999999999'))).toBe(1)
    expect(linkSeed(new URLSearchParams('world=alpine.42'))).toBe(42)
  })

  it('applyPlanet keeps seeds finite and integer even on hostile seed values', () => {
    const s1 = applyPlanet('alpine', Number.NaN, { source: 'preset' })
    expect(Number.isInteger(s1) && s1 >= 1 && s1 <= 999999).toBe(true)
    const s2 = applyPlanet('alpine', 123.75, { source: 'preset' })
    expect(s2).toBe(124)
    expect(worldSeed.value).toBe(124)
    expect(encodeWorld().startsWith('alpine.124')).toBe(true)
  })

  it('applyWorldLink ignores NaN/Infinity overrides so planet recipe values stay intact', () => {
    const applied = applyWorldLink('moon.4~world.gravity=NaN,sun.timeOfDay=Infinity,unknown.param=99,__proto__=1')
    expect(applied).not.toBeNull()
    // Moon recipe gravity (1.62) must NOT be clobbered to Earth default (9.81) by a NaN override
    expect(worldGravity.value).toBeCloseTo(1.62, 2)
    expect(params.get('__proto__')).toBeUndefined()
  })
})
