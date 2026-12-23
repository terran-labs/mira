/**
 * Procedural secret back-chamber Easter eggs for excavated coastal tide-grottos and deep
 * submarine sea caves (#705 Phase 2).
 *
 * 100% procedural, zero bitmaps, zero baked GLBs, zero new shader pipelines, zero collision traps:
 *   - Reuses the exact `cavern-crystals` vertex layout (`position`, `normal`, `color`,
 *     `crystalAttr = (heightAlongSpire, facetVar, isCollar, 0)`) and shared material inside
 *     `Caverns.ts` via a single-instance `THREE.InstancedMesh` so GPU pipeline count stays fixed.
 *   - Four deterministic seed-selected sanctum motifs:
 *       1. `glow-worm-sky`   : luminous silk threads and glowing constellation beads draped across the vaulted
 *                              roof, reflecting in the dark tide water, dimming under headlights and blooming
 *                              when lamps turn off (#724)
 *       2. `prismatic-geode` : giant split volcanic geode shell erupting with a 2-tier cathedral crystal crown
 *       3. `pearl-basin`     : terraced travertine tide-pool rings cradling a luminous central mother-of-pearl
 *                              orb and 7 orbiting tidal pearls
 *       4. `ancient-cairn`   : balanced mariner's basalt cairn crowned with an 8-point crystal star-compass
 *   - Placed strictly in the open opposite-flank sanctum of the back chamber (clear of the rock pillar,
 *     tunnel bore, and walls, and vertically bounded below the chamber crown) with zero Rapier colliders
 *     so Hovercraft, Omega, Buggy, and Jet can circle and inspect freely under headlights.
 */
import * as THREE from 'three/webgpu'
import { resolvedQualityProfile } from '../../../core/quality'
import { freezeMatrix } from '../../staticMatrix'
import { rng } from '../noise'
import {
  CLEAR_LANE_TOP,
  TURN_ROOM_RADIUS,
  besideTurnRoom,
  type CavernPlacement,
  centreline,
  chamberCentreS,
  floorAt,
  hasChamber,
  toWorld,
} from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import { isCoastalGrotto, isSeaCavern } from './seaCaveLayout'

/** Plan radius (m) of a sanctum's footprint, its plinth and glow fins, with a margin. */
const EGG_FOOTPRINT = 3.4

export type GrottoEggMotif = 'glow-worm-sky' | 'prismatic-geode' | 'pearl-basin' | 'ancient-cairn'

export const GROTTO_EGG_MOTIFS: readonly GrottoEggMotif[] = [
  'glow-worm-sky',
  'prismatic-geode',
  'pearl-basin',
  'ancient-cairn',
]

export interface GrottoEasterEggPlacement {
  motif: GrottoEggMotif
  /** World-space position of the sanctum base (floor level). */
  x: number
  y: number
  z: number
  /** Cavern-local offset relative to `(c.centreX, 0, c.centreZ)`. */
  localX: number
  localY: number
  localZ: number
  /** Local cavern `(s, t)` coordinates for clearance verification. */
  s: number
  t: number
  /** Orientation yaw (radians) facing outward toward the tunnel entrance. */
  yaw: number
  /** Vertical rise from the chamber floor to the top of the plinth/waterline pedestal, metres. */
  plinthHeight: number
  /** Total height of the sanctum above the chamber floor, metres (strictly below chamber ceiling). */
  maxHeight: number
  /** Footprint radius on the chamber floor, metres. */
  footprintRadius: number
  /** Linear RGB glow tint for `instanceColor` on the shared `cavern-crystals` material. */
  glowColor: [number, number, number]
  seed: number
}

/**
 * Living HDR bioluminescent linear RGB palette for Glow-Worm Sky constellations (#724).
 * Calibrated above the post-process bloom threshold so ACES Filmic yields incandescent
 * white-aqua star cores ringed by saturated bioluminescent cyan on Phone Medium L2 (without
 * bloom) while clearing Desktop L4 bloom cleanly under `cavernCrystals.ts`'s `gwLevel.min(1.2)`
 * ceiling without night washout.
 */
const GLOW_WORM_LIGHTS: readonly [number, number, number][] = [
  [1.20, 6.40, 5.90],
  [6.60, 4.10, 1.25],
  [3.90, 2.75, 6.60],
  [6.60, 2.85, 4.10],
  [2.75, 6.40, 1.85],
]

const MOTIF_GLOW_HEX: Record<Exclude<GrottoEggMotif, 'glow-worm-sky'>, readonly number[]> = {
  'prismatic-geode': [0x9b7cff, 0x46e8d4, 0xf27ca0],
  'pearl-basin': [0xa6f7ec, 0x8ad8ff, 0xffe4a8],
  'ancient-cairn': [0xffcf6e, 0x56e4d8, 0xc49eff],
}

/**
 * Deterministically compute the back-chamber sanctum Easter egg placement for a coastal
 * tide-grotto, chambered submarine sea cave, or the deep pocket of a rear descent.
 */
