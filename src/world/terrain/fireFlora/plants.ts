import type { HardParts, HardRole } from '../hardParts'
import { BufferGeometry, Float32BufferAttribute, Vector3 as V } from 'three/webgpu'
import { closeTubes, type Grid } from '../tubeJoin'
import { random, tile } from './surface'

/** Warm golden-ochre and aged olive-rust shade for lower/inner Cretaceous fronds (#1700 Round 2). */
const CRETACEOUS_FROND_SHADE = [0.88, 0.76, 0.40] as const

export const species = ['araucaria', 'fern', 'cycad', 'rosette'] as const
export type Species = (typeof species)[number]
export type Level = 0 | 1 | 2
type Path = (t: number) => V
const { sin, cos, PI, pow } = Math,
  turn = 2 * PI,
  golden = 2.399963
const up = new V(0, 1, 0),
  east = new V(1, 0, 0)
const radial = (a: number) => new V(cos(a), 0, sin(a))
type FootRing = { first: number; sides: number; reach: number; sink: number }
const groundEdges = new WeakMap<BufferGeometry, FootRing[]>()
function offset(p: V, a: number, r: number, h: number) {
  return p.clone().addScaledVector(radial(a), r).addScaledVector(up, h)
}

// Sweep any cross section along a centre line. Keeping the same attribute
// layout lets the conifer baker sample the geometry without a material fork.
class Plant {
  constructor(private readonly measure?: HardParts) {}
  pos: number[] = []
  uv: number[] = []
  color: number[] = []
  // One input leaves room for both instance matrices above 1,024 plants (#1502).
  leafWarmth: number[] = []
  indices: number[] = []
  grids: Grid[] = []
  feet: FootRing[] = []
  grid(
    rows: number,
    cols: number,
    k: number,
    point: (t: number, u: number) => V,
    shade: (t: number, u: number) => number,
    leaf = 0,
    heat: (t: number, u: number) => number = () => 0,
    pointed = false,
    red: (t: number) => number = () => 0,
  ) {
    const base = this.pos.length / 3
    this.grids.push([base, cols, rows])
    for (let i = 0; i <= rows; i++)
      for (let j = 0; j <= cols; j++) {
        const t = i / rows,
          u = j / cols,
          p = point(t, u),
          c = shade(t, u)
        this.pos.push(p.x, p.y, p.z)
        for (const ink of CRETACEOUS_FROND_SHADE) this.color.push(c * (1 + (ink - 1) * red(t)))
        this.leafWarmth.push(leaf, heat(t, u))
        this.uv.push(((k % 4) + 0.012 + 0.976 * u) / 4, (Math.floor(k / 4) + 0.012 + 0.976 * (1 - t)) / 2)
        if (i && j) {
          const d = base + i * (cols + 1) + j,
            b = d - cols - 1
          // A pointed blade has one position across the entire first and last rows.
          if (!pointed || i > 1) this.indices.push(b - 1, b, d)
          if (!pointed || i < rows) this.indices.push(d, d - 1, b - 1)
        }
      }
  }
  stem(path: Path, r: (t: number) => number, n: number, m: number, k: number = tile.bark, heat = 0, role?: HardRole) {
    if (role) this.measure?.record(role, path, r, .055)
    if (role === 'trunk') this.feet.push({ first: this.pos.length / 3, sides: m, reach: 1, sink: 1 })
    if (role === 'root') {
      // Ease the last third out and down so the soil meets a slender tip.
      for (let i = n; i > n / 2; i--) {
        const u = 2 * i / n - 1
        this.feet.push({ first: this.pos.length / 3 + i * (m + 1), sides: m, reach: 1 + 0.35 * u * u, sink: u * u * u })
      }
    }
    // Parallel transport prevents the cross section flipping on tight curls.
    let frame = east.clone()
    this.grid(
      n,
      m,
      k,
      (t, u) => {
        const axis = path(Math.min(1, t + 0.001))
          .sub(path(Math.max(0, t - 0.001)))
          .normalize()
        if (u === 0) {
          if (Math.abs(frame.dot(axis)) > 0.99) frame = up.clone()
          frame.addScaledVector(axis, -frame.dot(axis)).normalize()
        }
        const radius = r(t) * (1 + 0.055 * sin(5 * u * turn + t * 3))
        return path(t)
          .addScaledVector(frame, radius * cos(u * turn))
          .addScaledVector(axis.clone().cross(frame), radius * sin(u * turn))
      },
      (t) => 0.62 + 0.58 * t,
      0,
      () => heat,
    )
  }
  feather(
    path: Path,
    side: V,
    width: number,
    fold: number,
    k: number,
    n: number,
    m: number,
    value: number,
    heat?: (t: number) => number,
    red?: (t: number) => number,
  ) {
    this.grid(
      n,
      m,
      k,
      (t, u) => {
        const x = (u * 2 - 1) * width
        return path(t)
          .addScaledVector(side, x)
          .addScaledVector(up, Math.abs(x) * fold * (1 - 0.5 * t))
      },
      (t, u) => value * (0.55 + 0.61 * t + 0.16 * Math.abs(2 * u - 1)),
      1,
      heat,
      false,
      red,
    )
  }
  finish() {
    const g = new BufferGeometry()
    g.setIndex(this.indices)
    g.setAttribute('color', new Float32BufferAttribute(this.color, 3))
    g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2))
    g.setAttribute('leafWarmth', new Float32BufferAttribute(this.leafWarmth, 2))
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3))
    g.computeVertexNormals()
    closeTubes(g, this.grids)
    g.computeBoundingSphere()
    if (this.feet.length) groundEdges.set(g, this.feet)
    return g
  }
}

