/**
 * Sharp fractured dark basaltic float rocks and crater boulder fields on Mars (issue 486).
 *
 * 100% procedural instanced geometry and TSL material:
 *  - Two angular rock archetypes (fractured blocky basalt slab + wind-faceted ventifact ridge),
 *    sculpted with deterministic planar fracture cuts so edges catch low Martian sunlight cleanly.
 *  - Discrete fine/coarse spatial LOD blocks (`64 m` cells, `60 m` fine / `260 m` far cutoff),
 *    `freezeMatrix`, `markStaticCurveTree`, `applyCurve`, `skipInNormalsPrePass`, zero bitmaps,
 *    zero `DynamicDrawUsage`, and covered `precompileMeshes()` for zero late shader builds.
 *  - Dust-mantled warm iron-oxide ochre upper faces contrasting with fractured charcoal basalt
 *    lower/steep wind-scoured facets (`~0.92` matte dust vs `~0.58` basalt glint).
 *  - Solid Rapier static colliders and bot obstacle entries for large boulders (`solid === true`),
 *    strictly cleared when `terrain.marsRealism === 0` or on non-Mars worlds.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, cameraPosition, cameraViewMatrix, color, float, max, mix, normalView, normalWorld, positionView, positionWorld, smoothstep as nodeSmoothstep, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import RAPIER from '@dimforge/rapier3d-compat'
import { effectiveSubsystemCeiling } from '../../core/captureLimits'
import type { System } from '../../core/Game'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import { enableF16, fastNoise3, useShaderF16 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { params } from '../../../shared/params'
import { terrainMarsRealism } from '../../../shared/previewParams'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import {
  MARS_BASALT_ROUGHNESS, MARS_COLORS, MARS_DUST_ROUGHNESS,
} from './marsRegolith'
import { MARS_ROCK_SKIRT_DEPTH, type MarsRock, plantMarsRocks } from './marsRockLayout'
import type { HeightSampler } from './sampler'
import type { TerrainStaticObstacle } from '../Terrain'
import { nearCavern } from './caves/cavernLayout'
import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import { hash2, lerp, perlin, smoothstep, subSeed } from './noise'
import { ensureTerrainPbrPackLoaded, onPbrRocksReady, onTerrainPbrStateChange, pbrBoulderSurface, pbrPackVersion, pbrRocksActive } from './pbrTerrainPacks'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { SceneryOccupancy, structuralOccupancy } from './sceneryOccupancy'
import { sierraBasinFrame } from './glacialBasinFrame'
import { recordSierraErraticContacts } from './sceneryFootprints'
import { sierraPad, sierraWorldPoint } from './forestLayout'
import { ShoreBoulders } from './ShoreBoulders'
import { arrivalLaneClears, plantShoreBoulders } from './shoreBoulderLayout'
import { hasBasaltRegolith, hasGlacialBasin } from './worldTraits'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const ROCK_BLOCK = 64
const INV_ROCK_BLOCK = 1 / ROCK_BLOCK
const ROCK_NEAR = 60
const ROCK_FAR = 260
const ROCK_NEAR_SQ = ROCK_NEAR * ROCK_NEAR
const ROCK_FAR_SQ = ROCK_FAR * ROCK_FAR

const marsLinH = (hex: number): string => {
  const c = new THREE.Color(hex)
  return `vec3<f16>(${c.r.toFixed(5)}h, ${c.g.toFixed(5)}h, ${c.b.toFixed(5)}h)`
}

const marsRockSurfaceF16 = wgslFn(`
fn marsRockSurfaceF16(broad : f32, micro : f32, ny : f32, strata : f32) -> vec4<f32> {
  let b = f16(broad);
  let m = f16(micro);
  let st = f16(strata);
  let darkBasalt = mix(${marsLinH(0x231c1b)}, ${marsLinH(0x4d3c34)}, b * 0.58h + m * 0.27h + st * 0.15h);
  let ironBand = mix(darkBasalt, ${marsLinH(MARS_COLORS.hematiteBed)}, smoothstep(0.52h, 0.88h, st) * 0.34h);
  let dustMask = smoothstep(0.28h, 0.76h, f16(ny) + (b - 0.5h) * 0.26h + (m - 0.5h) * 0.14h);
  let ochreDust = mix(${marsLinH(0x9a522e)}, ${marsLinH(MARS_COLORS.ochreCrest)}, b * 0.55h + 0.28h);
  let col = mix(ironBand, ochreDust, dustMask * 0.86h);
  let rough = clamp(mix(${MARS_BASALT_ROUGHNESS.toFixed(4)}h - 0.04h + (m - 0.5h) * 0.14h, ${MARS_DUST_ROUGHNESS.toFixed(4)}h, dustMask * 0.88h), 0.50h, 0.96h);
  return vec4<f32>(vec3<f32>(col), f32(rough));
}
`)

interface FracturePlane {
  nx: number
  ny: number
  nz: number
  d: number
}

function makePlanes(raw: readonly [number, number, number, number][]): FracturePlane[] {
  return raw.map(([x, y, z, d]) => {
    const inv = 1 / Math.hypot(x, y, z)
    return { nx: x * inv, ny: y * inv, nz: z * inv, d }
  })
}

/**
 * Deterministic planar fracture cuts for the two Martian basalt archetypes:
 *  - 0: blocky angular fractured basalt slab (flat top cleavage + steep angular sides)
 *  - 1: wind-faceted ventifact ridge (sharp keel crest + bevelled wind-scoured facets)
 */
const SLAB_PLANES = makePlanes([
  [0.12, 0.97, -0.16, 0.74],
  [-0.24, 0.82, 0.34, 0.79],
  [0.90, 0.22, 0.24, 0.78],
  [-0.86, 0.28, -0.28, 0.76],
  [0.22, 0.24, 0.92, 0.75],
  [-0.26, 0.20, -0.90, 0.79],
  [0.64, 0.54, -0.54, 0.82],
  [-0.60, 0.50, 0.58, 0.80],
  [0.44, 0.68, 0.58, 0.84],
])

const VENTIFACT_PLANES = makePlanes([
  [0.54, 0.78, 0.12, 0.69],
  [-0.56, 0.74, -0.16, 0.68],
  [0.16, 0.68, 0.70, 0.74],
  [-0.14, 0.66, -0.72, 0.73],
  [0.94, 0.14, -0.26, 0.80],
  [-0.92, 0.16, 0.30, 0.78],
  [0.30, 0.18, 0.90, 0.79],
  [-0.34, 0.20, -0.88, 0.77],
])