export function grottoEasterEggPlacement(c: CavernPlacement): GrottoEasterEggPlacement | null {
  const deepPocket = c.descent ? c.branches?.at(-1) : undefined
  if (!deepPocket && (!isSeaCavern(c) || !hasChamber(c))) return null
  const seed = ((c.seed ^ 0x705e991) >>> 0)
  const coastal = isCoastalGrotto(c)
  const motif = deepPocket
    ? (c.descent?.cathedral || (seed & 1) ? 'prismatic-geode' : 'ancient-cairn')
    : GROTTO_EGG_MOTIFS[(seed + (seed >>> 5)) % GROTTO_EGG_MOTIFS.length]

  const cs = chamberCentreS(c)
  const ct = centreline(c, cs)
  const sideSign = Math.sign(c.bend || 1)
  // Place the secret sanctum cleanly on the OPPOSITE open flank of the chamber with wide swim/hover space.
  // The sanctum stands outside the chamber's turnaround room, on the open flank or toward the back,
  // or the chamber has none (#705: every dead end is a room a vehicle can turn round in).
  const offset = TURN_ROOM_RADIUS + EGG_FOOTPRINT + 0.5
  const spot = deepPocket ? {
    s: deepPocket.startS + deepPocket.dirS * deepPocket.length - Math.abs(deepPocket.dirT) * offset,
    t: deepPocket.startT + deepPocket.dirT * deepPocket.length + Math.sign(deepPocket.dirT) * deepPocket.dirS * offset,
  } : besideTurnRoom(c, EGG_FOOTPRINT, 0.8, sideSign)
  if (!spot) return null
  const eggS = spot.s
  const eggT = spot.t
  const worldPos = toWorld(c, eggS, eggT, { x: 0, z: 0 })
  const floorY = floorAt(c, deepPocket ? eggS : Math.min(c.length, eggS))

  // Keep total height well under the chamber vault ceiling (`chamberHeight` at offset ~0.42 of ellipsoid).
  if (deepPocket && !(deepPocket.pocketRadius > offset + EGG_FOOTPRINT)) return null
  const es = (eggS - cs) / Math.max(1, c.chamberLong)
  const et = (eggT - ct) / Math.max(1, c.chamberWide)
  const ceilingAboveFloor = c.chamberHeight * Math.sqrt(Math.max(0.25, 1 - Math.min(0.75, es * es + et * et)))
  const safeCeiling = deepPocket
    ? deepPocket.pocketHeight * Math.sqrt(Math.max(0, 1 - ((offset + EGG_FOOTPRINT) / deepPocket.pocketRadius) ** 2)) - 2.2
    : Math.max(4.5, ceilingAboveFloor - 2.2)
  if (!(safeCeiling >= 3.3)) return null

  // Coastal tide-grottos raise a stepped basalt plinth right through the calm waterline (`y = 0`)
  // so the crystalline sanctum shines both underwater and in the dry air dome above.
  const waterlineRise = coastal ? Math.max(1.2, Math.min(4.8, -floorY + 0.15)) : 0.9
  const maxHeight = Math.min(safeCeiling, waterlineRise + (c.descent?.cathedral ? 6.6 : 4.4))
  const plinthHeight = Math.min(waterlineRise, maxHeight - 2.4)

  // Face toward the chamber entrance so approaching headlights catch the hero facade.
  const yaw = deepPocket
    ? Math.atan2(deepPocket.dirT * c.dirZ - deepPocket.dirS * c.dirX,
      -deepPocket.dirS * c.dirZ - deepPocket.dirT * c.dirX)
    : Math.atan2(-c.dirX, -c.dirZ) + sideSign * 0.35

  const glowColor: [number, number, number] = motif === 'glow-worm-sky'
    ? [...GLOW_WORM_LIGHTS[(seed >>> 7) % GLOW_WORM_LIGHTS.length]]
    : (() => {
        const palette = MOTIF_GLOW_HEX[motif]
        const hex = palette[(seed >>> 9) % palette.length]
        const col = new THREE.Color(hex)
        return [col.r, col.g, col.b]
      })()

  return {
    motif,
    x: worldPos.x,
    y: floorY,
    z: worldPos.z,
    localX: worldPos.x - c.centreX,
    localY: floorY,
    localZ: worldPos.z - c.centreZ,
    s: eggS,
    t: eggT,
    yaw,
    plinthHeight,
    maxHeight,
    footprintRadius: motif === 'pearl-basin' ? 3.2 : 2.6,
    glowColor,
    seed,
  }
}

interface MeshBuilder {
  addTri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    ra: number, ga: number, ba: number,
    rb: number, gb: number, bb: number,
    rc: number, gc: number, bc: number,
    hA: number, fA: number, stoneA: number,
    hB: number, fB: number, stoneB: number,
    hC: number, fC: number, stoneC: number,
  ): void
  addPrism(
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    len: number, rBase: number, rTop: number, sides: number,
    r: number, g: number, b: number, isStone: boolean, pointed: boolean, twist: number,
  ): void
  addOctaSphere(
    cx: number, cy: number, cz: number,
    rx: number, ry: number, rz: number,
    r: number, g: number, b: number, isStone: boolean, hVal: number,
  ): void
  addTorusRing(
    cx: number, cy: number, cz: number,
    majorR: number, minorR: number, segs: number, tubeSides: number,
    tiltX: number, tiltZ: number,
    r: number, g: number, b: number, isStone: boolean,
  ): void
  finish(name: string): THREE.BufferGeometry
}

