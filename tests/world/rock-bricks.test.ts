/**
 * Rock bricks (#762, stage S3a): the cliff field, its layout and its meshing.
 *
 * What must stay true, and the fault each test would catch:
 *  - Bricks never touch ground a wheel can use: every node with rock is surrounded by cells
 *    steeper than the cliff threshold, clear of roads and dry. (A slab on a road or a shore.)
 *  - Away from rock the field is the collider's half-space, and the grid always lies inside the
 *    rock: bricks never lower the grid, so `heightAt`, placement and saved poses do not move.
 *  - Neighbouring cubes meet with no gap and no doubled triangle. (A crack of sky in a cliff.)
 *  - The same seed builds the same bricks. (Two players see different rock.)
 *  - A cube stays within its triangle budget at every level. (A phone drawing a million triangles.)
 *  - Old worlds and other biomes build none. (A saved world's collision changing under it.)
 *  - Only sheer, tall walls qualify, at most the world's cap. (Rock on every bank, unaffordable.)
 *  - The detail assignment never exceeds a level's triangle budget. (A phone overdrawn by rock.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'
import { SEA_LEVEL, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import {
  BRICK_SIZE, CLIFF_NY, MIN_WALL_HEIGHT, PATCH_APRON, ROAD_CLEAR, SHEER_NY, SHEER_SHARE, WATER_CLEAR,
  brickCap, brickPatch, layoutBricks, rockBricksEnabled,
} from '../../src/world/terrain/rock/brickLayout'
import { type BrickLevelBudget, assignBrickDetail, cubeTriangles } from '../../src/world/terrain/rock/brickBudget'
import { presetCell, type QualityLevel } from '../../src/core/quality'
import '../../src/world/terrain/rock/brickParams'
import { BRICK_VOXELS, BrickPatchField, type BrickVoxel, brickCarve, brickSlabs, buildBrick } from '../../src/world/terrain/rock/brickField'
import { meshRockBrick } from '../../src/world/terrain/rock/brickWorker'
import { pcgHash } from '../../src/world/terrain/rock/graniteJoints'

const SEED = 373048

function sierra(revision: number): TerrainData {
  applyPlanet('alpine', SEED, { nameSeed: 1, fresh: true })
  const settings = { ...currentTerrainSettings(), alpineRevision: revision } as TerrainSettings
  return sharedTerrain(SEED, settings, { sealed: true })
}

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

/** Most triangles one 32 m cube may carry at each level. */
const CUBE_BUDGET: Record<BrickVoxel, number> = { 1: 6000, 2: 1600, 4: 450 }

