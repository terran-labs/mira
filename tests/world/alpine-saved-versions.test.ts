/**
 * Alpine worlds saved before Sierra (relief 4) must regenerate the ground they were saved on.
 *
 * Bug this catches: a change to shared Alpine or Sierra terrain code moves the ground of an
 * older relief version, so a vehicle parked in a saved Ascent room reloads buried in rock or
 * hanging in the air (a reload resumes the saved pose; nothing re-seats it). The relief
 * parameter exists to keep those rooms on their own landscape (shared/previewParams.ts).
 *
 * The original checksums came from beta 08827a5a0. Open springs (#1386) apply to saved
 * worlds too (#819). Relief 0 through 2 changed only around their headwaters, verified
 * against the previous terrain outside the spring footprints. Keep checking the whole
 * heightfield, including the new spring beds. These worlds predate space base grading.
 * Every spring pool sits behind the start of its stream since #1383, which moved the ground of 373048 once more in
 * relief 0 through 2, at two stream heads and nowhere else.
 *
 * Stream banks (#816) change 1,269 samples on seed 1 and 1,227 on seed 373048 in each of reliefs 0 to 2.
 * All lie within 25.45 m of a stream. Ground rises by up to 4 m and falls by up to 0.152 m.
 * Relief 3 has its own pipeline without the bank pass.
 */
import { describe, expect, it } from 'vitest'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'

const SAVED: ReadonlyArray<[seed: number, relief: number, checksum: number]> = [
  [1, 0, 65264300], [1, 1, 1819633728], [1, 2, 362047821], [1, 3, 2249886394],
  [373048, 0, 1808427523], [373048, 1, 2521766627], [373048, 2, 2861580249], [373048, 3, 2519532636],
]

describe('Alpine worlds saved before relief 4', () => {
  it.each(SAVED)('seed %i relief %i regenerates its saved ground', (seed, relief, checksum) => {
    const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: relief, spaceBases: 0 }
    expect(terrainChecksum(generateTerrain(seed, settings))).toBe(checksum)
  })
})