function createEggBuilder(): MeshBuilder {
  const pos: number[] = []
  const nor: number[] = []
  const col: number[] = []
  const attr: number[] = []
  const idx: number[] = []

  const addTri: MeshBuilder['addTri'] = (
    ax, ay, az, bx, by, bz, cx, cy, cz,
    ra, ga, ba, rb, gb, bb, rc, gc, bc,
    hA, fA, stoneA, hB, fB, stoneB, hC, fC, stoneC,
  ) => {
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
    attr.push(hA, fA, stoneA, 0, hB, fB, stoneB, 0, hC, fC, stoneC, 0)
    idx.push(base, base + 1, base + 2)
  }

  const basis = (dx: number, dy: number, dz: number) => {
    const dLen = Math.hypot(dx, dy, dz) || 1
    const ndx = dx / dLen, ndy = dy / dLen, ndz = dz / dLen
    let px = ndz, py = 0, pz = -ndx
    const pl = Math.hypot(px, py, pz)
    if (pl < 1e-4) { px = 1; py = 0; pz = 0 } else { px /= pl; pz /= pl }
    const ux = ndy * pz - ndz * py
    const uy = ndz * px - ndx * pz
    const uz = ndx * py - ndy * px
    return { ndx, ndy, ndz, px, py, pz, ux, uy, uz }
  }

  const pushVert = (
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    r: number, g: number, b: number,
    hVal: number, fv: number, stoneFlag: number,
  ): number => {
    const id = pos.length / 3
    pos.push(x, y, z)
    nor.push(nx, ny, nz)
    col.push(r, g, b)
    attr.push(hVal, fv, stoneFlag, 0)
    return id
  }

  const addPrism: MeshBuilder['addPrism'] = (
    cx, cy, cz, dx, dy, dz, len, rBase, rTop, sides,
    r, g, b, isStone, pointed, twist,
  ) => {
    const { ndx, ndy, ndz, px, py, pz, ux, uy, uz } = basis(dx, dy, dz)
    const shaftLen = pointed ? len * 0.76 : len
    const stoneFlag = isStone ? 1 : 0
    if (isStone) {
      // Smooth shared-normal stone bowls, travertine basins, and cairn slabs (#751).
      const segs = Math.max(sides, 20)
      const bevelH = pointed ? len * 0.24 : Math.min(len * 0.18, 0.16)
      const midLen = Math.max(0.02, len - bevelH)
      const rMid = pointed ? rTop : rTop + (rBase - rTop) * (bevelH / Math.max(0.05, len))
      const rLip = pointed ? rTop * 0.22 : rTop * 0.90
      const slopeN = (rBase - rMid) / Math.max(0.05, midLen)
      const sideStart = pos.length / 3
      for (let s = 0; s < segs; s++) {
        const a = twist + (s / segs) * Math.PI * 2
        const ca = Math.cos(a), sa = Math.sin(a)
        const rx = px * ca + ux * sa, ry = py * ca + uy * sa, rz = pz * ca + uz * sa
        const nLen = Math.hypot(rx + ndx * slopeN, ry + ndy * slopeN, rz + ndz * slopeN) || 1
        const snx = (rx + ndx * slopeN) / nLen, sny = (ry + ndy * slopeN) / nLen, snz = (rz + ndz * slopeN) / nLen
        const bnx = (rx * 0.65 + ndx * 0.76), bny = (ry * 0.65 + ndy * 0.76), bnz = (rz * 0.65 + ndz * 0.76)
        const bLen = Math.hypot(bnx, bny, bnz) || 1
        pushVert(cx + rx * rBase, cy + ry * rBase, cz + rz * rBase, snx, sny, snz, r * 0.82, g * 0.82, b * 0.82, 0.18, 0, stoneFlag)
        pushVert(cx + ndx * midLen + rx * rMid, cy + ndy * midLen + ry * rMid, cz + ndz * midLen + rz * rMid, snx, sny, snz, r * 0.98, g * 0.98, b * 0.98, 0.72, 0, stoneFlag)
        pushVert(cx + ndx * len + rx * rLip, cy + ndy * len + ry * rLip, cz + ndz * len + rz * rLip, bnx / bLen, bny / bLen, bnz / bLen, r * 1.04, g * 1.04, b * 1.04, 0.92, 0, stoneFlag)
      }
      const capCenter = pushVert(cx + ndx * len, cy + ndy * len, cz + ndz * len, ndx, ndy, ndz, r * 1.05, g * 1.05, b * 1.05, 1.0, 0, stoneFlag)
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs
        const b0 = sideStart + s * 3, b1 = sideStart + sn * 3
        idx.push(b0, b1, b1 + 1, b0, b1 + 1, b0 + 1)
        idx.push(b0 + 1, b1 + 1, b1 + 2, b0 + 1, b1 + 2, b0 + 2)
        idx.push(b0 + 2, b1 + 2, capCenter)
      }
      return
    }
    const bx = new Float64Array(sides), by = new Float64Array(sides), bz = new Float64Array(sides)
    const tx = new Float64Array(sides), ty = new Float64Array(sides), tz = new Float64Array(sides)
    for (let s = 0; s < sides; s++) {
      const a = twist + (s / sides) * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      const rx = px * ca + ux * sa, ry = py * ca + uy * sa, rz = pz * ca + uz * sa
      bx[s] = cx + rx * rBase; by[s] = cy + ry * rBase; bz[s] = cz + rz * rBase
      tx[s] = cx + ndx * shaftLen + rx * rTop
      ty[s] = cy + ndy * shaftLen + ry * rTop
      tz[s] = cz + ndz * shaftLen + rz * rTop
    }
    const topX = cx + ndx * len, topY = cy + ndy * len, topZ = cz + ndz * len
    for (let s = 0; s < sides; s++) {
      const sn = (s + 1) % sides
      const fv = (s % 2) * 0.22 + (s % 3) * 0.06
      const bs = 0.62 + fv * 0.25
      const ts = 0.98 + fv * 0.22
      const as = 1.24
      addTri(
        bx[s], by[s], bz[s], bx[sn], by[sn], bz[sn], tx[sn], ty[sn], tz[sn],
        r * bs, g * bs, b * bs, r * bs, g * bs, b * bs, r * ts, g * ts, b * ts,
        0.18, fv, stoneFlag, 0.18, fv, stoneFlag, 0.78, fv, stoneFlag,
      )
      addTri(
        bx[s], by[s], bz[s], tx[sn], ty[sn], tz[sn], tx[s], ty[s], tz[s],
        r * bs, g * bs, b * bs, r * ts, g * ts, b * ts, r * ts, g * ts, b * ts,
        0.18, fv, stoneFlag, 0.78, fv, stoneFlag, 0.78, fv, stoneFlag,
      )
      addTri(
        tx[s], ty[s], tz[s], tx[sn], ty[sn], tz[sn], topX, topY, topZ,
        r * ts, g * ts, b * ts, r * ts, g * ts, b * ts, r * as, g * as, b * as,
        0.78, fv, stoneFlag, 0.78, fv, stoneFlag, 1.0, fv, stoneFlag,
      )
    }
  }

  // Smooth shared-normal UV ellipsoid for mother-of-pearl orbs and sanctum cores (#751).
  const addOctaSphere: MeshBuilder['addOctaSphere'] = (cx, cy, cz, rx, ry, rz, r, g, b, isStone, hVal) => {
    const stoneFlag = isStone ? 1 : 0
    const segs = rx >= 0.6 ? 18 : 12
    const rings = rx >= 0.6 ? 10 : 7
    const south = pushVert(cx, cy - ry, cz, 0, -1, 0, r * 0.94, g * 0.94, b * 0.94, hVal, 0, stoneFlag)
    const ringBase = pos.length / 3
    for (let ri = 1; ri <= rings; ri++) {
      const phi = (ri / (rings + 1)) * Math.PI
      const sp = Math.sin(phi)
      const cp = -Math.cos(phi)
      const sh = isStone ? 0.95 : 0.95 + 0.12 * (0.5 + 0.5 * cp)
      for (let s = 0; s < segs; s++) {
        const theta = (s / segs) * Math.PI * 2
        const dx = Math.cos(theta) * sp
        const dz = Math.sin(theta) * sp
        const nLen = Math.hypot(dx / rx, cp / ry, dz / rz) || 1
        pushVert(
          cx + dx * rx, cy + cp * ry, cz + dz * rz,
          (dx / rx) / nLen, (cp / ry) / nLen, (dz / rz) / nLen,
          r * sh, g * sh, b * sh, hVal, 0, stoneFlag,
        )
      }
    }
    const north = pushVert(cx, cy + ry, cz, 0, 1, 0, r * 1.06, g * 1.06, b * 1.06, hVal, 0, stoneFlag)
    for (let s = 0; s < segs; s++) {
      const sn = (s + 1) % segs
      idx.push(south, ringBase + s, ringBase + sn)
    }
    for (let ri = 0; ri < rings - 1; ri++) {
      const a0 = ringBase + ri * segs
      const b0 = a0 + segs
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs
        idx.push(a0 + s, b0 + sn, a0 + sn, a0 + s, b0 + s, b0 + sn)
      }
    }
    const topRing = ringBase + (rings - 1) * segs
    for (let s = 0; s < segs; s++) {
      const sn = (s + 1) % segs
      idx.push(topRing + s, north, topRing + sn)
    }
  }

  // Smooth shared-normal torus ring for travertine collars and luminous halo rings (#751).
  const addTorusRing: MeshBuilder['addTorusRing'] = (
    cx, cy, cz, majorR, minorR, segsIn, tubeSidesIn, tiltX, tiltZ, r, g, b, isStone,
  ) => {
    const segs = Math.max(segsIn, 24)
    const tubeSides = Math.max(tubeSidesIn, 10)
    const stoneFlag = isStone ? 1 : 0
    const cxT = Math.cos(tiltX), sxT = Math.sin(tiltX)
    const czT = Math.cos(tiltZ), szT = Math.sin(tiltZ)
    const rotVec = (lx: number, ly: number, lz: number): [number, number, number] => {
      const y1 = ly * cxT - lz * sxT
      const z1 = ly * sxT + lz * cxT
      return [lx * czT - y1 * szT, lx * szT + y1 * czT, z1]
    }
    const base = pos.length / 3
    for (let i = 0; i < segs; i++) {
      const u = (i / segs) * Math.PI * 2
      const cu = Math.cos(u), su = Math.sin(u)
      for (let j = 0; j < tubeSides; j++) {
        const v = (j / tubeSides) * Math.PI * 2
        const cv = Math.cos(v), sv = Math.sin(v)
        const rad = majorR + minorR * cv
        const [px, py, pz] = rotVec(rad * cu, minorR * sv, rad * su)
        const [nx, ny, nz] = rotVec(cv * cu, sv, cv * su)
        const sh = isStone ? 0.94 : 0.96
        const h = isStone ? 0 : 0.55 + 0.38 * Math.abs(Math.sin((j / tubeSides) * Math.PI))
        pushVert(cx + px, cy + py, cz + pz, nx, ny, nz, r * sh, g * sh, b * sh, h, 0, stoneFlag)
      }
    }
    for (let i = 0; i < segs; i++) {
      const in1 = (i + 1) % segs
      for (let j = 0; j < tubeSides; j++) {
        const jn1 = (j + 1) % tubeSides
        const p00 = base + i * tubeSides + j
        const p10 = base + in1 * tubeSides + j
        const p11 = base + in1 * tubeSides + jn1
        const p01 = base + i * tubeSides + jn1
        idx.push(p00, p11, p10, p00, p01, p11)
      }
    }
  }

  return {
    addTri,
    addPrism,
    addOctaSphere,
    addTorusRing,
    finish(name: string) {
      const g = new THREE.BufferGeometry()
      g.name = name
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3))
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3))
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3))
      g.setAttribute('crystalAttr', new THREE.BufferAttribute(new Float32Array(attr), 4))
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1))
      g.computeBoundingBox()
      g.computeBoundingSphere()
      return g
    },
  }
}

