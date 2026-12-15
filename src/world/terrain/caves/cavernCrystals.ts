/**
 * Procedural instanced crystal formations inside hillside caverns and through-mountain cathedral
 * tunnels (#662).
 *
 * 100% procedural (zero bitmaps, zero baked meshes, zero extra render passes):
 *  - One shared flat-shaded hexagonal crystal cluster geometry (7 faceted quartz/mineral prisms
 *    erupting from a matte basal rock geode collar; 4 geometry attributes + instanceMatrix +
 *    instanceColor = 6 vertex buffers total, <= 8 WebGPU limit).
 *  - One shared TSL MeshStandardNodeMaterial (`cavern-crystals`) with crisp low-roughness crystal
 *    facets that catch vehicle headlights, safe Fresnel edge glints, planet-matched mineral hues,
 *    and subtle distance-faded inner refraction glow (zero flat cyan neon washout).
 *  - Deterministic surface-anchored placement straight onto interior `volume.rock` Surface Nets
 *    vertices (skin < 0.05), keeping the drivable floor and tunnel bore clear and concentrating
 *    grand crystal formations inside mid-mountain cathedral halls.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraPosition, float, instanceColor, max, mix, normalView, positionViewDirection,
  positionWorld, pow, sin, smoothstep, time, uniform, vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { applyCurve } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../generate'
import { rng } from '../noise'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, type CavernPlacement, centreline, chamberCentreS, clearLaneDistance, floorAt, hasChamber, isBurrow, isVolcanoChamber, toLocal,
} from './cavernShape'
import { isSeaCavern, waterSeaCaveGlow } from './seaCaveLayout'
import type { CavernVolume } from './cavernVolume'

interface PaletteRGB { r: number; g: number; b: number }
const rgbHex = (hex: number): PaletteRGB => {
  const c = new THREE.Color(hex)
  return { r: c.r, g: c.g, b: c.b }
}

/** Planet-matched mineral palettes keyed by `terrain.look` (shared/recipes.ts). */
const CAVERN_MINERAL_PALETTES: Record<number, readonly PaletteRGB[]> = {
  // Volcanic: warm amber-citrine, ember-rose quartz, smoky violet-amethyst
  0: [rgbHex(0xf2a74b), rgbHex(0xe86b7a), rgbHex(0xa86de0), rgbHex(0xffd27a)],
  // Desert: sunlit honey-calcite, desert amethyst, warm golden topaz
  1: [rgbHex(0xf0b854), rgbHex(0xb47ce8), rgbHex(0x52c4cc), rgbHex(0xfae09e)],
  // Alpine: crisp glacier-quartz, alpine emerald-beryl, smoky alpine amethyst, frosted crystal
  2: [rgbHex(0x8fd8ff), rgbHex(0x56d89e), rgbHex(0xa68cf5), rgbHex(0xd8f0ff)],
  // Archipelago: tropical sea-emerald, lagoon aquamarine, coral-citrine, reef jade
  3: [rgbHex(0x3cd9a8), rgbHex(0x46c8e8), rgbHex(0xf5b858), rgbHex(0x66e088)],
  // Ice moon: deep glacier-sapphire, aurora-cyan ice crystal, frost-amethyst, crystalline ice-white
  4: [rgbHex(0x58b8ff), rgbHex(0x6ef0e8), rgbHex(0x9e94ff), rgbHex(0xdaf4ff)],
  // Obsidian: deep royal amethyst, luminous violet-indigo, pale silver-lavender quartz
  5: [rgbHex(0xa368f2), rgbHex(0x6d8ef7), rgbHex(0xd49eff), rgbHex(0x5ec7e6)],
  // Badlands: carnelian amber, desert turquoise-chrysocolla, warm rose calcite
  6: [rgbHex(0xed8b4a), rgbHex(0x4bc2b4), rgbHex(0xe37698), rgbHex(0xf5c869)],
  // Moon: cool silver moonstone, pale lunar quartz, smoky basalt-indigo, subtle celadon-grey (#705 Phase 4)
  7: [rgbHex(0xd6e0f0), rgbHex(0xa8bad8), rgbHex(0xedf4ff), rgbHex(0x90a0c8)],
  // Mire: bioluminescent jade-emerald, mossy chartreuse-peridot, bog-amethyst, warm amber-resin
  8: [rgbHex(0x52e082), rgbHex(0xb4e856), rgbHex(0xb672f0), rgbHex(0xe8b84a)],
  // Mars: rust-garnet, pale ice-quartz, warm champagne citrine
  9: [rgbHex(0xe06868), rgbHex(0xb8d8f0), rgbHex(0xf0b875), rgbHex(0xc98be6)],
}

