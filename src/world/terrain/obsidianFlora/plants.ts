/**
 * The shapes of the native plants of Fire's obsidian country (issue #864), grown from numbers at load.
 *
 * Real relatives, and what was taken from each:
 *  - silversword: a globe of narrow, keeled, inward-curving leaves set in a close spiral, which
 *    flowers once on one tall spike of nodding heads;
 *  - horsetail: hollow jointed stems with a sheath at each joint, the joints closer together
 *    toward a blunt tip, standing in colonies from shared roots;
 *  - `ama`u: a rosette of arching fronds, coppery when young and uncurling from tight croziers;
 *  - lava field moss: a low mat, thin at its wandering edge, its top all small soft bumps.
 *
 * Metres, root at the origin. Every vertex carries `pigment` (rgb) and `flesh`:
 * x how far the wind moves it, y ember light (below 0: only in some plants, see surface.ts), z silver sheen, w soft edge.
 */
import * as T from 'three/webgpu'
import { rng } from '../noise'
import { volcanicInk as paint } from '../volcanicPalette'
import { soilTone } from './country'
import type { ObsidianKind } from './sites'

export type Tier = 0 | 1 | 2
type V = T.Vector3
/** `tilt` leans the light on a point without moving it: how a leaf shows its fold at no cost. */
interface Point { p: V; tint: T.Color; sway?: number; ember?: number; silver?: number; soft?: number; tilt?: V }

const TAU = Math.PI * 2, GOLDEN = 2.399963
const { sin, cos, PI, exp } = Math
const v3 = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
const ink = (hex: number) => new T.Color(hex)
const mixInk = (a: number, b: number, t: number) => ink(a).lerp(ink(b), Math.min(1, Math.max(0, t)))
const UP = v3(0, 1, 0)
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/**
 * Grounded Cretaceous prehistoric olive, deep moss, charcoal-olive, golden-ochre, aged rust,
 * and pale silvery-sage seed-head palette for Fire (#1700 Round 2).
 * Legacy saved Obsidian worlds (`onFire = false`) keep the warm mineral volcanicInk palette.
 */
export const CRETACEOUS_GLASS_INK = {
  deepShadow: 0x12150e,
  basaltMoss: 0x1d2515,
  sheathJade: 0x354322,
  deepForest: 0x1d2c15,
  emerald: 0x354e20,
  brightEmerald: 0x627e30,
  deepTeal: 0x1b2716,
  jadeTeal: 0x3a5224,
  vividTeal: 0x526b2d,
  brightJade: 0x768c3c,
  paleAqua: 0xaab9ab,
  // Pale-green stippled/ribbed seed heads (5..9 smaller clustered orbs tucked in ferns, #1700 Round 3).
  seedPore: 0x1d2b16,
  seedDark: 0x354d26,
  seedMid: 0x5c803d,
  seedPale: 0x8bb062,
  // Living mossy olive-green micro-tufts closely matching #1699 mossy soil streaks (< 8 cm, zero dark puddles).
  mossDeep: 0x1d3115,
  mossMid: 0x2d4d1e,
  mossTop: 0x45702c,
  // Aged rust/ochre touch for older outer fern tips and muted sage-gold flowering spire spikes.
  rustFrond: 0x6d4f25,
  deepBud: 0x28351b,
  midBloom: 0x485c2a,
  brightBloom: 0x6c823e,
  bioCyan: 0x8ea35a,
  pollenGold: 0x9eb054,
} as const

class Shape {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly pigment: number[] = []
  readonly flesh: number[] = []
  readonly index: number[] = []
  /** `ground`: the glass underfoot, from the ground's own shader, so a root is the ground's own colour. */
  constructor(readonly ground: T.Color) {}

  /** Metres over which a plant comes to the ground's mean colour toward its foot, where the shared foot (surface.ts) takes over. */
  foot = 0.17

