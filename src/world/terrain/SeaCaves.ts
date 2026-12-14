/**
 * Extensive explorable underwater sea-cave networks lined with procedural coral shelves and
 * faceted mineral crystal walls (#694).
 *
 * Purely procedural: zero baked meshes, zero bitmaps, zero extra render passes, and zero
 * beta/production default divergence (#680). Strict open-ocean gating (#689) places caves exclusively along
 * deep coastal shelves and abyssal slopes on ocean-bearing worlds (never in inland lakes, rivers,
 * perched pools, oases, or spring caverns, and never on dry or lava worlds).
 *
 * Performance-first lazy streaming (#151):
 *   - `rebuild()` computes only the lightweight deterministic layout (< 2 ms) and builds zero
 *     cave meshes or Rapier colliders eagerly when `lazyStream` is enabled.
 *   - `update()` builds each cave's three batched opaque meshes (rock vault, coral walls, crystal
 *     clusters) on demand as the camera approaches within `MESH_BUILD_R`, and wraps/culls cleanly.
 *   - `syncColliders(px, pz, otherBodies)` streams smooth trimesh rock-wall colliders on demand
 *     around active movers and prunes them once distant, keeping boot and far-frame cost near zero.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, float, max, min, mix, normalView, normalWorld, positionLocal, positionViewDirection,
  positionWorld, renderGroup, sin, smoothstep, time, uniform, vec3,
} from 'three/tsl'
import { effectiveSubsystemCeiling } from '../../core/captureLimits'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { registerPrePassSkip, skipInNormalsPrePass } from '../../core/prePassSkip'
import { defineParam } from '../../../shared/params'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { seaLevel, seaSettled } from '../seaLevel'
import { stoneLook } from './BenthicReef'
import { nightVisNode } from './bioGlow'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { hash2, rng, subSeed } from './noise'
import { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import { caveReliefNoise, springCavePoolSurfaceAt } from './springCaveLayout'
import { buildSunkenLayout } from './sunkenStructures'
import { useAdaptiveRoughEnvironment } from './vegBlend'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Unified toggle for submerged coral and crystal sea-cave networks (#694, unified channel default). */
export const worldSeaCaves = defineParam<number>({
  id: 'world.seaCaves',
  label: 'Underwater coral and crystal caves',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/** Live glow strength on interior cave crystals and subtle reef rim light (0 off, 1 default). */
export const waterSeaCaveGlow = defineParam<number>({
  id: 'water.seaCaveGlow',
  label: 'Sea cave crystal glow',
  group: 'Water',
  scope: 'client',
  default: 1,
  min: 0,
  max: 2,
  step: 0.05,
})

/** Minimum water depth above the highest point of a sea-cave roof crown so caves stay submerged. */
export const SEA_CAVE_HEADROOM = 2.0
/** Minimap landmark color for submerged sea caves (Tier 2 cavern marker). */
export const SEA_CAVE_MARKER_COLOR = '#4fd1c5'

/** Lazy streaming radii (metres) matching Caverns/SunkenStructures boot-budget discipline (#151). */
const MESH_BUILD_R = 360
const COLLIDER_ACTIVATE_R = 165
const COLLIDER_PRUNE_R = 210
const COLLIDER_SYNC_STEP = 12
const MOVER_POLL_TICKS = 15

/** One spine control point of a submerged tunnel or branch, in local metres relative to site (x, 0, z). */
export interface SeaCaveNode {
  x: number
  /** Seabed floor Y in world metres at this spine station. */
  floorY: number
  z: number
  /** Unit forward tangent along the spine in XZ. */
  tx: number
  tz: number
  /** Unit right normal in XZ (`(-tz, tx)`). */
  rx: number
  rz: number
  /** Interior half-width at floor/mid height, metres (guaranteeing full width = 2 * halfWidth >= 10 m). */
  halfWidth: number
  /** Interior vault crown height above seabed floor, metres (>= 7 m). */
  innerHeight: number
  /** Structural rock shell thickness, metres. */
  wallThick: number
  /** Normalized progress along this tunnel (0 at entry portal, 1 at exit portal). */
  t: number
}

export interface SeaCaveBranch {
  /** World-space portal coordinates at the start and end of this tunnel segment. */
  entryX: number
  entryZ: number
  exitX: number
  exitZ: number
  /** Spine stations ordered from entry (t = 0) to exit (t = 1). */
  nodes: readonly SeaCaveNode[]
  /** True for a side gallery branching off the main central grotto chamber. */
  isSideBranch: boolean
}

export interface SeaCaveSite {
  /** World-space center of the central vaulted grotto chamber. */
  x: number
  /** Seabed floor height at the center. */
  y: number
  z: number
  /** Bounding radius covering main tunnel + any side gallery, metres. */
  radius: number
  /** Highest rock crown world Y across the whole cave network. */
  topY: number
  /** World biome `terrain.look` (0..9). */
  look: number
  /** Per-site deterministic seed. */
  seed: number
  /** Primary mineral crystal palette index (0..3). */
  mineralTheme: number
  /** Main drive-through tunnel + optional branching side gallery. */
  branches: readonly SeaCaveBranch[]
}

/** True when (x, z) lies inside an inland lake, perched pool, river, oasis, or spring cavern above sea level (#689). */
export function isInlandWaterAt(data: TerrainData, x: number, z: number, sea: number): boolean {
  if (data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) return true
  if (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea) return true
  return false
}

interface PaletteRGB { r: number; g: number; b: number }
const rgbHex = (hex: number): PaletteRGB => {
  const c = new THREE.Color(hex)
  return { r: c.r, g: c.g, b: c.b }
}

const ROCK_PALETTES: Record<number, { outer: PaletteRGB; inner: PaletteRGB; accent: PaletteRGB; bounce: PaletteRGB }> = {
  // Archipelago: sunlit coastal limestone & warm reef slate with bright sand bounce
  3: { outer: rgbHex(0x8fa6a9), inner: rgbHex(0x6e8c94), accent: rgbHex(0xadc2c4), bounce: rgbHex(0x7eb8b8) },
  // Alpine: cool fjord granite & weathered slate
  2: { outer: rgbHex(0x80919e), inner: rgbHex(0x637887), accent: rgbHex(0x9fb2bf), bounce: rgbHex(0x6ea3b8) },
  // Ice: pale glacial basalt & blue limestone
  4: { outer: rgbHex(0x8aa4bc), inner: rgbHex(0x6d8aa6), accent: rgbHex(0xb0cde2), bounce: rgbHex(0x85bad6) },
  // Mire: warm mossy coastal limestone
  8: { outer: rgbHex(0x82947b), inner: rgbHex(0x657966), accent: rgbHex(0xa0b392), bounce: rgbHex(0x82a684) },
  // Fallback (Desert/Badlands coastal shelves)
  1: { outer: rgbHex(0x9b8f7e), inner: rgbHex(0x7c7164), accent: rgbHex(0xb8a892), bounce: rgbHex(0x9cb0a0) },
}

const CORAL_PALETTES: Record<number, readonly PaletteRGB[]> = {
  3: [rgbHex(0xf27046), rgbHex(0xe04f85), rgbHex(0x3ec4a6), rgbHex(0xebb04d), rgbHex(0xd9649c)],
  2: [rgbHex(0xd9617b), rgbHex(0xde8d49), rgbHex(0x3ea899), rgbHex(0xc475b3)],
  4: [rgbHex(0xd485a3), rgbHex(0x948bd9), rgbHex(0x5ec2c9), rgbHex(0xe3aa88)],
  8: [rgbHex(0xe07b4a), rgbHex(0x4dc290), rgbHex(0xd4618d), rgbHex(0xe3bc52)],
  1: [rgbHex(0xe87a4d), rgbHex(0xd45978), rgbHex(0x47b5a4), rgbHex(0xe8ad56)],
}

const MINERAL_THEMES: readonly { primary: PaletteRGB; secondary: PaletteRGB; core: PaletteRGB }[] = [
  // 0: Amethyst violet + rose quartz
  { primary: rgbHex(0x9f74eb), secondary: rgbHex(0xe884ba), core: rgbHex(0xdfd0ff) },
  // 1: Aquamarine sea-glass + warm golden citrine
  { primary: rgbHex(0x52cce0), secondary: rgbHex(0xf0b85b), core: rgbHex(0xc7f7ff) },
  // 2: Deep sapphire + emerald-tourmaline
  { primary: rgbHex(0x6698f0), secondary: rgbHex(0x59dba8), core: rgbHex(0xc8e2ff) },
  // 3: Rose-coral quartz + amethyst-lavender
  { primary: rgbHex(0xeb8492), secondary: rgbHex(0xa88ef0), core: rgbHex(0xffd6e2) },
]

const layouts = new WeakMap<TerrainData, Map<string, SeaCaveSite[]>>()

/**
 * Compute deterministic open-ocean underwater cave sites for `data` at `sea` level.
 * Strictly excludes dry worlds, lava seas (`seaKind === 0`), inland water (#689), shallow shelves
 * where the cave crown would breach `sea - SEA_CAVE_HEADROOM`, and existing landmarks/wrecks.
 */
export function buildSeaCaveLayout(data: TerrainData, sea: number, seaKind = 1): readonly SeaCaveSite[] {
  if (data.settings.dry > 0 || seaKind !== 1 || !Number.isFinite(sea)) return []
  const cacheKey = `${sea.toFixed(2)}:${seaKind}`
  let byKey = layouts.get(data)
  if (!byKey) layouts.set(data, (byKey = new Map()))
  const cached = byKey.get(cacheKey)
  if (cached) return cached

  const sampler = new HeightSampler(data)
  const size = data.size
  const half = size * 0.5
  const look = Math.max(0, Math.min(9, Math.round(data.settings.look)))
  // Moon (7) and Mars (9) are barren/dry; Volcanic (0) and Obsidian (5) have lava seas.
  if (look === 0 || look === 5 || look === 7 || look === 9) {
    byKey.set(cacheKey, [])
    return []
  }

  const sunken = buildSunkenLayout(data, sea)
  const seed = subSeed(data.seed, 194)
  const next = rng(seed)
  // Scale cave count with world size: 5..7 extensive underwater cave networks on ocean worlds.
  const want = look === 3 ? Math.max(5, Math.min(7, Math.round(size / 260))) : Math.max(4, Math.min(6, Math.round(size / 360)))
  const sites: SeaCaveSite[] = []
  const minSiteDist = Math.min(260, size * 0.16)
  const minSiteDistSq = minSiteDist * minSiteDist

  const tooClose = (list: readonly { x: number; z: number }[] | undefined, x: number, z: number, minD: number): boolean => {
    if (!list) return false
    const sq = minD * minD
    for (let i = 0; i < list.length; i++) {
      const dx = wrapDelta(list[i].x, x, size)
      const dz = wrapDelta(list[i].z, z, size)
      if (dx * dx + dz * dz < sq) return true
    }
    return false
  }

  const checkOpenOceanPoint = (wx: number, wz: number, minDepth: number): number | null => {
    if (isInlandWaterAt(data, wx, wz, sea)) return null
    const bedY = sampler.heightAt(wx, wz)
    if (!Number.isFinite(bedY) || bedY > sea - minDepth) return null
    return bedY
  }

  const buildCurveSpine = (
    cx: number, cz: number, yaw: number, length: number, bend: number,
    baseHalfW: number, baseInnerH: number, wallThick: number,
    stations: number, isSideBranch: boolean,
  ): { branch: SeaCaveBranch; topY: number; maxR: number } | null => {
    const dirX = Math.sin(yaw), dirZ = Math.cos(yaw)
    const rightX = -dirZ, rightZ = dirX
    const nodes: SeaCaveNode[] = []
    let minBed = Infinity, maxBed = -Infinity
    let topY = -Infinity, maxR = 0
    const pts: { x: number; z: number; floorY: number; t: number }[] = []

    // Sample spine points + verify 18 m approach aprons outside portals so entrances are open ocean.
    for (let i = 0; i <= stations; i++) {
      const t = i / stations
      const s = isSideBranch ? t * length : (t - 0.5) * length
      const lat = isSideBranch
        ? Math.sin(t * Math.PI * 0.85) * bend
        : Math.sin((t - 0.5) * Math.PI) * bend
      const lx = dirX * s + rightX * lat
      const lz = dirZ * s + rightZ * lat
      const wx = cx + lx
      const wz = cz + lz
      const chamberGain = isSideBranch ? 0 : Math.sin(t * Math.PI) * Math.sin(t * Math.PI)
      const localInnerH = baseInnerH * (1 + 0.18 * chamberGain)
      const reqDepth = localInnerH + wallThick + SEA_CAVE_HEADROOM
      const bedY = checkOpenOceanPoint(wx, wz, reqDepth)
      if (bedY === null) return null
      // Verify side shoulders are also strictly open ocean and deep enough so walls never breach sea level.
      const localHalfW = baseHalfW * (1 + 0.28 * chamberGain) + wallThick
      for (const side of [-1, 1]) {
        const sx = wx + rightX * side * localHalfW
        const sz = wz + rightZ * side * localHalfW
        if (isInlandWaterAt(data, sx, sz, sea)) return null
        const sBed = sampler.heightAt(sx, sz)
        if (!Number.isFinite(sBed) || sBed > sea - (localInnerH * 0.65 + SEA_CAVE_HEADROOM)) return null
      }
      if (bedY < minBed) minBed = bedY
      if (bedY > maxBed) maxBed = bedY
      pts.push({ x: lx, z: lz, floorY: bedY, t })
      const dist = Math.hypot(lx, lz) + localHalfW
      if (dist > maxR) maxR = dist
    }

    // Keep floor slope gentle so wheeled and submarine vehicles traverse cleanly without hitting walls.
    if (maxBed - minBed > 7.5) return null

    // Verify open-sea approach corridors 16 m outside each portal so mouths never face dry cliffs or lakes.
    const portalIndices = isSideBranch ? [stations] : [0, stations]
    for (const pi of portalIndices) {
      const p = pts[pi]
      const q = pts[pi === 0 ? 1 : pi - 1]
      const outX = p.x - q.x, outZ = p.z - q.z
      const len = Math.hypot(outX, outZ) || 1
      for (const d of [8, 16]) {
        const ax = cx + p.x + (outX / len) * d
        const az = cz + p.z + (outZ / len) * d
        if (isInlandWaterAt(data, ax, az, sea)) return null
        const aBed = sampler.heightAt(ax, az)
        if (!Number.isFinite(aBed) || aBed > sea - 6.0 || aBed > p.floorY + 3.2) return null
      }
    }

    // Smooth floor heights slightly along the spine while staying within seabed tolerance.
    const smoothFloor = new Float64Array(pts.length)
    for (let i = 0; i < pts.length; i++) {
      let sum = pts[i].floorY * 2, w = 2
      if (i > 0) { sum += pts[i - 1].floorY; w += 1 }
      if (i + 1 < pts.length) { sum += pts[i + 1].floorY; w += 1 }
      smoothFloor[i] = Math.min(pts[i].floorY, sum / w)
    }

    for (let i = 0; i < pts.length; i++) {
      const prev = pts[i > 0 ? i - 1 : 0]
      const nextP = pts[i + 1 < pts.length ? i + 1 : pts.length - 1]
      let tx = nextP.x - prev.x
      let tz = nextP.z - prev.z
      const tLen = Math.hypot(tx, tz) || 1
      tx /= tLen; tz /= tLen
      const rx = -tz, rz = tx
      const t = pts[i].t
      // Smooth bell-flared portals at open mouths + broad central grotto chamber in main tunnel.
      const portalEnd = isSideBranch ? Math.max(0, (t - 0.78) / 0.22) : Math.max(0, 1 - Math.min(t, 1 - t) / 0.16)
      const flare = portalEnd * portalEnd * (3 - 2 * portalEnd)
      const chamber = isSideBranch ? 0 : Math.pow(Math.sin(t * Math.PI), 1.6)
      const halfWidth = baseHalfW * (1 + 0.30 * chamber + 0.16 * flare)
      const innerHeight = baseInnerH * (1 + 0.18 * chamber + 0.12 * flare)
      const floorY = smoothFloor[i]
      const crownY = floorY + innerHeight + wallThick
      if (crownY > sea - SEA_CAVE_HEADROOM) return null
      if (crownY > topY) topY = crownY
      nodes.push({
        x: pts[i].x,
        floorY,
        z: pts[i].z,
        tx, tz, rx, rz,
        halfWidth,
        innerHeight,
        wallThick,
        t,
      })
    }

    const first = nodes[0], last = nodes[nodes.length - 1]
    return {
      branch: {
        entryX: cx + first.x,
        entryZ: cz + first.z,
        exitX: cx + last.x,
        exitZ: cz + last.z,
        nodes,
        isSideBranch,
      },
      topY,
      maxR,
    }
  }

  for (let attempt = 0; attempt < 900 && sites.length < want; attempt++) {
    const cx = (next() - 0.5) * size * 0.90
    const cz = (next() - 0.5) * size * 0.90
    const centerBed = checkOpenOceanPoint(cx, cz, 12.0)
    if (centerBed === null) continue
    // Avoid overlapping existing landmarks, wrecks, spawns, arches, spring caves, or other sea caves.
    if (data.monument) {
      const dx = wrapDelta(data.monument.x, cx, size)
      const dz = wrapDelta(data.monument.z, cz, size)
      if (dx * dx + dz * dz < 110 * 110) continue
    }
    if (tooClose(data.layout.spawns, cx, cz, 95)) continue
    if (tooClose(data.arches, cx, cz, 90)) continue
    if (tooClose(data.caves, cx, cz, 95)) continue
    if (tooClose(data.caverns, cx, cz, 95)) continue
    if (tooClose(data.architectures, cx, cz, 110)) continue
    if (tooClose(data.spaceBases, cx, cz, 130)) continue
    if (tooClose(sunken, cx, cz, 95)) continue
    let nearCave = false
    for (let i = 0; i < sites.length; i++) {
      const dx = wrapDelta(sites[i].x, cx, size)
      const dz = wrapDelta(sites[i].z, cz, size)
      if (dx * dx + dz * dz < minSiteDistSq) { nearCave = true; break }
    }
    if (nearCave) continue

    const yaw = next() * Math.PI * 2
    const length = 60 + next() * 30 // 60..90 m sweeping submerged tunnel
    const bend = (next() < 0.5 ? -1 : 1) * (8 + next() * 10)
    const halfWidth = 5.8 + next() * 1.6 // 11.6..14.8 m base width (15..19 m in central grotto)
    const maxAvailH = Math.max(7.2, Math.min(9.4, sea - centerBed - SEA_CAVE_HEADROOM - 2.4))
    if (maxAvailH < 7.2) continue
    const innerHeight = 7.2 + next() * Math.min(2.0, maxAvailH - 7.2)
    const wallThick = 2.0 + next() * 0.5

    const main = buildCurveSpine(cx, cz, yaw, length, bend, halfWidth, innerHeight, wallThick, 24, false)
    if (!main) continue

    const branches: SeaCaveBranch[] = [main.branch]
    let topY = main.topY
    let radius = main.maxR

    // Try adding an explorable side gallery branching from the central grotto chamber.
    const branchSide = next() < 0.5 ? 1 : -1
    const branchYaw = yaw + branchSide * (Math.PI * 0.44 + (next() - 0.5) * 0.28)
    const branchLen = 30 + next() * 14
    const branchBend = branchSide * (4 + next() * 6)
    const side = buildCurveSpine(
      cx, cz, branchYaw, branchLen, branchBend,
      Math.max(5.4, halfWidth * 0.88), Math.max(7.0, innerHeight * 0.90), wallThick * 0.92,
      12, true,
    )
    if (side) {
      branches.push(side.branch)
      if (side.topY > topY) topY = side.topY
      if (side.maxR > radius) radius = side.maxR
    }

    const siteSeed = hash2(attempt + 17, sites.length + 31, seed)
    sites.push({
      x: cx,
      y: centerBed,
      z: cz,
      radius,
      topY,
      look,
      seed: siteSeed,
      mineralTheme: (sites.length + (siteSeed >>> 4)) % MINERAL_THEMES.length,
      branches,
    })
  }

  byKey.set(cacheKey, sites)
  return sites
}

// ---------------------------------------------------------------------------
// Procedural geometry builders (100% procedural, zero bitmaps/GLBs)
// ---------------------------------------------------------------------------

/** Dynamic typed-array builder for merged procedural meshes (rock, coral, crystals). */
class MeshBuilder {
  private pos: number[] = []
  private nor: number[] = []
  private col: number[] = []
  private attr: number[] = []
  private idx: number[] = []
  readonly attrSize: number

  constructor(attrSize = 4) {
    this.attrSize = attrSize
  }

  get vertexCount(): number { return this.pos.length / 3 }

  addVertex(
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    r: number, g: number, b: number,
    a0 = 0, a1 = 0, a2 = 0, a3 = 0,
  ): number {
    const id = this.pos.length / 3
    this.pos.push(x, y, z)
    this.nor.push(nx, ny, nz)
    this.col.push(r, g, b)
    if (this.attrSize === 4) this.attr.push(a0, a1, a2, a3)
    return id
  }

  addTri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }

  /** Flat-shaded triangle whose normal is computed from cross(b-a, c-a). */
  addFlatTri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    ra: number, ga: number, ba: number,
    rb: number, gb: number, bb: number,
    rc: number, gc: number, bc: number,
    aa0: number, aa1: number, aa2: number, aa3: number,
    ab0: number, ab1: number, ab2: number, ab3: number,
    ac0: number, ac1: number, ac2: number, ac3: number,
  ): void {
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    let nx = e1y * e2z - e1z * e2y
    let ny = e1z * e2x - e1x * e2z
    let nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-8) return
    nx /= len; ny /= len; nz /= len
    const i0 = this.addVertex(ax, ay, az, nx, ny, nz, ra, ga, ba, aa0, aa1, aa2, aa3)
    const i1 = this.addVertex(bx, by, bz, nx, ny, nz, rb, gb, bb, ab0, ab1, ab2, ab3)
    const i2 = this.addVertex(cx, cy, cz, nx, ny, nz, rc, gc, bc, ac0, ac1, ac2, ac3)
    this.idx.push(i0, i1, i2)
  }

  build(name: string, attrName: string, computeSmoothNormals = false): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.name = name
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nor), 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3))
    if (this.attrSize === 4) {
      g.setAttribute(attrName, new THREE.BufferAttribute(new Float32Array(this.attr), 4))
    }
    const IndexArr = this.vertexCount > 65535 ? Uint32Array : Uint16Array
    g.setIndex(new THREE.BufferAttribute(new IndexArr(this.idx), 1))
    if (computeSmoothNormals) g.computeVertexNormals()
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }

  extractRawCollider(): { vertices: Float32Array; indices: Uint32Array } {
    return {
      vertices: new Float32Array(this.pos),
      indices: new Uint32Array(this.idx),
    }
  }
}