const DEFAULT_MINERAL_PALETTE: readonly PaletteRGB[] = CAVERN_MINERAL_PALETTES[0]

/** Bioluminescent reef-coral and marine mineral hues for excavated underwater sea caves (#705). */
const SEA_CAVE_BIO_PALETTE: readonly PaletteRGB[] = [
  rgbHex(0x3ce8d0), // luminous marine aquamarine
  rgbHex(0xf27488), // reef coral rose
  rgbHex(0x4aa8ff), // abyssal sapphire
  rgbHex(0x4be89c), // sea-emerald
  rgbHex(0xf7c968), // pearl-amber
]

/**
 * Build one shared procedural starburst cluster of 7 flat-shaded hexagonal crystal prisms seated
 * in a matte faceted basal geode collar, oriented along `+Y` (local normal).
 */
export function createCrystalClusterGeometry(): THREE.BufferGeometry {
  const pos: number[] = []
  const nor: number[] = []
  const col: number[] = []
  const attr: number[] = [] // (heightAlongSpire, facetVar, isCollar, 0)
  const idx: number[] = []

  const addFlatTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    ra: number, ga: number, ba: number,
    rb: number, gb: number, bb: number,
    rc: number, gc: number, bc: number,
    aa0: number, aa1: number, aa2: number,
    ab0: number, ab1: number, ab2: number,
    ac0: number, ac1: number, ac2: number,
  ): void => {
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    let nx = e1y * e2z - e1z * e2y
    let ny = e1z * e2x - e1x * e2z
    let nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-8) return
    nx /= len; ny /= len; nz /= len
    const base = pos.length / 3
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz)
    nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
    col.push(ra, ga, ba, rb, gb, bb, rc, gc, bc)
    attr.push(aa0, aa1, aa2, 0, ab0, ab1, ab2, 0, ac0, ac1, ac2, 0)
    idx.push(base, base + 1, base + 2)
  }

  // 1. Matte faceted basal geode rock socket embedded below y = 0 so clusters visibly erupt from rock.
  const COLLAR_SIDES = 7
  const collarR = 0.56
  const collarTopR = 0.34
  const collarBotY = -0.34
  const collarTopY = 0.14
  const cR = 0.14, cG = 0.14, cB = 0.15
  for (let s = 0; s < COLLAR_SIDES; s++) {
    const a0 = (s / COLLAR_SIDES) * Math.PI * 2
    const a1 = ((s + 1) / COLLAR_SIDES) * Math.PI * 2
    const j0 = 0.88 + 0.22 * Math.sin(s * 2.4 + 0.5)
    const j1 = 0.88 + 0.22 * Math.sin((s + 1) * 2.4 + 0.5)
    const bx0 = Math.cos(a0) * collarR * j0, bz0 = Math.sin(a0) * collarR * j0
    const bx1 = Math.cos(a1) * collarR * j1, bz1 = Math.sin(a1) * collarR * j1
    const tx0 = Math.cos(a0) * collarTopR * j0, tz0 = Math.sin(a0) * collarTopR * j0
    const tx1 = Math.cos(a1) * collarTopR * j1, tz1 = Math.sin(a1) * collarTopR * j1
    addFlatTri(
      bx0, collarBotY, bz0, tx0, collarTopY, tz0, tx1, collarTopY, tz1,
      cR * 0.75, cG * 0.75, cB * 0.75, cR, cG, cB, cR, cG, cB,
      0, 0, 1, 0, 0, 1, 0, 0, 1,
    )
    addFlatTri(
      bx0, collarBotY, bz0, tx1, collarTopY, tz1, bx1, collarBotY, bz1,
      cR * 0.75, cG * 0.75, cB * 0.75, cR, cG, cB, cR * 0.75, cG * 0.75, cB * 0.75,
      0, 0, 1, 0, 0, 1, 0, 0, 1,
    )
    addFlatTri(
      tx0, collarTopY, tz0, 0, collarTopY + 0.08, 0, tx1, collarTopY, tz1,
      cR, cG, cB, cR * 1.1, cG * 1.1, cB * 1.1, cR, cG, cB,
      0, 0, 1, 0, 0, 1, 0, 0, 1,
    )
  }

  // 2. Seven slender faceted hexagonal crystal prisms fanning outward in a natural quartz starburst.
  const spires: readonly { tilt: number; azim: number; len: number; rad: number; ox: number; oz: number }[] = [
    { tilt: 0.07, azim: 0.2, len: 1.55, rad: 0.145, ox: 0.00, oz: 0.00 },
    { tilt: 0.26, azim: 1.1, len: 1.24, rad: 0.120, ox: 0.10, oz: 0.06 },
    { tilt: 0.34, azim: 2.3, len: 1.08, rad: 0.110, ox: -0.09, oz: 0.08 },
    { tilt: 0.42, azim: 3.4, len: 0.92, rad: 0.098, ox: -0.11, oz: -0.07 },
    { tilt: 0.48, azim: 4.5, len: 0.84, rad: 0.092, ox: 0.04, oz: -0.13 },
    { tilt: 0.56, azim: 5.5, len: 0.70, rad: 0.082, ox: 0.13, oz: -0.05 },
    { tilt: 0.62, azim: 0.6, len: 0.58, rad: 0.074, ox: 0.08, oz: 0.12 },
  ]
  const SIDES = 6
  for (let sp = 0; sp < spires.length; sp++) {
    const spec = spires[sp]
    const st = Math.sin(spec.tilt), ct = Math.cos(spec.tilt)
    const dx = Math.cos(spec.azim) * st
    const dy = ct
    const dz = Math.sin(spec.azim) * st
    // Orthonormal right-handed basis (p x u = +d) so walking a = 0..2*PI winds every crystal facet outward!
    let px = dz, py = 0, pz = -dx
    const pl = Math.hypot(px, py, pz)
    if (pl < 1e-4) { px = 1; py = 0; pz = 0 } else { px /= pl; pz /= pl }
    const ux = dy * pz - dz * py
    const uy = dz * px - dx * pz
    const uz = dx * py - dy * px

    const rootY = -0.16
    const shaftLen = spec.len * 0.74
    const radBase = spec.rad
    const radTop = spec.rad * 0.68
    const twist = sp * 0.92

    const bx = new Float64Array(SIDES), by = new Float64Array(SIDES), bz = new Float64Array(SIDES)
    const tx = new Float64Array(SIDES), ty = new Float64Array(SIDES), tz = new Float64Array(SIDES)
    for (let s = 0; s < SIDES; s++) {
      const a = twist + (s / SIDES) * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      const rx = px * ca + ux * sa, ry = py * ca + uy * sa, rz = pz * ca + uz * sa
      bx[s] = spec.ox + rx * radBase
      by[s] = rootY + ry * radBase
      bz[s] = spec.oz + rz * radBase
      tx[s] = spec.ox + dx * shaftLen + rx * radTop
      ty[s] = rootY + dy * shaftLen + ry * radTop
      tz[s] = spec.oz + dz * shaftLen + rz * radTop
    }
    const apexX = spec.ox + dx * spec.len
    const apexY = rootY + dy * spec.len
    const apexZ = spec.oz + dz * spec.len

    for (let s = 0; s < SIDES; s++) {
      const sn = (s + 1) % SIDES
      const facetVar = (s % 2) * 0.22 + ((s + sp) % 3) * 0.06
      const bShade = 0.56 + facetVar * 0.25
      const mShade = 0.94 + facetVar * 0.25
      const tShade = 1.22
      // Outward-facing hexagonal prism shaft: (+CCW_tangent) x (+d) = +radial outward.
      addFlatTri(
        bx[s], by[s], bz[s], bx[sn], by[sn], bz[sn], tx[sn], ty[sn], tz[sn],
        bShade, bShade, bShade, bShade, bShade, bShade, mShade, mShade, mShade,
        0.18, facetVar, 0, 0.18, facetVar, 0, 0.74, facetVar, 0,
      )
      addFlatTri(
        bx[s], by[s], bz[s], tx[sn], ty[sn], tz[sn], tx[s], ty[s], tz[s],
        bShade, bShade, bShade, mShade, mShade, mShade, mShade, mShade, mShade,
        0.18, facetVar, 0, 0.74, facetVar, 0, 0.74, facetVar, 0,
      )
      // Sharp pyramidal crystal termination facet: (+CCW_tangent) x (+d - r) = outward + upward.
      addFlatTri(
        tx[s], ty[s], tz[s], tx[sn], ty[sn], tz[sn], apexX, apexY, apexZ,
        mShade, mShade, mShade, mShade, mShade, mShade, tShade, tShade, tShade,
        0.74, facetVar, 0, 0.74, facetVar, 0, 1.0, facetVar, 0,
      )
    }
  }

  const g = new THREE.BufferGeometry()
  g.name = 'cavern-crystal-cluster'
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3))
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3))
  g.setAttribute('crystalAttr', new THREE.BufferAttribute(new Float32Array(attr), 4))
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/**
 * Shared procedural TSL material for all instanced cavern crystals in a world (1 pipeline total).
 * Crisp low-roughness faceted surfaces sparkle under vehicle headlights and cave bounce light,
 * with safe clamped Fresnel and distance-faded inner mineral refraction glow.
 */
