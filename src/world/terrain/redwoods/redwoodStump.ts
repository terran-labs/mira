import { rng } from '../noise'
import { barkUV, sprayUV } from '../conifers/coniferAtlasPaint'
import { MeshOut, add, cross, norm, sub, v3, type Vec } from '../conifers/coniferTree'
import { barkTint, DEFAULT_REDWOOD_LOOK, type RedwoodLook } from './redwoodLook'

const TAU = Math.PI * 2
const SIDES = 72
type Tint = [number, number, number]

/** Solid contact envelope, centred on the ground origin. The broken lip,
 * scorched well and root folds are visual details of this cylinder. */
export function redwoodStumpSize(seed: number) {
  const random = rng(seed)
  return { radius: 2.1 + 0.65 * random(), height: 2.15 + random() }
}

function rimFern(out: MeshOut, foot: Vec, bearing: number, size: number, far: boolean) {
  // Bend a fine two-ranked spray along each arch. Keep its endpoints in
  // the distant silhouette and let the needle tile supply the pinnae.
  const steps = far ? 1 : 5
  for (let k = 0; k < 6; k++) {
    const a = bearing + k * 2.4
    const right = v3(-Math.sin(a), 0, Math.cos(a))
    const reach = size * (1 - k * 0.105)
    const first = out.position.length / 3
    for (let j = 0; j <= steps; j++) {
      const t = j / steps
      const r = reach * t ** 1.45
      const rise = size * (1.45 * t - (1.65 - k * 0.19) * t * t)
      const p = add(foot, v3(Math.cos(a) * r, rise, Math.sin(a) * r))
      const n = norm(v3(Math.cos(a) * t, 1, Math.sin(a) * t))
      const w = size * (0.18 + 0.09 * Math.sin(t * Math.PI))
      for (const side of [-1, 1]) {
        const edge = add(p, right, side * w)
        edge.y += side * w * Math.sin(t * 2 + k) * 0.41
        out.vertex(edge, n, 0.95 + 0.52 * t, [1.52, 1.26, 0.63], sprayUV('pine', t, (side + 1) / 2), 1)
      }
      if (j) {
        const i = first + j * 2
        out.quad(i - 2, i - 1, i + 1, i)
      }
    }
  }
}

/** An old ring centre. Both levels sample one torn edge and use the same
 * moss pockets and fern roots. No imported assets or rendering dependency. */