/**
 * Build an angular wind-faceted Martian basalt polyhedron with welded smooth vertex normals
 * (`mergeVertices`, obeying `docs/ART-STYLE.md` zero-flat-facet rule). Deterministic planar
 * fracture cuts with tight bevel transitions carve flat cleavage faces and sharp wind-scoured
 * ventifact ridges without low-poly triangle facets, and a buried base skirt (`-0.55`) prevents
 * any underside gap on talus slopes.
 */
export function buildMarsRockGeometry(variant: 0 | 1, detail: 1 | 3): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  const g = mergeVertices(raw, 1e-4)
  raw.dispose()

  const planes = variant === 0 ? SLAB_PLANES : VENTIFACT_PLANES
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i)
    let y = pos.getY(i)
    let z = pos.getZ(i)
    // Multi-frequency weathered rock asymmetry before fracture plane cuts.
    const asym = 1
      + 0.13 * Math.sin(x * 2.7 + z * 1.9 + variant * 1.3)
      + 0.09 * Math.cos(y * 3.2 - x * 2.1 + variant * 2.4)
      + 0.04 * Math.sin(x * 5.3 - y * 4.7 + z * 3.9)
    x *= asym
    y *= asym
    z *= asym

    // Tight smooth-bevelled planar fracture half-space cuts: crisp angular basalt cleavage faces
    // with welded smooth vertex normals and zero flat-faceted polygon edges.
    for (let k = 0; k < planes.length; k++) {
      const pl = planes[k]
      const over = x * pl.nx + y * pl.ny + z * pl.nz - pl.d
      if (over > -0.036) {
        const u = over + 0.036
        const push = over > 0.036 ? over : (u * u) / 0.144
        x -= pl.nx * push
        y -= pl.ny * push
        z -= pl.nz * push
      }
    }

    // Extend a broad seated base skirt below y = 0 so slopes never reveal an underside gap.
    if (y < 0) {
      y = Math.max(-MARS_ROCK_SKIRT_DEPTH, y * 0.62)
      x *= 1.08
      z *= 1.08
    } else {
      y = y * 1.05
    }
    pos.setXYZ(i, x, y, z)
  }

  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

const STREAM_ACTIVATE_R = 160
const STREAM_PRUNE_R = 200
const STREAM_STEP = 6
const MOVER_ACTIVATE_R = 90
const MOVER_PRUNE_R = 120
const MOVER_POLL_TICKS = 15

interface RockBlock {
  group: THREE.Group
  fine: THREE.InstancedMesh[]
  coarse: THREE.InstancedMesh[]
  x: number
  z: number
  footprint?: { minX: number; maxX: number; minZ: number; maxZ: number }
}

interface PlacedRockCollider {
  collider: RAPIER.Collider
  x: number
  y: number
  z: number
  wx: number
  wz: number
}

interface SolidRockSpec {
  x: number
  y: number
  z: number
  hx: number
  hy: number
  hz: number
  qx: number
  qy: number
  qz: number
  qw: number
  hull?: Float32Array
  collider: RAPIER.Collider | null
  wx: number
  wz: number
}

export const GLACIAL_ERRATIC_CAP = 74
export const GLACIAL_SOLID_ERRATIC_CAP = 32
export const GLACIAL_ERRATIC_REACH = 1.07
const ERRATIC_TAU = Math.PI * 2
const ERRATIC_GOLDEN_ANGLE = 2.39996323
const ERRATIC_D = Math.SQRT1_2
const ERRATIC_COMPASS = [[1, 0], [ERRATIC_D, ERRATIC_D], [0, 1], [-ERRATIC_D, ERRATIC_D], [-1, 0], [-ERRATIC_D, -ERRATIC_D], [0, -1], [ERRATIC_D, -ERRATIC_D]] as const
const erraticUnit = (hash: number, shift: number) => ((hash >>> shift) & 1023) / 1023
const ERRATIC_INLET_SHELVES = [
  { yaw: -0.94, fractureYaw: 0.72, lead: [[-22, -25], [-21, -29], [-22, -33], [-24, -36]],
    front: [[-23, -13], [-25, -11], [-21, -15], [-27, -15], [-23, -17]], backup: [-22, -20, -30, -31] },
  { yaw: 1.04, fractureYaw: -0.78, lead: [[20.5, -19], [21.5, -23], [22.5, -27], [24, -29]],
    front: [[23, -10], [25, -11], [21, -11], [26, -14], [24, -7]], backup: [23, -18, 33, -30] },
] as const
const ERRATIC_INLET_STEPS = [[0, 0], ...ERRATIC_COMPASS] as const
type ErraticInletSeat = { yaw: number; kind: 'wet-lead' | 'dry-face' }

export const glacialErraticClearsArrival = arrivalLaneClears

