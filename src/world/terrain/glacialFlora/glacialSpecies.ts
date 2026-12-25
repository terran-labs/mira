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

interface Sample {
  p: T.Vector3
  tint: T.Color
  light?: T.Color
  vein?: number
  uv?: number[]
  bulb?: number
}

/**
 * How low an ice tree's root flare runs outward. The ground lies at 0.35 on it (glacialPlacement.ts), so on level ground
 * the rest is buried. Where the ground falls away by up to 25 degrees the flare still runs into it, with no upright step.
 */
const FLARE_END = -0.6
/** The flattest a flare runs on, as metres down for each metre out (55 degrees). Flatter, one root lay on the ground like a paddle. */
const FLARE_FALL = 1.43
/** How deep the trunk ends under that: out of sight on the steepest ground an ice tree stands on, 44 degrees. */
const ROOT_END = -1.6

// Distances in metres. Each specimen becomes a single indexed instancing source.
function grow(kind: GlacialSpeciesKind, tier: Tier, seed: number) {
  const pick = (hero: number, mid: number, far: number) => [hero, mid, far][tier]
  const random = rng(seed)
  const pos: number[] = [],
    pigment: number[] = [],
    glow: number[] = [],
    tissue: number[] = [],
    index: number[] = [],
    seams: [number, number][] = []
  function patch(nx: number, ny: number, point: (u: number, v: number) => Sample) {
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const u = i / nx,
          v = j / ny,
          k = pos.length / 3
        const s = point(u, v)
        pos.push(s.p.x, s.p.y, s.p.z)
        pigment.push(...s.tint.toArray())
        glow.push(...(s.light?.toArray() ?? [0, 0, 0]))
        tissue.push(...(s.uv ?? [u, v]), s.vein ?? 0, s.bulb ?? 0)
        if (i && j) index.push(k - nx - 2, k - nx - 1, k, k - nx - 2, k, k - 1)
      }
  }
  function pearl(center: T.Vector3, r: number, hue: number, shine: number) {
    patch(pick(6, 4, 3), pick(4, 3, 2), (u, t) => ({
      p: polar(u * tau, r * sin(t * PI), r * 1.35 * cos(t * PI)).add(center),
      tint: color(hue),
      light: color(hue, shine),
    }))
  }

  const V = T.Vector3
  // Sweep a fluted section along the cambium. The reference axis is fixed
  // within each limb so the ridges twist only with the growth spiral.
  function limb(
    path: (t: number) => T.Vector3,
    radius: number,
    sides: number,
    steps: number,
    upright = false,
    /** Runs the root flare on into the ground, with one more ring under it. */
    rooted = false,
  ) {
    const first = pos.length / 3,
      rings = steps + (rooted ? 1 : 0)
    for (let j = 0; j <= rings; j++) seams.push([first + j * (sides + 1), first + j * (sides + 1) + sides])
    const skin = (u: number, t: number) => {
      const axis = path(t + 0.001)
        .sub(path(t - 0.001))
        .normalize()
      const a = axis
        .clone()
        .cross(upright ? new V(0, 0, 1) : new V(0, 1, 0))
        .normalize()
      const b = axis.clone().cross(a)
      const rib = 0.5 + 0.5 * cos(5 * tau * u)
      const r =
        radius * (0.92 + 0.22 * rib) * (0.12 + 0.88 * (1 - t) ** 0.72 + (upright ? 0.84 : 0.2) * (1 - t) ** 9)
      const angle = u * tau + 3 * t
      const offset = a.multiplyScalar(cos(angle)).addScaledVector(b, sin(angle))
      return { p: path(t).addScaledVector(offset, r), offset, rib }
    }
    patch(sides, rings, (u, v) => {
      const ring = Math.round(v * rings) - (rings - steps),
        t = Math.max(0, ring) / steps
      const { p, offset, rib } = skin(u, t)
      // An upright limb leans where it starts, so its open end stood half a metre up on one side: the root flare
      // hung over the ground and showed its cut end (#1067). A trunk's flare runs on outward until it is
      // deep in the ground, and only then goes straight down, for ground that falls away steeply. Sent down from where it
      // hung, the flare ended in an upright step all along that side, and the tree stood on a plinth.
      if (rooted && ring <= 0 && p.y > FLARE_END) {
        const along = p.clone().sub(skin(u, 1 / steps).p)
        const fall = Math.max(-along.y, Math.hypot(along.x, along.z) * FLARE_FALL)
        p.addScaledVector(along.setY(-fall), (p.y - FLARE_END) / fall)
      }
      if (rooted ? ring < 0 : upright && ring === 0) p.y = Math.min(p.y, rooted ? ROOT_END : -radius)
      return {
        p,
        uv: [u, t],
        tint: color(0x14112c)
          .lerp(color(0x6e6380), rib ** 3)
          .lerp(color(0xd4fcff), Math.max(0, offset.y) ** 4),
        vein: -1,
        light: color(0x29bcff, rib ** 7 * 0.09),
      }
    })
  }

  if (kind === 'bristlecone') {
    const spine = (t: number) => new V(2.3 * t - 1.05 * sin(7 * t), 9 * t - 0.19, 0.52 * sin(11 * t))
    // The far level has no triangles to spare for one more ring, and is never seen that close.
    limb(spine, 0.58, pick(28, 14, 6), pick(23, 12, 6), true, tier !== 2)
    if (tier !== 2)
      for (let i = 0; i < 7; i++) {
        limb(
          (t) => polar(i * 2.4 + 0.4 * t, 2 * t, 0.92 * (1 - t) ** 4 - 0.26).add(new V(-0.33, 0, 0.28)),
          0.33,
          pick(7, 4, 3),
          pick(6, 3, 2),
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
      limb(arm, 0.225 - 0.009 * i, pick(8, 5, 3), pick(7, 4, 2))
      for (let j = 0; j < pick(7, 5, 4); j++) {
        const k = j / (pick(7, 5, 4) - 1),
          base = arm(0.26 + 0.74 * k)
        const a = az + (j % 2 ? 1 : -1) * (1.41 - k)
        const size = (0.62 + 0.51 * random()) * (1 - 0.31 * h)
        const twig = (t: number) => polar(a, t * size, size * (0.89 * t - 0.39 * t * t)).add(base)
        if (tier !== 2) limb(twig, 0.067, pick(4, 3, 3), pick(3, 2, 1))
        // Radial sprays of folded blades, darker at the shaded foot.
        const n = pick(17, 6, 3)
        for (let l = 0; l < n; l++) {
          const angle = l * 2.4,
            origin = twig(0.25 + (0.72 * l) / n)
          const reach = size * (0.52 + 0.58 * random())
          const lift = size * (0.24 + (0.6 * l) / n + 0.23 * random())
          patch(tier === 2 ? 1 : 2, 1, (u, v) => ({
            p: polar(
              angle,
              reach * v,
              lift * v + 0.14 * (1 - abs(2 * u - 1)) * (1 - v),
              (u - 0.5) * pick(0.41, 0.74, 1.2) * (1 - 0.98 * v) * size,
            ).add(origin),
            tint: color(l % 3 ? 0x064366 : 0x34799a).lerp(color(0xe7ffff), v),
            light: color(0x56ecff, 0.28 * v),
            vein: 0.5,
          }))
        }
        if (tier === 0)
          for (let l = 0; l < 3; l++) {
            const start = twig(0.46 + l * 0.21),
              length = 0.23 + random() ** 2 * 0.98
            patch(4, 1, (u, v) => ({
              p: polar(u * tau, 0.061 * (1 - v), -length * v).add(start),
              tint: color(v ? 0xa8faff : 0x26558e),
              light: color(0x4cdcff, 0.57 * v),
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
          light: color(i % 4 ? 0x15dbff : 0xc985ff, 0.08 + 0.19 * edge + 0.57 * t ** 6).add(
            color(0xff8021, whorl * 0.81 * (1 - t) ** 5),
          ),
        }
      })
    }
    patch(pick(20, 10, 5), pick(9, 6, 3), (u, t) => ({
      p: polar(tau * u + 0.41 * t, (0.29 + 0.09 * cos(10 * tau * u)) * sin(PI * t) ** 0.69, 0.49 + 1.53 * t),
      tint: color(0x9f2611).lerp(color(0xffcd60), t ** 3),
      light: color(0xff570a, 0.55 + 0.53 * cos(10 * tau * u)).add(color(0xffeb84, 3 * t ** 6)),
      bulb: 0.38,
    }))
    if (tier !== 2)
      for (let i = 0; i < pick(30, 12, 0); i++) {
        const tip = 1.28 + 0.7 * random()
        const stem = (t: number) => polar(2.4 * i + 0.33 * t, 0.21 + 0.52 * t ** 1.6, 0.56 + (tip - 0.56) * t)
        patch(3, 3, (u, t) => ({
          p: polar(tau * u, 0.017, 0).add(stem(t)),
          tint: color(0xff8921),
          light: color(0xff7b11, 1.4),
        }))
        pearl(stem(1), 0.041, 0xffbb32, 3.1)
      }
  } else {
    // Each shepherd's crook carries a separate suspended, ribbed bell.
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4,
        h = 5.3 - 0.43 * i
      const path = (t: number) =>
        polar(a, (0.44 + 0.18 * i) * t + 0.62 * t ** 7, h * (1.23 * t - 0.23 * t ** 13))
      limb(path, 0.089, pick(9, 5, 3), pick(24, 13, 5), true)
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
          bulb: sin(PI * t) ** 2,
          light: color(0xff4911, 0.93 * sin(PI * t) ** 3).add(color(0xffc84b, rib * 0.49)),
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
            light: color(0x11ebff, 0.58 * t),
          }))
        }
    }
  }
  const geo = new T.BufferGeometry()
  geo.setIndex(index)
  for (const [name, data] of Object.entries({ position: pos, pigment, glow, tissue }))
    geo.setAttribute(name, new T.Float32BufferAttribute(data, name === 'tissue' ? 4 : 3))
  geo.computeVertexNormals()
  // A limb's first and last columns are the same line of bark, but each only sees the faces on its own side, so the
  // light broke there: a hard line up the trunk (#1067). Both take the shared normal.
  const normal = geo.getAttribute('normal')
  const one = new V(), other = new V()
  for (const [a, b] of seams) {
    one.fromBufferAttribute(normal, a).add(other.fromBufferAttribute(normal, b)).normalize()
    normal.setXYZ(a, one.x, one.y, one.z)
    normal.setXYZ(b, one.x, one.y, one.z)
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