  /**
   * A grid of `nx` by `ny` cells. `out` is the plant's own outward direction at a point: every
   * normal faces it, and `round` of the way from the surface's own normal to it, so a hundred
   * leaves take the light as one soft body and none of them flickers. `ring` joins the two ends.
   */
  patch(nx: number, ny: number, at: (u: number, v: number) => Point, out: (p: V) => V, round: number, ring = false) {
    const base = this.pos.length / 3, w = nx + 1, count = w * (ny + 1)
    const points: Point[] = [], sums = Array.from({ length: count }, () => v3(0, 0, 0))
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      points.push(this.put(at(i / nx, j / ny)))
    }
    const face = (a: number, b: number, c: number) => this.face(base, points, sums, a, b, c)
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * w + i
      face(k, k + 1, k + w + 1)
      face(k, k + w + 1, k + w)
    }
    if (ring) for (let j = 0; j <= ny; j++) {
      const a = sums[j * w], b = sums[j * w + nx]
      a.add(b); b.copy(a)
    }
    this.light(points, sums, out, round)
  }

  /** A round sheet of `6 n n` even triangles in `n` rings. `at` is given the way out, 0 to 1, and the angle. */
  disc(n: number, at: (q: number, a: number) => Point, out: (p: V) => V, round: number) {
    const base = this.pos.length / 3, points = [this.put(at(0, 0))]
    for (let k = 1; k <= n; k++) for (let i = 0; i < 6 * k; i++) points.push(this.put(at(k / n, i * TAU / (6 * k))))
    const sums = points.map(() => v3(0, 0, 0)), id = (k: number, i: number) => k ? 1 + 3 * k * (k - 1) + i % (6 * k) : 0
    for (let k = 1; k <= n; k++) for (let side = 0; side < 6; side++) for (let j = 0; j < k; j++) {
      const o = side * k + j, i = side * (k - 1) + j
      this.face(base, points, sums, id(k, o), id(k, o + 1), id(k - 1, i))
      if (j < k - 1) this.face(base, points, sums, id(k - 1, i), id(k, o + 1), id(k - 1, i + 1))
    }
    this.light(points, sums, out, round)
  }

  private put(s: Point): Point {
    this.pos.push(s.p.x, s.p.y, s.p.z)
    this.pigment.push(s.tint.r, s.tint.g, s.tint.b)
    this.flesh.push(s.sway ?? 0, s.ember ?? 0, s.silver ?? 0, s.soft ?? 0)
    return s
  }

  private face(base: number, points: Point[], sums: V[], a: number, b: number, c: number) {
    const n = points[b].p.clone().sub(points[a].p).cross(points[c].p.clone().sub(points[a].p))
    if (n.lengthSq() < 1e-16) return
    this.index.push(base + a, base + b, base + c)
    sums[a].add(n); sums[b].add(n); sums[c].add(n)
  }

  private light(points: Point[], sums: V[], out: (p: V) => V, round: number) {
    for (let k = 0; k < points.length; k++) {
      const o = out(points[k].p).normalize(), n = sums[k], tilt = points[k].tilt
      if (n.lengthSq() < 1e-16) n.copy(o)
      n.normalize()
      if (n.dot(o) < 0) n.negate()
      n.lerp(o, round)
      if (n.lengthSq() < 1e-8) n.copy(o)
      n.normalize()
      if (tilt) n.add(tilt).normalize()
      this.nor.push(n.x, n.y, n.z)
    }
  }

  build(): T.BufferGeometry {
    // The ground's colour where a plant meets it, so no foot shows as a line against the glass. No darker: the
    // shared foot shades the join by day, and after dark a dark rim is all it was (#1067).
    const foot: number[] = []
    for (let i = 0; i < this.pos.length; i += 3) {
      const t = Math.min(1, Math.max(0, (this.pos[i + 1] + 0.01) / this.foot)), k = t * t * (3 - 2 * t)
      this.ground.toArray(foot).forEach((c, j) => { this.pigment[i + j] = c + (this.pigment[i + j] - c) * k })
    }
    const geo = new T.BufferGeometry()
    geo.setIndex(this.index)
    geo.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3))
    geo.setAttribute('normal', new T.Float32BufferAttribute(this.nor, 3))
    geo.setAttribute('pigment', new T.Float32BufferAttribute(this.pigment, 3))
    geo.setAttribute('flesh', new T.Float32BufferAttribute(this.flesh, 4))
    geo.computeBoundingBox()
    geo.computeBoundingSphere()
    return geo
  }
}

/** A round stem along `path`, its radius and paint given by the way along it. */
function stem(s: Shape, sides: number, rows: readonly number[], path: (t: number) => V, radius: (t: number) => number,
  paint: (t: number, u: number) => Omit<Point, 'p'>) {
  const frames = rows.map(t => {
    const p = path(t), d = path(Math.min(1, t + 0.004)).sub(path(Math.max(0, t - 0.004))).normalize()
    const side = d.clone().cross(Math.abs(d.x) > 0.9 ? v3(0, 0, 1) : v3(1, 0, 0)).normalize()
    return { p, side, front: side.clone().cross(d).normalize(), r: radius(t), t }
  })
  const centre = new Map<V, V>()
  s.patch(sides, rows.length - 1, (u, v) => {
    const f = frames[Math.round(v * (rows.length - 1))], a = u * TAU
    const off = f.side.clone().multiplyScalar(cos(a)).addScaledVector(f.front, sin(a))
    const p = f.p.clone().addScaledVector(off, f.r)
    centre.set(p, off)
    return { p, ...paint(f.t, u) }
  }, p => centre.get(p)!.clone(), 0.35, true)
}

/**
 * The silver globe, `R` from its middle to its widest, the middle `high` above the root. Every leaf
 * leaves the heart, reaches the globe's surface and then follows it upward and in, so the tips lie
 * along the crown and none stands out from it. The lowest leaves fall outward and lie on the ground.
 */
