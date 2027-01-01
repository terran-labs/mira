/**
 * Wave 45C / 46D bit-exact acceleration of terrain clipmap packing, collider heightfield
 * transpose, relief exclusions, and forest pass (#151).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { alpineValleyActive } from '../../src/world/terrain/alpineValley'
import { archPierPositions } from '../../src/world/terrain/archLayout'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { fireSoilGrid } from '../../src/world/terrain/fireSoil'
import { bakeCanopyCover, packRoadCanopy } from '../../src/world/terrain/canopyCover'
import { ClipmapField, SMOOTH_FLAG, packClipmap } from '../../src/world/terrain/clipmapField'
import { MICRO_FLAG, reliefExclusions } from '../../src/world/terrain/clipmapMicro'
import { COLLIDER_MARGIN, createTerrainCollider, heightfieldDesc } from '../../src/world/terrain/collider'
import { MAX_TREES, MIN_PLANT_HEIGHT, ROAD_CLEARANCE, SPECIES, TREE_STRIDE, desertCactusShare, forestPass, onCliffFace } from '../../src/world/terrain/forest'
import { SPAWN_BLEND_RADIUS, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { crownReach, hasGlassCrown } from '../../src/world/terrain/massif'
import { fbm, hash2, smoothstep, subSeed } from '../../src/world/terrain/noise'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { PAD_VEGETATION_CLEAR } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { permitsRoot } from '../../src/world/terrain/surface'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { KIND_ALPINE, KIND_DESERT, currentTerrainSettings } from '../../src/world/terrain/settings'
import { PAD_SURFACE_RADIUS } from '../../src/world/terrain/roadConstants'
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'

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
  const canopy = bakeCanopyCover(data)
  const soil = data.settings.look === 0 ? fireSoilGrid(data) : null
  const twoCell = 2 * data.cell, rangeM1 = 1023, halfOffset = 0.5 * rangeM1
  const cell = data.cell, halfSize = data.size * 0.5, invCell = 1 / cell
  const v = data.layout.volcano
  const rim = hasGlassCrown(data.layout, data.settings) ? crownReach(v) + twoCell : -1
  const waterWelded = new Uint8Array(n * n)
  const markDisk = (wx: number, wz: number, radius: number) => {
    const cx = (wx + halfSize) * invCell, cz = (wz + halfSize) * invCell
    const r = radius * invCell, r2 = r * r
    for (let iz = Math.floor(cz - r); iz <= Math.ceil(cz + r); iz++) {
      const dz = iz - cz
      if (dz * dz > r2) continue
      const z = ((iz % n) + n) % n
      for (let ix = Math.floor(cx - r); ix <= Math.ceil(cx + r); ix++) {
        const dx = ix - cx
        if (dx * dx + dz * dz <= r2) waterWelded[z * n + (((ix % n) + n) % n)] = 1
      }
    }
  }
  const markSeg = (ax: number, az: number, bx: number, bz: number, radius: number) => {
    const gax = (ax + halfSize) * invCell, gaz = (az + halfSize) * invCell
    const gbx = (bx + halfSize) * invCell, gbz = (bz + halfSize) * invCell
    const r = radius * invCell, r2 = r * r
    const dx = gbx - gax, dz = gbz - gaz, len2 = dx * dx + dz * dz
    for (let iz = Math.floor(Math.min(gaz, gbz) - r); iz <= Math.ceil(Math.max(gaz, gbz) + r); iz++) {
      const z = ((iz % n) + n) % n
      const pz = iz - gaz
      for (let ix = Math.floor(Math.min(gax, gbx) - r); ix <= Math.ceil(Math.max(gax, gbx) + r); ix++) {
        const px = ix - gax
        const t = len2 > 1e-9 ? Math.max(0, Math.min(1, (px * dx + pz * dz) / len2)) : 0
        const qx = px - dx * t, qz = pz - dz * t
        if (qx * qx + qz * qz <= r2) waterWelded[z * n + (((ix % n) + n) % n)] = 1
      }
    }
  }
  const maxSpan = data.size * 0.25
  for (const rv of data.lava?.rivers ?? []) {
    const rw = rv.width * 0.5 + 8
    const pts = rv.points
    if (pts.length === 1) markDisk(pts[0].x, pts[0].z, rw)
    else for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]
      if (Math.abs(b.x - a.x) > maxSpan || Math.abs(b.z - a.z) > maxSpan) { markDisk(a.x, a.z, rw); markDisk(b.x, b.z, rw) }
      else markSeg(a.x, a.z, b.x, b.z, rw)
    }
    if (rv.pool && rv.pool.radius > 0) markDisk(rv.pool.x, rv.pool.z, rv.pool.radius + 8)
    if (rv.source && rv.source.radius > 0) markDisk(rv.source.x, rv.source.z, rv.source.radius + 8)
  }
  for (const l of data.inlandLakes ?? []) if (l.radius > 0) markDisk(l.x, l.z, l.radius + 10)
  if (data.lava?.lake && data.lava.lake.radius > 0) markDisk(data.lava.lake.x, data.lava.lake.z, data.lava.lake.radius + 10)
  for (const p of data.lava?.pools ?? []) if (p.radius > 0) markDisk(p.x, p.z, p.radius + 8)
  for (let z = 0; z < n; z++) {
    const zRow = z * row
    const zmRow = (z === 0 ? n - 1 : z - 1) * row
    const zpRow = (z === n - 1 ? 0 : z + 1) * row
    const zN = z * n
    for (let x = 0; x < n; x++) {
      const i = zRow + x, k = 4 * (zN + x)
      rgba[k] = heights[i]
      rgba[k + 1] = volcanic[i]
      rgba[k + 2] = packRoadCanopy(roadDist[i], soil ? soil.corner(x, z) : canopy ? canopy[zN + x] : 0)
      const xm = x === 0 ? n - 1 : x - 1
      const xp = x === n - 1 ? 0 : x + 1
      const nx = heights[zRow + xm] - heights[zRow + xp]
      const nz = heights[zmRow + x] - heights[zpRow + x]
      const norm = Math.abs(nx) + twoCell + Math.abs(nz)
      const halfScale = (0.5 / norm) * rangeM1
      const radius = Math.hypot(x * data.cell - data.size / 2 - v.x, z * data.cell - data.size / 2 - v.z)
      // Glass ridge lips stay on their collision planes, including the relief exclusion around each lip.
      const glass = data.fireShelves !== undefined && volcanic[i] > 0.5
      const smooth = !glass && roadDist[i] > 20 && radius > rim && waterWelded[zN + x] === 0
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

/** Exact pre-45C reference forestPass for side-by-side bit-exact parity testing. */
function referenceForestPass(data: TerrainData): Float32Array {
  const SPACING = 9
  const D = 0.7071067811865476
  const DIRS = [[1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D]] as const
  const unit = (bits: number) => (bits & 1023) / 1023
  const nearSea = (s: HeightSampler, x: number, z: number, r: number): boolean => {
    const halfR = r * 0.5
    for (let i = 0; i < DIRS.length; i++) {
      const dir = DIRS[i], dx = dir[0], dz = dir[1]
      if (s.heightAt(x + dx * r, z + dz * r) < 0.5) return true
      if (s.heightAt(x + dx * halfR, z + dz * halfR) < 0.5) return true
    }
    return false
  }
  const riverEdgeDistance = (x: number, z: number, within: number): number => {
    let best = Infinity
    const rivers = data.lava.rivers
    for (let i = 0; i < rivers.length; i++) {
      const r = rivers[i], b = r.bounds
      if (x < b.minX - within || x > b.maxX + within || z < b.minZ - within || z > b.maxZ + within) continue
      const halfW = r.width * 0.5
      const cap = (best < within ? best : within) + halfW
      const d = distanceToPolylineCapped(r.points, false, x, z, cap) - halfW
      if (d < best) best = d
    }
    return best
  }
  const cover = data.settings.treeCover
  const look = Math.round(data.settings.look)
  if (alpineValleyActive(data) || !(cover > 0) || look === 7 || look === 9) return new Float32Array(0)
  const kind = data.settings.kind
  const occupancy = structuralOccupancy(data)
  const L = data.layout
  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 70)
  const maskSeed = subSeed(data.seed, 71)
  const worldSize = data.size, half = worldSize * 0.5, invCell = 1 / data.cell
  const treeLine = L.summitHeight * 0.3, treeLineLow = treeLine * 0.7
  const lake = data.lava.lake, monument = data.monument
  const monR2 = monument ? (monument.radius + 6) * (monument.radius + 6) : 0
  const lakeSurfacePad = lake ? lake.surface + 0.8 : 0
  const lakeOasisR2 = lake ? (lake.radius + 45) * (lake.radius + 45) : 0
  const lakeEdgeR2 = lake ? (lake.radius + 5) * (lake.radius + 5) : 0
  const caves = (data.caves ?? []).map(c => ({ x: c.x, z: c.z, r2: c.clearRadius * c.clearRadius }))
  for (const sb of data.spaceBases ?? []) {
    if (sb.featured) caves.push({ x: sb.featured.x, z: sb.featured.z, r2: 36 * 36 })
    for (const d of spaceBaseDiscs(sb)) caves.push({ x: d.x, z: d.z, r2: (d.r + 6) ** 2 })
  }
  const archPiers: { x: number; z: number; pr2: number }[] = []
  for (const a of data.arches ?? []) {
    const pr2 = (a.pierRadius + 4) * (a.pierRadius + 4)
    for (const pier of archPierPositions(a)) archPiers.push({ x: pier.x, z: pier.z, pr2 })
  }
  const n = { x: 0, y: 0, z: 0 }
  const out: number[] = []
  const cells = Math.floor(worldSize / SPACING)
  const reachSq = (L.islandRadius * 1.25) ** 2
  const edge0 = 0.62 - cover * 1.1
  const sparse = cover * 2
  const desertOasisRoll = 0.5 * sparse, desertPalmRoll = 0.55 * sparse, desertCactusPick = 0.03 * sparse
  const volcRiverRoll = 0.35 * sparse, volcShoreRoll = 0.22 * sparse, volcSnagPick = 0.02 * sparse
  const padR2 = Math.max(SPAWN_BLEND_RADIUS * 0.6, PAD_VEGETATION_CLEAR + 6) ** 2
  const spawns = L.spawns
  const pools = data.lava.pools.map(p => ({ x: p.x, z: p.z, r2: (p.radius + 4) ** 2 }))

  for (let cz = 0; cz < cells && out.length < MAX_TREES * TREE_STRIDE; cz++) {
    for (let cx = 0; cx < cells; cx++) {
      const h = hash2(cx, cz, seed)
      const x = -half + (cx + 0.15 + 0.7 * unit(h)) * SPACING
      const z = -half + (cz + 0.15 + 0.7 * unit(h >>> 10)) * SPACING
      if (x * x + z * z > reachSq) continue
      const y = s.heightAt(x, z)
      if (y < MIN_PLANT_HEIGHT) continue
      if (kind === KIND_ALPINE && y > treeLine) continue
      if (monument) {
        let mdx = x - monument.x
        if (mdx > half) mdx -= worldSize; else if (mdx < -half) mdx += worldSize
        let mdz = z - monument.z
        if (mdz > half) mdz -= worldSize; else if (mdz < -half) mdz += worldSize
        if (mdx * mdx + mdz * mdz < monR2) continue
      }
      if (nearCavern(data, x, z, 17)) continue
      let inCave = false
      for (let ci = 0; ci < caves.length; ci++) {
        const c = caves[ci]
        let cdx = x - c.x
        if (cdx > half) cdx -= worldSize; else if (cdx < -half) cdx += worldSize
        let cdz = z - c.z
        if (cdz > half) cdz -= worldSize; else if (cdz < -half) cdz += worldSize
        if (cdx * cdx + cdz * cdz < c.r2) { inCave = true; break }
      }
      if (inCave) continue
      let inPier = false
      for (let pi = 0; pi < archPiers.length; pi++) {
        const pier = archPiers[pi]
        let adx = x - pier.x
        if (adx > half) adx -= worldSize; else if (adx < -half) adx += worldSize
        let adz = z - pier.z
        if (adz > half) adz -= worldSize; else if (adz < -half) adz += worldSize
        if (adx * adx + adz * adz < pier.pr2) { inPier = true; break }
      }
      if (inPier) continue
      const h2 = hash2(cx, cz, seed + 1)
      const roll = unit(h >>> 20)
      const pick = unit(h2 >>> 10)
      let species = -1, minNormal = 0.86, respectVolcanic = true
      if (kind === KIND_ALPINE) {
        const yFactor = smoothstep(treeLine, treeLineLow, y)
        if (roll >= yFactor && pick >= 0.07) continue
        const m = fbm(x * 0.0035, z * 0.0035, maskSeed, 2)
        const chance = smoothstep(edge0, edge0 + 0.22, m) * yFactor
        if (roll < chance) {
          const lowland = y < 28 && pick < 0.75 && nearSea(s, x, z, 110)
          species = lowland ? SPECIES.broadleaf : SPECIES.conifer
        } else if (pick < 0.07 * (1 - chance)) {
          species = SPECIES.bush
          minNormal = 0.8
        } else continue
      } else if (kind === KIND_DESERT) {
        const oasis = lake !== null && y > lakeSurfacePad &&
          (x - lake.x) * (x - lake.x) + (z - lake.z) * (z - lake.z) < lakeOasisR2
        if (oasis) {
          if (roll >= desertOasisRoll) continue
          species = SPECIES.palm
        } else {
          if (y > treeLine) continue
          if (y < 22 && roll < desertPalmRoll && fbm(x * 0.012, z * 0.012, maskSeed, 2) > 0.05 && nearSea(s, x, z, 60)) species = SPECIES.palm
          // #763: the plains keep the cactus chance by habitat (forest.ts desertCactusShare).
          else if (pick < desertCactusPick && pick < desertCactusPick * desertCactusShare(data, x, z, half, invCell)) species = SPECIES.cactus
          else continue
        }
      } else {
        if (roll >= volcRiverRoll && !(y < treeLine && pick < volcSnagPick)) continue
        const river = riverEdgeDistance(x, z, 20)
        if (river < 3) continue
        if (river < 18 && roll < volcRiverRoll) {
          species = SPECIES.crystal; respectVolcanic = false; minNormal = 0.8
        } else if (y < 14 && roll < volcShoreRoll && nearSea(s, x, z, 36)) {
          species = SPECIES.crystal; minNormal = 0.8
        } else if (y < treeLine && pick < volcSnagPick) {
          species = SPECIES.snag
        } else continue
      }
      if (s.normalAt(x, z, n).y < minNormal) continue
      const i = Math.round((z + half) * invCell) * data.resolution + Math.round((x + half) * invCell)
      if (data.roadDist[i] < ROAD_CLEARANCE) continue
      if (respectVolcanic && data.volcanic[i] > 0.75) continue
      if (species !== SPECIES.crystal && !permitsRoot(s, x, z)) continue
      if (lake && y < lakeSurfacePad && (x - lake.x) ** 2 + (z - lake.z) ** 2 < lakeEdgeR2) continue
      let clear = true
      for (let si = 0; si < spawns.length; si++) {
        const p = spawns[si]
        let dx = x - p.x
        if (dx > half) dx -= worldSize; else if (dx < -half) dx += worldSize
        let dz = z - p.z
        if (dz > half) dz -= worldSize; else if (dz < -half) dz += worldSize
        if (dx * dx + dz * dz < padR2) { clear = false; break }
      }
      if (!clear) continue
      for (let pi = 0; pi < pools.length; pi++) {
        const p = pools[pi]
        if ((x - p.x) ** 2 + (z - p.z) ** 2 < p.r2) { clear = false; break }
      }
      if (!clear) continue
      if (species !== SPECIES.crystal && riverEdgeDistance(x, z, 6) < 4) continue
      const scale = 0.6 + unit(h2)
      if (occupancy.overlaps(x, z, scale * SceneryCatalog.tree.radius, SceneryCatalog.tree.clearance)) continue
      out.push(x, y, z, scale, species)
      if (out.length >= MAX_TREES * TREE_STRIDE) break
    }
  }
  // #917: the shipped pass takes trees off cliff faces after placement; the reference does the same.
  const culled: number[] = []
  for (let at = 0; at < out.length; at += TREE_STRIDE) {
    if (!onCliffFace((px, pz) => s.heightAt(px, pz), out[at], out[at + 1], out[at + 2])) culled.push(...out.slice(at, at + TREE_STRIDE))
  }
  return new Float32Array(culled)
}

