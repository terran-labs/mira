/**
 * The shapes of Obsidian's native plants (issue #864), grown from numbers at load.
 *
 * Real relatives, and what was taken from each:
 *  - silversword: a globe of narrow, keeled, inward-curving leaves set in a close spiral, which
 *    flowers once on one tall spike of nodding heads;
 *  - horsetail: hollow jointed stems with a sheath at each joint, the joints closer together
 *    toward a blunt tip, standing in colonies from shared roots;
 *  - `ama`u: a rosette of arching fronds, coppery when young and uncurling from tight croziers;
 *  - lava field moss: deep soft cushions that merge into one another.
 *
 * Metres, root at the origin. Every vertex carries `pigment` (rgb) and `flesh`:
 * x how far the wind moves it, y ember light, z silver sheen, w soft edge.
 */
import * as T from 'three/webgpu'
import { rng } from '../noise'
import type { ObsidianKind } from './sites'

export type Tier = 0 | 1 | 2
type V = T.Vector3
interface Point { p: V; tint: T.Color; sway?: number; ember?: number; silver?: number; soft?: number }

const TAU = Math.PI * 2, GOLDEN = 2.399963
const { sin, cos, PI, exp } = Math
const v3 = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
const ink = (hex: number) => new T.Color(hex)
const mixInk = (a: number, b: number, t: number) => ink(a).lerp(ink(b), Math.min(1, Math.max(0, t)))
const UP = v3(0, 1, 0)
/** The glass underfoot, so a root is the ground's own colour. */
const GROUND = 0x2c2539

class Shape {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly pigment: number[] = []
  readonly flesh: number[] = []
  readonly index: number[] = []

  /**
   * A grid of `nx` by `ny` cells. `out` is the plant's own outward direction at a point: every
   * normal faces it, and `round` of the way from the surface's own normal to it, so a hundred
   * leaves take the light as one soft body and none of them flickers. `ring` joins the two ends.
   */
  patch(nx: number, ny: number, at: (u: number, v: number) => Point, out: (p: V) => V, round: number, ring = false) {
    const base = this.pos.length / 3, w = nx + 1, count = w * (ny + 1)
    const points: V[] = [], sums = Array.from({ length: count }, () => v3(0, 0, 0))
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const s = at(i / nx, j / ny)
      points.push(s.p)
      this.pos.push(s.p.x, s.p.y, s.p.z)
      this.pigment.push(s.tint.r, s.tint.g, s.tint.b)
      this.flesh.push(s.sway ?? 0, s.ember ?? 0, s.silver ?? 0, s.soft ?? 0)
    }
    const ab = v3(0, 0, 0), ac = v3(0, 0, 0)
    const face = (a: number, b: number, c: number) => {
      ab.subVectors(points[b], points[a]); ac.subVectors(points[c], points[a])
      const n = ab.cross(ac)
      if (n.lengthSq() < 1e-16) return
      this.index.push(base + a, base + b, base + c)
      sums[a].add(n); sums[b].add(n); sums[c].add(n)
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * w + i
      face(k, k + 1, k + w + 1)
      face(k, k + w + 1, k + w)
    }
    if (ring) for (let j = 0; j <= ny; j++) {
      const a = sums[j * w], b = sums[j * w + nx]
      a.add(b); b.copy(a)
    }
    for (let k = 0; k < count; k++) {
      const o = out(points[k]).normalize(), n = sums[k]
      if (n.lengthSq() < 1e-16) n.copy(o)
      n.normalize()
      if (n.dot(o) < 0) n.negate()
      n.lerp(o, round)
      if (n.lengthSq() < 1e-8) n.copy(o)
      n.normalize()
      this.nor.push(n.x, n.y, n.z)
    }
  }

  build(): T.BufferGeometry {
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
 * along the crown and none stands out from it.
 */
function globe(s: Shape, tier: Tier, R: number, high: number, random: () => number, full: number) {
  const n = Math.round([132, 64, 30][tier] * full), rows = [5, 3, 2][tier], across = tier === 2 ? 1 : 2
  const width = R * [0.066, 0.098, 0.165][tier] / Math.sqrt(full)
  const middle = v3(0, high, 0)
  const outward = (p: V) => p.clone().sub(middle).add(v3(0, 0.1 * R, 0))
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n, a = i * GOLDEN, rise = Math.asin(1 - 1.62 * f)
    const out = v3(cos(a), 0, sin(a)), side = v3(-sin(a), 0, cos(a))
    const long = R * (0.9 + 0.1 * random()), curl = (0.5 + 0.35 * random()) * cos(Math.max(0, rise)), twist = (random() - 0.5) * 0.3
    const tone = 0.85 + 0.3 * random()
    s.patch(across, rows, (u, t) => {
      const e = u * 2 - 1, q = 0.3 + 0.7 * t
      const reach = long * (1 - (1 - q) ** 2.1), angle = rise - 0.22 * curl + curl * t * t * 1.25
      const w = width * (t < 0.6 ? 0.8 + 0.34 * t : 1.004 * Math.sqrt(Math.max(0, 1 - ((t - 0.6) / 0.4) ** 2)))
      const p = middle.clone().addScaledVector(out, cos(angle) * reach).addScaledVector(UP, sin(angle) * reach)
      const face = p.clone().sub(middle).normalize()
      p.addScaledVector(side, e * w + twist * R * 0.35 * t * t).addScaledVector(face, w * 0.36 * (1 - e * e) - w * 0.2)
      return {
        p, tint: mixInk(0x3b4650, 0xc3cdc9, 0.05 + 0.8 * t + 0.18 * Math.abs(e) * t).multiplyScalar(tone),
        sway: 0.04 * t * (p.y / (2 * R)), silver: 0.35 + 0.65 * t, soft: 0.25 * t,
      }
    }, outward, 0.4)
  }
  // The shaded heart between the leaves, narrowing into the ground.
  s.patch([10, 7, 6][tier], [6, 4, 3][tier], (u, t) => {
    const a = u * TAU, b = t * PI, wide = R * ([0.62, 0.7, 0.8][tier] * sin(b * 0.9) + 0.1 * t)
    const y = high + R * 0.56 - (high + R * 0.56 + 0.12) * t
    return { p: v3(cos(a) * wide, y, sin(a) * wide), tint: mixInk([0x46525a, 0x626e72, 0x7d888a][tier], GROUND, t * t * 1.05).multiplyScalar(0.8), silver: 0.1 }
  }, p => v3(p.x, (p.y - high) * 0.7 + 0.02, p.z), 0.4, true)
}

