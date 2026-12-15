/**
 * Cave finds: a few deliberate mineral formations per cave, in three families generated in code
 * (#724, replacing the even scatter of one shard fan from #662).
 *
 * The owner, 15 December 2026, in an Alpine volcano chamber: "you should have vastly fewer
 * crystals and they should be significantly more varied. Some should be more flat crystalline
 * structures, like the inside of a geode. Others should just look perhaps like slabs in the wall
 * made of quartz."
 *
 * Families, each with its own form, size and colour within the world's mineral palette:
 *  - cluster: seven to thirteen hexagonal quartz prisms packed with pyramidal terminations, of varied length,
 *    girth and lean, rising from a smooth weathered stone mound (art guide: crystal planes may be
 *    sharp, their bedrock stays smooth);
 *  - geode: a split nodule proud of the wall, a smooth banded rind round a concave cup lined with
 *    fine crystal points (druzy), deepest in colour at its heart;
 *  - slab: a thin tabular plate of milky quartz set flush into the wall, bevelled, with fine veins
 *    running out from it across the rock.
 *
 * Placement: FINDS_PER_CAVE per kind of cave (two to five), each a different family where it can be,
 * set on interior rock where a driver will see it (geodes and slabs at headlight height on walls,
 * clusters high on walls or hanging from the roof), at least FIND_SPACING apart, and never in a
 * clear lane or turning room (every drawn vertex is checked, as #705's rule asks).
 *
 * Light: the crystals are lit by the scene (sharp, low-roughness faces that catch a vehicle's lamps)
 * and hold a soft inner light of their own that is strongest deep in the stone and at grazing
 * angles, breathes slowly on its own seeded rhythm, and fades with distance. It is far below the
 * scene light, so a find reads as a find and never lights a chamber.
 *
 * Levels of detail are discrete, chosen by graphics level: LOD0 is the full form on desktop profiles;
 * LOD1 keeps each find's silhouette (the three largest prisms, the geode's cup without its points,
 * the slab without its veins) on the mobile profile. One material, one pipeline, one draw a cave.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraPosition, float, max, mix, normalView, positionViewDirection, positionWorld, pow, sin,
  smoothstep, time, vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { applyCurve } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../generate'
import { rng } from '../noise'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, type CavernPlacement, clearLaneDistance, floorAt, hasChamber, isBurrow, toLocal,
} from './cavernShape'
import { isSeaCavern } from './seaCaveLayout'
import type { CavernVolume } from './cavernVolume'

export type FindFamily = 'cluster' | 'geode' | 'slab'

/** How many finds a cave of each kind holds (#724: "vastly fewer", a few deliberate finds). */
export const FINDS_PER_CAVE = {
  grandCathedral: 5,
  chamber: 3,
  perBranchPocket: 1,
  maxChamber: 5,
  burrow: 2,
  tunnel: 2,
  sea: 3,
} as const
/**
 * The families a cave is given. Clusters only for now: the geode and the quartz slab are being
 * reworked to the art guide's standard for natural minerals before they are placed (#724).
 */
export const FIND_FAMILIES_PLACED: readonly FindFamily[] = ['cluster']

/** Least distance (m) between two finds in one cave. */
export const FIND_SPACING = 7

interface RGB { r: number; g: number; b: number }
const hex = (h: number): RGB => { const c = new THREE.Color(h); return { r: c.r, g: c.g, b: c.b } }