describe('Wave 45C/46D clipmap, collider, and forest bit-exact acceleration (#151)', () => {
  const saved = params.snapshot('all')

  afterEach(() => {
    params.applySnapshot(saved)
    applyPlanet('archipelago', 4)
  })

  it('produces bit-exact heightfieldDesc transpose and zero WASM or JS shape aliasing in createTerrainCollider', async () => {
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

    // createTerrainCollider calls clearShapeCache() so neither WASM nor collider.shape.heights aliases scratchCols.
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

      const lowHeights = (colLow.shape as RAPIER.Heightfield).heights
      const highHeights = (colHigh.shape as RAPIER.Heightfield).heights
      expect(lowHeights[0]).toBe(10)
      expect(highHeights[0]).toBe(42)
      expect(lowHeights).not.toBe(highHeights)
    } finally {
      world.free()
    }
  })

  it('produces bit-exact reliefExclusions, packClipmap, and fused ClipmapField.relief across river worlds, non-pow2 grids, and unsealed seam maxima', () => {
    // The reference packer knows neither cave mouths nor a base's paved ground.
    const plain = { caves: 0, spaceBases: 0 }
    for (const planet of ['archipelago', 'volcanic', 'alpine'] as const) {
      applyPlanet(planet, 4)
      const data = generateTerrain(4, { ...currentTerrainSettings(), ...plain }, { resolution: 129 })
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

    // Non-power-of-two grid (resolution: 51 -> n = 50) exercises the non-pow2 modulo branches.
    applyPlanet('volcanic', 4)
    const nonPow2 = generateTerrain(4, { ...currentTerrainSettings(), ...plain }, { resolution: 51 })
    expect(nonPow2.resolution - 1).toBe(50)
    expect(reliefExclusions(nonPow2), 'non-pow2 reliefExclusions').toEqual(referenceReliefExclusions(nonPow2))
    const expectedNonPow2 = referencePackClipmapNoCavity(nonPow2)
    expect(packClipmap(nonPow2, false), 'non-pow2 packClipmap').toEqual(expectedNonPow2.rgba)
    const nonPow2Field = new ClipmapField()
    try {
      nonPow2Field.update(nonPow2)
      expect(nonPow2Field.relief).toBe(expectedNonPow2.relief)
    } finally {
      nonPow2Field.dispose()
    }

    // Verify fused relief scan still catches an unsealed seam maximum on row n or col n.
    applyPlanet('archipelago', 4)
    const unsealed = generateTerrain(4, { ...currentTerrainSettings(), ...plain }, { resolution: 65 })
    unsealed.heights[unsealed.resolution * (unsealed.resolution - 1) + 7] = 987.5
    const field = new ClipmapField()
    try {
      field.update(unsealed)
      expect(field.relief).toBe(987.5)
    } finally {
      field.dispose()
    }
  })

  it('matches pre-45C referenceForestPass bit-for-bit across Alpine, Desert, and Volcanic biomes', () => {
    for (const planet of ['alpine', 'desert', 'volcanic', 'obsidian'] as const) {
      applyPlanet(planet, 4)
      const data = generateTerrain(4, { ...currentTerrainSettings(), treeCover: 0.5 }, { resolution: 129 })
      const expected = referenceForestPass(data)
      data.trees = new Float32Array(0)
      forestPass.run(data)
      expect(data.trees, `${planet} forestPass vs reference`).toEqual(expected)
      expect(data.trees.length % 5).toBe(0)
      expect(data.trees.length, `${planet} trees`).toBeGreaterThan(0)
    }
  })
})
