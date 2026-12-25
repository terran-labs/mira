/**
 * Alpine worlds saved before Sierra (relief 4) must regenerate the ground they were saved on.
 *
 * Bug this catches: a change to shared Alpine or Sierra terrain code moves the ground of an
 * older relief version, so a vehicle parked in a saved Ascent room reloads buried in rock or
 * hanging in the air (a reload resumes the saved pose; nothing re-seats it). The relief
 * parameter exists to keep those rooms on their own landscape (shared/previewParams.ts).
 *
 * The checksums were taken from live beta source (08827a5a0, identical terrain to dfa337bf6)
 * on 18 December 2026 and matched the Canopy merge exactly. A new landscape gets a new
 * relief version; it never changes these. Those worlds had no space base, so none is built here:
 * a base grades the ground it stands on, and this holds the ground itself.
 *
 * One change goes to these worlds on purpose: the fin cap (alpineGeo/finCap.ts, #1009), which only lowers
 * blades and needles and is held by alpine-fin-cap.test.ts. The checksums are of the ground without it.
 */
import { describe, expect, it } from 'vitest'
import { alpineFinCapPass } from '../../src/world/terrain/alpineGeo/finCap'
import { generateTerrain, passesForWorld, terrainChecksum } from '../../src/world/terrain/generate'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'

const SAVED: ReadonlyArray<[seed: number, relief: number, checksum: number]> = [
  [1, 0, 1557572333], [1, 1, 4133015459], [1, 2, 3195206103], [1, 3, 2249886394],
  [373048, 0, 687814984], [373048, 1, 1474103828], [373048, 2, 2581963255], [373048, 3, 2519532636],
]

describe('Alpine worlds saved before relief 4', () => {
  it.each(SAVED)('seed %i relief %i regenerates its saved ground', (seed, relief, checksum) => {
    const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: relief, spaceBases: 0 }
    const passes = passesForWorld({ settings }).filter(pass => pass !== alpineFinCapPass)
    expect(terrainChecksum(generateTerrain(seed, settings, { passes }))).toBe(checksum)
  })
})
