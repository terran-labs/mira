/**
 * Shared types, biome palettes, clear-lane safety guards, and procedural mesh builder for
 * cavern interior wonders (#805 Track B).
 *
 * All five wonder families (dripstone speleothems, cathedral crystal spires, bioluminescent flora,
 * mineral rimstone pools, and resonant monolith rings) share the single precompiled `cave-finds`
 * vertex layout (`position`, `normal`, `color`, `findAttr`) so every cavern renders its interior
 * wonders in one merged draw call with zero extra shader pipelines and zero extra textures.
 */
import * as THREE from 'three/webgpu'
import { rng } from '../../noise'
import {
  CLEAR_LANE_HALF,
  CLEAR_LANE_TOP,
  type CavernBranch,
  type CavernPlacement,
  branchPlanDistance,
  centreline,
  chamberCentreS,
  clearLaneDistance,
  floorAt,
  hasChamber,
  planDistance,
  toLocal,
  toWorld,
  tunnelEndS,
} from '../cavernShape'
import { isSeaCavern } from '../seaCaveLayout'
import type { CavernVolume } from '../cavernVolume'
import type { FindGeometryData } from '../caveFinds'

export interface RGB {
  r: number
  g: number
  b: number
}

/**
 * `findAttr.x` shader mode constants decoded by `createCaveFindMaterial()` in `caveFinds.ts`:
 *  - 0: matte/damp cave stone (roughness 0.86 dry down to 0.36 wet via sparkle)
 *  - 1: faceted mineral crystal (existing caveFinds look)
 *  - 2: bioluminescent cave flora (organic pulse + velvety glow)
 *  - 3: luminous mineral rimstone pool water (wet gloss + animated caustic shimmer)
 *  - 4: resonant monolith core/runes (proximity-responsive harmonic brighten within ~18 m)
 */
export const WONDER_MODE_STONE = 0
export const WONDER_MODE_CRYSTAL = 1
export const WONDER_MODE_BIOLUM = 2
export const WONDER_MODE_POOL = 3
export const WONDER_MODE_RESONANT = 4

export type WonderLod = 0 | 1 | 2

export interface BiomeWonderPalette {
  /** Dry matte speleothem / travertine / monolith stone colour. */
  stone: RGB
  /** Wet dripstone / mineral-stained stone accent colour. */
  wetStone: RGB
  /** True on ice caves where ceiling drip formations read as crystalline icicles. */
  icySpeleothems: boolean
  /** Cathedral crystal spire and geode colours. */
  crystalPrimary: RGB
  crystalSecondary: RGB
  crystalAccent: RGB
  /** Whether humid/living bioluminescent flora (mushrooms, moss, hanging vines) grows here. */
  hasBiolum: boolean
  biolumPrimary: RGB
  biolumSecondary: RGB
  /** Whether recessed luminous mineral rimstone pools form here. */
  hasPools: boolean
  poolWater: RGB
  poolRim: RGB
  /** Resonant monolith stone and harmonic crystal core colours. */
  resonantStone: RGB
  resonantCore: RGB
  resonantAccent: RGB
}

function hex(h: number): RGB {
  const c = new THREE.Color(h)
  return { r: c.r, g: c.g, b: c.b }
}

export function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  }
}

export function scaleRGB(a: RGB, k: number): RGB {
  return { r: a.r * k, g: a.g * k, b: a.b * k }
}

