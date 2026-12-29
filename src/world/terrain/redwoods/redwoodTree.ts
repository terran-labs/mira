import { barkTint, DEFAULT_REDWOOD_LOOK, REDWOOD_LOOKS, type RedwoodLook } from './redwoodLook'
import { rng } from '../noise'
import { barkUV, sprayUV } from '../conifers/coniferAtlasPaint'
import { add, cross, len, MeshOut, norm, smooth, sub, v3, type Vec, type ConiferLevel } from '../conifers/coniferTree'
import { leafCard, limb } from '../conifers/broadleafTree'

export type RedwoodForm = 'giant' | 'old' | 'young'

/** The stand renderer uses the light mesh out to this distance for mature
 * redwoods. Young trees use the ordinary conifer handover. */
export const REDWOOD_SPECIES = {
  redwood: { farReach: 120 },
  redwoodYoung: {},
} as const

const tau = 2 * Math.PI
const radial = (a: number) => v3(Math.cos(a), 0, Math.sin(a))

/** How far a young trunk swells at its foot, as a share of a giant's. */
const YOUNG_FLARE = 0.19

// A rib follows its own path and peters out at its own height. Two ribs
// converge into one buttress above the ground.
export function redwoodTrunk(seed: number, young: boolean, broken: boolean) {
  const random = rng(seed)
  const phase = random() * tau
  const lean = radial(phase)
  const top = broken ? 57.5 : 61.3
  const axis = (y: number) => add(v3(0, y, 0), lean, smooth(30, 62, y) * (0.6 + 0.43 * Math.sin(0.23 * y + phase)))
  const radius = (y: number) => young
    ? y <= 24 ? 1.05 - Math.max(0, y) * 0.35 / 24 : 0.7 - 0.65 * (y - 24) / 38
    : y <= 30 ? 2 - Math.max(0, y) * 0.65 / 30 : 1.35 - 1.25 * ((y - 30) / 32) ** 1.2
  const ribs = Array.from({ length: 7 }, (_, i) => ({
    angle: phase + i * tau / 7 + random() * 0.23,
    height: i === 0 ? 11 : 8 + 3 * random(),
    size: i === 0 ? 1 : 0.84 + random() * 0.16,
    width: 21 + 13 * random(),
    drift: i === 1 ? -0.79 : random() * 0.28 - 0.14,
  }))
  const surface = (y: number, a: number) => {
    const h = Math.max(0, y)
    let fold = 0
    for (const rib of ribs) {
      const distance = a - rib.angle - rib.drift * smooth(0, 8, h)
      fold += rib.size * Math.exp(rib.width * (Math.cos(distance) - 1)) * (1 - smooth(3, rib.height, h))
    }
    const grooves = 0.041 * Math.cos(13 * a + phase) + 0.019 * Math.sin(21 * a - 0.13 * h)
    const burl = Math.exp(-((h - 3.25) ** 2) * 4 - 43 * (1 - Math.cos(a - phase - 2.2)))
    const buttress = Math.min(1, fold)
    // Cut the valleys into the root flare. Keep the crests against the
    // cylindrical foot, then blend them into the stem above the bumper.
    const skirt = 0.72 * Math.exp(-h * 0.97)
    const taper = 1 - smooth(3, 10, h)
    const crest = 0.38 * taper + skirt
    const depth = 0.4 + 0.26 * Math.exp(-h * 0.94)
    const recess = depth * (1 - buttress) - grooves - 0.11 * burl
    const r = radius(y) + (young ? YOUNG_FLARE : 1) * Math.min(1.1, crest - recess * taper)
    return add(axis(y), radial(a + 0.009 * y), r)
  }
  return { axis, radius, surface, phase, top, young }
}

