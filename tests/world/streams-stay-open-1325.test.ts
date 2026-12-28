/**
 * No road buries a stream (#1325, #1383).
 *
 * The last road pass runs after the streams are laid. It takes out road ends that lead nowhere and puts the old hill
 * back in their cuttings, and it adds roads of its own with banks of their own. On v26.12.2701 to v26.12.2706 the first
 * stream of public Desert ended under 23 m of ground that way. The bug this catches is a stream that ran in the open
 * before that pass and is under ground after it.
 *
 * A road's fill can be a stream's bank as well: taken away, the water hangs in the air on that side. So a stream that
 * lay between two banks before that pass lies between two banks after it.
 *
 * It draws 34 worlds, about a second each. The streams it was written for were found one here and one there, and a
 * shorter list would have missed most of them.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { type TerrainData, defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const WORLDS: Record<string, readonly number[]> = {
  volcanic: [1, 7, 417], desert: [1, 2, 7, 17], alpine: [856324, 349433, 894493, 1, 7, 28, 42], archipelago: [751482, 1, 17], ice: [12, 7, 1],
  obsidian: [1], badlands: [1, 7, 17], moon: [], swamp: [1, 2, 7, 17], ares: [],
}

afterAll(() => { applyPlanet('volcanic', 1) })

interface Place { x: number; z: number; y: number; river: number; wide: number; sx: number; sz: number }

/**
 * The ground a player drives on. generateTerrain leaves a pit where a land cave runs under a hill, and the terrain worker
 * then puts the hill back over it. Without that step a stream that crosses above a cave seems to have lost its bank.
 */
const played = (d: TerrainData): HeightSampler => {
  const copy: TerrainData = { ...d, heights: d.heights.slice(), volcanic: d.volcanic.slice(), roadDist: d.roadDist.slice(), caverns: d.caverns?.map(c => ({ ...c })) }
  sealSeam(copy)
  applyRealHoleOpenings(copy)
  return new HeightSampler(copy)
}

/** Does the ground come up to the water on this side (-1 or 1), at most `reach` metres past the stream's own half width? */
const banked = (ground: HeightSampler, q: Place, side: number, reach: number) => {
  for (let d = 0; d <= q.wide + reach; d += 0.5) if (ground.heightAt(q.x + q.sx * side * d, q.z + q.sz * side * d) >= q.y - 0.05) return true
  return false
}

describe('no road of the last road pass buries a stream (#1325)', () => {
  for (const [id, seeds] of Object.entries(WORLDS)) for (const seed of [canonicalSeed(id), ...seeds]) {
    it(`${id} ${seed}`, () => {
      applyPlanet(id, seed, { fresh: true, resetWorld: true })
      const open: { x: number; z: number; y: number; river: number }[] = []
      const held: (Place & { side: number })[] = []
      const passes = defaultPasses().map(p => p.name !== 'connectRampRoads' ? p : { ...p, run(d: TerrainData) {
        const before = played(d)
        for (const [river, r] of d.lava.rivers.entries()) for (const q of [...r.points, ...(r.source ? [{ ...r.source, y: r.source.surface }] : [])]) {
          if (before.heightAt(q.x, q.z) < q.y) open.push({ x: q.x, z: q.z, y: q.y, river })
        }
        for (const [river, r] of d.lava.rivers.entries()) for (let i = 1; i + 1 < r.points.length; i++) {
          const q = r.points[i], dx = r.points[i + 1].x - r.points[i - 1].x, dz = r.points[i + 1].z - r.points[i - 1].z, l = Math.hypot(dx, dz) || 1
          const place = { x: q.x, z: q.z, y: q.y, river, wide: r.width * 0.5, sx: -dz / l, sz: dx / l }
          for (const side of [-1, 1]) if (banked(before, place, side, 2)) held.push({ ...place, side })
        }
        p.run(d)
      } })
      const terrain = generateTerrain(seed, currentTerrainSettings(), { passes })
      const ground = played(terrain)
      if (terrain.layout.massif === 3) {
        const rims = terrain.roads.filter(r => r.kind === 'rim')
        const volcs = terrain.roads.filter(r => r.kind === 'volcano')
        const outcome = rims.length === 0 ? 'trimmed'
          : rims.length >= 2 ? 'turning-loop'
          : Math.hypot(rims[0].points[rims[0].points.length - 1].x - rims[0].points[0].x, rims[0].points[rims[0].points.length - 1].z - rims[0].points[0].z) < 1
            ? 'route-2' : 'route-1'
        process.stdout.write(`summit ${id} ${seed}: ${outcome} (rims=${rims.length}, volcs=${volcs.length})\n`)
      }
      for (const q of open) {
        expect(ground.heightAt(q.x, q.z), `river ${q.river} is filled in at ${q.x.toFixed(0)}, ${q.z.toFixed(0)}`).toBeLessThanOrEqual(q.y)
      }
      for (const q of held) {
        expect(banked(ground, q, q.side, 5), `river ${q.river} lost its bank at ${q.x.toFixed(0)}, ${q.z.toFixed(0)}`).toBe(true)
      }
    }, 30_000)
  }
})
