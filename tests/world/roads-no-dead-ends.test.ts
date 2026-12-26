import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { applyPlanet } from '../../src/world/planets'
import { ALPINE_VALLEY_SEED, ALPINE_VALLEY_START, alpineValleyActive } from '../../src/world/terrain/alpineValley'
import { RAMP_LANDING_LIMIT } from '../../src/world/terrain/architectureLayout'
import { SPAWN_FLAT_RADIUS, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import type { Road } from '../../src/world/terrain/roads'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

interface DeadEndFinding {
  roadIdx: number
  kind: Road['kind']
  which: 'start' | 'end'
  x: number
  y: number
  z: number
  nearestRoadDist: number
  boxCanyon: boolean
}

function isLaunchLandingStart(data: TerrainData, road: Road, which: 'start' | 'end'): boolean {
  if (road.kind !== 'ramp' || which !== 'start' || road.points.length < 2) return false
  const p = road.points[0]
  for (const arch of data.architectures ?? []) {
    if (arch.kind !== 'launch-ramp') continue
    const dx = p.x - arch.x
    const dz = p.z - arch.z
    const along = dx * arch.dirX + dz * arch.dirZ
    const side = Math.abs(dx * arch.dirZ - dz * arch.dirX)
    if (along >= 12 && along <= RAMP_LANDING_LIMIT + 1 && side <= 2.5) return true
  }
  return false
}

function isValidDestination(data: TerrainData, road: Road, which: 'start' | 'end'): boolean {
  const p = which === 'start' ? road.points[0] : road.points[road.points.length - 1]
  // Active spawn pad
  if (data.layout.spawns.some(sp => Math.hypot(p.x - sp.x, p.z - sp.z) <= SPAWN_FLAT_RADIUS + 4)) return true
  // Surveyed Alpine arrival pad when active
  if (alpineValleyActive(data) && Math.hypot(p.x - ALPINE_VALLEY_START.x, p.z - ALPINE_VALLEY_START.z) <= road.width + 4) return true
  // Monument plaza
  if (data.monument && Math.hypot(p.x - data.monument.x, p.z - data.monument.z) <= data.monument.radius + 10) return true
  // Space base arrival court
  if (data.spaceBases?.some(sb => Math.hypot(p.x - sb.x, p.z - sb.z) <= Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + 10)) return true
  // Deliberate ramp / overlook deck (with clear open flight/overlook space)
  if (data.architectures?.some(a => Math.hypot(p.x - a.x, p.z - a.z) <= a.radius + 16)) return true
  // Launch-ramp ballistic landing strip entry
  if (isLaunchLandingStart(data, road, which)) return true
  return false
}

function isBoxCanyonAhead(sampler: HeightSampler, road: Road, which: 'start' | 'end'): boolean {
  const pts = road.points
  const p = which === 'start' ? pts[0] : pts[pts.length - 1]
  const prev = which === 'start' ? pts[Math.min(2, pts.length - 1)] : pts[Math.max(0, pts.length - 3)]
  const dx = p.x - prev.x, dz = p.z - prev.z
  const len = Math.hypot(dx, dz) || 1
  const ox = dx / len, oz = dz / len
  let walled = 0
  let maxRise = -Infinity
  for (const ang of [-0.75, 0, 0.75]) {
    const c = Math.cos(ang), s = Math.sin(ang)
    const rx = ox * c - oz * s, rz = ox * s + oz * c
    let dirRise = -Infinity
    for (const d of [16, 32, 56]) {
      const rise = sampler.heightAt(p.x + rx * d, p.z + rz * d) - p.y
      if (rise > dirRise) dirRise = rise
    }
    if (dirRise > maxRise) maxRise = dirRise
    if (dirRise > 10) walled++
  }
  return walled >= 2 && maxRise > 12
}

function findDeadEnds(data: TerrainData): DeadEndFinding[] {
  const sampler = new HeightSampler(data)
  const findings: DeadEndFinding[] = []
  for (let i = 0; i < data.roads.length; i++) {
    const road = data.roads[i]
    if (road.closed || road.points.length < 2) continue
    const joinTol = Math.max(road.width, 12)
    let connectedEnds = 0
    for (const which of ['start', 'end'] as const) {
      const p = which === 'start' ? road.points[0] : road.points[road.points.length - 1]
      let nearest = Infinity
      for (let oi = 0; oi < data.roads.length; oi++) {
        if (oi === i) continue
        const other = data.roads[oi]
        const d = distanceToPolyline(other.points, other.closed, p.x, p.z)
        if (d < nearest) nearest = d
      }
      const joinsRoad = nearest <= joinTol
      if (joinsRoad) connectedEnds++
      if (joinsRoad || isValidDestination(data, road, which)) continue
      findings.push({
        roadIdx: i,
        kind: road.kind,
        which,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        z: Math.round(p.z * 10) / 10,
        nearestRoadDist: Math.round(nearest * 10) / 10,
        boxCanyon: isBoxCanyonAhead(sampler, road, which),
      })
    }
    // No completely detached floating road segment disconnected from the road network on both ends.
    if (connectedEnds === 0) {
      const p = road.points[road.points.length - 1]
      findings.push({
        roadIdx: i,
        kind: road.kind,
        which: 'end',
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        z: Math.round(p.z * 10) / 10,
        nearestRoadDist: Infinity,
        boxCanyon: isBoxCanyonAhead(sampler, road, 'end'),
      })
    }
  }
  return findings
}

afterEach(() => {
  applyPlanet('volcanic', 1)
})

describe('zero dead-end roads across all biomes (#1325)', () => {
  it('eliminates box canyon and valley dead ends on Alpine Seed 105754 (Sierra rev 2, relief 4)', () => {
    applyPlanet('alpine', 105754, { fresh: true })
    params.set('terrain.alpineAscent', 1)
    params.set('terrain.alpineRevision', 2)
    params.set('terrain.alpineGeomorph', 1)
    params.set('terrain.alpineRiverBanks', 1)
    params.set('terrain.alpineRelief', 4)
    const data = generateTerrain(105754, currentTerrainSettings())
    expect(findDeadEnds(data), 'Alpine Seed 105754 dead ends').toEqual([])
    // The former box-canyon stub ending at (-238.9, 211.2) must no longer exist.
    const stubNearBoxCanyon = data.roads.some(
      r => !r.closed && [r.points[0], r.points[r.points.length - 1]].some(p => Math.hypot(p.x - -238.9, p.z - 211.2) < 30),
    )
    expect(stubNearBoxCanyon, 'box canyon dead-end stub removed').toBe(false)
  })

  it('has zero dead-end roads across all 10 world recipes and multiple seeds', () => {
    const seeds = [1, 7, 17, 42]
    for (const recipe of RECIPE_IDS) {
      for (const seed of seeds) {
        applyPlanet(recipe, seed, { fresh: recipe === 'alpine' })
        const data = sharedTerrain(seed, currentTerrainSettings())
        const dead = findDeadEnds(data)
        expect(dead, `${recipe} seed ${seed} dead ends`).toEqual([])
      }
    }
  }, 180000)

  it('has zero dead-end roads on non-massif classic worlds and the surveyed Alpine ascent valley', () => {
    for (const recipe of ['volcanic', 'alpine', 'badlands'] as const) {
      applyPlanet(recipe, 17)
      const data = generateTerrain(17, { ...currentTerrainSettings(), massifStyle: 0 })
      expect(findDeadEnds(data), `${recipe} massifStyle=0 dead ends`).toEqual([])
    }
    applyPlanet('alpine', ALPINE_VALLEY_SEED)
    params.set('terrain.alpineAscent', 1)
    params.set('terrain.alpineRelief', 0)
    const ascent = generateTerrain(ALPINE_VALLEY_SEED, currentTerrainSettings())
    expect(findDeadEnds(ascent), 'Alpine 373048 ascent dead ends').toEqual([])
  }, 120000)
})