/** Per-biome wonder palettes keyed by `terrain.settings.look` (0..9). */
const BIOME_PALETTES: Record<number, BiomeWonderPalette> = {
  // 0: Volcanic (basalt dripstone, ember-amber & amethyst spires, warm amber-teal thermal mineral pools)
  0: {
    stone: hex(0x2c2624),
    wetStone: hex(0x4a382e),
    icySpeleothems: false,
    crystalPrimary: hex(0xf59d3d),
    crystalSecondary: hex(0xe85a6b),
    crystalAccent: hex(0xffd478),
    hasBiolum: false,
    biolumPrimary: hex(0xff8e42),
    biolumSecondary: hex(0xffd26a),
    hasPools: true,
    poolWater: hex(0xf59e38),
    poolRim: hex(0x524034),
    resonantStone: hex(0x282325),
    resonantCore: hex(0xffb554),
    resonantAccent: hex(0xf26b5e),
  },
  // 1: Desert (warm sandstone travertine, desert-rose & gold spires, rare turquoise oasis pools)
  1: {
    stone: hex(0x6e553e),
    wetStone: hex(0x8a6b4c),
    icySpeleothems: false,
    crystalPrimary: hex(0xf2b554),
    crystalSecondary: hex(0xe07a8a),
    crystalAccent: hex(0x58ccd4),
    hasBiolum: false,
    biolumPrimary: hex(0x68d4c8),
    biolumSecondary: hex(0xf5c870),
    hasPools: true,
    poolWater: hex(0x46c8c4),
    poolRim: hex(0x886c50),
    resonantStone: hex(0x5a4839),
    resonantCore: hex(0xffcf6e),
    resonantAccent: hex(0x5ed6d0),
  },
  // 2: Alpine (pale karst limestone, emerald & glacial cyan spires, glowing cyan-emerald flora, turquoise pools)
  2: {
    stone: hex(0x5a5d58),
    wetStone: hex(0x74766c),
    icySpeleothems: false,
    crystalPrimary: hex(0x4ce0a8),
    crystalSecondary: hex(0x66ccff),
    crystalAccent: hex(0xb8a0ff),
    hasBiolum: true,
    biolumPrimary: hex(0x46f0c8),
    biolumSecondary: hex(0x68d4ff),
    hasPools: true,
    poolWater: hex(0x3ad8d0),
    poolRim: hex(0x7a786c),
    resonantStone: hex(0x484d52),
    resonantCore: hex(0x5cf0d8),
    resonantAccent: hex(0x82b8ff),
  },
  // 3: Archipelago / Tropic (coastal limestone, turquoise & coral spires, teal-lime flora, reef pools)
  3: {
    stone: hex(0x686352),
    wetStone: hex(0x847b64),
    icySpeleothems: false,
    crystalPrimary: hex(0x38e2be),
    crystalSecondary: hex(0xff8478),
    crystalAccent: hex(0x58c8ff),
    hasBiolum: true,
    biolumPrimary: hex(0x3cf2c4),
    biolumSecondary: hex(0x86f07a),
    hasPools: true,
    poolWater: hex(0x2ce0d2),
    poolRim: hex(0x888068),
    resonantStone: hex(0x54564c),
    resonantCore: hex(0x48f2d8),
    resonantAccent: hex(0xffa07a),
  },
  // 4: Ice / Glacial (crystalline blue-white icicles, glacial-opal & sapphire spires, sapphire pools)
  4: {
    stone: hex(0x6c8ca8),
    wetStone: hex(0x98c4e4),
    icySpeleothems: true,
    crystalPrimary: hex(0x62c4ff),
    crystalSecondary: hex(0x88f4f0),
    crystalAccent: hex(0xb4a4ff),
    hasBiolum: false,
    biolumPrimary: hex(0x70e8ff),
    biolumSecondary: hex(0xb8b0ff),
    hasPools: true,
    poolWater: hex(0x4ab8ff),
    poolRim: hex(0x86aec8),
    resonantStone: hex(0x4d6278),
    resonantCore: hex(0x78dcff),
    resonantAccent: hex(0xc4b0ff),
  },
  // 5: Obsidian (dark volcanic glass stone, violet & electric-indigo spires, violet mineral pools)
  5: {
    stone: hex(0x22202c),
    wetStone: hex(0x3c3450),
    icySpeleothems: false,
    crystalPrimary: hex(0xa86cf8),
    crystalSecondary: hex(0x5ec8f4),
    crystalAccent: hex(0xe09eff),
    hasBiolum: false,
    biolumPrimary: hex(0xb07cff),
    biolumSecondary: hex(0x5ce0f5),
    hasPools: true,
    poolWater: hex(0x8c68f8),
    poolRim: hex(0x3d364f),
    resonantStone: hex(0x252232),
    resonantCore: hex(0xc28cff),
    resonantAccent: hex(0x64d4ff),
  },
  // 6: Badlands (iron-red sandstone dripstone, copper-gold & rose quartz spires, warm mineral pools)
  6: {
    stone: hex(0x664132),
    wetStone: hex(0x855540),
    icySpeleothems: false,
    crystalPrimary: hex(0xf28d48),
    crystalSecondary: hex(0x4ec8ba),
    crystalAccent: hex(0xf5c868),
    hasBiolum: false,
    biolumPrimary: hex(0x52d8c4),
    biolumSecondary: hex(0xf5a654),
    hasPools: true,
    poolWater: hex(0x42c2b8),
    poolRim: hex(0x7c5440),
    resonantStone: hex(0x52382e),
    resonantCore: hex(0xffb45c),
    resonantAccent: hex(0x54d8ca),
  },
  // 7: Moon (airless anorthosite regolith stone, silver-ice quartz spires, zero pools/flora, ancient lunar monoliths)
  7: {
    stone: hex(0x5e646e),
    wetStone: hex(0x767e8a),
    icySpeleothems: false,
    crystalPrimary: hex(0xc8dcf8),
    crystalSecondary: hex(0x98b4e4),
    crystalAccent: hex(0xeaf2ff),
    hasBiolum: false,
    biolumPrimary: hex(0xa8c8ff),
    biolumSecondary: hex(0xe4f0ff),
    hasPools: false,
    poolWater: hex(0x8ab4e8),
    poolRim: hex(0x6a727e),
    resonantStone: hex(0x4e5460),
    resonantCore: hex(0xd4e6ff),
    resonantAccent: hex(0x90b8ff),
  },
  // 8: Mire / Swamp (mossy dark limestone, violet & biolum-teal spires, lush violet/teal mushrooms & hanging tendrils, glowing mire pools)
  8: {
    stone: hex(0x3b4438),
    wetStone: hex(0x4e5c48),
    icySpeleothems: false,
    crystalPrimary: hex(0xb874f8),
    crystalSecondary: hex(0x44e2b4),
    crystalAccent: hex(0xa8eb5c),
    hasBiolum: true,
    biolumPrimary: hex(0x46f0a8),
    biolumSecondary: hex(0xc47cff),
    hasPools: true,
    poolWater: hex(0x3ee2b8),
    poolRim: hex(0x4e5a46),
    resonantStone: hex(0x363d3a),
    resonantCore: hex(0xc884ff),
    resonantAccent: hex(0x4ef2be),
  },
  // 9: Ares / Mars (rusty ochre canyon stone, desert-rose & pale-blue quartz spires, ancient monoliths)
  9: {
    stone: hex(0x6e4332),
    wetStone: hex(0x8a5640),
    icySpeleothems: false,
    crystalPrimary: hex(0xe87468),
    crystalSecondary: hex(0xf2bc74),
    crystalAccent: hex(0xa4d2f4),
    hasBiolum: false,
    biolumPrimary: hex(0xf2a468),
    biolumSecondary: hex(0x9ac8f0),
    hasPools: false,
    poolWater: hex(0x62b4d8),
    poolRim: hex(0x7c503e),
    resonantStone: hex(0x58392e),
    resonantCore: hex(0xffa870),
    resonantAccent: hex(0xa8d4ff),
  },
}