export function createCavernCrystalMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.14, metalness: 0.12 })
  mat.name = 'cavern-crystals'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.90)

  const vShade = attribute('color', 'vec3')
  const instCol = vec3(instanceColor)
  const cryAttr = attribute('crystalAttr', 'vec4') // (heightAlongSpire, facetVar, isCollar, 0)
  const isCrystal = float(1).sub(cryAttr.z).clamp(0, 1)

  // Safe Fresnel (clamped base >= 1e-5 so pow never yields NaN on WebGL 2 or WGSL).
  const ndotv = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const fresnel = pow(max(float(1).sub(ndotv), float(1e-5)), float(3))

  mat.colorNode = skipInNormalsPrePass(Fn(() => {
    const mineralCol = instCol.mul(vShade).mul(float(0.95).add(cryAttr.y.mul(0.60)).add(fresnel.mul(0.55)))
    return mix(vShade, mineralCol, isCrystal)
  })(), vec3(0.5))

  mat.roughnessNode = skipInNormalsPrePass(Fn(() => {
    const crystalRough = mix(float(0.20), float(0.06), cryAttr.x).clamp(0.06, 0.28)
    return mix(float(0.88), crystalRough, isCrystal)
  })(), float(0.8))

  const seaGlow = uniform(1).onObjectUpdate(({ object }) => (object?.userData.isSeaCave ? waterSeaCaveGlow.value : 1))

  // Subtle jewel-like inner mineral refraction glow (strictly zero on collar, faded past 160..260 m
  // so distant caves never read as glowing dots across a dark valley, never flat cyan washout).
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const dCam = positionWorld.sub(cameraPosition)
    const distFade = float(1).sub(smoothstep(160 * 160, 260 * 260, dCam.dot(dCam)))
    const coreGrad = smoothstep(0.14, 0.96, cryAttr.x)
    const pulse = sin(time.mul(0.55).add(positionWorld.x.mul(0.31)).add(positionWorld.z.mul(0.27))).mul(0.14).add(0.92)
    const rim = fresnel.mul(0.62).add(coreGrad.mul(0.38)).add(cryAttr.y.mul(0.22))
    return instCol.mul(rim).mul(pulse).mul(isCrystal).mul(distFade).mul(seaGlow).mul(1.05)
  })(), vec3(0))

  applyCurve(mat)
  return mat
}