describe('rock bricks (#762)', () => {
  const data = sierra(1)
  const layout = layoutBricks(data)
  // The steepest, tallest bricks: the hardest cases for every bound.
  const steepest = [...layout.bricks].sort((a, b) => b.cliffCells - a.cliffCells || (b.yMax - b.yMin) - (a.yMax - a.yMin))

  it('builds only on Sierra worlds stamped with revision 1 or later', () => {
    expect(rockBricksEnabled(data)).toBe(true)
    expect(layout.bricks.length).toBeGreaterThan(0)
    expect(rockBricksEnabled({ settings: { ...data.settings, alpineRevision: 0 } as TerrainSettings })).toBe(false)
    expect(rockBricksEnabled({ settings: { ...data.settings, alpineRelief: 0 } })).toBe(false)
    expect(layoutBricks(sierra(0)).bricks).toHaveLength(0)
  })

  it('puts rock only where every surrounding cell is cliff, clear of roads and dry', () => {
    const n = data.resolution, period = n - 1, cell = data.cell
    const limit = 1 / (CLIFF_NY * CLIFF_NY) - 1
    const wrap = (i: number) => ((i % period) + period) % period
    const cellOk = (cx: number, cz: number) => {
      const i00 = wrap(cz) * n + wrap(cx), i10 = wrap(cz) * n + wrap(cx + 1)
      const i01 = wrap(cz + 1) * n + wrap(cx), i11 = wrap(cz + 1) * n + wrap(cx + 1)
      const h = data.heights, r = data.roadDist
      if (Math.min(h[i00], h[i10], h[i01], h[i11]) < SEA_LEVEL + WATER_CLEAR) return false
      if (Math.min(r[i00], r[i10], r[i01], r[i11]) < ROAD_CLEAR) return false
      const g1 = ((h[i10] - h[i00]) ** 2 + (h[i01] - h[i00]) ** 2) / (cell * cell)
      const g2 = ((h[i11] - h[i01]) ** 2 + (h[i11] - h[i10]) ** 2) / (cell * cell)
      return g1 > limit && g2 > limit
    }
    const per = Math.round(BRICK_SIZE / cell)
    const chosenCell = (cx: number, cz: number) => layout.isChosen(Math.floor(wrap(cx) / per), Math.floor(wrap(cz) / per))
    let checked = 0
    for (const b of layout.bricks.filter((_, i) => i % 3 === 0)) {
      const field = new BrickPatchField(brickPatch(data, b, layout.isChosen))
      const pn = field.patch.n
      const gx0 = Math.round((b.x0 + data.size / 2) / cell), gz0 = Math.round((b.z0 + data.size / 2) / cell)
      for (let j = 0; j <= per; j++) {
        for (let i = 0; i <= per; i++) {
          if (field.weights[(PATCH_APRON + j) * pn + PATCH_APRON + i] <= 0) continue
          checked++
          for (const [dx, dz] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
            expect(cellOk(gx0 + i + dx, gz0 + j + dz), `brick ${b.bx},${b.bz} node ${i},${j}`).toBe(true)
            expect(chosenCell(gx0 + i + dx, gz0 + j + dz), `brick ${b.bx},${b.bz} node ${i},${j} beside an unchosen brick`).toBe(true)
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100)
  })

  it('keeps only sheer, tall walls, within the world cap, most prominent first', () => {
    expect(layout.bricks.length).toBeLessThanOrEqual(brickCap(data.size))
    expect(layout.candidates).toBeGreaterThanOrEqual(layout.bricks.length)
    const per = Math.round(BRICK_SIZE / data.cell), n = data.resolution, h = data.heights
    const sheerLimit = 1 / (SHEER_NY * SHEER_NY) - 1
    for (const b of layout.bricks) {
      let sheer = 0, lo = Infinity, hi = -Infinity
      for (let j = 0; j < per; j++) for (let i = 0; i < per; i++) {
        const a = (b.bz * per + j) * n + b.bx * per + i
        const g1 = ((h[a + 1] - h[a]) ** 2 + (h[a + n] - h[a]) ** 2) / data.cell ** 2
        const g2 = ((h[a + n + 1] - h[a + n]) ** 2 + (h[a + n + 1] - h[a + 1]) ** 2) / data.cell ** 2
        if (g1 > sheerLimit && g2 > sheerLimit) {
          sheer++
          lo = Math.min(lo, h[a], h[a + 1], h[a + n], h[a + n + 1]); hi = Math.max(hi, h[a], h[a + 1], h[a + n], h[a + n + 1])
        }
      }
      expect(sheer, `brick ${b.bx},${b.bz}`).toBeGreaterThanOrEqual(SHEER_SHARE * per * per)
      expect(hi - lo, `brick ${b.bx},${b.bz}`).toBeGreaterThanOrEqual(MIN_WALL_HEIGHT)
    }
  })

  it('never assigns more rock than a level can draw, and refines the nearest first', () => {
    const cubes = Array.from({ length: 400 }, (_, i) => ({ distance: (i * 37.1) % 600, far: 60 + ((i * 53) % 220) }))
    const budgets: BrickLevelBudget[] = []
    for (const profile of ['desktop', 'mobile'] as const) {
      for (let level = 0; level < 6; level++) {
        const cell = (id: string) => Number(presetCell(`terrain.${id}`, level as QualityLevel, profile))
        budgets.push({ triangles: cell('rockBrickTriangles'), finest: cell('rockBrickFinest') as 1 | 2 | 4, nearReach: cell('rockBrickNear'), middleReach: cell('rockBrickMiddle'), farReach: cell('rockBrickFar') })
      }
    }
    for (const budget of budgets) {
      expect(Number.isFinite(budget.triangles) && budget.farReach > 0).toBe(true)
      const voxels = assignBrickDetail(cubes, budget)
      let total = 0
      voxels.forEach((v, i) => {
        if (!v) return
        total += cubeTriangles(cubes[i], v)
        expect(v).toBeGreaterThanOrEqual(budget.finest)
        expect(cubes[i].distance).toBeLessThanOrEqual(budget.farReach)
      })
      expect(total).toBeLessThanOrEqual(budget.triangles)
      // No drawn cube is finer than a nearer one, and no cube is left out while a farther one is drawn.
      const drawn = cubes.map((c, i) => ({ c, v: voxels[i] })).filter(x => x.c.distance <= budget.farReach).sort((a, b) => a.c.distance - b.c.distance)
      for (let k = 1; k < drawn.length; k++) {
        if (drawn[k].v) expect(drawn[k - 1].v, 'nearer cube dropped').not.toBe(0)
        if (drawn[k].v && drawn[k - 1].v) expect(drawn[k].v).toBeGreaterThanOrEqual(drawn[k - 1].v)
      }
    }
  })

  it('is the collider half-space away from rock and never lowers the grid', () => {
    const ground = new HeightSampler(data)
    let plain = 0
    for (const b of steepest.slice(0, 6).concat(layout.bricks.filter((_, i) => i % 4 === 0))) {
      const patch = brickPatch(data, b, layout.isChosen)
      const field = new BrickPatchField(patch)
      // The grid stays inside the rock: nothing to carve, and every floor at or above the grid.
      expect(Math.min(...brickCarve(patch, field)), `brick ${b.bx},${b.bz} carve`).toBe(0)
      for (let k = 0; k < 40; k++) {
        const x = b.x0 + ((k * 7.31) % BRICK_SIZE), z = b.z0 + ((k * 13.17) % BRICK_SIZE)
        const h = ground.heightAt(x, z)
        expect(Math.abs(field.heightAt(x, z) - h)).toBeLessThan(1e-3)
        expect(field.floorAt(x, z, 1)).toBeGreaterThanOrEqual(h - 1e-3)
        const col = field.column(x, z, { h: 0, hs: 0, s: 1, nx: 0, nz: 0, w: 0 })
        if (col.w > 0) continue
        plain++
        for (const dy of [-6, -0.7, 0.4, 5]) {
          expect(field.value(x, h + dy, z, 1) / col.s).toBeCloseTo(-dy, 3)
        }
      }
    }
    expect(plain).toBeGreaterThan(20)
  })

  it('meets its neighbours with no gap and no doubled triangle', () => {
    // Two bricks side by side, every cube, welded by position. Inside the pair no triangle may
    // appear twice (a doubled seam) and no edge between two rock vertices may have one triangle
    // (a crack). Surface nets can join four triangles at one edge where the surface pinches, so
    // an edge's count is held to two or more and even, not to exactly two.
    const a = steepest.find(b => layout.bricks.some(o => o.bx === b.bx + 1 && o.bz === b.bz))!
    const pair = [a, layout.bricks.find(o => o.bx === a.bx + 1 && o.bz === a.bz)!]
    for (const voxel of [1, 2] as const) {
      const key = (x: number, y: number, z: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`
      const ids = new Map<string, number>(), rock: number[] = [], pos: number[][] = []
      const edges = new Map<string, number>(), triangles = new Set<string>()
      let yLo = Infinity, yHi = -Infinity, cubes = 0
      for (const b of pair) {
        const patch = brickPatch(data, b, layout.isChosen)
        const field = new BrickPatchField(patch)
        const { first, last } = brickSlabs(patch)
        yLo = Math.min(yLo, first * BRICK_SIZE); yHi = Math.max(yHi, (last + 1) * BRICK_SIZE)
        for (let s = first; s <= last; s++) {
          const m = buildBrick(patch, voxel, s, field)
          if (m.stats.triangles) cubes++
          const local: number[] = []
          for (let v = 0; v < m.rock.length; v++) {
            const p = [m.positions[v * 3] + b.x0, m.positions[v * 3 + 1], m.positions[v * 3 + 2] + b.z0]
            const k = key(p[0], p[1], p[2])
            let id = ids.get(k)
            if (id === undefined) { id = ids.size; ids.set(k, id); rock.push(m.rock[v]); pos.push(p) }
            local.push(id)
          }
          for (let t = 0; t < m.indices.length; t += 3) {
            const tri = [local[m.indices[t]], local[m.indices[t + 1]], local[m.indices[t + 2]]]
            const tk = [...tri].sort((x, y) => x - y).join('|')
            expect(triangles.has(tk), `${voxel} m triangle doubled at ${pos[tri[0]].map(v => v.toFixed(1))}`).toBe(false)
            triangles.add(tk)
            for (let e = 0; e < 3; e++) {
              const u = tri[e], w = tri[(e + 1) % 3]
              const ek = u < w ? `${u}|${w}` : `${w}|${u}`
              edges.set(ek, (edges.get(ek) ?? 0) + 1)
            }
          }
        }
      }
      expect(cubes).toBeGreaterThan(4)
      const x0 = pair[0].x0, z0 = pair[0].z0
      const inside = (p: number[]) => p[0] > x0 + 2 * voxel && p[0] < x0 + 2 * BRICK_SIZE - 2 * voxel
        && p[2] > z0 + 2 * voxel && p[2] < z0 + BRICK_SIZE - 2 * voxel && p[1] > yLo + 2 * voxel && p[1] < yHi - 2 * voxel
      let inner = 0
      for (const [ek, count] of edges) {
        const [u, w] = ek.split('|').map(Number)
        if (rock[u] <= 0 || rock[w] <= 0 || !inside(pos[u]) || !inside(pos[w])) continue
        inner++
        expect(count >= 2 && count % 2 === 0, `${voxel} m edge used ${count} times at ${pos[u].map(v => v.toFixed(1))}`).toBe(true)
      }
      expect(inner).toBeGreaterThan(500)
    }
  })

  it('builds the same rock from the same seed, in the worker or not', () => {
    const b = steepest[0]
    const once = buildBrick(brickPatch(data, b, layout.isChosen), 2, brickSlabs(brickPatch(data, b, layout.isChosen)).first + 2)
    const again = buildBrick(brickPatch(data, b, layout.isChosen), 2, brickSlabs(brickPatch(data, b, layout.isChosen)).first + 2)
    expect(again.indices).toEqual(once.indices)
    expect(again.positions).toEqual(once.positions)
    expect(layoutBricks(data).bricks).toEqual(layout.bricks)
    const { reply } = meshRockBrick({ type: 'rockBrick', key: 'k', patch: brickPatch(data, b, layout.isChosen), voxel: 2 })
    const cube = reply.cubes!.find(c => c.slab === brickSlabs(brickPatch(data, b, layout.isChosen)).first + 2)!
    expect(cube.positions).toEqual(once.positions)
    // Three's TSL hash (three/src/nodes/math/Hash.js), which the granite joints mirror, against
    // the same PCG steps in 32-bit BigInt arithmetic.
    const M = 0xffffffffn
    const pcg = (seed: number) => {
      const state = (BigInt(seed) * 747796405n + 2891336453n) & M
      const word = (((state >> ((state >> 28n) + 4n)) ^ state) * 277803737n) & M
      return Number((word >> 22n) ^ word) / 2 ** 32
    }
    for (const seed of [0, 1, 7, 13, 29, 255, 1 << 20, 4000000000]) expect(pcgHash(seed)).toBe(pcg(seed))
  })

  it('keeps every cube within its triangle budget at every level', () => {
    const report: string[] = []
    for (const voxel of BRICK_VOXELS) {
      let most = 0, slowest = 0
      for (const b of steepest.slice(0, voxel === 1 ? 4 : 12)) {
        const patch = brickPatch(data, b, layout.isChosen)
        const field = new BrickPatchField(patch)
        const { first, last } = brickSlabs(patch)
        for (let s = first; s <= last; s++) {
          const m = buildBrick(patch, voxel, s, field)
          most = Math.max(most, m.stats.triangles)
          slowest = Math.max(slowest, m.stats.ms)
          expect(m.stats.triangles, `brick ${b.bx},${b.bz} cube ${s} at ${voxel} m`).toBeLessThanOrEqual(CUBE_BUDGET[voxel])
          for (const v of m.positions) expect(Number.isFinite(v)).toBe(true)
        }
      }
      report.push(`${voxel} m: most ${most} triangles a cube, slowest ${slowest.toFixed(1)} ms`)
    }
    console.log(`rock bricks on Sierra ${SEED}: ${layout.bricks.length} of ${layout.candidates} candidates; ${report.join('; ')}`)
  })
})

describe('rock bricks in the world (#762, S3b)', () => {
  it('draws within the level budget, collides round the start and switches off for comparison', async () => {
    const THREE = await import('three/webgpu')
    const { initPhysics, createWorld } = await import('../../src/core/physics')
    const { RockBricks, COLLIDER_CAP } = await import('../../src/world/terrain/rock/RockBricks')
    const { currentBrickBudget } = await import('../../src/world/terrain/rock/brickBudget')
    const { rockBricksOn } = await import('../../src/world/terrain/rock/brickParams')
    await initPhysics()
    const data = sierra(1)
    const layout = layoutBricks(data)
    const wall = [...layout.bricks].sort((a, b) => b.cliffCells - a.cliffCells)[0]
    const scene = new THREE.Scene()
    const world = createWorld(-9.81)
    const camera = new THREE.PerspectiveCamera()
    // Stand 40 m out from the most cliff-filled brick, at its foot.
    camera.position.set(wall.x0 + BRICK_SIZE / 2 + 40, wall.yMin + 2, wall.z0 + BRICK_SIZE / 2)
    const caveRock = { material: new THREE.MeshStandardNodeMaterial() } as unknown as import('../../src/world/terrain/caves/rockMaterial').CaveRock
    const rock = new RockBricks(scene, world, new HeightSampler(data), camera, caveRock, false)
    rock.update()
    const s = rock.stats
    console.log(`rock bricks at the wall foot: ${s.bricks} bricks, ${s.cubes} cubes; drawn 1 m ${s.drawn[1]}, 2 m ${s.drawn[2]}, 4 m ${s.drawn[4]}; ${s.triangles} triangles of ${currentBrickBudget().triangles}; ${s.colliders} colliders (${s.colliderTriangles} triangles); layout ${s.layoutMs.toFixed(0)} ms, cover build ${s.prepareMs.toFixed(0)} ms`)
    expect(s.bricks).toBe(layout.bricks.length)
    expect(s.triangles).toBeGreaterThan(0)
    expect(s.triangles).toBeLessThanOrEqual(currentBrickBudget().triangles)
    expect(s.colliders).toBeGreaterThan(0)
    expect(s.colliders).toBeLessThanOrEqual(COLLIDER_CAP)
    for (const m of rock.meshes()) expect(m.geometry.getAttribute('cavernData').count).toBe(m.geometry.getAttribute('position').count)
    // Off hides the rock; collision is the world's and stays.
    rockBricksOn.value = 0
    rock.update()
    expect(scene.getObjectByName('rock-bricks')!.visible).toBe(false)
    expect(rock.stats.colliders).toBe(s.colliders)
    rockBricksOn.value = 1
    rock.dispose()
    expect(scene.getObjectByName('rock-bricks')).toBeUndefined()
  })
})