/** Deterministic glacial erratic boulder placement for glacial basins, after forest & structures. */
export function plantGlacialErratics(data: TerrainData, sampler: HeightSampler): MarsRock[] {
  if (!hasGlacialBasin(data)) return []
  const seed = subSeed(data.seed, 762), out: MarsRock[] = []
  const size = data.size, half = size / 2
  const frame = sierraBasinFrame(data)
  const at = (x: number, z: number) => sierraWorldPoint(x, z, frame)
  const across = frame.dirToWorld({ x: 1, z: 0 })
  const turn = Math.atan2(-across.z, across.x)
  const PAD = sierraPad(frame)
  const spawns = data.layout.spawns.filter(p => Math.hypot(p.x - PAD.x, p.z - PAD.z) > 1)
  const structures = structuralOccupancy({ ...data, layout: { ...data.layout, spawns } })
  const forest = forestOccupancy(data), occupied = new SceneryOccupancy(size)
  const pools = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools
  const normal = { x: 0, y: 1, z: 0 }
  let solids = 0

  function tryRock(x: number, z: number, sx: number, sy: number, sz: number, bits: number, shore: boolean, seat?: ErraticInletSeat): MarsRock | undefined {
    if (out.length === GLACIAL_ERRATIC_CAP) return
    const radius = GLACIAL_ERRATIC_REACH * Math.max(sx, sz)
    if (Math.abs(x) + radius > half - data.cell || Math.abs(z) + radius > half - data.cell) return
    if (!arrivalLaneClears(x, z, radius, frame) || forest.overlaps(x, z, radius, 1.55)
      || occupied.overlaps(x, z, radius, 0.68) || structures.overlaps(x, z, radius, 2)) return
    if (nearCavern(data, x, z, radius + 16)) return
    for (const cave of data.caves ?? []) {
      if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 2) return
    }
    for (const base of data.spaceBases ?? []) {
      if (Math.hypot(wrapDelta(x, base.x, size), wrapDelta(z, base.z, size)) < Math.max(base.footprintRadius, base.gradeRadius ?? 0) + radius + 5) return
    }
    for (const road of data.roads) {
      const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 3.2
      if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return
    }
    if (pools.some(p => Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) < p.radius + radius + 2)) return
    for (const river of data.lava.rivers) {
      const clear = river.width * 0.5 + radius + 2
      if (distanceToPolylineCapped(river.points, false, x, z, clear) < clear) return
    }

    const ground = sampler.heightAndNormalAt(x, z, normal)
    const dryFace = seat?.kind === 'dry-face'
    if (!Number.isFinite(ground) || ground < (dryFace ? 0.46 : shore ? 0.18 : 1.2) || normal.y < (shore ? 0.76 : 0.72)) return
    if (shore && ground > 4.7) return
    const yaw = seat?.yaw ?? erraticUnit(bits, 0) * ERRATIC_TAU
    const cosine = seat ? Math.cos(yaw) : 0
    const sine = seat ? Math.sin(yaw) : 0
    let footMinY = ground, footMaxY = ground, wetBank = false, wettedFootprint = false
    for (const [dx, dz] of ERRATIC_COMPASS) {
      const foot = sampler.heightAt(x + dx * radius * 0.68, z + dz * radius * 0.68)
      const outer = sampler.heightAt(x + dx * (radius + 5), z + dz * (radius + 5))
      if (!Number.isFinite(foot) || !Number.isFinite(outer)) return
      footMinY = Math.min(footMinY, foot)
      footMaxY = Math.max(footMaxY, foot)
      if (outer < -0.16) wetBank = true
      if (seat && (dryFace || !wettedFootprint)) {
        const rim = dryFace ? GLACIAL_ERRATIC_REACH : 0.84
        const localX = dx * sx * rim, localZ = dz * sz * rim
        const bank = sampler.heightAt(x + localX * cosine + localZ * sine, z - localX * sine + localZ * cosine)
        if (dryFace && !(bank >= 0.22)) return
        if (dryFace) {
          footMinY = Math.min(footMinY, bank)
          footMaxY = Math.max(footMaxY, bank)
        }
        wettedFootprint = bank < -0.06
      }
    }
    if ((shore && !wetBank) || (dryFace && footMinY < 0.22)) return
    const y = Math.min(ground - sy * 0.15, footMinY + sy * 0.40 - 0.055)
    if (seat?.kind === 'wet-lead' && (!wettedFootprint || y - sy * 0.55 >= 0)) return
    const exposed = y + sy * 0.72 - footMaxY
    if (exposed < sy * 0.24 || (!shore && footMinY < 0.30)) return
    if (dryFace) {
      const front = sz * GLACIAL_ERRATIC_REACH + 0.65
      const end = sx * GLACIAL_ERRATIC_REACH + 0.65
      const faceY = y + sy * 0.43 - 0.08
      if (!(sampler.heightAt(x + sine * front, z + cosine * front) < faceY)) return
      const endX = cosine * end, endZ = -sine * end
      const lowerEnd = Math.min(sampler.heightAt(x + endX, z + endZ), sampler.heightAt(x - endX, z - endZ))
      if (!(lowerEnd < faceY)) return
    }
    const needsContact = radius >= 1.55 && exposed > 0.40
    if (needsContact && solids >= GLACIAL_SOLID_ERRATIC_CAP) return
    const rock: MarsRock = { x, y, z, sx, sy, sz, yaw, pitch: 0, roll: 0,
      radius, variant: (bits & 2) === 0 ? 0 : 1, solid: needsContact, footMinY }
    occupied.register({ x, z, radius, clearance: 0, category: 'erratic' })
    out.push(rock)
    if (needsContact) solids++
    return rock
  }

  function cluster(x: number, z: number, key: number, shore: boolean, inlet = false): boolean {
    if (out.length >= GLACIAL_ERRATIC_CAP || solids >= GLACIAL_SOLID_ERRATIC_CAP) return false
    const form = hash2(key, 61, seed)
    const sx = inlet ? lerp(1.60, 2.50, erraticUnit(form, 4)) : lerp(2.70, 4.45, erraticUnit(form, 4))
    const sy = inlet ? lerp(1.05, 1.75, erraticUnit(form, 14)) : lerp(1.72, 3.10, erraticUnit(form, 14))
    const sz = sx * lerp(inlet ? 0.56 : 0.68, inlet ? 0.79 : 0.98, erraticUnit(form, 21))
    const phase = ERRATIC_TAU * erraticUnit(form, 0)
    let primary: MarsRock | undefined
    for (let i = 0; i < 31 && !primary; i++) {
      const distance = Math.sqrt(i) * (inlet ? 1.58 : shore ? 2.25 : 3.4), a = phase + i * ERRATIC_GOLDEN_ANGLE
      primary = tryRock(x + Math.cos(a) * distance, z + Math.sin(a) * distance, sx, sy, sz, form, shore)
    }
    if (!primary) return false
    const companions = shore && !inlet ? 2 : 3
    let planted = 0
    for (let i = 0; i < 16 && planted < companions; i++) {
      const bits = hash2(key, i, seed + 42)
      const sizeVal = lerp(inlet ? 0.86 : 0.68, inlet ? 1.46 : 1.68, erraticUnit(bits, 7))
      const a = phase + ERRATIC_GOLDEN_ANGLE * i
      const distance = primary.radius + sizeVal * GLACIAL_ERRATIC_REACH
        + lerp(inlet ? 0.62 : 0.75, inlet ? 1.55 : 2.6, erraticUnit(bits, 16))
      if (tryRock(primary.x + Math.cos(a) * distance, primary.z + Math.sin(a) * distance,
        sizeVal, sizeVal * lerp(0.56, 0.76, erraticUnit(bits, 19)), sizeVal * 0.83, bits, shore)) planted++
    }
    return true
  }

  for (const [side, shelf] of ERRATIC_INLET_SHELVES.entries()) {
    const inletStart = out.length
    const bits = hash2(side, 61, seed)
    const wetSeat: ErraticInletSeat = { yaw: shelf.yaw + turn + (erraticUnit(bits, 7) - 0.5) * 0.24, kind: 'wet-lead' }
    const drySeat: ErraticInletSeat = { yaw: shelf.fractureYaw + turn + (erraticUnit(bits, 17) - 0.5) * 0.36, kind: 'dry-face' }
    let lead: MarsRock | undefined
    for (const [bx, bz] of shelf.lead) {
      const { x, z } = at(bx, bz)
      for (const [dx, dz] of ERRATIC_INLET_STEPS) {
        lead = tryRock(x + dx, z + dz, 3.0, 2.55, 1.84, bits, true, wetSeat)
          ?? tryRock(x + dx, z + dz, 2.58, 2.10, 1.66, bits, true, wetSeat)
        if (lead) break
      }
      if (lead) break
    }
    if (lead) {
      let companions = 0
      for (let i = 0; i < ERRATIC_COMPASS.length && companions < 2; i++) {
        const [dx, dz] = ERRATIC_COMPASS[(i + (side ? 2 : 6)) % ERRATIC_COMPASS.length]
        const fragment = hash2(side, i, seed + 42)
        const sx = lerp(1.10, 1.57, erraticUnit(fragment, 7))
        const gap = lead.radius + sx * GLACIAL_ERRATIC_REACH + 0.70
        if (tryRock(lead.x + dx * gap, lead.z + dz * gap, sx, sx * 0.68, sx * 0.79, fragment, true)) companions++
      }
    } else {
      const [x, z, fallbackX, fallbackZ] = shelf.backup
      const first = at(x, z), fallback = at(fallbackX, fallbackZ)
      if (!cluster(first.x, first.z, side, true, true)) cluster(fallback.x, fallback.z, side + 3, true, true)
    }
    if (out.length - inletStart >= 4) continue
    let face: MarsRock | undefined
    for (const [sx, sy, sz] of [[3.25, 2.52, 1.52], [2.65, 2.10, 1.31]]) {
      for (const [bx, bz] of shelf.front) {
        const { x, z } = at(bx, bz)
        for (const [dx, dz] of ERRATIC_INLET_STEPS) {
          face = tryRock(x + dx, z + dz, sx, sy, sz, bits | 2, true, drySeat)
          if (face) break
        }
        if (face) break
      }
      if (face) break
    }
  }
  const isletSeat = at(-41, -293)
  cluster(isletSeat.x, isletSeat.z, 2, true)
  for (const side of [-1, 1]) {
    for (const [i, station] of [-47, -94, -151, -218, -275, -326].entries()) {
      const key = 10 + i * 2 + (side > 0 ? 1 : 0)
      const z = station + lerp(-9, 9, erraticUnit(hash2(key, 7, seed), 5))
      let searchedShelf = false
      for (let x = 172; x > 20; x -= 3) {
        const probe = at(side * x, z)
        const y = sampler.heightAt(probe.x, probe.z)
        if (y >= 0.38 || (searchedShelf && y >= 0)) continue
        const seat = at(side * (x + 3.5), z)
        if (cluster(seat.x, seat.z, key, true) || y < 0) break
        searchedShelf = true
      }
    }
  }
  const moraine = [[-47, -18], [54, -28], [-64, 66], [62, 58], [-157, -112], [164, -103],
    [-198, -265], [192, -250], [-78, -382], [84, -388], [-210, 88], [210, 104]] as const
  for (const [i, [x, z]] of moraine.entries()) { const w = at(x, z); cluster(w.x, w.z, 50 + i, false) }
  recordSierraErraticContacts(data, out)
  return out
}