/** Seat the feet in the soil after measuring the standing tree.
 * Fire accepts slopes up to 0.62 m per metre. All instances share one mesh. */
export function seatFireTree(g: BufferGeometry) {
  const feet = groundEdges.get(g)
  if (!feet) return
  const pos = g.getAttribute('position')
  for (const { first, sides, reach, sink } of feet) {
    for (let i = first; i <= first + sides; i++) {
      const x = pos.getX(i) * reach, z = pos.getZ(i) * reach
      pos.setXYZ(i, x, pos.getY(i) * (1 - sink) - 0.62 * Math.hypot(x, z) * sink, z)
    }
  }
  pos.needsUpdate = true
  g.computeBoundingBox()
  g.computeBoundingSphere()
}

const FERN_HEIGHT = 5.3
const fernTrunk: Path = (t: number) => new V(0.26 * sin(4 * t) + 0.3 * t, t * FERN_HEIGHT - 0.16, 0.17 * sin(t * 7))

function addFernSpirals(p: Plant, trunk: Path, lod: Level) {
  const hero = lod === 0,
    far = lod === 2
  const tier = (a: number, b: number, c: number) => [a, b, c][lod]
  for (let j = 0; j < 3; j++) {
    const a = j * golden,
      base = trunk(1),
      height = 2.06 + j * 0.57
    const stalk = (t: number) => offset(base, a, 0.54 * t * t, height * t)
    p.stem(stalk, (t) => 0.072 - 0.023 * t, far ? 2 : hero ? 8 : 3, far ? 3 : hero ? 5 : 3, tile.silk, 0.04)
    const curl = (t: number) => {
      const theta = t * turn * 1.52,
        r = 0.32 * (1 - 0.91 * t)
      return offset(stalk(1), a, 0.32 - r * cos(theta), r * sin(theta))
    }
    p.stem(curl, (t) => 0.054 - 0.027 * t, tier(36, 10, 8), tier(6, 3, 3), tile.silk, 0.18)
  }
}

/**
 * Stand-alone 3D geometry for the tree fern's three glowing fiddlehead spirals (#2103).
 * Matches `grow('fern', lod)` vertex-for-vertex so distant ferns keep crisp glowing spirals
 * through the impostor hand-off instead of losing sub-texel curls inside the 128-px atlas.
 */
export function growFernSpirals(lod: Level = 1): BufferGeometry {
  const p = new Plant()
  addFernSpirals(p, fernTrunk, lod)
  return p.finish()
}

/**
 * Hero tree fern trunk, roots, and fronds without the three tall fiddlehead spirals (#2103).
 * Baked into the Fire impostor atlas so distant ferns draw crisp 3D spirals over a sharper crown
 * (no sub-texel spiral specks or double-ghosted curls behind the 3D topper).
 */
export function growFernCrown(seed = 802): BufferGeometry {
  return growFern(0, seed, undefined, false)
}

