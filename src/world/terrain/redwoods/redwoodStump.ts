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
  const hollowness = 0.5 + 0.25 * random()
  const out = new MeshOut()
  const far = level === 'far'
  const stride = far ? 3 : 1
  const profiles = Array.from({ length: SIDES }, (_, k) => {
    const angle = k * TAU / SIDES
    const grain = Math.sin(angle * 7 + phase) + 0.48 * Math.cos(angle * 11 - phase)
    const cleft = Math.exp(5 * (Math.cos(angle - wound) - 1))
    const splinter = random() ** 5 * 0.56
    // Leave room for the broken fibres on the upper surface.
    const top = Math.min(3.91, height + 0.18 + 0.22 * Math.sin(3 * angle + phase)
      + 0.11 * grain + splinter - cleft * height * 0.41)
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
      point((lip + inside) / 2, top - 0.035 + 0.21 * splinter),
      point(inside, top - 0.18 - 0.46 * splinter),
      point(inside - 0.04, 0.42 + random() * 0.17), point(inside * 0.68, 0.31),
    ]
    return { angle, ring, cleft, moss }
  })
  const rows = profiles[0].ring.length
  const floor = out.vertex(v3(0, 0.23, 0), v3(0, 1, 0), 0.05, [1, 1, 1], barkUV('redwood', 0.5, 0.5), 0)
  // Shared samples across UV seams keep rounded roots, but the lip
  // turns sharply enough to catch sunlight on individual fibres.
  for (let sector = 0; sector < 6; sector++) {
    const steps = SIDES / 6 / stride
    const first = out.position.length / 3
    for (let j = 0; j <= steps; j++) {
      const k = ((sector * steps + j) * stride) % SIDES
      const { angle, ring, moss, cleft } = profiles[k]
      const before = profiles[(k + SIDES - stride) % SIDES].ring
      const after = profiles[(k + stride) % SIDES].ring
      for (let row = 0; row < rows; row++) {
        const p = ring[row]
        const along = sub(ring[Math.min(rows - 1, row + 1)], ring[Math.max(0, row - 1)])
        const n = norm(cross(along, sub(after[row], before[row])))
        const rim = row >= 3 && row <= 5
        const green = rim ? moss * (row === 3 ? 0.46 : 1) : 0
        const bark = barkTint(look, angle, p.y, Math.sin(angle + phase))
        const tint: Tint = [bark[0] * (1 - green * 0.68), bark[1] + green * 0.62, bark[2] * (1 - green * 0.4)]
        const shade = row >= 6 ? (row === 6 ? 0.27 : 0.085)
          : (row < 2 ? 0.48 : row === 5 ? 1.34 : 0.94) * (1 - cleft * 0.76)
        const v = row <= 3 ? (p.y + 0.72) / (ring[3].y + 0.72) * 0.72 : 0.72 + (row - 3) * 0.055
        const i = out.vertex(p, n, shade, tint, barkUV('redwood', j / steps, v), 0)
        if (j && row) out.quad(i - rows - 1, i - rows, i, i - 1)
      }
      if (j) {
        const i = first + (j + 1) * rows - 1
        out.tri(floor, i, i - rows)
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