/** Planet mineral palettes keyed by `terrain.look` (the #662 palettes, kept). */
const PALETTES: Record<number, readonly RGB[]> = {
  0: [hex(0xf2a74b), hex(0xe86b7a), hex(0xa86de0), hex(0xffd27a)],
  1: [hex(0xf0b854), hex(0xb47ce8), hex(0x52c4cc), hex(0xfae09e)],
  2: [hex(0x8fd8ff), hex(0x56d89e), hex(0xa68cf5), hex(0xd8f0ff)],
  3: [hex(0x3cd9a8), hex(0x46c8e8), hex(0xf5b858), hex(0x66e088)],
  4: [hex(0x58b8ff), hex(0x6ef0e8), hex(0x9e94ff), hex(0xdaf4ff)],
  5: [hex(0xa368f2), hex(0x6d8ef7), hex(0xd49eff), hex(0x5ec7e6)],
  6: [hex(0xed8b4a), hex(0x4bc2b4), hex(0xe37698), hex(0xf5c869)],
  7: [hex(0xd6e0f0), hex(0xa8bad8), hex(0xedf4ff), hex(0x90a0c8)],
  8: [hex(0x52e082), hex(0xb4e856), hex(0xb672f0), hex(0xe8b84a)],
  9: [hex(0xe06868), hex(0xb8d8f0), hex(0xf0b875), hex(0xc98be6)],
}
const SEA_PALETTE: readonly RGB[] = [hex(0x3ce8d0), hex(0xf27488), hex(0x4aa8ff), hex(0x4be89c), hex(0xf7c968)]

/** One planned find: where it stands, which way it faces, its family, size and colours. */
export interface CaveFind {
  family: FindFamily
  /** Cavern-local position on the rock (relative to centreX, 0, centreZ). */
  x: number; y: number; z: number
  /** Unit normal of the rock it stands on, into the cave. */
  nx: number; ny: number; nz: number
  /** Overall size (m): a cluster's longest prism, a geode's radius, a slab's length. */
  size: number
  /** Twist about the normal (rad). */
  twist: number
  colour: RGB
  accent: RGB
  seed: number
}

/** Mesh data for one level of detail of a cave's finds, in cavern-local coordinates. */
export interface FindGeometryData {
  positions: Float32Array
  normals: Float32Array
  colors: Float32Array
  /** (crystal 0..1, inner depth 0..1, sparkle 0..1, rhythm phase 0..1) per vertex. */
  attrs: Float32Array
  indices: Uint32Array
  triangles: number
}

class Builder {
  pos: number[] = []; nor: number[] = []; col: number[] = []; att: number[] = []; idx: number[] = []
  vertex(p: THREE.Vector3, n: THREE.Vector3, c: RGB, a: readonly [number, number, number, number]): number {
    this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z); this.col.push(c.r, c.g, c.b); this.att.push(...a)
    return this.pos.length / 3 - 1
  }
  /** A flat facet (crystal plane): its own three vertices with the face normal. */
  facet(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, col: RGB, attA: readonly [number, number, number, number], attB = attA, attC = attA): void {
    const n = _n.subVectors(b, a).cross(_m.subVectors(c, a))
    if (n.lengthSq() < 1e-12) return
    n.normalize()
    const i = this.vertex(a, n, col, attA), j = this.vertex(b, n, col, attB), k = this.vertex(c, n, col, attC)
    this.idx.push(i, j, k)
  }
  data(): FindGeometryData {
    return {
      positions: new Float32Array(this.pos), normals: new Float32Array(this.nor), colors: new Float32Array(this.col),
      attrs: new Float32Array(this.att), indices: new Uint32Array(this.idx), triangles: this.idx.length / 3,
    }
  }
}
const _n = new THREE.Vector3(), _m = new THREE.Vector3()

const lerpRGB = (a: RGB, b: RGB, t: number): RGB => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t })
const scaleRGB = (a: RGB, k: number): RGB => ({ r: a.r * k, g: a.g * k, b: a.b * k })
const WHITE: RGB = { r: 0.96, g: 0.97, b: 1 }
const STONE: RGB = { r: 0.2, g: 0.185, b: 0.175 }