export function redwoodStump(seed: number, level: 'near' | 'far', look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const { radius, height } = redwoodStumpSize(seed)
  const random = rng(seed ^ 0x7315)
  const phase = random() * TAU
  const wound = random() * TAU
  const hollowness = 0.63 + 0.11 * random()
  const out = new MeshOut()
  const far = level === 'far'
  const stride = far ? 3 : 1
  const profiles = Array.from({ length: SIDES }, (_, k) => {
    const angle = k * TAU / SIDES
    const grain = Math.sin(angle * 7 + phase) + 0.48 * Math.cos(angle * 11 - phase)
    const cleft = Math.exp(5 * (Math.cos(angle - wound) - 1))
    const splinter = random() ** 6 * 0.37
    // Leave room for the broken fibres on the upper surface.
    const top = Math.min(3.91, height + 0.1 + 0.26 * Math.sin(3 * angle + phase)
      + 0.11 * grain + splinter - cleft * height * 0.58)
    const width = radius + 0.088 * grain
    const inside = radius * hollowness + 0.12 * Math.sin(angle * 4 + phase)
    const moss = Math.max(0, Math.sin(4 * angle + phase) * 0.58 + Math.cos(7 * angle) * 0.3 + 0.35)
    const point = (r: number, y: number) => v3(r * Math.cos(angle + 0.014 * y), y, r * Math.sin(angle + 0.014 * y))
    // Even the deepest root fold stays within 25 cm of the cylinder.
    const foot = width + 0.095 + 0.015 * grain
    const lip = width - 0.09
    // From buried roots up the outside, across the shredded sapwood,
    // down the charred heartwood and into the bottom of the hollow.
    const ring = [
      point(foot, -0.72), point(foot, 0.04), point(width, 0.61),
      point(lip, top - 0.19), point(lip - 0.045, top),
      point((lip + inside) / 2, top - 0.12 + 0.47 * splinter + 0.058 * Math.cos(19 * angle)),
      point(inside, top - 0.31 - 0.51 * splinter),
      point(inside - 0.04, 0.42 + random() * 0.17), point(inside * 0.68, 0.31),
    ]
    // The near mesh trades the buried inner ring for torn fibres at the lip.
    if (!far) ring.pop()
    return { angle, ring, cleft, moss }
  })
  const rows = profiles[0].ring.length
  const floor = out.vertex(v3(0, 0.23, 0), v3(0, 1, 0), 0.012, [1, 1, 1], barkUV('redwood', 0.5, 0.5), 0)
  // Split the UVs at both edges of the exposed wood. The grain on the
  // fracture runs across the trunk. Bark follows its length on either side.
  for (const [from, to] of [[0, 4], [4, 6], [6, rows - 1]]) {
    const strideY = to - from + 1
    const steps = SIDES / 6 / stride
    for (let sector = 0; sector < 6; sector++) for (let j = 0; j <= steps; j++) {
      const k = ((sector * steps + j) * stride) % SIDES
      const { angle, ring, moss, cleft } = profiles[k]
      const before = profiles[(k + SIDES - stride) % SIDES].ring
      const after = profiles[(k + stride) % SIDES].ring
      for (let row = from; row <= to; row++) {
        const p = ring[row]
        const along = sub(ring[Math.min(rows - 1, row + 1)], ring[Math.max(0, row - 1)])
        const n = norm(cross(along, sub(after[row], before[row])))
        let i: number
        if (from === 4) {
          const uv = barkUV('alder', 0.5 + 0.16 * p.x, 0.5 + 0.16 * p.z)
          const shade = row === 6 ? 0.12 : row === 5 ? 0.69 : 0.95
          i = out.vertex(p, n, shade, [1.03 - moss * 0.44, 0.63 + moss * 0.16, 0.39], uv, 0)
        } else {
          const green = row === 3 ? moss * 0.3 : row === 4 ? moss * 0.78 : 0
          const bark = barkTint(look, angle, p.y, Math.sin(angle + phase))
          const tint: Tint = [bark[0] * (1 - green * 0.68), bark[1] + green * 0.62, bark[2] * (1 - green * 0.4)]
          const shade = row >= 6 ? (row === 6 ? 0.105 : 0.029)
            : (row < 2 ? 0.48 : 0.94) * (1 - cleft * 0.76)
          const v = row <= 3 ? (p.y + 0.72) / (ring[3].y + 0.72) * 0.72 : 0.72 + (row - 3) * 0.055
          i = out.vertex(p, n, shade, tint, barkUV('redwood', j / steps, v), 0)
        }
        if (j && row > from) out.quad(i - strideY - 1, i - strideY, i, i - 1)
        if (j && row === rows - 1) out.tri(floor, i, i - strideY)
      }
    }
  }
  if (!far) {
    // Clusters of two unequal shards along the grain of the snapped edge.
    const fibres = rng(seed ^ 0x781)
    for (let group = 0; group < 12; group++) {
      const k = group * 6 + Math.floor(fibres() * 5)
      const height = 0.15 + 0.48 * fibres()
      for (const offset of [0, 1]) {
        const { angle, ring } = profiles[k + offset]
        const foot = add(ring[4], sub(ring[5], ring[4]), 0.29 + 0.43 * fibres())
        const rise = Math.min(4 - foot.y, height * (offset ? 0.48 : 1))
        const across = v3(-Math.sin(angle), 0, Math.cos(angle))
        const outward = v3(Math.cos(angle), 0, Math.sin(angle))
        const tip = add(add(foot, across, 0.18 * fibres() - 0.09), outward, 0.08 - 0.23 * fibres())
        tip.y += rise
        const end = out.vertex(tip, norm(add(outward, v3(0, 1, 0))), 1.2, [1, 0.9, 0.72], barkUV('redwood', 0.49, 0.55), 0)
        const width = 0.055 + 0.085 * fibres()
        for (let j = 0; j < 6; j++) {
          const a = j * TAU / 6
          const n = add(add(v3(0, 0.18, 0), outward, Math.cos(a)), across, Math.sin(a))
          const p = add(add(foot, outward, 0.056 * Math.cos(a)), across, width * Math.sin(a))
          p.y -= 0.16 + Math.cos(a) * 0.06
          const v = out.vertex(p, norm(n), 0.6, [1.08, 0.91, 0.75], barkUV('redwood', 0.42 + 0.02 * j, 0.23), 0)
          out.tri(v, end, j === 5 ? end + 1 : v + 1)
        }
      }
    }
  }
  // Choose damp shelves, keeping each colony clear of the last.
  const candidates = profiles.filter((_, i) => i % 3 === 0)
  const planted: number[] = []
  for (const shelf of candidates.sort((a, b) => b.moss - a.moss)) {
    if (planted.some(a => Math.cos(a - shelf.angle) > 0.77)) continue
    planted.push(shelf.angle)
    rimFern(out, shelf.ring[5], shelf.angle + random(), 0.42 + random() * 0.39, far)
    if (planted.length === 5) break
  }
  return out.build()
}
