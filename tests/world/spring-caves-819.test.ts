/**
 * Each spring's own cave (#819), in real worlds. The bugs this would catch, each one a thing a
 * player would hit:
 *  - a hill shaped under a road, a spawn pad or another river, which leaves it in the air or buried;
 *  - an arch, a base or a landmark grading the ground a cave was cut from, which opens its roof;
 *  - two players in one world given different caves;
 *  - a pool nobody can drive to;
 *  - ground that drops a vehicle through the hill over a cave, or through the cave's floor;
 *  - a corner pressed into a cave's wall answered with the hill far above it, which throws the vehicle there;
 *  - a shelf in the pool that is neither drawn as rock nor known to the game, which wedged a truck;
 *  - a pool the phone's water draws as dry ground;
 *  - a cave in its hill's shadow lit by a sun it cannot see, paler within than its own brow;
 *  - the open face of a cliff beside a cave drawn black, as if it were under the cave's roof;
 *  - a lobby kept waiting while its small planet maps solve caves nobody can see on them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/core/quality'
import { MAP_RESOLUTION } from '../../src/world/planetMap'
import { applyPlanet } from '../../src/world/planets'
import { type TerrainData, SPAWN_BLEND_RADIUS, generateTerrain, passesForWorld } from '../../src/world/terrain/generate'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { buildAccessGrid } from '../../src/world/terrain/caves/skyAccess'
import { gridDistanceAt } from '../../src/world/terrain/caves/skyAccessParams'
import { HEAD_REACH } from '../../src/world/terrain/caves/springHead'
import { type SolvedCave, solvedPlanAt, solvedRockAt } from '../../src/world/terrain/caves/springSolve'
import { cavernSunShare } from '../../src/world/terrain/caves/sunReach'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { POOL_EDGE_LEAST } from '../../src/world/water/bed'
import { buildPoolSheet, buildStillSurface } from '../../src/world/water/surface'

interface World { name: string; data: TerrainData; caves: (CavernPlacement & { solved: SolvedCave })[]; afterLava: Float32Array }

function build(planet: string, seed: number): World {
  applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const settings = currentTerrainSettings()
  let afterLava = new Float32Array(0)
  const passes = passesForWorld({ settings }).map(p => ({ ...p, run: (d: TerrainData) => {
    p.run(d)
    if (p.name === 'lava') afterLava = d.heights.slice()
  } }))
  const data = generateTerrain(seed, settings, { passes })
  const caves = (data.caverns ?? []).filter((c): c is CavernPlacement & { solved: SolvedCave } => c.solved !== undefined)
  return { name: `${planet} ${seed}`, data, caves, afterLava }
}

/** Whether a buggy can drive from the pool out of the door: a way two metres wide with room over it, and no step it cannot climb. */
function wayOut(c: CavernPlacement & { solved: SolvedCave }, heightAt: (x: number, z: number) => number): boolean {
  const S = c.solved, G = 160, floors = new Float32Array(G * G).fill(NaN)
  const rock = (x: number, y: number, z: number) => y >= heightAt(x, z) ? -1 : solvedRockAt(S, x, y, z)
  for (let k = 0; k < G * G; k++) {
    const x = S.pool.x + (k % G - G / 2) * 0.5, z = S.pool.z + (Math.floor(k / G) - G / 2) * 0.5
    let y = S.water + 1.6
    if (rock(x, y, z) >= 0) continue
    while (y > S.water - 6 && rock(x, y, z) < 0) y -= 0.2
    let up = S.water + 1.6
    while (up < y + 2.8 && rock(x, up, z) < 0) up += 0.2
    if (up >= y + 2.6) floors[k] = y
  }
  const fits = (k: number): boolean => {
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) if (dx * dx + dz * dz <= 5 && !(floors[k + dz * G + dx] > -1e9)) return false
    return true
  }
  let start = -1
  for (let r = 0; r <= 6 && start < 0; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
    const k = (G / 2 + dz) * G + G / 2 + dx
    if (start < 0 && fits(k)) start = k
  }
  if (start < 0) return false
  const seen = new Uint8Array(G * G), line = [start]
  seen[start] = 1
  for (let n = 0; n < line.length; n++) {
    const k = line[n], a = k % G, b = Math.floor(k / G)
    const x = S.pool.x + (a - G / 2) * 0.5, z = S.pool.z + (b - G / 2) * 0.5
    if ((x - c.x) * c.dirX + (z - c.z) * c.dirZ < -2) return true
    for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = k + db * G + da
      if (a + da < 3 || b + db < 3 || a + da > G - 4 || b + db > G - 4 || seen[j] || !fits(j) || Math.abs(floors[j] - floors[k]) > 0.6) continue
      seen[j] = 1
      line.push(j)
    }
  }
  return false
}

