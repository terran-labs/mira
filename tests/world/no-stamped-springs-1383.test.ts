/**
 * No stream starts in a cave of its own with one way in and nothing beyond (#1383, #1386).
 *
 * The owner, 26 December 2026: "Caves should either be spectacular or non-existent." and, of the shells over springs,
 * "I have told you something like a dozen times now that you should not be using pre-stamped igloos." Seven streams on
 * these worlds began in one and the same bore, 24 m deep, two of them on public worlds. The bug this catches is that
 * bore, or another like it, coming back to a stream's head. It draws all 34 worlds, about a second each, because the
 * seven were found one here and one there and a shorter list would have missed most of them.
 *
 * The same worlds hold a second fault: a stream filled in. The last road pass (#1325) takes out road ends that lead
 * nowhere and puts the old hill back in their cuttings. Public Desert's first stream began in such a cutting, and its
 * spring ended under 23 m of ground. No stream that ran in the open before that pass may be under ground after it.
 * A road's fill can be a stream's bank as well: taken away, the water hangs in the air on that side. So a stream that
 * lay between two banks before that pass lies between two banks after it.
 *
 * And a third: a pool that ends in the air. Where a spring found no room for a full hollow its stream began to fall inside
 * the pool's own rim. On Alpine 28 the pool then stood 19 m out over the stream, and on Tropic 751482 it lay 1.3 m above it.
 * A pool and its stream are one water: the stream holds the pool's level until it is past the rim, and all round the
 * rest of the rim there is ground.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { planDistance, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { type TerrainData, defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { drapedRivers, riverCrossing } from '../../src/world/water/falls'

const WORLDS: Record<string, readonly number[]> = {
  volcanic: [1, 7, 417], desert: [1, 7, 17], alpine: [856324, 349433, 894493, 1, 7, 28], archipelago: [751482, 1, 17], ice: [12, 7, 1],
  obsidian: [1], badlands: [1, 7], moon: [], swamp: [1, 7, 17], ares: [],
}

afterAll(() => { applyPlanet('volcanic', 1) })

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
interface Place { x: number; z: number; y: number; river: number; wide: number; sx: number; sz: number }

describe('streams start in open rock or in a real cave (#1383)', () => {
  for (const [id, seeds] of Object.entries(WORLDS)) for (const seed of [canonicalSeed(id), ...seeds]) {
    it(`${id} ${seed}`, () => {
      applyPlanet(id, seed, { fresh: true, resetWorld: true })
      const open: { x: number; z: number; y: number; river: number; i: number }[] = []
      const held: (Place & { side: number; i: number })[] = []
      const passes = defaultPasses().map(p => p.name !== 'connectRampRoads' ? p : { ...p, run(d: TerrainData) {
        const before = played(d)
        for (const [river, r] of d.lava.rivers.entries()) for (const [i, q] of [...r.points, ...(r.source ? [{ ...r.source, y: r.source.surface }] : [])].entries()) {
          if (before.heightAt(q.x, q.z) < q.y) open.push({ x: q.x, z: q.z, y: q.y, river, i })
        }
        for (const [river, r] of d.lava.rivers.entries()) for (let i = 1; i + 1 < r.points.length; i++) {
          const q = r.points[i], dx = r.points[i + 1].x - r.points[i - 1].x, dz = r.points[i + 1].z - r.points[i - 1].z, l = Math.hypot(dx, dz) || 1
          const place = { x: q.x, z: q.z, y: q.y, river, wide: r.width * 0.5, sx: -dz / l, sz: dx / l }
          for (const side of [-1, 1]) if (banked(before, place, side, 2)) held.push({ ...place, side, i })
        }
        p.run(d)
      } })
      const data = generateTerrain(seed, currentTerrainSettings(), { passes }), ground = played(data), at = { s: 0, t: 0 }
      // The stream banks step (#816) lowers a stream along with its hill: each place is asked at the level its water has now.
      const level = (q: { river: number; i: number; y: number }) => data.lava.rivers[q.river].points[q.i]?.y ?? q.y
      for (const q of open) {
        expect(ground.heightAt(q.x, q.z), `river ${q.river} is filled in at ${q.x.toFixed(0)}, ${q.z.toFixed(0)}`).toBeLessThanOrEqual(level(q))
      }
      for (const q of held) {
        expect(banked(ground, { ...q, y: level(q) }, q.side, 5), `river ${q.river} lost its bank at ${q.x.toFixed(0)}, ${q.z.toFixed(0)}`).toBe(true)
      }
      const lines = drapedRivers(data.lava, ground, data.settings.dry ? -Infinity : 0, true), crossing = riverCrossing(data.lava)
      for (const [i, r] of data.lava.rivers.entries()) {
        if (r.overflow || !r.source) continue
        for (const p of [r.source, ...r.points.slice(0, 4)]) for (const c of data.caverns ?? []) {
          if (c.through || c.branches?.length) continue
          toLocal(c, p.x, p.z, at)
          expect(planDistance(c, at.s, at.t), `river ${i} runs in a plain ${c.kind ?? 'cavern'} at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeGreaterThan(0)
        }
        const { x, z, radius, surface } = r.source
        expect(ground.heightAt(x, z), `river ${i}: the bed under its spring`).toBeLessThan(surface)
        // Below this the sea lies over the pool.
        if (surface <= 0.02 && !data.settings.dry) continue
        const past = lines[i].find(p => Math.hypot(p.x - x, p.z - z) > radius + 0.6)
        expect(past && surface - past.y, `river ${i}: the step from its pool to its stream`).toBeLessThan(0.05)
        for (let k = 0; k < 32; k++) {
          const px = x + Math.cos(k * Math.PI / 16) * (radius + 1), pz = z + Math.sin(k * Math.PI / 16) * (radius + 1)
          if (!crossing(px, pz)) expect(surface - ground.heightAt(px, pz), `river ${i}: its pool stands in the air at ${px.toFixed(0)}, ${pz.toFixed(0)}`).toBeLessThan(0.3)
        }
      }
    }, 30_000)
  }
})
