/**
 * Stream banks (#816). The step that builds them runs after everything is placed, so the bugs it could bring are a base
 * left standing in the air, a road with a dam across it, a stream that hangs further out than it did without it, and one
 * that runs dry where it was lowered and its bed was not.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { shapedGround } from '../../src/world/architecture/baseFootprint'
import { applyPlanet } from '../../src/world/planets'
import { defaultPasses, generateTerrain, SPAWN_FLAT_RADIUS, type TerrainData } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings } from '../../src/world/terrain/settings'
import { drapedRivers } from '../../src/world/water/falls'

afterAll(() => { applyPlanet('volcanic', 1) })

/** Metres of stream whose drawn water stands over a metre above the best bank within its width, on either side. */
function hanging(data: TerrainData, ground: HeightSampler): number[] {
  const sea = data.settings.dry ? -Infinity : 0
  return drapedRivers(data.lava, ground, sea, !!data.settings.riverSeating).map((line, k) => {
    const river = data.lava.rivers[k], half = river.width / 2
    let metres = 0
    for (let i = 1; i + 1 < line.length; i++) {
      const a = line[i - 1], p = line[i], b = line[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z)
      if (l < 0.1 || (a.y - b.y) / l > 0.7) continue
      const nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l
      const held = (side: number) => { for (let d = 1; d <= half + 2; d += 0.5) if (ground.heightAt(p.x + nx * d * side, p.z + nz * d * side) > p.y - 1) return true; return false }
      if (!held(-1) || !held(1)) metres += l / 2
    }
    return metres
  })
}

/** The points of a stream that had water over the ground and stand dry since the banks were built. */
function runDry(bare: TerrainData, data: TerrainData): string[] {
  const was = new HeightSampler(bare), now = new HeightSampler(data)
  return data.lava.rivers.flatMap((river, k) => river.points.flatMap((p, i) => {
    const old = bare.lava.rivers[k].points[i]
    return was.heightAt(old.x, old.z) < old.y && now.heightAt(p.x, p.z) >= p.y ? [`stream ${k} point ${i}`] : []
  }))
}

describe('stream banks (#816)', () => {
  // The worst world for hanging streams, and one with bases, vents and roads close to them.
  for (const [planet, seed] of [['alpine', 1], ['obsidian', 685348]] as const) it(`holds ${planet}'s streams and moves nothing that stands`, () => {
    applyPlanet(planet, seed, { fresh: true, resetWorld: true })
    const passes = defaultPasses(), settings = currentTerrainSettings()
    const bare = generateTerrain(seed, settings, { passes: passes.filter(p => p.name !== 'streamBanks') }), data = generateTerrain(seed, settings, { passes })
    const was = new HeightSampler(bare), now = new HeightSampler(data), moved: string[] = []
    const still = (what: string, x: number, z: number, r: number): void => {
      for (let dx = -r; dx <= r; dx += 2) for (let dz = -r; dz <= r; dz += 2) if (dx * dx + dz * dz <= r * r && Math.abs(was.heightAt(x + dx, z + dz) - now.heightAt(x + dx, z + dz)) > 0.001) { moved.push(what); return }
    }
    data.layout.spawns.forEach((p, i) => still(`pad ${i}`, p.x, p.z, SPAWN_FLAT_RADIUS))
    for (const base of data.spaceBases ?? []) for (const d of shapedGround(base)) still('base', d.x, d.z, d.r)
    for (const p of data.architectures ?? []) still(p.kind, p.x, p.z, p.radius * p.scale)
    for (const p of data.arches ?? []) still('arch', p.x, p.z, p.halfSpan + p.pierRadius)
    for (const p of data.vents) still('vent', p.x, p.z, Math.max(2, p.size))
    for (const road of data.roads) for (const p of road.points) still('road', p.x, p.z, ROAD_FLAT_HALF)
    expect(moved).toEqual([])
    const before = hanging(bare, was), after = hanging(data, now), sum = (list: number[]) => list.reduce((a, b) => a + b, 0)
    expect(sum(before)).toBeGreaterThan(0)
    expect(sum(after)).toBeLessThan(sum(before))
    expect(runDry(bare, data)).toEqual([])
    for (const [k, river] of data.lava.rivers.entries()) for (let i = 1; i < river.points.length; i++) expect(river.points[i].y, `stream ${k} climbs at point ${i}`).toBeLessThanOrEqual(river.points[i - 1].y + 1e-6)
  })

  // Each of these ran dry somewhere while the step lowered a stream without asking whether its bed could follow.
  it.each([['alpine', 1], ['alpine', 349433], ['desert', 17], ['ice', 7], ['old fire', 4]] as const)('leaves water in every stream of %s %i', (planet, seed) => {
    if (planet !== 'old fire') applyPlanet(planet, seed, { fresh: true, resetWorld: true })
    const passes = defaultPasses(), settings = planet === 'old fire' ? defaultTerrainSettings() : currentTerrainSettings()
    expect(runDry(generateTerrain(seed, settings, { passes: passes.filter(p => p.name !== 'streamBanks') }), generateTerrain(seed, settings, { passes }))).toEqual([])
  })
})
