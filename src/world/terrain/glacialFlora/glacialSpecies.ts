import { growTimber } from '../timber'
import type { HardParts, HardRole } from '../hardParts'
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
 * Needle clusters that may carry a light: four to an arm, those that stand in the same place and on
 * the same side of it in all three meshes, to within half a metre. A cluster's number is its needles'
 * `core`, and how near a needle is to the cluster's heart is its `thread`, below 0. Which of them
 * are lit is each plant's own (glacialMaterial.ts).
 */
export const CLUSTERS = 13 * 4
const CLUSTER_OF: Record<Tier, number[]> = { 0: [0, 1, -1, -1, 2, -1, 3], 1: [0, 1, 2, -1, 3], 2: [0, 1, 2, 3] }
/** From a cluster's heart to where its light is spent, in metres. */
const CLUSTER_REACH = 1.2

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
// `coarse` keeps every part of the tier and halves the steps across each surface.
export function grow(kind: GlacialSpeciesKind, tier: Tier, seed: number, measure?: HardParts, coarse = false) {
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
  /**
   * `rows` places the patch's rows between 0 and 1; evenly when not given. A coarse one keeps about every second of its
   * own lines and rows, and all its rows where they follow a bend (`bent`). Returns how many it drew each way.
   */
  function patch(sides: number, steps: number, point: (u: number, v: number) => Sample, rows?: number[], bent = false): [number, number] {
    // Three sides is the least that closes a tube.
    const nx = !coarse ? sides : sides > 2 ? Math.max(3, Math.ceil(sides / 2)) : 1
    const ny = !coarse || bent ? steps : Math.ceil(steps / 2)
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const row = Math.round((j * steps) / ny),
          u = Math.round((i * sides) / nx) / sides,
          v = rows ? rows[row] : row / steps,
          k = pos.length / 3
        put(point(u, v), u, v)
        if (!i || !j) continue
        face(k - nx - 2, k - nx - 1, k)
        face(k - nx - 2, k, k - 1)
      }
    return [nx, ny]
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
    radius * (0.12 + 0.88 * Math.max(0, 1 - t) ** 0.72 + (upright ? 0.84 : 0.2) * (1 - t) ** 9)
  /** A fluted limb's skin: the point on its line `u` at `t`, and the way out from its axis there. */
  const barkSkin = (path: (t: number) => T.Vector3, radius: number, upright: boolean) => (u: number, t: number) => {
    const { a, b } = frame(path, t, upright)
    const angle = u * tau + 3 * t
    const out = a.multiplyScalar(cos(angle)).addScaledVector(b, sin(angle))
    return { p: path(t).addScaledVector(out, girthOf(radius, t, upright) * (0.92 + 0.22 * ribAt(u))), out }
  }
  /** Where a ring of a limb stands on one line of its skin, and how much of it is still the limb it grows out of. */
  interface Joint {
    p: T.Vector3
    t: number
    of?: { share: number; normal: T.Vector3; tint: T.Color; hush: number }
  }
  function limb(
    path: (t: number) => T.Vector3,
    radius: number,
    sides: number,
    steps: number,
    upright = false,
    lights?: (t: number) => Lights,
    /** Where the rings stand, evenly when not given. A first one at -1 lies under the ground and takes the root flare down to it. */
    rows?: number[],
    /** Grows the limb out of another: ring `j` on the line `u` of its skin. */
    join?: (u: number, j: number) => Joint,
    /** How far a vein is hushed at a point of the skin, 0 to 1: beside a limb that grows out of this one. */
    hush?: (p: T.Vector3) => number,
    role?: HardRole,
  ) {
    if (role) measure?.record(role, path, t => 1.14 * girthOf(radius, t, upright))
    const skin = barkSkin(path, radius, upright)
    // The ring a root flare leans on, for a trunk with one more ring under its end.
    const flare = rows && rows[0] < 0 ? rows[2] : undefined
    const first = pos.length / 3
    const drawn = patch(sides, steps, (u, v) => {
      const grown = join?.(u, Math.round(v * steps)),
        t = grown?.t ?? Math.max(0, v),
        other = grown?.of
      const { p, out } = skin(u, t)
      // An upright limb leans where it starts, so its open end stood half a metre up on one side: the root flare
      // hung over the ground and showed its cut end (#1067). A trunk's flare runs on outward until it is
      // deep in the ground, and only then goes straight down, for ground that falls away steeply. Sent down from where it
      // hung, the flare ended in an upright step all along that side, and the tree stood on a plinth.
      if (flare !== undefined && t === 0 && p.y > FLARE_END) {
        const along = p.clone().sub(skin(u, flare).p)
        const fall = Math.max(-along.y, Math.hypot(along.x, along.z) * FLARE_FALL)
        p.addScaledVector(along.setY(-fall), (p.y - FLARE_END) / fall)
      }
      if (v < 0) p.y = Math.min(p.y, ROOT_END)
      else if (upright && v === 0 && flare === undefined) p.y = Math.min(p.y, -radius)
      const tint = barkTint(ribAt(u), out.y)
      if (other) tint.lerp(other.tint, other.share)
      return {
        p: grown?.p ?? p,
        tint,
        uv: [u, t],
        lean: other && [other.share, ...other.normal.toArray()],
        vein: -1 - (other?.hush ?? hush?.(p) ?? 0),
        ...lights?.(t),
      }
    }, rows, !!join)
    tubes.push([first, ...drawn])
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
    // The trunk's skin, for the limbs that grow out of it: how far outside it a point is, and the
    // bark's own normal and colour beside the point, ribs and all.
    const bark = barkSkin(spine, TRUNK, true)
    const axis = Array.from({ length: 41 }, (_, i) => ({ t: i / 40, c: spine(i / 40), r: girthOf(TRUNK, i / 40, true) }))
    const onTrunk = (p: T.Vector3) => {
      let best = axis[0],
        off = Infinity
      for (const s of axis) {
        const d = p.distanceTo(s.c) - s.r
        if (d < off) [best, off] = [s, d]
      }
      const along = spine(best.t + 0.001).sub(spine(best.t - 0.001)).divideScalar(0.002)
      const t = Math.min(1, Math.max(0, best.t + p.clone().sub(best.c).dot(along) / along.lengthSq()))
      const way = p.clone().sub(spine(t)),
        { a, b } = frame(spine, t, true)
      const u = (Math.atan2(way.dot(b), way.dot(a)) - 3 * t) / tau
      const { p: at, out } = bark(u, t)
      return {
        off: way.length() - at.distanceTo(spine(t)),
        out,
        normal: () => bark(u + 0.004, t).p.sub(bark(u - 0.004, t).p).cross(bark(u, t + 0.004).p.sub(bark(u, t - 0.004).p)).normalize(),
        tint: () => barkTint(ribAt(u), out.y),
      }
    }
    const arms = Array.from({ length: 13 }, (_, i) => {
      // Extra needles in a closer tier must never move the next branch.
      const random = rng(seed + 7919 * i)
      const h = 0.27 + i * 0.057
      const az = i * 2.4 + 0.28 * random()
      const span = (2.1 + 1.9 * random()) * (1 - 0.71 * (i / 12) ** 3)
      const arm = (t: number) =>
        polar(az + 0.36 * sin(t * PI), t * span, 0.76 * t + 0.31 * sin(t * 6) + 0.45 * t ** 4)
          .add(spine(h))
          .add(new V(0.59 * t, 0, 0))
      const girth = 0.225 - 0.009 * i,
        trunk = girthOf(TRUNK, h, true)
      // How far its collar spreads over the trunk. It reaches 1.7 times that up the arm.
      const spread = Math.min(0.55 * girth + 0.03, 0.45 * trunk)
      const sides = pick(i < 7 ? 10 : 8, 5, 3)
      // It starts no wider than the trunk it starts in, so that every line of its skin starts inside.
      const fit = Math.min(1, (0.8 * trunk) / girthOf(girth, 0, false)),
        skin = barkSkin(arm, girth, false)
      const slim = (u: number, t: number) => skin(u, t).p.lerp(arm(t), (1 - fit) * Math.max(0, 1 - t / 0.15))
      /** One line of the skin: where it lies under the bark, comes up along it, leaves it, and is the arm's own. */
      const leave = (u: number) => {
        // Where the line comes out of the trunk for good.
        let inside = 0
        for (let k = 1; k <= 14; k++) if (onTrunk(slim(u, 0.025 * k)).off < 0) inside = 0.025 * k
        let outside = inside + 0.025
        for (let k = 0; k < 7; k++) {
          const middle = 0.5 * (inside + outside)
          if (onTrunk(slim(u, middle)).off < 0) inside = middle
          else outside = middle
        }
        const out = slim(u, inside),
          up = onTrunk(out).normal(),
          from = inside + (0.085 * spread) / arm(inside + 0.05).distanceTo(arm(inside))
        // Out over the bark, away from the arm.
        const over = out.clone().sub(arm(inside))
        over.addScaledVector(up, -over.dot(up)).normalize()
        const onBark = (d: number, under: number) => {
          const q = out.clone().addScaledVector(over, d),
            foot = onTrunk(q)
          return q.addScaledVector(foot.out, -foot.off - under)
        }
        return { inside, from, curve: [onBark(spread + 0.07, 0.03), onBark(spread, 0), out, slim(u, from)] }
      }
      const lines = tier === 2 ? [{ inside: 0, from: 0, curve: [] as T.Vector3[] }] : Array.from({ length: sides + 1 }, (_, k) => leave(k / sides))
      return { random, h, az, arm, girth, sides, slim, lines }
    })
    // Beside a trunk a vein ends before a collar it would run under, by the taper of its free ends:
    // spent 5 cm short of the collar's border, over the 15 cm before that.
    const borders = (tier ? [] : arms).map(({ lines }) => {
      const centre = new V()
      for (const { curve } of lines) centre.addScaledVector(curve[2], 1 / lines.length)
      return { centre, edge: lines.map(({ curve }) => curve[1].clone().sub(centre)) }
    })
    const hush = (p: T.Vector3) => {
      let near = Infinity
      for (const { centre, edge } of borders) {
        const d = p.clone().sub(centre)
        // The border in this direction from the collar's middle.
        const out = edge.reduce((best, e) => (e.dot(d) * best.length() > best.dot(d) * e.length() ? e : best))
        near = Math.min(near, d.length() - out.length())
      }
      return Math.min(1, Math.max(0, (0.2 - near) / 0.15))
    }
    // The far level has no triangles to spare for a ring under its flare, and is never seen that close.
    limb(spine, TRUNK, pick(35, 15, 6), pick(60, 15, 6), true, (t) => ({
      thread: 0.3 + 0.7 * t,
      core: t > 0.02 && t < 0.98 ? 1 : 0,
    }), tier === 2 ? undefined : [-1, ...ringsBy(pick(59, 14, 6), (t) => 1.5 + Math.max(left(t), right(t)))], undefined, hush, 'trunk')
    if (tier !== 2)
      for (let i = 0; i < 7; i++) {
        limb(
          // Seen for its first half metre on level ground. Past that it dives, so its tip never comes out where the ground falls away.
          (t) => polar(i * 2.4 + 0.4 * t, 2 * t, 0.92 * (1 - t) ** 4 - 0.26 - 2 * (Math.max(0, t - 0.25) / 0.75) ** 2).add(new V(-0.33, 0, 0.28)),
          0.33,
          pick(7, 4, 3),
          pick(6, 3, 2),
          false,
          (t) => ({ thread: 0.25 * (1 - t) ** 2 }), undefined, undefined, undefined, 'root',
        )
      }
    for (const [i, { random, h, az, arm, girth, sides, slim, lines }] of arms.entries()) {
      // A few arms, and always the leader, carry veins to their end. Their own stream, so the
      // choice is the same at every level of detail and moves nothing else.
      const litArm = i === 12 || rng(seed + 104729 * (i + 1))() < 0.36
      // The lowest arms are the ones seen from beside the trunk.
      const steps = pick(i < 7 ? 14 : 9, 4, 2)
      // An arm grows out of the trunk by a collar. Each line of its skin starts a little under the
      // bark, comes up along it and curves away into the arm, so there is no border where the two
      // meet; and at the bark it has the trunk's own normal and colour, ribs and all.
      const rise = pick(i < 7 ? 5 : 4, 2, 0),
        bends = turning(arm)
      const rest = rise ? ringsBy(steps - rise, (s) => 2 + bends(0.25 + 0.75 * s)) : [0, 0.5, 1]
      const join = (u: number, j: number): Joint => {
        const { inside, from, curve } = lines[rise && Math.round(u * sides)]
        if (j > rise || !rise) {
          const t = from + (1 - from) * rest[j - rise]
          return { p: slim(u, t), t }
        }
        // A curve from along the bark to along the arm.
        const q = j ? 0.12 + (0.88 * (j - 1)) / (rise - 1) : 0
        const p = j
          ? curve[1].clone().multiplyScalar((1 - q) ** 2).addScaledVector(curve[2], 2 * q * (1 - q)).addScaledVector(curve[3], q * q)
          : curve[0].clone()
        const { normal, tint } = onTrunk(p)
        return {
          p,
          t: inside + (from - inside) * q * q,
          of: { share: Math.min(1, 1.14 * (1 - q)) ** 1.5, normal: normal(), tint: tint(), hush: Math.min(1, 0.5 + 2 * (1 - q)) },
        }
      }
      // The lowest arms and the lit ones carry the trunk's veins on, thinning toward their end.
      limb(arm, girth, sides, steps, false, (t) => ({
        thread: i < 5 || litArm ? 0.8 * (1 - 0.6 * t) : 0,
      }), undefined, join)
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
        // A cluster whose needles carry veins has its light already.
        const slot = litTwig ? -1 : CLUSTER_OF[tier][j],
          heart = twig(0.55)
        for (let l = 0; l < n; l++) {
          const angle = l * 2.4,
            origin = twig(0.25 + (0.72 * l) / n)
          const reach = size * (0.52 + 0.58 * random())
          const lift = size * (0.24 + (0.6 * l) / n + 0.23 * random())
          blade(tier !== 2 && !coarse, (u, v) => {
            const p = polar(
              angle,
              reach * v,
              lift * v + 0.14 * (1 - abs(2 * u - 1)) * (1 - v),
              (u - 0.5) * pick(0.41, 0.41, 1.2) * (1 - v) * size,
            ).add(origin)
            return {
              p,
              tint: color(l % 3 ? 0x064366 : 0x34799a).lerp(color(0xe7ffff), v),
              vein: 0.5,
              // A foot counts from its middle: the far mesh's needles are as wide as a cluster, so there one of them carries the light.
              thread: litTwig ? 0.2 + 0.5 * (1 - v) : slot < 0 || (tier === 2 && l !== 1) ? 0 : -Math.max(0, 1 - (v ? p : origin).distanceTo(heart) / CLUSTER_REACH),
              core: slot < 0 ? 0 : (4 * i + slot + 1) / CLUSTERS,
            }
          })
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
    const hero = growTimber(grow, kind),
      mid = grow(kind, 1, 802),
      far = grow(kind, 2, 802),
      cast = grow(kind, 1, 802, undefined, true)
    const box = hero.boundingBox!.clone().union(mid.boundingBox!).union(far.boundingBox!)
    const centerY = (box.min.y + box.max.y) / 2
    const radius = Math.hypot(
      Math.max(-box.min.x, box.max.x),
      (box.max.y - box.min.y) / 2,
      Math.max(-box.min.z, box.max.z),
    )
    return { kind, hero, mid, far, cast, centerY, radius }
  })
}
export type BuiltGlacialVariant = ReturnType<typeof buildGlacialVariants>[number]
