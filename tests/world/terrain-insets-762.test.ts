/**
 * Terrain insets (#762, stage S2): one registry for anything set into the terrain.
 *
 * Bugs these would catch:
 *  - the inset machinery writing to the world: a hole mask, an atlas pack or a registry query that
 *    changes a height, a road distance or the cavern collider would move every saved vehicle;
 *  - a hole where no inset draws the ground: a cell the clipmap sinks or the fallback drops must be
 *    drawn by its cavern's ground mesh, above the grid, at both levels of detail, or the player sees
 *    through the world;
 *  - a sunk vertex at the rim: a lattice point touching any cell the grid still draws must not move;
 *  - the registry disagreeing with the cave families it replaces (plan test, roof).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { CAVERN_REACH, planDistance, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume, cavernOwnSurface, cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { HOLE_FLAG, packClipmap } from '../../src/world/terrain/clipmapField'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import {
  MAX_SINK_LEVEL, insetHoleCells, insetRoofAt, insetSinkLevels, terrainInsets, underInsetRoof,
} from '../../src/world/terrain/terrainInsets'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

/** Two cave-bearing biomes (the worlds tests/world/mountain-tunnels-662.test.ts surveys). */
const WORLDS = [['volcanic', 6], ['desert', 1]] as const

function world(planet: string, seed: number): TerrainData {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  return sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
}

function copies(data: TerrainData) {
  return { heights: data.heights.slice(), roadDist: data.roadDist.slice(), volcanic: data.volcanic.slice() }
}

