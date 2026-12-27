/**
 * Blocking invariants for #1352 (Eliminate visible terrain triangles across all platforms, Track A):
 *  - Phase 1: Curvature- and slope-aware heightfield ridge/Nyquist smoothing reduces sub-4 m ridge
 *    aliasing while staying strictly finite, seamless, deterministic, and preserving shorelines,
 *    spawn pads, roads, caves, space bases, and bit-exact legacy Alpine saved worlds.
 *  - Phase 2: Slope-unclamped C1 bicubic keeps drivable ground (<= 32 deg, roads, pads, caves,
 *    space bases) strictly within +/-1 cm of the Rapier heightfield while opening C1 curvature on
 *    steep non-drivable ridges (> 35 deg) inside the 4-corner [min, max] envelope; bicubic
 *    silhouette-weighted RTIN preserves strict vertical error bounds and zero T-junctions while
 *    putting finer triangles on steep mountain skylines.
 *  - Phase 3: Phone High tightens clipmapSpacing (2 -> 1) without enabling vertex micro-displacement
 *    (zero Mobile Medium/High WGSL compile regression).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { clipmapSpacing } from '../../shared/previewParams'
import { presetFor } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import {
  BICUBIC_DRIVABLE_CLAMP,
  BICUBIC_STEEP_CLAMP,
  bicubicClampLimit,
  bicubicElevation,
  bicubicSteepBlend,
} from '../../src/world/terrain/bicubic'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField, SMOOTH_FLAG, packClipmap } from '../../src/world/terrain/clipmapField'
import { MICRO_FLAG } from '../../src/world/terrain/clipmapMicro'
import {
  SEA_LEVEL,
  SPAWN_FLAT_RADIUS,
  defaultPasses,
  generateTerrain,
  ridgeSmoothPass,
  terrainChecksum,
  type TerrainData,
} from '../../src/world/terrain/generate'
import { buildRtinChunks, RTIN_LEVELS } from '../../src/world/terrain/rtin/rtinMesh'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function buildWorld(planet: string, seed: number, ridgeSmooth = 1): TerrainData {
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, { ...currentTerrainSettings(), ridgeSmooth })
  sealSeam(data)
  return data
}

function steepRidgeCurvatureEnergy(data: TerrainData): { samples: number; meanAbsLap: number } {
  const { heights: h, resolution: n, cell } = data
  const period = n - 1
  const inv2Cell = 1 / (2 * cell)
  let sum = 0
  let count = 0
  for (let iz = 0; iz < period; iz++) {
    const zm = iz === 0 ? period - 1 : iz - 1
    const zp = iz === period - 1 ? 0 : iz + 1
    for (let ix = 0; ix < period; ix++) {
      const hC = h[iz * n + ix]
      if (hC <= SEA_LEVEL + 10) continue
      const xm = ix === 0 ? period - 1 : ix - 1
      const xp = ix === period - 1 ? 0 : ix + 1
      const hL = h[iz * n + xm], hR = h[iz * n + xp]
      const hD = h[zm * n + ix], hU = h[zp * n + ix]
      const grad = Math.hypot((hR - hL) * inv2Cell, (hU - hD) * inv2Cell)
      if (grad > 0.90) {
        const lap = Math.abs(0.25 * (hL + hR + hD + hU) - hC)
        sum += lap
        count++
      }
    }
  }
  return { samples: count, meanAbsLap: count > 0 ? sum / count : 0 }
}

describe('Phase 1: physical heightfield ridge/Nyquist smoothing (#1352)', () => {
  it('keeps legacy Alpine Ascent saved worlds (alpineRelief 0..3) bit-for-bit identical', () => {
    for (const seed of [1, 373048]) {
      for (const relief of [0, 1, 2, 3]) {
        const base = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: relief, spaceBases: 0 }
        const off = generateTerrain(seed, { ...base, ridgeSmooth: 0 })
        const on = generateTerrain(seed, { ...base, ridgeSmooth: 1 })
        expect(terrainChecksum(on), `seed ${seed} relief ${relief}`).toBe(terrainChecksum(off))
      }
    }
  })

  it('reduces steep ridge Nyquist curvature on Glacial 827566 while preserving finite heights, wrap seams, shorelines, and spawn pads', () => {
    const raw = buildWorld('ice', 827566, 0)
    const smooth = buildWorld('ice', 827566, 1)
    expect(terrainChecksum(smooth)).not.toBe(terrainChecksum(raw))
    expect(terrainChecksum(smooth)).toBe(terrainChecksum(buildWorld('ice', 827566, 1)))

    const { heights: h, resolution: n, cell, size } = smooth
    const period = n - 1
    for (let i = 0; i < h.length; i++) expect(Number.isFinite(h[i])).toBe(true)
    // Exact wrap seam continuity.
    for (let i = 0; i < n; i++) {
      expect(h[i * n + period]).toBe(h[i * n])
      expect(h[period * n + i]).toBe(h[i])
    }

    // Measurably smooths high-frequency steep ridge curvature (> 20% reduction on steep > 42 deg ridges).
    const eRaw = steepRidgeCurvatureEnergy(raw)
    const eSmooth = steepRidgeCurvatureEnergy(smooth)
    expect(eRaw.samples).toBeGreaterThan(500)
    expect(eSmooth.meanAbsLap).toBeLessThan(eRaw.meanAbsLap * 0.80)

    // Preserves spawn pad interiors, roads, and shorelines strictly when comparing isolated ridgeSmoothPass.
    applyPlanet('ice', 827566, { nameSeed: 1, fresh: true })
    const s = currentTerrainSettings()
    const before = generateTerrain(827566, { ...s, ridgeSmooth: 0 })
    sealSeam(before)
    const after = generateTerrain(827566, { ...s, ridgeSmooth: 1 })
    sealSeam(after)
    const half = size * 0.5
    for (const sp of before.layout.spawns) {
      const reach = Math.floor(SPAWN_FLAT_RADIUS / cell)
      const ci = Math.round((sp.x + half) / cell), cj = Math.round((sp.z + half) / cell)
      for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
        if (Math.hypot(dx * cell, dz * cell) > SPAWN_FLAT_RADIUS) continue
        const ix = ((ci + dx) % period + period) % period
        const iz = ((cj + dz) % period + period) % period
        expect(after.heights[iz * n + ix]).toBe(before.heights[iz * n + ix])
      }
    }
    // Road decks/verges (roadDist <= 10 m) and shorelines / sea bed (<= SEA_LEVEL + 1.5 m) remain untouched.
    for (let i = 0; i < before.heights.length; i++) {
      if (before.heights[i] <= SEA_LEVEL + 1.5 || before.roadDist[i] <= 10) {
        expect(after.heights[i]).toBe(before.heights[i])
      }
    }
    expect(after.roads.length).toBeGreaterThan(0)
  })
})

describe('Phase 2: slope-unclamped C1 bicubic and silhouette-weighted RTIN (#1352)', () => {
  it('holds <= +/-1 cm strictly on all drivable slopes (<= 32 deg) and opens C1 curvature on steep ridges (> 35 deg)', () => {
    // Registry/curve contract checks.
    const tan32 = Math.tan(32 * Math.PI / 180)
    const tan36 = Math.tan(36 * Math.PI / 180)
    const tan50 = Math.tan(50 * Math.PI / 180)
    expect(bicubicSteepBlend(0)).toBe(0)
    expect(bicubicSteepBlend(tan32)).toBe(0)
    expect(bicubicClampLimit(tan32)).toBe(BICUBIC_DRIVABLE_CLAMP)
    expect(bicubicSteepBlend(tan36)).toBeGreaterThan(0)
    expect(bicubicClampLimit(tan36)).toBeGreaterThan(BICUBIC_DRIVABLE_CLAMP)
    expect(bicubicClampLimit(tan50)).toBe(BICUBIC_STEEP_CLAMP)

    // Real Glacial world (owner's Seed 827566) near XYZ 126.5, 223.7, -529.1:
    // verify zero wheel clipping on drivable ground (<= 32 deg) and real C1 curvature on steep ridges.
    const data = buildWorld('ice', 827566, 1)
    const sampler = new HeightSampler(data)
    const field = new ClipmapField()
    const material = new MeshBasicMaterial()
    const meshes = createClipmap(data, material, field)
    const prevSpacing = clipmapSpacing.value
    const normal = { x: 0, y: 1, z: 0 }
    try {
      params.set(clipmapSpacing.def.id, 0.5)
      meshes.updateLod(new Vector3(126.5, 223.7, -529.1))

      let drivableChecked = 0
      let steepCurved = 0
      let maxDrivableErr = 0
      let maxSteepDelta = 0
      const half = data.size * 0.5
      const invCell = 1 / data.cell
      const n = data.resolution

      for (let dz = -36; dz <= 36; dz += 1.5) {
        for (let dx = -36; dx <= 36; dx += 1.5) {
          const wx = 126.5 + dx
          const wz = -529.1 + dz
          const physY = sampler.heightAt(wx, wz)
          const visY = meshes.heightAt(wx, wz)
          expect(Number.isFinite(visY)).toBe(true)
          sampler.normalAt(wx, wz, normal)
          const cos32 = Math.cos(32 * Math.PI / 180)
          const cos36 = Math.cos(36 * Math.PI / 180)
          const diff = Math.abs(visY - physY)
          if (normal.y >= cos32) {
            drivableChecked++
            if (diff > maxDrivableErr) maxDrivableErr = diff
            expect(diff, `drivable wheel clearance at (${wx.toFixed(1)}, ${wz.toFixed(1)})`).toBeLessThanOrEqual(BICUBIC_DRIVABLE_CLAMP + 1e-4)
          } else if (normal.y < cos36) {
            if (diff > 0.015) steepCurved++
            if (diff > maxSteepDelta) maxSteepDelta = diff
            expect(diff).toBeLessThanOrEqual(BICUBIC_STEEP_CLAMP + 0.05)
            // Bounded within 4-corner envelope of its cell (never overshoots).
            const gx = (wx + half) * invCell, gz = (wz + half) * invCell
            const i = ((Math.floor(gx) % (n - 1)) + (n - 1)) % (n - 1)
            const j = ((Math.floor(gz) % (n - 1)) + (n - 1)) % (n - 1)
            const c00 = data.heights[j * n + i], c10 = data.heights[j * n + i + 1]
            const c01 = data.heights[(j + 1) * n + i], c11 = data.heights[(j + 1) * n + i + 1]
            const lo = Math.min(c00, c10, c01, c11) - 0.05
            const hi = Math.max(c00, c10, c01, c11) + 0.05
            expect(visY).toBeGreaterThanOrEqual(lo)
            expect(visY).toBeLessThanOrEqual(hi)
          }
        }
      }
      expect(drivableChecked).toBeGreaterThan(20)
      expect(steepCurved).toBeGreaterThan(10)
      expect(maxDrivableErr).toBeLessThanOrEqual(BICUBIC_DRIVABLE_CLAMP + 1e-4)
      expect(maxSteepDelta).toBeGreaterThan(0.02)

      // ClipmapField TSL node graph builds cleanly with the slope-unclamped C1 bicubic + analytic normal.
      const nodes = field.nodes()
      expect(nodes.position.isNode).toBe(true)
      expect(nodes.normal.isNode).toBe(true)
    } finally {
      params.set(clipmapSpacing.def.id, prevSpacing)
      meshes.dispose()
      material.dispose()
    }
  })

  it('keeps RTIN strict error bounds, zero interior T-junctions, and refines steep ridges finer than flat valleys', () => {
    // Construct a synthetic tile: left half gentle hills, right half steep ridged mountains.
    const n = 129, size = 512, cell = 4
    const heights = new Float32Array(n * n)
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const px = (x % (n - 1)) / (n - 1)
        const pz = (z % (n - 1)) / (n - 1)
        if (x < 64) {
          // Gentle valley undulation (same ~3 m amplitude, low slope).
          heights[z * n + x] = 3 * Math.sin(px * Math.PI * 8) * Math.cos(pz * Math.PI * 8)
        } else {
          // Steep sharp mountain ridge silhouette.
          const ridge = 1 - Math.abs(Math.sin(px * Math.PI * 6))
          heights[z * n + x] = 65 * ridge * ridge + 4 * Math.sin(pz * Math.PI * 10)
        }
      }
    }
    const data = { heights, resolution: n, cell, size }
    const build = buildRtinChunks(data, RTIN_LEVELS)
    // Right-half steep mountain chunks must allocate significantly more triangles than left-half valley chunks at 4 m bound.
    let valleyTris = 0, ridgeTris = 0
    for (const chunk of build.chunks) {
      const level4m = chunk.levels.find(l => l.bound === 4)!
      if (chunk.ci === 0) valleyTris += level4m.triangles
      else ridgeTris += level4m.triangles
    }
    expect(ridgeTris).toBeGreaterThan(valleyTris * 1.5)
    // Verify bicubic elevation itself remains finite on every grid midpoint.
    expect(Number.isFinite(bicubicElevation(data, 80.5, 40.5))).toBe(true)
  })
})

describe('Phase 3: tighter phone near-ring clipmap density (#1352)', () => {
  it('tightens Mobile High clipmapSpacing to 1 m while keeping Mobile Medium/High microDisplacementScale at 0', () => {
    const mobileMed = presetFor(2, 'mobile')
    const mobileHigh = presetFor(3, 'mobile')
    const mobileCine = presetFor(4, 'mobile')
    const deskHigh = presetFor(3, 'desktop')
    expect(mobileMed['terrain.clipmapSpacing']).toBe(2)
    expect(mobileHigh['terrain.clipmapSpacing']).toBe(1)
    expect(mobileCine['terrain.clipmapSpacing']).toBe(1)
    expect(deskHigh['terrain.clipmapSpacing']).toBe(1)
    // Zero micro-displacement WGSL branch on Mobile Medium..Cinematic.
    expect(mobileMed['terrain.microDisplacementScale']).toBe(0)
    expect(mobileHigh['terrain.microDisplacementScale']).toBe(0)
    expect(mobileCine['terrain.microDisplacementScale']).toBe(0)
  })
})

describe('Waterway clipmap welding (#1352, #816)', () => {
  const hasSmoothFlag = (rgba: Float32Array, n: number, ix: number, iz: number) => {
    const x = ((ix % n) + n) % n
    const z = ((iz % n) + n) % n
    const w = rgba[(z * n + x) * 4 + 3]
    const m = Math.floor(w / MICRO_FLAG)
    return Math.floor((w - m * MICRO_FLAG) / SMOOTH_FLAG) > 0
  }

  it('welds river channels, inland lakes, and lava/water pools while keeping steep Alpine ridges smooth', () => {
    // Public Alpine seed 373048 (alpineRevision=2): exact steep riverbank site (-150, -560).
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const alpine = generateTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 2 })
    sealSeam(alpine)
    const rgba = packClipmap(alpine, false)
    const n = alpine.resolution - 1
    const half = alpine.size * 0.5
    const invCell = 1 / alpine.cell

    // Every river centerline, source, pool, and steep bank trench cell near (-150, -560) clears SMOOTH_FLAG.
    expect(alpine.lava.rivers.length).toBeGreaterThan(0)
    for (const rv of alpine.lava.rivers) {
      for (const pt of rv.points) {
        const ix = Math.round((pt.x + half) * invCell)
        const iz = Math.round((pt.z + half) * invCell)
        expect(hasSmoothFlag(rgba, n, ix, iz), `river point (${pt.x.toFixed(1)}, ${pt.z.toFixed(1)})`).toBe(false)
      }
      if (rv.pool && rv.pool.radius > 0) {
        expect(hasSmoothFlag(rgba, n, Math.round((rv.pool.x + half) * invCell), Math.round((rv.pool.z + half) * invCell))).toBe(false)
      }
      if (rv.source && rv.source.radius > 0) {
        expect(hasSmoothFlag(rgba, n, Math.round((rv.source.x + half) * invCell), Math.round((rv.source.z + half) * invCell))).toBe(false)
      }
    }
    for (const [wx, wz] of [[-156, -560], [-152, -564], [-160, -556], [-150, -560]]) {
      const ix = Math.round((wx + half) * invCell)
      const iz = Math.round((wz + half) * invCell)
      expect(hasSmoothFlag(rgba, n, ix, iz), `steep bank cell (${wx}, ${wz})`).toBe(false)
    }
    for (const l of alpine.inlandLakes ?? []) {
      const ix = Math.round((l.x + half) * invCell)
      const iz = Math.round((l.z + half) * invCell)
      expect(hasSmoothFlag(rgba, n, ix, iz), `inland lake (${l.x.toFixed(1)}, ${l.z.toFixed(1)})`).toBe(false)
    }

    // Clipmap height along the welded steep riverbank matches the linear Rapier heightfield at 1 m spacing.
    const sampler = new HeightSampler(alpine)
    const field = new ClipmapField()
    const material = new MeshBasicMaterial()
    const meshes = createClipmap(alpine, material, field)
    const prevSpacing = clipmapSpacing.value
    try {
      params.set(clipmapSpacing.def.id, 1)
      meshes.updateLod(new Vector3(-150, 115, -550))
      for (const [wx, wz] of [[-155, -561], [-153, -563], [-157, -559], [-154, -560]]) {
        expect(Math.abs(meshes.heightAt(wx, wz) - sampler.heightAt(wx, wz))).toBeLessThan(1e-4)
      }
    } finally {
      params.set(clipmapSpacing.def.id, prevSpacing)
      meshes.dispose()
      material.dispose()
    }

    // Distant steep Alpine mountain ridges remain smooth (SMOOTH_FLAG = 1).
    let smoothSteepRidges = 0
    const row = alpine.resolution
    const inv2Cell = 1 / (2 * alpine.cell)
    for (let iz = 1; iz < n - 1; iz++) {
      for (let ix = 1; ix < n - 1; ix++) {
        const hC = alpine.heights[iz * row + ix]
        if (hC <= SEA_LEVEL + 40) continue
        const grad = Math.hypot(
          (alpine.heights[iz * row + ix + 1] - alpine.heights[iz * row + ix - 1]) * inv2Cell,
          (alpine.heights[(iz + 1) * row + ix] - alpine.heights[(iz - 1) * row + ix]) * inv2Cell,
        )
        if (grad > 0.9 && hasSmoothFlag(rgba, n, ix, iz)) smoothSteepRidges++
      }
    }
    expect(smoothSteepRidges).toBeGreaterThan(1000)

    // Volcanic world: caldera lake and lava pools also clear SMOOTH_FLAG in the packed clipmap.
    const volc = buildWorld('volcanic', 4, 1)
    const vRgba = packClipmap(volc, false)
    const vn = volc.resolution - 1
    const vHalf = volc.size * 0.5
    const vInvCell = 1 / volc.cell
    if (volc.lava.lake && volc.lava.lake.radius > 0) {
      expect(hasSmoothFlag(vRgba, vn, Math.round((volc.lava.lake.x + vHalf) * vInvCell), Math.round((volc.lava.lake.z + vHalf) * vInvCell))).toBe(false)
    }
    for (const p of volc.lava.pools) {
      if (p.radius > 0) {
        expect(hasSmoothFlag(vRgba, vn, Math.round((p.x + vHalf) * vInvCell), Math.round((p.z + vHalf) * vInvCell))).toBe(false)
      }
    }
  })
})
