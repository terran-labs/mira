/**
 * Landforms (extra mountains and islands) on every planet. Bugs caught: a mountain or isle
 * breaking the wrap into a cliff at the tile's edge; a non-finite height; the landing point
 * ending up under water or on a slope.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { shapeHeight } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { summitLakeDepth } from "../../src/world/terrain/lava"
import { HeightSampler } from '../../src/world/terrain/sampler'
import { spawnPointAt } from '../../src/world/terrain/spawn'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

describe('landforms', () => {
  it('keep every planet finite, wrapping and landing on dry flat ground, even crowded', () => {
    const n = { x: 0, y: 0, z: 0 }
    for (const p of PLANETS) {
      for (const seed of [1, 4242]) {
        applyPlanet(p.id, seed)
        // As many as the sliders allow, so they reach the edges of the tile.
        params.set('terrain.landforms', 12)
        params.set('terrain.isles', 12)
        const s = currentTerrainSettings()
        const d = sharedTerrain(seed, s)
        const label = `${p.id} ${seed}`
        expect(d.heights.every(Number.isFinite), `${label} finite`).toBe(true)
        // The analytic field itself, before the seam is sealed, meets across both edges.
        const half = d.size / 2
        let seam = 0
        for (let t = -half; t < half; t += 8) {
          seam = Math.max(seam,
            Math.abs(shapeHeight(d.layout, s, -half, t) - shapeHeight(d.layout, s, half, t)),
            Math.abs(shapeHeight(d.layout, s, t, -half) - shapeHeight(d.layout, s, t, half)))
        }
        expect(seam, `${label} seam`).toBeLessThan(0.5)
        // The landing point: a flat pad, clear of the sea.
        const sampler = new HeightSampler(d)
        const v = d.layout.volcano
        expect(v.z + v.calderaRadius, label).toBeLessThan(0)
        expect(v.z - v.radius * (1 + v.gentleStretch), label).toBeGreaterThan(-half)
        if (d.lava.lake) {
          expect(d.lava.lake.surface - sampler.heightAt(v.x, v.z), label).toBeCloseTo(summitLakeDepth(s), 1)
        }
        const pad = spawnPointAt(sampler, 0)
        const sea = Number(params.get('world.lavaAltitude')!.value)
        // Tropic lands on a coastal beachfront overlook (#1251): keep ground strictly above the
        // highest gale wave crest (`water.waveHeight / 2`, seaWaves.ts) plus 2 m spawn drop height.
        const maxCrest = Number(params.get('water.waveHeight')!.value) / 2
        const minPadY = p.id === 'archipelago' ? sea + maxCrest + 2 : sea + 5
        expect(sampler.heightAt(pad.x, pad.z), `${label} ground above max wave crest`).toBeGreaterThan(sea + maxCrest)
        expect(pad.y, `${label} pad above sea`).toBeGreaterThan(minPadY)
        expect(sampler.normalAt(pad.x, pad.z, n).y, `${label} pad flat`).toBeGreaterThan(0.99)
      }
    }
    applyPlanet('volcanic', 1)
  }, 120000)
})