function globe(s: Shape, tier: Tier, R: number, high: number, random: () => number, full: number, onFire: boolean) {
  const n = Math.round([132, 46, 30][tier] * full), rows = [5, 4, 2][tier], across = tier === 2 ? 1 : 2
  const width = R * [0.066, 0.12, 0.165][tier] / Math.sqrt(full)
  const middle = v3(0, high, 0)
  s.foot = 0.12
  const outward = (p: V) => p.clone().sub(middle).add(v3(0, 0.1 * R, 0))
  const c = CRETACEOUS_GLASS_INK
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n, a = i * GOLDEN, rise = Math.asin(1 - 1.62 * f)
    const out = v3(cos(a), 0, sin(a)), side = v3(-sin(a), 0, cos(a))
    const long = R * (0.9 + 0.1 * random()), curl = (0.5 + 0.35 * random()) * cos(Math.max(0, rise)), twist = (random() - 0.5) * 0.3
    const tone = 0.85 + 0.3 * random()
    // 0 for a leaf of the crown, 1 for one of the skirt; and how high it lies on those under it.
    const low = Math.min(1, Math.max(0, (0.12 - rise) / 0.45)), lie = 0.055 + 0.05 * ((i * 0.618) % 1), spread = R * (0.92 + 0.14 * ((i * 0.382) % 1))
    s.patch(across, rows, (u, v) => {
      // The middle shape has few rows: they crowd toward the tip, which is what shows as round.
      const e = u * 2 - 1, t = tier === 1 ? sin(v * PI / 2) : v, q = 0.3 + 0.7 * t
      const reach = long * (1 - (1 - q) ** 2.1), angle = rise - 0.22 * curl + curl * t * t * 1.25 * (1 - low)
      const w = width * (t < 0.6 ? 0.8 + 0.34 * t : 1.004 * Math.sqrt(Math.max(0, 1 - ((t - 0.6) / 0.4) ** 2)))
      const p = middle.clone().addScaledVector(out, cos(angle) * reach).addScaledVector(UP, sin(angle) * reach)
      if (low > 0) {
        const wide = Math.hypot(p.x, p.z) || 1, k = 1 + low * ((spread * (0.35 + 0.65 * t)) / wide - 1)
        p.x *= k; p.z *= k
      }
      const rest = lie + low * (0.1 + 0.2 * ((i * 0.271) % 1)) * (1 - t) ** 1.4 - 0.02 * t, over = p.y - rest
      p.y = rest + (over + Math.sqrt(over * over + 0.0016)) / 2 - 0.02 * low * t
      const face = p.clone().sub(middle).normalize()
      p.addScaledVector(side, e * w + twist * R * 0.35 * t * t).addScaledVector(face, w * 0.36 * (1 - e * e) - w * 0.2)
      const leafTint = onFire
        ? mixInk(c.deepTeal, c.vividTeal, 0.06 + 0.68 * t + 0.2 * Math.abs(e) * (0.3 + 0.7 * t))
          .lerp(ink(c.paleAqua), 0.16 * t * t * t)
          .multiplyScalar(tone * (0.56 + 0.44 * smooth(0.05, high + 0.7 * R, p.y)))
          .lerp(s.ground, low * (0.88 - 0.3 * t))
        : mixInk(paint.basalt, paint.patina, 0.02 + 0.76 * t + 0.24 * Math.abs(e) * (0.3 + 0.7 * t))
          .multiplyScalar(tone * (0.5 + 0.5 * smooth(0.05, high + 0.7 * R, p.y)))
          .lerp(s.ground, low * (0.95 - 0.3 * t))
      return {
        p, tint: leafTint,
        sway: 0.04 * t * (p.y / (2 * R)), silver: (0.2 + 0.4 * t) * (1 - 0.8 * low), soft: 0.12 * t * (1 - low),
        // Each leaf is folded along its middle, and the light shows it.
        tilt: tier === 2 ? undefined : side.clone().multiplyScalar((tier ? -0.24 : -0.62) * e * Math.min(1, 3 * (1 - t))),
      }
    }, outward, 0.4)
  }
  // The shaded heart between the leaves: a dome that goes straight down into the ground.
  const down = [6, 3, 3][tier]
  s.patch([10, 7, 6][tier], down, (u, t) => {
    const a = u * TAU, b = Math.min(1, t * down / (down - 1)) * PI / 2, wide = R * [0.6, 0.62, 0.66][tier] * sin(b)
    const y = t >= 1 ? -0.12 : 0.04 + (high + R * 0.42) * cos(b)
    const heartHex = onFire ? [c.deepShadow, c.basaltMoss, c.deepTeal][tier] : [paint.basalt, paint.ironwood, paint.umber][tier]
    return { p: v3(cos(a) * wide, y, sin(a) * wide),
      tint: ink(heartHex).lerp(s.ground, Math.min(1, t * t * 1.05)).multiplyScalar(0.8),
      // Glowing core deep behind the leaves, dying out before reaching the ground.
      ember: -0.5 * COAL_LIGHT[tier] * exp(-(((b / (PI / 2) - 0.6) / 0.15) ** 2)) * Math.max(0, cos(2 * a - 1.8)) ** 2 * (t < 1 ? 1 : 0),
    }
  }, p => v3(p.x, 0.7 * Math.max(0, p.y) + 0.02, p.z), 0.4, true)
}

