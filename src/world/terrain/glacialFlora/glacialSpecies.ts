import * as T from 'three/webgpu'
import { rng } from '../noise'

export const species = ['bristlecone', 'sunrose', 'chimes'] as const
export type GlacialSpeciesKind = (typeof species)[number]
export type Tier = 0 | 1 | 2
const { sin, cos, PI, abs } = Math
const tau = 2 * PI
const color = (hex: number, gain = 1) => new T.Color(hex).multiplyScalar(gain)
const polar = (a: number, r: number, y: number, w = 0) =>
  new T.Vector3(r * cos(a) - w * sin(a), y, r * sin(a) + w * cos(a))

/**
 * How pigment.w packs a species and its hidden core for the shader (#1056): `kind + CORE_BASE +
 * CORE_SPAN * core`. The margins keep an interpolated value inside its own whole number.
 */
export const CORE_BASE = 0.25
export const CORE_SPAN = 0.5

/**
 * The small lights of a part (#1056), each 0 to 1 and all off unless given. They are the same
 * places at every level of detail, so a plant keeps its lights as it hands over.
 */
interface Lights {
  /** How strongly a part's veins carry light; where they run is drawn by the material. */
  thread?: number
  /** A core hidden inside the part. */
  core?: number
}

interface Sample extends Lights {
  p: T.Vector3
  tint: T.Color
  vein?: number
  uv?: number[]
  /** How far the normal here leans to another surface's, 0 to 1, and that normal. */
  lean?: [number, number, number, number]
}

