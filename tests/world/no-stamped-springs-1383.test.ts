/**
 * No stream starts in a cave of its own with one way in and nothing beyond (#1383, #1386).
 *
 * The owner, 26 December 2026: "Caves should either be spectacular or non-existent." and, of the shells over springs,
 * "I have told you something like a dozen times now that you should not be using pre-stamped igloos." Seven streams on
 * these worlds began in one and the same bore, 24 m deep, two of them on public worlds. The bug this catches is that
 * bore, or another like it, coming back to a stream's head. It draws all 34 worlds, about a second each, because the
 * seven were found one here and one there and a shorter list would have missed most of them.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { planDistance, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const WORLDS: Record<string, readonly number[]> = {
  volcanic: [1, 7, 417], desert: [1, 7, 17], alpine: [856324, 349433, 894493, 1, 7, 28], archipelago: [751482, 1, 17], ice: [12, 7, 1],
  obsidian: [1], badlands: [1, 7], moon: [], swamp: [1, 7, 17], ares: [],
}

afterAll(() => { applyPlanet('volcanic', 1) })

describe('streams start in open rock or in a real cave (#1383)', () => {
  for (const [id, seeds] of Object.entries(WORLDS)) for (const seed of [canonicalSeed(id), ...seeds]) {
    it(`${id} ${seed}`, () => {
      applyPlanet(id, seed, { fresh: true, resetWorld: true })
      const data = generateTerrain(seed, currentTerrainSettings()), ground = new HeightSampler(data), at = { s: 0, t: 0 }
      for (const [i, r] of data.lava.rivers.entries()) {
        if (r.overflow || !r.source) continue
        for (const p of [r.source, ...r.points.slice(0, 4)]) for (const c of data.caverns ?? []) {
          if (c.through || c.branches?.length) continue
          toLocal(c, p.x, p.z, at)
          expect(planDistance(c, at.s, at.t), `river ${i} runs in a plain ${c.kind ?? 'cavern'} at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeGreaterThan(0)
        }
        expect(ground.heightAt(r.source.x, r.source.z), `river ${i}: the bed under its spring`).toBeLessThan(r.source.surface)
      }
    }, 30_000)
  }
})
