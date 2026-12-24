import { barkTint, DEFAULT_REDWOOD_LOOK, REDWOOD_LOOKS, type RedwoodLook } from './redwoodLook'
import { rng } from '../noise'
import { barkUV, sprayUV } from '../conifers/coniferAtlasPaint'
import { add, cross, len, MeshOut, norm, smooth, sub, v3, type Vec, type ConiferLevel } from '../conifers/coniferTree'
import { leafCard, limb } from '../conifers/broadleafTree'

export type RedwoodForm = 'giant' | 'old' | 'young'

const tau = 2 * Math.PI
const radial = (a: number) => v3(Math.cos(a), 0, Math.sin(a))

// A rib follows its own path and peters out at its own height. Two ribs
// converge into one buttress above the ground.
function trunk(seed: number, young: boolean, broken: boolean) {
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
    height: i === 0 ? 14 : 5 + 9 * random(),
    size: i === 0 ? 1 : 0.59 + random() * 0.41,
    drift: i === 1 ? -0.79 : random() * 0.28 - 0.14,
  }))
  const surface = (y: number, a: number) => {
    const h = Math.max(0, y)
    let fold = 0
    for (const rib of ribs) {
      const distance = a - rib.angle - rib.drift * smooth(0, 8, h)
      fold += rib.size * Math.exp(24 * (Math.cos(distance) - 1)) * (1 - smooth(0, rib.height, h))
    }
    const grooves = 0.041 * Math.cos(13 * a + phase) + 0.019 * Math.sin(21 * a - 0.13 * h)
    const burl = Math.exp(-((h - 3.25) ** 2) * 4 - 43 * (1 - Math.cos(a - phase - 2.2)))
    const buttress = Math.min(1, fold)
    const root = (0.34 + 0.49 * buttress) * Math.max(0, 1 - h / 2.96) ** 2
    const relief = (0.53 * buttress - 0.23 * (1 - smooth(3, 12, h)) + grooves + 0.17 * burl) * (1 - smooth(8, 15, h))
    const r = radius(y) + (young ? 0.19 : 1) * Math.min(1.1, root + Math.min(0.35, relief))
    return add(axis(y), radial(a + 0.009 * y), r)
  }
  return { axis, radius, surface, phase, top, young }
}

function column(out: MeshOut, tree: ReturnType<typeof trunk>, look: RedwoodLook, far: boolean) {
  const bands = far ? [[-1, 0, 2.5, 8, 18, 30, 44, 53, tree.top]] : [
    [-1.3, 0, 0.35, 0.7, 1, 1.6, 2.5, 3, 3.3, 3.7, 4.5],
    [4.5, 7, 11], [11, 16], [16, 22], [22, 30], [30, 37], [37, 44], [44, 50], [50, 56], [56, tree.top],
  ]
  const sectors = far ? 1 : tree.young ? 3 : 6
  // Split only at tile seams. Compute the same smooth normal on either side.
  for (const heights of bands) for (let sector = 0; sector < sectors; sector++) {
    const first = out.position.length / 3
    for (const [row, y] of heights.entries()) for (let j = 0; j <= 8; j++) {
      const a = (8 * sector + j) * tau / (sectors * 8)
      const p = tree.surface(y, a)
      const dy = sub(tree.surface(y + 0.01, a), tree.surface(y - 0.01, a))
      const da = sub(tree.surface(y, a + 0.045), tree.surface(y, a - 0.045))
      const normal = norm(cross(dy, da))
      const fold = tree.radius(y) - len(sub(p, tree.axis(y)))
      const fire = Math.cos(a - tree.phase - 1.8 + 0.05 * Math.sin(2 * y))
      const char = y < 4.5 ? smooth(0.925 + 0.014 * Math.max(0, y), 1, fire) * (1 - smooth(2.4, 4.5, y)) : 0
      const tint = barkTint(look, a, y, Math.sin(a + tree.phase))
      const v = (y - heights[0]) / (heights[heights.length - 1] - heights[0])
      const shade = (1 - Math.max(-0.16, fold) * 1.3) * (1 - char * 0.94) * (0.51 + 0.49 * smooth(-0.4, 1.5, y))
      out.vertex(p, normal, shade, tint, barkUV('redwood', j / 8, v), 0)
      if (j && row) {
        const k = first + row * 9 + j
        out.quad(k - 10, k - 1, k, k - 9)
      }
    }
    if (!far && heights[heights.length - 1] === tree.top) {
      const cap = out.vertex(tree.axis(tree.top), v3(0, 1, 0), 0.85, [1, 0.8, 0.6], barkUV('redwood', 0.5, 0.5), 0)
      for (let k = cap - 8; k < cap; k++) out.tri(cap, k, k - 1)
    }
  }
}

// Two crossed sprays per distant limb. The branch axis and envelope are
// those of the folded cards, but each plane needs only two triangles.
function distantSpray(out: MeshOut, root: Vec, tip: Vec, width: number, tone: number) {
  const d = norm(sub(tip, root))
  const side = norm(cross(d, v3(0, 1, 0)))
  const n = norm(v3(d.x, 0.48, d.z))
  for (const axis of [side, cross(d, side)]) {
    const first = out.position.length / 3
    for (const [i, p] of [root, tip].entries()) for (const j of [-1, 1]) {
      out.vertex(add(p, axis, j * width), n, tone * (i ? 1.04 : 0.54), [1, 1, 1], sprayUV('pine', i, (j + 1) / 2), 1)
    }
    out.quad(first, first + 1, first + 3, first + 2)
  }
}

