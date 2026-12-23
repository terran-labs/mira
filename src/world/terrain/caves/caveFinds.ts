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
  Fn, abs, attribute, cameraPosition, cos, float, max, mix, normalView, positionViewDirection, positionWorld, pow, sin,
  smoothstep, time, vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { caveSurfaceMinimumAt } from '../../sky/terminatorNodes'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { applyCurve } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../generate'
import { rng } from '../noise'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, type CavernPlacement, branchPlanDistance, clearLaneDistance, floorAt, hasChamber, isBurrow, toLocal,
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
 * The families a cave is given. Step 1 on beta placed clusters only; this branch places all three
 * once the geode and the quartz seam meet the art guide's standard for natural minerals (#724).
 */
export const FIND_FAMILIES_PLACED: readonly FindFamily[] = ['cluster', 'geode', 'slab']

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
  /** Which of the family's three forms (0, 1 or 2). */
  variant: number
  /**
   * The light the rock beside it lets in (CavernRockMesh.occlusion, 1 in the open, lower deep in),
   * sampled at plan time. A find's colours take it as the rock's do, so it never reads brighter than
   * the rock it is set in (#724 frames: undarkened finds glared white against darkened rock).
   */
  light?: number
  /**
   * The rock's own surface round a slab, sampled at plan time: heights along the normal over a
   * SURFACE_N x SURFACE_N grid spanning +-ext on the slab's bedding axes, so a seam lies flush on
   * the rock and its edges dip under it rather than standing off a curving wall.
   */
  surface?: { ext: number; h: Float32Array }
}

/** Grid size of a slab's sampled rock surface. */
const SURFACE_N = 13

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

/**
 * A smooth surface over a rows x cols grid (columns wrapping round when `wrap`), its normals taken
 * from the grid's own neighbours so the shading is continuous: stone and seams are never faceted
 * (art guide 3). `flip` turns the normals to the other side (a hollow seen from inside).
 */
function gridSurface(
  bd: Builder, rows: number, cols: number, wrap: boolean,
  pos: (i: number, j: number) => THREE.Vector3,
  colourAt: (i: number, j: number) => RGB,
  attAt: (i: number, j: number) => readonly [number, number, number, number],
  flip = false,
): void {
  const P: THREE.Vector3[][] = []
  for (let i = 0; i < rows; i++) { const row: THREE.Vector3[] = []; for (let j = 0; j < cols; j++) row.push(pos(i, j)); P.push(row) }
  const at2 = (i: number, j: number) => P[Math.max(0, Math.min(rows - 1, i))][wrap ? ((j % cols) + cols) % cols : Math.max(0, Math.min(cols - 1, j))]
  const ids: number[][] = []
  const du = new THREE.Vector3(), dv = new THREE.Vector3(), n = new THREE.Vector3()
  for (let i = 0; i < rows; i++) {
    const row: number[] = []
    for (let j = 0; j < cols; j++) {
      du.subVectors(at2(i, j + 1), at2(i, j - 1))
      dv.subVectors(at2(i + 1, j), at2(i - 1, j))
      n.crossVectors(du, dv)
      if (n.lengthSq() < 1e-14) n.set(0, 1, 0)
      n.normalize()
      if (flip) n.negate()
      row.push(bd.vertex(P[i][j], n, colourAt(i, j), attAt(i, j)))
    }
    ids.push(row)
  }
  const jMax = wrap ? cols : cols - 1
  for (let i = 0; i + 1 < rows; i++) {
    for (let j = 0; j < jMax; j++) {
      const j1 = (j + 1) % cols
      const a = ids[i][j], b = ids[i][j1], c = ids[i + 1][j], d = ids[i + 1][j1]
      if (flip) bd.idx.push(a, c, b, b, c, d)
      else bd.idx.push(a, b, c, b, d, c)
    }
  }
}

/** Smooth periodic noise round a circle (a in radians): a few seeded harmonics, about -1..1. */
function ringNoise(seed: number, a: number, harmonics = 4): number {
  const r = rng(seed)
  let v = 0, norm = 0
  for (let k = 1; k <= harmonics; k++) {
    const amp = 1 / k, ph = r() * Math.PI * 2
    v += Math.sin(a * (k + 1) + ph) * amp; norm += amp
  }
  return v / norm
}