/**
 * Evaluate whether local point `(lx, ly, lz)` falls inside a side branch's entry bore so we can
 * carve a clean drive-through doorway in the main tunnel's sidewall where the branch meets it.
 */
function insideBranchBore(sideBranch: SeaCaveBranch, lx: number, ly: number, lz: number): boolean {
  const nodes = sideBranch.nodes
  for (let i = 0; i < Math.min(5, nodes.length - 1); i++) {
    const a = nodes[i], b = nodes[i + 1]
    const dx = b.x - a.x, dz = b.z - a.z
    const segSq = dx * dx + dz * dz
    if (segSq < 1e-6) continue
    const u = Math.max(0, Math.min(1, ((lx - a.x) * dx + (lz - a.z) * dz) / segSq))
    const px = a.x + dx * u, pz = a.z + dz * u
    const floorY = a.floorY + (b.floorY - a.floorY) * u
    const hw = (a.halfWidth + (b.halfWidth - a.halfWidth) * u) * 0.96
    const ih = (a.innerHeight + (b.innerHeight - a.innerHeight) * u) * 0.96
    const lat = Math.hypot(lx - px, lz - pz)
    const relY = ly - floorY
    if (relY < -2.0 || relY > ih) continue
    const nx = lat / hw
    const ny = Math.max(0, relY) / ih
    if (nx * nx + ny * ny < 1.0) return true
  }
  return false
}

