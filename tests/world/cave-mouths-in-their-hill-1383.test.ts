/**
 * A cave mouth is an opening in its hill, never a shell standing in front of it (#1383).
 *
 * The bug this catches: a band of rock built round a cave's mouth to dress it. The land caves lost theirs in #705,
 * while the tide grottos, the caves under water and the magma chambers kept it, and on public Glacial a scalloped
 * hoop of ice stood alone on the frozen sea with the hill behind it. The owner's words for such mouths: "pre-stamped
 * igloos". So no rock a cave draws may stand above the hillside that was there before the cave was cut.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { floorAt, groundBefore, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { type SeaCavernPlacement } from '../../src/world/terrain/caves/seaCaveLayout'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** The mesh is drawn on a one metre grid, so on a sharp brow it may cut a corner by this much, metres. */
const GRID_ERROR = 0.4
/** Rock this close to the cave's own floor is the floor, which may lie over a dip in front of the mouth, metres. */
const FLOOR_BAND = 1

describe('cave mouths lie in their hill (#1383)', () => {
  afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))
  const seen = { grotto: 0, flooded: 0, magma: 0 }

  for (const id of ['alpine', 'ice', 'archipelago', 'swamp', 'volcanic']) {
    it(id, () => {
      const seed = canonicalSeed(id)
      applyPlanet(id, seed, { fresh: true, resetWorld: true })
      const data = generateTerrain(seed, currentTerrainSettings()), at = { s: 0, t: 0 }
      applyRealHoleOpenings(data)
      for (const [i, c] of (data.caverns ?? []).entries()) {
        // The land caves' mouths belong to the ground's own mesh; real-holes-705 holds those.
        if (c.realHole) continue
        const sea = c as SeaCavernPlacement
        if (sea.coastalGrotto) seen.grotto++
        else if (sea.submerged) seen.flooded++
        else if (c.magmaPool) seen.magma++
        const p = buildCavernVolume(data, c, 1).rock.positions
        let proud = 0, where = ''
        for (let v = 0; v < p.length; v += 3) {
          const x = c.centreX + p[v], y = p[v + 1], z = c.centreZ + p[v + 2]
          if (y < floorAt(c, toLocal(c, x, z, at).s) + FLOOR_BAND) continue
          const over = y - groundBefore(c, data.cell, data.size / 2, x, z)
          if (over > proud) { proud = over; where = `${at.s.toFixed(0)} m in, ${at.t.toFixed(0)} m across` }
        }
        expect(proud, `cave ${i} stands out of its hill, ${where}`).toBeLessThan(GRID_ERROR)
      }
    }, 60_000)
  }

  it('looked at every kind of cave that had the band', () => {
    expect(seen.grotto).toBeGreaterThan(0)
    expect(seen.flooded).toBeGreaterThan(0)
    expect(seen.magma).toBeGreaterThan(0)
  })
})