function column(out: MeshOut, tree: ReturnType<typeof redwoodTrunk>, look: RedwoodLook, far: boolean) {
  // Keep the light trunk behind the solid stem as it fades in. A long
  // chord from the flare to the upper column bridged the hollows, exposing
  // the handover dither as rows of dots. Follow the lower rings first.
  const bands = far ? [[-1.3, 0, 1, 3, 8.5, 22, 30, 50, tree.top]] : [
    [-1.3, 0, 0.35, 0.7, 1, 1.6], [1.6, 2.5, 3, 3.3, 3.7, 4.5], [4.5, 5.8, 7, 8.5],
    [8.5, 11, 16, 22], [22, 30, 37], [37, 44, 50], [50, 56, tree.top],
  ]
  const sectors = far ? 1 : tree.young ? 3 : 6
  const steps = 8, flare = tree.young ? YOUNG_FLARE : 1
  // Split only at tile seams. Compute the same smooth normal on either side.
  for (const heights of bands) for (let sector = 0; sector < sectors; sector++) {
    const first = out.position.length / 3
    for (const [row, y] of heights.entries()) for (let j = 0; j <= steps; j++) {
      const a = (steps * sector + j) * tau / (sectors * steps)
      const surface = tree.surface(y, a)
      const p = far && y <= 8.5
        ? add(tree.axis(y), radial(a + 0.009 * y), tree.radius(y) + flare * (y <= 0 ? 0.31 : y <= 1 ? 0.05 : y <= 3 ? -0.09 : -0.03))
        : surface
      const dy = sub(tree.surface(y + 0.01, a), tree.surface(y - 0.01, a))
      const da = sub(tree.surface(y, a + 0.045), tree.surface(y, a - 0.045))
      const normal = norm(cross(dy, da))
      const fold = tree.radius(y) - len(sub(surface, tree.axis(y)))
      const fire = Math.cos(a - tree.phase - 1.8 + 0.05 * Math.sin(2 * y))
      const char = y < 4.5 ? smooth(0.925 + 0.014 * Math.max(0, y), 1, fire) * (1 - smooth(2.4, 4.5, y)) : 0
      const tint = barkTint(look, a, y, Math.sin(a + tree.phase))
      // Thread each strip through successive bands. Adjacent strips stay
      // joined at the edges, but the furrows cross and fork within them.
      const t = (y - heights[0]) / (heights[heights.length - 1] - heights[0])
      const s = j / steps
      const braid = Math.sin(1.82 * y + a * 3 + tree.phase) + 0.43 * Math.sin(3.89 * y - a * 5)
      const u = s + Math.sin(s * Math.PI) * (0.034 * Math.sin(a * 3 + tree.phase) + 0.021 * braid)
      const v = t + 0.067 * Math.sin(t * Math.PI) * Math.sin(a * 4 + tree.phase)
      const weather = 0.5 + 0.5 * Math.cos(a - tree.phase)
      tint[0] *= 1 - 0.26 * weather
      tint[1] *= 1 + 0.13 * weather
      tint[2] *= 1 + 0.4 * weather
      // Worn faces gather grey fibres while the recesses keep the red.
      const crest = smooth(0.08, 0.41, -fold) * (1 - smooth(4.5, 8.5, y))
      tint[0] *= 1 - crest * 0.08
      tint[1] *= 1 + crest * 0.14
      tint[2] *= 1 + crest * 0.28
      const shadow = 1 - 0.42 * smooth(-0.45, 0.05, fold) * (1 - smooth(3, 8, y))
      const shade = shadow * (1 - char * 0.94) * (0.46 + 0.54 * smooth(-0.4, 1.5, y))
      out.vertex(p, normal, shade, tint, barkUV('redwood', u, v), 0)
      if (j && row) {
        const k = first + row * (steps + 1) + j
        out.quad(k - steps - 2, k - 1, k, k - steps - 1)
      }
    }
    if (!far && heights[heights.length - 1] === tree.top) {
      const cap = out.vertex(tree.axis(tree.top), v3(0, 1, 0), 0.85, [1, 0.8, 0.6], barkUV('redwood', 0.5, 0.5), 0)
      for (let k = cap - steps; k < cap; k++) out.tri(cap, k, k - 1)
    }
  }
}

// The two moving corners stay on the root and tip edges. Interpolate the
// finished attributes (including crown occlusion) along those edges so
// both triangles retain their original shading and texture coordinates.
function trimCorner(out: MeshOut, corner: number, fixed: number, fraction: number) {
  for (const values of [out.position, out.normal, out.color, out.uv]) {
    const stride = values === out.uv ? 2 : 3
    for (let i = 0; i < stride; i++) {
      const k = corner * stride + i
      values[k] += fraction * (values[fixed * stride + i] - values[k])
    }
  }
}

/** One feathered shoot. Attach its centreline to the limb, then twist
 * the tip down independently of the neighbouring sprays. */
