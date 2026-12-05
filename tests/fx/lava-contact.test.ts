/**
 * Lava surfaces stay opaque so submerged vehicles disappear below the crust, and up to
 * LAVA_CONTACTS active hull contacts drive rim glow and intersection flames.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { LAVA_CONTACTS, type LavaContact, createLavaMaterial, getLavaContacts, setLavaContacts, setLavaSunk } from '../../src/fx/material'
import { contactGlow, crackSettle, crustGlow, fissureSpacing } from '../../src/fx/params'
import { CRACK_REST_SPEED, CRACK_WAKE_MAX, newLavaWakeState, stepLavaWake } from '../../src/fx/lavaWake'
import { lavaCrustCracks } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'

describe('lava opacity and contact collars', () => {
  afterEach(() => {
    setLavaContacts([])
    lavaCrustCracks.value = lavaCrustCracks.def.default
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

  // Issue 335. The shader draws a contact from these numbers alone (material.ts haloOn,
  // crackOn, wakes), so a ring at rest or a wake at rest would show here first.
  const still: LavaContact = { x: 4, y: 2, z: -3, radius: 2.2 }

  it('marks a vehicle at rest in lava with nothing when the wake preview is on', () => {
    lavaCrustCracks.value = 1
    const surface = createLavaMaterial({ clipmap: true, far: true })
    const state = newLavaWakeState(), contact = { ...still }
    // Bobbing on the swell is rest: a little drift, for ten seconds.
    for (let i = 0; i < 600; i++) stepLavaWake(state, Math.sin(i) * CRACK_REST_SPEED * 0.5, 0, 1 / 60, contact)
    expect(contact).toMatchObject({ wx: 0, wz: 0, motion: 0 })
    setLavaContacts([contact])
    surface.update(1 / 60)
    const drawn = surface.contactState()
    expect(drawn.halo).toBe(0)
    expect(drawn.cracks).toBe(0)
    for (const w of drawn.wakes) expect(w).toEqual({ wx: 0, wz: 0, motion: 0 })
  })

  it('gives a moving vehicle a bounded wake behind it and no ring, then nothing once it stops', () => {
    lavaCrustCracks.value = 1
    const surface = createLavaMaterial({ clipmap: true, far: true })
    const state = newLavaWakeState(), contact = { ...still }
    for (let i = 0; i < 300; i++) stepLavaWake(state, 40, 0, 1 / 60, contact)
    expect(contact.motion).toBeGreaterThan(0)
    expect(contact.motion).toBeLessThanOrEqual(1)
    // Behind the travel, never ahead, and never longer than the cap however fast.
    expect(contact.wx).toBeLessThan(0)
    expect(Math.hypot(contact.wx!, contact.wz!)).toBeLessThanOrEqual(CRACK_WAKE_MAX + 1e-9)
    setLavaContacts([contact])
    surface.update(1 / 60)
    expect(surface.contactState().halo).toBe(0)
    expect(surface.contactState().cracks).toBe(1)
    expect(surface.contactState().wakes[0].motion).toBe(contact.motion)

    // Stopped: the wake eases down without ever growing, and reaches exactly zero.
    let last = contact.motion!
    for (let i = 0; i < Math.ceil(crackSettle.def.max! * 10 * 60); i++) {
      stepLavaWake(state, 0, 0, 1 / 60, contact)
      expect(contact.motion!).toBeLessThanOrEqual(last)
      last = contact.motion!
    }
    expect(contact).toMatchObject({ wx: 0, wz: 0, motion: 0 })
    setLavaContacts([contact])
    surface.update(1 / 60)
    expect(surface.contactState().cracks).toBe(0)
    expect(surface.contactState().halo).toBe(0)
  })

  it('never produces a non-finite wake', () => {
    const state = newLavaWakeState(), contact = { ...still }
    stepLavaWake(state, NaN, Infinity, 1 / 60, contact)
    stepLavaWake(state, 1e9, -1e9, 0, contact)
    stepLavaWake(state, 1e9, -1e9, 5, contact)
    for (const v of [contact.wx, contact.wz, contact.motion, state.vx, state.vz]) expect(Number.isFinite(v)).toBe(true)
  })

  it('keeps the shipped contact look at the production default, moving or not', () => {
    expect(lavaCrustCracks.def.default).toBe(0)
    expect(lavaCrustCracks.def.betaDefault).toBe(1)
    lavaCrustCracks.value = 0
    const surface = createLavaMaterial({ clipmap: true, far: true })
    setLavaContacts([{ ...still, wx: -6, wz: 0, motion: 1 }])
    surface.update(1 / 60)
    // The collar as shipped, and the seam widening held at zero: `crackOn` gates the wake band.
    expect(surface.contactState().halo).toBe(1)
    expect(surface.contactState().cracks).toBe(0)
  })
})
