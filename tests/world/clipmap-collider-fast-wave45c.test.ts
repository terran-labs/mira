/**
 * Wave 45C bit-exact acceleration of terrain clipmap packing, collider heightfield transpose,
 * relief exclusions, and forest pass (#151).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { ClipmapField, SMOOTH_FLAG, packClipmap } from '../../src/world/terrain/clipmapField'
import { MICRO_FLAG, reliefExclusions } from '../../src/world/terrain/clipmapMicro'
import { COLLIDER_MARGIN, createTerrainCollider, heightfieldDesc } from '../../src/world/terrain/collider'
import { forestPass } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { PAD_SURFACE_RADIUS } from '../../src/world/terrain/roadConstants'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

function referenceHeightfieldCols(data: TerrainData, margin: number, shiftX: number, shiftZ: number): Float32Array {
  const n = data.resolution
  const period = n - 1
  const m = Math.min(margin, period)
  const src = data.heights
  const N = period + 2 * m + 1
  const cols = new Float32Array(N * N)
  for (let jx = 0; jx < N; jx++) {
    const gx = jx - m + shiftX
    const wx = gx >= 0 && gx <= period ? gx : ((gx % period) + period) % period
    for (let jz = 0; jz < N; jz++) {
      const gz = jz - m + shiftZ
      const wz = gz >= 0 && gz <= period ? gz : ((gz % period) + period) % period
      cols[jx * N + jz] = src[wz * n + wx]
    }
  }
  return cols
}

function referenceReliefExclusions(data: TerrainData): Uint8Array {
  const n = data.resolution - 1, cell = data.cell, invCell = 1 / cell, halfN = n * 0.5
  const excluded = new Uint8Array(n * n)
  function disk(x: number, z: number, radius: number) {
    const cx = x * invCell + halfN, cz = z * invCell + halfN
    const r = radius * invCell + 2, r2 = r * r
    const j0 = Math.ceil(cz - r), j1 = Math.floor(cz + r)
    for (let j = j0; j <= j1; j++) {
      const dz = j - cz, rem = r2 - dz * dz
      if (rem < 0) continue
      const span = Math.sqrt(rem)
      const x0 = Math.ceil(cx - span), x1 = Math.floor(cx + span)
      const row = (((j % n) + n) % n) * n
      for (let i = x0; i <= x1; i++) excluded[row + (((i % n) + n) % n)] = 1
    }
  }
  for (const p of data.layout?.spawns ?? []) disk(p.x, p.z, PAD_SURFACE_RADIUS + 12)
  for (const c of data.caves ?? []) disk(c.x, c.z, c.clearRadius)
  const lake = data.lava?.lake
  if (lake) disk(lake.x, lake.z, lake.radius)
  for (const p of data.lava?.pools ?? []) disk(p.x, p.z, p.radius)
  for (const river of data.lava?.rivers ?? []) {
    const rRad = river.width * 0.5 + cell
    for (let i = 1; i < river.points.length; i++) {
      const a = river.points[i - 1], b = river.points[i]
      const rdx = b.x - a.x, rdz = b.z - a.z
      const steps = Math.max(1, Math.ceil(Math.sqrt(rdx * rdx + rdz * rdz) * invCell))
      const invSteps = 1 / steps
      for (let j = 0; j <= steps; j++) disk(a.x + rdx * (j * invSteps), a.z + rdz * (j * invSteps), rRad)
    }
  }
  return excluded
}

function referencePackClipmapNoCavity(data: TerrainData): { rgba: Float32Array; relief: number } {
  const row = data.resolution, n = row - 1
  const rgba = new Float32Array(n * n * 4)
  const excluded = referenceReliefExclusions(data)
  const heights = data.heights, volcanic = data.volcanic, roadDist = data.roadDist
  const twoCell = 2 * data.cell, rangeM1 = 1023, halfOffset = 0.5 * rangeM1
  for (let z = 0; z < n; z++) {
    const zRow = z * row
    const zmRow = (z === 0 ? n - 1 : z - 1) * row
    const zpRow = (z === n - 1 ? 0 : z + 1) * row
    const zN = z * n
    for (let x = 0; x < n; x++) {
      const i = zRow + x, k = 4 * (zN + x)
      rgba[k] = heights[i]
      rgba[k + 1] = volcanic[i]
      rgba[k + 2] = roadDist[i]
      const xm = x === 0 ? n - 1 : x - 1
      const xp = x === n - 1 ? 0 : x + 1
      const nx = heights[zRow + xm] - heights[zRow + xp]
      const nz = heights[zmRow + x] - heights[zpRow + x]
      const norm = Math.abs(nx) + twoCell + Math.abs(nz)
      const halfScale = (0.5 / norm) * rangeM1
      const smooth = roadDist[i] > 20
      rgba[k + 3] = Math.round(halfOffset + nx * halfScale) + 1024 * Math.round(halfOffset + nz * halfScale) + (smooth ? SMOOTH_FLAG : 0)
      if (!smooth) {
        for (let j = -1; j <= 1; j++) {
          const zj = ((z + j) % n + n) % n
          for (let dx = -1; dx <= 1; dx++) {
            const xi = ((x + dx) % n + n) % n
            excluded[zj * n + xi] = 1
          }
        }
      }
    }
  }
  for (let i = 0; i < excluded.length; i++) if (!excluded[i]) rgba[4 * i + 3] += MICRO_FLAG
  let top = 0
  for (let i = 0; i < heights.length; i++) if (heights[i] > top) top = heights[i]
  return { rgba, relief: top }
}

describe('Wave 45C clipmap, collider, and forest bit-exact acceleration (#151)', () => {
  const saved = params.snapshot('all')

  afterEach(() => {
    params.applySnapshot(saved)
    applyPlanet('archipelago', 4)
  })

  it('produces bit-exact heightfieldDesc transpose and zero scratch aliasing in createTerrainCollider', async () => {
    await initPhysics()
    applyPlanet('volcanic', 4)
    const data = generateTerrain(4, { ...currentTerrainSettings(), caves: 0 }, { resolution: 129 })

    // Verify 32x32 blocked transpose against naive reference across margins & shifts.
    for (const [margin, sx, sz] of [[0, 0, 0], [16, 7, -11], [COLLIDER_MARGIN, -23, 19]] as const) {
      const desc = heightfieldDesc(data, margin, sx, sz)
      const actual = (desc.shape as RAPIER.Heightfield).heights
      const expected = referenceHeightfieldCols(data, margin, sx, sz)
      expect(actual).toEqual(expected)
    }

    // Two heightfieldDesc calls must not alias each other's JS buffer.
    const dA = heightfieldDesc(data, 8, 0, 0)
    const hA = (dA.shape as RAPIER.Heightfield).heights
    const snapA = hA.slice()
    const dB = heightfieldDesc(data, 8, 5, 5)
    expect(hA).toEqual(snapA)
    expect((dB.shape as RAPIER.Heightfield).heights).not.toBe(hA)

    // createTerrainCollider safely reuses scratchCols because world.createCollider copies into WASM synchronously.
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      const flatLow = { ...data, heights: new Float32Array(data.heights.length).fill(10) }
      const flatHigh = { ...data, heights: new Float32Array(data.heights.length).fill(42) }
      const colLow = createTerrainCollider(world, flatLow, 0, 0)
      const colHigh = createTerrainCollider(world, flatHigh, 0, 0)
      world.step()
      const ray = new RAPIER.Ray({ x: 0, y: 100, z: 0 }, { x: 0, y: -1, z: 0 })
      const hitLow = world.castRay(ray, 200, true, undefined, undefined, undefined, undefined, c => c.handle === colLow.handle)
      const hitHigh = world.castRay(ray, 200, true, undefined, undefined, undefined, undefined, c => c.handle === colHigh.handle)
      expect(hitLow).not.toBeNull()
      expect(hitHigh).not.toBeNull()
      expect(100 - hitLow!.timeOfImpact).toBeCloseTo(10, 3)
      expect(100 - hitHigh!.timeOfImpact).toBeCloseTo(42, 3)
    } finally {
      world.free()
    }
  })

  it('produces bit-exact reliefExclusions, packClipmap, and fused ClipmapField.relief across river worlds and unsealed seam maxima', () => {
    for (const planet of ['archipelago', 'volcanic', 'alpine'] as const) {
      applyPlanet(planet, 4)
      const data = generateTerrain(4, { ...currentTerrainSettings(), caves: 0 }, { resolution: 129 })
      expect(reliefExclusions(data), `${planet} reliefExclusions`).toEqual(referenceReliefExclusions(data))

      const expected = referencePackClipmapNoCavity(data)
      expect(packClipmap(data, false), `${planet} packClipmap`).toEqual(expected.rgba)

      const field = new ClipmapField()
      try {
        field.update(data)
        expect(field.relief, `${planet} relief`).toBe(expected.relief)
        expect(field.atlas.image.data, `${planet} atlas`).toEqual(expected.rgba)
      } finally {
        field.dispose()
      }
    }

    // Verify fused relief scan still catches an unsealed seam maximum on row n or col n.
    applyPlanet('archipelago', 4)
    const unsealed = generateTerrain(4, { ...currentTerrainSettings(), caves: 0 }, { resolution: 65 })
    unsealed.heights[unsealed.resolution * (unsealed.resolution - 1) + 7] = 987.5
    const field = new ClipmapField()
    try {
      field.update(unsealed)
      expect(field.relief).toBe(987.5)
    } finally {
      field.dispose()
    }
  })

  it('produces deterministic, non-empty forestPass outputs across Alpine, Desert, and Volcanic biomes', () => {
    for (const planet of ['archipelago', 'desert', 'volcanic', 'obsidian'] as const) {
      applyPlanet(planet, 4)
      const data = generateTerrain(4, { ...currentTerrainSettings(), treeCover: 0.5 }, { resolution: 129 })
      const first = data.trees.slice()
      forestPass.run(data)
      expect(data.trees, `${planet} deterministic rerun`).toEqual(first)
      expect(data.trees.length % 5).toBe(0)
      expect(data.trees.length, `${planet} trees`).toBeGreaterThan(0)
    }
  })
})