function growFern(lod: Level, seed: number, measure?: HardParts, includeSpirals = true): BufferGeometry {
  const p = new Plant(measure),
    rand = random(seed),
    hero = lod === 0,
    far = lod === 2
  const tier = (a: number, b: number, c: number) => [a, b, c][lod]
  const r = 0.34
  p.stem(
    fernTrunk,
    (t) => r * (1 - 0.33 * t + 0.84 * pow(1 - t, 16)),
    tier(23, 10, 6),
    tier(12, 6, 4),
    tile.bark,
    0,
    'trunk',
  )
  if (!far)
    for (let i = 0; i < 9; i++) {
      const a = i * golden
      // Keep the open rim under even the seven-sided bark, then taper
      // well before the tip crosses the ground on the downhill side.
      p.stem(
        (t) => offset(fernTrunk(0.12 * (1 - t)), a, r * 0.4 + 1.16 * t * t, 0.05),
        (t) => 0.013 + (r * 0.4 - 0.013) * pow(1 - t * t, 3),
        tier(6, 2, 0),
        tier(5, 3, 0),
        tile.bark,
        0,
        'root',
      )
    }
  const count = 16
  for (let i = 0; i < count; i++) {
    const a = i * golden,
      f = i / count,
      span = 4.35 - 2.6 * f * f
    const origin = fernTrunk(0.95 + 0.05 * f)
    const frond = (t: number) =>
      offset(origin, a + 0.13 * t, span * t, (1.21 + 0.56 * f) * sin(t * PI * 0.94) + (f * 4.6 - 2.4) * t)
    if (!far) p.stem(frond, (t) => 0.064 * (1 - 0.97 * t), hero ? 12 : 2, hero ? 5 : 3, tile.silk)
    for (let j = 0; j < 27; j++) {
      const value = 0.54 + 0.40 * rand() + 0.38 * f
      if (far) continue
      const q = 0.07 + j * 0.034,
        side = j % 2 ? 1 : -1
      const base = frond(q)
      const length = (0.16 + 0.91 * pow(sin(PI * q), 0.78)) * (1 - 0.24 * f)
      const slope = frond(q + 0.03)
        .sub(base)
        .normalize()
      const pinna = (t: number) =>
        offset(
          base,
          a + side * (1.36 - 0.32 * q),
          length * t,
          length * (0.13 * sin(t * PI) - 0.34 * t * t),
        ).addScaledVector(slope, length * t * (0.25 + 0.24 * q))
      // Older lower outer fronds and crown-heart ribs carry warm golden-ochre/rust touches.
      const out = Math.min(1, Math.max(0, (q - 0.2) / 0.3)),
        fringe = out * out * (3 - 2 * out)
      const lowerAged = f < 0.25 ? 0.55 : 0
      const red = (t: number) => Math.min(1, lowerAged + (1 - fringe * (1 - Math.max(0.7 - 0.9 * t, 0.5 - 0.5 * t))))
      // Leaflets leave the frond to both sides. Their width turns with them, so that each one faces the sky.
      p.feather(pinna, slope.clone().multiplyScalar(-side), 0.225 * (1 - 0.5 * q), 0.24, tile.fern, hero ? 4 : 2, hero ? 2 : 1, value, undefined, red)
    }
    if (far) p.feather(frond, radial(a + PI / 2), 0.98, -0.36, tile.plume, 5, 1, 1)
  }
  if (includeSpirals) addFernSpirals(p, fernTrunk, lod)
  return p.finish()
}

