/**
 * Mesh for the `shard` primitive: a leaning blade of black volcanic glass (#542).
 *
 * A kite section (two broad faces meeting at an outer and an inner ridge) tapers to a slanted
 * chisel edge. Faces are flat and the edges crisp, as the art guide asks of monoliths; the
 * closest tier chamfers the four ridges so they catch the light. A lit seam runs up the inner
 * ridge. Every body face collides. It uses the base's existing `trim` and `glow` batches, so
 * there is no new material to warm.
 */
import type { ShardSpec } from './grammar'
import type { BaseDetail, SpaceBaseLod } from './meshBuilder'

type V3 = [number, number, number]
type Mesh = Parameters<BaseDetail>[0]

/** Height fractions of the section rings per tier, and the section scale at each. */
const RINGS: readonly (readonly number[])[] = [[0, 0.5, 0.84], [0, 0.5, 0.84], [0, 0.84], [0]]
const scaleAt = (f: number) => f <= 0.5 ? 1 - 0.52 * f : 0.74 - (f - 0.5) * (0.32 / 0.34)
/** The seam stops short of the foot and the tip. */
const SEAM = [0.05, 0.5, 0.84] as const

export function emitShard(
  m: Mesh, s: ShardSpec, lod: SpaceBaseLod, localGroundY?: (lx: number, lz: number) => number,
): void {
  const nx = Math.cos(s.yaw), nz = Math.sin(s.yaw)
  const tx = -nz, tz = nx
  const centre = (f: number): V3 => [s.x + s.leanX * f, s.y + s.height * f, s.z + s.leanZ * f]
  const at = (f: number, across: number, through: number, y?: number): V3 => {
    const c = centre(f), k = scaleAt(f)
    return [c[0] + tx * across * k + nx * through * k, y ?? c[1], c[2] + tz * across * k + nz * through * k]
  }
  const half = s.width / 2, out = s.depth * 0.38, inn = -s.depth * 0.62
  // Left edge, outer ridge, right edge, inner ridge.
  const kite: readonly (readonly [number, number])[] = [[-half, 0], [0, out], [half, 0], [0, inn]]
  const section: (readonly [number, number])[] = []
  if (lod === 0) {
    // Chamfer each ridge by cutting its corner a short way along both faces.
    for (let i = 0; i < 4; i++) {
      const p = kite[i], before = kite[(i + 3) % 4], after = kite[(i + 1) % 4]
      for (const q of [before, after]) section.push([p[0] + (q[0] - p[0]) * 0.07, p[1] + (q[1] - p[1]) * 0.07])
    }
  } else section.push(...kite)

  // Bury the foot below the lowest ground under it so a cross-slope never shows daylight.
  let bottom = s.y - 5
  if (localGroundY) {
    for (const [a, t] of [[0, 0], ...kite]) {
      const p = at(0, a, t)
      bottom = Math.min(bottom, localGroundY(p[0], p[2]) - 4)
    }
  }

  const inside = centre(0.4)
  // Orient every face away from the blade's axis, whatever order its corners arrive in.
  const face = (a: V3, b: V3, c: V3) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx
    const outward = fx * (a[0] - inside[0]) + fy * (a[1] - inside[1]) + fz * (a[2] - inside[2])
    if (outward >= 0) m.addTri('trim', a, b, c, true)
    else m.addTri('trim', a, c, b, true)
  }

  const fractions = RINGS[lod]
  const rings = fractions.map((f, i) => section.map(([a, t]) => at(f, a, t, i === 0 ? bottom : undefined)))
  const n = section.length
  for (let r = 0; r + 1 < rings.length; r++) {
    const lower = rings[r], upper = rings[r + 1]
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      face(lower[i], lower[j], upper[j])
      face(lower[i], upper[j], upper[i])
    }
  }

  // The chisel edge: its high end over the right side, its low end over the left.
  const high = centre(1), low = centre(0.9)
  const tips: readonly V3[] = [
    [low[0] - tx * s.width * 0.12, low[1], low[2] - tz * s.width * 0.12],
    [high[0] + tx * s.width * 0.08, high[1], high[2] + tz * s.width * 0.08],
  ]
  const top = rings[rings.length - 1]
  const side = section.map(([a]) => a > 0 ? 1 : 0)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    face(top[i], top[j], tips[side[i]])
    if (side[i] !== side[j]) face(top[j], tips[side[j]], tips[side[i]])
  }

  // Lit seam, standing just proud of the inner ridge.
  const seamAt = (f: number): V3 => {
    const p = at(f, 0, inn)
    return [p[0] - nx * 0.05, p[1], p[2] - nz * 0.05]
  }
  const seamRadius = Math.max(0.12, s.width * 0.022)
  for (let i = 0; i + 1 < SEAM.length; i++) m.addBeam('glow', seamAt(SEAM[i]), seamAt(SEAM[i + 1]), seamRadius)
}