/** Frame for a find: origin on the rock, `up` along the rock normal, `u`, `v` across it. */
interface Frame { o: THREE.Vector3; up: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3 }
function frameOf(f: CaveFind): Frame {
  const up = new THREE.Vector3(f.nx, f.ny, f.nz).normalize()
  const ref = Math.abs(up.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const u = new THREE.Vector3().crossVectors(ref, up).normalize()
  const v = new THREE.Vector3().crossVectors(up, u)
  const c = Math.cos(f.twist), s = Math.sin(f.twist)
  const u2 = u.clone().multiplyScalar(c).addScaledVector(v, s), v2 = v.clone().multiplyScalar(c).addScaledVector(u, -s)
  return { o: new THREE.Vector3(f.x, f.y, f.z), up, u: u2, v: v2 }
}
/** A point in the frame: `a` across u, `b` along up, `c` across v. */
const at = (fr: Frame, a: number, b: number, c: number): THREE.Vector3 =>
  fr.o.clone().addScaledVector(fr.u, a).addScaledVector(fr.up, b).addScaledVector(fr.v, c)
const dirIn = (fr: Frame, a: number, b: number, c: number): THREE.Vector3 =>
  new THREE.Vector3().addScaledVector(fr.u, a).addScaledVector(fr.up, b).addScaledVector(fr.v, c).normalize()

/** A smooth lathe band round `up` (stone: welded vertex normals, never facets). */
function lathe(bd: Builder, fr: Frame, profile: readonly [number, number][], seg: number, colourAt: (k: number) => RGB, attAt: (k: number) => readonly [number, number, number, number], inward = false): void {
  const rows: number[][] = []
  for (let k = 0; k < profile.length; k++) {
    const [r, h] = profile[k]
    // Profile tangent, for the smooth normal.
    const p0 = profile[Math.max(0, k - 1)], p1 = profile[Math.min(profile.length - 1, k + 1)]
    const tr = p1[0] - p0[0], th = p1[1] - p0[1]
    const row: number[] = []
    for (let s = 0; s < seg; s++) {
      const a = (s / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a)
      const p = at(fr, ca * r, h, sa * r)
      // Normal of the surface of revolution: rotate the profile tangent's perpendicular round the axis.
      let nr = th, nh = -tr
      if (inward) { nr = -nr; nh = -nh }
      const n = dirIn(fr, ca * nr, nh, sa * nr)
      row.push(bd.vertex(p, n, colourAt(k), attAt(k)))
    }
    rows.push(row)
  }
  for (let k = 0; k + 1 < rows.length; k++) {
    for (let s = 0; s < seg; s++) {
      const a = rows[k][s], b = rows[k][(s + 1) % seg], c = rows[k + 1][s], d = rows[k + 1][(s + 1) % seg]
      if (inward) bd.idx.push(a, c, b, b, c, d)
      else bd.idx.push(a, b, c, b, d, c)
    }
  }
}

/** A hexagonal quartz prism with a pyramidal termination, from `base` along `axis`. */
function prism(bd: Builder, base: THREE.Vector3, axis: THREE.Vector3, len: number, radius: number, sides: number, col: RGB, phase: number, spin: number): void {
  const ref = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const a = new THREE.Vector3().crossVectors(ref, axis).normalize()
  const b = new THREE.Vector3().crossVectors(axis, a)
  const shaftLen = len - radius * 1.5
  const ring = (h: number, r: number): THREE.Vector3[] => Array.from({ length: sides }, (_, i) => {
    const ang = spin + (i / sides) * Math.PI * 2
    return base.clone().addScaledVector(axis, h).addScaledVector(a, Math.cos(ang) * r).addScaledVector(b, Math.sin(ang) * r)
  })
  const foot = ring(0, radius), top = ring(shaftLen, radius)
  const apex = base.clone().addScaledVector(axis, len)
  // Milky at the foot, clearer and deeper in colour toward the tip.
  const footCol = lerpRGB(col, WHITE, 0.45), tipCol = col
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides
    const sparkle = ((i * 7 + 3) % 5) / 4
    bd.facet(foot[i], foot[j], top[j], footCol, [1, 0.15, sparkle, phase], [1, 0.15, sparkle, phase], [1, 0.75, sparkle, phase])
    bd.facet(foot[i], top[j], top[i], footCol, [1, 0.15, sparkle, phase], [1, 0.75, sparkle, phase], [1, 0.75, sparkle, phase])
    bd.facet(top[i], top[j], apex, tipCol, [1, 0.75, sparkle, phase], [1, 0.75, sparkle, phase], [1, 1, sparkle, phase])
  }
}