/**
 * A slab's axes on the rock: `t` along the bedding (level across the wall), `s` across it, `n` out
 * of the rock. Shared by the plan's surface sampling and the slab's builder.
 */
export function slabAxes(nx: number, ny: number, nz: number, twist = 0): { t: THREE.Vector3; s: THREE.Vector3; n: THREE.Vector3 } {
  const n = new THREE.Vector3(nx, ny, nz).normalize()
  const ref = Math.abs(n.y) < 0.92 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const t = new THREE.Vector3().crossVectors(ref, n).normalize()
  if (twist) t.applyAxisAngle(n, twist)
  const s = new THREE.Vector3().crossVectors(n, t)
  return { t, s, n }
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

/**
 * The three geode forms (#724, coordinator's standard after the first frames): a broken nodule, a
 * rough rounded rind with real thickness round a concave hollow you look into, its rim broken and
 * irregular, lined with crystals growing inward from the hollow's wall, largest and densest at the
 * back.
 *  0 amethyst: a deep round hollow, a crust of large points at the back;
 *  1 agate: a shallow hollow inside broad concentric bands, a fine druse;
 *  2 split: an oval nodule broken along a jagged rim, medium points.
 */
const GEODE_FORMS = [
  { depth: 0.62, aspect: 1.0, rimAmp: 0.16, rimFreq: 4, pMin: 0.08, pMax: 0.3, density: 1.0, bands: 2 },
  { depth: 0.36, aspect: 1.15, rimAmp: 0.07, rimFreq: 3, pMin: 0.07, pMax: 0.18, density: 1.6, bands: 5 },
  { depth: 0.5, aspect: 1.55, rimAmp: 0.24, rimFreq: 7, pMin: 0.06, pMax: 0.2, density: 1.2, bands: 3 },
] as const

function buildGeode(bd: Builder, f: CaveFind, lod: 0 | 1): void {
  const fr = frameOf(f)
  const rand = rng(f.seed)
  const form = GEODE_FORMS[f.variant % 3]
  const R = f.size
  const seg = lod === 0 ? 28 : 14
  const ax = Math.sqrt(form.aspect), az = 1 / ax
  // The broken rim: its radius and height wander round the circle.
  const rimR = (a: number) => R * (1 + form.rimAmp * ringNoise(f.seed ^ 0x51, a, form.rimFreq))
  // The nodule stands well proud of the wall, so the hollow inside it never reaches back to the
  // wall (#724 frames: the cave rock showed through the bottom of a deep hollow as a black hole).
  const rimH = (a: number) => R * (0.78 + 0.1 * ringNoise(f.seed ^ 0x93, a, 3))
  const ang = (j: number) => (j / seg) * Math.PI * 2
  const ring = (j: number, k: number, h: number) => { const a = ang(j); return at(fr, Math.cos(a) * k * ax, h, Math.sin(a) * k * az) }
  const stone = scaleRGB(STONE, 0.95)
  // Agate bands across the broken lip: stone-grey and a muted mineral colour, never chalk white.
  const bandA = lerpRGB(STONE, f.colour, 0.3)
  const bandB = lerpRGB(STONE, lerpRGB(f.colour, WHITE, 0.2), 0.6)
  const deep = lerpRGB(f.colour, scaleRGB(f.colour, 0.45), 0.55)
  // 1. Rind: a rounded weathered shell from where it meets the wall up to the rim's outer edge.
  const rindRows = lod === 0 ? 6 : 4
  gridSurface(bd, rindRows, seg, true, (i, j) => {
    const t = i / (rindRows - 1), a = ang(j)
    const k = rimR(a) * (1.42 - 0.34 * Math.sin(t * Math.PI * 0.5))
    const rough = 1 + 0.035 * ringNoise(f.seed ^ (i * 7919), a * 2, 5)
    return ring(j, k * rough, -0.06 + (rimH(a) + 0.06) * Math.sin(t * Math.PI * 0.5))
  }, i => lerpRGB(stone, scaleRGB(STONE, 1.2), i / (rindRows - 1)), () => [0, 0, 0, 0])
  // 2. Lip: the broken face across the rind's thickness, in agate bands toward the hollow.
  const lipRows = lod === 0 ? 2 + form.bands : 3
  gridSurface(bd, lipRows, seg, true, (i, j) => {
    const t = i / (lipRows - 1), a = ang(j)
    const k = rimR(a) * (1.08 - 0.22 * t)
    return ring(j, k, rimH(a) + 0.04 * R * Math.sin(t * Math.PI) - 0.02 * R * t)
  }, i => (i === 0 ? scaleRGB(STONE, 1.2) : i % 2 ? bandA : bandB), i => [i > 0 ? 0.4 : 0, 0.2, 0.3, 0])
  // 3. Hollow: a deep uneven bowl seen from inside, pale at the lip, deepest in colour at the back.
  const holRows = lod === 0 ? 8 : 4
  const holAt = (i: number, j: number) => {
    const t = i / (holRows - 1), a = ang(j)
    const k = rimR(a) * 0.86 * Math.cos(t * Math.PI * 0.5) + 1e-3
    const wobble = 1 + 0.06 * ringNoise(f.seed ^ (i * 104729), a, 4) * Math.sin(t * Math.PI)
    return ring(j, k * wobble, rimH(a) - 0.02 * R - Math.min(form.depth, 0.62) * R * Math.sin(t * Math.PI * 0.5))
  }
  gridSurface(bd, holRows, seg, true, holAt,
    (i, j) => lerpRGB(lerpRGB(lerpRGB(f.colour, WHITE, 0.12), deep, i / (holRows - 1)), scaleRGB(deep, 0.7), 0.25 + 0.25 * ringNoise(f.seed ^ (i * 31), ang(j) * 3, 4)),
    i => [1, 0.3 + 0.7 * (i / (holRows - 1)), 0.6, 0.37], true)
  if (lod === 1) return
  // 4. A lining of stubby crystals packed shoulder to shoulder, growing inward from the hollow's
  //    wall, larger and more crowded the further back they stand (#724 frames: sparse thin needles
  //    radiating from one point read as a starburst in a bowl, not a druse).
  const centre = at(fr, 0, rimH(0) - 0.3 * form.depth * R, 0)
  const jitter = new THREE.Vector3()
  for (let i = 1; i < holRows - 1; i++) {
    const t = i / (holRows - 1)
    for (let j = 0; j < seg; j++) {
      if (rand() > Math.min(1, (0.5 + 0.5 * t) * form.density)) continue
      const p = holAt(i + (rand() - 0.5) * 0.8, j + rand() - 0.5)
      jitter.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(0.9)
      const inward = centre.clone().sub(p).normalize().add(jitter).normalize()
      const len = R * (form.pMin + (form.pMax - form.pMin) * Math.pow(t, 1.2)) * (0.55 + 0.7 * rand())
      const col = lerpRGB(lerpRGB(f.colour, WHITE, 0.2 * (1 - t)), deep, t * 0.5 + rand() * 0.2)
      prism(bd, p.clone().addScaledVector(inward, -0.015), inward, len, len * (0.3 + rand() * 0.14), len < 0.12 * R ? 4 : 6, col, rand(), rand() * Math.PI)
    }
  }
}

/**
 * The three quartz seam forms (#724, coordinator's standard after the first frames): a seam or band
 * of milky quartz set flush into the rock, its outline irregular and following the bedding, the
 * rock lapping over its edges, with fractures and veining inside it. No free edge, no stalk.
 *  0 band: one long milky band;
 *  1 stockwork: a narrower band with fine parallel veins running on along the bedding;
 *  2 lens: a fat lens tinted in the world's mineral colour, banded across its width.
 */
const SEAM_FORMS = [
  { aspect: 4.2, veins: 0, tint: 0.12, bands: 0 },
  { aspect: 6.0, veins: 4, tint: 0.08, bands: 0 },
  { aspect: 2.4, veins: 0, tint: 0.45, bands: 4 },
] as const

/** The sampled rock height (along the slab's normal) at (u, w) on its bedding axes. */
function surfaceAt(f: CaveFind, u: number, w: number): number {
  const sf = f.surface
  if (!sf || !(sf.ext > 0) || !Number.isFinite(u + w)) return 0
  const n = SURFACE_N, gx = (u / sf.ext + 1) * 0.5 * (n - 1), gz = (w / sf.ext + 1) * 0.5 * (n - 1)
  const x0 = Math.max(0, Math.min(n - 2, Math.floor(gx))), z0 = Math.max(0, Math.min(n - 2, Math.floor(gz)))
  const fx = Math.max(0, Math.min(1, gx - x0)), fz = Math.max(0, Math.min(1, gz - z0))
  const h = (i: number, j: number) => sf.h[j * n + i]
  return (h(x0, z0) * (1 - fx) + h(x0 + 1, z0) * fx) * (1 - fz) + (h(x0, z0 + 1) * (1 - fx) + h(x0 + 1, z0 + 1) * fx) * fz
}

function buildSlab(bd: Builder, f: CaveFind, lod: 0 | 1): void {
  const rand = rng(f.seed)
  const form = SEAM_FORMS[f.variant % 3]
  const { t, s: across, n } = slabAxes(f.nx, f.ny, f.nz, f.twist)
  const o = new THREE.Vector3(f.x, f.y, f.z)
  const L = f.size, W = L / form.aspect
  // A point on the rock: u along the bedding, w across it, lift off (or under) the rock's surface.
  const onRock = (u: number, w: number, lift: number) =>
    o.clone().addScaledVector(t, u).addScaledVector(across, w).addScaledVector(n, surfaceAt(f, u, w) + lift)
  // Milky quartz is a soft grey-white, not paper white; a little of the world's colour in it.
  const milky = scaleRGB(lerpRGB(WHITE, f.colour, form.tint), 0.78)
  const fracture = scaleRGB(milky, 0.62)
  // Fracture lines across the seam: points within a few centimetres of one are darker.
  const cracks = Array.from({ length: 2 + Math.floor(rand() * 3) }, () => {
    const a = (rand() - 0.5) * 1.2 + (rand() < 0.5 ? 0 : Math.PI / 2)
    return { cu: (rand() - 0.5) * L * 0.7, cw: (rand() - 0.5) * W * 0.6, du: Math.cos(a), dw: Math.sin(a) }
  })
  const crackAt = (u: number, w: number) => cracks.reduce((m, c) => Math.min(m, Math.abs(-(u - c.cu) * c.dw + (w - c.cw) * c.du)), Infinity)
  const rows = lod === 0 ? 7 : 4, cols = lod === 0 ? 36 : 16
  const edge = (a: number) => 1 + 0.2 * ringNoise(f.seed ^ 0x2f, a, 5)
  const uw = (i: number, j: number): [number, number, number] => {
    const r = i / (rows - 1), a = (j / cols) * Math.PI * 2, k = r * edge(a)
    return [Math.cos(a) * k * L * 0.5, Math.sin(a) * k * W * 0.5, r]
  }
  gridSurface(bd, rows, cols, true, (i, j) => {
    const [u, w, r] = uw(i, j)
    // Proud at its heart by 5 cm, its edge a centimetre under the rock, so the rock laps over the
    // outline only (#724 frames: 1 cm proud and 3 cm under, the rock hid all but a strip).
    return onRock(u, w, 0.05 - 0.06 * r * r)
  }, (i, j) => {
    const [u, w, r] = uw(i, j)
    let c = crackAt(u, w) < 0.025 + 0.01 * rand() ? fracture : milky
    if (form.bands) c = lerpRGB(c, lerpRGB(f.colour, WHITE, 0.5), 0.5 + 0.5 * Math.sin((w / W) * Math.PI * form.bands))
    return lerpRGB(c, lerpRGB(c, STONE, 0.35), Math.max(0, r - 0.85) / 0.15)
  }, (i, j) => {
    const [u, w, r] = uw(i, j)
    return [1, crackAt(u, w) < 0.03 ? 0.15 : 0.8 * (1 - r), 0.45, 0.5]
  })
  if (lod === 1 || !form.veins) return
  // Fine veins running on along the bedding beyond the band's ends, flush on the rock.
  for (let v = 0; v < form.veins; v++) {
    const w0 = (v / (form.veins - 1) - 0.5) * W * 0.8
    const dir = rand() < 0.5 ? -1 : 1
    const len = L * (0.4 + rand() * 0.5), steps = 10
    gridSurface(bd, steps + 1, 3, false, (i, j) => {
      const u = dir * (L * 0.42 + (i / steps) * len)
      const wid = 0.018 * (1 - (i / steps) * 0.7)
      return onRock(u, w0 + (rand() - 0.5) * 0.004 + (j - 1) * wid, 0.02 - 0.03 * (i / steps))
    }, () => milky, () => [1, 0.3, 0.6, 0.5])
  }
}

/** Mesh data of a cave's finds at one level of detail. */
export function buildFindGeometry(finds: readonly CaveFind[], lod: 0 | 1): FindGeometryData {
  const bd = new Builder()
  for (const f of finds) {
    const from = bd.col.length
    if (f.family === 'cluster') buildCluster(bd, f, lod)
    else if (f.family === 'geode') buildGeode(bd, f, lod)
    else buildSlab(bd, f, lod)
    const k = f.light ?? 1
    if (k !== 1) for (let i = from; i < bd.col.length; i++) bd.col[i] *= k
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

/**
 * The rock's surface round a slab as heights along its normal on its bedding axes (CaveFind.surface).
 * Each grid point casts along the normal onto the rock's own triangles that face the seam, taking
 * the outermost hit, so the seam follows the drawn faces and not a blend of their corners (#724
 * frames: on the 1 m mesh a vertex blend sat 10 to 20 cm off the faces, burying all but a strip).
 * A point no triangle covers keeps the inverse-distance blend of the nearest facing vertices.
 */
function sampleSurface(rock: CavernVolume['rock'], f: CaveFind): { ext: number; h: Float32Array } {
  const { t, s, n } = slabAxes(f.nx, f.ny, f.nz, f.twist)
  const ext = f.size * 1.05
  const P = rock.positions, I = rock.indices
  const reach = (ext + 2) * (ext + 2)
  const fx = f.x, fy = f.y, fz = f.z
  const tx = t.x, ty = t.y, tz = t.z
  const sx = s.x, sy = s.y, sz = s.z
  const nx = n.x, ny = n.y, nz = n.z
  // Only store rock vertices within `reach` of the slab in the frame cache, avoiding inserting
  // tens of thousands of distant vertices into a JS Map (#408).
  const frame = new Map<number, [number, number, number]>()
  const at = (v: number): [number, number, number] | null => {
    const k = v * 3
    const dx = P[k] - fx, dy = P[k + 1] - fy, dz = P[k + 2] - fz
    if (dx * dx + dy * dy + dz * dz > reach) return null
    let q = frame.get(v)
    if (q !== undefined) return q
    q = [dx * tx + dy * ty + dz * tz, dx * sx + dy * sy + dz * sz, dx * nx + dy * ny + dz * nz]
    frame.set(v, q)
    return q
  }
  // Triangles of the seam's own wall: facing the way the seam does, within 0.8 m of its plane.
  const tris: [number, number, number][][] = []
  for (let i = 0; i < I.length; i += 3) {
    const a = at(I[i])
    if (!a) continue
    const b = at(I[i + 1])
    if (!b) continue
    const c = at(I[i + 2])
    if (!c) continue
    if (Math.max(Math.abs(a[2]), Math.abs(b[2]), Math.abs(c[2])) > 0.8) continue
    // Faces within 60 degrees of the seam's plane; the outermost hit below picks the near side.
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const fl = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, area)
    if (fl === 0 || Math.abs(area) / fl < 0.5) continue
    tris.push([a, b, c])
  }
  const near: [number, number, number][] = []
  for (const [v, q] of frame) {
    if (Math.abs(q[2]) > 0.6) continue
    const N = rock.normals, k = v * 3
    if (N[k] * nx + N[k + 1] * ny + N[k + 2] * nz < 0.6 * Math.hypot(N[k], N[k + 1], N[k + 2])) continue
    near.push(q)
  }
  const h = new Float32Array(SURFACE_N * SURFACE_N)
  for (let j = 0; j < SURFACE_N; j++) {
    for (let i = 0; i < SURFACE_N; i++) {
      const u = (i / (SURFACE_N - 1) * 2 - 1) * ext, w = (j / (SURFACE_N - 1) * 2 - 1) * ext
      let hit = -Infinity
      for (const [a, b, c] of tris) {
        const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if (Math.abs(d) < 1e-12) continue
        const l1 = ((b[1] - c[1]) * (u - c[0]) + (c[0] - b[0]) * (w - c[1])) / d
        const l2 = ((c[1] - a[1]) * (u - c[0]) + (a[0] - c[0]) * (w - c[1])) / d
        const l3 = 1 - l1 - l2
        if (!(l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6)) continue
        const z = l1 * a[2] + l2 * b[2] + l3 * c[2]
        if (Number.isFinite(z) && z > hit) hit = z
      }
      if (hit > -Infinity) { h[j * SURFACE_N + i] = hit; continue }
      const best: [number, number][] = []
      for (const q of near) {
        const dd = Math.hypot(q[0] - u, q[1] - w)
        if (best.length < 4) best.push([dd, q[2]])
        else { let worst = 0; for (let k = 1; k < 4; k++) if (best[k][0] > best[worst][0]) worst = k; if (dd < best[worst][0]) best[worst] = [dd, q[2]] }
      }
      let num = 0, den = 0
      for (const [dd, z] of best) { const wgt = 1 / Math.max(0.05, dd) ** 2; num += z * wgt; den += wgt }
      h[j * SURFACE_N + i] = den > 0 ? num / den : 0
    }
  }
  return { ext, h }
}

/** The mean light let in (occlusion) of the rock within `r` of a point. */
function rockLightNear(rock: CavernVolume['rock'], x: number, y: number, z: number, r: number): number {
  const P = rock.positions
  let sum = 0, count = 0
  for (let i = 0, v = 0; i < P.length; i += 3, v++) {
    const dx = P[i] - x, dy = P[i + 1] - y, dz = P[i + 2] - z
    if (dx * dx + dy * dy + dz * dz > r * r) continue
    sum += rock.occlusion[v]; count++
  }
  return count ? sum / count : 1
}

/** How many finds a cave holds (FINDS_PER_CAVE). */
export function findCount(c: CavernPlacement): number {
  if (isSeaCavern(c)) return FINDS_PER_CAVE.sea
  if (c.archetype === 'grand-cathedral' || c.descent?.cathedral) return FINDS_PER_CAVE.grandCathedral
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
  // The placed families in a seeded order, so a cave of three holds one of each.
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
      const deepPocket = c.descent?.cathedral ? c.branches?.at(-1) : undefined
      const inCathedral = Boolean(deepPocket && branchPlanDistance(deepPocket, local.s, local.t) <= 3)
      // Where each family is seen best: geodes and slabs on walls at headlight height, clusters
      // high on a wall or hanging from the roof.
      // Geodes and seams sit where a driver's lamps reach them (#724 frames: a seam above the beam
      // hung white against unlit rock).
      if (family === 'geode' && !(Math.abs(ny) < 0.35 && h > 0.8 && h < 2.6)) continue
      if (family === 'slab' && !(Math.abs(ny) < 0.5 && h > 0.5 && h < 2.2)) continue
      if (family === 'cluster' && !((Math.abs(ny) < 0.5 && h > 2.4 && h < (inCathedral ? 15 : 7)) || (ny < -0.55 && h > 3.2))) continue
      // Never float a roof crystal cluster inside an open overhead skylight chimney (#805).
      if (ny < -0.55 && c.skylights?.some(sk => Math.hypot(local.s - sk.s, local.t - sk.t) <= sk.radius + 1.8)) continue
      if (finds.some(f => Math.hypot(f.x - x, f.y - y, f.z - z) < FIND_SPACING)) continue
      if (c.magmaPool && Math.hypot(x + c.centreX - c.magmaPool.x, z + c.centreZ - c.magmaPool.z) < c.magmaPool.radius + 3) continue
      const ci = (colourStart + k) % palette.length
      const size = family === 'cluster'
        ? (inCathedral ? 1.5 + rand() * 1.2 : 0.9 + rand() * 0.9)
        : family === 'geode' ? 0.45 + rand() * 0.5 : 0.9 + rand() * 1.1
      const find: CaveFind = {
        family, x, y, z, nx, ny, nz, size, twist: family === 'slab' ? (rand() - 0.5) * 0.5 : rand() * Math.PI * 2,
        colour: palette[ci], accent: palette[(ci + 1 + Math.floor(rand() * 2)) % palette.length], seed: (c.seed ^ (k * 0x9e3779b1) ^ v) >>> 0,
        variant: Math.floor(rand() * 3),
      }
      if (family === 'slab') find.surface = sampleSurface(rock, find)
      find.light = rockLightNear(rock, x, y, z, Math.max(1.5, size))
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
  // Seams and veins lie within centimetres of the rock; pull the finds a little toward the camera
  // in depth so a flush surface is not lost to the rock it is set in.
  mat.polygonOffset = true
  mat.polygonOffsetFactor = -1
  mat.polygonOffsetUnits = -2
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.9)
  const col = attribute('color', 'vec3')
  const a = attribute('findAttr', 'vec4')
  // findAttr.x encodes material mode: 0 stone/wet dripstone, 1 crystal, 2 bioluminescent flora,
  // 3 luminous mineral rimstone pool water, 4 proximity-reactive resonant monolith crystal (#805).
  const mode = a.x, inner = a.y, sparkle = a.z, phase = a.w
  const isBiolum = smoothstep(1.5, 1.9, mode).mul(float(1).sub(smoothstep(2.1, 2.5, mode)))
  const isPool = smoothstep(2.5, 2.9, mode).mul(float(1).sub(smoothstep(3.1, 3.5, mode)))
  const isResonant = smoothstep(3.5, 3.9, mode)
  const mode01 = mode.clamp(0, 1)
  const isCrystal = mode01.mul(float(1).sub(isBiolum).sub(isPool).sub(isResonant).clamp(0, 1))
  const ndotv = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const grazing = pow(max(float(1).sub(ndotv), float(1e-5)), float(3))
  mat.colorNode = skipInNormalsPrePass(col, vec3(0.5))
  const stoneRough = mix(float(0.86), float(0.36), sparkle)
  const crystalRough = mix(float(0.16), float(0.05), sparkle)
  const baseRough = mix(stoneRough, crystalRough, mode01)
  const finalRough = mix(
    mix(
      mix(baseRough, mix(float(0.46), float(0.24), sparkle), isBiolum),
      float(0.04),
      isPool,
    ),
    float(0.07),
    isResonant,
  )
  mat.roughnessNode = skipInNormalsPrePass(finalRough, float(0.8))
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const d = positionWorld.sub(cameraPosition)
    const d2 = d.dot(d)
    const fade = float(1).sub(smoothstep(60 * 60, 120 * 120, d2))
    const localFade = float(1).sub(smoothstep(45 * 45, 95 * 95, d2))
    // Each find breathes on its own slow rhythm (art guide 4: a staggered symphony, never in step).
    const breathe = sin(time.mul(0.35).add(phase.mul(6.2832))).mul(0.25).add(0.75)
    const heldCrystal = inner.mul(0.05).add(0.012).mul(breathe).add(grazing.mul(0.05))
    const crystalGlow = heldCrystal.mul(isCrystal).mul(fade)
    // Bioluminescent cave flora: soft staggered organic pulse fading locally within chambers.
    const bioPulse = sin(time.mul(0.75).add(phase.mul(6.2832))).mul(0.28).add(0.72)
    const bioGlow = inner.mul(0.55).mul(bioPulse).add(grazing.mul(0.14)).mul(isBiolum).mul(localFade)
    // Luminous mineral rimstone pool water: dual-wave procedural caustic ripple shimmer.
    const causticA = sin(positionWorld.x.mul(2.4).add(time.mul(1.1)).add(phase.mul(6.2832)))
      .mul(cos(positionWorld.z.mul(2.2).sub(time.mul(0.85))))
    const causticB = sin(positionWorld.x.mul(4.7).sub(positionWorld.z.mul(4.1)).add(time.mul(1.6)))
    const caustic = causticA.mul(0.22).add(causticB.mul(0.14)).add(0.76)
    const poolGlow = inner.mul(0.46).mul(caustic).add(grazing.mul(0.16)).mul(isPool).mul(localFade)
    // Resonant ancient monolith rings: quiet beckoning glow from afar that visibly brightens
    // with a gentle harmonic standing-wave shimmer when the player drives within 18 m.
    const prox = float(1).sub(smoothstep(4.5 * 4.5, 18 * 18, d2))
    const harmonic = sin(time.mul(2.4).sub(positionWorld.y.mul(2.1)).add(phase.mul(6.2832))).mul(0.22).add(0.78)
    const resLevel = mix(float(0.18), float(0.95), prox).mul(harmonic)
    const resGlow = inner.mul(resLevel).add(grazing.mul(mix(float(0.08), float(0.26), prox))).mul(isResonant).mul(fade)
    // Never fully black in the dark (#715): the same least light as the rock it is set in.
    return col.mul(crystalGlow.add(bioGlow).add(poolGlow).add(resGlow)).add(caveSurfaceMinimumAt(positionWorld))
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
