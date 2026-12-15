/**
 * The ground shader follows the performance level: each level's detail share picks a tier,
 * and the tier caps the player's own sliders without overwriting them.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { QUALITY } from '../../src/core/quality'
import { createTerrainMaterial, groundTier, terrainDetailNormal } from '../../src/world/terrain/material'

describe('ground shading by performance level', () => {
  it('maps six levels: Minimal plain, Low and Medium colour, High through Ultra full', () => {
    expect(QUALITY.map((q) => groundTier(q.detail))).toEqual([0, 1, 1, 2, 2, 2])
  })

  it('is monotone in the detail share, so any number of levels maps onto it', () => {
    let last = 0
    for (let share = 0; share <= 1.0001; share += 0.05) {
      const tier = groundTier(share)
      expect(tier).toBeGreaterThanOrEqual(last)
      last = tier
    }
    expect(groundTier(0)).toBe(0)
    expect(groundTier(1)).toBe(2)
  })

  it('one-way latches rich upward without mid-drive downward rebuilds, and leaves the sliders alone', () => {
    const look = createTerrainMaterial()
    const version = () => look.material.version
    const start = version()
    try {
      look.setDetail(1)
      expect(version()).toBe(start) // already full
      look.setDetail(0.75)
      expect(version()).toBe(start) // colour only: uniforms, no compile
      look.setDetail(0.5)
      expect(version()).toBe(start) // Minimal drop: uniforms zeroed in place, zero mid-drive recompile (#408)
      look.setDetail(1)
      expect(version()).toBe(start) // already latched rich, no compile
      // The player's own slider was never written.
      expect(terrainDetailNormal.value).toBe(params.get('terrain.detailNormal')?.def.default)
    } finally {
      look.dispose()
    }

    // Booting plain (rich sliders at 0) starts on the lean shader and latches upward once when enabled.
    const saved = params.snapshot('all')
    try {
      for (const id of ['terrain.detailNormal', 'terrain.surfaceResponse', 'terrain.macroColour', 'terrain.accent']) {
        params.set(id, 0)
      }
      const plainLook = createTerrainMaterial()
      try {
        const plainStart = plainLook.material.version
        plainLook.setDetail(0.5)
        expect(plainLook.material.version).toBe(plainStart)
        params.set('terrain.detailNormal', 1)
        plainLook.setDetail(1)
        expect(plainLook.material.version).toBeGreaterThan(plainStart)
      } finally {
        plainLook.dispose()
      }
    } finally {
      params.applySnapshot(saved)
    }
  })
})