function buildCluster(bd: Builder, f: CaveFind, lod: 0 | 1): void {
  const fr = frameOf(f)
  const rand = rng(f.seed)
  const s = f.size
  // Smooth weathered stone mound the prisms rise from, set a little into the rock.
  const moundR = 0.36 * s
  const seg = lod === 0 ? 12 : 7
  lathe(bd, fr, [[moundR * 1.25, -0.06], [moundR, 0.06 * s], [moundR * 0.6, 0.13 * s], [0, 0.16 * s]], seg,
    k => scaleRGB(STONE, 1 + k * 0.08), () => [0, 0, 0, 0])
  // A tight druse: one dominant crystal and a crowd of shorter ones packed round its foot,
  // diverging as they grow (#724 frames: four thin prisms read as a stick figure).
  const count = 7 + Math.floor(rand() * 7)
  const prisms: { len: number; build: () => void }[] = []
  for (let i = 0; i < count; i++) {
    const len = s * (i === 0 ? 0.9 + rand() * 0.3 : 0.28 + rand() * 0.6)
    const radius = len * (0.13 + rand() * 0.07)
    const ang = rand() * Math.PI * 2
    const r0 = i === 0 ? rand() * 0.03 * s : (0.04 + rand() * 0.12) * s
    const lean = i === 0 ? rand() * 0.18 : 0.12 + rand() * 0.45
    const base = at(fr, Math.cos(ang) * r0, 0.08 * s, Math.sin(ang) * r0)
    const axis = dirIn(fr, Math.cos(ang) * Math.sin(lean), Math.cos(lean), Math.sin(ang) * Math.sin(lean))
    const col = lerpRGB(i % 3 === 2 ? f.accent : f.colour, WHITE, rand() * 0.18)
    const phase = rand(), spin = rand() * Math.PI
    prisms.push({ len, build: () => prism(bd, base, axis, len, radius, 6, col, phase, spin) })
  }
  prisms.sort((p, q) => q.len - p.len)
  for (const p of lod === 0 ? prisms : prisms.slice(0, 3)) p.build()
}