function spray(out: MeshOut, cards: number[], root: Vec, tip: Vec, width: number, roll: number, tone: number) {
  const d = norm(sub(tip, root))
  const side = norm(cross(d, v3(0, 1, 0)))
  const up = cross(side, d)
  const first = out.position.length / 3
  for (const [i, p] of [root, tip].entries()) {
    const angle = roll * (i ? 1.22 : 0.78)
    const across = add(v3(0, 0, 0), side, Math.cos(angle))
    const axis = add(across, up, Math.sin(angle))
    for (const hand of [-1, 1]) {
      const q = add(p, axis, hand * width * (i ? 0.83 : 1))
      const n = norm(v3(q.x, 3 + (q.y - 37) * 0.15, q.z))
      const depth = smooth(0.8, 6, Math.hypot(q.x, q.z))
      out.vertex(q, n, tone * (0.57 + depth * 0.37 + i * 0.13), [1, 1, 1], sprayUV('pine', i, (hand + 1) / 2), 1)
    }
  }
  cards.push(first)
  out.quad(first, first + 1, first + 3, first + 2)
}

/** Flare the collar into the wood and leave a sliver of sapwood at the break. */
function stub(out: MeshOut, root: Vec, tip: Vec, a: number, look: RedwoodLook) {
  const axis = norm(sub(tip, root))
  const side = radial(a + Math.PI / 2)
  const up = cross(axis, side)
  const tint = barkTint(look, a, root.y, 0)
  const sides = 9
  const cap = out.vertex(add(tip, axis, -0.028), axis, 1.41, [1, 1, 0.87], barkUV('redwood', 0.42, 0.4), 0)
  for (let j = 0; j <= sides; j++) {
    const angle = tau * j / sides
    const n = add(add(v3(0, 0, 0), side, Math.cos(angle)), up, Math.sin(angle))
    const split = 0.071 * Math.sin(4 * angle + a) + 0.046 * Math.cos(angle)
    const u = 0.3 + 0.29 * j / sides
    const shoulder = add(root, axis, 0.215 - 0.028 * n.y)
    const k = out.vertex(add(root, n, 0.179), norm(add(n, axis, 1.85)), 0.79, tint, barkUV('redwood', u, 0.19), 0)
    out.vertex(add(shoulder, n, 0.166 - 0.025 * n.y), norm(add(n, axis, 0.43)), 0.88, tint, barkUV('redwood', u, 0.24), 0)
    out.vertex(add(add(root, axis, 0.34), n, 0.094), norm(add(n, axis, 0.18)), 0.74, tint, barkUV('redwood', u, 0.29), 0)
    out.vertex(add(add(tip, axis, split), n, 0.066), n, 0.92, [0.92, 1.14, 1.21], barkUV('redwood', u, 0.44), 0)
    if (j) {
      for (let row = 0; row < 3; row++) {
        const b = k + row
        out.quad(b - 4, b, b + 1, b - 3)
      }
      out.tri(k - 1, k + 3, cap)
    }
  }
}