function spire(s: Shape, tier: Tier, random: () => number, onFire: boolean) {
  globe(s, tier, onFire ? 0.52 : 0.6, 0.2, random, onFire ? 0.72 : 0.75, onFire)
  const c = CRETACEOUS_GLASS_INK
  const H = onFire ? 3.15 : 3.32
  const path = (t: number) => v3(0.24 * t * t + 0.035 * sin(t * 5), 0.12 + (H - 0.12) * t, 0.09 * sin(t * 2.6) * t)
  stem(s, [7, 5, 3][tier], [[0, 0.12, 0.26, 0.45, 0.65, 0.85, 1], [0, 0.26, 0.6, 1], [0, 0.4]][tier], path,
    t => (onFire ? 0.042 : 0.06) * (1 - t) ** 0.7 + 0.010, t => ({
      tint: onFire ? mixInk(c.deepForest, c.deepBud, t * 1.4) : mixInk(paint.ash, paint.oxblood, t * 1.8),
      sway: 0.3 * t * t, silver: 0.4 * (1 - t),
    }))
  const FROM = onFire ? 0.28 : 0.2
  /** Slender tapering raceme on Fire (#1700 Round 3); legacy Obsidian keeps its fuller spindle. */
  const swell = (f: number) => onFire
    ? 0.012 + 0.112 * sin(PI * (0.12 + 0.88 * f)) ** 0.8 * (1 - 0.60 * f)
    : 0.016 + 0.235 * sin(PI * (0.13 + 0.87 * f)) ** 0.7 * (1 - 0.5 * f)
  const wayUp = (f: number) => FROM + (1 - FROM) * f
  /** Upper flowers open into luminous sage-gold & cyan tips on Fire, amber on legacy Obsidian. */
  const rose = (f: number, k: number) => onFire
    ? mixInk(c.deepBud, c.midBloom, k).lerp(mixInk(c.brightBloom, c.bioCyan, k), smooth(0.45, 0.8, f))
    : mixInk(paint.oxblood, paint.copper, k).lerp(mixInk(paint.rust, paint.amber, k), smooth(0.52, 0.8, f))
  // The head's own body: the shade between the flowers near by, and the whole rough spindle far off.
  const around = [9, 10, 9][tier], along = [10, 12, 13][tier], rough = Array.from({ length: around * 14 }, () => random())
  s.patch(around, along, (u, f) => {
    const i = Math.round(u * around) % around, j = Math.round(f * along), k = rough[j * around + i]
    const a = u * TAU, cPos = path(wayUp(f))
    const r = swell(f) * (tier === 2 ? (onFire ? 0.94 + 0.22 * k : 0.98 + 0.42 * k) : tier ? 0.9 + 0.12 * k : 0.88) * (f <= 0 || f >= 1 ? 0.15 : 1)
    return {
      p: cPos.add(v3(cos(a) * r, 0, sin(a) * r)), tint: rose(f, tier ? 0.12 + 0.7 * k : 0.15 + 0.3 * k),
      sway: 0.3 * wayUp(f) ** 2, soft: 0.4,
    }
  }, p => v3(p.x - 0.08, 0.1, p.z), 0.45, true)
  if (tier === 2) return
  // On Fire, finer florets stay tightly seated into the slender rachis (zero floating lumps at outline, #1700 Round 3).
  const n = tier ? (onFire ? 56 : 62) : (onFire ? 210 : 250), nv = 3
  for (let i = 0; i < n; i++) {
    const f = 0.99 * (i + 0.5) / n, a = i * GOLDEN + 0.5 * random(), t = wayUp(f)
    const stands = !onFire && random() < 0.14
    const proud = onFire
      ? 0.70 + 0.16 * random()
      : stands ? 1.22 + 0.2 * random() : 0.88 + 0.2 * random()
    const size = (onFire ? (tier ? 0.064 : 0.046) : (tier ? 0.118 : 0.083)) * (1 - 0.58 * f) * (0.82 + 0.36 * random())
    const face = v3(cos(a), 0.1 - 0.6 * (1 - f) * random(), sin(a)).normalize()
    const side = face.clone().cross(UP).normalize(), top = side.clone().cross(face)
    const at = path(t).addScaledVector(v3(cos(a), 0, sin(a)), swell(f) * proud)
    const shade = random(), bud = Math.max(0, (f - 0.7) / 0.3)
    const rows = tier || stands ? nv : nv - 1
    s.patch(!tier && bud > 0 ? 6 : 8, rows, (u, along) => {
      const v = along * rows / nv
      const b = u * TAU, turn = v * PI * 0.8, r = size * sin(turn) * (1 + 0.07 * cos(b * 5) * (1 - bud))
      const out = size * (0.85 * cos(turn) - 0.5 * (1 - bud) * (1 - v) ** 4)
      return {
        p: at.clone().addScaledVector(side, cos(b) * r).addScaledVector(top, sin(b) * r).addScaledVector(face, out),
        tint: rose(f, 0.12 + 0.55 * shade + 0.3 * sin(turn) - 0.25 * bud).lerp(ink(onFire ? c.pollenGold : paint.brass), v < 0.2 && !tier ? 0.45 * (1 - bud) : 0),
        sway: 0.3 * t * t, soft: 0.5,
      }
    }, p => p.clone().sub(at).addScaledVector(face, size * 0.35), tier ? 0.8 : 0.3, true)
  }
}

/** How strong a ring's light is in each shape, before surface.ts cubes it: fewer rings on thicker stems, as much light in all. */
const REED_LIGHT = [1, 1.118, 0.676]
/** The same for the coals in a globe's heart, which the wider leaves of the far shapes hide more or less of. */
const COAL_LIGHT = [1, 1.095, 0.86]
/** And for the tips of a fern's fronds. */
const FERN_LIGHT = [0.9, 1.06, 0.795]