/**
 * Build Glow-Worm Sky geometry in egg-local coordinates (`y = 0` at `egg.localY`), strictly matching
 * the shared `cavern-crystals` vertex layout (`crystalAttr = (amount, phase, isSilk, 1)`).
 *
 * When `rock` is supplied (every live cavern), each silk thread raycasts straight up against the
 * carved vaulted roof so every strand anchors cleanly into the rock ceiling; without `rock`
 * (standalone unit tests), threads anchor to a smooth vaulted dome strictly below `egg.maxHeight`.
 * Every thread hangs strictly above both the drive-clearance envelope and the tide waterline, with
 * smooth shared outward normals on luminous elongated teardrop beads, secondary silk dew-pearls,
 * and glowing silk filaments that taper from bright core into the dark roof (1 draw, <= 2,500 tris).
 */
function buildGlowWormSkyGeometry(
  egg: GrottoEasterEggPlacement,
  rock?: CavernVolume['rock'] | null,
): THREE.BufferGeometry {
  const pos: number[] = []
  const nor: number[] = []
  const col: number[] = []
  const attr: number[] = []
  const idx: number[] = []

  const cosY = Math.cos(egg.yaw)
  const sinY = Math.sin(egg.yaw)

  // Pre-filter ceiling triangles within the constellation canopy footprint once so 70+ vertical
  // raycasts complete in < 0.5 ms instead of scanning the entire cavern mesh per thread.
  const roofTris: number[] = []
  if (rock) {
    const P = rock.positions
    const I = rock.indices
    const minX = egg.localX - 11.5
    const maxX = egg.localX + 11.5
    const minZ = egg.localZ - 11.5
    const maxZ = egg.localZ + 11.5
    const minY = egg.localY + 0.5
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3
      const ax = P[a], ay = P[a + 1], az = P[a + 2]
      const bx = P[b], by = P[b + 1], bz = P[b + 2]
      const cx = P[c], cy = P[c + 1], cz = P[c + 2]
      if (Math.max(ay, by, cy) <= minY) continue
      if (Math.max(ax, bx, cx) < minX || Math.min(ax, bx, cx) > maxX) continue
      if (Math.max(az, bz, cz) < minZ || Math.min(az, bz, cz) > maxZ) continue
      roofTris.push(ax, ay, az, bx, by, bz, cx, cy, cz)
    }
  }

  const roofAboveCavern = (wx: number, wy: number, wz: number): number | null => {
    let best = Infinity
    for (let i = 0; i < roofTris.length; i += 9) {
      const ax = roofTris[i], ay = roofTris[i + 1], az = roofTris[i + 2]
      const bx = roofTris[i + 3], by = roofTris[i + 4], bz = roofTris[i + 5]
      const cx = roofTris[i + 6], cy = roofTris[i + 7], cz = roofTris[i + 8]
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
      if (Math.abs(d) < 1e-9) continue
      const l1 = ((bz - cz) * (wx - cx) + (cx - bx) * (wz - cz)) / d
      if (l1 < 0) continue
      const l2 = ((cz - az) * (wx - cx) + (ax - cx) * (wz - cz)) / d
      if (l2 < 0 || l1 + l2 > 1) continue
      const h = l1 * ay + l2 * by + (1 - l1 - l2) * cy
      if (h > wy && h < best) best = h
    }
    return best < Infinity ? best : null
  }

  const pushVert = (
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    r: number, g: number, b: number,
    amount: number, phase: number, isSilk: number,
  ): number => {
    const id = pos.length / 3
    pos.push(x, y, z)
    nor.push(nx, ny, nz)
    col.push(r, g, b)
    attr.push(amount, phase, isSilk, 1)
    return id
  }

  // Smooth shared-normal elongated teardrop bead. Low diffuse albedo eliminates chalky ambient
  // reflection while a steep incandescent core-to-rim `crystalAttr.x` gradient produces white-hot
  // bioluminescent star cores ringed by rich colored glow on Phone Medium L2 (no bloom) and crisp
  // soft bloom halos on Desktop L4. Hero beads use 2 latitude rings (32 tris); scatter stars use
  // 1 equator ring (16 tris), both with 8 azimuthal segments for clean circular silhouettes.
  const addBead = (
    cx: number, cy: number, cz: number, radius: number, amount: number, phase: number, isHero: boolean,
  ) => {
    const segs = 8
    const stretchY = 1.42
    const ry = radius * stretchY
    const coreGlow = amount * 3.6
    const rimGlow = amount * 0.68
    const dr = 0.04, dg = 0.05, db = 0.05
    const south = pushVert(cx, cy - ry, cz, 0, -1, 0, dr, dg, db, coreGlow, phase, 0)
    const ringBase = pos.length / 3
    if (isHero) {
      const ringSpecs: readonly [number, number, number][] = [
        [Math.PI * 0.34, 1.0, coreGlow],
        [Math.PI * 0.68, 0.80, rimGlow],
      ]
      for (let r = 0; r < ringSpecs.length; r++) {
        const [phi, radialScale, ringGlow] = ringSpecs[r]
        const sp = Math.sin(phi) * radialScale
        const cp = -Math.cos(phi)
        for (let s = 0; s < segs; s++) {
          const theta = (s / segs) * Math.PI * 2
          const ux = Math.cos(theta), uz = Math.sin(theta)
          const nLen = Math.hypot(ux * sp * stretchY, cp, uz * sp * stretchY)
          pushVert(
            cx + ux * sp * radius, cy + cp * ry, cz + uz * sp * radius,
            (ux * sp * stretchY) / nLen, cp / nLen, (uz * sp * stretchY) / nLen,
            dr, dg, db, ringGlow, phase, 0,
          )
        }
      }
      const north = pushVert(cx, cy + ry, cz, 0, 1, 0, dr, dg, db, rimGlow * 0.72, phase, 0)
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs
        idx.push(south, ringBase + s, ringBase + sn)
      }
      const a0 = ringBase
      const b0 = ringBase + segs
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs
        idx.push(a0 + s, b0 + sn, a0 + sn, a0 + s, b0 + s, b0 + sn)
      }
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs
        idx.push(b0 + s, north, b0 + sn)
      }
      return
    }
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * Math.PI * 2
      const ux = Math.cos(theta), uz = Math.sin(theta)
      pushVert(cx + ux * radius, cy - ry * 0.12, cz + uz * radius, ux, 0, uz, dr, dg, db, coreGlow * 0.78, phase, 0)
    }
    const north = pushVert(cx, cy + ry, cz, 0, 1, 0, dr, dg, db, rimGlow * 0.72, phase, 0)
    for (let s = 0; s < segs; s++) {
      const sn = (s + 1) % segs
      idx.push(south, ringBase + s, ringBase + sn)
      idx.push(ringBase + s, north, ringBase + sn)
    }
  }

  // Tiny smooth secondary mucus dew-pearl along constellation silk snares (1 ring x 6 segs = 12 tris).
  const addDewPearl = (cx: number, cy: number, cz: number, radius: number, amount: number, phase: number) => {
    const segs = 6
    const ry = radius * 1.3
    const glow = amount * 2.2
    const dr = 0.04, dg = 0.05, db = 0.05
    const south = pushVert(cx, cy - ry, cz, 0, -1, 0, dr, dg, db, glow, phase, 0)
    const ringBase = pos.length / 3
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * Math.PI * 2
      const nx = Math.cos(theta), nz = Math.sin(theta)
      pushVert(cx + nx * radius, cy, cz + nz * radius, nx, 0, nz, dr, dg, db, glow * 0.72, phase, 0)
    }
    const north = pushVert(cx, cy + ry, cz, 0, 1, 0, dr, dg, db, glow * 0.45, phase, 0)
    for (let s = 0; s < segs; s++) {
      const sn = (s + 1) % segs
      idx.push(south, ringBase + s, ringBase + sn)
      idx.push(ringBase + s, north, ringBase + sn)
    }
  }

  // Slender 3-sided gossamer silk filament (6 outward CCW tris) that catches a delicate turquoise
  // glint near the droplet and fades invisibly into the dark vaulted rock roof above.
  const addSilkFilament = (
    sx: number, topY: number, botY: number, sz: number, radius: number, bright: number, phase: number,
  ) => {
    const sr = 0.06, sg = 0.08, sb = 0.08
    const topGlow = 0.015
    const botGlow = 0.16 * bright
    const base = pos.length / 3
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2
      const nx = Math.cos(a), nz = Math.sin(a)
      pushVert(sx + nx * radius, botY, sz + nz * radius, nx, 0, nz, sr, sg, sb, botGlow, phase, 1)
      pushVert(sx + nx * radius, topY, sz + nz * radius, nx, 0, nz, sr, sg, sb, topGlow, phase, 1)
    }
    for (let k = 0; k < 3; k++) {
      const kn = (k + 1) % 3
      const b0 = base + k * 2, t0 = b0 + 1
      const b1 = base + kn * 2, t1 = b1 + 1
      idx.push(b0, t0, b1, t0, t1, b1)
    }
  }

  const rand = rng(egg.seed ^ 0x9105)
  const driveFloorClear = Math.max(3.6, CLEAR_LANE_TOP + 0.45)
  // Coastal tide-grottos (crown above sea level y = 0) keep every silk strand strictly in the dry
  // air dome above the waterline (1.2 m), rejecting low submerged wall hits; deep submarine caves
  // (entire chamber below sea level) hang cleanly above the floor drive-clearance envelope.
  const waterlineClear = egg.localY + egg.maxHeight > 0.5 ? 1.2 : -Infinity

  const hang = (sx: number, sz: number, bright: number, isHero: boolean) => {
    let roofCavernY: number | null
    if (rock) {
      // Transform egg-local (sx, 0.5, sz) to cavern-local matching createGrottoEasterEggMesh's yaw rotation.
      const cx = egg.localX + cosY * sx + sinY * sz
      const cz = egg.localZ - sinY * sx + cosY * sz
      roofCavernY = roofAboveCavern(cx, egg.localY + 0.5, cz)
    } else {
      const rSq = sx * sx + sz * sz
      const domeY = egg.maxHeight - 0.04 * rSq
      roofCavernY = domeY > driveFloorClear + 0.35 ? egg.localY + domeY - 0.05 : null
    }
    if (roofCavernY === null) return

    const drop = 0.28 + rand() * 1.15
    const bottomCavernY = Math.max(roofCavernY - drop, egg.localY + driveFloorClear, waterlineClear)
    if (bottomCavernY >= roofCavernY - 0.1) return

    const topLocalY = roofCavernY + (rock ? 0.05 : 0) - egg.localY
    const botLocalY = bottomCavernY - egg.localY
    const phase = rand()
    const beadRadius = (isHero ? 0.032 : 0.022) + rand() * (isHero ? 0.018 : 0.014)

    // Gossamer 3-sided silk filament with a glowing teardrop bead at the tip.
    addSilkFilament(sx, topLocalY, botLocalY, sz, isHero ? 0.0042 : 0.0032, bright, phase)
    addBead(sx, botLocalY, sz, beadRadius, bright, phase, isHero)

    // Hero constellation strands carry tiny upper mucus dew-pearls catching the glow along the snare.
    const span = topLocalY - botLocalY
    if (isHero && span > 0.40) {
      const pearlY = botLocalY + span * (0.30 + rand() * 0.22)
      addDewPearl(sx, pearlY, sz, beadRadius * 0.50, bright * 0.85, (phase + 0.17) % 1)
      if (span > 0.92) {
        const upperY = botLocalY + span * (0.64 + rand() * 0.16)
        addDewPearl(sx, upperY, sz, beadRadius * 0.38, bright * 0.65, (phase + 0.41) % 1)
      }
    }
  }

  // Six constellations: winding chains of bright beads across the vault, plus a faint star scatter.
  // Bounded strictly <= 2,500 triangles total while preserving rich vaulted canopy density.
  for (let k = 0; k < 6; k++) {
    let x = (rand() - 0.5) * 9
    let z = (rand() - 0.5) * 9
    const n = 4 + Math.floor(rand() * 3)
    let dir = rand() * Math.PI * 2
    for (let i = 0; i < n; i++) {
      hang(x, z, 1.0, true)
      dir += (rand() - 0.5) * 1.6
      const step = 0.48 + rand() * 0.52
      x += Math.cos(dir) * step
      z += Math.sin(dir) * step
    }
  }
  for (let i = 0; i < 36; i++) {
    hang((rand() - 0.5) * 11, (rand() - 0.5) * 11, 0.58 + rand() * 0.35, false)
  }

  const g = new THREE.BufferGeometry()
  g.name = `grotto-easter-egg-${egg.motif}`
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
 * Build the procedural sanctum geometry in local coordinates (`y = 0` at the carved chamber floor),
 * strictly matching the `cavern-crystals` vertex attribute schema.
 */