describe('spring caves in real worlds (#819)', () => {
  const worlds: World[] = []
  beforeAll(() => {
    for (const [planet, seed] of [['alpine', 349433], ['archipelago', 751482], ['ice', 7]] as const) worlds.push(build(planet, seed))
  })
  afterAll(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); params.set(terrainCaves.def.id, terrainCaves.def.default) })

  it('gives the hill rivers of a new world caves', () => {
    for (const w of worlds) expect(w.caves.length, w.name).toBeGreaterThan(0)
  })

  it('leaves the ground a cave was solved from alone in every later pass', () => {
    for (const { name, data, caves, afterLava } of worlds) for (const { solved: c } of caves) {
      const { cell, resolution: n } = data, half = data.size / 2
      let moved = 0
      for (let iz = Math.floor((c.z + half) / cell); iz <= Math.ceil((c.z + c.nz + half) / cell); iz++) {
        for (let ix = Math.floor((c.x + half) / cell); ix <= Math.ceil((c.x + c.nx + half) / cell); ix++) if (afterLava[iz * n + ix] !== data.heights[iz * n + ix]) moved++
      }
      expect(moved, name).toBe(0)
    }
  })

  it('keeps every shaped hill off the roads, the pads and one another', () => {
    for (const { name, data, caves } of worlds) for (const c of caves) {
      const { cell, resolution: n } = data, half = data.size / 2
      // No cave runs in under a pad, nor under a road's own ground with less than a house of rock between.
      for (let z = c.solved.z; z < c.solved.z + c.solved.nz; z += 4) for (let x = c.solved.x; x < c.solved.x + c.solved.nx; x += 4) {
        if (solvedPlanAt(c.solved, x, z) > 0) continue
        const i = Math.round((z + half) / cell) * n + Math.round((x + half) / cell)
        if (data.roadDist[i] <= ROAD_FLAT_HALF + ROAD_SHOULDER) {
          for (let y = data.heights[i] - 0.5; y > data.heights[i] - 12; y -= 0.5) expect(solvedRockAt(c.solved, x, y, z), `${name}, rock under the road at ${x}, ${z}`).toBeGreaterThan(0)
        }
        for (const s of data.layout.spawns) expect(Math.hypot(x - s.x, z - s.z), name).toBeGreaterThan(SPAWN_BLEND_RADIUS)
      }
      for (const o of caves) if (o !== c) expect(Math.hypot(o.x - c.x, o.z - c.z), name).toBeGreaterThan(HEAD_REACH)
    }
  })

  it('solves the same caves every time', () => {
    const [w] = worlds, again = build('alpine', 349433)
    expect(again.caves.length).toBe(w.caves.length)
    for (const [i, c] of again.caves.entries()) {
      expect(Buffer.from(c.solved.rock.buffer).equals(Buffer.from(w.caves[i].solved.rock.buffer))).toBe(true)
      expect(c.mouths).toEqual(w.caves[i].mouths)
    }
    expect(Buffer.from(again.data.heights.buffer).equals(Buffer.from(w.data.heights.buffer))).toBe(true)
  })

  it('lets a buggy drive from every pool to the open', () => {
    for (const { name, data, caves } of worlds) {
      const ground = new HeightSampler(data)
      for (const [i, c] of caves.entries()) expect(wayOut(c, (x, z) => ground.heightAt(x, z)), `${name}, cave ${i}`).toBe(true)
    }
  })

  it('holds a vehicle up on the hill over a pool and on the floor under it', () => {
    for (const { name, data, caves } of worlds) {
      sealSeam(data)
      applyRealHoleOpenings(data)
      const ground = new HeightSampler(data)
      for (const [i, c] of caves.entries()) {
        const { x, z } = c.solved.pool, hill = ground.heightAt(x, z), label = `${name}, cave ${i}`
        expect(c.realHole, label).toBeTruthy()
        const over = supportBelowAt(data, x, hill + 0.5, z, hill), under = supportBelowAt(data, x, c.solved.water + 0.5, z, hill)
        expect(over.kind, label).toBe('exterior')
        expect(over.y, label).toBeCloseTo(hill, 3)
        expect(under.kind, label).toBe('cave')
        expect(under.y, label).toBeLessThan(c.solved.water)
        expect(under.y, label).toBeGreaterThan(c.solved.water - 6)
        // A wheel pushed under the floor for a moment is put back on it, never up on the hill.
        const dipped = supportBelowAt(data, x, under.y - 0.85, z, hill)
        expect(dipped.kind, label).toBe('cave')
        expect(dipped.y, label).toBeCloseTo(under.y, 1)
      }
    }
  })

  it('keeps a corner pressed into a wall on the floor beside it', () => {
    let pressed = 0
    for (const { name, data, caves } of worlds) {
      applyRealHoleOpenings(data)
      const ground = new HeightSampler(data)
      for (const [i, c] of caves.entries()) {
        const S = c.solved, y = S.water + 0.6
        for (let z = S.z + 1; z < S.z + S.nz - 2; z += 0.7) for (let x = S.x + 1; x < S.x + S.nx - 2; x += 0.7) {
          const hill = ground.heightAt(x, z), rock = solvedRockAt(S, x, y, z)
          if (hill < y + 4 || !(rock >= 0 && rock < 0.5)) continue
          // Only a wall: rock that has the cave's air within a metre at the same height.
          let open = false
          for (let a = 0; a < 8; a++) if (solvedRockAt(S, x + Math.cos(a * Math.PI / 4), y, z + Math.sin(a * Math.PI / 4)) < -0.2) open = true
          if (!open) continue
          pressed++
          const at = supportBelowAt(data, x, y, z, hill), label = `${name}, cave ${i}, ${x.toFixed(1)}, ${z.toFixed(1)}`
          expect(at.kind, label).toBe('cave')
          expect(at.y, label).toBeLessThan(y + 3.5)
        }
      }
    }
    expect(pressed).toBeGreaterThan(100)
  })

  it('collides with the rock the cave is made of, and nothing else in its pool', () => {
    for (const { name, data, caves } of worlds) {
      const ground = new HeightSampler(data)
      for (const [i, c] of caves.entries()) {
        const { vertices } = buildCavernVolume(data, c, 1).collider
        let asked = 0, off = 0
        for (let v = 0; v < vertices.length; v += 3) {
          const x = vertices[v] + c.centreX, y = vertices[v + 1], z = vertices[v + 2] + c.centreZ
          if (y > c.solved.water + 1 || ground.heightAt(x, z) < y + 3 || solvedPlanAt(c.solved, x, z) > -1) continue
          asked++
          // The mesh is cut on a one metre lattice, so a point on a thin ledge may stand most of one off.
          if (Math.abs(solvedRockAt(c.solved, x, y, z)) > 0.75) off++
        }
        expect(asked, `${name}, cave ${i}`).toBeGreaterThan(50)
        expect(off / asked, `${name}, cave ${i}`).toBeLessThan(0.01)
      }
    }
  })

  it('lights a pool from the sun it faces and never from one behind its hill', () => {
    for (const { name, data, caves } of worlds) for (const [i, c] of caves.entries()) {
      const { outX, outZ } = c.mouths![0], low = Math.tan(12 * Math.PI / 180), label = `${name}, cave ${i}`
      expect(cavernSunShare(data, c, { x: outX, y: low, z: outZ }), label).toBeGreaterThan(0)
      expect(cavernSunShare(data, c, { x: -outX, y: low, z: -outZ }), label).toBe(0)
    }
  })

  it('keeps the dark of a cave off the open hill round it', () => {
    for (const w of worlds) {
      const hill = new HeightSampler(w.data)
      for (const c of w.caves) {
        const grid = buildAccessGrid(w.data, c), { x, z, nx, nz } = c.solved
        const dark: string[] = []
        for (let dz = -12; dz < nz + 12; dz += 0.5) for (let dx = -12; dx < nx + 12; dx += 0.5) {
          if (solvedPlanAt(c.solved, x + dx, z + dz) < 5) continue
          const y = hill.heightAt(x + dx, z + dz)
          if (gridDistanceAt(grid, x + dx, y, z + dz, y) > 0) dark.push(`${x + dx},${z + dz}`)
        }
        expect(dark, `${w.name} cave at ${c.x.toFixed(0)}, ${c.z.toFixed(0)}`).toEqual([])
      }
    }
  })

  it('hands every liquid shader a pool it can draw', () => {
    // Marked by a negative edge, a pool read as a stream's buried skirt on phones, and every cave was dry.
    const sheet = buildPoolSheet(0, 0, 5, 5, 10, () => 8, x => x < 2 ? 0.5 : 1)!
    const of = (name: string) => sheet.getAttribute(name)
    for (let i = 0; i < of('position').count; i++) {
      expect(of('edge').getX(i), 'far inside its own edge').toBeGreaterThan(POOL_EDGE_LEAST)
      expect(of('confluence').getX(i), 'still').toBe(1)
      expect(of('confluence').getY(i), 'how much of it shows').toBe(of('position').getX(i) < 2 ? 0.5 : 1)
      expect(of('flowSpeed').getX(i), 'its own depth').toBeCloseTo(of('position').getX(i) < 2 ? 1 : 2)
    }
    const lake = buildStillSurface({ heightAt: () => 0 }, 0, 5, 0, 10, 2)!
    expect(Math.max(...lake.getAttribute('edge').array), 'a lake is not taken for one').toBeLessThan(POOL_EDGE_LEAST)
  })

  it('solves no cave for a planet\'s small map', () => {
    applyPlanet('volcanic', 1, { fresh: true, nameSeed: 1 })
    const map = generateTerrain(1, currentTerrainSettings(), { resolution: MAP_RESOLUTION })
    expect((map.caverns ?? []).filter(c => c.solved)).toEqual([])
  })
})
