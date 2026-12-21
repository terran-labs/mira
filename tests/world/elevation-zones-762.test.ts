/**
 * Elevation zones (#762, src/world/terrain/elevationZones.ts): what must stay true whatever the bands are tuned to.
 * The reference height is the real high ground and ignores a single spike; zones run in order from valley to snow;
 * nothing grows above the tree limit; and the zoned forest is the same on every client. (Revision 1 may change the ground.)
 */
import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings, KIND_ALPINE } from '../../src/world/terrain/settings'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { ZONE_BANDS, treeElevation, zoneOf, zoneTop, zoneTreeDensity } from '../../src/world/terrain/elevationZones'
import { sierraZoneTree, sierraZoneTreeCeiling } from '../../src/world/terrain/forestLayout'

it('measures zones against the high ground, not a single spike', () => {
  const heights = new Float32Array(10_000)
  for (let i = 0; i < heights.length; i++) heights[i] = (i / heights.length) * 600
  const top = zoneTop({ heights, layout: { summitHeight: 300 } })
  expect(top).toBeGreaterThan(580)
  const spiked = Float32Array.from(heights); spiked[17] = 5000
  expect(zoneTop({ heights: spiked, layout: { summitHeight: 300 } })).toBeCloseTo(top, 0)
  // Never below the layout's own summit.
  expect(zoneTop({ heights: new Float32Array(16), layout: { summitHeight: 300 } })).toBe(300)
})

it('runs the zones in order from valley to snow, grows only krummholz past the tree limit and nothing above it', () => {
  const order = ['valley', 'montane', 'subalpine', 'treeLimit', 'rock', 'snow']
  let last = 0
  for (let e = 0; e <= 1.2; e += 0.01) {
    const zone = zoneOf(e).zone, index = order.indexOf(zone)
    expect(index).toBeGreaterThanOrEqual(last)
    last = index
    if (e >= ZONE_BANDS.krummholz) {
      expect(zoneTreeDensity(zoneOf(e), 1)).toBe(0)
      expect(sierraZoneTree({ point: zoneOf(e), shelter: 1, slope: 0 }, 0.5, 1)).toBeNull()
    } else if (zone === 'treeLimit') {
      // At the tree limit only krummholz: upright trees there are the wrong picture (owner direction, #762).
      for (const pick of [0, 0.5, 0.99]) expect(sierraZoneTree({ point: zoneOf(e), shelter: 1, slope: 0 }, pick, 1)?.kind).toBe('krum')
    } else if (zone === 'rock' || zone === 'snow') {
      // Sparse, sheltered mats only: never denser than the band below the limit.
      expect(zoneTreeDensity(zoneOf(e), 1)).toBeLessThanOrEqual(zoneTreeDensity(zoneOf(ZONE_BANDS.treeLimit - 0.001), 1))
      for (const pick of [0, 0.5, 0.99]) expect(sierraZoneTree({ point: zoneOf(e), shelter: 1, slope: 0 }, pick, 1)?.kind).toBe('krum')
    }
  }
  expect(last).toBe(order.length - 1)
  // A shaded north face reads higher; a sheltered hollow lower.
  expect(treeElevation(200, 500, 1, 0, 0)).toBeGreaterThan(treeElevation(200, 500, 0, 0, 0))
  expect(treeElevation(200, 500, 0, 1, 0)).toBeLessThan(treeElevation(200, 500, 0, 0, 0))
  expect(ZONE_BANDS.treeLimit).toBeLessThan(ZONE_BANDS.snow)
  expect(ZONE_BANDS.snow).toBeLessThan(ZONE_BANDS.krummholz)
})

// A whole-array toEqual is never used on terrain here: on a mismatch vitest diffs a million samples and appears to hang.
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

it('plants the same zoned forest on every client, and no zoned tree above the tree ceiling', () => {
  // Revision 1 may change the ground itself (the seeded basin frame, #762), so the invariant is determinism: every
  // client generating the same world gets the same ground and the same trees, because trees are collision.
  const base = { ...currentTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 4, treeCover: 0.7 }
  const zoned = generateTerrain(373048, { ...base, alpineRevision: 1 })
  const again = generateTerrain(373048, { ...base, alpineRevision: 1 })
  expect(same(again.heights, zoned.heights)).toBe(true)
  expect(same(again.trees, zoned.trees)).toBe(true)
  expect(zoned.trees.length).toBeGreaterThan(0)
  const ceiling = sierraZoneTreeCeiling(zoneTop(zoned))
  let above = 0
  for (let i = 0; i < zoned.trees.length; i += TREE_STRIDE) if (zoned.trees[i + 1] > ceiling) above++
  expect(above).toBe(0)
})
