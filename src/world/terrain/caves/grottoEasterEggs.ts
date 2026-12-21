/**
 * Procedural secret back-chamber Easter eggs for excavated coastal tide-grottos and deep
 * submarine sea caves (#705 Phase 2).
 *
 * 100% procedural, zero bitmaps, zero baked GLBs, zero new shader pipelines, zero collision traps:
 *   - Reuses the exact `cavern-crystals` vertex layout (`position`, `normal`, `color`,
 *     `crystalAttr = (heightAlongSpire, facetVar, isCollar, 0)`) and shared material inside
 *     `Caverns.ts` via a single-instance `THREE.InstancedMesh` so GPU pipeline count stays fixed.
 *   - Four deterministic seed-selected sanctum motifs:
 *       1. `tide-ring`       : half-submerged ancient crystalline tide-ring altar with floating heart-prism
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
  TURN_ROOM_RADIUS,
  besideTurnRoom,
  type CavernPlacement,
  centreline,
  chamberCentreS,
  floorAt,
  hasChamber,
  toWorld,
} from './cavernShape'
import { isCoastalGrotto, isSeaCavern } from './seaCaveLayout'

/** Plan radius (m) of a sanctum's footprint, its plinth and glow fins, with a margin. */
const EGG_FOOTPRINT = 3.4

export type GrottoEggMotif = 'tide-ring' | 'prismatic-geode' | 'pearl-basin' | 'ancient-cairn'