/** Five jointed stems from one root, out of a dark ragged sheath of the stems before them. */
function reed(s: Shape, tier: Tier, random: () => number, onFire: boolean) {
  const c = CRETACEOUS_GLASS_INK
  for (let i = 0; i < 5; i++) {
    const a = i * TAU / 5 + 0.7 * random(), root = 0.1 + 0.13 * random()
    const high = 2 * (i === 0 ? 1 : 0.62 + 0.3 * random()), bow = 0.12 + 0.2 * random(), turn = a + (random() - 0.5) * 1.3
    const path = (t: number) => v3(cos(a) * root + cos(turn) * bow * t * t, -0.27 + (high + 0.12) * t, sin(a) * root + sin(turn) * bow * t * t)
    // Joints, closer together toward the tip.
    const joints = [0.16, 0.33, 0.48, 0.61, 0.72, 0.81, 0.885].map(t => t + 0.012 * (random() - 0.5))
    const near = (t: number) => joints.reduce((d, j) => Math.min(d, Math.abs(t - j)), 1)
    const thick = [1, 1.25, 1.8][tier]
    const radius = (t: number) => {
      if (t >= 0.999) return 0.004
      const taper = 0.036 * (1 - 0.42 * t) * thick
      return t > 0.93 ? taper * 1.3 : taper * (1 + 0.24 * exp(-((near(t) / 0.012) ** 2)))
    }
    // Near and middle canes begin just under the ground: the rest of the root is never seen.
    const rows = tier === 0 ? [...joints.flatMap(j => [j - 0.026, j, j + 0.026]), 0.93, 0.965, 1]
      : tier === 1 ? [...joints.filter((_, k) => k % 2 === 0).flatMap(j => [j - 0.03, j, j + 0.03]), 0.95, 1]
        : [0, joints[2], (joints[2] + joints[5]) / 2, joints[5], 1]
    stem(s, [8, 5, 3][tier], rows, path, radius, t => {
      const joint = tier === 2 ? 0 : exp(-((near(t) / 0.016) ** 2))
      const tint = onFire ? mixInk(c.deepForest, c.emerald, 0.15 + 0.78 * t) : mixInk(paint.ironwood, paint.bronze, 0.1 + 0.8 * t)
      if (joint > 0.05) tint.lerp(ink(onFire ? c.bioCyan : paint.ember), 0.5 * joint)
      if (t > 0.92) tint.lerp(ink(onFire ? c.brightJade : paint.copper), 0.7)
      tint.lerp(s.ground, Math.max(0, 1 - t / 0.16))
      // Seven rings near by, four from the middle shape on and two far off, in the same places and as much light in all.
      const lit = tier === 2 ? (t === joints[2] || t === joints[5] ? 1 : 0) : exp(-((near(t) / 0.0205) ** 2))
      return { tint, sway: 0.24 * t * t * high * 0.5, ember: REED_LIGHT[tier] * lit, soft: 1 }
    })
  }
  // Old growth, broken off at the height of a hand.
  if (tier === 2) {
    const teeth = 6, torn = Array.from({ length: teeth }, () => random()), wander = random() * TAU
    s.patch(teeth, 2, (u, v) => {
      const i = Math.round(u * teeth) % teeth, a = i * TAU / teeth, row = Math.round(v * 2), tip = i % 2 ? 0.14 + 0.13 * torn[i] : 0.09 + 0.04 * torn[i]
      const wide = [0.42, 0.31, 0.2][row] * (1 + 0.12 * sin(2 * a + wander)) + (row === 2 ? 0.09 * torn[i] : 0)
      return {
        p: v3(cos(a) * wide, [-0.08, 0.08, tip][row], sin(a) * wide),
        tint: onFire
          ? [ink(c.deepShadow), ink(c.basaltMoss), mixInk(c.deepForest, c.sheathJade, torn[i])][row]
          : [ink(paint.coal), ink(paint.basalt), mixInk(paint.ironwood, paint.bark, torn[i])][row],
        soft: 0.3,
      }
    }, p => v3(p.x, 0.25, p.z), 0.35, true)
    return
  }
  // A low heap closes the middle, and torn blades stand round it, each with its own fold and its own light.
  s.patch([10, 7][tier], 2, (u, v) => {
    const a = u * TAU, wide = [0, 0.2, 0.31][Math.round(v * 2)]
    return { p: v3(cos(a) * wide, [0.13, 0.11, 0][Math.round(v * 2)], sin(a) * wide), tint: ink(onFire ? c.deepShadow : paint.coal) }
  }, p => v3(p.x, 0.2, p.z), 0.3, true)
  const blades = 24
  for (let i = 0; i < blades; i++) {
    const a = (i + 0.5 * random()) * TAU / blades, foot = i % 3 ? 0.26 + 0.03 * random() : 0.17 + 0.05 * random()
    const high = (i % 2 ? 0.13 : 0.19) + 0.09 * random(), half = 0.075 + 0.03 * random(), splay = 0.06 * random() - 0.05, skew = 0.09 * (random() - 0.5)
    const out = v3(cos(a), 0, sin(a)), side = v3(-sin(a), 0, cos(a)), old = random(), face = a + 1.1 * (random() - 0.5)
    s.patch(2, tier ? 1 : 2, (u, t) => {
      const e = u * 2 - 1, w = half * (1 - t) * (1 + 0.5 * t)
      return {
        p: out.clone().multiplyScalar(foot + splay * t + 0.4 * w * (1 - Math.abs(e))).addScaledVector(side, e * w + skew * t * t).add(v3(0, -0.03 + (high + 0.03) * t, 0)),
        tint: onFire
          ? mixInk(c.basaltMoss, c.sheathJade, (0.25 + 0.6 * old) * t + 0.15 * old)
          : mixInk(paint.basalt, paint.ash, (0.25 + 0.6 * old) * t + 0.15 * old),
        soft: 0.2,
      }
    }, () => v3(cos(face), 0.35, sin(face)), 0.3)
  }
}