export interface CavernCrystalData {
  /** Number of placed crystal cluster instances. */
  count: number
  /** Packed 4x4 column-major instance matrices in cavern-local coordinates (16 floats each). */
  matrices: Float32Array
  /** Packed linear RGB instance colors (3 floats each). */
  colors: Float32Array
  /** Tight local bounding sphere covering all crystal instances. */
  boundingSphere: THREE.Sphere
}

const _up = new THREE.Vector3(0, 1, 0)
const _dir = new THREE.Vector3()
const _quat = new THREE.Quaternion()
const _twist = new THREE.Quaternion()
const _pos = new THREE.Vector3()
const _scale = new THREE.Vector3()
const _mat4 = new THREE.Matrix4()

/**
 * Deterministically anchor faceted crystal cluster instances directly onto the interior Surface
 * Nets rock walls, pillars, and vaulted ceiling of `volume.rock` (strictly keeping the driving
 * floor and tunnel drive lane unobstructed).
 */
let clusterVerts: Float32Array | null = null
const laneLocal = { s: 0, t: 0 }
/** True where any vertex of a cluster placed by `e` (cavern-local) lies in a clear lane, under its top. */
function reachesLane(c: CavernPlacement, e: ArrayLike<number>): boolean {
  if (!clusterVerts) {
    const g = createCrystalClusterGeometry()
    clusterVerts = Float32Array.from(g.getAttribute('position').array as Float32Array)
    g.dispose()
  }
  const V = clusterVerts
  for (let i = 0; i < V.length; i += 3) {
    const x = V[i], y = V[i + 1], z = V[i + 2]
    const wx = e[0] * x + e[4] * y + e[8] * z + e[12] + c.centreX
    const wy = e[1] * x + e[5] * y + e[9] * z + e[13]
    const wz = e[2] * x + e[6] * y + e[10] * z + e[14] + c.centreZ
    toLocal(c, wx, wz, laneLocal)
    if (clearLaneDistance(c, laneLocal.s, laneLocal.t) >= CLEAR_LANE_HALF) continue
    const h = wy - floorAt(c, laneLocal.s)
    if (h < CLEAR_LANE_TOP) return true
  }
  return false
}