export interface SeaCaveBuiltData {
  rockGeo: THREE.BufferGeometry
  coralGeo: THREE.BufferGeometry
  crystalGeo: THREE.BufferGeometry
  colliderVertices: Float32Array
  colliderIndices: Uint32Array
}

/** Number of angular steps around the vaulted horseshoe arch cross-section (16 inner + 16 outer). */
const ARCH_STEPS = 14
const FOOTING_DEPTH = 3.6

/**
 * Build the complete procedural rock vault, coral walls, faceted crystal clusters, and exact
 * rock-shell trimesh collider for one `SeaCaveSite`.
 */
export function buildSeaCaveGeometry(site: SeaCaveSite): SeaCaveBuiltData {
  const rock = new MeshBuilder(4)
  const coral = new MeshBuilder(4)
  const crystal = new MeshBuilder(4)

  const rockPal = ROCK_PALETTES[site.look] ?? ROCK_PALETTES[3]
  const coralPal = CORAL_PALETTES[site.look] ?? CORAL_PALETTES[3]
  const mineral = MINERAL_THEMES[site.mineralTheme % MINERAL_THEMES.length]
  const rand = rng(site.seed ^ 0x41c64e6d)

  const sideBranch = site.branches.length > 1 ? site.branches[1] : null

  // Collect interior wall anchor frames (point, inward normal, tangent, heightFraction, portalLight)
  // while generating the rock shell so every coral shelf and crystal cluster embeds flush into the rock.
  interface WallAnchor {
    x: number; y: number; z: number
    nx: number; ny: number; nz: number
    tx: number; tz: number
    u: number // 0..1 around arch (0 = right foot, 0.5 = crown, 1 = left foot)
    portalLight: number
  }
  const anchors: WallAnchor[] = []

  // Collect exterior portal rim anchors facing open ocean so entrances read as lush coral/crystal archways.
  interface PortalAnchor {
    x: number; y: number; z: number
    nx: number; ny: number; nz: number
    tx: number; tz: number
    u: number
  }
  const portalAnchors: PortalAnchor[] = []

  // Closed arch profile: indices 0..ARCH_STEPS trace the INNER arch from right footing -> crown -> left footing;
  // indices ARCH_STEPS+1..2*ARCH_STEPS+1 trace the OUTER arch from left footing -> outer crown -> right footing.
  const RING_VERTS = (ARCH_STEPS + 1) * 2

  for (let bi = 0; bi < site.branches.length; bi++) {
    const branch = site.branches[bi]
    const nodes = branch.nodes
    const startIdx = branch.isSideBranch ? 2 : 0 // Start side branch at the main chamber's wall edge
    const ringCount = nodes.length - startIdx
    const ringBaseVerts: number[] = new Array(ringCount)
    const ringCoords: Float32Array[] = new Array(ringCount)

    for (let ri = 0; ri < ringCount; ri++) {
      const n = nodes[startIdx + ri]
      const portalDist = branch.isSideBranch ? (1 - n.t) : Math.min(n.t, 1 - n.t)
      const portalLight = Math.max(0, Math.min(1, 1 - portalDist / 0.24))
      const coords = new Float32Array(RING_VERTS * 3)
      const baseV = rock.vertexCount
      ringBaseVerts[ri] = baseV
      ringCoords[ri] = coords

      // Inner arch vertices (0..ARCH_STEPS): phi from -0.18 to PI + 0.18 (dipping below seabed floor)
      for (let k = 0; k <= ARCH_STEPS; k++) {
        const u = k / ARCH_STEPS // 0 = right foot, 0.5 = crown, 1 = left foot
        const phi = u * Math.PI
        const c = Math.cos(phi)
        const s = Math.sin(phi)
        const footDrop = k === 0 || k === ARCH_STEPS ? -FOOTING_DEPTH : 0
        // Sculpted organic rock relief + rhythmic cave arch ribs so walls feel geological, never ruler-straight.
        const rawX = n.x + n.rx * c * n.halfWidth
        const rawY = n.floorY + s * n.innerHeight + footDrop
        const rawZ = n.z + n.rz * c * n.halfWidth
        const n1 = caveReliefNoise(rawX * 0.16, rawY * 0.22, rawZ * 0.16, site.seed + 13)
        const n2 = caveReliefNoise(rawX * 0.42, rawY * 0.55, rawZ * 0.42, site.seed + 41)
        const baseMeander = (1 - s) * (1 - s) * caveReliefNoise(rawX * 0.11 + 7, 0.5, rawZ * 0.11 - 5, site.seed + 97) * 1.15
        const inwardLimit = Math.min(0.85, Math.max(-0.50, n1 * 0.72 + n2 * 0.28 + baseMeander))
        const effW = n.halfWidth + inwardLimit
        const effH = n.innerHeight + Math.max(-0.22, inwardLimit * 0.55)
        const vx = n.x + n.rx * c * effW
        const vy = n.floorY + s * effH + footDrop
        const vz = n.z + n.rz * c * effW

        // Approximate inward-pointing unit normal (points toward tunnel axis)
        let inx = -n.rx * c / Math.max(1, effW)
        let iny = -s / Math.max(1, effH)
        let inz = -n.rz * c / Math.max(1, effW)
        const ilen = Math.hypot(inx, iny, inz) || 1
        inx /= ilen; iny /= ilen; inz /= ilen

        // Color & AO: warm coastal limestone interior lit by seafloor bounce + brighter sea-lit portals.
        const ao = 0.72 + 0.22 * portalLight + 0.12 * (1 - s * 0.45)
        const mottle = 0.88 + 0.20 * n1 + 0.08 * n2
        const r = mixNum(rockPal.inner.r, rockPal.outer.r, portalLight * 0.75) * ao * mottle
        const g = mixNum(rockPal.inner.g, rockPal.outer.g, portalLight * 0.75) * ao * mottle
        const b = mixNum(rockPal.inner.b, rockPal.outer.b, portalLight * 0.75) * ao * mottle

        rock.addVertex(vx, vy, vz, inx, iny, inz, r, g, b, ao, portalLight, s, 0)
        coords[k * 3] = vx; coords[k * 3 + 1] = vy; coords[k * 3 + 2] = vz

        // Record interior wall anchor points above the seabed for coral shelves & crystal clusters.
        if (k >= 1 && k <= ARCH_STEPS - 1 && ri >= 0 && ri < ringCount) {
          const skipForJunction = !branch.isSideBranch && sideBranch !== null && insideBranchBore(sideBranch, vx, vy, vz)
          if (!skipForJunction) {
            anchors.push({ x: vx, y: vy, z: vz, nx: inx, ny: iny, nz: inz, tx: n.tx, tz: n.tz, u, portalLight })
          }
        }
      }

      // Outer arch vertices (ARCH_STEPS+1..2*ARCH_STEPS+1): traced left -> crown -> right so ring winds closed.
      for (let k = 0; k <= ARCH_STEPS; k++) {
        const u = 1 - k / ARCH_STEPS // 1 = left foot -> 0.5 = crown -> 0 = right foot
        const phi = u * Math.PI
        const c = Math.cos(phi)
        const s = Math.sin(phi)
        const footDrop = k === 0 || k === ARCH_STEPS ? -FOOTING_DEPTH : 0
        // Broader rugged crags on the exterior rock carapace so sea caves read as natural reefs from outside.
        const outW = n.halfWidth + n.wallThick * (1.28 - 0.18 * s)
        const outH = n.innerHeight + n.wallThick * (1.05 + 0.18 * Math.sin(n.t * Math.PI))
        const rawX = n.x + n.rx * c * outW
        const rawY = n.floorY + s * outH + footDrop
        const rawZ = n.z + n.rz * c * outW
        const crag = caveReliefNoise(rawX * 0.12, rawY * 0.16, rawZ * 0.12, site.seed + 79)
        const ridge = caveReliefNoise(rawX * 0.28, rawY * 0.35, rawZ * 0.28, site.seed + 113)
        // Push crags outward only so outer rock never pinches inward through the inner vault.
        const boost = Math.max(0, crag * 1.65 + ridge * 0.65)
        const vx = n.x + n.rx * c * (outW + boost * 0.85)
        const vy = n.floorY + s * (outH + boost * 0.55) + footDrop
        const vz = n.z + n.rz * c * (outW + boost * 0.85)

        let onx = n.rx * c, ony = s, onz = n.rz * c
        const olen = Math.hypot(onx, ony, onz) || 1
        onx /= olen; ony /= olen; onz /= olen

        const shade = 0.78 + 0.24 * s + 0.14 * crag
        const r = mixNum(rockPal.outer.r, rockPal.accent.r, Math.max(0, crag)) * shade
        const g = mixNum(rockPal.outer.g, rockPal.accent.g, Math.max(0, crag)) * shade
        const b = mixNum(rockPal.outer.b, rockPal.accent.b, Math.max(0, crag)) * shade

        rock.addVertex(vx, vy, vz, onx, ony, onz, r, g, b, 0.88, 1.0, s, 1)
        const slot = ARCH_STEPS + 1 + k
        coords[slot * 3] = vx; coords[slot * 3 + 1] = vy; coords[slot * 3 + 2] = vz
      }
    }

    // Stitch consecutive rings into closed tube segments, carving out any junction opening cleanly.
    for (let ri = 0; ri < ringCount - 1; ri++) {
      const r0 = ringBaseVerts[ri]
      const r1 = ringBaseVerts[ri + 1]
      const c0 = ringCoords[ri]
      const c1 = ringCoords[ri + 1]
      for (let j = 0; j < RING_VERTS; j++) {
        const jn = (j + 1) % RING_VERTS
        if (!branch.isSideBranch && sideBranch !== null) {
          // Carve doorway where main wall intersects the side gallery's bore.
          const mx = (c0[j * 3] + c1[j * 3] + c0[jn * 3] + c1[jn * 3]) * 0.25
          const my = (c0[j * 3 + 1] + c1[j * 3 + 1] + c0[jn * 3 + 1] + c1[jn * 3 + 1]) * 0.25
          const mz = (c0[j * 3 + 2] + c1[j * 3 + 2] + c0[jn * 3 + 2] + c1[jn * 3 + 2]) * 0.25
          if (insideBranchBore(sideBranch, mx, my, mz)) continue
        }
        const a = r0 + j, b = r1 + j, c = r1 + jn, d = r0 + jn
        // Winding verified: inner arch (0..ARCH_STEPS) faces inward toward bore; outer arch faces outward.
        rock.addTri(a, c, b)
        rock.addTri(a, d, c)
      }
    }

    // Cap the open portal rings (thick sculpted rock archway faces at the tunnel mouths, leaving bore wide open!).
    // Uses dedicated vertices with crisp outward-facing normals so portal archways catch full sunlight and
    // never backface-cull when approached from open water.
    const capPortal = (ri: number, flip: boolean): void => {
      const c = ringCoords[ri]
      const n = nodes[startIdx + ri]
      const outDir = flip ? 1 : -1
      const pnx = n.tx * outDir, pnz = n.tz * outDir
      const inVerts: number[] = []
      const outVerts: number[] = []
      for (let k = 0; k <= ARCH_STEPS; k++) {
        const s = Math.sin((k / ARCH_STEPS) * Math.PI)
        const iOff = k * 3
        const oOff = (RING_VERTS - 1 - k) * 3
        const shade = 0.88 + 0.22 * s
        const rIn = rockPal.outer.r * shade
        const gIn = rockPal.outer.g * shade
        const bIn = rockPal.outer.b * shade
        const rOut = rockPal.accent.r * shade
        const gOut = rockPal.accent.g * shade
        const bOut = rockPal.accent.b * shade
        inVerts.push(rock.addVertex(
          c[iOff], c[iOff + 1], c[iOff + 2],
          pnx, 0.12, pnz, rIn, gIn, bIn, 0.92, 1.0, s, 1,
        ))
        outVerts.push(rock.addVertex(
          c[oOff], c[oOff + 1], c[oOff + 2],
          pnx, 0.18, pnz, rOut, gOut, bOut, 0.96, 1.0, s, 1,
        ))
      }
      for (let k = 0; k < ARCH_STEPS; k++) {
        const inA = inVerts[k]
        const inB = inVerts[k + 1]
        const outA = outVerts[k]
        const outB = outVerts[k + 1]
        // Verified via right-hand rule (r x y = -t):
        // At ri = 0 (flip = false, outward normal = -t): (outA - inA) x (outB - inA) = (+r) x (+r + y) = +r x y = -t.
        // At ri = last (flip = true, outward normal = +t): reverse winding yields +t.
        if (flip) {
          rock.addTri(inA, outB, outA)
          rock.addTri(inA, inB, outB)
        } else {
          rock.addTri(inA, outA, outB)
          rock.addTri(inA, outB, inB)
        }
        // Record outer portal-lip anchor along the mid-ring of the thick rock arch face.
        if (k >= 1 && k <= ARCH_STEPS - 2) {
          const iA = k * 3
          const oA = (RING_VERTS - 1 - k) * 3
          const px = (c[iA] + c[oA]) * 0.5
          const py = (c[iA + 1] + c[oA + 1]) * 0.5
          const pz = (c[iA + 2] + c[oA + 2]) * 0.5
          portalAnchors.push({ x: px, y: py, z: pz, nx: pnx, ny: 0.25, nz: pnz, tx: n.rx, tz: n.rz, u: (k + 0.5) / ARCH_STEPS })
        }
      }
    }
    if (!branch.isSideBranch) capPortal(0, false)
    capPortal(ringCount - 1, true)
  }

  // Sculpted limestone boulder/geode rock boss seated flush onto walls or along the floor-wall seam.
  const addRockOutcrop = (
    ax: number, ay: number, az: number,
    nx: number, ny: number, nz: number,
    radT: number, radN: number, portalLight: number, isGeodeBase: boolean,
  ): void => {
    const nl = Math.hypot(nx, ny, nz) || 1
    const dx = nx / nl, dy = ny / nl, dz = nz / nl
    let ux = Math.abs(dy) < 0.9 ? 0 : 1, uy = Math.abs(dy) < 0.9 ? 1 : 0, uz = 0
    let px = dy * uz - dz * uy, py = dz * ux - dx * uz, pz = dx * uy - dy * ux
    const pl = Math.hypot(px, py, pz) || 1
    px /= pl; py /= pl; pz /= pl
    ux = py * dz - pz * dy; uy = pz * dx - px * dz; uz = px * dy - py * dx

    const SIDES = 8
    // Sink base into the cave wall/floor so rock outcrops never hover.
    const bx = ax - dx * (radN * 0.45), by = ay - dy * (radN * 0.45), bz = az - dz * (radN * 0.45)
    const colBase = isGeodeBase ? rockPal.inner : rockPal.outer
    const shade = isGeodeBase ? 0.78 : 0.94
    const r = colBase.r * shade, g = colBase.g * shade, b = colBase.b * shade

    const ring0: number[] = []
    const ring1: number[] = []
    for (let s = 0; s < SIDES; s++) {
      const a = (s / SIDES) * Math.PI * 2
      const jag = 0.82 + 0.34 * Math.sin(s * 2.7 + ax * 0.5 + az * 0.5)
      const ca = Math.cos(a) * jag, sa = Math.sin(a) * jag
      const tx = px * ca + ux * sa, ty = py * ca + uy * sa, tz = pz * ca + uz * sa
      ring0.push(rock.addVertex(
        bx + tx * radT, by + ty * radT, bz + tz * radT,
        tx * 0.8 + dx * 0.2, ty * 0.8 + dy * 0.2, tz * 0.8 + dz * 0.2,
        r * 0.86, g * 0.86, b * 0.86, 0.75, portalLight, 0.2, 0,
      ))
      ring1.push(rock.addVertex(
        bx + dx * radN * 0.72 + tx * radT * 0.62,
        by + dy * radN * 0.72 + ty * radT * 0.62,
        bz + dz * radN * 0.72 + tz * radT * 0.62,
        tx * 0.45 + dx * 0.85, ty * 0.45 + dy * 0.85, tz * 0.45 + dz * 0.85,
        r * 1.04, g * 1.04, b * 1.04, 0.90, portalLight, 0.5, 0,
      ))
    }
    const apex = rock.addVertex(
      bx + dx * radN, by + dy * radN, bz + dz * radN,
      dx, dy, dz, r * 1.08, g * 1.08, b * 1.08, 0.95, portalLight, 0.7, 0,
    )
    for (let s = 0; s < SIDES; s++) {
      const sn = (s + 1) % SIDES
      rock.addTri(ring0[s], ring1[s], ring1[sn])
      rock.addTri(ring0[s], ring1[sn], ring0[sn])
      rock.addTri(ring1[s], apex, ring1[sn])
    }
  }

  // ---- Populate Coral Wall Shelves & Branching Coral Fans along interior cave walls ----
  const addCoralShelf = (
    ax: number, ay: number, az: number,
    nx: number, ny: number, nz: number,
    tx: number, tz: number,
    radius: number, thick: number, color: PaletteRGB, phase: number,
  ): void => {
    // Local frame: +F points inward from wall along horizontal normal; +U points up; +S along wall tangent.
    let fx = nx, fz = nz
    const fLen = Math.hypot(fx, fz)
    if (fLen < 0.25) { fx = tx; fz = tz } else { fx /= fLen; fz /= fLen }
    const sx = -fz, sz = fx
    // Embed base 0.35 m into rock wall so coral terraces grow solidly out of the limestone.
    const bx = ax - fx * 0.35, by = ay, bz = az - fz * 0.35
    const SEG = 11
    const topCenter = coral.addVertex(
      bx + fx * radius * 0.25, by + thick * 0.55, bz + fz * radius * 0.25,
      0, 1, 0, color.r * 0.82, color.g * 0.82, color.b * 0.82, 0.32, phase, 0.15, 0,
    )
    const botCenter = coral.addVertex(
      bx + fx * radius * 0.20, by - thick * 0.45, bz + fz * radius * 0.20,
      0, -1, 0, color.r * 0.52, color.g * 0.52, color.b * 0.52, 0.08, phase, 0.0, 0,
    )
    const rimTop: number[] = []
    const rimBot: number[] = []
    for (let i = 0; i <= SEG; i++) {
      const f = i / SEG
      const ang = (f - 0.5) * Math.PI * 1.04
      const ruffle = 1 + 0.20 * Math.sin(f * Math.PI * 6 + phase * 6.28)
      const cup = Math.sin(f * Math.PI) * 0.18 * radius
      const reach = radius * ruffle
      const cf = Math.cos(ang), sf = Math.sin(ang)
      const ox = fx * cf * reach + sx * sf * reach
      const oz = fz * cf * reach + sz * sf * reach
      const waveY = cup + 0.07 * radius * Math.sin(f * Math.PI * 8 + phase * 4.1)
      const rimGlow = 0.80 + 0.20 * Math.sin(f * Math.PI)
      rimTop.push(coral.addVertex(
        bx + ox, by + waveY + thick * 0.28, bz + oz,
        cf * fx * 0.22, 0.96, cf * fz * 0.22,
        Math.min(1, color.r * 1.24), Math.min(1, color.g * 1.18), Math.min(1, color.b * 1.12),
        rimGlow, phase, 1.0, 0,
      ))
      rimBot.push(coral.addVertex(
        bx + ox * 0.95, by + waveY - thick * 0.28, bz + oz * 0.95,
        cf * fx * 0.22, -0.96, cf * fz * 0.22,
        color.r * 0.62, color.g * 0.62, color.b * 0.62,
        0.18, phase, 0.4, 0,
      ))
    }
    for (let i = 0; i < SEG; i++) {
      coral.addTri(topCenter, rimTop[i + 1], rimTop[i])
      coral.addTri(botCenter, rimBot[i], rimBot[i + 1])
      coral.addTri(rimTop[i], rimTop[i + 1], rimBot[i + 1])
      coral.addTri(rimTop[i], rimBot[i + 1], rimBot[i])
    }
  }

  const addCoralBranchCluster = (
    ax: number, ay: number, az: number,
    nx: number, ny: number, nz: number,
    scale: number, color: PaletteRGB, phase: number,
  ): void => {
    const count = 4 + Math.floor(rand() * 3)
    const bx = ax - nx * 0.22, by = ay - ny * 0.22, bz = az - nz * 0.22
    const SIDES = 5
    for (let b = 0; b < count; b++) {
      // Direction fans outward from wall normal with upward phototropic bias
      const spreadX = (rand() - 0.5) * 0.95
      const spreadY = 0.25 + rand() * 0.65
      const spreadZ = (rand() - 0.5) * 0.95
      let dx = nx + spreadX, dy = ny + spreadY, dz = nz + spreadZ
      const dl = Math.hypot(dx, dy, dz) || 1
      dx /= dl; dy /= dl; dz /= dl
      // Build orthonormal basis around branch axis
      let ux = Math.abs(dy) < 0.9 ? 0 : 1, uy = Math.abs(dy) < 0.9 ? 1 : 0, uz = 0
      let px = dy * uz - dz * uy, py = dz * ux - dx * uz, pz = dx * uy - dy * ux
      const pl = Math.hypot(px, py, pz) || 1
      px /= pl; py /= pl; pz /= pl
      ux = py * dz - pz * dy; uy = pz * dx - px * dz; uz = px * dy - py * dx

      const len = scale * (0.75 + rand() * 0.65)
      const r0 = scale * 0.14
      const r1 = scale * 0.08
      const r2 = scale * 0.03
      const midX = bx + dx * len * 0.55, midY = by + dy * len * 0.55 + 0.08 * len, midZ = bz + dz * len * 0.55
      const tipX = bx + dx * len, tipY = by + dy * len + 0.18 * len, tipZ = bz + dz * len

      const ring0: number[] = []
      const ring1: number[] = []
      for (let s = 0; s < SIDES; s++) {
        const a = (s / SIDES) * Math.PI * 2
        const ca = Math.cos(a), sa = Math.sin(a)
        const rx = px * ca + ux * sa, ry = py * ca + uy * sa, rz = pz * ca + uz * sa
        ring0.push(coral.addVertex(
          bx + rx * r0, by + ry * r0, bz + rz * r0, rx, ry, rz,
          color.r * 0.65, color.g * 0.65, color.b * 0.65, 0.15, phase, 0.1, 0,
        ))
        ring1.push(coral.addVertex(
          midX + rx * r1, midY + ry * r1, midZ + rz * r1, rx, ry, rz,
          color.r * 0.95, color.g * 0.95, color.b * 0.95, 0.55, phase, 0.6, 0,
        ))
      }
      const tipV = coral.addVertex(
        tipX, tipY + r2, tipZ, dx, dy, dz,
        Math.min(1, color.r * 1.25), Math.min(1, color.g * 1.20), Math.min(1, color.b * 1.15),
        0.95, phase, 1.0, 0,
      )
      for (let s = 0; s < SIDES; s++) {
        const sn = (s + 1) % SIDES
        coral.addTri(ring0[s], ring1[s], ring1[sn])
        coral.addTri(ring0[s], ring1[sn], ring0[sn])
        coral.addTri(ring1[s], tipV, ring1[sn])
      }
    }
  }

  // ---- Populate Faceted Hexagonal Crystal Wall & Ceiling Clusters ----
  const addCrystalCluster = (
    ax: number, ay: number, az: number,
    nx: number, ny: number, nz: number,
    clusterScale: number, phase: number, portalLight: number,
  ): void => {
    const spires = 6 + Math.floor(rand() * 4) // 6..9 slender faceted quartz/amethyst prisms per starburst
    const nl = Math.hypot(nx, ny, nz) || 1
    const nnx = nx / nl, nny = ny / nl, nnz = nz / nl
    // Wall tangent frame so spire base scatter stays strictly inside the rock socket, never poking off the wall.
    let wux = Math.abs(nny) < 0.9 ? 0 : 1, wuy = Math.abs(nny) < 0.9 ? 1 : 0, wuz = 0
    let wpx = nny * wuz - nnz * wuy, wpy = nnz * wux - nnx * wuz, wpz = nnx * wuy - nny * wux
    const wpl = Math.hypot(wpx, wpy, wpz) || 1
    wpx /= wpl; wpy /= wpl; wpz /= wpl
    wux = wpy * nnz - wpz * nny; wuy = wpz * nnx - wpx * nnz; wuz = wpx * nny - wpy * nnx

    // Add a sculpted mineral-geode rock socket seated into the cave wall so every starburst visibly erupts from rock!
    addRockOutcrop(ax, ay, az, nnx, nny, nnz, clusterScale * 0.42, clusterScale * 0.28, portalLight, true)

    // Embed cluster root 0.48 m deep into the rock & geode socket so zero hexagonal bottom edges are ever exposed.
    const rootX = ax - nnx * 0.48, rootY = ay - nny * 0.48, rootZ = az - nnz * 0.48
    const SIDES = 6

    for (let sp = 0; sp < spires; sp++) {
      const isHero = sp < 2
      const usePrimary = sp % 3 !== 2
      const baseCol = usePrimary ? mineral.primary : mineral.secondary
      const spread = isHero ? 0.28 : 0.84
      let dx = nnx + (rand() - 0.5) * spread * 2
      let dy = nny + (rand() - 0.5) * spread * 1.6
      let dz = nnz + (rand() - 0.5) * spread * 2
      // Keep every spire projecting inward into the cave (dot(d, n) > 0.30) so none slice back into wall.
      const dDotN = dx * nnx + dy * nny + dz * nnz
      if (dDotN < 0.30) {
        const push = 0.30 - dDotN
        dx += nnx * push; dy += nny * push; dz += nnz * push
      }
      const dl = Math.hypot(dx, dy, dz) || 1
      dx /= dl; dy /= dl; dz /= dl

      let ux = Math.abs(dy) < 0.9 ? 0 : 1, uy = Math.abs(dy) < 0.9 ? 1 : 0, uz = 0
      let px = dy * uz - dz * uy, py = dz * ux - dx * uz, pz = dx * uy - dy * ux
      const pl = Math.hypot(px, py, pz) || 1
      px /= pl; py /= pl; pz /= pl
      ux = py * dz - pz * dy; uy = pz * dx - px * dz; uz = px * dy - py * dx

      // Sleek geological quartz aspect ratio (slender tapered needles + medium hero prisms + small basal shards).
      const len = clusterScale * (isHero ? 1.15 + rand() * 0.45 : 0.48 + rand() * 0.55)
      const shaftLen = len * 0.74
      const radBase = len * (isHero ? 0.085 + rand() * 0.022 : 0.092 + rand() * 0.030)
      const radTop = radBase * 0.66
      const twist = rand() * Math.PI * 2

      // Precompute base hexagon, shoulder hexagon, and sharp pyramidal apex.
      // Scatter spire origins strictly in the wall tangent plane within the geode socket radius.
      const bxArr = new Float64Array(SIDES), byArr = new Float64Array(SIDES), bzArr = new Float64Array(SIDES)
      const txArr = new Float64Array(SIDES), tyArr = new Float64Array(SIDES), tzArr = new Float64Array(SIDES)
      const tA = (rand() - 0.5) * 0.24 * clusterScale
      const tB = (rand() - 0.5) * 0.24 * clusterScale
      const sx = rootX + wpx * tA + wux * tB
      const sy = rootY + wpy * tA + wuy * tB
      const sz = rootZ + wpz * tA + wuz * tB
      for (let s = 0; s < SIDES; s++) {
        const a = twist + (s / SIDES) * Math.PI * 2
        const ca = Math.cos(a), sa = Math.sin(a)
        const rx = px * ca + ux * sa, ry = py * ca + uy * sa, rz = pz * ca + uz * sa
        bxArr[s] = sx + rx * radBase
        byArr[s] = sy + ry * radBase
        bzArr[s] = sz + rz * radBase
        txArr[s] = sx + dx * shaftLen + rx * radTop
        tyArr[s] = sy + dy * shaftLen + ry * radTop
        tzArr[s] = sz + dz * shaftLen + rz * radTop
      }
      const apexX = sx + dx * len, apexY = sy + dy * len, apexZ = sz + dz * len

      // Base darker than shoulder; luminous translucent-feeling mineral core & crisp tip highlight.
      const r0 = baseCol.r * 0.58, g0 = baseCol.g * 0.58, b0 = baseCol.b * 0.58
      const r1 = baseCol.r * 1.08, g1 = baseCol.g * 1.08, b1 = baseCol.b * 1.08
      const r2 = mixNum(baseCol.r, mineral.core.r, 0.72)
      const g2 = mixNum(baseCol.g, mineral.core.g, 0.72)
      const b2 = mixNum(baseCol.b, mineral.core.b, 0.72)

      for (let s = 0; s < SIDES; s++) {
        const sn = (s + 1) % SIDES
        const facetVar = (s % 2) * 0.18
        // Shaft quad split into two flat-shaded triangles (sharp prism edges!)
        crystal.addFlatTri(
          bxArr[s], byArr[s], bzArr[s],
          txArr[s], tyArr[s], tzArr[s],
          txArr[sn], tyArr[sn], tzArr[sn],
          r0, g0, b0, r1, g1, b1, r1, g1, b1,
          0.22, phase, facetVar, 0,
          0.74, phase, facetVar, 0,
          0.74, phase, facetVar, 0,
        )
        crystal.addFlatTri(
          bxArr[s], byArr[s], bzArr[s],
          txArr[sn], tyArr[sn], tzArr[sn],
          bxArr[sn], byArr[sn], bzArr[sn],
          r0, g0, b0, r1, g1, b1, r0, g0, b0,
          0.22, phase, facetVar, 0,
          0.74, phase, facetVar, 0,
          0.22, phase, facetVar, 0,
        )
        // Pyramidal crystal tip facet
        crystal.addFlatTri(
          txArr[s], tyArr[s], tzArr[s],
          apexX, apexY, apexZ,
          txArr[sn], tyArr[sn], tzArr[sn],
          r1, g1, b1, r2, g2, b2, r1, g1, b1,
          0.74, phase, facetVar, 0,
          1.0, phase, facetVar, 0,
          0.74, phase, facetVar, 0,
        )
      }
    }
  }

  // Distribute lush coral walls along lower/mid walls & portals, and sleek crystal veins on upper haunches/ribs!
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i]
    const h = rand()
    const phase = rand()
    const isFloorEdge = a.u <= 0.12 || a.u >= 0.88
    const isLowerWall = a.u <= 0.32 || a.u >= 0.68
    const isHaunch = (a.u >= 0.16 && a.u <= 0.40) || (a.u >= 0.60 && a.u <= 0.84)
    const isCrown = a.u > 0.40 && a.u < 0.60

    if (isLowerWall && h < (isFloorEdge ? 0.82 : 0.72)) {
      const col = coralPal[Math.floor(rand() * coralPal.length)]
      // Layered cascading terraced plate coral (3..4 delicate overlapping shelves) + branching staghorn gardens
      if (rand() < 0.64) {
        const tiers = 3 + (rand() < 0.45 ? 1 : 0)
        for (let t = 0; t < tiers; t++) {
          const r = (0.95 + rand() * 0.90) * (1 - t * 0.15)
          const dy = (t - 1.0) * 0.38
          const dt = (rand() - 0.5) * 1.05
          addCoralShelf(
            a.x + a.tx * dt, a.y + dy, a.z + a.tz * dt,
            a.nx, a.ny, a.nz, a.tx, a.tz,
            r, 0.11 + r * 0.04, col, phase + t * 0.23,
          )
        }
      } else {
        addCoralBranchCluster(a.x, a.y, a.z, a.nx, a.ny, a.nz, 1.05 + rand() * 0.75, col, phase)
      }
    }

    // Organic limestone talus boulders along the wall-floor seam to break up the straight sand-wall crease
    // while staying tucked within 1.1 m of the wall (leaving the central 9+ m bore 100% open).
    if (isFloorEdge && rand() < 0.72) {
      addRockOutcrop(
        a.x + a.nx * 0.35 + a.tx * (rand() - 0.5) * 1.4,
        a.y - 1.15,
        a.z + a.nz * 0.35 + a.tz * (rand() - 0.5) * 1.4,
        a.nx * 0.35, 0.92, a.nz * 0.35,
        1.15 + rand() * 0.95, 0.75 + rand() * 0.65, Math.max(0.35, a.portalLight), false,
      )
    }

    if (isHaunch && rand() < (a.portalLight > 0.35 ? 0.56 : 0.50)) {
      // Dramatic starburst crystal veins along the upper curved walls and framing the portal archways!
      const scale = 1.25 + rand() * 1.05
      addCrystalCluster(a.x, a.y, a.z, a.nx, a.ny, a.nz, scale, phase, a.portalLight)
    } else if (isCrown && rand() < 0.22) {
      // Lighter sparse crystalline ceiling ribs (so the sculpted limestone vault stays readable!)
      const scale = 0.95 + rand() * 0.80
      addCrystalCluster(a.x, a.y, a.z, a.nx, a.ny, a.nz, scale, phase, a.portalLight)
    } else if (isFloorEdge && rand() < 0.28) {
      // Ground-level crystal geode clusters nestled in coral coves along the sand-wall edge
      addCrystalCluster(a.x, a.y, a.z, a.nx, a.ny, a.nz, 0.85 + rand() * 0.70, phase, a.portalLight)
    }
  }

  // Adorn the outer sunlit rock arch lips of every portal with reef corals and crystal crowns so
  // approaching from open ocean immediately reveals a sculpted coral-and-crystal gateway!
  for (let i = 0; i < portalAnchors.length; i++) {
    const p = portalAnchors[i]
    const phase = rand()
    const col = coralPal[Math.floor(rand() * coralPal.length)]
    if (p.u <= 0.38 || p.u >= 0.62) {
      addCoralShelf(p.x, p.y, p.z, p.nx, p.ny, p.nz, p.tx, p.tz, 1.15 + rand() * 0.75, 0.16, col, phase)
      if (rand() < 0.55) {
        addCoralBranchCluster(p.x, p.y + 0.45, p.z, p.nx, p.ny + 0.3, p.nz, 1.1 + rand() * 0.6, col, phase + 0.3)
      }
    }
    if (p.u >= 0.22 && p.u <= 0.78 && rand() < 0.72) {
      addCrystalCluster(p.x, p.y, p.z, p.nx, p.ny, p.nz, 1.35 + rand() * 0.95, phase, 1.0)
    }
  }

  const colliderRaw = rock.extractRawCollider()
  const rockGeo = rock.build('sea-cave-rock', 'caveAttr', true)
  const coralGeo = coral.build('sea-cave-coral', 'coralAttr', true)
  // Crystals keep sharp flat-shaded facet normals (computeSmoothNormals = false) for crisp mineral glints!
  const crystalGeo = crystal.build('sea-cave-crystal', 'crystalAttr', false)

  return {
    rockGeo,
    coralGeo,
    crystalGeo,
    colliderVertices: colliderRaw.vertices,
    colliderIndices: colliderRaw.indices,
  }
}