export function paletteForCavern(look: number, c: CavernPlacement): BiomeWonderPalette {
  const base = BIOME_PALETTES[look] ?? BIOME_PALETTES[2]
  if (!isSeaCavern(c)) return base
  return {
    ...base,
    hasBiolum: true,
    hasPools: false,
    crystalPrimary: hex(0x3ce8d0),
    crystalSecondary: hex(0x4aa8ff),
    crystalAccent: hex(0xf27c92),
    biolumPrimary: hex(0x3af2dc),
    biolumSecondary: hex(0x5ebcff),
    resonantCore: hex(0x4cf4e0),
    resonantAccent: hex(0x70b8ff),
  }
}

export interface WonderCheckpoint {
  pos: number
  nor: number
  col: number
  att: number
  idx: number
}

const _e1 = new THREE.Vector3()
const _e2 = new THREE.Vector3()
const _fn = new THREE.Vector3()

/**
 * Reusable indexed mesh builder for cavern wonders with atomic checkpoint/rollback so every
 * candidate formation can be verified vertex-by-vertex against `#705` clear lanes before committing.
 */
export class WonderBuilder {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly col: number[] = []
  readonly att: number[] = []
  readonly idx: number[] = []

  checkpoint(): WonderCheckpoint {
    return {
      pos: this.pos.length,
      nor: this.nor.length,
      col: this.col.length,
      att: this.att.length,
      idx: this.idx.length,
    }
  }

  rollback(cp: WonderCheckpoint): void {
    this.pos.length = cp.pos
    this.nor.length = cp.nor
    this.col.length = cp.col
    this.att.length = cp.att
    this.idx.length = cp.idx
  }

  vertex(
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    c: RGB,
    mode: number, inner: number, sparkle: number, phase: number,
  ): number {
    this.pos.push(x, y, z)
    this.nor.push(nx, ny, nz)
    this.col.push(c.r, c.g, c.b)
    this.att.push(mode, inner, sparkle, phase)
    return this.pos.length / 3 - 1
  }

  facet(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    colA: RGB, colB: RGB, colC: RGB,
    mA: number, iA: number, sA: number, pA: number,
    mB = mA, iB = iA, sB = sA, pB = pA,
    mC = mA, iC = iA, sC = sA, pC = pA,
  ): void {
    _e1.set(bx - ax, by - ay, bz - az)
    _e2.set(cx - ax, cy - ay, cz - az)
    _fn.crossVectors(_e1, _e2)
    const lenSq = _fn.lengthSq()
    if (lenSq < 1e-12) return
    _fn.multiplyScalar(1 / Math.sqrt(lenSq))
    const i0 = this.vertex(ax, ay, az, _fn.x, _fn.y, _fn.z, colA, mA, iA, sA, pA)
    const i1 = this.vertex(bx, by, bz, _fn.x, _fn.y, _fn.z, colB, mB, iB, sB, pB)
    const i2 = this.vertex(cx, cy, cz, _fn.x, _fn.y, _fn.z, colC, mC, iC, sC, pC)
    this.idx.push(i0, i1, i2)
  }