export function buildGrottoEasterEggGeometry(
  egg: GrottoEasterEggPlacement,
  rock?: CavernVolume['rock'] | null,
): THREE.BufferGeometry {
  if (egg.motif === 'glow-worm-sky') {
    return buildGlowWormSkyGeometry(egg, rock)
  }

  const b = createEggBuilder()
  const rand = rng(egg.seed)
  const plinth = egg.plinthHeight
  const head = Math.max(2.0, egg.maxHeight - plinth)
  const sR = 0.13, sG = 0.14, sB = 0.16

  if (egg.motif === 'prismatic-geode') {
    // Cracked hemispherical volcanic basalt geode bowl resting on the sanctum floor.
    b.addPrism(0, -0.35, 0, 0, 1, 0, plinth + 0.35, 2.45, 2.1, 9, sR, sG, sB, true, false, 0.1)
    // Outer fractured basalt rind petals cradling the crystal cathedral crown.
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      b.addPrism(
        ca * 1.55, plinth * 0.78, sa * 1.55,
        ca * 0.55, 0.83, sa * 0.55,
        1.45 + rand() * 0.4, 0.52, 0.22, 5, sR * 1.1, sG * 1.1, sB * 1.15, true, true, a,
      )
    }
    // Inner monumental crystal spire + 2 concentric crowns of 14 prismatic hexagonal spires.
    b.addPrism(0, plinth - 0.15, 0, 0.04, 0.999, -0.03, Math.min(head, 3.85), 0.34, 0.22, 6, 1.1, 1.05, 1.12, false, true, 0.3)
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.2
      const tilt = 0.26 + rand() * 0.14
      const dx = Math.cos(a) * Math.sin(tilt), dy = Math.cos(tilt), dz = Math.sin(a) * Math.sin(tilt)
      const len = Math.min(head * 0.86, 2.4 + rand() * 0.85)
      b.addPrism(Math.cos(a) * 0.45, plinth - 0.1, Math.sin(a) * 0.45, dx, dy, dz, len, 0.22, 0.14, 6, 1.05, 0.96, 1.08, false, true, a)
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.55
      const tilt = 0.54 + rand() * 0.18
      const dx = Math.cos(a) * Math.sin(tilt), dy = Math.cos(tilt), dz = Math.sin(a) * Math.sin(tilt)
      const len = Math.min(head * 0.62, 1.45 + rand() * 0.65)
      b.addPrism(Math.cos(a) * 0.92, plinth - 0.08, Math.sin(a) * 0.92, dx, dy, dz, len, 0.16, 0.10, 6, 0.92, 1.08, 1.05, false, true, a)
    }
  } else if (egg.motif === 'pearl-basin') {
    // Three terraced limestone/travertine tide-basin rings stepping smoothly out of the pool.
    const tR = 0.22, tG = 0.21, tB = 0.19
    b.addPrism(0, -0.35, 0, 0, 1, 0, plinth * 0.42 + 0.35, 3.05, 2.75, 10, tR * 0.82, tG * 0.82, tB * 0.82, true, false, 0)
    b.addPrism(0, plinth * 0.38, 0, 0, 1, 0, plinth * 0.36, 2.35, 2.08, 10, tR * 0.94, tG * 0.94, tB * 0.94, true, false, 0.3)
    b.addPrism(0, plinth * 0.70, 0, 0, 1, 0, plinth * 0.30, 1.55, 1.32, 10, tR * 1.08, tG * 1.08, tB * 1.08, true, false, 0.6)
    // Sculpted rim collar framing the central mother-of-pearl bowl.
    b.addTorusRing(0, plinth + 0.1, 0, 1.32, 0.18, 12, 5, 0, 0, tR, tG, tB, true)
    // Hero luminous mother-of-pearl orb resting in the center + glowing inner halo ring.
    const pearlR = Math.min(0.95, head * 0.32)
    b.addOctaSphere(0, plinth + pearlR * 0.88, 0, pearlR, pearlR * 0.96, pearlR, 1.15, 1.15, 1.15, false, 0.94)
    b.addTorusRing(0, plinth + pearlR * 0.9, 0, pearlR + 0.42, 0.08, 14, 5, 0.35, -0.22, 1.0, 1.05, 1.08, false)
    // Seven orbiting luminous tidal pearls nestled along the terraced stone ring.
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.25
      const pr = 0.24 + (i % 2) * 0.07
      const tierR = i % 2 === 0 ? 1.88 : 2.48
      const tierY = i % 2 === 0 ? plinth * 0.74 + pr * 0.8 : plinth * 0.42 + pr * 0.8
      b.addOctaSphere(Math.cos(a) * tierR, tierY, Math.sin(a) * tierR, pr, pr * 0.94, pr, 1.05, 1.08, 1.08, false, 0.88)
    }
  } else {
    // `ancient-cairn`: balanced stacked mariner's basalt cairn + floating 8-point crystal star-compass.
    const slabs = 5
    const stepH = plinth / slabs
    for (let i = 0; i < slabs; i++) {
      const frac = i / slabs
      const rad = 1.95 - frac * 0.95
      const ox = Math.sin(i * 2.1 + egg.seed) * 0.12
      const oz = Math.cos(i * 1.7 + egg.seed) * 0.12
      b.addPrism(
        ox, i * stepH - (i === 0 ? 0.35 : 0.05), oz,
        0, 1, 0,
        stepH + (i === 0 ? 0.35 : 0.08),
        rad, rad * 0.86, 7,
        sR * (0.9 + frac * 0.35), sG * (0.9 + frac * 0.35), sB * (0.95 + frac * 0.35),
        true, false, i * 0.55,
      )
    }
    // 8-point crystalline star-compass beacon hovering cleanly above the capstone.
    const starY = plinth + Math.min(1.65, head * 0.48)
    b.addOctaSphere(0, starY, 0, 0.36, 0.36, 0.36, 1.15, 1.15, 1.12, false, 0.96)
    const cardinalDirs: [number, number, number, number][] = [
      [0, 1, 0, 1.35], [0, -1, 0, 0.95],
      [1, 0, 0, 1.15], [-1, 0, 0, 1.15],
      [0, 0, 1, 1.15], [0, 0, -1, 1.15],
      [0.707, 0.4, 0.58, 0.72], [-0.707, 0.4, -0.58, 0.72],
    ]
    for (let i = 0; i < cardinalDirs.length; i++) {
      const [dx, dy, dz, len] = cardinalDirs[i]
      const clampedLen = Math.min(len, head * 0.46)
      b.addPrism(0, starY, 0, dx, dy, dz, clampedLen, 0.15, 0.07, 4, 1.06, 1.04, 1.0, false, true, i * 0.4)
    }
    b.addTorusRing(0, starY, 0, Math.min(1.25, head * 0.38), 0.09, 14, 5, 1.12, 0.4, 1.0, 1.02, 1.05, false)
    // Three miniature satellite marker cairns in a crescent around the base.
    for (let i = -1; i <= 1; i++) {
      const a = i * 0.75 + Math.PI * 0.5
      const sx = Math.cos(a) * 2.2, sz = Math.sin(a) * 2.2
      b.addPrism(sx, -0.25, sz, 0, 1, 0, plinth * 0.58 + 0.25, 0.46, 0.28, 6, sR * 1.1, sG * 1.1, sB * 1.15, true, false, a)
      b.addOctaSphere(sx, plinth * 0.58 + 0.22, sz, 0.16, 0.26, 0.16, 1.05, 1.05, 1.05, false, 0.9)
    }
  }

  return b.finish(`grotto-easter-egg-${egg.motif}`)
}

