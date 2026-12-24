/**
 * The stored plant rooms match what the generators draw (issue 1016). UNRUN as committed.
 *
 * The bug this catches: a plant redrawn wider or taller while plantProfiles.generated.ts still holds
 * its old room, so it cuts through its neighbours again and nothing says so. The fix is always the
 * same: `npx tsx tools/plant-profiles.ts --write` and commit the file.
 */
import { describe, expect, it } from 'vitest'
import type { HardShape } from '../../src/world/terrain/hardParts'
import { PLANT_PROFILE_SOURCES } from '../../src/world/terrain/plantProfileSources'
import { PLANT_PROFILES } from '../../src/world/terrain/plantProfiles.generated'
import { profileFrom, profileNumbers } from '../../src/world/terrain/plantSpace'

describe('stored plant rooms', () => {
  it.each(PLANT_PROFILE_SOURCES.map(source => [source.id, source] as const))('%s is stored as its generator draws it', (id, source) => {
    const stored = PLANT_PROFILES[id]
    expect(stored, `${id} has no stored room: run npx tsx tools/plant-profiles.ts --write`).toBeDefined()
    const geometry = source.grow()
    const measured = profileNumbers(profileFrom(id, geometry.getAttribute('position').array as ArrayLike<number>, geometry.userData.hard as HardShape | undefined))
    expect(stored.length).toBe(measured.length)
    // Stored to the millimetre.
    for (let i = 0; i < measured.length; i++) expect(Math.abs(stored[i] - measured[i]), `${id} number ${i}`).toBeLessThan(0.001)
  })
})