function fern(s: Shape, tier: Tier, random: () => number, onFire: boolean) {
  const c = CRETACEOUS_GLASS_INK
  const settle = onFire
    ? (col: T.Color, t: number) => col.multiplyScalar(0.88).lerp(s.ground, 1 - 0.88 * smooth(0.03, 0.42, t))
    : (col: T.Color, t: number) => col.multiplyScalar(0.62).lerp(s.ground, 1 - 0.78 * smooth(0.05, 0.8, t))
  /** The last leaflets of each frond hold a subtle glowing tip after dark. */
  const lit = (t: number) => FERN_LIGHT[tier] * smooth(0.84, 0.96, t)
  const fronds = 8
  for (let i = 0; i < fronds; i++) {
    const a = i * TAU / fronds + 0.35 * (random() - 0.5), long = 0.55 * (0.82 + 0.18 * random()), high = 0.47 * (0.75 + 0.45 * random())
    const dir = v3(cos(a), 0, sin(a)), side = v3(-sin(a), 0, cos(a)), young = random()
    // Up from the crack, over, and down at the tip.
    const spine = (t: number) => dir.clone().multiplyScalar(long * t ** 1.05 + 0.02).add(v3(0, -0.05 + high * 1.16 * sin(PI * 0.66 * t ** 0.8) * (1 - 0.18 * t), 0))
    const leafColour = (t: number, e: number) => onFire
      ? settle(
          mixInk(c.deepTeal, c.emerald, 0.12 + 0.55 * young + 0.28 * t)
            .lerp(ink(c.rustFrond), i % 4 === 0 ? 0.28 * t : 0)
            .lerp(ink(c.brightJade), 0.10 + 0.45 * e),
          t,
        )
      : settle(mixInk(paint.ironwood, paint.rust, 0.1 + 0.6 * young + 0.25 * t).lerp(ink(paint.brass), 0.04 + 0.5 * e), t)
    const up = (p: V) => v3(p.x * 0.6, 0.75, p.z * 0.6)
    const reach = (t: number) => 0.2 * sin(PI * (0.2 + 0.77 * t)) ** 0.75
    if (tier === 2) {
      // Slim arching fronds with a notched edge, so far off it is still a star and not a flower.
      s.patch(2, 6, (u, t) => {
        const e = u * 2 - 1
        const w = t >= 1 ? 0 : reach(t) * (Math.round(t * 6) % 2 ? 0.44 : 0.22)
        return { p: spine(t).addScaledVector(side, e * w).add(v3(0, -0.3 * Math.abs(e) * w, 0)), tint: leafColour(t, 0.7 * Math.abs(e)), sway: 0.1 * t, soft: 0.8, ember: lit(t) }
      }, up, 0.5)
      continue
    }
    s.patch(1, tier ? 4 : 7, (u, t) => ({
      p: spine(t).addScaledVector(side, (u - 0.5) * 0.024 * (1 - 0.7 * t)),
      tint: onFire ? settle(mixInk(c.deepForest, c.jadeTeal, t), t) : settle(mixInk(paint.oxblood, paint.copper, t), t),
      sway: 0.1 * t,
    }), up, 0.5)
    const pairs = tier ? 9 : 15
    for (let k = 0; k < pairs; k++) for (const hand of [-1, 1]) {
      const t = 0.07 + 0.91 * (k + 0.5) / pairs, root = spine(t), len = reach(t)
      const along = spine(Math.min(1, t + 0.02)).sub(spine(t - 0.02)).normalize()
      const wide = long * (tier ? 0.082 : 0.049) * (1 - 0.3 * t)
      s.patch(2, tier ? 1 : 2, (u, v) => {
        const e = u * 2 - 1, w = wide * (1 - v * v) * (0.8 + 0.5 * v)
        const p = root.clone().addScaledVector(side, hand * len * v).addScaledVector(along, len * 0.3 * v * v + e * w)
        p.y -= len * 0.34 * v * v + wide * 0.35 * Math.abs(e) * (1 - v)
        return { p, tint: leafColour(t, 0.25 + 0.75 * v * v), sway: 0.1 * t, soft: 0.5 + 0.5 * v, ember: lit(t) * v }
      }, up, 0.5)
    }
  }
  // Young fronds, still curled.
  for (let i = 0; i < [3, 2, 0][tier]; i++) {
    const a = i * 2.3 + 0.8, high = 0.42 + 0.16 * random(), dir = v3(cos(a), 0, sin(a)), coil = 0.07, bend = 0.62
    const path = (t: number) => {
      if (t < bend) { const q = t / bend; return dir.clone().multiplyScalar(0.05 + 0.05 * q * q).add(v3(0, -0.05 + (high + 0.05) * q, 0)) }
      const q = (t - bend) / (1 - bend), turn = q * TAU * 1.35, r = coil * (1 - 0.72 * q)
      return dir.clone().multiplyScalar(0.1 + coil - r * cos(turn)).add(v3(0, high + r * sin(turn), 0))
    }
    const count = [20, 14, 6][tier]
    stem(s, [5, 4, 3][tier], Array.from({ length: count + 1 }, (_, k) => k / count), path,
      t => (tier === 2 ? 0.026 : 0.019) * (1 - 0.55 * t), t => ({
        tint: onFire ? settle(mixInk(c.emerald, c.bioCyan, 0.15 + 0.85 * t), t) : settle(mixInk(paint.rust, paint.ember, 0.1 + 0.9 * t), t),
        sway: 0.05 * t, soft: 0.8,
      }))
  }
}

/**
 * One low mat of cushions, crowded into round lobes at its edge, with a few single tufts just outside it. The cushions
 * come down together and lie level with the ground where they already have its colour and its light. A mat that still
 * stood 7 cm high there showed as a plate with a rim round every cushion (#1093).
 */
