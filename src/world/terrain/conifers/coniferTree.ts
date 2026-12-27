/**
 * Conifers grown from how the trees grow (issue 762).
 *
 * One seeded skeleton per tree variant: a tapering, slightly leaning stem with whorls
 * of boughs every 0.3 to 0.6 m (closer near the top where the internodes are young),
 * bough length following the species' crown profile, each bough leaving the stem, sagging
 * under its own foliage and lifting at the tip. Every level of detail is built from the
 * same skeleton, so the crown outline matches from the nearest tree to the impostor.
 *
 * Foliage is layered spray cards (see coniferAtlas.ts): along each bough a folded main
 * spray per segment plus side sprays angled out from it, so a bough reads as a deep,
 * overlapping mass, not a flat feather. Foliage normals come from the crown's own volume
 * (outward and up), blended with a little of the card's, so a tree shades as one rounded
 * body. Vertex colour carries ambient occlusion by depth into the crown.
 *
 * The tree is built in unit-scale metres with its stem foot at the origin, the same
 * frame the instanced renderer and the collision capsules use (trees.ts `stems`).
 */
import type { BufferGeometry } from 'three/webgpu'
import { rng } from '../noise'
import { barkUV, sprayUV, type BarkTile, type SprayTile } from './coniferAtlasPaint'

export type ConiferForm = 'fir' | 'pine' | 'krum' | 'young' | 'old' | 'hemlock' | 'sierraPine'
export type ConiferLevel = 'hero' | 'mid' | 'detail'