const _eggPos = new THREE.Vector3()
const _eggQuat = new THREE.Quaternion()
const _eggScale = new THREE.Vector3(1, 1, 1)
const _eggMat = new THREE.Matrix4()
const _eggUp = new THREE.Vector3(0, 1, 0)
const _eggColor = new THREE.Color()

/**
 * Create a single-instance `THREE.InstancedMesh` sharing the world's existing `cavern-crystals`
 * material (zero new shader pipelines, zero collision traps) positioned at the cavern's tile image.
 */
export function createGrottoEasterEggMesh(
  egg: GrottoEasterEggPlacement,
  material: THREE.MeshStandardNodeMaterial,
  wx: number,
  wz: number,
  visible: boolean,
  rock?: CavernVolume['rock'] | null,
): THREE.InstancedMesh {
  const geo = buildGrottoEasterEggGeometry(egg, rock)
  const mesh = new THREE.InstancedMesh(geo, material, 1)
  mesh.name = `grotto-egg-${egg.motif}`
  mesh.userData.isSeaCave = true
  mesh.userData.easterEggMotif = egg.motif

  _eggPos.set(egg.localX, egg.localY, egg.localZ)
  _eggQuat.setFromAxisAngle(_eggUp, egg.yaw)
  _eggMat.compose(_eggPos, _eggQuat, _eggScale)
  mesh.setMatrixAt(0, _eggMat)
  mesh.instanceMatrix.needsUpdate = true

  _eggColor.setRGB(egg.glowColor[0], egg.glowColor[1], egg.glowColor[2])
  mesh.setColorAt(0, _eggColor)
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true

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
