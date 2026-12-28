/**
 * A stroke beside a cave (#542).
 *
 * The bug this catches: opening a cave put the square of ground round it back as it was, so every hill, hollow and pond a
 * player made within 130 m of one was gone, and one across the edge of that square ended in a wall.
 */
import { describe, expect, it } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { cavesAlone } from '../../src/world/terrain/caves/cavernStands'
import { applyRealHoleOpenings, isRealHoleEligible } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sameValue } from '../../src/world/terrain/groundTiles'
import { sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** How far a player's work moved each sample. */
const moved = ({ heights, made }: TerrainData) => heights.map((h, i) => h - made!.heights[i])

describe.each(PLANETS.map(p => p.id))('on %s', id => {
  it('stands once the caves are open as it was laid, in the open and across the edge of the hill a cave remembers', () => {
    applyPlanet(id, 11, { nameSeed: 1, resetWorld: true, fresh: true })
    snapSeaLevel()
    const settings = currentTerrainSettings(), plain = generateTerrain(11, settings), { cell, size } = plain
    const stamps: SculptStamp[] = []
    for (const c of plain.caverns ?? []) {
      if (!isRealHoleEligible(c)) continue
      const { ix0, iz0, nx, nz } = c.ground, west = ix0 * cell - size / 2, south = iz0 * cell - size / 2
      // Where the ground is no longer the cave's own, and on the very edge of the square.
      for (const [x, z] of [[c.centreX + c.clearRadius + 34, c.centreZ], [west, c.centreZ + 9], [west + (nx - 1) * cell, south + (nz - 1) * cell]]) {
        stamps.push({ t: stamps.length % 2 ? SCULPT.carve : SCULPT.raise, x: wrapCoord(x, size), z: wrapCoord(z, size), r: 18, a: 6 })
      }
    }
    if (!stamps.length) return
    const data = generateTerrain(11, settings, { sculpt: stamps, made: true }), laid = moved(data)
    expect(laid.filter(by => Math.abs(by) > 2).length, 'the strokes moved the ground').toBeGreaterThan(20)
    for (const world of [data, data.made!]) { sealSeam(world); applyRealHoleOpenings(world) }
    const kept = moved(data)
    let worst = 0
    for (let i = 0; i < laid.length; i++) worst = Math.max(worst, Math.abs(kept[i] - laid[i]))
    expect(worst, 'metres of a stroke lost to an open cave').toBeLessThan(0.01)
    // What asks only whether the caves are the same ones keeps what it has: the lakes, and the darkness inside.
    expect(sameValue(cavesAlone(data.made!), cavesAlone(data), true), 'the caves are the ones they were').toBe(true)
  }, 60_000)
})