function moss(s: Shape, tier: Tier, random: () => number, onFire: boolean) {
  const c = CRETACEOUS_GLASS_INK
  // Its rim is the ground's colour already, and must not be darker than it.
  s.foot = 0.02
  const wave = random() * TAU
  // On Fire, scatter 7 small irregular mossy-olive cushion tufts (< 7 cm high) with open soil between them
  // instead of a single solid disc so moss never reads as a dark puddle on #1699 mossy loam (#1700 Round 3).
  if (onFire) {
    const tufts = [
      { x: 0.02, z: -0.04, r: 0.17, h: 0.058 },
      { x: 0.34, z: 0.18, r: 0.15, h: 0.052 },
      { x: -0.31, z: 0.22, r: 0.16, h: 0.055 },
      { x: 0.14, z: -0.38, r: 0.14, h: 0.048 },
      { x: -0.36, z: -0.24, r: 0.14, h: 0.050 },
      { x: 0.42, z: -0.21, r: 0.12, h: 0.044 },
      { x: -0.05, z: 0.44, r: 0.13, h: 0.046 },
    ] as const
    const rings = [5, 4, 3][tier]
    for (let k = 0; k < tufts.length; k++) {
      const tuft = tufts[k]
      const ph = wave + k * 1.7
      const edgeAt = (a: number) => tuft.r * (0.82 + 0.22 * sin(2 * a + ph) + 0.14 * cos(3 * a - ph * 0.7))
      s.disc(rings, (q, a) => {
        const edge = edgeAt(a), under = q === 1, t = under ? 1 : q * rings / (rings - 1), r = under ? edge + 0.04 : t * edge
        const px = tuft.x + cos(a) * r, pz = tuft.z + sin(a) * r
        const dome = Math.max(0, 1 - t * t)
        const bump = 0.72 + 0.28 * sin(14 * px + ph) * cos(14 * pz - ph)
        const y = under ? -0.05 : tuft.h * dome * (0.75 + 0.25 * bump)
        const ground = 1 - smooth(0.004, 0.022, y)
        const tint = mixInk(c.mossDeep, c.mossTop, dome * (0.55 + 0.45 * bump))
          .lerp(mixInk(c.mossMid, c.mossTop, bump), 0.35 * dome)
          .lerp(s.ground, ground)
        return {
          p: v3(px, y, pz), tint,
          soft: 0.18 * (1 - ground),
          tilt: v3(0, 3.5 * ground, 0),
        }
      }, p => v3((p.x - tuft.x) * 0.4, 0.8, (p.z - tuft.z) * 0.4), 0.2)
    }
    return
  }
  const LOBES = 9, BUMPS = 38
  const lobes = Array.from({ length: LOBES }, (_, i) => {
    // Broad and small ones by turns, so the edge is scalloped and not a gear.
    const a = (i + 0.8 * random()) * TAU / LOBES
    const wide = 0.08 + 0.17 * random() ** 1.5
    const out = 0.76 - wide - 0.17 * random()
    return { x: cos(a) * out, z: sin(a) * out, wide, high: 0.65 + 0.35 * random() }
  })
  /** Metres from the middle to the edge that shows: a round heart plus the lobes outside it. */
  const rim = (a: number) => lobes.reduce((far, l) => {
    const along = l.x * cos(a) + l.z * sin(a), off = l.x * sin(a) - l.z * cos(a)
    return Math.max(far, along + Math.sqrt(Math.max(0, l.wide * l.wide - off * off)))
  }, 0.5 + 0.04 * sin(2 * a + wave) + 0.03 * sin(3 * a - wave))
  const bumps = [...lobes, ...Array.from({ length: BUMPS }, (_, i) => {
    const a = i * GOLDEN + 0.5 * random(), r = 0.92 * Math.sqrt((i + 0.4 + 0.3 * random()) / BUMPS) * rim(a)
    return { x: cos(a) * r, z: sin(a) * r, wide: 0.09 + 0.07 * random(), high: 0.6 + 0.4 * random() }
  })]
  /** Round (x, z), `n` rings: the last but one is the edge that shows, and the last lies `dive` further out under the ground. */
  const mat = (n: number, x: number, z: number, edgeAt: (a: number) => number, dive: number, lift: (t: number, x: number, z: number, inside: number) => [number, number]) =>
    s.disc(n, (q, a) => {
      const edge = edgeAt(a), under = q === 1, t = under ? 1 : q * n / (n - 1), r = under ? edge + dive : t * edge
      const p = v3(x + cos(a) * r, 0, z + sin(a) * r), [y, bump] = lift(t, p.x, p.z, edge - r)
      p.y = under ? -1.2 * dive : y
      // Moss as far as it stands up, and the ground where it lies down to it: cushions keep their colour, hollows lose it.
      const shift = smooth(0.5, 1, t + 0.16 * sin(7 * p.x + 5 * p.z + wave))
      const ground = 1 - smooth(0.002, 0.034, p.y)
      const tint = mixInk(paint.basalt, paint.sage, bump).lerp(mixInk(paint.ironwood, paint.bronze, bump), 0.85 * shift).lerp(s.ground, ground)
      return {
        p, tint,
        soft: 0.25 * (1 - ground), tilt: v3(0, 4 * ground, 0),
      }
    }, p => v3((p.x - x) * 0.4, 0.6, (p.z - z) * 0.4), 0.15)
  mat([14, 9, 6][tier], 0, 0, rim, 0.1, (t, x, z, inside) => {
    let bump = 0
    for (const b of bumps) bump = Math.max(bump, b.high * Math.max(0, 1 - ((x - b.x) ** 2 + (z - b.z) ** 2) / (b.wide * b.wide)))
    const round = Math.sqrt(bump)
    return [(0.05 + 0.055 * (1 - t * t) + [0.085, 0.08, 0.06][tier] * round) * smooth(0, 0.21, inside), round]
  })
  // Four detached tufts in the bays of the edge: small islands out from the mat, still inside MOSS_COVERS.
  for (let i = 0; i < 4; i++) {
    const a = Array.from({ length: 12 }, (_, k) => (i + k / 12) * TAU / 4).reduce((best, at) => rim(at) < rim(best) ? at : best)
    const wide = 0.055 + 0.035 * random(), out = Math.min(0.77 - wide, rim(a) + 0.55 * wide + 0.05 * random())
    mat([4, 2, 2][tier], cos(a) * out, sin(a) * out, () => wide, 0.06, t => [0.8 * wide * (1 - smooth(0.1, 1, t)), 0.88 - 0.38 * t])
  }
}

/** Calibrated night-glow weight for Fire clustered pale-green seed heads across LOD tiers 0..2. */
const SEED_LIGHT = [1, 1.06, 1.16]

/**
 * Clustered smaller pale-green ribbed/stippled seed heads (7 orbs per cluster, readable from 5 m)
 * rising on slender stalks out of a mossy-olive basal collar, tucked between ferns (#1700 Round 3).
 * Strictly inside OBSIDIAN_SHAPE.globe.
 */