  /**
   * Add a smooth vertical or axis-aligned ribbed/tapered lathe surface with welded normals.
   * Each ring defines `[radius, axialOffset, colour, mode, inner, sparkle]`.
   */
  addTaperedAxisMesh(
    ox: number, oy: number, oz: number,
    ax: number, ay: number, az: number,
    rings: readonly {
      r: number
      h: number
      col: RGB
      mode: number
      inner: number
      sparkle: number
    }[],
    sides: number,
    phase: number,
    fluteCount = 0,
    fluteAmp = 0,
    spin = 0,
    capStart = false,
    capEnd = false,
  ): void {
    const aLen = Math.hypot(ax, ay, az) || 1
    const dx = ax / aLen, dy = ay / aLen, dz = az / aLen
    let ux = Math.abs(dy) < 0.9 ? -dz : 0
    let uy = Math.abs(dy) < 0.9 ? 0 : dz
    let uz = Math.abs(dy) < 0.9 ? dx : -dy
    const uLen = Math.hypot(ux, uy, uz) || 1
    ux /= uLen; uy /= uLen; uz /= uLen
    const vx = dy * uz - dz * uy
    const vy = dz * ux - dx * uz
    const vz = dx * uy - dy * ux

    const rows: number[][] = []
    for (let k = 0; k < rings.length; k++) {
      const ring = rings[k]
      const pPrev = rings[Math.max(0, k - 1)]
      const pNext = rings[Math.min(rings.length - 1, k + 1)]
      const dr = pNext.r - pPrev.r
      const dh = pNext.h - pPrev.h
      const row: number[] = []
      for (let s = 0; s < sides; s++) {
        const ang = spin + (s / sides) * Math.PI * 2
        const flute = fluteCount > 0 ? 1 + fluteAmp * Math.sin(ang * fluteCount + k * 0.45) : 1
        const r = Math.max(0.002, ring.r * flute)
        const ca = Math.cos(ang), sa = Math.sin(ang)
        const px = ox + dx * ring.h + (ux * ca + vx * sa) * r
        const py = oy + dy * ring.h + (uy * ca + vy * sa) * r
        const pz = oz + dz * ring.h + (uz * ca + vz * sa) * r
        // Outward normal from profile tangent.
        let nx = (ux * ca + vx * sa) * dh - dx * dr
        let ny = (uy * ca + vy * sa) * dh - dy * dr
        let nz = (uz * ca + vz * sa) * dh - dz * dr
        const nl = Math.hypot(nx, ny, nz) || 1
        nx /= nl; ny /= nl; nz /= nl
        row.push(this.vertex(px, py, pz, nx, ny, nz, ring.col, ring.mode, ring.inner, ring.sparkle, phase))
      }
      rows.push(row)
    }

    for (let k = 0; k + 1 < rows.length; k++) {
      const r0 = rows[k], r1 = rows[k + 1]
      for (let s = 0; s < sides; s++) {
        const s1 = (s + 1) % sides
        this.idx.push(r0[s], r0[s1], r1[s1], r0[s], r1[s1], r1[s])
      }
    }

    if (capStart && rings.length > 0 && rings[0].r > 0.004) {
      const r0 = rings[0]
      const cIdx = this.vertex(
        ox + dx * r0.h, oy + dy * r0.h, oz + dz * r0.h,
        -dx, -dy, -dz, r0.col, r0.mode, r0.inner, r0.sparkle, phase,
      )
      const row = rows[0]
      for (let s = 0; s < sides; s++) {
        this.idx.push(cIdx, row[(s + 1) % sides], row[s])
      }
    }
    if (capEnd && rings.length > 0 && rings[rings.length - 1].r > 0.004) {
      const rN = rings[rings.length - 1]
      const cIdx = this.vertex(
        ox + dx * rN.h, oy + dy * rN.h, oz + dz * rN.h,
        dx, dy, dz, rN.col, rN.mode, rN.inner, rN.sparkle, phase,
      )
      const row = rows[rows.length - 1]
      for (let s = 0; s < sides; s++) {
        this.idx.push(cIdx, row[s], row[(s + 1) % sides])
      }
    }
  }