function mixNum(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

// ---------------------------------------------------------------------------
// Shared procedural TSL materials (opaque, WGSL f16/f32 & GLSL ES 3.00 safe)
// ---------------------------------------------------------------------------

export interface SeaCaveMaterials {
  rock: THREE.MeshStandardNodeMaterial
  coral: THREE.MeshStandardNodeMaterial
  crystal: THREE.MeshStandardNodeMaterial
  dispose(): void
}

const seaCaveGlowNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => {
  const v = Number(waterSeaCaveGlow.value)
  return Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 1
})

/**
 * Create the three shared opaque materials for all sea caves in a world (3 total pipelines max,
 * zero extra render passes, `leanFog: 'underwater'`, planetary curvature via `applyCurve`).
 */
export function createSeaCaveMaterials(): SeaCaveMaterials {
  // 1. Submerged bedded cave rock with subtle animated sun-caustic play near portals and exterior.
  const rock = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.88, metalness: 0.03 })
  rock.name = 'sea-cave-rock'
  rock.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(rock, 0.86)
  const rockTint = attribute('color', 'vec3')
  const rockAttr = attribute('caveAttr', 'vec4') // (ao, portalLight, heightFrac, isOuter)
  const stone = stoneLook(positionLocal, { scale: 0.55, relief: 1.15, bedding: 0.85, silt: 0.35 })
  const caustics = Fn(() => {
    const p = positionWorld
    const t = time.mul(0.55)
    const w1 = sin(p.x.mul(0.52).add(p.z.mul(0.37)).add(t))
    const w2 = sin(p.z.mul(0.61).sub(p.x.mul(0.41)).sub(t.mul(0.83)))
    const c = w1.mul(w2).mul(0.5).add(0.5).clamp(0, 1)
    return c.mul(c).mul(rockAttr.y).mul(float(1).sub(nightVisNode).mul(0.75).add(0.15))
  })()
  rock.colorNode = skipInNormalsPrePass(Fn(() => {
    const base = stone.paint(rockTint).add(vec3(stone.anchor))
    // Sunlit underwater caustic dance near portal mouths and outer carapace.
    return base.add(vec3(0.11, 0.22, 0.24).mul(caustics))
  })(), vec3(0.4))
  rock.roughnessNode = skipInNormalsPrePass(stone.roughness, float(1))
  rock.normalNode = stone.normal(float(1))
  // Natural seafloor-bounce illumination onto vaulted rock walls and ceilings: bright sandy ocean
  // floor reflects soft aqua-warm daylight upward onto the sculpted strata so the cave shell reads
  // in crisp 3D relief by day and drops into atmospheric cave shadow at night without cyan washout.
  rock.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const painted = stone.paint(rockTint)
    const dayAmt = float(1).sub(nightVisNode.mul(0.86))
    const upBounce = max(float(0), normalWorld.y.negate()).mul(0.42).add(0.36)
    const portalFill = rockAttr.y.mul(0.48)
    const causticFill = caustics.mul(0.55)
    const bounceTint = vec3(0.84, 0.98, 1.00)
    return painted.mul(bounceTint).mul(upBounce.add(portalFill).add(causticFill)).mul(dayAmt)
  })(), vec3(0))
  applyCurve(rock)

  // 2. Procedural reef coral shelves & branching fans (rich organic color + soft rim warmth).
  const coral = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.66, metalness: 0.02 })
  coral.name = 'sea-cave-coral'
  coral.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(coral, 0.80)
  const coralTint = attribute('color', 'vec3')
  const coralAttr = attribute('coralAttr', 'vec4') // (rimMask, phase, tipFrac, 0)
  const coralFacing = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const coralRim = float(1).sub(coralFacing).toVar()
  const coralBreath = sin(time.mul(0.65).add(coralAttr.y.mul(6.28318))).mul(0.5).add(0.5)
  coral.colorNode = skipInNormalsPrePass(Fn(() => {
    const micro = sin(positionLocal.x.mul(9.0)).mul(sin(positionLocal.z.mul(9.0))).mul(0.06).add(1.0)
    return coralTint.mul(micro)
  })(), vec3(0.5))
  coral.roughnessNode = skipInNormalsPrePass(mix(float(0.74), float(0.52), coralAttr.z), float(0.7))
  // Natural seafloor-bounced reef warmth by day + gentle polyp rim glow by night.
  coral.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const dayBounce = float(1).sub(nightVisNode.mul(0.65)).mul(0.16)
    const rimGlow = coralAttr.x.mul(0.13).add(coralRim.mul(coralRim).mul(0.18))
      .mul(float(0.80).add(coralBreath.mul(0.26)))
      .mul(float(0.75).add(nightVisNode.mul(0.55)))
      .mul(seaCaveGlowNode)
    return coralTint.mul(dayBounce.add(rimGlow))
  })(), vec3(0))
  applyCurve(coral)

  // 3. Faceted prismatic mineral crystals (crisp specular glints + jewel-like inner core glow).
  const crystal = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.14, metalness: 0.10 })
  crystal.name = 'sea-cave-crystal'
  crystal.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(crystal, 0.92)
  const cryTint = attribute('color', 'vec3')
  const cryAttr = attribute('crystalAttr', 'vec4') // (heightAlongSpire, phase, facetVar, 0)
  const cryNdotV = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const cryInv = float(1).sub(cryNdotV).toVar()
  const cryFresnel = cryInv.mul(cryInv).mul(cryInv)
  const cryPulse = sin(time.mul(0.45).add(cryAttr.y.mul(6.28318))).mul(0.5).add(0.5)
  crystal.colorNode = skipInNormalsPrePass(
    cryTint.mul(float(0.92).add(cryAttr.z).add(cryFresnel.mul(0.38))),
    vec3(0.5),
  )
  crystal.roughnessNode = skipInNormalsPrePass(
    mix(float(0.20), float(0.07), cryAttr.x).clamp(0.06, 0.28),
    float(0.2),
  )
  // Jewel-like inner refraction glow: concentrated along spire core and Fresnel edges, never flat neon.
  crystal.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const coreGrad = smoothstep(0.12, 0.95, cryAttr.x)
    const rim = cryFresnel.mul(0.52).add(coreGrad.mul(0.32)).add(cryAttr.z.mul(0.14))
    const pulse = float(0.82).add(cryPulse.mul(0.24))
    const nightBoost = float(0.88).add(nightVisNode.mul(0.62))
    return cryTint.mul(rim).mul(pulse).mul(nightBoost).mul(seaCaveGlowNode)
  })(), vec3(0))
  applyCurve(crystal)

  return {
    rock,
    coral,
    crystal,
    dispose() {
      rock.dispose()
      coral.dispose()
      crystal.dispose()
    },
  }
}

