import { barkTint, DEFAULT_REDWOOD_LOOK, REDWOOD_LOOKS, type RedwoodLook } from './redwoodLook'
import { rng } from '../noise'
import { barkUV } from '../conifers/coniferAtlasPaint'
import { add, cross, len, MeshOut, norm, smooth, sub, v3, type ConiferLevel } from '../conifers/coniferTree'
import { leafCard, limb } from '../conifers/broadleafTree'

export type RedwoodForm = 'giant' | 'old' | 'young'

const tau = 2 * Math.PI
const radial = (a: number) => v3(Math.cos(a), 0, Math.sin(a))

/** The first 30 m follow the collision taper. Only the roots spread outside it. */
function trunk(seed: number, young: boolean) {
  const phase = rng(seed)() * tau
  const lean = radial(phase)
  const axis = (y: number) => add(v3(0, y, 0), lean, smooth(30, 62, y) * (0.6 + 0.43 * Math.sin(0.23 * y + phase)))
  const radius = (y: number) => y <= 30 ? 2 - Math.max(0, y) * 0.65 / 30
    : 1.35 - 1.19 * ((y - 30) / 32) ** 1.2
  const surface = (y: number, a: number) => {
    const angle = a + 0.009 * y
    const t = a + phase + 0.08 * Math.sin(3 * a + 0.12 * y)
    const fold = (0.5 + 0.5 * Math.cos(7 * t + 0.48 * Math.sin(5 * t))) ** 2
    const grooves = 0.032 * Math.cos(13 * t) + 0.013 * Math.sin(21 * t)
    const root = (0.28 + 0.76 * fold) * Math.max(0, 1 - Math.max(y, 0) / 1.24) ** 2
    const burl = Math.exp(-((y - 3.25) ** 2) * 4 - 43 * (1 - Math.cos(a - phase)))
    const relief = (fold - 0.38) * (0.06 + 0.11 * Math.exp(-Math.max(0, y) / 6)) + grooves + 0.105 * burl
    const r = radius(y) + (young ? 0.74 : 1) * (root + relief * (1 - smooth(9, 32, y)))
    return add(axis(y), radial(angle), r)
  }
  return { axis, radius, surface, phase }
}

function column(out: MeshOut, tree: ReturnType<typeof trunk>, look: RedwoodLook) {
  const bands = [
    [-1.3, 0, 0.35, 0.7, 1, 1.6, 2.5, 3, 3.3, 3.7, 4.5],
    [4.5, 7, 11], [11, 16], [16, 22], [22, 30], [30, 37], [37, 44], [44, 50], [50, 56], [56, 60, 62],
  ]
  // Split only at tile seams. Compute the same smooth normal on either side.
  for (const heights of bands) for (let sector = 0; sector < 6; sector++) {
    const first = out.position.length / 3
    for (const [row, y] of heights.entries()) for (let j = 0; j <= 8; j++) {
      const a = (8 * sector + j) * tau / 48
      const p = tree.surface(y, a)
      const dy = sub(tree.surface(y + 0.01, a), tree.surface(y - 0.01, a))
      const da = sub(tree.surface(y, a + 0.045), tree.surface(y, a - 0.045))
      const normal = norm(cross(dy, da))
      const fold = tree.radius(y) - len(sub(p, tree.axis(y)))
      const fire = Math.cos(a - tree.phase - 1.8 + 0.05 * Math.sin(2 * y))
      const char = smooth(0.925 + 0.014 * Math.max(0, y), 1, fire) * (1 - smooth(2.4, 4.5, y))
      const tint = barkTint(look, a, y, Math.sin(a + tree.phase))
      const v = (y - heights[0]) / (heights[heights.length - 1] - heights[0])
      const shade = (1 - Math.max(-0.16, fold) * 2) * (1 - char * 0.94) * (0.51 + 0.49 * smooth(-0.4, 1.5, y))
      out.vertex(p, normal, shade, tint, barkUV('redwood', j / 8, v), 0)
      if (j && row) {
        const k = first + row * 9 + j
        out.quad(k - 10, k - 1, k, k - 9)
      }
    }
  }
}

/** Mid is permanent. Detail fills the same boughs, hero emits their union for the lab. */
export function redwoodTree(form: RedwoodForm, seed: number, level: ConiferLevel, look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const { foliage, spread } = REDWOOD_LOOKS[look]
  const out = new MeshOut()
  const random = rng(seed)
  const young = form === 'young', broken = form === 'giant' && (seed & 1) === 1
  const tree = trunk(seed, young)
  if (level !== 'detail') column(out, tree, look)
  const base = level !== 'detail', detail = level !== 'mid'
  const crown = { center: v3(0, 46, 0), radius: v3(6.4, 19, 6.4) }
  const phase = random() * tau
  const count = young ? 65 : 82
  for (let i = 0; i < count; i++) {
    // Unequal clusters of limbs separated by short windows of bare sky.
    const t = (i + random() * 0.8) / count
    const y = 29.4 + (broken ? 31 : 31.7) * t + 0.63 * Math.sin(t * 31 + phase) * (1 - t)
    const a = i * 2.4 + random() * 0.92
    const d = radial(a), side = radial(a + Math.PI / 2)
    const r = tree.radius(y)
    const reach = (young ? 4.8 : form === 'old' ? 5.8 : 6.35) * (0.71 + 0.29 * random())
      * (1 - (broken ? 0.31 : 0.74) * t ** (young ? 1.65 : 4))
    const root = add(tree.axis(y), d, r * 0.78)
    const drop = (1.7 - 2.3 * t) * (0.6 + random() * 0.5)
    const elbow = add(add(root, d, (reach - r) * 0.43), v3(0, 1, 0), -drop * 0.72)
    const end = add(add(tree.axis(y - drop), d, reach), side, random() - 0.5)
    const shoot = sub(end, elbow)
    if (base) {
      limb(out, crown, [root, elbow, end], 0.17 - t * 0.09, 0.018, 'redwood')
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
      const y = 6 + random() * 21, a = random() * tau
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
