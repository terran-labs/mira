/**
 * Fire and lava looks (lava.fireLook, lava.surfaceLook) are world settings: they arrive from
 * saved worlds and from other players' builds. Whatever number arrives, a look must come back,
 * every value in it finite, or the shaders would be fed NaN and the lava would draw black.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { FIRE_LOOKS, SURFACE_LOOKS, fireLook, fireStyle, surfaceLook, surfaceStyle } from '../../src/fx/params'
import { createLavaMaterial } from '../../src/fx/material'
import { lavaFarTexture } from '../../shared/previewParams'

describe('fire and lava looks', () => {
  afterEach(() => { params.set(fireStyle.def.id, fireStyle.def.default); params.set(surfaceStyle.def.id, surfaceStyle.def.default) })

  it('gives a whole look for any stored value, in range or not', () => {
    for (const raw of [-3, 0, 0.4, 1, 1.6, 2, 7, Number.NaN, Number.POSITIVE_INFINITY]) {
      fireStyle.value = raw; surfaceStyle.value = raw
      expect(FIRE_LOOKS).toContain(fireLook())
      expect(SURFACE_LOOKS).toContain(surfaceLook())
    }
  })

  it('holds only finite numbers in every look, and offers three of each', () => {
    expect(FIRE_LOOKS).toHaveLength(3)
    expect(SURFACE_LOOKS).toHaveLength(3)
    for (const look of [...FIRE_LOOKS, ...SURFACE_LOOKS]) for (const [key, value] of Object.entries(look)) {
      if (key !== 'name') expect(Number.isFinite(value), `${look.name}.${key}`).toBe(true)
    }
  })

  it('updates a lava surface under every look without throwing', () => {
    const surface = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    for (let i = 0; i < SURFACE_LOOKS.length; i++) {
      params.set(surfaceStyle.def.id, i)
      expect(() => surface.update(0.016, 0, 1, 1)).not.toThrow()
    }
  })

  it('updates the lava sea under any stored distant look (lava.farTexture), in range or not', () => {
    const surface = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    for (const raw of [-3, 0, 1, 1.6, 2, 3, 7, Number.NaN, Number.POSITIVE_INFINITY]) {
      lavaFarTexture.value = raw
      expect(() => surface.update(0.016, 0, 1, 1)).not.toThrow()
    }
    params.set(lavaFarTexture.def.id, lavaFarTexture.def.default)
  })
})