// Distances in metres. Each specimen becomes a single indexed instancing source.
function grow(kind: GlacialSpeciesKind, tier: Tier, seed: number) {
  const pick = (hero: number, mid: number, far: number) => [hero, mid, far][tier]
  const random = rng(seed)
  const kindIndex = species.indexOf(kind)
  const pos: number[] = [],
    pigment: number[] = [],
    tissue: number[] = [],
    index: number[] = []
  /** Tubes, as [first vertex, sides, rings]: their first and last columns are one line on the skin. */
  const tubes: number[][] = []
  /** Vertices whose normal leans to another surface's, as [vertex, share, x, y, z]. */
  const leans: number[][] = []
  function put(s: Sample, u: number, v: number) {
    pos.push(s.p.x, s.p.y, s.p.z)
    pigment.push(...s.tint.toArray(), kindIndex + CORE_BASE + CORE_SPAN * Math.min(1, Math.max(0, s.core ?? 0)))
    tissue.push(...(s.uv ?? [u, v]), s.vein ?? 0, s.thread ?? 0)
    if (s.lean) leans.push([pos.length / 3 - 1, ...s.lean])
  }
  const at = (k: number) => new T.Vector3().fromArray(pos, 3 * k)
  /** A triangle, unless its corners fall on one line, as they do where a patch closes to a point. */
  function face(a: number, b: number, c: number) {
    if (at(b).sub(at(a)).cross(at(c).sub(at(a))).lengthSq() > 1e-16) index.push(a, b, c)
  }
  /** `rows` places the patch's rows between 0 and 1; evenly when not given. */
  function patch(nx: number, ny: number, point: (u: number, v: number) => Sample, rows?: number[]) {
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const u = i / nx,
          v = rows ? rows[j] : j / ny,
          k = pos.length / 3
        put(point(u, v), u, v)
        if (!i || !j) continue
        face(k - nx - 2, k - nx - 1, k)
        face(k - nx - 2, k, k - 1)
      }
  }
  /** A needle: a foot, folded along a ridge or flat, drawn to one point. */
  function blade(folded: boolean, point: (u: number, v: number) => Sample) {
    const k = pos.length / 3
    const foot = folded ? [0, 0.5, 1] : [0, 1]
    for (const u of foot) put(point(u, 0), u, 0)
    put(point(0.5, 1), 0.5, 1)
    for (let i = 1; i < foot.length; i++) face(k + i - 1, k + i, k + foot.length)
  }
  function pearl(center: T.Vector3, r: number, hue: number) {
    patch(pick(6, 4, 3), pick(4, 3, 2), (u, t) => ({
      p: polar(u * tau, r * sin(t * PI), r * 1.35 * cos(t * PI)).add(center),
      tint: color(hue),
      // An anther stands in front of the lit heart and catches a little of it.
      core: 0.18,
    }))
  }

  const V = T.Vector3
  // Sweep a fluted section along the cambium. The reference axis is fixed
  // within each limb so the ridges twist only with the growth spiral.
  function frame(path: (t: number) => T.Vector3, t: number, upright: boolean) {
    const axis = path(t + 0.001)
      .sub(path(t - 0.001))
      .normalize()
    const a = axis
      .clone()
      .cross(upright ? new V(0, 0, 1) : new V(0, 1, 0))
      .normalize()
    return { a, b: axis.clone().cross(a) }
  }
  /** Bark's pigment on a rib (1) or between two (0), frosted where it faces up. */
  const barkTint = (rib: number, up: number) =>
    color(0x14112c)
      .lerp(color(0x6e6380), rib ** 3)
      .lerp(color(0xd4fcff), Math.max(0, up) ** 4)
  const ribAt = (u: number) => 0.5 + 0.5 * cos(5 * tau * u)
  const girthOf = (radius: number, t: number, upright: boolean) =>
    radius * (0.12 + 0.88 * (1 - t) ** 0.72 + (upright ? 0.84 : 0.2) * (1 - t) ** 9)
  function limb(
    path: (t: number) => T.Vector3,
    radius: number,
    sides: number,
    steps: number,
    upright = false,
    lights?: (t: number) => Lights,
    rows?: number[],
    /** Fits a point of the limb's skin to the limb it grows from: `c` its axis, `out` the way out from it. */
    join?: (c: T.Vector3, out: T.Vector3, r: number, t: number, tint: T.Color) => Pick<Sample, 'p' | 'lean'>,
  ) {
    tubes.push([pos.length / 3, sides, steps])
    patch(sides, steps, (u, t) => {
      const { a, b } = frame(path, t, upright)
      const rib = ribAt(u)
      const r = girthOf(radius, t, upright) * (0.92 + 0.22 * rib)
      const angle = u * tau + 3 * t
      const offset = a.multiplyScalar(cos(angle)).addScaledVector(b, sin(angle))
      const tint = barkTint(rib, offset.y)
      return {
        ...(join?.(path(t), offset, r, t, tint) ?? { p: path(t).addScaledVector(offset, r) }),
        tint,
        vein: -1,
        ...lights?.(t),
      }
    }, rows)
  }
  /**
   * Where a limb's rings stand: close together where `busy` is high, so a curve is drawn with the
   * fewest rings that hide its corners. `busy` is read between 0 and 1.
   */
  function ringsBy(steps: number, busy: (t: number) => number): number[] {
    const n = 120,
      sum = [0]
    for (let i = 0; i < n; i++) sum.push(sum[i] + busy((i + 0.5) / n))
    let i = 0
    return Array.from({ length: steps + 1 }, (_, j) => {
      const want = (j / steps) * sum[n]
      while (i < n - 1 && sum[i + 1] < want) i++
      return j === steps ? 1 : (i + (want - sum[i]) / (sum[i + 1] - sum[i])) / n
    })
  }
  /** How fast a curve turns, in radians over its whole length. */
  const turning = (curve: (t: number) => T.Vector3) => (t: number) => {
    const here = curve(t)
    return here.clone().sub(curve(t - 0.004)).angleTo(curve(t + 0.004).sub(here)) / 0.004
  }

  if (kind === 'bristlecone') {
    const spine = (t: number) => new V(2.3 * t - 1.05 * sin(7 * t), 9 * t - 0.19, 0.52 * sin(11 * t))
    // Veins climb the trunk dim at the root and brighter toward the crown. The trunk is the one
    // limb with heartwood: the material opens a few short cracks in its bark (glacialMaterial.ts).
    // Its rings gather where either side of its outline turns; its sides are a whole number to
    // each of its five ribs.
    const TRUNK = 0.58
    const side = (sign: number) => turning((t) => spine(t).add(new V(sign * girthOf(TRUNK, Math.min(1, Math.max(0, t)), true), 0, 0)))
    const [left, right] = [side(-1), side(1)]
    limb(spine, TRUNK, pick(35, 15, 6), pick(60, 15, 6), true, (t) => ({
      thread: 0.3 + 0.7 * t,
      core: t > 0.02 && t < 0.98 ? 1 : 0,
    }), tier === 2 ? undefined : ringsBy(pick(60, 15, 6), (t) => 1.5 + Math.max(left(t), right(t))))
    // The trunk's skin, for the limbs that grow out of it: the way out at a point, how far outside
    // the skin it is, and the bark's own colour there.
    const skin = Array.from({ length: 121 }, (_, i) => ({
      t: i / 120, c: spine(i / 120), r: 1.03 * girthOf(TRUNK, i / 120, true), ...frame(spine, i / 120, true),
    }))
    const outOfTrunk = (p: T.Vector3) => {
      let best = skin[0],
        off = Infinity
      for (const s of skin) {
        const d = p.distanceTo(s.c) - s.r
        if (d < off) [best, off] = [s, d]
      }
      const way = p.clone().sub(best.c).normalize()
      const tint = () => barkTint(ribAt((Math.atan2(way.dot(best.b), way.dot(best.a)) - 3 * best.t) / tau), way.y)
      return { off, way, tint }
    }
    if (tier !== 2)
      for (let i = 0; i < 7; i++) {
        limb(
          (t) => polar(i * 2.4 + 0.4 * t, 2 * t, 0.92 * (1 - t) ** 4 - 0.26).add(new V(-0.33, 0, 0.28)),
          0.33,
          pick(7, 4, 3),
          pick(6, 3, 2),
          false,
          (t) => ({ thread: 0.25 * (1 - t) ** 2 }),
        )
      }
    for (let i = 0; i < 13; i++) {
      // Extra needles in a closer tier must never move the next branch.
      const random = rng(seed + 7919 * i)
      const h = 0.27 + i * 0.057
      const az = i * 2.4 + 0.28 * random()
      const span = (2.1 + 1.9 * random()) * (1 - 0.71 * (i / 12) ** 3)
      const arm = (t: number) =>
        polar(az + 0.36 * sin(t * PI), t * span, 0.76 * t + 0.31 * sin(t * 6) + 0.45 * t ** 4)
          .add(spine(h))
          .add(new V(0.59 * t, 0, 0))
      // A few arms, and always the leader, carry veins to their end. Their own stream, so the
      // choice is the same at every level of detail and moves nothing else.
      const litArm = i === 12 || rng(seed + 104729 * (i + 1))() < 0.36
      // An arm grows out of the trunk. Its skin swells to a collar where the two meet and takes the
      // trunk's own normals and colour there, so the bark runs on from one to the other; and it
      // starts no wider than the trunk it starts in, so its open end stays inside.
      const girth = 0.225 - 0.009 * i,
        reach = 1.5 * girth + 0.1,
        fit = Math.min(1, (0.8 * girthOf(TRUNK, h, true)) / girthOf(girth, 0, false))
      const collar = (c: T.Vector3, out: T.Vector3, r: number, t: number, bark: T.Color): Pick<Sample, 'p' | 'lean'> => {
        r *= fit + (1 - fit) * Math.min(1, t / 0.15)
        const { off, way, tint } = outOfTrunk(c.clone().addScaledVector(out, r))
        const near = Math.max(0, 1 - abs(off) / reach) ** 2,
          share = off < 0 ? 1 : near
        if (share) bark.lerp(tint(), share)
        return {
          p: c.addScaledVector(out, r + 0.55 * girth * near),
          lean: share ? [share, way.x, way.y, way.z] : undefined,
        }
      }
      // The lowest arms are the ones seen from beside the trunk.
      const steps = pick(i < 7 ? 14 : 9, 4, 2)
      const bends = turning(arm)
      const rows = tier ? undefined : ringsBy(steps, (t) => 2 + bends(t) + 14 * Math.max(0, 1 - abs(outOfTrunk(arm(t)).off) / 0.5))
      // The lowest arms and the lit ones carry the trunk's veins on, thinning toward their end.
      limb(arm, girth, pick(i < 7 ? 10 : 8, 5, 3), steps, false, (t) => ({
        thread: i < 5 || litArm ? 0.8 * (1 - 0.6 * t) : 0,
      }), rows, collar)
      for (let j = 0; j < pick(7, 5, 4); j++) {
        const k = j / (pick(7, 5, 4) - 1),
          base = arm(0.26 + 0.74 * k)
        // The outermost twig stands at the arm's end in all three meshes.
        const litTwig = litArm && j === pick(7, 5, 4) - 1
        const a = az + (j % 2 ? 1 : -1) * (1.41 - k)
        const size = (0.62 + 0.51 * random()) * (1 - 0.31 * h)
        const twig = (t: number) => polar(a, t * size, size * (0.89 * t - 0.39 * t * t)).add(base)
        if (tier !== 2) limb(twig, 0.067, pick(4, 3, 3), pick(3, 2, 1), false, litTwig ? () => ({ thread: 0.5 }) : undefined)
        // Radial sprays of folded blades, darker at the shaded foot.
        const n = pick(17, 12, 3)
        for (let l = 0; l < n; l++) {
          const angle = l * 2.4,
            origin = twig(0.25 + (0.72 * l) / n)
          const reach = size * (0.52 + 0.58 * random())
          const lift = size * (0.24 + (0.6 * l) / n + 0.23 * random())
          blade(tier !== 2, (u, v) => ({
            p: polar(
              angle,
              reach * v,
              lift * v + 0.14 * (1 - abs(2 * u - 1)) * (1 - v),
              (u - 0.5) * pick(0.41, 0.41, 1.2) * (1 - v) * size,
            ).add(origin),
            tint: color(l % 3 ? 0x064366 : 0x34799a).lerp(color(0xe7ffff), v),
            vein: 0.5,
            thread: litTwig ? 0.2 + 0.5 * (1 - v) : 0,
          }))
        }
        if (tier === 0)
          for (let l = 0; l < 3; l++) {
            const start = twig(0.46 + l * 0.21),
              length = 0.23 + random() ** 2 * 0.98
            patch(4, 1, (u, v) => ({
              p: polar(u * tau, 0.061 * (1 - v), -length * v).add(start),
              tint: color(v ? 0xa8faff : 0x26558e),
              vein: 0.35,
            }))
          }
      }
    }
  } else if (kind === 'sunrose') {
    // Three whorls of cupped sapphire sepals open around a solar seed head.
    for (let i = 0; i < 27; i++) {
      const whorl = Math.floor(i / 9),
        a = (i * tau) / 9 + 0.37 * whorl
      const length = 2.18 - 0.47 * whorl + 0.19 * random()
      const lift = 0.44 + 0.49 * whorl + 0.25 * random()
      patch(pick(16, 8, 4), pick(12, 6, 2), (u, t) => {
        const s = cos(tau * u),
          cross = sin(tau * u),
          arch = sin(PI * t)
        const w = (0.64 - 0.091 * whorl) * arch ** 0.72 * (0.74 + 0.51 * t)
        const depth = w * (0.42 * s * s + 0.17 * cross + 0.073 * cos(PI * 3 * s))
        const p = polar(
          a + 0.18 * t,
          0.09 + length * t - 0.63 * depth,
          0.04 + 0.14 * whorl + lift * (0.44 * t + 0.56 * t ** 3) + depth,
          w * s,
        )
        const edge = abs(s) ** 8
        const tint = color(0x08082a)
          .lerp(color(i % 4 ? 0x006493 : 0x542eab), arch * 0.69)
          .lerp(color(0xb3fcff), 0.81 * t ** 5 + 0.14 * edge)
        return {
          p,
          tint,
          vein: 1,
          uv: [0.5 + 0.5 * s, t],
          // Every sepal carries veins out from the heart.
          thread: (1 - t) ** 2,
        }
      })
    }
    patch(pick(20, 10, 5), pick(9, 6, 3), (u, t) => ({
      p: polar(tau * u + 0.41 * t, (0.29 + 0.09 * cos(10 * tau * u)) * sin(PI * t) ** 0.69, 0.49 + 1.53 * t),
      tint: color(0x9f2611).lerp(color(0xffcd60), t ** 3),
      core: Math.sqrt(4 * t * (1 - t)),
    }))
    if (tier !== 2)
      for (let i = 0; i < pick(30, 12, 0); i++) {
        const tip = 1.28 + 0.7 * random()
        const stem = (t: number) => polar(2.4 * i + 0.33 * t, 0.21 + 0.52 * t ** 1.6, 0.56 + (tip - 0.56) * t)
        patch(3, 3, (u, t) => ({
          p: polar(tau * u, 0.017, 0).add(stem(t)),
          tint: color(0xff8921),
        }))
        pearl(stem(1), 0.041, 0xffbb32)
      }
  } else {
    // Each shepherd's crook carries a separate suspended, ribbed bell.
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4,
        h = 5.3 - 0.43 * i
      const path = (t: number) =>
        polar(a, (0.44 + 0.18 * i) * t + 0.62 * t ** 7, h * (1.23 * t - 0.23 * t ** 13))
      limb(path, 0.089, pick(9, 5, 3), pick(24, 13, 5), true, (t) => ({ thread: 0.3 + 0.6 * t }))
      const top = path(1),
        size = 0.67 + 0.32 * random()
      patch(pick(24, 12, 6), pick(15, 8, 3), (u, t) => {
        const rib = (0.5 + 0.5 * cos(tau * u * 6)) ** 3
        const p = polar(
          tau * u + 0.47 * t,
          size * 0.42 * sin(PI * t) ** 0.64 * (1.3 - 0.71 * t) * (0.84 + 0.16 * rib),
          -1.43 * t * size,
        ).add(top)
        return {
          p,
          tint: color(0x172353).lerp(color(0xfd5993), sin(PI * t) ** 2),
          vein: 0.42,
          // The bell hangs closed: its light is the heart seen through its wall.
          core: sin(PI * t) ** 2,
        }
      })
      if (tier !== 2)
        for (let j = 0; j < 6; j++) {
          patch(pick(4, 2, 1), pick(7, 3, 1), (u, t) => ({
            p: polar(
              (tau * j) / 6 + 0.8 * t,
              0.54 * sin(PI * t) + 0.16 * t,
              -1.78 * t * size,
              (u - 0.5) * 0.29 * sin(PI * t),
            ).add(top),
            tint: color(0x0a3b76).lerp(color(0x91ffff), t),
            vein: 0.7,
            thread: 0.5 * (1 - t),
          }))
        }
    }
  }
  const geo = new T.BufferGeometry()
  geo.setIndex(index)
  for (const [name, data] of Object.entries({ position: pos, pigment, tissue }))
    geo.setAttribute(name, new T.Float32BufferAttribute(data, name === 'position' ? 3 : 4))
  geo.computeVertexNormals()
  const normal = geo.getAttribute('normal')
  const n = new V(),
    m = new V()
  // A tube closes on itself: the two columns that meet there share one normal, or the light
  // breaks along a hard line from its foot to its end.
  for (const [first, sides, rings] of tubes)
    for (let j = 0; j <= rings; j++) {
      const a = first + j * (sides + 1),
        b = a + sides
      n.fromBufferAttribute(normal, a).add(m.fromBufferAttribute(normal, b)).normalize()
      normal.setXYZ(a, n.x, n.y, n.z)
      normal.setXYZ(b, n.x, n.y, n.z)
    }
  for (const [k, share, x, y, z] of leans) {
    n.fromBufferAttribute(normal, k).lerp(m.set(x, y, z), share).normalize()
    normal.setXYZ(k, n.x, n.y, n.z)
  }
  geo.computeBoundingBox()
  return geo
}

export function buildGlacialVariants() {
  return species.map((kind) => {
    const hero = grow(kind, 0, 802),
      mid = grow(kind, 1, 802),
      far = grow(kind, 2, 802)
    const box = hero.boundingBox!.clone().union(mid.boundingBox!).union(far.boundingBox!)
    const centerY = (box.min.y + box.max.y) / 2
    const radius = Math.hypot(
      Math.max(-box.min.x, box.max.x),
      (box.max.y - box.min.y) / 2,
      Math.max(-box.min.z, box.max.z),
    )
    return { kind, hero, mid, far, centerY, radius }
  })
}
export type BuiltGlacialVariant = ReturnType<typeof buildGlacialVariants>[number]
