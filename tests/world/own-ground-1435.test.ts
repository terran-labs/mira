import { isDeepStrictEqual } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import type { SliceStep } from '../../src/core/sliced'
import { canonicalNameSeed, canonicalSeed } from '../../src/core/publicWorlds'
import { applyPlanet } from '../../src/world/planets'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { ownGroundSteps } from '../../src/world/terrain/ownGround'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { sealSeam } from '../../src/world/terrain/sampler'
import { type TerrainSettings, currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainResult } from '../../src/world/terrain/terrainWorkerClient'

/**
 * A page whose terrain worker went quiet makes the ground itself, a piece a frame (#1435). What a
 * player would meet if this broke: a page frozen for ten seconds, or a hill in their world that
 * nobody else in the room has.
 */
afterEach(() => { vi.restoreAllMocks(); for (const p of params.all()) params.set(p.def.id, p.def.default) })

/** As the worker makes it (terrainWorker.ts): all at once. */
function whole(seed: number, settings: TerrainSettings): { data: TerrainData; seam: number } {
  const data = generateTerrain(seed, settings), seam = sealSeam(data)
  applyRealHoleOpenings(data)
  return { data, seam }
}
/** What is in the ground. How long each pass took is not. */
const ground = ({ data, seam }: { data: TerrainData; seam: number }) => ({ ...data, timings: null, seam })

/** Each job a piece in turn, to the end of all of them: the grounds, and how long every piece took. */
function inTurn(...jobs: Generator<SliceStep, TerrainResult>[]) {
  const made: TerrainResult[] = [], took: number[][] = jobs.map(() => [])
  for (let left = jobs.length; left > 0;) {
    jobs.forEach((job, i) => {
      if (made[i]) return
      const from = performance.now(), step = job.next()
      took[i].push(performance.now() - from)
      if (step.done) { made[i] = step.value; left-- }
    })
  }
  return { made, took }
}

describe('ground made by the page in pieces', () => {
  // One world for each way of making ground: the island, the ridges with their forest, the caldera, the sea, the ice, the dry worlds.
  for (const id of ['alpine', 'volcanic', 'archipelago', 'ice', 'ares', 'moon']) {
    it(`${id}: is the worker's ground to the last byte, and no piece is long`, () => {
      applyPlanet(id, canonicalSeed(id), { nameSeed: canonicalNameSeed(id), source: 'preset', fresh: id === 'alpine' })
      const seed = canonicalSeed(id), settings = currentTerrainSettings()
      // Another world of another size, made between the pieces of this one: the size of the world being measured is shared by everything that measures.
      const other = { ...settings, planetSize: 0.4 }
      const { made: [mine, theirs], took: [first] } = inTurn(ownGroundSteps(seed, settings), ownGroundSteps(seed + 1, other))
      expect(isDeepStrictEqual(ground(mine), ground(whole(seed, settings)))).toBe(true)
      expect(isDeepStrictEqual(ground(theirs), ground(whole(seed + 1, other)))).toBe(true)

      // The same pieces again. A busy machine can hold up any piece once, but not the same one twice.
      const { took: [second] } = inTurn(ownGroundSteps(seed, settings))
      expect(second).toHaveLength(first.length)
      const pieces = first.map((ms, i) => Math.min(ms, second[i])), all = pieces.reduce((a, b) => a + b, 0)
      const longest = Math.max(...pieces)
      // A share of the whole, so that it means the same on every machine. The whole is 10 s on the browser of #1435, slowed four times.
      expect(longest / all, `longest piece ${longest.toFixed(1)} ms of ${all.toFixed(0)}, number ${pieces.indexOf(longest)} of ${pieces.length}`).toBeLessThan(0.02)
    }, 120_000)
  }
})

describe('a later world whose worker does not answer', () => {
  /** A terrain with nothing but what a rebuild asks before it touches the old ground. */
  function terrain() {
    const old = { seed: 1 }, taken: TerrainResult[] = []
    const t = Object.assign(Object.create(ProceduralTerrain.prototype), {
      seed: canonicalSeed('moon'), data: old, prepared: new Map(), building: 7,
      prepare: () => Promise.resolve(),
      adoptWorkerGround(result: TerrainResult) { taken.push(result); throw new Error('taken') },
    }) as { data: unknown; building: number; rebuildSteps(token: number): Generator<SliceStep> }
    return { t, old, taken }
  }

  it('is made in pieces on the old ground, and is left when another is asked for', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyPlanet('moon', canonicalSeed('moon'), { source: 'preset' })
    const { t, old, taken } = terrain(), job = t.rebuildSteps(7)
    let pieces = 0
    expect(() => { while (!job.next().done) { pieces++; expect(t.data).toBe(old) } }).toThrow('taken')
    expect(pieces).toBeGreaterThan(50)
    expect(isDeepStrictEqual(ground(taken[0]), ground(whole(canonicalSeed('moon'), currentTerrainSettings())))).toBe(true)

    const dropped = terrain(), next = dropped.t.rebuildSteps(7)
    for (let i = 0; i < 20; i++) next.next()
    dropped.t.building = 8
    expect(next.next().done).toBe(true)
    expect(dropped.taken).toHaveLength(0)
  }, 60_000)
})