  /**
   * Add a faceted crystal prism with pyramidal termination along `(ax, ay, az)`.
   */
  addCrystalPrism(
    bx: number, by: number, bz: number,
    ax: number, ay: number, az: number,
    len: number, radius: number, sides: number,
    footCol: RGB, tipCol: RGB,
    mode: number, innerFoot: number, innerTip: number,
    phase: number, spin: number,
  ): void {
    const aLen = Math.hypot(ax, ay, az) || 1
    const dx = ax / aLen, dy = ay / aLen, dz = az / aLen
    let ux = Math.abs(dy) < 0.9 ? -dz : 0
    let uy = Math.abs(dy) < 0.9 ? 0 : dz
    let uz = Math.abs(dy) < 0.9 ? dx : -dy
    const uLen = Math.hypot(ux, uy, uz) || 1
    ux /= uLen; uy /= uLen; uz /= uLen
    const vx = dy * uz - dz * uy
    const vy = dz * ux - dx * uz
    const vz = dx * uy - dy * ux

    const shaftLen = Math.max(len * 0.45, len - radius * 1.55)
    const fx: number[] = [], fy: number[] = [], fz: number[] = []
    const tx: number[] = [], ty: number[] = [], tz: number[] = []
    for (let i = 0; i < sides; i++) {
      const ang = spin + (i / sides) * Math.PI * 2
      const ca = Math.cos(ang), sa = Math.sin(ang)
      const rx = (ux * ca + vx * sa) * radius
      const ry = (uy * ca + vy * sa) * radius
      const rz = (uz * ca + vz * sa) * radius
      fx.push(bx + rx); fy.push(by + ry); fz.push(bz + rz)
      tx.push(bx + dx * shaftLen + rx * 0.92)
      ty.push(by + dy * shaftLen + ry * 0.92)
      tz.push(bz + dz * shaftLen + rz * 0.92)
    }
    const apx = bx + dx * len, apy = by + dy * len, apz = bz + dz * len
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides
      const sparkle = ((i * 7 + 3) % 5) / 4
      this.facet(
        fx[i], fy[i], fz[i],
        fx[j], fy[j], fz[j],
        tx[j], ty[j], tz[j],
        footCol, footCol, tipCol,
        mode, innerFoot, sparkle, phase,
        mode, innerFoot, sparkle, phase,
        mode, innerTip * 0.8, sparkle, phase,
      )
      this.facet(
        fx[i], fy[i], fz[i],
        tx[j], ty[j], tz[j],
        tx[i], ty[i], tz[i],
        footCol, tipCol, tipCol,
        mode, innerFoot, sparkle, phase,
        mode, innerTip * 0.8, sparkle, phase,
        mode, innerTip * 0.8, sparkle, phase,
      )
      this.facet(
        tx[i], ty[i], tz[i],
        tx[j], ty[j], tz[j],
        apx, apy, apz,
        tipCol, tipCol, tipCol,
        mode, innerTip * 0.8, sparkle, phase,
        mode, innerTip * 0.8, sparkle, phase,
        mode, innerTip, sparkle, phase,
      )
    }
  }

  /** Add a faceted double-pointed diamond/octahedron crystal suspended at `(cx, cy, cz)`. */
  addOctaCrystal(
    cx: number, cy: number, cz: number,
    rx: number, ry: number, rz: number,
    sides: number,
    midCol: RGB, tipCol: RGB,
    mode: number, innerMid: number, innerTip: number,
    phase: number, spin: number,
  ): void {
    const px: number[] = [], pz: number[] = []
    for (let i = 0; i < sides; i++) {
      const a = spin + (i / sides) * Math.PI * 2
      px.push(cx + Math.cos(a) * rx)
      pz.push(cz + Math.sin(a) * rz)
    }
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides
      const sparkle = ((i * 5 + 2) % 5) / 4
      this.facet(
        px[i], cy, pz[i],
        px[j], cy, pz[j],
        cx, cy + ry, cz,
        midCol, midCol, tipCol,
        mode, innerMid, sparkle, phase,
        mode, innerMid, sparkle, phase,
        mode, innerTip, sparkle, phase,
      )
      this.facet(
        px[j], cy, pz[j],
        px[i], cy, pz[i],
        cx, cy - ry, cz,
        midCol, midCol, tipCol,
        mode, innerMid, sparkle, phase,
        mode, innerMid, sparkle, phase,
        mode, innerTip, sparkle, phase,
      )
    }
  }

  data(): FindGeometryData {
    return {
      positions: new Float32Array(this.pos),
      normals: new Float32Array(this.nor),
      colors: new Float32Array(this.col),
      attrs: new Float32Array(this.att),
      indices: new Uint32Array(this.idx),
      triangles: this.idx.length / 3,
    }
  }
}

const _loc = { s: 0, t: 0 }