function buildGeode(bd: Builder, f: CaveFind, lod: 0 | 1): void {
  const fr = frameOf(f)
  const rand = rng(f.seed)
  const R = f.size
  const seg = lod === 0 ? 18 : 10
  // Banded rind: dark weathered outside, then pale chalcedony bands to the lip.
  const band = lerpRGB(f.colour, WHITE, 0.62)
  const rindCols = [scaleRGB(STONE, 0.9), scaleRGB(STONE, 1.15), lerpRGB(STONE, band, 0.55), band, lerpRGB(band, f.colour, 0.35)]
  lathe(bd, fr, [[1.32 * R, -0.05], [1.22 * R, 0.22 * R], [1.08 * R, 0.42 * R], [0.98 * R, 0.52 * R], [0.86 * R, 0.55 * R]], seg,
    k => rindCols[k], k => [k >= 3 ? 0.35 : 0, 0, 0, 0])
  // The cup: a hollow lined with crystal, pale at the lip and deepest in colour at its heart.
  const rings = lod === 0 ? 5 : 3
  const cup: [number, number][] = []
  for (let k = 0; k <= rings; k++) {
    const t = k / rings
    const ang = t * Math.PI * 0.5
    cup.push([0.86 * R * Math.cos(ang) + 1e-3, 0.55 * R - 0.42 * R * Math.sin(ang)])
  }
  const deep = lerpRGB(f.colour, scaleRGB(f.colour, 0.55), 0.6)
  lathe(bd, fr, cup, seg, k => lerpRGB(lerpRGB(f.colour, WHITE, 0.25), deep, k / rings), k => [1, k / rings, 0.6, 0.37], true)
  if (lod === 1) return
  // Druzy: fine crystal points over the cup, pointing into the hollow toward its centre.
  const centre = at(fr, 0, 0.5 * R, 0)
  for (let k = 1; k < rings; k++) {
    const t = k / rings, ang = t * Math.PI * 0.5
    const r = 0.86 * R * Math.cos(ang), h = 0.55 * R - 0.42 * R * Math.sin(ang)
    const n = Math.max(6, Math.round(seg * (0.5 + t)))
    for (let i = 0; i < n; i++) {
      const a = (i / n + rand() * 0.3 / n) * Math.PI * 2
      const p = at(fr, Math.cos(a) * r, h, Math.sin(a) * r)
      const toward = centre.clone().sub(p).normalize()
      const height = R * (0.07 + rand() * 0.09), w = height * 0.45
      const side = new THREE.Vector3().crossVectors(toward, fr.up).normalize()
      if (side.lengthSq() < 0.5) side.copy(fr.u)
      const side2 = new THREE.Vector3().crossVectors(toward, side).normalize()
      const tip = p.clone().addScaledVector(toward, height)
      const c0 = p.clone().addScaledVector(side, w), c1 = p.clone().addScaledVector(side, -w * 0.5).addScaledVector(side2, w * 0.87)
      const c2 = p.clone().addScaledVector(side, -w * 0.5).addScaledVector(side2, -w * 0.87)
      const col = lerpRGB(f.colour, deep, t * 0.8 + rand() * 0.2)
      const ph = rand()
      bd.facet(c0, c1, tip, col, [1, t, 1, ph]); bd.facet(c1, c2, tip, col, [1, t, 1, ph]); bd.facet(c2, c0, tip, col, [1, t, 1, ph])
    }
  }
}