describe('terrain insets (#762)', () => {
  it('reads the world and never writes it: heights, roads and the cavern collider are unchanged', () => {
    for (const [planet, seed] of WORLDS) {
      const data = world(planet, seed)
      const caverns = data.caverns ?? []
      expect(caverns.length, `${planet} ${seed} has caverns`).toBeGreaterThan(0)
      const before = copies(data)
      const collidersBefore = caverns.map(c => buildCavernVolume(data, c, 2).collider)

      const plain = packClipmap(data, false, false)
      const holed = packClipmap(data, false, true)
      insetHoleCells(data)
      insetSinkLevels(data)
      underInsetRoof(data, caverns[0].centreX, caverns[0].centreZ, 2)
      insetRoofAt(data, caverns[0].centreX, caverns[0].centreZ)
      structuralOccupancy(data).overlaps(caverns[0].centreX, caverns[0].centreZ, 1)

      const after = copies(data)
      expect(after.heights.every((h, i) => Object.is(h, before.heights[i])), `${planet} ${seed} heights`).toBe(true)
      expect(after.roadDist.every((h, i) => Object.is(h, before.roadDist[i])), `${planet} ${seed} roads`).toBe(true)
      expect(after.volcanic.every((h, i) => Object.is(h, before.volcanic[i])), `${planet} ${seed} volcanic`).toBe(true)
      caverns.forEach((c, k) => {
        const col = buildCavernVolume(data, c, 2).collider
        expect(col.vertices).toEqual(collidersBefore[k].vertices)
        expect(col.indices).toEqual(collidersBefore[k].indices)
      })
      // The atlas differs only in the sink bits: every height, mask, road and normal is the same.
      let sunk = 0
      for (let i = 0; i < plain.length; i++) {
        if (i % 4 !== 3) { expect(holed[i]).toBe(plain[i]); continue }
        const extra = holed[i] - plain[i]
        expect(extra % HOLE_FLAG).toBe(0)
        expect(extra / HOLE_FLAG).toBeLessThanOrEqual(MAX_SINK_LEVEL)
        if (extra > 0) sunk++
      }
      expect(sunk, `${planet} ${seed} hides some grid under its caverns`).toBeGreaterThan(0)
    }
  })

  it('hides only cells its cavern draws above the grid, at both levels of detail', () => {
    for (const [planet, seed] of WORLDS) {
      const data = world(planet, seed)
      const n = data.resolution, half = data.size / 2
      for (const c of data.caverns ?? []) {
        const own = cavernOwnSurface(data, c)
        for (const voxel of [1, 2]) {
          const ground = buildCavernVolume(data, c, voxel).ground
          // Grid vertices of the cavern's ground, keyed by their whole-grid index.
          const drawn = new Map<number, number>()
          for (let v = 0; v < ground.positions.length / 3; v++) {
            const gx = (ground.positions[3 * v] + c.centreX + half) / data.cell
            const gz = (ground.positions[3 * v + 2] + c.centreZ + half) / data.cell
            if (Math.abs(gx - Math.round(gx)) > 1e-3 || Math.abs(gz - Math.round(gz)) > 1e-3) continue
            const key = Math.round(gz) * n + Math.round(gx)
            drawn.set(key, Math.max(drawn.get(key) ?? -Infinity, ground.positions[3 * v + 1]))
          }
          for (let iz = 0; iz < own.cellsZ; iz++) {
            for (let ix = 0; ix < own.cellsX; ix++) {
              if (!own.cells[iz * own.cellsX + ix]) continue
              for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
                const key = (own.iz0 + iz + dz) * n + own.ix0 + ix + dx
                const y = drawn.get(key)
                expect(y, `${planet} ${seed} voxel ${voxel}: hole cell corner drawn by its cavern`).toBeDefined()
                expect(y!).toBeGreaterThan(data.heights[key] + 0.2)
              }
            }
          }
        }
      }
    }
  })

  it('never moves a lattice point that touches a cell the grid still draws', () => {
    for (const [planet, seed] of WORLDS) {
      const data = world(planet, seed)
      const holes = insetHoleCells(data)!
      const level = insetSinkLevels(data, holes)!
      const n = data.resolution - 1
      const wrap = (i: number) => ((i % n) + n) % n
      let raised = 0
      for (let pz = 0; pz < n; pz++) {
        for (let px = 0; px < n; px++) {
          const k = level[pz * n + px]
          if (k === 0) continue
          raised++
          // Every cell within k cells of the point is hidden.
          for (let dz = -k; dz < k; dz++) for (let dx = -k; dx < k; dx++) {
            expect(holes[wrap(pz + dz) * n + wrap(px + dx)]).toBe(1)
          }
        }
      }
      expect(raised).toBeGreaterThan(0)
    }
  })

  it('agrees with the cave families it replaces: plan test and roof', () => {
    for (const [planet, seed] of WORLDS) {
      const data = world(planet, seed)
      const insets = terrainInsets(data)
      expect(insets.filter(i => i.family === 'cavern').length).toBe(data.caverns?.length ?? 0)
      expect(insets.filter(i => i.family === 'spring-cave').length).toBe(data.caves?.length ?? 0)
      const local = { s: 0, t: 0 }
      for (const c of data.caverns ?? []) {
        for (let k = 0; k < 400; k++) {
          const a = (k * 2.399) % (2 * Math.PI), r = (k / 400) * (c.clearRadius + CAVERN_REACH)
          const x = c.centreX + Math.cos(a) * r, z = c.centreZ + Math.sin(a) * r
          const inset = insets.some(i => i.near(data, x, z, 6))
          expect(inset).toBe(nearCavern(data, x, z, 6) || insets.some(i => i.family === 'spring-cave' && i.near(data, x, z, 6)))
          toLocal(c, x, z, local)
          if (planDistance(c, local.s, local.t) < CAVERN_REACH) {
            expect(insetRoofAt(data, x, z)).toBeGreaterThanOrEqual(cavernRoofAt(data, c, x, z))
          }
          // Under the hill, inside the tunnel: nothing grows there.
          if (planDistance(c, local.s, local.t) < 0 && local.s > c.portal && (c.exitPortal === undefined || local.s < c.exitPortal)) {
            expect(underInsetRoof(data, x, z)).toBe(true)
          }
        }
      }
    }
  })
})