export function grow(kind: Species, lod: Level, seed: number, measure?: HardParts) {
  if (kind === 'fern') return growFern(lod, seed, measure, true)
  const p = new Plant(measure),
    rand = random(seed),
    hero = lod === 0,
    far = lod === 2
  const tier = (a: number, b: number, c: number) => [a, b, c][lod]
  const pine = kind === 'araucaria'
  if (pine) {
    const h = 11.6,
      r = 0.39
    const trunk = (t: number) => new V(0.26 * sin(4 * t) + 0.3 * t, t * h - 0.16, 0.17 * sin(t * 7))
    p.stem(
      trunk,
      (t) => r * (1 - 0.98 * t + 0.84 * pow(1 - t, 16)),
      tier(23, 10, 6),
      tier(12, 6, 4), tile.bark, 0, 'trunk',
    )
    if (!far)
      for (let i = 0; i < 9; i++) {
        const a = i * golden
        // Keep the open rim under even the seven-sided bark, then taper
        // well before the tip crosses the ground on the downhill side.
        p.stem(
          (t) => offset(trunk(0.12 * (1 - t)), a, r * 0.4 + 1.16 * t * t, 0.05),
          (t) => 0.013 + (r * 0.4 - 0.013) * pow(1 - t * t, 3),
          tier(6, 2, 0),
          tier(5, 3, 0), tile.bark, 0, 'root',
        )
      }
    // Artboard B umbrella-canopy prehistoric tree (#1700 Round 2): open lower trunk over undergrowth,
    // flaring into broad, flat-topped layered parasol tiers near the upper crown.
    for (let i = 0; i < 6; i++) {
      const f = i / 5,
        origin = trunk(0.54 + 0.44 * f),
        arms = 8
      const crownSpan = 1.88 + 1.24 * sin(PI * (0.18 + 0.72 * f))
      for (let j = 0; j < arms; j++) {
        const a = (j * turn) / arms + i * golden + 0.22 * rand()
        const span = crownSpan * (0.86 + 0.24 * rand())
        const lift = 0.14 + 0.22 * (1 - f) + rand() * 0.16
        const sag = (0.38 - 0.34 * f) * 0.55
        const limb = (t: number) =>
          offset(origin, a + 0.11 * sin(3.5 * t), span * t, lift * t - sag * sin(t * PI))
        if (!far) p.stem(limb, (t) => (0.09 - 0.04 * f) * (1 - 0.9 * t), hero ? 6 : 2, hero ? 4 : 3)
        const count = 9
        for (let b = 0; b < count; b++) {
          // Shadowy charcoal-olive underside on lower tiers, brighter sunlit olive-gold at crown top.
          const value = 0.46 + 0.52 * f + 0.28 * rand()
          if (far && b) continue
          const q = b / (count - 1),
            side = b % 2 ? 1 : -1
          const start = limb(far ? 0 : 0.16 + 0.74 * q)
          const angle = a + side * (1.18 - 0.78 * q)
          const len = (0.58 + 0.17 * span) * (1 - 0.30 * q)
          const twig = (t: number) =>
            offset(start, angle, len * t, 0.05 * t + len * (0.14 + 0.22 * q * q) * t * t)
          const agedLower = i === 0 ? (t: number) => 0.45 * (1 - 0.5 * t) : undefined
          p.feather(
            far ? limb : twig,
            radial((far ? a : angle) + PI / 2),
            far ? 0.92 : 0.38,
            hero ? 0.24 : 0.16,
            tile.pine,
            tier(4, 1, 3),
            tier(2, 1, 1),
            value,
            // Night-only bioluminescent spore tips on outer parasol boughs (below zero: night only, zero daytime change).
            !far && b >= count - 2 ? (t) => Math.min(0, 1.5 - 2.6 * t) : undefined,
            agedLower,
          )
        }
      }
    }
  } else if (kind === 'cycad') {
    // Sink the trunk deep (-0.28 m) and flare its base organically into 6 buttress surface roots
    // arching visibly out of the lower collar into the soil (seated by seatFireTree, #1700 Round 4).
    const trunk = (t: number) => new V(0.08 * t, t * 1.58 - 0.28, 0)
    p.stem(trunk, (t) => 0.28 + 0.11 * sin(t * PI) + 0.16 * pow(1 - t, 3.5), 9, tier(12, 7, 4), tile.bark, 0, 'trunk')
    if (!far) {
      for (let i = 0; i < 6; i++) {
        const a = i * golden + 0.4
        const reach = 0.66 + 0.18 * ((i * 0.618) % 1)
        p.stem(
          (t) => offset(trunk(0.32 * (1 - t)), a, 0.20 + reach * t, 0.14 * sin(t * PI) + 0.04 * (1 - t)),
          (t) => 0.022 + 0.115 * pow(1 - t * t, 1.8),
          tier(5, 3, 0),
          tier(4, 3, 0),
          tile.bark,
          0,
          'root',
        )
      }
      // Overlapping leaf scars start above the flared root collar (74 scales hero, 18 mid).
      const barkScales = hero ? 74 : 18
      for (let i = 0; i < barkScales; i++) {
        const a = i * golden,
          f = 0.16 + 0.84 * (i / barkScales)
        p.grid(
          hero ? 4 : 2,
          2,
          tile.bark,
          (t, u) =>
            offset(
              trunk(f),
              a,
              0.275 + 0.106 * sin(PI * f) + 0.106 * sin(t * PI) * (1 - 0.56 * Math.abs(u * 2 - 1)),
              (t - 0.5) * 0.45,
            ).addScaledVector(radial(a - PI / 2), (u - 0.5) * 0.37 * sin(t * PI)),
          (t) => 0.56 + 1.65 * t,
        )
      }
    }
    // Broad low volcanic palm crown (#1700 Round 2): sweeping arched fronds with deeper underside
    // shadows and warm golden-rust hints on older outer drooping fronds.
    const count = 28
    for (let i = 0; i < count; i++) {
      const a = i * golden,
        f = i / count,
        len = (1.96 - 0.58 * f) * (0.91 + 0.14 * rand())
      const spine = (t: number) =>
        offset(trunk(0.89 + 0.11 * f), a + 0.10 * t, 0.16 + len * t, 0.56 * sin(t * PI) + (-0.72 + 1.92 * f) * t)
      if (hero) p.stem(spine, (t) => 0.032 * (1 - 0.95 * t), 9, 4, tile.silk)
      const agedOuter = f < 0.26 ? (t: number) => 0.58 * t : undefined
      p.feather(
        spine,
        radial(a + PI / 2),
        0.30 + 0.075 * rand(),
        0.46,
        tile.cycad,
        tier(14, 6, 4),
        tier(4, 1, 1),
        0.42 + 0.66 * f + 0.18 * rand(),
        undefined,
        agedOuter,
      )
    }
    const cone = (t: number) => offset(trunk(1), 1.1, 0.14 * t, 1.07 * t)
    const radius = (t: number) => 0.04 + 0.19 * pow(sin(PI * t), 0.58)
    p.stem(cone, radius, 10, tier(12, 8, 5), tile.scale, 0.33)
    if (!far) {
      const coneScales = hero ? 115 : 24
      for (let i = 0; i < coneScales; i++) {
        const f = (i + 0.5) / coneScales,
          a = i * golden
        p.grid(
          hero ? 3 : 2,
          hero ? 3 : 2,
          tile.scale,
          (t, u) =>
            offset(
              cone(f),
              a,
              radius(f) - 0.023 + 0.097 * sin(PI * t) * sin(PI * u),
              0.21 * (t - 0.5),
            ).addScaledVector(radial(a - PI / 2), (u - 0.5) * 0.21 * sin(PI * t)),
          (t) => 0.48 + t,
          0,
          (t, u) => 0.68 - 0.64 * sin(t * PI) * sin(u * PI),
        )
      }
    }
  } else {
    // Closed fleshy blades. The margins roll inward, while the tip hooks
    // back out. Inner leaves shorten and stand up around a hot throat.
    const count = 31
    for (let i = 0; i < count; i++) {
      const f = i / count,
        a = i * golden,
        span = (1.06 - 0.98 * f) * (0.91 + rand() * 0.2)
      const height = 0.29 + 0.91 * sin(PI * f * 0.79),
        width = 0.43 * (1 - 0.61 * f)
      const rows = tier(10, 5, 4),
        cols = tier(8, 4, 2)
      for (const face of far ? [-1] : [1, -1]) {
        p.grid(
          rows,
          cols,
          tile.petal,
          (t, u) => {
            const x = 2 * u - 1,
              w = width * pow(sin(PI * t), 0.67) * (1.19 - 0.39 * t)
            const angle = a + 0.29 * t
            const r = 0.035 + span * (1 - pow(1 - t, 1.43)) + 0.18 * t * t * t
            const keel = w * (0.41 * x * x + face * 0.21 * (1 - x * x) + 0.1 * sin(PI * Math.abs(x)))
            return offset(
              new V(),
              angle,
              r - keel * f,
              0.035 + height * pow(t, 1.44) + 0.12 * sin(PI * t * 2) + keel * (1 - 0.54 * f),
            ).addScaledVector(radial(angle + PI / 2), x * w)
          },
          (t, u) => 0.34 + 0.72 * t + 0.18 * sin(u * PI),
          0,
          (t, u) =>
            (0.12 + 1.78 * f * f) * pow(1 - t, 1.7) +
            (0.035 + 0.72 * f * f) * pow(Math.abs(2 * u - 1), 8) * sin(t * PI),
          far,
        )
      }
    }
    for (let i = 0; i < 17; i++) {
      const a = i * golden
      const stalk = (t: number) =>
        offset(
          new V(),
          a + 0.3 * t,
          (0.11 + (0.16 * i) / 17) * t * t,
          0.58 + t * (0.93 - (0.25 * i) / 17 + 0.07 * sin(a)),
        )
      const radius = (t: number) => 0.007 + 0.028 * Math.exp(-pow((t - 0.87) * 11, 2))
      if (far) {
        const side = radial(a + PI / 2)
        p.grid(
          2, 1, tile.silk,
          (t, u) => stalk(t).addScaledVector(side, (u * 2 - 1) * (t === 0 ? 0.009 : 0.027)),
          () => 1, 0, () => 0.65,
        )
      } else p.stem(stalk, radius, hero ? 8 : 5, 4, tile.silk, 0.65)
    }
  }
  return p.finish()
}