/** Two jointed glacial erratic forms with eased edges and a buried base body. */
export function buildGlacialErraticGeometry(variant: 0 | 1, detail: 1 | 3): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  raw.deleteAttribute('normal')
  const geometry = mergeVertices(raw, 1e-4)
  raw.dispose()
  const p = geometry.getAttribute('position')
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const prow = variant === 0 ? 0.15 : -0.23
    const block = lerp(1, 1 / Math.max(Math.abs(x), Math.abs(y), Math.abs(z)), 0.56)
    const chip = perlin(x * 3.2 + y, z * 3.8 - y, 897 + variant) * 0.065
    const upper = y * block + x * prow - 0.12 * z
    const capHeight = variant === 0 ? 0.80 + 0.12 * x : 0.82 - 0.22 * z
    const cap = upper - 0.76 * smoothstep(0.41, 1.03, upper) * Math.max(0, upper - capHeight)
    const ledge = y < 0 ? y * 0.80 + x * prow - 0.12 * z - 0.10 : cap - 0.10 * (1 - smoothstep(0, 0.48, y))
    let px = x * (block + chip) + y * prow
    let pz = z * (block + chip) - y * 0.10
    const bevel = Math.max(0, (px * (variant === 0 ? 0.82 : -0.72) + pz * 0.62) - 0.73)
    px -= (variant === 0 ? 0.68 : -0.62) * bevel
    pz -= 0.52 * bevel
    const reach = Math.hypot(px, pz)
    if (reach > 1.03) { px *= 1.03 / reach; pz *= 1.03 / reach }
    p.setXYZ(i, px, ledge, pz)
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** Weathered glacial granite erratic material (live-wired into the shared KTX2 PBR array with procedural fallback). */
export function createGlacialErraticMaterial(options: { shore?: boolean } = {}): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.89 })
  material.name = 'Glacial granite erratics'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.89)
  const p = positionWorld, ny = normalWorld.y
  const patches = fastNoise3(p.mul(1.35)).mul(0.5).add(0.5)
  const distance = cameraPosition.distance(p).toVarying('vGlacialErraticDistance')
  const near = float(1).sub(nodeSmoothstep(12, 55, distance))
  const grain = Fn(() => {
    const detail = float(0.5).toVar()
    If(distance.lessThan(55), () => {
      detail.assign(fastNoise3(p.mul(24)).mul(0.5).add(0.5))
    })
    return detail
  })().toVar()
  const quartz = nodeSmoothstep(0.57, 0.79, grain).mul(near)
  const cleavage = nodeSmoothstep(0.71, 0.91, fastNoise3(p.mul(vec3(2.0, 6.3, 2.05))).mul(0.5).add(0.5))
  const tone = options.shore
    ? mix(color(0x76787a), color(0x8a8377), fastNoise3(p.mul(0.23)).mul(0.5).add(0.5))
    : color(0x9b9a8e)
  const dry = mix(options.shore ? color(0x4a4844) : color(0x55544d), tone, patches).mul(float(1).sub(cleavage.mul(0.39)))
  const feldspar = mix(dry, color(0xd3cbb6), quartz.mul(options.shore ? 0.07 : 0.21))
  const lichen = nodeSmoothstep(0.57, 0.76, patches.add(grain.sub(0.5).mul(0.16))).mul(nodeSmoothstep(-0.2, 0.64, ny)).mul(options.shore ? 0.12 : 0.56)
  const wet = float(1).sub(nodeSmoothstep(0.11, 0.61, p.y.add(patches.sub(0.5).mul(0.24))))
  const surface = mix(feldspar, color(0x77795d), lichen).mul(float(1).sub(wet.mul(0.36)))
  const procColor = skipInNormalsPrePass(surface, vec3(0.5))
  const procRoughness = skipInNormalsPrePass(max(0.56, float(0.91).sub(wet.mul(0.22)).sub(quartz.mul(0.05))), float(1))
  const relief = grain.sub(0.5).mul(0.014).sub(cleavage.mul(0.032)).mul(near).toVar()
  const hx = relief.dFdx().toVar(), hy = relief.dFdy().toVar()
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const n = normalView.toVar()
  const procNormal = Fn(() => {
    const normal = vec3(n).toVar()
    const t = sy.cross(n).toVar(), b = n.cross(sx)
    const det = sx.dot(t).toVar()
    If(hx.abs().add(hy.abs()).greaterThan(1e-6).and(det.abs().greaterThan(1e-8)), () => {
      const slope = t.mul(hx).add(b.mul(hy)).mul(det.sign())
      normal.assign(n.mul(det.abs()).sub(slope).normalize())
    })
    return normal
  })()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pbrNodes: { colorNode: any; roughnessNode: any; normalNode: any } | null = null
  const applyMode = () => {
    if (pbrRocksActive('alpine')) {
      void ensureTerrainPbrPackLoaded('alpine')
      if (!pbrNodes) {
        const pbr = pbrBoulderSurface(p, normalWorld, !!options.shore)
        const nW = normalWorld.normalize()
        const delta = pbr.normalDelta
        const tangent = delta.sub(nW.mul(nW.dot(delta)))
        const viewDelta = cameraViewMatrix.mul(vec4(tangent, 0)).xyz
        pbrNodes = {
          colorNode: skipInNormalsPrePass(pbr.colour, vec3(0.5)),
          roughnessNode: skipInNormalsPrePass(pbr.roughness, float(1)),
          normalNode: normalView.add(viewDelta.mul(0.55)).normalize(),
        }
      }
      material.colorNode = pbrNodes.colorNode
      material.roughnessNode = pbrNodes.roughnessNode
      material.normalNode = pbrNodes.normalNode
    } else {
      material.colorNode = procColor
      material.roughnessNode = procRoughness
      material.normalNode = procNormal
    }
    material.needsUpdate = true
  }
  material.customProgramCacheKey = () => pbrRocksActive('alpine') ? `glacial-erratic:pbr${pbrPackVersion('alpine')}` : 'glacial-erratic'
  applyMode()
  const stopPbrReady = onPbrRocksReady((packId) => {
    if (packId === 'alpine' && pbrRocksActive('alpine')) material.needsUpdate = true
  })
  const stopPbrState = onTerrainPbrStateChange(() => { applyMode() })
  material.addEventListener('dispose', () => { stopPbrState(); stopPbrReady() })
  applyCurve(material)
  return material
}

