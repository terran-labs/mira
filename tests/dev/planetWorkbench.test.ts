import { describe, it, expect } from 'vitest'
import {
  archetypes,
  makeSculpture,
  sculptDefaults,
  type Archetype,
} from '../../src/dev/theLab/volcanoArchetypes'
import { studyTerrain, type Study } from '../../src/dev/theLab/planetTerrain'
import { sections, sectionLink, sectionFromQuery } from '../../src/dev/theLab/routes'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { MAX_GRADE } from '../../src/world/terrain/roadConstants'

const kinds = Object.keys(archetypes) as Archetype[]
describe('Planet workbench', () => {
  it('gives every section a distinct reloadable link on either renderer', () => {
    for (const section of sections)
      for (const flags of ['', 'webgl=1']) {
        const query = new URLSearchParams(sectionLink(section, new URLSearchParams(flags)))
        expect(sectionFromQuery(query)).toBe(section)
        expect(query.has('webgl')).toBe(Boolean(flags))
      }
  })
  it('gives each summit a distinct profile even at a matched seed and bearing', () => {
    const profiles = kinds.map((kind) => {
      const sample = makeSculpture(kind, 1, sculptDefaults)
      return Array.from(
        { length: 48 },
        (_, i) => sample(0.52 * Math.cos((i * Math.PI) / 24), 0.52 * Math.sin((i * Math.PI) / 24)).height,
      )
    })
    for (let i = 0; i < profiles.length; i++)
      for (let j = 0; j < i; j++) expect(profiles[i]).not.toEqual(profiles[j])
  })
  const settings = defaultTerrainSettings()
  const base = generateTerrain(1, settings, { resolution: 129, passes: [shapePass] })
  it.each(kinds)('%s preserves the level arrival and carves a route on demand', (kind) => {
    const study: Study = { ...sculptDefaults, seed: 1, kind, settings, roads: false }
    const bare = studyTerrain(base, study),
      carved = studyTerrain(base, { ...study, roads: true })
    expect(bare.data.roads).toHaveLength(0)
    const route = carved.data.roads.find((r) => r.kind === 'volcano')!
    expect(route.points.length).toBeGreaterThan(2)
    let worst = 0
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1],
        b = route.points[i]
      const run = Math.hypot(b.x - a.x, b.z - a.z)
      if (run > 0.5) worst = Math.max(worst, Math.abs(b.y - a.y) / run)
    }
    expect(worst).toBeLessThan(MAX_GRADE + 0.01)
    expect(bare.data.heights.some((h, i) => h !== carved.data.heights[i])).toBe(true)
    const sampler = new HeightSampler(bare.data),
      original = new HeightSampler(base)
    for (const pad of base.layout.spawns)
      for (const dx of [-3, 0, 3])
        expect(sampler.heightAt(pad.x + dx, pad.z)).toBeCloseTo(original.heightAt(pad.x + dx, pad.z), 4)
    for (const field of [bare.data.heights, carved.data.heights, bare.molten, bare.liquid])
      expect(field.every(Number.isFinite)).toBe(true)
    expect(bare.molten.some((v) => v > 0.5)).toBe(true)
  })
})
