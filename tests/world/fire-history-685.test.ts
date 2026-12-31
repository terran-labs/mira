// #685 Fire's eruption history. What must stay true: the history never moves the ground; it exists
// only on Fire; ash is old fall thinning away from the volcano; glass sits only at selected vents;
// every basalt flow runs downhill from its vent on the real terrain; younger deposits cover older
// ones; the grid joins across the tile edge; and the same seed always gives the same history.
import { beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, passesForWorld, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { buildFireHistory, fireHistoryPass, type FireHistory } from '../../src/world/terrain/fireHistory'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { wrapDelta } from '../../src/world/terrain/landforms'

const SEED = 569795
let withHistory: TerrainData
let without: TerrainData
let history: FireHistory

beforeAll(() => {
  applyPlanet('volcanic', SEED, { source: 'preset' })
  const settings = currentTerrainSettings()
  without = generateTerrain(SEED, settings)
  // Fire inserts glass before the forest. Compare the same finished land
  // with and without history, including those changes to the heightfield.
  withHistory = generateTerrain(SEED, settings, { passes: [...passesForWorld({ settings }), fireHistoryPass] })
  history = withHistory.fireHistory!
}, 120000)

const at = (h: FireHistory, i: number, j: number, c: number) => h.texels[(j * h.n + i) * 4 + c] / 255

describe('Fire history', () => {
  it('exists on Fire and leaves the ground, lava and vents exactly as they were', () => {
    expect(history).toBeTruthy()
    // The game does not build it at generation: only on demand, while the trial is on.
    expect(without.fireHistory).toBeUndefined()
    const before = terrainChecksum(without)
    expect(buildFireHistory(without)!.texels).toEqual(history.texels)
    expect(terrainChecksum(without)).toBe(before)
    expect(terrainChecksum(withHistory)).toBe(terrainChecksum(without))
    expect(withHistory.volcanic).toEqual(without.volcanic)
    expect(withHistory.lava).toEqual(without.lava)
    expect(withHistory.vents).toEqual(without.vents)
  })

  it('is absent on every other world', () => {
    applyPlanet('desert', 7, { source: 'preset' })
    const settings = currentTerrainSettings()
    const data = generateTerrain(7, settings, { passes: [] })
    expect(buildFireHistory(data)).toBeNull()
    applyPlanet('volcanic', SEED, { source: 'preset' })
  })

  it('lays ash thickest near the volcano and thinner far away', () => {
    const v = withHistory.layout.volcano, half = history.size / 2
    let near = 0, nNear = 0, far = 0, nFar = 0
    for (let j = 0; j < history.n; j++) for (let i = 0; i < history.n; i++) {
      const x = -half + (i + 0.5) * history.cell, z = -half + (j + 0.5) * history.cell
      const d = Math.hypot(wrapDelta(x, v.x, history.size), wrapDelta(z, v.z, history.size))
      const total = at(history, i, j, 0) + at(history, i, j, 2) + at(history, i, j, 1)
      if (total === 0) continue
      if (d < v.radius) { near += at(history, i, j, 0) + at(history, i, j, 2); nNear++ }
      else if (d > history.size * 0.4) { far += at(history, i, j, 0); nFar++ }
    }
    expect(nNear).toBeGreaterThan(0)
    expect(near / nNear).toBeGreaterThan(far / Math.max(1, nFar))
  })

  it('keeps glass at the selected vents only', () => {
    const vents = history.sources.filter(s => s.kind === 'vent')
    expect(vents.length).toBeGreaterThan(0)
    const half = history.size / 2
    for (let j = 0; j < history.n; j++) for (let i = 0; i < history.n; i++) {
      if (at(history, i, j, 1) < 0.2) continue
      const x = -half + (i + 0.5) * history.cell, z = -half + (j + 0.5) * history.cell
      const nearest = Math.min(...vents.map(s => Math.hypot(wrapDelta(x, s.x, history.size), wrapDelta(z, s.z, history.size))))
      expect(nearest).toBeLessThan(14 + 4 * 8 + 1.8 * (14 + 4 * 8))
    }
  })

  it('runs every basalt flow downhill from its vent over the real ground', () => {
    const sampler = new HeightSampler(withHistory)
    for (const s of history.sources.filter(src => src.kind === 'vent')) {
      const p = s.path!
      expect(p.length).toBeGreaterThanOrEqual(3)
      for (let k = 3; k < p.length; k += 3) {
        expect(p[k + 1]).toBeLessThan(p[k - 2])
        expect(Math.abs(sampler.heightAt(p[k], p[k + 2]) - p[k + 1])).toBeLessThan(1e-3)
      }
      // The trace starts at the vent's texel (startY, which may sit above or below the vent's own
      // ground y) and its end is the last sample, reported as it is.
      expect(s.startY).toBe(p[1])
      expect(s.endY).toBe(p[p.length - 2])
      if (p.length > 3) expect(s.endY).toBeLessThan(s.startY!)
      // Each downhill sample lands on a different texel. An overlapping
      // older deposit must not make any part of this flow disappear.
      expect(s.texels).toBeGreaterThanOrEqual(p.length / 3)
    }
  })

  it('shows glass round a river-head flame vent, off the live channel', () => {
    // On Fire, ventsPass puts a flame vent at the head of each lava river without a cave (lava.ts).
    // One not standing in the summit lake or a pool is eligible; selected, its glass apron must
    // survive beside the channel, while texels inside the live channel stay masked.
    const { lake, pools, rivers } = withHistory.lava
    const size = history.size, half = size / 2
    const inStanding = (x: number, z: number) =>
      (!!lake && Math.hypot(wrapDelta(x, lake.x, size), wrapDelta(z, lake.z, size)) <= lake.radius)
      || pools.some(p => Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) <= p.radius)
    const openRiver = rivers.find(r => r.points.length > 1 && !inStanding(r.points[0].x, r.points[0].z))
    expect(openRiver, 'a lava river whose head lies outside standing lake/pools').toBeDefined()
    const headPt = openRiver!.points[0]
    const headVent = { x: headPt.x, y: headPt.y, z: headPt.z, kind: 'flame' as const, size: 6 }
    const headHistory = buildFireHistory({ ...withHistory, vents: [headVent] })!
    expect(headHistory.sources.some(s => s.kind === 'vent' && s.index === 0), 'river-head flame vent is selected').toBe(true)
    // Distance from a point to the nearest river centreline, wrapped.
    const toChannel = (x: number, z: number) => {
      let best = Infinity
      for (const r of rivers) for (let k = 0; k + 1 < r.points.length; k++) {
        const a = r.points[k], b = r.points[k + 1]
        const ax = wrapDelta(x, a.x, size), az = wrapDelta(z, a.z, size)
        const bx = wrapDelta(b.x, a.x, size), bz = wrapDelta(b.z, a.z, size)
        const t = Math.max(0, Math.min(1, (ax * bx + az * bz) / Math.max(1e-9, bx * bx + bz * bz)))
        best = Math.min(best, Math.hypot(ax - bx * t, az - bz * t) - r.width * 0.5)
      }
      return best
    }
    const reach = (14 + 4 * headVent.size) * 1.8
    let exposed = 0
    for (let j = 0; j < headHistory.n; j++) for (let i = 0; i < headHistory.n; i++) {
      const x = -half + (i + 0.5) * headHistory.cell, z = -half + (j + 0.5) * headHistory.cell
      if (Math.hypot(wrapDelta(x, headVent.x, size), wrapDelta(z, headVent.z, size)) > reach) continue
      const g = at(headHistory, i, j, 1)
      const dc = toChannel(x, z)
      if (dc <= 0) expect(g, 'live river channel masks deposits').toBe(0)
      else if (g >= 0.2 && dc > headHistory.cell) exposed++
    }
    expect(exposed).toBeGreaterThan(0)
  })

  it('lets younger deposits cover older ones', () => {
    for (let k = 0; k < history.n * history.n; k++) {
      const ash = history.texels[k * 4] / 255, glass = history.texels[k * 4 + 1] / 255, basalt = history.texels[k * 4 + 2] / 255
      expect(glass).toBeLessThanOrEqual(1 - basalt + 0.01)
      expect(ash).toBeLessThanOrEqual((1 - basalt) * (1 - glass) + 0.01)
    }
  })

  it('joins across the tile edge like the ground does', () => {
    // The step from the last column to the first is no larger than steps inside the grid.
    let edge = 0, inner = 0
    for (let j = 0; j < history.n; j++) {
      edge = Math.max(edge, Math.abs(at(history, history.n - 1, j, 0) - at(history, 0, j, 0)))
      for (let i = 1; i < history.n; i++) inner = Math.max(inner, Math.abs(at(history, i, j, 0) - at(history, i - 1, j, 0)))
    }
    expect(edge).toBeLessThanOrEqual(inner + 1e-9)
  })

  it('is the same for the same seed', () => {
    const again = buildFireHistory(withHistory)!
    expect(again.texels).toEqual(history.texels)
    expect(again.sources.map(s => [s.kind, s.index, s.texels])).toEqual(history.sources.map(s => [s.kind, s.index, s.texels]))
  })
})