/** Biome recipe for scattered terrain rocks & erratics inside `MarsRocks`. */
export interface TerrainRockRecipe {
  readonly id: string
  readonly groupName: string
  /** True when the recipe uses exact mesh bounding spheres & convex hull colliders. */
  readonly exactBounds: boolean
  readonly reactToMarsRealism: boolean
  matches(data: Pick<TerrainData, 'settings'>): boolean
  plant(data: TerrainData, sampler: HeightSampler): MarsRock[]
  createAssets?(): {
    fine: [THREE.BufferGeometry, THREE.BufferGeometry]
    coarse: [THREE.BufferGeometry, THREE.BufferGeometry]
    material: THREE.MeshStandardNodeMaterial
  }
}

export const GLACIAL_ERRATIC_ROCK_RECIPE: TerrainRockRecipe = {
  id: 'glacial-erratics',
  groupName: 'glacial-erratics',
  exactBounds: true,
  reactToMarsRealism: false,
  matches: (data) => hasGlacialBasin(data),
  plant: plantGlacialErratics,
  createAssets: () => ({
    fine: [buildGlacialErraticGeometry(0, 3), buildGlacialErraticGeometry(1, 3)],
    coarse: [buildGlacialErraticGeometry(0, 1), buildGlacialErraticGeometry(1, 1)],
    material: createGlacialErraticMaterial(),
  }),
}

export const MARS_BASALT_ROCK_RECIPE: TerrainRockRecipe = {
  id: 'mars-basalt',
  groupName: 'mars-basalt-rocks',
  exactBounds: false,
  reactToMarsRealism: true,
  matches: (data) => hasBasaltRegolith(data, terrainMarsRealism.value),
  plant: plantMarsRocks,
}

export const DEFAULT_ROCK_RECIPES: readonly TerrainRockRecipe[] = [
  GLACIAL_ERRATIC_ROCK_RECIPE,
  MARS_BASALT_ROCK_RECIPE,
]