function buildSlab(bd: Builder, f: CaveFind, lod: 0 | 1): void {
  const fr = frameOf(f)
  const rand = rng(f.seed)
  const L = f.size, W = L * (0.32 + rand() * 0.25), T = 0.07 + rand() * 0.07
  // An irregular convex plate: a stretched polygon with uneven corners.
  const n = 6 + Math.floor(rand() * 3)
  const outline: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (rand() - 0.5) * 0.35
    const k = 0.82 + rand() * 0.18
    outline.push([Math.cos(a) * L * 0.5 * k, Math.sin(a) * W * 0.5 * k])
  }
  // Milky at its heart, its mineral colour toward the edges, as quartz is.
  const quartz = lerpRGB(f.colour, WHITE, 0.45)
  const core = lerpRGB(f.colour, WHITE, 0.85)
  const ph = rand()
  const face = (k: number) => at(fr, outline[k][0] * 0.93, T, outline[k][1] * 0.93)
  const rim = (k: number) => at(fr, outline[k][0], T - 0.025, outline[k][1])
  const foot = (k: number) => at(fr, outline[k][0] * 1.02, -0.06, outline[k][1] * 1.02)
  // The top is a low faceted crown, not one plane: an inner ring raised and each vertex a little
  // uneven, so each facet catches a lamp at its own angle; milky at the heart, coloured at the rim
  // (#724 frames: a single plane read as a flat plate).
  const edge = lerpRGB(f.colour, WHITE, 0.2)
  const innerK = 0.55
  const lift = (k: number) => T + 0.02 + 0.025 * (0.5 + 0.5 * Math.sin(k * 2.3 + ph * 6.28))
  const inner = outline.map((o, k) => at(fr, o[0] * innerK, lift(k), o[1] * innerK))
  const mid = at(fr, (rand() - 0.5) * L * 0.08, T + 0.06, (rand() - 0.5) * W * 0.08)
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, ca: RGB, cb: RGB, cc: RGB, ia: number, ib: number, ic: number, sp: number) => {
    const nn = _n.subVectors(b, a).cross(_m.subVectors(c, a))
    if (nn.lengthSq() < 1e-12) return
    nn.normalize()
    bd.idx.push(bd.vertex(a, nn, ca, [1, ia, sp, ph]), bd.vertex(b, nn, cb, [1, ib, sp, ph]), bd.vertex(c, nn, cc, [1, ic, sp, ph]))
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const sp = ((i * 5 + 1) % 4) / 3
    tri(mid, inner[j], inner[i], core, core, core, 0.95, 0.75, 0.75, sp)
    tri(inner[i], inner[j], face(j), core, core, quartz, 0.75, 0.75, 0.35, sp)
    tri(inner[i], face(j), face(i), core, quartz, quartz, 0.75, 0.35, 0.35, sp)
    tri(face(i), face(j), rim(j), quartz, quartz, edge, 0.35, 0.35, 0.2, 0.8)
    tri(face(i), rim(j), rim(i), quartz, edge, edge, 0.35, 0.2, 0.2, 0.8)
    bd.facet(rim(i), rim(j), foot(j), lerpRGB(edge, STONE, 0.4), [0.6, 0.1, 0.3, ph])
    bd.facet(rim(i), foot(j), foot(i), lerpRGB(edge, STONE, 0.4), [0.6, 0.1, 0.3, ph])
  }
  if (lod === 1) return
  // Veins: thin quartz threads running out from the plate across the rock, tapering away.
  // Short, so they lie on the rock: they follow the plane at the slab's middle, and a long one stood
  // off a curving wall (#724 frames).
  const veins = 1 + Math.floor(rand() * 2)
  for (let v = 0; v < veins; v++) {
    const a = rand() * Math.PI * 2
    let x = Math.cos(a) * L * 0.4, z = Math.sin(a) * W * 0.4
    let dir = a
    const len = L * (0.25 + rand() * 0.25), steps = 4
    let w = 0.05 + rand() * 0.03
    for (let s = 0; s < steps; s++) {
      dir += (rand() - 0.5) * 0.5
      const nx = x + Math.cos(dir) * len / steps, nz = z + Math.sin(dir) * len / steps
      const w2 = w * 0.78
      const px = -Math.sin(dir), pz = Math.cos(dir)
      const p0 = at(fr, x + px * w, 0.01, z + pz * w), p1 = at(fr, x - px * w, 0.01, z - pz * w)
      const p2 = at(fr, nx + px * w2, -0.01, nz + pz * w2), p3 = at(fr, nx - px * w2, -0.01, nz - pz * w2)
      bd.facet(p0, p2, p1, quartz, [1, 0.2, 0.7, ph])
      bd.facet(p1, p2, p3, quartz, [1, 0.2, 0.7, ph])
      x = nx; z = nz; w = w2
    }
  }
}

/** Mesh data of a cave's finds at one level of detail. */
export function buildFindGeometry(finds: readonly CaveFind[], lod: 0 | 1): FindGeometryData {
  const bd = new Builder()
  for (const f of finds) {
    if (f.family === 'cluster') buildCluster(bd, f, lod)
    else if (f.family === 'geode') buildGeode(bd, f, lod)
    else buildSlab(bd, f, lod)
  }
  return bd.data()
}

const laneLocal = { s: 0, t: 0 }
/** True where any vertex of a find (cavern-local) stands in a clear lane or turning room, under its top. */
function reachesLane(c: CavernPlacement, g: FindGeometryData): boolean {
  const P = g.positions
  for (let i = 0; i < P.length; i += 3) {
    const wx = P[i] + c.centreX, wy = P[i + 1], wz = P[i + 2] + c.centreZ
    toLocal(c, wx, wz, laneLocal)
    if (clearLaneDistance(c, laneLocal.s, laneLocal.t) >= CLEAR_LANE_HALF) continue
    if (wy - floorAt(c, laneLocal.s) < CLEAR_LANE_TOP) return true
  }
  return false
}

