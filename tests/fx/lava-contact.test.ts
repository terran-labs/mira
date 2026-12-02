/**
 * Lava surfaces stay opaque so submerged vehicles disappear below the crust, and up to
 * LAVA_CONTACTS active hull contacts drive rim glow and intersection flames.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { LAVA_CONTACTS, createLavaMaterial, getLavaContacts, setLavaContacts, setLavaSunk } from '../../src/fx/material'
import { contactGlow, crustGlow, fissureSpacing } from '../../src/fx/params'
import { applyPlanet } from '../../src/world/planets'

describe('lava opacity and contact collars', () => {
  afterEach(() => {
    setLavaContacts([])
    applyPlanet('volcanic', 1)
  })

  it('builds an opaque depth-writing lava material', () => {
    const surface = createLavaMaterial({ clipmap: true, far: true })
    expect(surface.material.transparent).toBe(false)
    expect(surface.material.depthWrite).toBe(true)
  })

  it('caps contacts at LAVA_CONTACTS, copies defensively, and clears via setLavaSunk(null)', () => {
    const source = Array.from({ length: LAVA_CONTACTS + 4 }, (_, i) => ({
      x: i * 10,
      y: 2,
      z: -i * 5,
      radius: 2.2,
    }))
    setLavaContacts(source)
    const active = getLavaContacts()
    expect(active).toHaveLength(LAVA_CONTACTS)

    // Mutating caller objects does not corrupt stored contacts.
    source[0].x = 9999
    expect(getLavaContacts()[0].x).toBe(0)

    setLavaSunk(null)
    expect(getLavaContacts()).toEqual([])
  })

  it('registers the lava contactGlow slider with default 1', () => {
    expect(contactGlow.def.id).toBe('lava.contactGlow')
    expect(contactGlow.def.default).toBe(1)
    expect(params.get('lava.contactGlow')?.def.default).toBe(1)
    expect(crustGlow.def.id).toBe('lava.crustGlow')
    expect(crustGlow.def.default).toBe(0.35)
    expect(fissureSpacing.def.id).toBe('lava.fissureSpacing')
    expect(fissureSpacing.def.default).toBe(1.6)
  })

  it('supports night crust attenuation updates and applies Obsidian dark lava defaults cleanly', () => {
    const surface = createLavaMaterial({ clipmap: true, far: true })
    expect(() => surface.update(0.016, 0, 0.12, 0.05)).not.toThrow()
    applyPlanet('obsidian', 17)
    expect(fissureSpacing.value).toBeGreaterThan(fissureSpacing.def.default)
    expect(crustGlow.value).toBeLessThan(crustGlow.def.default)
    applyPlanet('volcanic', 1)
    expect(fissureSpacing.value).toBe(fissureSpacing.def.default)
    expect(crustGlow.value).toBe(crustGlow.def.default)
  })
})