export interface ConiferSpec {
  form: ConiferForm
  /** Top of the leader, metres. */
  height: number
  /** Widest bough reach at unit scale. Every vertex stays inside `limit`. */
  radius: number
  limit: number
  /** Live crown starts at this share of the height. */
  crownBase: number
  /** Whorl spacing at the top and at the base of the crown, metres. */
  spacing: readonly [number, number]
  boughs: readonly [number, number]
  /** Crown radius share at crown fraction t (0 base of crown, 1 tip). */
  profile: (t: number) => number
  /** Bough pitch at its root (rise per run) at crown fraction t. */
  pitch: (t: number) => number
  droop: number
  lift: number
  /** Stem radius at the foot and at the collider's top, and that height (trees.ts stems). */
  stem: { radius: number; tip: number; height: number; lean: number }
  /** Lean of the stem above the collider, metres at the top. */
  sway: number
  spray: SprayTile
  bark: BarkTile
  /** Spray width as a share of segment length; above 0.5 cards overlap their neighbours. */
  fullness: number
  /** Wind from -x: krummholz flags its boughs to +x. */
  flag: number
  /** Stubs of dead limbs on the bare lower stem. */
  deadLimbs: boolean
  /** Foliage colour multiplier (linear), per form. */
  tint: readonly [number, number, number]
  /**
   * Irregular crown (Track 1, Sierra pines): 0 is the regular whorled cone. Above 0 boughs vary
   * in reach, some are missing and the odd whorl is skipped, so the crown is open and lopsided.
   * Its random draws happen only when it is set, so every other form grows exactly as before.
   */
  ragged?: number
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
export const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

/** Unit crown heights shared with the lake's reflection trace (sierraForest.ts SIERRA_CROWN_HEIGHT). */
export const CONIFER_HEIGHT = { fir: 19.4, pine: 16.8, krum: 9.3 } as const

export function coniferSpec(form: ConiferForm, stem: ConiferSpec['stem'], limit: number): ConiferSpec {
  switch (form) {
    case 'fir': return {
      form, height: CONIFER_HEIGHT.fir, radius: 4.3, limit, crownBase: 0.07, spacing: [0.42, 0.66], boughs: [4, 6],
      // A narrow spire that keeps its breadth low down, rounded a touch at the shoulders.
      profile: t => (1 - t) ** 0.92 * (0.9 + 0.1 * Math.sin(Math.PI * Math.min(1, t * 1.6))),
      pitch: t => lerp(-0.32, 0.55, t ** 1.3), droop: 0.42, lift: 0.34,
      stem, sway: 0.35, spray: 'fir', bark: 'fir', fullness: 0.62, flag: 0, deadLimbs: false, tint: [1, 1, 1],
    }
    case 'old': return {
      form, height: CONIFER_HEIGHT.fir, radius: 4.6, limit, crownBase: 0.17, spacing: [0.42, 0.66], boughs: [4, 6],
      profile: t => (1 - t) ** 0.8 * (0.82 + 0.18 * Math.sin(Math.PI * Math.min(1, t * 1.25))),
      pitch: t => lerp(-0.38, 0.45, t ** 1.2), droop: 0.5, lift: 0.36,
      stem, sway: 0.5, spray: 'fir', bark: 'fir', fullness: 0.6, flag: 0, deadLimbs: true, tint: [0.92, 0.96, 0.98],
    }
    case 'young': return {
      form, height: CONIFER_HEIGHT.fir, radius: 5.0, limit, crownBase: 0.02, spacing: [0.55, 0.8], boughs: [4, 5],
      // Saplings are broad for their height and full to the ground.
      profile: t => (1 - t) ** 0.95,
      pitch: t => lerp(-0.12, 0.7, t), droop: 0.26, lift: 0.4,
      stem, sway: 0.25, spray: 'young', bark: 'fir', fullness: 0.68, flag: 0, deadLimbs: false, tint: [1.02, 1.04, 0.98],
    }
    case 'hemlock': return {
      // Mountain hemlock: broader than the fir, boughs sweeping down, a nodding leader.
      form, height: CONIFER_HEIGHT.pine, radius: 4.9, limit, crownBase: 0.05, spacing: [0.42, 0.66], boughs: [4, 6],
      profile: t => (1 - t) ** 0.85 * (0.92 + 0.08 * Math.sin(Math.PI * Math.min(1, t * 1.4))),
      pitch: t => lerp(-0.45, 0.35, t ** 1.2), droop: 0.55, lift: 0.22,
      stem, sway: 0.5, spray: 'fir', bark: 'fir', fullness: 0.64, flag: 0, deadLimbs: false, tint: [0.96, 1, 1.02],
    }
    case 'pine': return {
      form, height: CONIFER_HEIGHT.pine, radius: 5.0, limit, crownBase: 0.14, spacing: [0.42, 0.68], boughs: [4, 6],
      // A broad, round-shouldered crown with a blunt top.
      profile: t => Math.sin(Math.PI * Math.min(1, 0.35 + t * 0.75)) ** 0.7 * (1 - t ** 3 * 0.5),
      pitch: t => lerp(-0.18, 0.6, t), droop: 0.38, lift: 0.62,
      stem, sway: 0.6, spray: 'pine', bark: 'pine', fullness: 0.7, flag: 0, deadLimbs: true, tint: [1.04, 1.02, 0.94],
    }
    case 'sierraPine': return {
      // Long clear bole, irregular tiers, rising twigs. Keep the lean above the collider.
      form, height: CONIFER_HEIGHT.fir, radius: 4.3, limit, crownBase: 0.38, spacing: [0.72, 1.35], boughs: [3, 5],
      profile: t => (1 - t) ** 0.6 * (0.8 + 0.2 * Math.sin(Math.PI * Math.min(1, t * 2.2))),
      pitch: t => lerp(-0.08, 0.34, t), droop: 0.36, lift: 0.5,
      stem, sway: 1.05, spray: 'sierra', bark: 'pine', fullness: 0.6, flag: 0, deadLimbs: true, tint: [1.1, 1.05, 0.86], ragged: 0.48,
    }
    case 'krum': return {
      form, height: CONIFER_HEIGHT.krum, radius: 4.6, limit, crownBase: 0.02, spacing: [0.3, 0.45], boughs: [5, 7],
      // Low and dense, wind-pruned: a thick skirt and a few flagged boughs up the stem.
      profile: t => Math.max(0.28 * (1 - t) ** 0.5, (1 - t) ** 1.6) * (1 + 0.2 * Math.sin(t * 9)),
      pitch: t => lerp(-0.12, 0.35, t), droop: 0.22, lift: 0.3,
      stem, sway: 1.4, spray: 'fir', bark: 'fir', fullness: 0.72, flag: 0.85, deadLimbs: false, tint: [0.94, 0.98, 0.9],
    }
  }
}

export interface Vec { x: number; y: number; z: number }
export const v3 = (x: number, y: number, z: number): Vec => ({ x, y, z })
export const add = (a: Vec, b: Vec, s = 1): Vec => v3(a.x + b.x * s, a.y + b.y * s, a.z + b.z * s)
export const sub = (a: Vec, b: Vec): Vec => v3(a.x - b.x, a.y - b.y, a.z - b.z)
export const len = (a: Vec) => Math.hypot(a.x, a.y, a.z)
export const norm = (a: Vec): Vec => { const l = len(a) || 1; return v3(a.x / l, a.y / l, a.z / l) }
export const cross = (a: Vec, b: Vec): Vec => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
export const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y + a.z * b.z

export interface Bough {
  /** Samples along the bough from the stem (0) to the tip (last). */
  points: Vec[]
  length: number
  /** Crown fraction of the root. */
  t: number
  azimuth: number
  /** 0 a whorl bough, 1 a smaller interwhorl bough (hero only). */
  order: 0 | 1
  tone: number
  roll: number
}

export interface Skeleton {
  spec: ConiferSpec
  axis: (y: number) => Vec
  stemRadius: (y: number) => number
  crownRadius: (y: number) => number
  boughs: Bough[]
  stubs: { from: Vec; to: Vec; radius: number }[]
}

/** Grow one tree. Same spec and seed, same tree. */
export function growConifer(spec: ConiferSpec, seed: number): Skeleton {
  const random = rng(seed * 7919 + 17)
  const H = spec.height, base = H * spec.crownBase
  const stemH = spec.stem.height
  const leanDir = random() * Math.PI * 2
  const swayX = Math.cos(leanDir) * spec.sway, swayZ = Math.sin(leanDir) * spec.sway
  // The stem follows the collider's lean to its top, then drifts gently.
  const axis = (y: number): Vec => {
    const lower = Math.min(y, stemH) / stemH
    const upper = Math.max(0, y - stemH) / (H - stemH)
    return v3(spec.stem.lean * lower + swayX * upper * upper + (spec.flag ? spec.flag * upper * 1.2 : 0), y,
      swayZ * upper * upper)
  }
  const stemRadius = (y: number) => {
    if (y <= stemH) return lerp(spec.stem.radius, spec.stem.tip, Math.max(0, y) / stemH)
    return spec.stem.tip * Math.max(0.03, 1 - (y - stemH) / (H - stemH)) ** 1.25
  }
  const crownRadius = (y: number) => {
    if (y < base) return 0
    return spec.radius * spec.profile(clamp01((y - base) / (H - base)))
  }

  const boughs: Bough[] = []
  // Walk whorls from the leader down. Young internodes at the top are short.
  let y = H - 0.35
  let az0 = random() * Math.PI * 2
  while (y > base) {
    const t = (y - base) / (H - base)
    const reachAt = crownRadius(y)
    const [nMin, nMax] = spec.boughs
    const n = Math.round(lerp(nMin, nMax, random()) - (t > 0.85 ? 1 : 0))
    az0 += 0.7 + random() * 0.9
    const ragged = spec.ragged ?? 0
    // A ragged crown skips the odd whorl below its top, leaving a gap you can see sky through.
    const skipWhorl = ragged > 0 && t < 0.8 && random() < ragged * 0.22
    for (let j = 0; j < n && !skipWhorl; j++) {
      const az = az0 + (j + (random() - 0.5) * 0.55) * Math.PI * 2 / n
      let reach = reachAt * lerp(0.82, 1.08, random())
      if (ragged > 0) {
        if (random() < ragged * 0.28) continue
        reach *= lerp(1 - ragged * 0.55, 1 + ragged * 0.25, random())
      }
      grow(y + (random() - 0.5) * 0.08, az, reach, t, 0)
    }
    const spacing = lerp(spec.spacing[0], spec.spacing[1], smooth(0, 0.5, 1 - t)) * lerp(0.85, 1.15, random())
    // Smaller interwhorl boughs fill the crown between whorls (Abies and Picea grow them).
    if (spec.form !== 'pine' && spec.form !== 'sierraPine' && spec.form !== 'young' && t < 0.7) {
      for (let j = 0; j < 1; j++) {
        const az = az0 + Math.PI / n + j * Math.PI + (random() - 0.5)
        grow(y - spacing * 0.5, az, reachAt * lerp(0.5, 0.72, random()), t, 1)
      }
    }
    y -= spacing
  }

  function grow(y: number, azimuth: number, reach: number, t: number, order: 0 | 1) {
    // Krummholz: wind from -x prunes the windward side and stretches the lee.
    if (spec.flag) {
      const lee = Math.cos(azimuth)
      reach *= lerp(1 - spec.flag * 0.75 * smooth(-0.2, -1, lee), 1 + spec.flag * 0.35, smooth(0, 1, lee))
      if (t > 0.35 && lee < -0.1) return
    }
    if (reach < 0.25) return
    if (spec.form === 'sierraPine') {
      // Stagger the forks above and below each whorl, with longer arms to leeward.
      y += 0.52 * Math.sin(azimuth * 2.3 + y) * (1 - t)
      reach *= 1 + 0.22 * Math.cos(azimuth + 0.7)
    }
    const root = axis(y)
    const r0 = stemRadius(y)
    const dir = v3(Math.cos(azimuth), 0, Math.sin(azimuth))
    const side = v3(-dir.z, 0, dir.x)
    const curl = (random() - 0.5) * 0.5
    const pitch = spec.pitch(t) + (random() - 0.5) * 0.12
    const droop = spec.droop * lerp(0.8, 1.2, random()) * (1 - 0.5 * t)
    const lift = spec.lift * lerp(0.8, 1.2, random())
    const L = reach
    const points: Vec[] = []
    const samples = 7
    for (let i = 0; i < samples; i++) {
      const s = i / (samples - 1)
      const out = r0 * 0.6 + L * s
      const rise = L * (pitch * s - droop * s * s + lift * s * s * s)
      const bend = L * curl * s * s
      points.push(v3(root.x + dir.x * out + side.x * bend, root.y + rise, root.z + dir.z * out + side.z * bend))
    }
    boughs.push({ points, length: L, t, azimuth, order, tone: random(), roll: random() })
  }

  // Dead limbs: short broken stubs on the bare lower stem of old trees.
  const stubs: Skeleton['stubs'] = []
  if (spec.deadLimbs) {
    for (let y = 2.2; y < base - 0.3; y += lerp(0.45, 0.9, random())) {
      const az = random() * Math.PI * 2
      const from = axis(y)
      const l = lerp(0.3, 1.3, random()) * (0.6 + 0.4 * y / base)
      const to = v3(from.x + Math.cos(az) * l, y - l * lerp(0.05, 0.45, random()), from.z + Math.sin(az) * l)
      stubs.push({ from, to, radius: lerp(0.025, 0.06, random()) })
    }
    // A few live boughs hang from the bare section of old trees, so the lower stem is
    // broken up by foliage instead of standing as a clean pole.
    if (spec.form === 'old') {
      const reach = crownRadius(base + 0.4) * 0.75
      for (let k = 0; k < 5; k++) {
        const y = lerp(base * 0.35, base - 0.4, (k + random()) / 5)
        grow(y, random() * Math.PI * 2, reach * lerp(0.5, 0.95, random()), 0, 0)
      }
    }
  }
  return { spec, axis, stemRadius, crownRadius, boughs, stubs }
}

/** Indexed triangles with explicit normals, colours, UVs and a foliage weight. */
export class MeshOut {
  readonly position: number[] = []
  readonly normal: number[] = []
  readonly color: number[] = []
  readonly uv: number[] = []
  readonly leaf: number[] = []
  readonly index: number[] = []