/** Mid is permanent. Detail fills the same boughs, hero emits their union for the lab. */
export function redwoodTree(form: RedwoodForm, seed: number, level: ConiferLevel | 'far', look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const { foliage, spread } = REDWOOD_LOOKS[look]
  const out = new MeshOut()
  const random = rng(seed)
  const young = form === 'young', old = form === 'old'
  const broken = form === 'giant' && (seed & 1) === 0
  const torn = form === 'giant' && !broken
  const tree = trunk(seed, young, broken)
  const far = level === 'far'
  if (level !== 'detail') column(out, tree, look, far)
  const base = level !== 'detail', detail = level === 'detail' || level === 'hero'
  const crown = { center: v3(0, young ? 35 : 46, 0), radius: v3(6.4, young ? 28 : 19, 6.4) }
  const phase = random() * tau
  const count = young ? 89 : old ? 94 : 83
  const fork = tree.axis(47)
  const elbowTop = add(tree.axis(51), v3(-2.3, 0, 0.84))
  const second = add(tree.axis(61), v3(-1.87, 0, 0.45))
  if (base && broken) limb(out, crown, [fork, elbowTop, second], 0.48, 0.08, 'redwood')
  for (let i = 0; i < count; i++) {
    const t = (i + random() * 0.8) / count
    const low = i < 7
    const secondary = broken && i >= count - 16
    const high = secondary ? (i - count + 16) / 15 : Math.max(0, (i - 7) / (count - (broken ? 24 : 8)))
    const start = young ? 11 : torn ? 27 : old ? 28 : 29
    const rise = young ? 5 : 9
    const bottom = start + rise
    const y = secondary ? 51 + high * 10 : low ? start + rise * i / 7
      : bottom + (tree.top - bottom) * high + (1 - high) * Math.sin(t * 32 + phase) * 0.69
    const huge = torn && i === 0
    const a = huge ? 0.12 : i * 2.4 + random() * 0.92
    const d = radial(a), side = radial(a + Math.PI / 2)
    const r = secondary ? 0.26 : tree.radius(y)
    const origin = secondary ? add(elbowTop, sub(second, elbowTop), high) : tree.axis(y)
    const size = young ? 5.7 - 4.78 * t : old ? 6.4 - 5.35 * high ** 2.7
      : secondary ? 3.18 - 2.05 * high : broken ? 5.84 - 1.47 * high ** 5
        : (5.21 + 1.01 * d.x) * (1 - 0.81 * high ** 3.5)
    const reach = huge ? 6.92 : Math.max(r + 0.62, size * (0.77 + random() * 0.23) * (low && !young ? 0.56 + i * 0.065 : 1))
    const root = add(origin, d, r * 0.68)
    const drop = (huge ? 2.2 : 1.72 - 2.42 * t) * (0.6 + random() * 0.5)
    const elbow = add(add(root, d, (reach - r) * 0.43), v3(0, 1, 0), -drop * 0.72)
    const end = add(add(add(origin, d, reach), side, random() - 0.5), v3(0, -1, 0), drop)
    if (torn && y > 39 && y < 45 && d.x < 0.48) {
      if (base && !far && d.x < -0.77) limb(out, crown, [root, elbow], 0.28, 0.14, 'redwood')
      continue
    }
    if (far) {
      distantSpray(out, root, end, reach * 0.34 * spread, foliage)
      continue
    }
    const shoot = sub(end, elbow)
    if (base) {
      limb(out, crown, [root, elbow, end], huge ? 0.46 : 0.17 - t * 0.09, 0.018, 'redwood')
      leafCard(out, crown, 'pine', root, sub(end, root), len(sub(end, root)), reach * 0.37 * spread, Math.sin(i) * 0.5, 0.04, foliage)
      leafCard(out, crown, 'pine', elbow, shoot, len(shoot), reach * 0.29 * spread, 1.4, 0.09, foliage)
    }
    if (detail) {
      for (const hand of [-1, 1]) {
        const fork = add(shoot, side, hand * reach * 0.34)
        leafCard(out, crown, 'pine', elbow, fork, len(fork) * 0.85, reach * 0.21, hand * 0.48, 0.19, foliage)
      }
    }
  }
  if (detail) {
    for (let i = 0; i < 9; i++) {
      const y = young ? 3 + random() * 7 : 6 + random() * 21, a = random() * tau
      const root = add(tree.axis(y), radial(a), tree.radius(y) - 0.15)
      const tip = add(root, v3(Math.cos(a), 0.4, Math.sin(a)), 0.5 + random() * 0.8)
      limb(out, crown, [root, tip], 0.13, 0.045, 'redwood')
      if (i % 3 === 0) for (const turn of [-0.6, 0, 0.6]) {
        leafCard(out, { center: root, radius: v3(2, 2, 2) }, 'pine', tip,
          add(radial(a + turn), v3(0, 1, 0), random()), 1.2, 0.44, turn, 0.13, 0.92)
      }
    }
  }
  return out.build()
}
