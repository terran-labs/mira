/**
 * Redwood groves on a fresh Alpine world (#1044). What must stay true for a player: the groves are
 * there, with ferns on their floor; nothing that grows or lies in a grove is on a road or a pad; and
 * no fern stands inside a trunk. How many of each is tuning and is reported by
 * tools/forest-kinds-map.ts, not held here.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { LOG_HEADINGS, REDWOOD_FLARE_RADIUS, REDWOOD_LOG, REDWOOD_YOUNG_FOOT_RADIUS, logHeading } from '../../src/world/terrain/forestKinds'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { FERN_STRIDE, GROVE_FERN, groveFernSites } from '../../src/world/terrain/groveFernSites'
import { PAD_VEGETATION_CLEAR } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

const SEED = 894493
let made: { data: TerrainData; ferns: Float32Array } | undefined
function world() {
  if (!made) {
    applyPlanet('alpine', SEED, { nameSeed: 0, fresh: true })
    snapSeaLevel()
    const data = generateTerrain(SEED, currentTerrainSettings())
    made = { data, ferns: groveFernSites(data, new HeightSampler(data)) }
  }
  return made
}

/** Metres from (x, z) to the nearest road's painted edge, measured to the true centre lines. */
function roadEdge(data: TerrainData, x: number, z: number): number {
  let best = Infinity
  for (const road of data.roads) {
    const pts = road.points, count = road.closed ? pts.length : pts.length - 1
    for (let i = 0; i < count; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length]
      const ax = wrapDelta(x, a.x, data.size), az = wrapDelta(z, a.z, data.size)
      const dx = wrapDelta(a.x, b.x, data.size), dz = wrapDelta(a.z, b.z, data.size)
      const len2 = dx * dx + dz * dz
      const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + az * dz) / len2)) : 0
      best = Math.min(best, Math.hypot(ax + dx * t, az + dz * t) - road.width * 0.5)
    }
  }
  return best
}

describe('Redwood groves (#1044)', () => {
  it('stand on a fresh Alpine world with ferns on their floor and a fallen log', () => {
    const { data, ferns } = world()
    const count = (species: number) => { let n = 0; for (let i = 4; i < data.trees.length; i += TREE_STRIDE) if (data.trees[i] === species) n++; return n }
    expect(count(SPECIES.redwood)).toBeGreaterThan(0)
    expect(count(SPECIES.redwoodLog)).toBeGreaterThan(0)
    expect(ferns.length / FERN_STRIDE).toBeGreaterThan(0)
    for (const value of ferns) expect(Number.isFinite(value)).toBe(true)
  })

  it('keeps every fern off the roads and pads and out of the trunks', () => {
    const { data, ferns } = world()
    const t = data.trees
    for (let f = 0; f < ferns.length; f += FERN_STRIDE) {
      const x = ferns[f], z = ferns[f + 2]
      expect(roadEdge(data, x, z), `fern at ${x.toFixed(1)}, ${z.toFixed(1)} and the road`).toBeGreaterThan(GROVE_FERN.tyreGap)
      for (const pad of data.layout.spawns) {
        expect(Math.hypot(wrapDelta(pad.x, x, data.size), wrapDelta(pad.z, z, data.size))).toBeGreaterThan(PAD_VEGETATION_CLEAR)
      }
      for (let i = 0; i < t.length; i += TREE_STRIDE) {
        const foot = t[i + 4] === SPECIES.redwood ? REDWOOD_FLARE_RADIUS : t[i + 4] === SPECIES.redwoodYoung ? REDWOOD_YOUNG_FOOT_RADIUS : 0
        if (!foot) continue
        const d = Math.hypot(wrapDelta(t[i], x, data.size), wrapDelta(t[i + 2], z, data.size))
        if (d < foot * t[i + 3]) expect.fail(`fern at ${x.toFixed(1)}, ${z.toFixed(1)} stands inside a trunk`)
      }
    }
  })

  it('lays no fallen log across a road', () => {
    const { data } = world()
    const t = data.trees
    for (let i = 0; i < t.length; i += TREE_STRIDE) {
      if (t[i + 4] !== SPECIES.redwoodLog) continue
      const heading = LOG_HEADINGS[logHeading(t[i], t[i + 2], data.seed)], s = t[i + 3]
      for (let k = 0; k <= 8; k++) {
        const along = (REDWOOD_LOG.rootAt + (REDWOOD_LOG.half - REDWOOD_LOG.rootAt) * k / 8) * s
        expect(roadEdge(data, t[i] + heading[0] * along, t[i + 2] + heading[1] * along)).toBeGreaterThan(REDWOOD_LOG.rootRadius * s)
      }
    }
  })
})
