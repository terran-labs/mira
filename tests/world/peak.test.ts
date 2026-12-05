/**
 * Issue 309: the sculpted volcano summit and its lava drainage (src/world/terrain/peak.ts),
 * behind `terrain.peakStyle` (shared/previewParams.ts): off in production, on in beta.
 *
 * The bugs these hold off:
 *  - the preview leaking into production: with the setting off a world must be the world it was;
 *  - the summit the owner called "spectacularly boring" coming back: a level table with a
 *    shallow saucer and no rim peaks;
 *  - lava on "four lava flows running in a near-perfect cross": flows spread evenly round the cone;
 *  - a rim peak, the crater or a couloir cut into a road, or a river crossing one.
 */
import { describe, expect, it } from 'vitest'
import { peakStyle } from '../../shared/previewParams'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { type TerrainData, defaultPasses, generateTerrain, rimRadius, terrainChecksum } from '../../src/world/terrain/generate'
import { ROAD_CLEARANCE } from '../../src/world/terrain/lava'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler } from '../../src/world/terrain/sampler'
import type { TerrainSettings } from '../../src/world/terrain/settings'

/** A recipe's settings as a beta room has them: the other terrain previews on, and the summit style asked for. */
function settings(id: string, style: number, beta = 1): TerrainSettings {
  return { ...settingsForRecipe(PLANETS.find((p) => p.id === id)!), macroShapes: beta, riverSeating: beta, peakStyle: style }
}

/** Everything a world is, as text: equal text is the same world. */
function fingerprint(d: TerrainData): string {
  return JSON.stringify([terrainChecksum(d), d.lava, d.vents, d.roads, d.caves, d.arches, d.architectures, d.monument, Array.from(d.trees.slice(0, 400))])
}

const STYLES = [1, 2, 3] as const
const built = new Map<string, TerrainData>()
function world(id: string, seed: number, style: number): TerrainData {
  const key = `${id}|${seed}|${style}`
  if (!built.has(key)) built.set(key, generateTerrain(seed, settings(id, style)))
  return built.get(key)!
}

describe('the preview setting', () => {
  it('is a world setting, off in production and on in beta', () => {
    expect(peakStyle.def).toMatchObject({ id: 'terrain.peakStyle', scope: 'world', default: 0, betaDefault: 1 })
    expect(settingsForRecipe(PLANETS[0]).peakStyle).toBe(0)
  })

  // Half resolution: both sides of each comparison are built the same way, and it is four times quicker.
  it.each([['volcanic', 0], ['volcanic', 1], ['obsidian', 0], ['obsidian', 1]] as const)(
    'off, %s is the world it was without the pass (other previews %i)', (id, beta) => {
      const off = generateTerrain(2, settings(id, 0, beta), { resolution: 257 })
      const { peakStyle: _unset, ...before } = settings(id, 0, beta)
      const without = generateTerrain(2, before as TerrainSettings, { resolution: 257, passes: defaultPasses().filter((p) => p.name !== 'peak') })
      expect(off.layout.peak).toBeNull()
      expect(fingerprint(off)).toBe(fingerprint(without))
    })

  it.each(['moon', 'alpine', 'desert'] as const)('on, %s has no live volcano and is untouched', (id) => {
    const on = generateTerrain(2, settings(id, 1), { resolution: 257 })
    expect(on.layout.peak).toBeNull()
    expect(fingerprint(on)).toBe(fingerprint(generateTerrain(2, settings(id, 0), { resolution: 257 })))
  })
})

describe.each([['obsidian', 1], ['volcanic', 1], ['obsidian', 2]] as const)('%s %i sculpted', (id, seed) => {
  it.each(STYLES)('style %i: a deep crater under a crown of rim peaks, all finite', (style) => {
    const d = world(id, seed, style)
    expect(d.heights.every(Number.isFinite)).toBe(true)
    const v = d.layout.volcano
    const bench = d.layout.summitHeight
    // A crater to look down into, not a saucer: the lake lies well below the rim road.
    expect(bench - d.lava.lake!.surface).toBeGreaterThan(20)
    // And a crown standing over the road, on more than one side of it.
    const ground = new HeightSampler(d)
    let sides = 0
    for (let a = 0; a < 8; a++) {
      let top = -Infinity
      for (let b = 0; b < 12; b++) {
        const angle = (a + b / 12) * Math.PI / 4
        for (let r = rimRadius(v); r < rimRadius(v) * 2.4; r += 4) top = Math.max(top, ground.heightAt(v.x + Math.cos(angle) * r, v.z + Math.sin(angle) * r))
      }
      if (top > bench + 15) sides++
    }
    expect(sides).toBeGreaterThanOrEqual(3)
  })

  it.each(STYLES)('style %i: roads lie on the ground they were given', (style) => {
    const d = world(id, seed, style)
    const ground = new HeightSampler(d)
    for (const road of d.roads) {
      // Levelling leaves centimetres on a bend; a peak, the crater or a couloir in the road would be metres.
      for (const p of road.points) expect(Math.abs(ground.heightAt(p.x, p.z) - p.y)).toBeLessThan(0.5)
    }
  })

  it.each(STYLES)('style %i: lava leaves on one side of the mountain, in beds that only fall, clear of roads', (style) => {
    const d = world(id, seed, style)
    const v = d.layout.volcano
    const rivers = d.lava.rivers
    expect(rivers.length).toBeGreaterThanOrEqual(2)
    if (d.layout.spillway) expect(rivers.filter((r) => r.overflow)).toHaveLength(1)
    const bearings: number[] = []
    for (const r of rivers) {
      for (let i = 0; i < r.points.length; i++) {
        const p = r.points[i]
        if (i > 0) expect(p.y).toBeLessThanOrEqual(r.points[i - 1].y + 1e-6)
        for (const road of d.roads) expect(distanceToPolyline(road.points, road.closed, p.x, p.z)).toBeGreaterThan(ROAD_CLEARANCE - 0.5)
        // The mountain itself, outside the crater: where spokes would show.
        const radius = Math.hypot(p.x - v.x, p.z - v.z)
        if (radius > rimRadius(v) && radius < v.radius) bearings.push(Math.atan2(p.z - v.z, p.x - v.x))
      }
    }
    // No cross, no star: at least 150 degrees of the cone, in one piece, carry no lava.
    bearings.sort((a, b) => a - b)
    let gap = bearings[0] + 2 * Math.PI - bearings[bearings.length - 1]
    for (let i = 1; i < bearings.length; i++) gap = Math.max(gap, bearings[i] - bearings[i - 1])
    expect(gap * 180 / Math.PI).toBeGreaterThan(150)
  })
})

it('the same seed and style build the same summit twice', () => {
  const again = generateTerrain(1, settings('obsidian', 1))
  expect(fingerprint(again)).toBe(fingerprint(world('obsidian', 1, 1)))
})