/** How many finds a cave holds (FINDS_PER_CAVE). */
export function findCount(c: CavernPlacement): number {
  if (isSeaCavern(c)) return FINDS_PER_CAVE.sea
  if (c.archetype === 'grand-cathedral') return FINDS_PER_CAVE.grandCathedral
  if (isBurrow(c)) return FINDS_PER_CAVE.burrow
  if (hasChamber(c)) return Math.min(FINDS_PER_CAVE.maxChamber, FINDS_PER_CAVE.chamber + (c.branches?.length ?? 0) * FINDS_PER_CAVE.perBranchPocket)
  return FINDS_PER_CAVE.tunnel
}

/**
 * Plans a cave's finds: a few deliberate formations, each family in turn, on interior rock a driver
 * will see, apart from one another and clear of every lane, turning room and magma pool.
 */
export function planCaveFinds(data: TerrainData, c: CavernPlacement, volume: CavernVolume): CaveFind[] {
  const palette = isSeaCavern(c) ? SEA_PALETTE : (PALETTES[data.settings.look] ?? PALETTES[0])
  const rand = rng((c.seed ^ 0x724f1d5) >>> 0)
  const rock = volume.rock
  const n = rock.skin.length
  const want = findCount(c)
  // The placed families in a seeded order, so a cave holds each in turn.
  const order: FindFamily[] = [...FIND_FAMILIES_PLACED]
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }
  const sMin = c.portal + 6
  const finds: CaveFind[] = []
  const colourStart = c.crystalTheme ?? Math.floor(rand() * palette.length)
  const local = { s: 0, t: 0 }
  for (let k = 0; k < want; k++) {
    const family = order[k % order.length]
    for (let tries = 0; tries < 240; tries++) {
      const v = Math.floor(rand() * n)
      if (rock.skin[v] > 0.04) continue
      const v3 = v * 3
      const x = rock.positions[v3], y = rock.positions[v3 + 1], z = rock.positions[v3 + 2]
      let nx = rock.normals[v3], ny = rock.normals[v3 + 1], nz = rock.normals[v3 + 2]
      const nl = Math.hypot(nx, ny, nz)
      if (nl < 0.5) continue
      nx /= nl; ny /= nl; nz /= nl
      toLocal(c, x + c.centreX, z + c.centreZ, local)
      if (local.s < sMin) continue
      const h = y - floorAt(c, Math.max(0, Math.min(c.length, local.s)))
      // Where each family is seen best: geodes and slabs on walls at headlight height, clusters
      // high on a wall or hanging from the roof.
      if (family === 'geode' && !(Math.abs(ny) < 0.35 && h > 1.1 && h < 3.4)) continue
      if (family === 'slab' && !(Math.abs(ny) < 0.5 && h > 0.9 && h < 4.5)) continue
      if (family === 'cluster' && !((Math.abs(ny) < 0.5 && h > 2.4 && h < 7) || (ny < -0.55 && h > 3.2))) continue
      if (finds.some(f => Math.hypot(f.x - x, f.y - y, f.z - z) < FIND_SPACING)) continue
      if (c.magmaPool && Math.hypot(x + c.centreX - c.magmaPool.x, z + c.centreZ - c.magmaPool.z) < c.magmaPool.radius + 3) continue
      const ci = (colourStart + k) % palette.length
      const size = family === 'cluster' ? 0.9 + rand() * 0.9 : family === 'geode' ? 0.45 + rand() * 0.5 : 0.9 + rand() * 1.1
      const find: CaveFind = {
        family, x, y, z, nx, ny, nz, size, twist: rand() * Math.PI * 2,
        colour: palette[ci], accent: palette[(ci + 1 + Math.floor(rand() * 2)) % palette.length], seed: (c.seed ^ (k * 0x9e3779b1) ^ v) >>> 0,
      }
      // Every drawn vertex, at full detail, out of the lanes and turning rooms.
      if (reachesLane(c, buildFindGeometry([find], 0))) continue
      finds.push(find)
      break
    }
  }
  return finds
}

