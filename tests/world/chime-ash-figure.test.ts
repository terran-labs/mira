/**
 * The Chime's ash writing (issue 1095): two invariants.
 *
 * The second catches players in one room meeting different solid plates because one of them arrived
 * after the lava was moved, and a plate standing in a base, on an arrival pad or with a tree through
 * it. The bug the first catches: two players in a room reading different signs for the same note, or a plate
 * going blank (a non-finite number reaching the shader or a grain's position) when a note is
 * silent, absurd, or dead on one of the plate's resonances.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import { HOME_STRIDE, MAX_NOTES, REST_STRIDE, energyAt, figureFor, grainHomes, pitchOf, plateTuning, settleGrains, type PlateNote } from '../../src/world/chime/figure'
import { CHIME_RADIUS } from '../../src/world/chime/singer'
import { PLATE_HALF, chimeSites, singerClearings, singerPlace } from '../../src/world/chime/sites'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { fireSites } from '../../src/world/terrain/fireFlora/layout'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'

describe('Chime ash figure', () => {
  it('writes the same sign for the same note, and nothing non-finite for any note', () => {
    const tuning = plateTuning(7)
    const homes = grainHomes(400, 7)
    const onResonance = tuning.modes[9].hz
    const cases: (readonly PlateNote[])[] = [
      [{ hz: pitchOf(0), gain: 1 }],
      [{ hz: pitchOf(7), gain: 0.8 }, { hz: pitchOf(0), gain: 1 }, { hz: pitchOf(4), gain: 0.6 }],
      [{ hz: onResonance, gain: 1 }],
      [{ hz: 0, gain: 1 }], [{ hz: -40, gain: 1 }], [{ hz: NaN, gain: 1 }], [{ hz: Infinity, gain: 1 }],
      [{ hz: 440, gain: NaN }], [{ hz: 1e-9, gain: 1 }], [{ hz: 1e12, gain: 1 }], [],
      [1, 2, 3, 4, 5, 6].map(i => ({ hz: 100 * i, gain: 1 })),
    ]
    for (const notes of cases) {
      const a = figureFor(tuning, notes), b = figureFor(plateTuning(7), [...notes].reverse())
      expect(b.key).toBe(a.key)
      expect(Array.from(b.data)).toEqual(Array.from(a.data))
      const restA = settleGrains(a, homes), restB = Float32Array.from(settleGrains(b, grainHomes(400, 7)))
      expect(Array.from(restB)).toEqual(Array.from(restA))
      for (const value of a.data) expect(Number.isFinite(value)).toBe(true)
      for (let i = 0; i < restA.length; i++) expect(Number.isFinite(restA[i])).toBe(true)
      for (let i = 0; i < 400; i++) {
        expect(Math.abs(restA[i * REST_STRIDE])).toBeLessThanOrEqual(1)
        expect(Math.abs(restA[i * REST_STRIDE + 1])).toBeLessThanOrEqual(1)
        const e = energyAt(a, homes[i * HOME_STRIDE] * 0.5 + 0.5, homes[i * HOME_STRIDE + 1] * 0.5 + 0.5)
        expect(e).toBeGreaterThanOrEqual(0)
        expect(e).toBeLessThanOrEqual(MAX_NOTES + 0.000001)
      }
    }
    // A different note is a different sign, and a silent plate has none.
    expect(figureFor(tuning, [{ hz: pitchOf(0), gain: 1 }]).key).not.toBe(figureFor(tuning, [{ hz: pitchOf(2), gain: 1 }]).key)
    expect(figureFor(tuning, [{ hz: NaN, gain: 1 }]).count).toBe(0)
  })

  it('stands on the same clear, dry ground for every player, wherever the lava is when they arrive', () => {
    const settings = { ...settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!), spaceBases: 2 }
    const lava = params.get('world.lavaAltitude')!, before = lava.value
    let plates = 0
    try {
      for (const seed of [1, 4]) {
        params.set('world.lavaAltitude', 0)
        const data = generateTerrain(seed, settings), sites = chimeSites(data)
        params.set('world.lavaAltitude', 40)
        // A guest can ask for the singer before the terrain asks for
        // the glass. Both must see the same row, word and walking ground.
        const guest = generateTerrain(seed, settings)
        const home = singerPlace(guest)
        expect(home).toEqual(singerPlace(data))
        expect(chimeSites(guest)).toEqual(sites)
        const sampler = new HeightSampler(data), occupied = structuralOccupancy(data)
        const liquid = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, 0)
        const plants = fireSites(sampler, liquid, { worldSize: data.size, discs: [], strips: [] })
        // A clear gap between buildings on seed 4 was still inside the base.
        const glass = sites.flatMap(s => s.plates)
        for (const base of data.spaceBases ?? []) {
          const grounds = Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius)
          const gap = (p: { x: number; z: number }) => wrapDistance(p.x, p.z, base.x, base.z, data.size) - grounds
          for (const plate of glass) expect(gap(plate)).toBeGreaterThanOrEqual(PLATE_HALF)
          for (const path of singerClearings(data)) expect(gap(path)).toBeGreaterThanOrEqual(path.radius)
        }
        if (home) {
          expect(sites[home.site]?.plates.length).toBeGreaterThan(0)
          expect(home.y).toBeGreaterThan(liquid(home.x, home.z))
          expect(occupied.overlaps(home.x, home.z, CHIME_RADIUS)).toBe(false)
        }
        for (const { x, y, z } of glass) {
          plates++
          expect(y).toBeGreaterThan(liquid(x, z))
          expect(occupied.overlaps(x, z, PLATE_HALF)).toBe(false)
          expect(nearCavern(data, x, z, PLATE_HALF)).toBe(false)
          // The solid trunk and the crown over it.
          expect(plants.filter(p => wrapDistance(x, z, p.x, p.z, data.size) < PLATE_HALF + p.scale)).toEqual([])
        }
      }
    } finally { params.set('world.lavaAltitude', before) }
    expect(plates).toBeGreaterThan(0)
  })
})