function spire(s: Shape, tier: Tier, random: () => number) {
  globe(s, tier, 0.6, 0.38, random, 0.75)
  const H = 3.5
  const path = (t: number) => v3(0.24 * t * t + 0.035 * sin(t * 5), 0.3 + (H - 0.3) * t, 0.09 * sin(t * 2.6) * t)
  stem(s, [7, 5, 3][tier], [[0, 0.12, 0.26, 0.45, 0.65, 0.85, 1], [0, 0.26, 0.6, 1], [0, 0.4]][tier], path,
    t => 0.06 * (1 - t) ** 0.7 + 0.012, t => ({ tint: mixInk(0x7b858c, 0x5b3157, t * 1.8), sway: 0.3 * t * t, silver: 0.4 * (1 - t) }))
  const FROM = 0.2
  /** How far the flowers stand from the stem, `f` of the way up the head: loose low down, close at the tip. */
  const swell = (f: number) => 0.016 + 0.235 * sin(PI * (0.13 + 0.87 * f)) ** 0.7 * (1 - 0.5 * f)
  const wayUp = (f: number) => FROM + (1 - FROM) * f
  // The head's own body, seen between the flowers as shade.
  s.patch([9, 8, 7][tier], [10, 9, 9][tier], (u, f) => {
    const a = u * TAU, c = path(wayUp(f)), bump = sin(a * 3 + f * 23) * cos(a * 2 - f * 31)
    const r = swell(f) * (tier === 2 ? 1.14 + 0.24 * bump : 0.84) * (f <= 0 || f >= 1 ? 0.15 : 1)
    const lit = tier === 2 ? 0.5 + 0.35 * bump : 0.16
    return { p: c.add(v3(cos(a) * r, 0, sin(a) * r)), tint: mixInk(0x561547, 0xc45a9c, lit), sway: 0.3 * wayUp(f) ** 2, soft: 0.4 }
  }, p => v3(p.x - 0.08, 0.1, p.z), 0.45, true)
  if (tier === 2) return
  // Full, ruffled heads, their petals curling back to the stem, so the spire is one soft mass.
  const n = tier ? 62 : 136, nu = tier ? 5 : 10, nv = tier ? 1 : 2
  for (let i = 0; i < n; i++) {
    const f = 0.985 * (1 - (1 - (i + 0.5) / n) ** 0.72), a = i * GOLDEN + 0.5 * random(), t = wayUp(f)
    const size = (tier ? 0.15 : 0.118) * (1 - 0.74 * f) * (0.72 + 0.56 * random())
    const face = v3(cos(a), 0.05 - 0.55 * (1 - f) * random(), sin(a)).normalize()
    const side = face.clone().cross(UP).normalize(), top = side.clone().cross(face)
    const at = path(t).addScaledVector(v3(cos(a), 0, sin(a)), swell(f) * (0.8 + 0.34 * random()))
    const shade = random(), spin = random() * TAU
    s.patch(nu, nv, (u, v) => {
      const b = u * TAU, petal = 0.5 + 0.5 * cos(b * 5 + spin), r = size * v * (tier ? 1 : 0.8 + 0.3 * petal)
      return {
        p: at.clone().addScaledVector(side, cos(b) * r).addScaledVector(top, sin(b) * r)
          .addScaledVector(face, size * (0.5 * (1 - v * v) - 0.1 * v * (tier ? 0 : 1 - petal))),
        tint: v < 0.2 ? mixInk(0xb8447f, 0xe0a08c, shade * (1 - f) * (tier ? 0.4 : 1)) : mixInk(0x8e1d66, 0xe67fbb, 0.1 + 0.62 * shade * v + 0.12 * (1 - f)),
        sway: 0.3 * t * t, soft: 0.6 * v,
      }
    }, p => p.clone().sub(at).addScaledVector(face, size * 0.6).add(v3(0, size * 0.2, 0)), 0.45, true)
  }
}