/**
 * The one material for every cave's finds: sharp low-roughness crystal faces lit by the scene, a
 * smooth matte stone base, and a soft inner light held in the stone (strongest deep inside and at
 * grazing angles, breathing slowly on each find's own rhythm, faded with distance).
 */
export function createCaveFindMaterial(): THREE.MeshStandardNodeMaterial {
  // Double sided: veins, slab bevels and druzy points are thin and seen from both sides, and at a
  // few hundred triangles a cave the cost is nothing.
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.2, metalness: 0, side: THREE.DoubleSide })
  mat.name = 'cave-finds'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.9)
  const col = attribute('color', 'vec3')
  const a = attribute('findAttr', 'vec4')
  const crystal = a.x, inner = a.y, sparkle = a.z, phase = a.w
  const ndotv = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const grazing = pow(max(float(1).sub(ndotv), float(1e-5)), float(3))
  mat.colorNode = skipInNormalsPrePass(col, vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(mix(float(0.86), mix(float(0.16), float(0.05), sparkle), crystal), float(0.8))
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const d = positionWorld.sub(cameraPosition)
    const fade = float(1).sub(smoothstep(60 * 60, 120 * 120, d.dot(d)))
    // Each find breathes on its own slow rhythm (art guide 4: a staggered symphony, never in step).
    const breathe = sin(time.mul(0.35).add(phase.mul(6.2832))).mul(0.25).add(0.75)
    const held = inner.mul(0.05).add(0.012).mul(breathe).add(grazing.mul(0.05))
    return col.mul(held).mul(crystal).mul(fade)
  })(), vec3(0))
  applyCurve(mat)
  return mat
}

function meshOf(g: FindGeometryData, material: THREE.Material, name: string): THREE.Mesh {
  const geo = new THREE.BufferGeometry()
  geo.name = name
  geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(g.colors, 3))
  geo.setAttribute('findAttr', new THREE.BufferAttribute(g.attrs, 4))
  geo.setIndex(new THREE.BufferAttribute(g.indices, 1))
  geo.computeBoundingSphere()
  geo.computeBoundingBox()
  const mesh = new THREE.Mesh(geo, material)
  mesh.name = name
  mesh.castShadow = false
  mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
  mesh.updateMatrix()
  freezeMatrix(mesh)
  return mesh
}

/**
 * A cave's finds in the world, at one discrete level of detail chosen by the quality profile: LOD0
 * on desktop profiles, LOD1 on the mobile profile. The finds are built only with the cave's near
 * detail, so a level by distance from the cave's centre would draw the lighter one to a driver
 * standing beside a find in a large chamber (#724 frames: a geode with no points).
 */
export class CaveFindsObject extends THREE.Group {
  readonly levelMeshes: THREE.Mesh[] = []
  readonly triangles: number
  readonly level: 0 | 1
  constructor(finds: readonly CaveFind[], material: THREE.Material, wx: number, wz: number, visible: boolean) {
    super()
    this.name = 'cave-finds'
    this.level = resolvedQualityProfile() === 'mobile' ? 1 : 0
    const g = buildFindGeometry(finds, this.level)
    const mesh = meshOf(g, material, `cave-finds-lod${this.level}`)
    this.add(mesh)
    this.levelMeshes.push(mesh)
    this.triangles = g.triangles
    this.visible = visible
    this.position.set(wx, 0, wz)
    this.updateMatrix()
    this.updateMatrixWorld(true)
  }
  dispose(): void {
    for (const m of this.levelMeshes) m.geometry.dispose()
  }
}