export class MarsRocks implements System {
  readonly group = new THREE.Group()
  private readonly fineGeos: [THREE.BufferGeometry, THREE.BufferGeometry]
  private readonly coarseGeos: [THREE.BufferGeometry, THREE.BufferGeometry]
  private readonly material: THREE.MeshStandardNodeMaterial
  private recipeAssets?: {
    fine: [THREE.BufferGeometry, THREE.BufferGeometry]
    coarse: [THREE.BufferGeometry, THREE.BufferGeometry]
    material: THREE.MeshStandardNodeMaterial
  }
  private blocks: RockBlock[] = []
  /** Wet-shoreline boulders & cobbles (driven by `DEFAULT_SHORE_BOULDER_RECIPES`, issue 762). */
  shoreBoulders?: ShoreBoulders
  private colliders: PlacedRockCollider[] = []
  private solidSpecs: SolidRockSpec[] = []
  private solidObstaclesList: TerrainStaticObstacle[] = []
  private size = 0
  private drawDistSq = ROCK_FAR_SQ
  private lastCamX = NaN
  private lastCamZ = NaN
  private syncX = NaN
  private syncZ = NaN
  private moverSyncTick = 0
  private lastMoverCount = 0
  private moverCoords = new Float64Array(0)
  private readonly syncPos = { x: 0, y: 0, z: 0 }
  private readonly rotEuler = new THREE.Euler()
  private readonly rotQuat = new THREE.Quaternion()
  private readonly unsubscribe: () => void
  private lastActive = false
  private disposed = false
  /** Total Mars rocks planted for the current world (0 on non-Mars or when preview is off). */
  planted = 0
  /** Total solid physics boulders active for the current world. */
  solidPlanted = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly streamColliders = false,
  ) {
    this.group.name = 'mars-basalt-rocks'
    freezeMatrix(this.group)
    this.scene.add(this.group)

    this.fineGeos = [buildMarsRockGeometry(0, 3), buildMarsRockGeometry(1, 3)]
    this.coarseGeos = [buildMarsRockGeometry(0, 1), buildMarsRockGeometry(1, 1)]
    this.material = this.createMaterial()

    this.rebuild()
    this.unsubscribe = params.onChange((id) => {
      if (id === terrainMarsRealism.def.id && !hasGlacialBasin(this.sampler.data)) this.rebuild()
    })
  }

  private createMaterial(): THREE.MeshStandardNodeMaterial {
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0.04 })
    mat.name = 'Mars basalt float rocks'
    if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
    useAdaptiveRoughEnvironment(mat, 0.84)
    const p = positionWorld as N
    const nW = normalWorld as N
    const camDist = p.sub(cameraPosition).length().toVarying('vMarsRockDist')

    // Broad dark-basalt mineral variation + close vesicular pitting (skipped past 75 m).
    const broad = (fastNoise3(p.mul(0.85)) as N).mul(0.5).add(0.5).toVar()
    const micro = Fn(() => {
      const m = float(0.5).toVar()
      If(camDist.lessThan(75), () => {
        const raw = (fastNoise3(p.mul(5.2).add(7.3)) as N).mul(0.5).add(0.5)
        const fade = float(1).sub(nodeSmoothstep(float(35), float(75), camDist))
        m.assign(mix(float(0.5), raw, fade))
      })
      return m
    })().toVar()

    // Subtle sedimentary mineral lamination across dark basaltic boulders.
    const strata = (fastNoise3(vec3(p.x.mul(0.55), p.y.mul(2.8), p.z.mul(0.55)).add(13.7)) as N).mul(0.5).add(0.5).toVar()

    // Fractured dark charcoal-brown basalt on wind-scoured steep & lower facets (sun-polished sheen).
    // Iron-oxide ochre dust mantle accumulated on upward-facing facets (`normalWorld.y > 0.28`).
    // Dust-mantled tops stay chalky matte (~0.93); fractured basalt sides glint crisply (~0.52..0.58).
    const surf = Fn((_: unknown[], builder: N) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return marsRockSurfaceF16({ broad, micro, ny: nW.y, strata })
      }
      const darkBasalt = mix(
        color(0x231c1b),
        color(0x4d3c34),
        broad.mul(0.58).add(micro.mul(0.27)).add(strata.mul(0.15)),
      )
      const ironBand = mix(darkBasalt, color(MARS_COLORS.hematiteBed), nodeSmoothstep(float(0.52), float(0.88), strata).mul(0.34))
      const dustMask = nodeSmoothstep(float(0.28), float(0.76), nW.y.add(broad.sub(0.5).mul(0.26)).add(micro.sub(0.5).mul(0.14))).toVar()
      const ochreDust = mix(color(0x9a522e), color(MARS_COLORS.ochreCrest), broad.mul(0.55).add(0.28))
      const c = mix(ironBand, ochreDust, dustMask.mul(0.86))
      const r = mix(
        float(MARS_BASALT_ROUGHNESS - 0.04).add(micro.sub(0.5).mul(0.14)),
        float(MARS_DUST_ROUGHNESS),
        dustMask.mul(0.88),
      ).clamp(0.50, 0.96)
      return (c as N).xyz.toVec4(r)
    })().toVar()
    const col = surf.xyz
    const rough = surf.w

    // Close-up basalt fracture & vesicular pitting bump normal (fades cleanly by 60 m).
    const bumpH = Fn(() => {
      const h = float(0).toVar()
      If(camDist.lessThan(60), () => {
        const fade = float(1).sub(nodeSmoothstep(float(20), float(60), camDist))
        h.assign(micro.sub(0.5).mul(0.08).add(strata.sub(0.5).mul(0.055)).add(broad.sub(0.5).mul(0.04)).mul(fade))
      })
      return h
    })().toVar()
    const dH = vec2(bumpH.dFdx(), bumpH.dFdy()).toVar()
    const sx = (positionView as N).dFdx().toVar()
    const sy = (positionView as N).dFdy().toVar()
    const nView = (normalView as N).toVar()
    const perturbedNormal = Fn(() => {
      const out = vec3(nView).toVar()
      If(dH.x.abs().add(dH.y.abs()).greaterThan(1e-6), () => {
        const r1 = sy.cross(nView).toVar()
        const r2 = nView.cross(sx)
        const det = sx.dot(r1).toVar()
        const grad = det.sign().mul(r1.mul(dH.x).add(r2.mul(dH.y)))
        out.assign(det.abs().mul(nView).sub(grad).normalize())
      })
      return out
    })()

    mat.colorNode = skipInNormalsPrePass(col, vec3(0.5))
    mat.roughnessNode = skipInNormalsPrePass(rough, float(1))
    mat.normalNode = perturbedNormal
    applyCurve(mat)
    return mat
  }

  /** Large solid rocks for bot navigation and obstacle avoidance. */
  obstacles(): readonly TerrainStaticObstacle[] {
    return this.solidObstaclesList
  }

  /** Whether the current world uses the rock scatter. */
  get active(): boolean {
    return this.lastActive
  }

  setDrawDistance(distance: number): void {
    const far = Math.min(effectiveSubsystemCeiling(ROCK_FAR), Math.max(ROCK_NEAR + 20, distance))
    this.drawDistSq = far * far
    this.lastCamX = NaN
    this.shoreBoulders?.setDrawDistance(far)
  }

  rebuild(): void {
    if (this.disposed) return
    this.clear()
    const data = this.sampler.data
    this.size = data.size
    this.lastCamX = NaN
    this.lastCamZ = NaN

    const recipe = DEFAULT_ROCK_RECIPES.find((r) => r.matches(data))
    const rocks = recipe ? recipe.plant(data, this.sampler) : []
    this.planted = rocks.length
    const stones = plantShoreBoulders(data, this.sampler, rocks)
    this.lastActive = Boolean(recipe || stones.length)
    this.group.name = recipe?.groupName ?? (stones.length ? 'shore-boulders' : 'mars-basalt-rocks')
    if (stones.length) {
      if (!this.shoreBoulders) {
        this.shoreBoulders = new ShoreBoulders(this.group)
        this.shoreBoulders.setDrawDistance(Math.sqrt(this.drawDistSq))
      }
      this.shoreBoulders.rebuild(stones, data.size)
      for (const stone of stones) {
        if (!stone.solid) continue
        this.addSolidCollider({ ...stone, variant: 0, footMinY: stone.y }, this.shoreBoulders.colliderShape(stone.form))
        this.solidObstaclesList.push({ x: stone.x, z: stone.z, radius: stone.radius + 0.3, topY: stone.y + stone.sy * 0.9 })
        this.solidPlanted++
      }
    }
    if (!recipe || !rocks.length) return
    if (recipe.createAssets) {
      this.recipeAssets = recipe.createAssets()
    }
    const fineGeos = this.recipeAssets?.fine ?? this.fineGeos
    const coarseGeos = this.recipeAssets?.coarse ?? this.coarseGeos
    const material = this.recipeAssets?.material ?? this.material
    const exactBounds = recipe.exactBounds

    const byBlock = new Map<number, { bx: number; bz: number; v0: MarsRock[]; v1: MarsRock[] }>()
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i]
      const bx = Math.floor(r.x * INV_ROCK_BLOCK)
      const bz = Math.floor(r.z * INV_ROCK_BLOCK)
      const key = (bx + 32768) * 65536 + (bz + 32768)
      let bucket = byBlock.get(key)
      if (!bucket) { bucket = { bx, bz, v0: [], v1: [] }; byBlock.set(key, bucket) }
      if (r.variant === 0) bucket.v0.push(r)
      else bucket.v1.push(r)

      if (r.solid) {
        this.addSolidCollider(r, exactBounds ? coarseGeos[r.variant] : undefined)
        this.solidObstaclesList.push({ x: r.x, z: r.z, radius: r.radius + 0.45, topY: r.y + r.sy * 1.1 })
        this.solidPlanted++
      }
    }

    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const v = new THREE.Vector3()
    const sc = new THREE.Vector3()

    for (const { bx, bz, v0, v1 } of byBlock.values()) {
      const cx = (bx + 0.5) * ROCK_BLOCK
      const cz = (bz + 0.5) * ROCK_BLOCK
      const group = new THREE.Group()
      group.position.set(cx, 0, cz)
      const fineList: THREE.InstancedMesh[] = []
      const coarseList: THREE.InstancedMesh[] = []
      const footprint = exactBounds ? { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity } : undefined

      const variants: readonly [0 | 1, MarsRock[]][] = [[0, v0], [1, v1]]
      for (const [vi, list] of variants) {
        if (!list.length) continue
        const fine = new THREE.InstancedMesh(fineGeos[vi], material, list.length)
        let low = Infinity
        let high = -Infinity
        for (let i = 0; i < list.length; i++) {
          const r = list[i]
          e.set(r.pitch, r.yaw, r.roll, 'YXZ')
          q.setFromEuler(e)
          m.compose(v.set(r.x - cx, r.y, r.z - cz), q, sc.set(r.sx, r.sy, r.sz))
          fine.setMatrixAt(i, m)
          if (footprint) {
            footprint.minX = Math.min(footprint.minX, r.x - cx - r.radius)
            footprint.maxX = Math.max(footprint.maxX, r.x - cx + r.radius)
            footprint.minZ = Math.min(footprint.minZ, r.z - cz - r.radius)
            footprint.maxZ = Math.max(footprint.maxZ, r.z - cz + r.radius)
          }
          if (r.y < low) low = r.y
          if (r.y + r.sy > high) high = r.y + r.sy
        }
        fine.instanceMatrix.needsUpdate = true
        const coarse = new THREE.InstancedMesh(coarseGeos[vi], material, list.length)
        coarse.instanceMatrix = fine.instanceMatrix

        const halfR = ROCK_BLOCK * 0.78
        const halfH = (high - low) * 0.5 + 3
        const sphere = new THREE.Sphere(new THREE.Vector3(0, (low + high) * 0.5, 0), Math.hypot(halfR, halfH))
        for (const mesh of [fine, coarse]) {
          if (exactBounds) mesh.computeBoundingSphere()
          else mesh.boundingSphere = sphere
          mesh.castShadow = mesh === fine
          mesh.receiveShadow = true
          mesh.visible = false
          freezeMatrix(mesh)
          group.add(mesh)
        }
        fineList.push(fine)
        coarseList.push(coarse)
      }

      freezeMatrix(group)
      this.group.add(group)
      this.blocks.push({ group, fine: fineList, coarse: coarseList, x: cx, z: cz, footprint })
    }
    markStaticCurveTree(this.group)
  }

  private addSolidCollider(r: MarsRock, shape?: THREE.BufferGeometry): void {
    const hx = Math.max(0.35, r.sx * 0.68)
    const hy = Math.max(0.32, r.sy * 0.62)
    const hz = Math.max(0.35, r.sz * 0.68)
    const cy = shape ? r.y : r.y + hy * 0.72
    let hull: Float32Array | undefined
    if (shape) {
      const points = shape.getAttribute('position')
      hull = new Float32Array(points.count * 3)
      for (let i = 0; i < points.count; i++) {
        hull[i * 3] = points.getX(i) * r.sx
        hull[i * 3 + 1] = points.getY(i) * r.sy
        hull[i * 3 + 2] = points.getZ(i) * r.sz
      }
    }
    this.rotEuler.set(r.pitch, r.yaw, r.roll, 'YXZ')
    const q = this.rotQuat.setFromEuler(this.rotEuler)
    if (this.streamColliders) {
      this.solidSpecs.push({
        x: r.x, y: cy, z: r.z,
        hx, hy, hz,
        qx: q.x, qy: q.y, qz: q.z, qw: q.w,
        hull,
        collider: null, wx: NaN, wz: NaN,
      })
      return
    }
    const desc = ((hull && RAPIER.ColliderDesc.convexHull(hull)) ?? RAPIER.ColliderDesc.cuboid(hx, hy, hz))
      .setTranslation(r.x, cy, r.z)
      .setFriction(0.85)
      .setRestitution(0.15)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
    const collider = this.world.createCollider(desc)
    this.colliders.push({ collider, x: r.x, y: cy, z: r.z, wx: r.x, wz: r.z })
  }

  private createSpecCollider(s: SolidRockSpec, wx: number, wz: number): RAPIER.Collider {
    const desc = ((s.hull && RAPIER.ColliderDesc.convexHull(s.hull)) ?? RAPIER.ColliderDesc.cuboid(s.hx, s.hy, s.hz))
      .setTranslation(wx, s.y, wz)
      .setFriction(0.85)
      .setRestitution(0.15)
      .setRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw })
    return this.world.createCollider(desc)
  }

  /** Shift and stream solid boulder colliders around the player and movers (`keepSeam()`). */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (this.disposed || !Number.isFinite(px + pz)) return
    if (!this.streamColliders) {
      if (!this.colliders.length || (Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)) return
      this.syncX = px
      this.syncZ = pz
      const size = this.size
      const pos = this.syncPos
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i]
        const wx = nearestImage(c.x, px, size)
        const wz = nearestImage(c.z, pz, size)
        if (wx === c.wx && wz === c.wz) continue
        c.wx = wx
        c.wz = wz
        if (c.collider.isValid()) {
          pos.x = wx
          pos.y = c.y
          pos.z = wz
          c.collider.setTranslation(pos)
        }
      }
      return
    }

    if (!this.solidSpecs.length) return
    const moved = !(Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)
    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }

    let activeMovers = 0
    if (movers && moverCount > 0) {
      if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
      for (let i = 0; i < moverCount; i++) {
        const m = movers[i]
        if (!m.isValid()) continue
        const t = m.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }

    const size = this.size
    const pos = this.syncPos
    const actSq = STREAM_ACTIVATE_R * STREAM_ACTIVATE_R
    const pruneSq = STREAM_PRUNE_R * STREAM_PRUNE_R
    const moverActSq = MOVER_ACTIVATE_R * MOVER_ACTIVATE_R
    const moverPruneSq = MOVER_PRUNE_R * MOVER_PRUNE_R
    const coords = this.moverCoords
    let dirty = false

    for (let i = 0; i < this.solidSpecs.length; i++) {
      const s = this.solidSpecs[i]
      const wx = nearestImage(s.x, px, size)
      const wz = nearestImage(s.z, pz, size)
      const pdx = wx - px
      const pdz = wz - pz
      const pd2 = pdx * pdx + pdz * pdz
      let tx = wx
      let tz = wz
      let keep = false

      if (s.collider !== null) {
        if (pd2 <= pruneSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2]
            const mz = coords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size)
            const mwz = nearestImage(s.z, mz, size)
            const mdx = mwx - mx
            const mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= moverPruneSq) {
              tx = mwx
              tz = mwz
              keep = true
              break
            }
          }
        }
        if (!keep) {
          if (s.collider.isValid()) this.world.removeCollider(s.collider, true)
          s.collider = null
          s.wx = NaN
          s.wz = NaN
          dirty = true
        } else if (tx !== s.wx || tz !== s.wz) {
          s.wx = tx
          s.wz = tz
          if (s.collider.isValid()) {
            pos.x = tx
            pos.y = s.y
            pos.z = tz
            s.collider.setTranslation(pos)
          }
        }
      } else {
        if (pd2 <= actSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2]
            const mz = coords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size)
            const mwz = nearestImage(s.z, mz, size)
            const mdx = mwx - mx
            const mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= moverActSq) {
              tx = mwx
              tz = mwz
              keep = true
              break
            }
          }
        }
        if (keep) {
          s.collider = this.createSpecCollider(s, tx, tz)
          s.wx = tx
          s.wz = tz
          dirty = true
        }
      }
    }

    if (dirty) {
      this.colliders.length = 0
      for (let i = 0; i < this.solidSpecs.length; i++) {
        const s = this.solidSpecs[i]
        if (s.collider !== null) {
          this.colliders.push({ collider: s.collider, x: s.x, y: s.y, z: s.z, wx: s.wx, wz: s.wz })
        }
      }
    }
  }

  /** One mesh of each archetype/detail for covered warmup so zero late GPU builds occur in play. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.shoreBoulders) yield* this.shoreBoulders.precompileMeshes()
    const first = this.blocks[0]
    if (!first) return
    for (const m of first.fine) yield m
    for (const m of first.coarse) yield m
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(): void {
    if (this.disposed) return
    const camX = this.camera.position.x
    const camZ = this.camera.position.z
    if (!Number.isFinite(camX + camZ)) return
    this.shoreBoulders?.update(camX, camZ)
    if (!this.blocks.length) return
    if (camX === this.lastCamX && camZ === this.lastCamZ) return
    this.lastCamX = camX
    this.lastCamZ = camZ

    const size = this.size
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0
    const farSq = this.drawDistSq

    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      let dx = b.x - camX
      let x = b.x
      if (size > 0 && (dx > half || dx < -half)) {
        dx -= Math.round(dx * invSize) * size
        x = camX + dx
      }
      let dz = b.z - camZ
      let z = b.z
      if (size > 0 && (dz > half || dz < -half)) {
        dz -= Math.round(dz * invSize) * size
        z = camZ + dz
      }
      if (b.footprint) {
        // A shoreline rock at the near edge of its block should still cast a close shadow.
        const bounds = b.footprint
        dx = Math.max(dx + bounds.minX, -dx - bounds.maxX, 0)
        dz = Math.max(dz + bounds.minZ, -dz - bounds.maxZ, 0)
      }
      const d2 = dx * dx + dz * dz
      const showFine = d2 < ROCK_NEAR_SQ
      const showCoarse = !showFine && d2 < farSq
      for (let k = 0; k < b.fine.length; k++) {
        if (b.fine[k].visible !== showFine) b.fine[k].visible = showFine
      }
      for (let k = 0; k < b.coarse.length; k++) {
        if (b.coarse[k].visible !== showCoarse) b.coarse[k].visible = showCoarse
      }
      if (showFine || showCoarse) {
        if (b.group.position.x !== x || b.group.position.z !== z) {
          b.group.position.set(x, 0, z)
          b.group.updateMatrix()
          b.group.updateMatrixWorld()
        }
      }
    }
  }

  private clear(): void {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i].collider
      if (c.isValid()) this.world.removeCollider(c, true)
    }
    this.colliders = []
    this.solidSpecs = []
    this.syncX = NaN
    this.syncZ = NaN
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    this.solidObstaclesList = []
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      this.group.remove(b.group)
      for (const m of b.fine) { m.dispose(); retire(m) }
      for (const m of b.coarse) { m.dispose(); retire(m) }
    }
    this.blocks = []
    this.shoreBoulders?.clear()
    if (this.recipeAssets) {
      for (const geometry of this.recipeAssets.fine) geometry.dispose()
      for (const geometry of this.recipeAssets.coarse) geometry.dispose()
      this.recipeAssets.material.dispose()
      this.recipeAssets = undefined
    }
    this.planted = 0
    this.solidPlanted = 0
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribe()
    this.clear()
    this.shoreBoulders?.dispose()
    for (const g of this.fineGeos) g.dispose()
    for (const g of this.coarseGeos) g.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
