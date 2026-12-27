/**
 * No sky shows between the ground and the piece of hill a cave draws (#1383).
 *
 * The bug this catches: rows of single sky-coloured pixels up the hillside on both sides of a cave mouth, seen on public
 * Mire and Fire on 27 December 2026. On the border the cave's skin has the grid's corners alone, the clipmap has vertices
 * between them wherever it is drawn finer than the grid, and the planet's curve lifts those off the skin's straight edge.
 * A strip under the ground closes the slit. This holds it on all 34 worlds: along the whole border, never above the
 * ground (every place on it is looked at, since a sharp brow is where it could show), and deeper than any slit.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { curveRadius } from '../../src/world/curve'
import { curveParam } from '../../src/world/curveParam'
import { applyPlanet } from '../../src/world/planets'
import { nearWeldedRock } from '../../src/world/terrain/caves/cavernLayout'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { BORDER_STRIP_DEPTH, BORDER_STRIP_WIDTH, applyRealHoleOpenings, borderStrip, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const WORLDS: Record<string, readonly number[]> = {
  volcanic: [1, 7, 417], desert: [1, 7, 17], alpine: [856324, 349433, 894493, 1, 7, 28], archipelago: [751482, 1, 17], ice: [12, 7, 1],
  obsidian: [1], badlands: [1, 7], moon: [], swamp: [1, 7, 17], ares: [],
}
/** The spacings the clipmap is drawn at (terrain.clipmapSpacing and the rings outside it), up to the grid's own. */
const SPACINGS = [0.5, 1, 2, 4]

afterAll(() => { applyPlanet('volcanic', 1) })

describe('the ground and a cave\'s piece of hill leave no slit between them (#1383)', () => {
  for (const [id, seeds] of Object.entries(WORLDS)) for (const seed of [canonicalSeed(id), ...seeds]) {
    it(`${id} ${seed}`, () => {
      applyPlanet(id, seed, { fresh: true, resetWorld: true })
      const data = generateTerrain(seed, currentTerrainSettings()), state = applyRealHoleOpenings(data)
      if (!state) return
      const { cell, size, resolution: n } = data, half = size / 2, wrap = (p: number) => p < -half ? p + size : p > half ? p - size : p
      const reach = Math.min(BORDER_STRIP_WIDTH, cell / 2), R = curveRadius(size, Math.max(1, Number(curveParam.value)))

      // The furthest the curve lifts any vertex the clipmap can place between two corners.
      let lift = 0
      for (const step of SPACINGS) for (let u = step; u < cell; u += step) lift = Math.max(lift, u * (cell - u) / (2 * R))
      // A look that meets the ground at 1.5 degrees (a driver's eye, ground 120 m off) or more, past the skin's edge and
      // under a lifted vertex, ends on the strip.
      expect((lift + BORDER_STRIP_DEPTH) / reach, 'slope a look through the slit needs').toBeLessThan(Math.tan(1.5 * Math.PI / 180))
      // The strip's own vertices are lifted too, against ground drawn at the grid's 4 m: they stay under it.
      expect(reach * (cell - reach) / (2 * R), 'lift of the strip').toBeLessThan(BORDER_STRIP_DEPTH / 2)

      for (const [cave, skin] of state.skins) {
        const strip = borderStrip(data, skin), first = skin.positions.length / 3
        const at = (v: number) => v < first ? skin.positions.subarray(v * 3, v * 3 + 3) : strip.positions.subarray((v - first) * 3, (v - first) * 3 + 3)
        const grid = (v: number) => Math.round((at(v)[2] + half) / cell) * n + Math.round((at(v)[0] + half) / cell)
        const closed = new Set<number>()
        let above = -Infinity, below = -Infinity, facingDown = 0
        for (let i = 0; i < strip.indices.length; i += 3) {
          const tri = [strip.indices[i], strip.indices[i + 1], strip.indices[i + 2]], [p, q, r] = tri.map(at), own = tri.filter(v => v < first)
          if (own.length === 2) closed.add(Math.min(grid(own[0]), grid(own[1])) * n * n + Math.max(grid(own[0]), grid(own[1])))
          if ((q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]) <= 0) facingDown++
          for (let a = 0; a <= 4; a++) for (let b = 0; a + b <= 4; b++) {
            const [w0, w1, w2] = [a / 4, b / 4, (4 - a - b) / 4], x = p[0] * w0 + q[0] * w1 + r[0] * w2, y = p[1] * w0 + q[1] * w1 + r[1] * w2, z = p[2] * w0 + q[2] * w1 + r[2] * w2
            const over = y - terrainSurfaceAt(data, wrap(x), wrap(z))
            above = Math.max(above, over); below = Math.max(below, -over)
          }
        }
        const border = new Set<number>()
        for (let e = 0; e < skin.loopEdges.length; e += 2) {
          const a = skin.loopEdges[e], b = skin.loopEdges[e + 1]
          border.add(Math.min(a, b) * n * n + Math.max(a, b))
          // The clipmap's smoothing (clipmapField.ts) would lift the in-between vertices by up to 1.5 m on steep ground.
          expect(nearWeldedRock(data, a % n * cell - half, Math.floor(a / n) * cell - half), `cave ${cave}: smoothing reaches its border`).toBe(true)
        }
        expect(closed, `cave ${cave}: border edges with a strip`).toEqual(border)
        expect(above, `cave ${cave}: strip over the ground`).toBeLessThan(1e-3)
        expect(below, `cave ${cave}: strip under the ground`).toBeLessThan(BORDER_STRIP_DEPTH + 1e-3)
        expect(facingDown, `cave ${cave}: strip triangles seen only from below`).toBe(0)
      }
    }, 30_000)
  }

  it('is in the mesh that is drawn, at both details, and not in the one that is driven on', () => {
    const seed = canonicalSeed('swamp')
    applyPlanet('swamp', seed, { fresh: true, resetWorld: true })
    const data = generateTerrain(seed, currentTerrainSettings()), state = applyRealHoleOpenings(data)!
    const [index, skin] = [...state.skins][0], first = skin.positions.length / 3, strip = borderStrip(data, skin), triangles = strip.indices.length
    expect(triangles).toBeGreaterThan(0)
    for (const voxel of [1, 2]) {
      const { ground, rock, collider } = buildCavernVolume(data, data.caverns![index], voxel)
      expect(ground.indices.subarray(skin.indices.length, skin.indices.length + triangles)).toEqual(strip.indices)
      for (let k = 0; k < strip.positions.length; k += 3) expect(ground.positions[first * 3 + k + 1]).toBe(strip.positions[k + 1])
      expect(collider.vertices).toEqual(rock.positions)
    }
  }, 30_000)
})