  vertex(p: Vec, n: Vec, shade: number, tint: readonly [number, number, number], uv: [number, number], leaf: number): number {
    const i = this.position.length / 3
    // Deeper crown occlusion on foliage (Track 1): the shaded inside darkens further while the
    // sunlit outside (shade near or above 1) keeps its value, so lit sprays stand out from it.
    if (leaf > 0.5 && shade < 1) shade = shade ** CROWN_AO_GAMMA
    this.position.push(p.x, p.y, p.z)
    this.normal.push(n.x, n.y, n.z)
    this.color.push(shade * tint[0], shade * tint[1], shade * tint[2])
    this.uv.push(uv[0], uv[1])
    this.leaf.push(leaf)
    return i
  }

  tri(a: number, b: number, c: number) { this.index.push(a, b, c) }
  quad(a: number, b: number, c: number, d: number) { this.index.push(a, b, c, a, c, d) }

  /** The mesh as plain typed arrays: what a worker transfers. */
  raw(): RawMesh {
    const n = this.position.length / 3
    return {
      position: new Float32Array(this.position), normal: new Float32Array(this.normal), color: new Float32Array(this.color),
      uv: new Float32Array(this.uv), leaf: new Float32Array(this.leaf),
      index: n > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index),
    }
  }

  /** The mesh through the registered factory (rawGeometry.ts on the main thread, plain arrays in the prep worker). */
  build(): BufferGeometry {
    if (!meshFactory) throw new Error('conifers: no mesh factory registered (import ./rawGeometry first)')
    return meshFactory(this.raw())
  }
}

/** A grown mesh as typed arrays, free of three.js so a worker can build and transfer it. */
export interface RawMesh {
  position: Float32Array; normal: Float32Array; color: Float32Array; uv: Float32Array; leaf: Float32Array
  index: Uint16Array | Uint32Array
}

let meshFactory: ((raw: RawMesh) => BufferGeometry) | null = null
/**
 * How MeshOut.build() turns arrays into a mesh. The generators stay free of three.js at run time,
 * so the tree prep worker (coniferPrepWorker.ts) can run them without its own copy of three.
 */
export function setMeshFactory(factory: (raw: RawMesh) => BufferGeometry): void { meshFactory = factory }

export const WHITE = [1, 1, 1] as const
/** Exponent on foliage vertex occlusion below 1: inside a crown 0.5 becomes 0.39, 0.38 becomes 0.27. */
export const CROWN_AO_GAMMA = 1.35
/** Boughs rooted below this height (unit scale) keep only their outer sprays. */
export const LOW_BOUGH = 2.2
/** Foliage weight that marks the inner crown shell, whose edge-on faces always dissolve (coniferMaterial.ts). */
export const SHELL_LEAF = 0.97