function seedHeads(s: Shape, tier: Tier, random: () => number) {
  const c = CRETACEOUS_GLASS_INK
  s.foot = 0.12
  // Basal mossy-olive leaf collar hugging the ground around the stalks.
  const leaves = [24, 14, 9][tier], rows = [4, 3, 2][tier]
  for (let i = 0; i < leaves; i++) {
    const a = i * GOLDEN + 0.18 * random(), out = v3(cos(a), 0, sin(a)), side = v3(-sin(a), 0, cos(a))
    const long = 0.32 + 0.15 * random(), arch = 0.18 + 0.13 * random(), width = [0.048, 0.062, 0.076][tier]
    const tone = 0.84 + 0.28 * random()
    const aged = i % 5 === 0
    s.patch(tier === 2 ? 1 : 2, rows, (u, v) => {
      const e = u * 2 - 1, w = width * sin(PI * (0.12 + 0.88 * v))
      const p = out.clone().multiplyScalar(0.04 + long * v)
        .addScaledVector(UP, -0.05 + arch * sin(PI * 0.78 * v) - 0.04 * v * v)
        .addScaledVector(side, e * w)
      const tint = (aged ? mixInk(c.deepForest, c.sheathJade, 0.25 + 0.65 * v) : mixInk(c.deepForest, c.emerald, 0.2 + 0.8 * v))
        .multiplyScalar(tone * (0.72 + 0.28 * smooth(0, 0.22, p.y)))
        .lerp(s.ground, (1 - v) * 0.35)
      return { p, tint, sway: 0.04 * v, soft: 0.2 * v }
    }, p => v3(p.x * 0.7, 0.85, p.z * 0.7), 0.45)
  }
  // 7 smaller pale-green ribbed/stippled seed heads (5..9 per cluster) at staggered heights on dark stalks.
  const orbs = [
    { x: 0.01, y: 0.70, z: -0.02, r: 0.112, lit: true },
    { x: 0.20, y: 0.59, z: 0.11, r: 0.098, lit: true },
    { x: -0.19, y: 0.56, z: 0.13, r: 0.094, lit: true },
    { x: 0.06, y: 0.51, z: -0.21, r: 0.090, lit: false },
    { x: -0.21, y: 0.45, z: -0.13, r: 0.084, lit: false },
    { x: 0.22, y: 0.43, z: -0.12, r: 0.082, lit: false },
    { x: -0.02, y: 0.40, z: 0.23, r: 0.078, lit: false },
  ] as const
  const uSegs = [16, 10, 6][tier], vSegs = [8, 6, 4][tier]
  for (let k = 0; k < orbs.length; k++) {
    const o = orbs[k]
    const headBase = v3(o.x, o.y - o.r * 0.80, o.z)
    const stalkPath = (t: number) => v3(
      o.x * (0.20 * t + 0.80 * t * t),
      -0.06 + (headBase.y + 0.06) * t,
      o.z * (0.20 * t + 0.80 * t * t),
    )
    stem(s, [5, 4, 3][tier], [0, 0.38, 0.74, 1], stalkPath, t => 0.015 * (1 - 0.35 * t), t => ({
      tint: mixInk(c.basaltMoss, c.sheathJade, t).lerp(s.ground, Math.max(0, 1 - t * 3)),
      sway: 0.06 * t * t,
    }))
    const centre = v3(o.x, o.y, o.z)
    s.patch(uSegs, vSegs, (u, v) => {
      const a = u * TAU, b = (0.04 + 0.92 * v) * PI
      // 8 sculpted longitudinal ribs + stippled pores so texture reads cleanly from 5 m away.
      const rib = 0.5 + 0.5 * cos(a * 8 + k * 1.1)
      const stipple = 0.5 + 0.5 * sin(a * 8 + k * 1.7) * cos(b * 6 - k * 1.3)
      const rad = o.r * (0.86 + 0.11 * rib + 0.08 * stipple)
      const dir = v3(sin(b) * cos(a), cos(b), sin(b) * sin(a))
      const tangent = v3(-sin(a), 0, cos(a))
      const p = centre.clone().addScaledVector(dir, rad)
      const topShare = smooth(-0.6, 0.75, dir.y)
      const groove = (1 - rib) * 0.65 + (1 - stipple) * 0.35
      // Crisp pale-green ribbed heads with dark olive-moss grooves (zero white balloon look).
      const tint = mixInk(c.seedDark, c.seedMid, topShare * (0.55 + 0.45 * rib))
        .lerp(ink(c.seedPale), smooth(0.28, 0.88, topShare) * (0.35 + 0.65 * rib))
        .lerp(ink(c.seedPore), smooth(0.55, 0.96, groove) * 0.58)
      const ember = o.lit
        ? -0.16 * SEED_LIGHT[tier] * smooth(0.22, 0.72, sin(b))
        : 0
      return {
        p, tint,
        sway: 0.065 * (o.y / 0.72),
        silver: 0.08 * topShare * rib,
        soft: 0.32 * topShare,
        ember,
        tilt: tier === 2 ? undefined : tangent.multiplyScalar(-0.35 * sin(a * 8 + k * 1.1) * sin(b)),
      }
    }, p => p.clone().sub(centre), 0.55, true)
  }
}

/** Fire (`onFire = true`) grows grounded Cretaceous olive, moss, and pale seed-head flora (#1700 Round 2); legacy Obsidian keeps mineral tones. */
export function growPlant(kind: ObsidianKind, tier: Tier, onFire = true): T.BufferGeometry {
  const s = new Shape(soilTone(onFire)), random = rng(86400 + kind.length * 31 + kind.charCodeAt(0))
  if (kind === 'globe') {
    if (onFire) seedHeads(s, tier, random)
    else globe(s, tier, 0.6, 0.22, random, 1, false)
  } else if (kind === 'spire') spire(s, tier, random, onFire)
  else if (kind === 'reed') reed(s, tier, random, onFire)
  else if (kind === 'fern') fern(s, tier, random, onFire)
  else moss(s, tier, random, onFire)
  return s.build()
}