/**
 * Strict `#705` vertex-level clear-lane and turnaround-room check for cavern interior wonders.
 * Returns true if ANY vertex from `startFloatIndex` onward intrudes into:
 *  - the main bore or any side branch clear lane (`CLEAR_LANE_HALF + extraMargin`) between
 *    `floor + 0.35 m` and `floor + CLEAR_LANE_TOP + 0.45 m`,
 *  - a dead-end chamber's turnaround room (handled inside `clearLaneDistance`), or
 *  - a cavern's recessed magma pool.
 */
export function verticesReachClearLane(
  c: CavernPlacement,
  pos: readonly number[],
  startFloatIndex: number,
  extraSideMargin = 0.45,
): boolean {
  const endS = tunnelEndS(c)
  const laneHalf = CLEAR_LANE_HALF + extraSideMargin
  const mp = c.magmaPool
  const mpR = mp ? mp.radius + 1.8 : 0
  const mpRSq = mpR * mpR
  for (let i = startFloatIndex; i < pos.length; i += 3) {
    const wx = pos[i] + c.centreX
    const wy = pos[i + 1]
    const wz = pos[i + 2] + c.centreZ
    if (mp) {
      const mdx = wx - mp.x, mdz = wz - mp.z
      if (mdx * mdx + mdz * mdz < mpRSq) return true
    }
    toLocal(c, wx, wz, _loc)
    const sc = _loc.s < -c.apron ? -c.apron : _loc.s > endS ? endS : _loc.s
    const floor = floorAt(c, sc)
    // Low flush features below 0.32 m (rimstone pool lip) stay strictly under Leviathan UNDER_GAP (0.45 m);
    // high ceiling features above CLEAR_LANE_TOP + 0.45 m stay strictly clear of Leviathan roof.
    if (wy < floor + 0.32 || wy > floor + CLEAR_LANE_TOP + 0.45) continue
    if (clearLaneDistance(c, _loc.s, _loc.t) < laneHalf) return true
  }
  return false
}

/**
 * Sampled interior rock surface point in cavern-local coordinates, pre-tagged with cavern `(s, t)`,
 * height above floor, and light occlusion factor from `volume.rock`.
 */
export interface RockAnchor {
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
  s: number
  t: number
  floorY: number
  heightAboveFloor: number
  light: number
  /** Index into `c.branches`, or `-1` if along the main tunnel / main chamber. */
  branchIndex: number
}

export interface RockSurfaceBuckets {
  ceilings: RockAnchor[]
  walls: RockAnchor[]
  /** Anchors grouped per branch (matching `c.branches` indices) so Track A multi-branch layouts populate evenly. */
  branchCeilings: RockAnchor[][]
  branchWalls: RockAnchor[][]
}

/**
 * Collect interior non-skin rock vertices from `volume.rock` into ceiling and wall buckets,
 * excluding portals and magma pools. Runs once per lazy near build in O(V) with strided sampling.
 */
export function indexCavernRockSurface(c: CavernPlacement, volume: CavernVolume): RockSurfaceBuckets {
  const rock = volume.rock
  const n = rock.skin.length
  const ceilings: RockAnchor[] = []
  const walls: RockAnchor[] = []
  const allBranches: readonly CavernBranch[] = [...(c.branches ?? []), ...(c.subBranches ?? [])]
  const branchCeilings: RockAnchor[][] = allBranches.map(() => [])
  const branchWalls: RockAnchor[][] = allBranches.map(() => [])
  const skylights = c.skylights ?? []

  const sMin = c.portal + 4.5
  const sMax = c.through && c.exitPortal !== undefined ? c.exitPortal - 4.5 : Infinity
  const endS = tunnelEndS(c)
  const mp = c.magmaPool
  const mpRSq = mp ? (mp.radius + 2.2) ** 2 : 0
  // Stride keeps indexing under ~0.8 ms even on massive multi-branch Track A cathedral meshes.
  const stride = n > 24000 ? 4 : n > 12000 ? 3 : n > 6000 ? 2 : 1
  const local = { s: 0, t: 0 }

  for (let v = 0; v < n; v += stride) {
    if (rock.skin[v] > 0.04) continue
    const v3 = v * 3
    const x = rock.positions[v3], y = rock.positions[v3 + 1], z = rock.positions[v3 + 2]
    let nx = rock.normals[v3], ny = rock.normals[v3 + 1], nz = rock.normals[v3 + 2]
    const nl = Math.hypot(nx, ny, nz)
    if (nl < 0.5) continue
    nx /= nl; ny /= nl; nz /= nl

    const wx = x + c.centreX, wz = z + c.centreZ
    if (mp) {
      const mdx = wx - mp.x, mdz = wz - mp.z
      if (mdx * mdx + mdz * mdz < mpRSq) continue
    }
    toLocal(c, wx, wz, local)
    if (local.s < sMin || local.s > sMax) continue

    const sc = local.s < -c.apron ? -c.apron : local.s > endS ? endS : local.s
    const floorY = floorAt(c, sc)
    const h = y - floorY
    if (h < 0.25) continue

    let branchIndex = -1
    for (let bi = 0; bi < allBranches.length; bi++) {
      if (branchPlanDistance(allBranches[bi], local.s, local.t) <= 2.4) {
        branchIndex = bi
        break
      }
    }

    const occ = rock.occlusion ? rock.occlusion[v] : 0.45
    const light = Math.max(0.32, Math.min(1, 0.3 + 0.7 * occ))
    const anchor: RockAnchor = {
      x, y, z, nx, ny, nz,
      s: local.s, t: local.t,
      floorY, heightAboveFloor: h,
      light, branchIndex,
    }
    if (ny < -0.58 && h >= CLEAR_LANE_TOP + 1.15) {
      // Never hang stalactites or ceiling vines inside an open overhead skylight throat (#805).
      if (skylights.some(sk => Math.hypot(local.s - sk.s, local.t - sk.t) <= sk.radius + 2.0)) continue
      ceilings.push(anchor)
      if (branchIndex >= 0) branchCeilings[branchIndex].push(anchor)
    } else if (Math.abs(ny) < 0.48 && h >= 0.45 && h <= 8.5) {
      walls.push(anchor)
      if (branchIndex >= 0) branchWalls[branchIndex].push(anchor)
    }
  }

  return { ceilings, walls, branchCeilings, branchWalls }
}