/** Mid is permanent. Detail fills the same boughs, hero emits their union for the lab. */
export function redwoodTree(form: RedwoodForm, seed: number, level: ConiferLevel | 'far' | 'bake' | 'farBake', look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const { foliage, spread } = REDWOOD_LOOKS[look]
  const out = new MeshOut()
  const random = rng(seed)
  const young = form === 'young', old = form === 'old'
  const broken = form === 'giant' && (seed & 1) === 0
  const torn = form === 'giant' && !broken
  const tree = redwoodTrunk(seed, young, broken)
  const cards: number[] = []
  const far = level === 'far' || level === 'farBake'
  if (level !== 'detail') column(out, tree, look, far)
  const base = level !== 'detail', detail = level === 'detail' || level === 'hero'
  const crown = { center: v3(0, young ? 35 : 46, 0), radius: v3(6.4, young ? 28 : 19, 6.4) }
  const phase = random() * tau
  const count = young ? 65 : old ? 49 : 43
  const fork = tree.axis(47)
  const elbowTop = add(tree.axis(51), v3(-2.3, 0, 0.84))
  const second = add(tree.axis(61), v3(-1.87, 0, 0.45))
  if (base && broken) limb(out, crown, [fork, elbowTop, second], 0.48, 0.08, 'redwood')
  for (let i = 0; i < count; i++) {
    const t = (i + random() * 0.8) / count
    const low = i < 7
    const secondary = broken && i >= count - 9
    const high = secondary ? (i - count + 9) / 8 : Math.max(0, (i - 7) / (count - (broken ? 17 : 8)))
    const start = young ? 11 : torn ? 23.5 : old ? 24 : 24.8
    const rise = young ? 5 : 6
    const bottom = start + rise
    const lift = young ? 0 : (old ? 2.4 : 3.2) * (1 - smooth(0.12, 0.45, t))
    const y = secondary ? 51 + high * 10 : low ? start + lift + rise * i / 7
      : bottom + lift + (tree.top - bottom) * high + (1 - high) * Math.sin(t * 32 + phase) * 0.69
    const huge = torn && i === 0
    let a = huge ? 0.12 : i * 2.4 + random() * 0.92
    // Missing neighbours leave windows on opposite faces of the crown.
    if (!young && !secondary) {
      if (y > 36 && y < 40 && Math.cos(a - phase) > 0.32) a += 1.8
      if (y > 48 && y < 52 && Math.cos(a - phase + 2.5) > 0.46) a -= 1.76
    }
    const d = radial(a), side = radial(a + Math.PI / 2)
    const r = secondary ? 0.28 - 0.2 * high : tree.radius(y)
    const origin = secondary ? add(elbowTop, sub(second, elbowTop), high) : tree.axis(y)
    const size = young ? 5.9 - 3.95 * t ** 1.7 : old ? 8.86 - 4.37 * high ** 4
      : secondary ? 4.83 - 2.12 * high : broken ? 8.67 - 3.15 * high ** 3
        : (8.2 + 0.79 * d.x) * (1 - 0.58 * high ** 3.8)
    // The old tops flatten out. Only a young stem ends in a spire.
    const taper = 1 - (young ? 0.68 : secondary ? 0.38 : 0.11) * smooth(0.83, 1, high)
    const reach = huge ? 8.9 : size * taper * (0.86 + random() * 0.14) * (low && !young ? 0.88 + i * 0.018 : 1)
    const root = add(origin, d, r * 0.68)
    const drop = (huge ? 3.1 : 2.66 - 3.14 * t) * (0.74 + random() * 0.42)
    const elbow = add(add(root, d, (reach - r) * 0.39), v3(0, 1, 0), -drop * 0.64)
    const arch = add(add(origin, d, reach * 0.79), v3(0, 1, 0), -drop)
    const end = add(add(add(origin, d, reach), side, random() - 0.5), v3(0, 1, 0), 0.38 - drop * 0.84)
    if (torn && y > 39 && y < 45 && d.x < 0.48) {
      if (base && !far && d.x < -0.77) limb(out, crown, [root, elbow], 0.28, 0.14, 'redwood')
      continue
    }
    // Short shoots on the inner bough drape over the stem. Keep this
    // layer even on the light mesh so the centre stays dark in silhouette.
    const shoots = rng(seed * 173 + i)
    const top = high > 0.89
    const depth = young ? 0.76 : secondary ? 0.82 : 1
    const skirt = depth * taper * (low ? 0.77 : 1)
    const innerPairs = young ? 2 : 3
    if (base) for (let j = 0; j < (far ? 1 : innerPairs); j++) {
      const bearing = a + j * 2.35
      const forward = radial(bearing)
      const across = radial(bearing + Math.PI / 2)
      const anchor = add(origin, forward, r * 0.97)
      for (const hand of [-1, 1]) {
        const extent = skirt * (1 + 0.21 * Math.sin(i * 4.1 + hand + j))
        const rise = top && j === 1 ? (secondary ? -0.83 : 0.23) : -(far ? 4.9 : 3.85) * extent
        const outer = add(add(anchor, forward, (top ? 1.45 : 2.24) * extent), across, hand * 2.06 * extent)
        const point = add(outer, v3(0, 1, 0), rise)
        spray(out, cards, anchor, point, extent * (far ? 2.57 : 1.48), hand * 0.56, foliage * 0.86)
      }
    }
    // Divert a few outer sprays from the crowded lower whorls to
    // short shoots on the scar. Its missing long limbs still show in profile.
    const scar = torn && i >= 4 && i < 16
    if (scar && base) {
      const axis = tree.axis(39.7 + 0.57 * (i - 4))
      const bearing = i * 2.4 + phase
      const foot = add(axis, radial(bearing), 0.81)
      const tip = add(add(foot, radial(bearing + 0.41), 2.85), v3(0, -3.97, 0))
      spray(out, cards, foot, tip, 2.28, 0.17, foliage * 0.87)
    }
    if (far) {
      for (const hand of [-1, 1]) {
        if (scar && hand < 0) continue
        const outer = add(add(end, side, hand * reach * 0.24), v3(0, -1, 0), reach * 0.19)
        spray(out, cards, add(root, sub(elbow, root), 0.46), outer, reach * spread * 0.41, hand * 0.84, foliage)
      }
      continue
    }
    if (base) limb(out, crown, [root, elbow, arch, end], huge ? 0.46 : 0.19 - t * 0.1, 0.018, 'redwood')
    // The last four pairs only draw up close. Their random draws follow
    // the permanent sprays, so switching levels never moves a branch.
    const pairs = (young ? 8 : 12) - innerPairs
    for (let j = 0; j < pairs + (detail ? 4 : 0); j++) {
      const fine = j >= pairs
      const f = fine ? 0.52 + (j - pairs) * 0.105 : 0.17 + (j + 0.35) * 0.83 / pairs
      for (const hand of [-1, 1]) {
        const u = f + 0.02 * shoots()
        const p = u < 0.42 ? add(root, sub(elbow, root), u / 0.42)
          : u < 0.79 ? add(elbow, sub(arch, elbow), (u - 0.42) / 0.37)
            : add(arch, sub(end, arch), (u - 0.79) / 0.21)
        const hanging = j % 2 === 1
        const span = reach * (fine ? 0.235 : 0.47) * (0.82 + 0.32 * shoots()) * (1 - 0.41 * u ** 3)
        const front = Math.min(span * (0.42 + 0.44 * shoots()), reach * (1.06 - u))
        const outer = add(add(p, d, front), side, hand * span * (hanging ? 0.45 : 0.83))
        const tip = add(outer, v3(0, -1, 0), span * ((hanging ? 0.86 : 0.32) + 0.31 * shoots()))
        const roll = hand * ((hanging ? 0.98 : 0.08) + 0.66 * shoots())
        if (scar && j === 0 && hand < 0) continue
        if (fine || base) spray(out, cards, p, tip, Math.min(1.31, span * (fine ? 0.3 : 0.35) * spread), roll, foliage)
      }
    }
  }
  if (detail) {
    // Five round stubs with collars use the same triangles as nine simple pegs.
    for (let i = 0; i < 5; i++) {
      const y = young ? 5 + random() * 5 : 6 + random() * 21, a = random() * tau
      const root = add(tree.surface(y, a - 0.009 * y), radial(a), -0.16)
      const tip = add(root, v3(Math.cos(a), 0.4, Math.sin(a)), 0.49 + random() * 0.61)
      stub(out, root, tip, a, look)
      if (i % 2 === 0) for (const turn of [-0.6, 0, 0.6]) {
        const bud = add(tip, norm(sub(root, tip)), 0.13)
        const shoot = norm(add(radial(a + turn), v3(0, 1, 0), random()))
        // The card fades near the lens. Give it a short woody rachis
        // that stays attached to the side of the stub through that fade.
        limb(out, crown, [bud, add(bud, shoot, 0.3)], 0.017, 0.005, 'redwood')
        leafCard(out, { center: root, radius: v3(2, 2, 2) }, 'pine', bud,
          shoot, 1.2, 0.44, turn, 0.13, 0.92)
      }
    }
  }
  // Leaves may overhang the bough tip but must fit the planting clearance.
  const limit = young ? 6.5 : 9.5 // forestKinds planting radii
  for (let k = 0; k < out.position.length; k += 3) {
    const distanceSq = out.position[k] ** 2 + out.position[k + 2] ** 2
    if (distanceSq > limit * limit) {
      const scale = limit / Math.sqrt(distanceSq)
      out.position[k] *= scale
      out.position[k + 2] *= scale
    }
  }
  // Trim after the clearance clamp so even the outermost sprays keep
  // their shape. The two cuts leave a filtering margin in the 244 texel
  // mask. The bake needs the full cards for its coarser alpha samples.
  if (level !== 'bake' && level !== 'farBake') for (const first of cards) {
    trimCorner(out, first + 1, first, 72 / 244)
    trimCorner(out, first + 2, first + 3, 39 / 244)
  }
  return out.build()
}