/** Five jointed stems from one root. */
function reed(s: Shape, tier: Tier, random: () => number) {
  for (let i = 0; i < 5; i++) {
    const a = i * TAU / 5 + 0.7 * random(), root = 0.1 + 0.13 * random()
    const high = 2 * (i === 0 ? 1 : 0.62 + 0.3 * random()), bow = 0.12 + 0.2 * random(), turn = a + (random() - 0.5) * 1.3
    const path = (t: number) => v3(cos(a) * root + cos(turn) * bow * t * t, -0.12 + (high + 0.12) * t, sin(a) * root + sin(turn) * bow * t * t)
    // Joints, closer together toward the tip.
    const joints = [0.16, 0.33, 0.48, 0.61, 0.72, 0.81, 0.885].map(t => t + 0.012 * (random() - 0.5))
    const near = (t: number) => joints.reduce((d, j) => Math.min(d, Math.abs(t - j)), 1)
    const thick = [1, 1.25, 1.8][tier]
    const radius = (t: number) => {
      if (t >= 0.999) return 0.004
      const taper = 0.036 * (1 - 0.42 * t) * thick
      return t > 0.93 ? taper * 1.3 : taper * (1 + 0.24 * exp(-((near(t) / 0.012) ** 2)))
    }
    const rows = tier === 0 ? [0, ...joints.flatMap(j => [j - 0.026, j, j + 0.026]), 0.93, 0.965, 1]
      : tier === 1 ? [0, ...joints.filter((_, k) => k % 2 === 0).flatMap(j => [j - 0.03, j, j + 0.03]), 0.95, 1]
        : [0, joints[1], joints[3], joints[5], 1]
    stem(s, [8, 5, 3][tier], rows, path, radius, t => {
      const joint = tier === 2 ? 0 : exp(-((near(t) / 0.016) ** 2))
      const tint = mixInk(0x3a2c50, 0x8a78ab, 0.1 + 0.8 * t)
      if (joint > 0.05) tint.lerp(ink(0xb79bb8), 0.5 * joint)
      if (t > 0.92) tint.lerp(ink(0x9a5f7c), 0.7)
      tint.lerp(ink(GROUND), Math.max(0, 1 - t / 0.07))
      return { tint, sway: 0.24 * t * t * high * 0.5, ember: tier === 2 ? 0.12 * (t > 0 && t < 1 ? 1 : 0) : joint, soft: 1 }
    })
  }
}