/**
 * Find deterministic alcove spots on the floor of the main chamber and every wide side branch,
 * strictly outside clear lanes, turnaround rooms, walls, and magma pools.
 */
export interface AlcoveSpot {
  x: number
  y: number
  z: number
  s: number
  t: number
  /** Yaw facing toward the nearest open driving lane / chamber centre. */
  yaw: number
  /** Approximate ceiling clearance above floor (m). */
  ceilingClearance: number
  /** Approximate horizontal alcove radius available (m). */
  radius: number
  /** `-1` for main chamber/tunnel flank, or branch index. */
  branchIndex: number
}

export function findChamberAlcoves(c: CavernPlacement, seedSalt: number): AlcoveSpot[] {
  const spots: AlcoveSpot[] = []
  const rand = rng((c.seed ^ seedSalt) >>> 0)
  const w = { x: 0, z: 0 }
  const mp = c.magmaPool
  const endS = tunnelEndS(c)

  const trySpot = (
    s: number, t: number,
    targetS: number, targetT: number,
    minLaneDist: number, minWallInset: number,
    ceilingClearance: number, radius: number, branchIndex: number,
  ): boolean => {
    if (s < c.portal + 6) return false
    if (c.through && c.exitPortal !== undefined && s > c.exitPortal - 6) return false
    if (planDistance(c, s, t) > -minWallInset) return false
    if (clearLaneDistance(c, s, t) < minLaneDist) return false
    toWorld(c, s, t, w)
    if (mp && Math.hypot(w.x - mp.x, w.z - mp.z) < mp.radius + radius + 1.8) return false
    const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
    const floorY = floorAt(c, sc)
    const lx = w.x - c.centreX, lz = w.z - c.centreZ
    if (spots.some(sp => Math.hypot(sp.x - lx, sp.z - lz) < radius + sp.radius + 3.0)) return false
    // Face toward `(targetS, targetT)`.
    const tw = toWorld(c, targetS, targetT, { x: 0, z: 0 })
    const yaw = Math.atan2(tw.x - w.x, tw.z - w.z)
    spots.push({
      x: lx, y: floorY, z: lz, s, t, yaw, ceilingClearance, radius, branchIndex,
    })
    return true
  }

  // 1. Main chamber outer flanks (both sides & back arc outside TURN_ROOM_RADIUS).
  if (hasChamber(c)) {
    const cs = chamberCentreS(c)
    const ct = centreline(c, cs)
    const sideOrder = rand() > 0.5 ? [1, -1] : [-1, 1]
    const angles = [0.22, -0.32, 0.68, -0.72, 1.15, -1.15]
    for (const side of sideOrder) {
      for (const a of angles) {
        const ang = side * (Math.PI * 0.5 + a * 0.55)
        for (const frac of [0.64, 0.72, 0.56]) {
          const s = cs + Math.cos(ang) * c.chamberLong * frac
          const t = ct + Math.sin(ang) * c.chamberWide * frac
          const es = (s - cs) / Math.max(1, c.chamberLong)
          const et = (t - ct) / Math.max(1, c.chamberWide)
          const ceil = c.chamberHeight * Math.sqrt(Math.max(0.18, 1 - Math.min(0.82, es * es + et * et)))
          if (ceil < 3.4) continue
          if (trySpot(s, t, cs, ct, CLEAR_LANE_HALF + 1.35, 1.8, ceil, 2.2, -1)) break
        }
      }
    }
  }

  // 2. Extra vaulted cathedral / junction chambers carved by Track A (`c.chambers`, #805).
  const extraChambers = c.chambers ?? []
  for (let ci = 0; ci < extraChambers.length; ci++) {
    const ch = extraChambers[ci]
    const chLong = ch.radiusLong ?? ch.long ?? 12
    const chWide = ch.radiusWide ?? ch.wide ?? 12
    const sideOrder = ((c.seed + ci) & 1) === 0 ? [1, -1] : [-1, 1]
    const angles = [0.25, -0.35, 0.78, -0.82]
    for (const side of sideOrder) {
      for (const a of angles) {
        const ang = side * (Math.PI * 0.5 + a * 0.55)
        for (const frac of [0.68, 0.76, 0.6]) {
          const s = ch.s + Math.cos(ang) * chLong * frac
          const t = ch.t + Math.sin(ang) * chWide * frac
          if (ch.pillar && Math.hypot(s - ch.pillar.s, t - ch.pillar.t) < ch.pillar.radius + 2.5) continue
          const es = (s - ch.s) / Math.max(1, chLong)
          const et = (t - ch.t) / Math.max(1, chWide)
          const ceil = ch.height * Math.sqrt(Math.max(0.18, 1 - Math.min(0.82, es * es + et * et)))
          if (ceil < 3.4) continue
          if (trySpot(s, t, ch.s, ch.t, CLEAR_LANE_HALF + 1.35, 1.7, ceil, 2.2, 100 + ci)) break
        }
      }
    }
  }

  // 3. Every primary branch AND secondary sub-branch pocket (`c.branches` + `c.subBranches`, #805).
  const branches: readonly CavernBranch[] = [...(c.branches ?? []), ...(c.subBranches ?? [])]
  for (let bi = 0; bi < branches.length; bi++) {
    const b = branches[bi]
    const pS = b.startS + b.dirS * b.length
    const pT = b.startT + b.dirT * b.length
    // Orthogonal side vector in (s, t) plane.
    const perpS = -b.dirT, perpT = b.dirS
    const offset = Math.max(CLEAR_LANE_HALF + 2.1, b.pocketRadius * 0.56)
    if (offset + 1.6 < b.pocketRadius) {
      const candidates: readonly [number, number][] = [
        [pS + b.dirS * (offset * 0.65) + perpS * (offset * 0.72), pT + b.dirT * (offset * 0.65) + perpT * (offset * 0.72)],
        [pS + b.dirS * (offset * 0.65) - perpS * (offset * 0.72), pT + b.dirT * (offset * 0.65) - perpT * (offset * 0.72)],
        [pS + b.dirS * offset, pT + b.dirT * offset],
      ]
      for (const [cs2, ct2] of candidates) {
        const rNorm = Math.hypot(cs2 - pS, ct2 - pT) / Math.max(1, b.pocketRadius)
        const ceil = b.pocketHeight * Math.sqrt(Math.max(0.2, 1 - Math.min(0.8, rNorm * rNorm)))
        if (ceil < 3.2) continue
        trySpot(cs2, ct2, pS, pT, CLEAR_LANE_HALF + 1.15, 1.5, ceil, Math.min(2.4, b.pocketRadius * 0.28), bi)
      }
    }
  }

  // 3. Wide tunnel flanks for long tunnels or burrows without big chambers.
  if (spots.length < 2 && c.tunnelHalf >= 4.2) {
    const spanStart = c.portal + 10
    const spanEnd = (c.through && c.exitPortal !== undefined ? c.exitPortal - 10 : c.length - 8)
    if (spanEnd > spanStart + 12) {
      const samples = Math.min(4, Math.max(2, Math.floor((spanEnd - spanStart) / 28)))
      for (let k = 0; k < samples; k++) {
        const s = spanStart + ((k + 0.5) / samples) * (spanEnd - spanStart)
        const side = (k & 1) === 0 ? 1 : -1
        const tOff = Math.max(CLEAR_LANE_HALF + 1.5, c.tunnelHalf * 0.62)
        if (tOff + 1.2 >= c.tunnelHalf) continue
        const t = centreline(c, s) + side * tOff
        const ceil = c.tunnelHeight * Math.sqrt(Math.max(0.25, 1 - (tOff / c.tunnelHalf) ** 2))
        if (ceil < 3.2) continue
        trySpot(s, t, s, centreline(c, s), CLEAR_LANE_HALF + 1.0, 1.1, ceil, 1.6, -1)
      }
    }
  }

  return spots
}