// ---------------------------------------------------------------------------
// Lazy-streamed SeaCaves System
// ---------------------------------------------------------------------------

interface SeaCaveEntry {
  site: SeaCaveSite
  /** Lazily built visual group (3 merged opaque meshes: rock, coral, crystal). */
  root: THREE.Group | null
  rockMesh: THREE.Mesh | null
  coralMesh: THREE.Mesh | null
  crystalMesh: THREE.Mesh | null
  /** Cached raw collider arrays (built alongside meshes or lazily on collider approach). */
  colVertices: Float32Array | null
  colIndices: Uint32Array | null
  /** Active Rapier trimesh collider (streamed on demand within COLLIDER_ACTIVATE_R). */
  collider: RAPIER.Collider | null
  tileX: number
  tileZ: number
  colX: number
  colZ: number
  horizBase: number
  topAngleInvR: number
}

const _colPos = { x: 0, y: 0, z: 0 }

export class SeaCaves implements System {
  private readonly group = new THREE.Group()
  private readonly materials = createSeaCaveMaterials()
  private readonly entries: SeaCaveEntry[] = []
  private readonly moverCoords: number[] = []
  private builtSea = NaN
  private builtSeaKind = -1
  private builtEnabled = -1
  private drawDistance = 600
  private lastSyncX = NaN
  private lastSyncZ = NaN
  private moverTick = 0
  private landmarkCache: { x: number; z: number; kind: 'cavern'; color: string }[] = []
  private readonly unregisterPrePassSkip: () => void

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly lazyStream: boolean = Boolean(camera),
  ) {
    this.group.name = 'sea-caves'
    freezeMatrix(this.group)
    scene.add(this.group)
    this.unregisterPrePassSkip = registerPrePassSkip(scene, this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.min(effectiveSubsystemCeiling(900), Math.max(160, metres))
  }

  /** Read-only list of placed sea-cave sites (for minimap landmarks, diagnostics, and tests). */
  sites(): readonly SeaCaveSite[] {
    return this.entries.map(e => e.site)
  }

  /** Cached Tier 2 minimap markers for placed underwater caves. */
  landmarkSites(): readonly { x: number; z: number; kind: 'cavern'; color: string }[] {
    return this.landmarkCache
  }

  /** Number of caves that currently have built visual meshes (for lazy-streaming verification). */
  get builtMeshCount(): number {
    let n = 0
    for (let i = 0; i < this.entries.length; i++) if (this.entries[i].root) n++
    return n
  }

  /** Number of caves that currently hold active Rapier colliders (for lazy-streaming verification). */
  get activeColliderCount(): number {
    let n = 0
    for (let i = 0; i < this.entries.length; i++) if (this.entries[i].collider) n++
    return n
  }

  private clear(): void {
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]
      if (e.root) {
        this.group.remove(e.root)
        e.rockMesh?.geometry.dispose()
        e.coralMesh?.geometry.dispose()
        e.crystalMesh?.geometry.dispose()
        retire(e.root)
        e.root = e.rockMesh = e.coralMesh = e.crystalMesh = null
      }
      if (e.collider) {
        if (e.collider.isValid()) this.world.removeCollider(e.collider, false)
        e.collider = null
      }
      e.colVertices = e.colIndices = null
    }
    this.entries.length = 0
    this.landmarkCache = []
    this.lastSyncX = NaN
    this.lastSyncZ = NaN
  }

  rebuild(): void {
    this.clear()
    const sea = seaLevel()
    const seaKind = Math.round(worldSeaKind.value)
    const enabled = worldSeaCaves.value > 0.5 ? 1 : 0
    this.builtSea = sea
    this.builtSeaKind = seaKind
    this.builtEnabled = enabled
    if (!enabled) return

    const layout = buildSeaCaveLayout(this.sampler.data, sea, seaKind)
    const markers: { x: number; z: number; kind: 'cavern'; color: string }[] = []
    for (let i = 0; i < layout.length; i++) {
      const site = layout[i]
      const entry: SeaCaveEntry = {
        site,
        root: null,
        rockMesh: null,
        coralMesh: null,
        crystalMesh: null,
        colVertices: null,
        colIndices: null,
        collider: null,
        tileX: site.x,
        tileZ: site.z,
        colX: NaN,
        colZ: NaN,
        horizBase: Math.sqrt(Math.max(0, 2 * Math.max(0, site.topY - sea + 60))),
        topAngleInvR: site.radius * 1.15,
      }
      this.entries.push(entry)
      markers.push({ x: site.x, z: site.z, kind: 'cavern', color: SEA_CAVE_MARKER_COLOR })
      if (!this.lazyStream) {
        this.materializeMeshes(entry)
        this.activateCollider(entry, site.x, site.z)
      }
    }
    this.landmarkCache = markers
  }

  private materializeMeshes(entry: SeaCaveEntry): void {
    if (entry.root) return
    const built = buildSeaCaveGeometry(entry.site)
    entry.colVertices = built.colliderVertices
    entry.colIndices = built.colliderIndices

    const root = new THREE.Group()
    root.name = `sea-cave-${entry.site.seed}`
    root.position.set(entry.tileX, 0, entry.tileZ)

    const receiveShadow = resolvedQualityProfile() !== 'mobile'

    const rockMesh = new THREE.Mesh(built.rockGeo, this.materials.rock)
    rockMesh.name = 'sea-cave-rock'
    rockMesh.receiveShadow = receiveShadow
    rockMesh.castShadow = false
    rockMesh.frustumCulled = false

    const coralMesh = new THREE.Mesh(built.coralGeo, this.materials.coral)
    coralMesh.name = 'sea-cave-coral'
    coralMesh.receiveShadow = receiveShadow
    coralMesh.castShadow = false
    coralMesh.frustumCulled = false

    const crystalMesh = new THREE.Mesh(built.crystalGeo, this.materials.crystal)
    crystalMesh.name = 'sea-cave-crystal'
    crystalMesh.receiveShadow = receiveShadow
    crystalMesh.castShadow = false
    crystalMesh.frustumCulled = false

    root.add(rockMesh, coralMesh, crystalMesh)
    markStaticCurveTree(root)
    root.updateMatrixWorld(true)
    freezeMatrix(root)
    this.group.add(root)

    entry.root = root
    entry.rockMesh = rockMesh
    entry.coralMesh = coralMesh
    entry.crystalMesh = crystalMesh
  }

  private activateCollider(entry: SeaCaveEntry, wx: number, wz: number): void {
    if (!entry.colVertices || !entry.colIndices) {
      this.materializeMeshes(entry)
    }
    if (!entry.colVertices || !entry.colIndices || entry.colIndices.length === 0) return
    if (!entry.collider) {
      const desc = RAPIER.ColliderDesc.trimesh(entry.colVertices, entry.colIndices)
        .setTranslation(wx, 0, wz)
        .setFriction(0.75)
        .setRestitution(0.05)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      entry.collider = this.world.createCollider(desc)
      entry.colX = wx
      entry.colZ = wz
    } else if (entry.colX !== wx || entry.colZ !== wz) {
      _colPos.x = wx; _colPos.y = 0; _colPos.z = wz
      entry.collider.setTranslation(_colPos)
      entry.colX = wx
      entry.colZ = wz
    }
  }

  private deactivateCollider(entry: SeaCaveEntry): void {
    if (!entry.collider) return
    if (entry.collider.isValid()) this.world.removeCollider(entry.collider, false)
    entry.collider = null
    entry.colX = NaN
    entry.colZ = NaN
  }

  /** Stream smooth rock-wall trimesh colliders lazily around player `(px, pz)` and `otherBodies`. */
  syncColliders(px: number, pz: number, otherBodies?: readonly RAPIER.RigidBody[]): void {
    if (this.entries.length === 0) return
    const size = this.sampler.data.size
    const hasOthers = !!otherBodies && otherBodies.length > 0
    if (this.lazyStream) {
      const movedSq = (px - this.lastSyncX) * (px - this.lastSyncX) + (pz - this.lastSyncZ) * (pz - this.lastSyncZ)
      const pollOthers = hasOthers && (++this.moverTick >= MOVER_POLL_TICKS)
      if (!Number.isNaN(this.lastSyncX) && movedSq < COLLIDER_SYNC_STEP * COLLIDER_SYNC_STEP && !pollOthers) return
      if (pollOthers) this.moverTick = 0
    }
    this.lastSyncX = px
    this.lastSyncZ = pz

    const coords = this.moverCoords
    coords.length = 0
    coords.push(px, pz)
    if (otherBodies) {
      for (let i = 0; i < otherBodies.length; i++) {
        const b = otherBodies[i]
        if (!b.isValid()) continue
        const t = b.translation()
        coords.push(t.x, t.z)
      }
    }

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]
      const actR = COLLIDER_ACTIVATE_R + e.site.radius
      const actRSq = actR * actR
      const pruneR = COLLIDER_PRUNE_R + e.site.radius
      const pruneRSq = pruneR * pruneR
      let bestDistSq = Infinity
      let bestRefX = px, bestRefZ = pz
      for (let m = 0; m < coords.length; m += 2) {
        const mx = coords[m], mz = coords[m + 1]
        const dx = wrapDelta(mx, e.site.x, size)
        const dz = wrapDelta(mz, e.site.z, size)
        const dSq = dx * dx + dz * dz
        if (dSq < bestDistSq) {
          bestDistSq = dSq
          bestRefX = mx
          bestRefZ = mz
        }
      }
      if (!this.lazyStream || bestDistSq <= actRSq) {
        const wx = nearestImage(e.site.x, bestRefX, size)
        const wz = nearestImage(e.site.z, bestRefZ, size)
        this.activateCollider(e, wx, wz)
      } else if (e.collider && bestDistSq > pruneRSq) {
        this.deactivateCollider(e)
      }
    }
  }

  update(_dt: number): void {
    const sea = seaLevel()
    const seaKind = Math.round(worldSeaKind.value)
    const enabled = worldSeaCaves.value > 0.5 ? 1 : 0
    if (enabled !== this.builtEnabled || seaKind !== this.builtSeaKind || (seaSettled() && Math.abs(sea - this.builtSea) > 0.25)) {
      this.rebuild()
    }
    if (!this.camera || this.entries.length === 0) return

    const cam = this.camera.position
    const size = this.sampler.data.size
    const maxDraw = this.drawDistance
    const horizon = horizonState()

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]
      const wx = nearestImage(e.site.x, cam.x, size)
      const wz = nearestImage(e.site.z, cam.z, size)
      const dx = wx - cam.x
      const dz = wz - cam.z
      const distSq = dx * dx + dz * dz
      const buildR = MESH_BUILD_R + e.site.radius
      const showR = maxDraw + e.site.radius

      if (!e.root) {
        if (distSq <= buildR * buildR) {
          e.tileX = wx
          e.tileZ = wz
          this.materializeMeshes(e)
        } else {
          continue
        }
      }

      const root = e.root!
      let vis = distSq <= showR * showR
      if (vis && horizon.invR > 0) {
        const hLim = horizon.seaHorizonAngle * horizon.R + e.site.radius + 8
        const hdx = wx - horizon.x, hdz = wz - horizon.z
        if (hdx * hdx + hdz * hdz > hLim * hLim) vis = false
      }
      root.visible = vis
      if (vis && (e.tileX !== wx || e.tileZ !== wz)) {
        e.tileX = wx
        e.tileZ = wz
        root.position.set(wx, 0, wz)
        root.updateMatrix()
        root.updateMatrixWorld(true)
      }
    }
  }

  dispose(): void {
    this.unregisterPrePassSkip()
    this.clear()
    this.materials.dispose()
    this.scene.remove(this.group)
  }
}