export function buildCavernCrystalData(
  data: TerrainData,
  c: CavernPlacement,
  volume: CavernVolume,
): CavernCrystalData {
  const isVolcano = isVolcanoChamber(c)
  const isSea = isSeaCavern(c)
  const palette = isSea
    ? SEA_CAVE_BIO_PALETTE
    : isVolcano
      ? CAVERN_MINERAL_PALETTES[0]
      : (CAVERN_MINERAL_PALETTES[data.settings.look] ?? DEFAULT_MINERAL_PALETTE)
  const rand = rng((c.seed ^ 0x662c5a1) >>> 0)
  const rock = volume.rock
  const vCount = rock.skin.length
  const isGrand = c.archetype === 'grand-cathedral'
  const isTight = c.archetype === 'tight-tunnel'
  const isBurrowCave = isBurrow(c)
  const withChamber = hasChamber(c)
  const cs = chamberCentreS(c)
  const ct = withChamber ? centreline(c, cs) : 0
  const branches = c.branches ?? []
  const maxInstances = isGrand ? 132 : isSea ? 88 : isTight ? 36 : isBurrowCave ? 28 : 64 + branches.length * 24
  const endPortal = c.through && c.exitPortal !== undefined ? c.exitPortal : c.length + c.chamberLong
  const sMin = c.portal + (isBurrowCave ? 4 : 7)
  let sMax = c.through ? endPortal - (isBurrowCave ? 4 : 7) : c.length + c.chamberLong - 2
  for (let bi = 0; bi < branches.length; bi++) {
    const b = branches[bi]
    const bFarS = b.startS + b.dirS * b.length + b.pocketRadius
    if (bFarS > sMax) sMax = bFarS
  }

  // Spatial grid dedup so crystal clusters space out cleanly across cavern walls and vaults.
  const cellSize = isGrand ? 3.8 : isTight ? 6.0 : 4.4
  const invCell = 1 / cellSize
  const occupied = new Set<number>()
  const cellKey = (x: number, y: number, z: number): number => {
    const ix = Math.floor(x * invCell) + 512
    const iy = Math.floor(y * invCell) + 512
    const iz = Math.floor(z * invCell) + 512
    return (ix * 1024 + iz) * 1024 + iy
  }

  const matrices: number[] = []
  const colors: number[] = []
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  const local = { s: 0, t: 0 }
  // Stride deterministically through interior rock vertices with a prime step to break row ordering.
  const stride = vCount > 11 ? 7 : 1
  const startOff = Math.floor(rand() * Math.max(1, vCount))

  for (let step = 0; step < vCount && (matrices.length / 16) < maxInstances; step++) {
    const v = (startOff + step * stride) % vCount
    // Strictly interior rock only: never exterior hill skin or near-portal lip!
    if (rock.skin[v] > 0.04) continue
    const v3 = v * 3
    const lx = rock.positions[v3], ly = rock.positions[v3 + 1], lz = rock.positions[v3 + 2]
    const nx = rock.normals[v3], ny = rock.normals[v3 + 1], nz = rock.normals[v3 + 2]
    const nLen = Math.hypot(nx, ny, nz)
    if (nLen < 0.5) continue
    const unx = nx / nLen, uny = ny / nLen, unz = nz / nLen

    const wx = lx + c.centreX, wz = lz + c.centreZ
    if (c.magmaPool) {
      const mdx = wx - c.magmaPool.x, mdz = wz - c.magmaPool.z
      const clearMp = c.magmaPool.radius + 2.2
      if (mdx * mdx + mdz * mdz < clearMp * clearMp && ly - floorAt(c, c.length) < 5.5) continue
    }
    toLocal(c, wx, wz, local)
    if (local.s < sMin || local.s > sMax) continue

    const floorY = floorAt(c, Math.max(0, Math.min(c.length, local.s)))
    const hAboveFloor = ly - floorY
    // Never place on the drivable floor (keep > 1.25 m above floor and avoid upward-facing flat floors).
    if (hAboveFloor < 1.25 || uny > 0.72) continue

    // Keep the low drivable tunnel corridor and every side-branch gallery completely clear of protruding clusters.
    const latDist = Math.abs(local.t - centreline(c, Math.max(0, Math.min(c.length, local.s))))
    const safeClear = Math.max(3.6, c.tunnelHalf - 0.85)
    if (hAboveFloor < 5.0 && latDist < safeClear) continue

    let inBranchPocket = false
    let blocksBranchLane = false
    for (let bi = 0; bi < branches.length; bi++) {
      const b = branches[bi]
      const bds = local.s - b.startS, bdt = local.t - b.startT
      const u = bds * b.dirS + bdt * b.dirT
      const vOff = Math.abs(-bds * b.dirT + bdt * b.dirS)
      if (u >= -1 && u <= b.length && vOff < Math.max(3.2, b.halfWidth - 0.85) && hAboveFloor < 4.6) {
        blocksBranchLane = true
        break
      }
      const pd = Math.hypot(u - b.length, vOff)
      if (pd <= b.pocketRadius + 2.5) {
        // Nothing low enough to touch a turning vehicle anywhere in the turnaround pocket.
        if (hAboveFloor < 4.4) { blocksBranchLane = true; break }
        inBranchPocket = true
      }
    }
    if (blocksBranchLane) continue

    // Determine whether this vertex sits inside the grand cathedral chamber, a branch back pocket, or a tunnel wall.
    let inChamber = inBranchPocket
    if (!inChamber && withChamber) {
      const es = (local.s - cs) / (c.chamberLong + 3)
      const et = (local.t - ct) / (c.chamberWide + 3)
      inChamber = es * es + et * et <= 1.15
    }

    // Concentrate dense heroic formations in cathedral halls & branch pockets; cozy accents in hillside burrows.
    const keepChance = inBranchPocket
      ? 0.56
      : inChamber
        ? (isGrand ? 0.62 : isBurrowCave ? 0.36 : 0.45)
        : 0.22
    if (rand() > keepChance) continue

    const k = cellKey(lx, ly, lz)
    if (occupied.has(k)) continue
    occupied.add(k)

    const scaleBase = inChamber
      ? (isGrand ? 0.95 + rand() * 1.15 : isBurrowCave ? 0.52 + rand() * 0.48 : 0.75 + rand() * 0.85)
      : (isTight || isBurrowCave ? 0.44 + rand() * 0.38 : 0.65 + rand() * 0.65)
    const sx = scaleBase * (0.88 + rand() * 0.24)
    const sy = scaleBase * (0.92 + rand() * 0.34)
    const sz = scaleBase * (0.88 + rand() * 0.24)

    // Align cluster +Y along the inward rock normal and embed 0.14 m into the wall so collars sit flush.
    _dir.set(unx, uny, unz)
    _quat.setFromUnitVectors(_up, _dir)
    _twist.setFromAxisAngle(_up, rand() * Math.PI * 2)
    _quat.multiply(_twist)
    _pos.set(lx - unx * 0.14, ly - uny * 0.14, lz - unz * 0.14)
    _scale.set(sx, sy, sz)
    _mat4.compose(_pos, _quat, _scale)
    const e = _mat4.elements
    // No tip of the drawn cluster may lean into a clear lane (#705: crystals reached 1.6 m into
    // through-tunnel lanes on Mars and Badlands).
    if (reachesLane(c, e)) continue
    for (let m = 0; m < 16; m++) matrices.push(e[m])

    // Pick planet-matched mineral hue biased by the cavern's theme index with natural variation.
    const themeOff = c.crystalTheme ?? 0
    const colIdx = (themeOff + (rand() < 0.62 ? 0 : rand() < 0.72 ? 1 : 2 + Math.floor(rand() * 2))) % palette.length
    const pCol = palette[colIdx]
    const bright = 0.86 + rand() * 0.28
    colors.push(
      Math.min(1.15, pCol.r * bright),
      Math.min(1.15, pCol.g * bright),
      Math.min(1.15, pCol.b * bright),
    )

    const pad = sy * 1.7
    if (lx - pad < minX) minX = lx - pad
    if (ly - pad < minY) minY = ly - pad
    if (lz - pad < minZ) minZ = lz - pad
    if (lx + pad > maxX) maxX = lx + pad
    if (ly + pad > maxY) maxY = ly + pad
    if (lz + pad > maxZ) maxZ = lz + pad
  }

  const count = matrices.length / 16
  const sphere = new THREE.Sphere()
  if (count > 0) {
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5
    sphere.center.set(cx, cy, cz)
    sphere.radius = Math.hypot(maxX - cx, maxY - cy, maxZ - cz)
  }

  return {
    count,
    matrices: new Float32Array(matrices),
    colors: new Float32Array(colors),
    boundingSphere: sphere,
  }
}