function fern(s: Shape, tier: Tier, random: () => number) {
  const fronds = [8, 7, 6][tier]
  for (let i = 0; i < fronds; i++) {
    const a = i * TAU / fronds + 0.35 * (random() - 0.5), long = 0.55 * (0.82 + 0.18 * random()), high = 0.47 * (0.75 + 0.45 * random())
    const dir = v3(cos(a), 0, sin(a)), side = v3(-sin(a), 0, cos(a)), young = random()
    // Up from the crack, over, and down at the tip.
    const spine = (t: number) => dir.clone().multiplyScalar(long * t ** 1.05 + 0.02).add(v3(0, -0.05 + high * 1.16 * sin(PI * 0.66 * t ** 0.8) * (1 - 0.18 * t), 0))
    const paint = (t: number, e: number) => mixInk(0x430f29, 0x86301f, 0.1 + 0.6 * young + 0.25 * t).lerp(ink(0xd18a5c), 0.04 + 0.5 * e)
    const up = (p: V) => v3(p.x * 0.6, 0.75, p.z * 0.6)
    const reach = (t: number) => 0.2 * sin(PI * (0.2 + 0.77 * t)) ** 0.75
    if (tier === 2) {
      s.patch(2, 4, (u, t) => {
        const e = u * 2 - 1
        const w = t >= 1 ? 0 : reach(t) * (0.92 + 0.2 * sin(t * 14))
        return { p: spine(t).addScaledVector(side, e * w).add(v3(0, -0.3 * Math.abs(e) * w, 0)), tint: paint(t, 0.7 * Math.abs(e)), sway: 0.1 * t, soft: 0.8 }
      }, up, 0.5)
      continue
    }
    s.patch(1, tier ? 4 : 7, (u, t) => ({
      p: spine(t).addScaledVector(side, (u - 0.5) * 0.024 * (1 - 0.7 * t)), tint: t < 0.08 ? ink(GROUND) : mixInk(0x5a1f24, 0xb06a44, t), sway: 0.1 * t,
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
        return { p, tint: paint(t, 0.25 + 0.75 * v * v), sway: 0.1 * t, soft: 0.5 + 0.5 * v }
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
      t => (tier === 2 ? 0.026 : 0.019) * (1 - 0.55 * t), t => ({ tint: mixInk(0x6e2c20, 0xd98f5c, 0.1 + 0.9 * t), sway: 0.05 * t, soft: 0.8 }))
  }
}

/** One cushion patch: soft mounds inside a wandering outline, thinning to nothing at its rim. */
function moss(s: Shape, tier: Tier, random: () => number) {
  const mounds = Array.from({ length: 26 }, (_, i) => {
    const r = 0.8 * Math.sqrt((i + 0.5) / 26), a = i * GOLDEN + 0.4 * random()
    return { x: cos(a) * r, z: sin(a) * r, w: 0.1 + 0.09 * random(), h: (0.07 + 0.1 * random()) * (1.1 - 0.7 * r) }
  })
  const lumps = (x: number, z: number) => {
    let h = 0
    for (const m of mounds) h += m.h * exp(-((x - m.x) ** 2 + (z - m.z) ** 2) / (m.w * m.w))
    return h
  }
  s.patch([40, 22, 12][tier], [12, 7, 4][tier], (u, v) => {
    const a = u * TAU, rim = 0.92 + 0.045 * sin(2 * a + 1) + 0.03 * sin(5 * a + 2.2)
    const x = cos(a) * rim * v, z = sin(a) * rim * v, bump = lumps(x, z)
    const y = (0.12 + bump) * (1 - v * v) ** 1.15 + 0.02 - 0.1 * v ** 8
    const top = Math.min(1, bump / 0.17)
    return { p: v3(x, y, z), tint: mixInk(0x52261c, 0xa87a2e, 0.12 + 0.95 * top * (1 - 0.4 * v)).lerp(ink(GROUND), v ** 6 * 0.9), soft: 0.75 }
  }, () => v3(0, 1, 0), 0.05, true)
}

export function growPlant(kind: ObsidianKind, tier: Tier): T.BufferGeometry {
  const s = new Shape(), random = rng(86400 + kind.length * 31 + kind.charCodeAt(0))
  if (kind === 'globe') globe(s, tier, 0.6, 0.42, random, 1)
  else if (kind === 'spire') spire(s, tier, random)
  else if (kind === 'reed') reed(s, tier, random)
  else if (kind === 'fern') fern(s, tier, random)
  else moss(s, tier, random)
  return s.build()
}