/**
 * Build one level of a grown tree.
 * hero: full bough wood, every bough with layered main and side sprays.
 * mid: whorl boughs only, one folded spray per bough plus a crossing spray on long ones.
 */
export function coniferGeometry(tree: Skeleton, level: ConiferLevel | 'farPine', deep = true): BufferGeometry {
  const { spec, axis, stemRadius, crownRadius } = tree
  const out = new MeshOut()
  // 'mid' is the base crown, drawn at every mesh distance. 'detail' is only what a near
  // tree adds on top of it (bough wood, stubs, fine side sprays, inner layers, curtains),
  // so nearing a tree adds sprays and never rearranges them. 'hero' is both in one mesh,
  // the earlier near level, kept for the lab.
  const farPine = level === 'farPine'
  const hero = level !== 'mid' && !farPine
  const baseOn = level !== 'detail', detailOn = hero
  const H = spec.height
  const base = H * spec.crownBase
  const sierra = spec.form === 'sierraPine'
  // Both halves of a pine brush need the same fork position, direction and roll.
  const random = rng(Math.round(H * 1000) + (hero && !sierra ? 1 : 2))

  // Crown normal: away from a point on the axis a little below, so the crown shades as a
  // rounded cone, lit on top and darker beneath.
  const crownNormal = (p: Vec): Vec => {
    const c = axis(Math.max(base, p.y))
    const r = Math.max(0.3, crownRadius(Math.max(base, Math.min(H - 0.2, p.y))))
    const radial = v3(p.x - c.x, 0, p.z - c.z)
    const d = len(radial)
    const outward = d > 1e-4 ? v3(radial.x / d, 0, radial.z / d) : v3(0, 0, 0)
    // Cone slope: a narrow spire's flanks face more sideways than a broad crown's.
    const up = clamp01(spec.radius / (H - base)) * 0.9 + 0.25
    const depth = clamp01(d / r)
    return norm(v3(outward.x * (0.35 + 0.65 * depth), up * (0.4 + 0.6 * depth) + (p.y > H - 1.5 ? 0.6 : 0), outward.z * (0.35 + 0.65 * depth)))
  }
  // Light reaching a point: the outside of the crown is lit, its core and underside dim.
  const occlusion = (p: Vec): number => {
    const c = axis(Math.max(0, p.y))
    const r = Math.max(0.4, crownRadius(Math.max(base, Math.min(H - 0.2, p.y))))
    const depth = clamp01(Math.hypot(p.x - c.x, p.z - c.z) / r)
    const height = clamp01((p.y - base) / (H - base))
    // Deep inside the crown is dark; only the outer shell of shoots is in full light.
    return lerp(0.3, 1.08, smooth(0.15, 0.98, depth) ** 1.15) * lerp(0.8, 1, height)
  }

  // -- Stem ------------------------------------------------------------------
  // The base crown is seen up close too: its trunk has the full nine sides.
  const sides = farPine ? 4 : 9

  const barkTint = sierra ? [1.53, 1.17, 0.96] as const : WHITE
  // The bark tile repeats round the stem (once per sector) and every barkRepeat metres up
  // it, so a metre-wide trunk is not one 256 px tile stretched around it.
  const sectors = farPine ? 2 : 3
  const perSector = sides / sectors
  const foot = -0.6
  // With the deeper pine foot, 1.3 m lands on exactly four phone texels
  // or five desktop texels. Break that alignment to avoid bands on the bark.
  const barkRepeat = sierra ? 1.34 : 1.3
  const ringSet = new Set<number>()
  if (sierra) ringSet.add(-1.2) // Close the downhill side without moving the bark seams.
  // Above the pine flare the bark seams already trace the taper every
  // 1.34 m. Keep the root ribs at both distances instead of doubling rings.
  const extraTop = sierra ? 1.65 : H - 0.05
  for (let y = foot; y < extraTop; y += y < 1.2 ? 0.3 : 1.1) ringSet.add(+y.toFixed(3))
  // A ring on every tile edge, so no segment spans two tiles.
  for (let y = foot + barkRepeat; y < H - 0.05; y += barkRepeat) ringSet.add(+y.toFixed(3))
  // Keep the buried foot, flare and bends of the stem. Stretch one bark repeat
  // over each span when the trunk is only a few pixels wide.
  const ringYs = farPine ? [-1.2, 0.35, 1.65, 5, 8, 11, 14, 17] : [...ringSet].sort((a, b) => a - b)
  ringYs.push(H)
  const ringPoints = (y: number) => {
    const c = axis(y)
    // The planter sinks this stem by 0.4 m. Carry the buttresses above
    // that line, then tuck them in below the slope instead of cutting flat.
    const flare = sierra ? 0.52 * (1 - smooth(0.05, 1.65, y)) * smooth(-1.2, 0, y)
      : y < 1.5 ? 0.55 * Math.exp(-Math.max(0, y) * 2.6) : 0
    const r = y >= H ? 0 : stemRadius(y) * (1 + flare)
    const pts: { p: Vec; n: Vec }[] = []
    for (let j = 0; j <= sides; j++) {
      const a = (j % sides) / sides * Math.PI * 2
      const buttress = flare * 0.5 * Math.cos(3 * a + 0.4) + flare * 0.25 * Math.cos(5 * a - 1)
      const rr = r * (1 + buttress)
      const rise = sierra && y > 0 ? 0.12 + flare * (0.8 + buttress) : 0.12
      const n = v3(Math.cos(a), rise, Math.sin(a))
      pts.push({ p: v3(c.x + Math.cos(a) * rr, y, c.z + Math.sin(a) * rr), n: norm(n) })
    }
    return pts
  }
  for (let i = 0; baseOn && i + 1 < ringYs.length; i++) {
    const y0 = ringYs[i], y1 = ringYs[i + 1]
    // Each segment carries its own ring vertices so bark v can restart at tile edges.
    const v0 = farPine ? 0 : (y0 - foot) / barkRepeat, v1 = farPine ? 1 : (y1 - foot) / barkRepeat
    // A ring exactly on a tile edge can land a hair under it; without the nudge the next
    // segment would clamp to one texel row and smear.
    const k = Math.floor(v0 + 1e-6)
    const a = ringPoints(y0), b = ringPoints(y1)
    const startA = out.position.length / 3
    const shadeAt = (y: number) => lerp(0.75, 1, smooth(foot, 2, y)) * (y > base ? 0.9 : 1)
    void startA
    for (let sct = 0; sct < sectors; sct++) {
      const sa = out.position.length / 3
      for (let m = 0; m <= perSector; m++) {
        const j = sct * perSector + m
        out.vertex(a[j].p, a[j].n, shadeAt(y0), barkTint, barkUV(spec.bark, m / perSector, clamp01(v0 - k)), 0)
      }
      const sb = out.position.length / 3
      for (let m = 0; m <= perSector; m++) {
        const j = sct * perSector + m
        out.vertex(b[j].p, b[j].n, shadeAt(y1), barkTint, barkUV(spec.bark, m / perSector, clamp01(v1 - k)), 0)
      }
      for (let m = 0; m < perSector; m++) {
        if (y1 >= H) out.tri(sa + m, sb + m, sa + m + 1)
        else out.quad(sa + m, sb + m, sb + m + 1, sa + m + 1)
      }
    }
  }

  // -- Wood: dead stubs and bough limbs -----------------------------------------
  const limb = (pts: Vec[], r0: number, r1: number, n: number) => {
    const start = out.position.length / 3
    for (let i = 0; i < pts.length; i++) {
      const s = i / (pts.length - 1)
      const tangent = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]))
      const ref = Math.abs(tangent.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0)
      const u = norm(cross(tangent, ref)), w = cross(u, tangent)
      const r = lerp(r0, r1, s)
      for (let j = 0; j < n; j++) {
        const a = j / n * Math.PI * 2
        const dir = add(v3(u.x * Math.cos(a), u.y * Math.cos(a), u.z * Math.cos(a)), w, Math.sin(a))
        out.vertex(add(pts[i], dir, r), dir, 0.62 * occlusion(pts[i]) + 0.2, barkTint, barkUV(spec.bark, j / n, s * 0.3), 0)
      }
    }
    for (let i = 0; i + 1 < pts.length; i++) for (let j = 0; j < n; j++) {
      const a = start + i * n + j, b = start + i * n + (j + 1) % n
      out.quad(a, a + n, b + n, b)
    }
  }
  if (baseOn && sierra && !farPine) {
    // Four crooked ribs dive back into the hill. Start inside the stem
    // and finish below grade even on its exposed side.
    for (const [angle, reach, bend] of [[0.06, 1.48, 0.13], [1.43, 1.16, -0.17], [2.27, 1.39, 0.21], [4.17, 1.54, -0.1]]) {
      const point = (r: number, y: number, turn = 0) => v3(r * Math.cos(angle + turn), y, r * Math.sin(angle + turn))
      limb([point(0.25, 1.18), point(0.7, 0.63), point(reach * 0.84, 0.31, bend), point(reach, -1.14, bend)], 0.24, 0.04, 5)
    }
  }
  if (detailOn) for (const stub of sierra ? tree.stubs.slice(-2) : tree.stubs) {
    limb([stub.from, stub.to], stub.radius, stub.radius * 0.4, 3)
  }

  // -- Foliage -----------------------------------------------------------------
  const tint = spec.tint
  const at = (b: Bough, s: number): Vec => {
    const f = s * (b.points.length - 1)
    const i = Math.min(b.points.length - 2, Math.floor(f))
    const k = f - i
    const p = b.points[i], q = b.points[i + 1]
    return v3(lerp(p.x, q.x, k), lerp(p.y, q.y, k), lerp(p.z, q.z, k))
  }
  const tangentAt = (b: Bough, s: number) => norm(sub(at(b, Math.min(1, s + 0.02)), at(b, Math.max(0, s - 0.02))))
  const foliageNormal = (p: Vec, card: Vec) => {
    const c = crownNormal(p)
    const facing = dot(card, c) < 0 ? -1 : 1
    return norm(v3(c.x * 0.8 + card.x * facing * 0.2, c.y * 0.8 + card.y * facing * 0.2, c.z * 0.8 + card.z * facing * 0.2))
  }
  /**
   * One spray card: `rows` stations from s0 to s1 along a path, `cols` columns across (3 for a
   * folded V-card, 2 for a flat quad on mobile mid side sprays) with the wings folded down by
   * `fold`. Returns nothing; writes triangles.
   */
  const sprayCard = (path: (s: number) => Vec, s0: number, s1: number, width: (s: number) => number,
    roll: number, fold: number, rows: number, tone: number, newGrowth: number, cols = 3) => {
    const start = out.position.length / 3
    for (let i = 0; i < rows; i++) {
      const s = lerp(s0, s1, i / (rows - 1))
      const p = path(s)
      const tangent = norm(sub(path(Math.min(s1, s + 0.01)), path(Math.max(s0, s - 0.01))))
      let side = norm(cross(v3(0, 1, 0), tangent))
      if (!Number.isFinite(side.x) || len(side) < 0.5) side = v3(1, 0, 0)
      // Roll the card about its axis.
      const up0 = cross(tangent, side)
      side = norm(add(v3(side.x * Math.cos(roll), side.y * Math.cos(roll), side.z * Math.cos(roll)), up0, Math.sin(roll)))
      const up = norm(cross(tangent, side))
      const w = width(s)
      const along = (i / (rows - 1))
      for (let j = 0; j < cols; j++) {
        const across = j / (cols - 1) * 2 - 1
        const q = add(add(p, side, across * w), up, -fold * w * Math.abs(across) + (j === 1 ? 0 : 0))
        const lit = occlusion(q)
        // This year's shoots: lighter and yellower at the tips of sprays on the outside of the crown.
        const fresh = newGrowth * along * along * smooth(0.55, 0.95, lit)
        const shade = lit * lerp(0.85, 1.12, tone) * (1 + 0.18 * fresh)
        const tipTint = [tint[0] * (1 + 0.2 * fresh), tint[1] * (1 + 0.16 * fresh), tint[2] * (1 - 0.12 * fresh)] as const
        out.vertex(q, foliageNormal(q, up), shade, tipTint, sprayUV(spec.spray, along, (across + 1) / 2), 1)
      }
    }
    for (let i = 0; i + 1 < rows; i++) for (let j = 0; j + 1 < cols; j++) {
      const a = start + i * cols + j
      out.quad(a, a + cols, a + cols + 1, a + 1)
    }
  }

  const segLen = hero ? 0.9 : 1.6
  const whorlCount = (spec.boughs[0] + spec.boughs[1]) / 2
  /** Drooping branchlet spray leaving `root` along `dir`, `length` long. */
  const branchlet = (root: Vec, dir: Vec, length: number, droop: number, roll: number, widthShare: number, tone: number, rows: number, cols = 3) => {
    const path = (s: number) => add(add(root, dir, s * length), v3(0, -1, 0), droop * length * s * s)
    sprayCard(path, 0, 1, s => length * widthShare * (0.45 + 0.55 * Math.sin(Math.PI * (0.18 + 0.82 * s))),
      roll, cols === 2 ? 0 : 0.35, rows, tone, 1, cols)
  }
  const turn = (flat: Vec, angle: number, fall: number) => norm(v3(
    flat.x * Math.cos(angle) - flat.z * Math.sin(angle), -fall, flat.x * Math.sin(angle) + flat.z * Math.cos(angle)))
  // Stagger the brushes along the limb. A second face and smaller shoots fill
  // out each fork up close, keeping the first face fixed.
  const pineBough = (b: Bough) => {
    const root = b.points[0], elbow = at(b, 0.5), tip = at(b, 0.96)
    if (farPine) {
      // One tapered, double-sided sliver of bark ties each tier to the stem.
      const up = v3(0, Math.min(0.11, 0.04 + b.length * 0.022), 0)
      const n = norm(v3(-Math.sin(b.azimuth), 0.35, Math.cos(b.azimuth)))
      const wood = (p: Vec, u: number, v: number) => out.vertex(p, n, 0.52, barkTint, barkUV(spec.bark, u, v), 0)
      out.tri(wood(add(root, up), 0, 0), wood(add(root, up, -1), 0.25, 0), wood(tip, 0.12, 1))
    } else if (baseOn) limb([root, elbow, tip], Math.min(0.09, 0.022 + b.length * 0.022), 0.018, 3)
    for (let i = 0; i < 5; i++) {
      const t = (i + lerp(0.4, 1, random())) / 5
      const from = farPine ? add(root, sub(tip, root), t)
        : t < 0.5 ? add(root, sub(elbow, root), t * 2) : add(elbow, sub(tip, elbow), t * 2 - 1)
      const azimuth = b.azimuth + (random() - 0.5) * 0.9
      // Taller shoots at the leader align the 80 pixel bake with the bark repeat, striping the trunk.
      const size = lerp(0.72, 1.24, random()) * lerp(1, 0.243, smooth(0.77, 1, b.t))
      for (const hand of [-1, 1]) {
        const angle = azimuth + hand * lerp(0.25, 1.55, random())
        const dir = norm(v3(Math.cos(angle), lerp(-0.25, 1.15, random()) + b.t * 0.55, Math.sin(angle)))
        const length = size * lerp(0.62, 1.16, random())
        const side = v3(-Math.sin(angle), 0, Math.cos(angle))
        const across = cross(dir, side)
        const spin = random() * Math.PI
        // Keep three of the ten shoots, alternating sides. Draw the same
        // random numbers first so the forks keep their angles and roll.
        if (farPine && (hand === 1 ? i !== 1 && i !== 4 : i !== 3)) continue
        const brush = (origin: Vec, end: Vec, roll: number, width: number) => {
          const fan = add(add(v3(0, 0, 0), side, Math.cos(roll)), across, Math.sin(roll))
          const centre = add(origin, sub(end, origin), 0.55)
          const outward = crownNormal(centre)
          const light = lerp(0.64, 1.04, occlusion(centre)) * lerp(0.86, 1.05, b.tone)
          const first = out.position.length / 3
          for (const u of [0, 1]) for (const v of [0, 1]) {
            const p = add(u ? end : origin, fan, (2 * v - 1) * width)
            const normal = norm(add(outward, norm(sub(p, centre)), 0.38))
            out.vertex(p, normal, light * (u ? 1.12 : 0.88), tint, sprayUV(spec.spray, u, v), 1)
          }
          out.quad(first, first + 2, first + 3, first + 1)
        }
        // Open fans cover about two thirds as much of a card. Spread the same
        // shoots both ways along the twig, leaving the leader's bake height alone.
        const spread = 1 - smooth(0.76, 0.96, b.t)
        // Spread the extra area mostly back along each shoot to keep the
        // crown's outline and leave the gaps between the tiers open.
        const start = add(from, dir, -(farPine ? 0.56 : 0.1) * spread * length)
        const end = add(from, dir, length * (1 + (farPine ? 0.34 : 0.12) * spread))
        if (baseOn) brush(start, end, spin, length * (0.48 + (farPine ? 0.53 : 0.13) * spread))
        if (detailOn) {
          brush(from, end, spin + Math.PI / 2, length * 0.43)
          if (hand === 1) {
            const fork = add(from, dir, length * 0.38)
            if (i % 2 === 0) limb([from, fork], 0.019, 0.008, 3)
            const bud = add(add(fork, dir, length * 0.36), side, length * 0.42)
            brush(fork, bud, spin + 0.7, length * 0.26)
          }
        }
      }
    }
  }
  // Mobile base crowns (!deep && !hero) skip inner interwhorl boughs (order 1, documented as hero
  // only) and build one slightly wider flat side branchlet per segment instead of two folded ones,
  // cutting dense-fir punch-through overdraw and base/shadow triangle load while preserving every
  // outer whorl silhouette and the trunk foot (#1193). Desktop (deep = true) is untouched.
  const phoneBase = !hero && !deep
  for (const b of tree.boughs) {
    if (sierra) {
      pineBough(b)
      continue
    }
    if (phoneBase && b.order === 1) continue
    const L = b.length
    const path = (s: number) => at(b, s)
    // Bough wood under the foliage: seen from beneath and between sprays up close.
    if (detailOn && L > 1.3 && b.t < 0.65 && b.order === 0) {
      const r0 = Math.min(0.065, 0.01 + 0.012 * L)
      limb([0, 0.45, 0.9].map(s => at(b, s)), r0, r0 * 0.25, 3)
    }
    if (spec.form === 'pine' && !baseOn) continue
    if (spec.form === 'pine') {
      // Pine limbs are open: bare wood inside, needles in dense crossed tufts toward each
      // tip and on short side twigs, so the crown is clumped with sky between clumps.
      const tuft = (root: Vec, dir: Vec, length: number, tone: number, cards: number) => {
        const path = (s: number) => add(add(root, dir, s * length), v3(0, 1, 0), 0.12 * length * s * s)
        const half = length * 0.34
        // Three cards a third of a turn apart: from any side at least one faces the eye.
        const spin = random() * Math.PI
        for (let c = 0; c < cards; c++) {
          const roll = c * Math.PI / cards
          sprayCard(path, 0, 1, s => half * (0.6 + 0.4 * Math.sin(Math.PI * (0.15 + 0.85 * s))), roll + spin,
            0.25, 2, tone, 1)
        }
      }
      // A fan of tufts at the limb's end, as a pine shoot forks into its candles.
      const endDir = tangentAt(b, 0.9)
      const flatEnd = norm(v3(endDir.x, 0, endDir.z))
      const tipLen = Math.min(1.5, L * 0.34 + 0.45)
      tuft(path(0.72), endDir, tipLen, b.tone, hero ? 3 : 2)
      for (const side of [-1, 1]) {
        const d = norm(add(turn(flatEnd, side * lerp(0.5, 0.8, random()), -0.25), endDir, 0.5))
        tuft(path(lerp(0.62, 0.72, random())), d, tipLen * lerp(0.7, 0.9, random()), b.tone * 0.95, hero ? 2 : 1)
      }
      const twigs = Math.max(1, Math.round(L / (hero ? 0.8 : 1.5)))
      for (let k = 0; k < twigs; k++) {
        const s = lerp(0.25, 0.7, (k + 0.5) / twigs)
        const flat = norm(v3(tangentAt(b, s).x, 0, tangentAt(b, s).z))
        const hand = k % 2 ? 1 : -1
        const angle = hand * lerp(0.6, 1.1, random())
        const dir = norm(v3(flat.x * Math.cos(angle) - flat.z * Math.sin(angle), lerp(0.15, 0.5, random()),
          flat.x * Math.sin(angle) + flat.z * Math.cos(angle)))
        const reach = Math.min(1.1, L * lerp(0.2, 0.32, random()))
        if (hero) limb([path(s), add(path(s), dir, reach * 0.4)], 0.018, 0.008, 3)
        tuft(add(path(s), dir, reach * 0.3), dir, reach * 1.05 + 0.4, b.tone * 0.92, hero ? 2 : 1)
      }
      continue
    }
    const n = Math.max(1, Math.round(L / segLen))
    const inner = 0.06
    const span = (1 - inner) / n
    for (let k = 0; k < n; k++) {
      // Overlap neighbours so the bough has no gaps along its length.
      const s0 = Math.max(0, inner + k * span - span * 0.3)
      const s1 = Math.min(1, inner + (k + 1) * span + span * 0.2)
      // The lowest boughs sit where a vehicle passes the trunk. Keep only their outer
      // sprays, so it brushes through foliage instead of passing through a solid core.
      const low = b.points[0].y < LOW_BOUGH
      if (low && s1 < 0.55) continue
      const cardLen = (s1 - s0) * L
      const outer = (k + 1) / n
      const mid = path((s0 + s1) / 2)
      const c = axis(mid.y)
      // Half the arc between this bough and the next one round the stem at this radius.
      const gapHalf = Math.max(0.2, Math.hypot(mid.x - c.x, mid.z - c.z) * Math.PI / whorlCount) * (b.order ? 0.7 : 1)
      // Short top boughs still need broad sprays, or the spire reads as bare wood.
      const mainHalf = Math.max(cardLen * 0.32, lerp(0.3, 0.5, smooth(0.45, 0.9, b.t)), Math.min(gapHalf * (hero ? 0.55 : 0.95), cardLen * (hero ? 0.6 : 0.9)))
      const fold = hero ? lerp(0.25, 0.55, random()) : 0.4
      if (baseOn) sprayCard(path, s0, s1, s => mainHalf * (0.6 + 0.4 * Math.sin(Math.PI * clamp01((s - s0) / (s1 - s0) * 0.85 + 0.15))),
        (b.roll - 0.5) * 0.7 + (random() - 0.5) * 0.4, fold, hero ? 3 : 2, b.tone, outer)
      const tangent = tangentAt(b, (s0 + s1) / 2)
      const flat = norm(v3(tangent.x, 0, tangent.z))
      // Side sprays reach into the gap between boughs and droop, so a bough is a deep
      // drooping mass from the side, not a flat plate seen edge on.
      const sideCount = hero ? (cardLen > 0.6 && b.t < 0.55 ? 2 : 1) : (phoneBase ? 1 : (cardLen > 0.7 ? 2 : 1))
      for (let m = 0; m < sideCount; m++) {
        const hand = (m === 0 ? 1 : -1) * (k % 2 ? 1 : -1)
        const root = path(lerp(s0, s1, lerp(0.15, 0.5, random())))
        const angle = hand * lerp(0.75, 1.2, random())
        const length = Math.max(cardLen * 0.55, lerp(0.3, 0.75, smooth(0.45, 0.9, b.t)), Math.min(2.4, gapHalf * lerp(0.95, 1.25, random()))) * (hero ? 1 : 1.15)
        // Mid sprays stay flatter: each bough reads as a tier from a distance, not a curtain.
        branchlet(root, turn(flat, angle, hero ? lerp(0.25, 0.6, random()) : lerp(0.05, 0.25, random())), length, lerp(0.15, 0.35, random()),
          hand * lerp(0.2, 0.6, random()), hero ? 0.34 : (phoneBase ? 0.52 : 0.45), b.tone * 0.92, hero && length > (deep ? 1.5 : 1.1) ? 3 : 2, phoneBase ? 2 : 3)
      }
      // A short drooping spray under each bough reaches down to the tier below, so the
      // tiers overlap into one mass instead of plates with sky between them.
      if (baseOn && !low && k === Math.min(n - 1, 1) && b.t < 0.92 && (hero ? b.roll < 0.75 : L > 0.9 && b.roll < 0.6)) {
        const root = path(lerp(s0, s1, 0.5))
        const drop = lerp(spec.spacing[0], spec.spacing[1], 1 - b.t) * lerp(1.5, 2.1, random())
        branchlet(root, turn(flat, (random() - 0.5) * 0.9, lerp(0.9, 1.4, random())), drop, 0.15,
          lerp(1.1, 1.8, random()) * (random() < 0.5 ? -1 : 1), hero ? 0.4 : 0.5, b.tone * 0.85, 2, phoneBase ? 2 : 3)
      }
      // Hero only: two dark layers of older shoots along the inside of the bough, one tipped
      // above and one below it, so looking into the crown from close by you see depth of
      // foliage, not sky between bare limbs.
      // `deep` off (phones, trees.coniferDeepCrowns) keeps the single inner layer.
      if (detailOn && deep && k === 0 && !low && L > 1.25 && b.t < 0.8) {
        const reachIn = Math.min(0.55, s1 + 0.15)
        for (const lean of [-1, 1]) {
          sprayCard(path, 0.04, reachIn, s => 0.34 * (0.6 + 0.4 * Math.sin(Math.PI * s * 2)),
            lean * lerp(0.6, 1.1, random()), 0.3, 2, b.tone * (lean > 0 ? 0.6 : 0.5), 0)
        }
      } else if (detailOn && !deep && k === 0 && !low && L > 1.2 && b.t < 0.6) {
        sprayCard(path, 0.04, Math.min(0.5, s1 + 0.1), s => 0.32 * (0.6 + 0.4 * Math.sin(Math.PI * s * 2)),
          (random() - 0.5) * 2.2, 0.3, 2, b.tone * 0.55, 0)
      }
      // Hanging curtain under the bough in the lower crown (the fir's skirt of pendulous shoots).
      if (detailOn && !low && b.t < 0.75 && (k + b.order) % 3 === 0 && cardLen > 0.35) {
        const root = path(lerp(s0, s1, 0.55))
        const length = Math.min(1.4, cardLen * lerp(0.7, 1.0, random())) * (hero ? 1 : 1.2)
        branchlet(root, turn(flat, (random() - 0.5) * 0.6, lerp(1.1, 1.9, random())), length, 0.1,
          lerp(1.2, 1.9, random()) * (random() < 0.5 ? -1 : 1), hero ? 0.32 : 0.42, b.tone * 0.8, 2)
      }
    }
  }
  // Core shell: a closed, slowly tapering cone of dense spray well inside the crown, so
  // neither the trunk nor the sky shows through the middle of a tree from any distance.
  // The sprays outside it carry the outline; this only fills the gaps between them.
  if (baseOn && spec.form !== 'pine' && !sierra) {
    const sides = hero ? 10 : 8
    const yTop = H * 0.94, yBottom = Math.max(base + 0.4, spec.form === 'krum' ? 0.4 : 1.6)
    const rings = Math.max(3, Math.round((yTop - yBottom) / (hero ? 1.4 : 2.2)))
    const share = spec.form === 'krum' ? 0.4 : 0.46
    const ringAt = (k: number) => {
      const y = lerp(yBottom, yTop, k / rings)
      // In the upper third the shell widens towards the crown's edge, where short boughs
      // leave sky between their sprays, so the spire reads as one dense mass; it closes
      // only over the last stretch instead of ending in a flat cut.
      const t = (y - base) / (H - base)
      const widen = lerp(share, 0.74, smooth(0.5, 0.85, t))
      const close = 1 - smooth(0.88, 1, k / rings) * 0.85
      return { y, r: Math.max(0.12, crownRadius(y) * widen * close), c: axis(y) }
    }
    for (let k = 0; k < rings; k++) {
      const a0 = ringAt(k), a1 = ringAt(k + 1)
      for (let j = 0; j < sides; j++) {
        const t0 = (j + (k % 2) * 0.5) / sides * Math.PI * 2, t1 = (j + 1 + (k % 2) * 0.5) / sides * Math.PI * 2
        const corner = (ring: typeof a0, t: number) => v3(ring.c.x + Math.cos(t) * ring.r, ring.y, ring.c.z + Math.sin(t) * ring.r)
        const quad = [corner(a0, t0), corner(a0, t1), corner(a1, t1), corner(a1, t0)]
        // The dense middle of a spray tile at the spray's own scale (a tile is about a metre
        // of spray by half a metre across), so the texture is not stretched into streaks.
        const faceH = a1.y - a0.y, faceW = 2 * Math.PI * (a0.r + a1.r) / 2 / sides
        const du = Math.min(0.6, faceH * 0.9), dv = Math.min(0.45, faceW * 0.9)
        const u0 = 0.15 + (0.75 - du) * random(), v0 = 0.5 - dv / 2 + (random() - 0.5) * 0.06
        // Height runs along the spray's length (u), round the crown across it (v).
        const uvs: [number, number][] = [[u0, v0], [u0, v0 + dv], [u0 + du, v0 + dv], [u0 + du, v0]]
        const ids = quad.map((p, m) => out.vertex(p, crownNormal(p), occlusion(p) * 0.92, tint,
          sprayUV(spec.spray, uvs[m][0], uvs[m][1]), SHELL_LEAF))
        out.quad(ids[0], ids[3], ids[2], ids[1])
      }
    }
  }
  // Leader: a few upright sprays round the top metre and a half.
  const top = axis(H)
  const leaderCount = hero ? 4 : 3
  for (let i = 0; i < (baseOn ? leaderCount : 0); i++) {
    const a = i / leaderCount * Math.PI * 2 + 0.4
    const from = axis(H - 1.6 + i * 0.15)
    const tip = add(top, v3(Math.cos(a) * 0.35, -0.05 * i, Math.sin(a) * 0.35))
    const path = (s: number) => v3(lerp(from.x, tip.x, s), lerp(from.y, tip.y, s), lerp(from.z, tip.z, s))
    sprayCard(path, 0, 1, s => 0.32 * Math.sin(Math.PI * (0.15 + 0.7 * s)), a, 0.2, 2, 0.7, 1)
  }

  // Bound every vertex inside the planting footprint, keeping shared anchors together.
  const p = out.position
  for (let i = 0; i < p.length; i += 3) {
    const d = Math.hypot(p[i], p[i + 2])
    if (d > spec.limit) { p[i] *= spec.limit / d; p[i + 2] *= spec.limit / d }
  }
  return out.build()
}