/**
 * Create a frozen `THREE.InstancedMesh` for one cavern's crystal clusters sharing `geometry` and
 * `material` across the whole world. Caller must dispose `instanceMatrix` / `instanceColor` on teardown.
 */
export function createCavernCrystalMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.MeshStandardNodeMaterial,
  crystalData: CavernCrystalData,
  wx: number,
  wz: number,
  visible: boolean,
  isSeaCave = false,
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, crystalData.count)
  mesh.name = 'cavern-crystals'
  mesh.userData.isSeaCave = isSeaCave
  mesh.instanceMatrix.array.set(crystalData.matrices)
  mesh.instanceMatrix.needsUpdate = true
  const col = new THREE.Color()
  for (let i = 0; i < crystalData.count; i++) {
    col.setRGB(crystalData.colors[i * 3], crystalData.colors[i * 3 + 1], crystalData.colors[i * 3 + 2])
    mesh.setColorAt(i, col)
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.boundingSphere = crystalData.boundingSphere.clone()
  mesh.castShadow = false
  mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
  mesh.frustumCulled = false
  mesh.visible = visible
  mesh.position.set(wx, 0, wz)
  mesh.updateMatrix()
  mesh.updateMatrixWorld(true)
  freezeMatrix(mesh)
  return mesh
}