export const GROTTO_EGG_MOTIFS: readonly GrottoEggMotif[] = [
  'tide-ring',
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

const MOTIF_GLOW_HEX: Record<GrottoEggMotif, readonly number[]> = {
  'tide-ring': [0x42f0d8, 0x5ce6ff, 0x4ef0b2],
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
  const es = (eggS - cs) / Math.max(1, c.chamberLong)
  const et = (eggT - ct) / Math.max(1, c.chamberWide)
  const ceilingAboveFloor = c.chamberHeight * Math.sqrt(Math.max(0.25, 1 - Math.min(0.75, es * es + et * et)))
  const safeCeiling = deepPocket
    ? deepPocket.pocketHeight * Math.sqrt(1 - ((offset + EGG_FOOTPRINT) / deepPocket.pocketRadius) ** 2) - 2.2
    : Math.max(4.5, ceilingAboveFloor - 2.2)
  if (safeCeiling < 3.3) return null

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

  const palette = MOTIF_GLOW_HEX[motif]
  const hex = palette[(seed >>> 9) % palette.length]
  const col = new THREE.Color(hex)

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
    glowColor: [col.r, col.g, col.b],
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

  const addPrism: MeshBuilder['addPrism'] = (
    cx, cy, cz, dx, dy, dz, len, rBase, rTop, sides,
    r, g, b, isStone, pointed, twist,
  ) => {
    const { ndx, ndy, ndz, px, py, pz, ux, uy, uz } = basis(dx, dy, dz)
    const shaftLen = pointed ? len * 0.76 : len
    const stoneFlag = isStone ? 1 : 0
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
      const fv = isStone ? 0 : (s % 2) * 0.22 + (s % 3) * 0.06
      const bs = isStone ? 0.82 : 0.62 + fv * 0.25
      const ts = isStone ? 1.0 : 0.98 + fv * 0.22
      const as = isStone ? 1.05 : 1.24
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

  // Faceted geodesic diamond/pearl orb (subdivided octahedron, outward CCW winding).
  const addOctaSphere: MeshBuilder['addOctaSphere'] = (cx, cy, cz, rx, ry, rz, r, g, b, isStone, hVal) => {
    const stoneFlag = isStone ? 1 : 0
    const dirs: [number, number, number][] = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    ]
    const baseFaces: [number, number, number][] = [
      [2, 4, 0], [2, 0, 5], [2, 5, 1], [2, 1, 4],
      [3, 0, 4], [3, 5, 0], [3, 1, 5], [3, 4, 1],
    ]
    const norm = (v: [number, number, number]): [number, number, number] => {
      const l = Math.hypot(v[0], v[1], v[2]) || 1
      return [v[0] / l, v[1] / l, v[2] / l]
    }
    const mid = (a: [number, number, number], b0: [number, number, number]) =>
      norm([(a[0] + b0[0]) * 0.5, (a[1] + b0[1]) * 0.5, (a[2] + b0[2]) * 0.5])

    const emitFace = (a: [number, number, number], b0: [number, number, number], c0: [number, number, number], fi: number) => {
      const fv = isStone ? 0 : (fi % 3) * 0.14
      const sh = isStone ? 0.95 : 0.92 + fv * 0.35
      addTri(
        cx + a[0] * rx, cy + a[1] * ry, cz + a[2] * rz,
        cx + b0[0] * rx, cy + b0[1] * ry, cz + b0[2] * rz,
        cx + c0[0] * rx, cy + c0[1] * ry, cz + c0[2] * rz,
        r * sh, g * sh, b * sh, r * sh, g * sh, b * sh, r * sh, g * sh, b * sh,
        hVal, fv, stoneFlag, hVal, fv, stoneFlag, hVal, fv, stoneFlag,
      )
    }

    let fi = 0
    for (const [ia, ib, ic] of baseFaces) {
      const a = dirs[ia], b0 = dirs[ib], c0 = dirs[ic]
      const ab = mid(a, b0), bc = mid(b0, c0), ca = mid(c0, a)
      emitFace(a, ab, ca, fi++)
      emitFace(ab, b0, bc, fi++)
      emitFace(ca, bc, c0, fi++)
      emitFace(ab, bc, ca, fi++)
    }
  }

  const addTorusRing: MeshBuilder['addTorusRing'] = (
    cx, cy, cz, majorR, minorR, segs, tubeSides, tiltX, tiltZ, r, g, b, isStone,
  ) => {
    const stoneFlag = isStone ? 1 : 0
    const cxT = Math.cos(tiltX), sxT = Math.sin(tiltX)
    const czT = Math.cos(tiltZ), szT = Math.sin(tiltZ)
    const rot = (lx: number, ly: number, lz: number): [number, number, number] => {
      // Rotate around X then Z.
      const y1 = ly * cxT - lz * sxT
      const z1 = ly * sxT + lz * cxT
      const x2 = lx * czT - y1 * szT
      const y2 = lx * szT + y1 * czT
      return [cx + x2, cy + y2, cz + z1]
    }
    const ringPt = (i: number, j: number): [number, number, number] => {
      const u = (i / segs) * Math.PI * 2
      const v = (j / tubeSides) * Math.PI * 2
      const cu = Math.cos(u), su = Math.sin(u)
      const cv = Math.cos(v), sv = Math.sin(v)
      const rad = majorR + minorR * cv
      return rot(rad * cu, minorR * sv, rad * su)
    }
    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < tubeSides; j++) {
        const p00 = ringPt(i, j)
        const p10 = ringPt(i + 1, j)
        const p11 = ringPt(i + 1, j + 1)
        const p01 = ringPt(i, j + 1)
        const fv = isStone ? 0 : ((i + j) % 2) * 0.24
        const sh = isStone ? 0.92 : 0.88 + fv * 0.35
        const h = isStone ? 0 : 0.55 + 0.38 * Math.abs(Math.sin((j / tubeSides) * Math.PI))
        addTri(
          p00[0], p00[1], p00[2], p11[0], p11[1], p11[2], p10[0], p10[1], p10[2],
          r * sh, g * sh, b * sh, r * sh, g * sh, b * sh, r * sh, g * sh, b * sh,
          h, fv, stoneFlag, h, fv, stoneFlag, h, fv, stoneFlag,
        )
        addTri(
          p00[0], p00[1], p00[2], p01[0], p01[1], p01[2], p11[0], p11[1], p11[2],
          r * sh, g * sh, b * sh, r * sh, g * sh, b * sh, r * sh, g * sh, b * sh,
          h, fv, stoneFlag, h, fv, stoneFlag, h, fv, stoneFlag,
        )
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
 * Build the procedural sanctum geometry in local coordinates (`y = 0` at the carved chamber floor),
 * strictly matching the `cavern-crystals` vertex attribute schema.
 */
export function buildGrottoEasterEggGeometry(egg: GrottoEasterEggPlacement): THREE.BufferGeometry {
  const b = createEggBuilder()
  const rand = rng(egg.seed)
  const plinth = egg.plinthHeight
  const head = Math.max(2.0, egg.maxHeight - plinth)
  const sR = 0.13, sG = 0.14, sB = 0.16

  if (egg.motif === 'tide-ring') {
    // Stepped octagonal basalt altar plinth rising cleanly through the grotto waterline.
    b.addPrism(0, -0.35, 0, 0, 1, 0, plinth * 0.55 + 0.35, 2.5, 2.05, 8, sR, sG, sB, true, false, 0.2)
    b.addPrism(0, plinth * 0.52, 0, 0, 1, 0, plinth * 0.48, 1.95, 1.55, 8, sR * 1.15, sG * 1.15, sB * 1.18, true, false, 0.6)
    // Four tilted rune-carved basalt obelisk fins framing the dais.
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.35
      const ca = Math.cos(a), sa = Math.sin(a)
      b.addPrism(
        ca * 1.55, plinth * 0.72, sa * 1.55,
        ca * 0.22, 0.97, sa * 0.22,
        Math.min(head * 0.68, 2.3), 0.28, 0.10, 5, sR * 1.25, sG * 1.25, sB * 1.3, true, true, a,
      )
    }
    // Tilted glowing crystalline celestial tide-ring + suspended faceted heart diamond.
    const ringR = Math.min(1.65, head * 0.44)
    const ringY = plinth + ringR + 0.25
    b.addTorusRing(0, ringY, 0, ringR, 0.19, 14, 6, 1.28, 0.22, 1.0, 1.0, 1.0, false)
    b.addOctaSphere(0, ringY, 0, 0.44, 0.72, 0.44, 1.12, 1.12, 1.12, false, 0.96)
    // Flanking miniature crystal candles around the dais lip.
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.1
      b.addPrism(
        Math.cos(a) * 1.2, plinth - 0.05, Math.sin(a) * 1.2,
        Math.cos(a) * 0.18, 0.98, Math.sin(a) * 0.18,
        0.55 + rand() * 0.45, 0.10, 0.06, 6, 0.95, 1.0, 1.05, false, true, a,
      )
    }
  } else if (egg.motif === 'prismatic-geode') {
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
): THREE.InstancedMesh {
  const geo = buildGrottoEasterEggGeometry(egg)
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
