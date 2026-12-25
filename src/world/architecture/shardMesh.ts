/**
 * Mesh for the `shard` primitive: a leaning blade of black volcanic glass (#542).
 *
 * A kite section (two broad faces meeting at an outer and an inner ridge) tapers to a broken
 * top. Faces are flat and the edges crisp, as the art guide asks of monoliths. Every body face
 * collides. It uses the base's existing `trim` and `glow` batches, so there is no new material
 * to warm.
 *
 * The blades are the base's whole silhouette, so the two near tiers spend triangles on them:
 *  - LOD0 and LOD1 cut a wide bevel on all four ridges, break the top into a jagged fracture
 *    line with facets falling away to both faces, and stand the lit seam up as a thin fin on the
 *    inner ridge, so its glow also reads from the side.
 *  - LOD0 to LOD2 carry a second, much thinner seam up the outer ridge, so the crown still shows
 *    a line of light to someone driving up to it at night. It is the same `glow` batch as the
 *    inner seam, so the night-light setting and the quality level govern both alike; it is the
 *    weaker of the two by size alone, under half the inner seam's width. LOD3 has none.
 *  - LOD0 alone adds two knapped rings, which turn each broad face into shallow facets.
 *  - LOD2 and LOD3 keep the plain kite, a two-point chisel edge and a round seam.
 */
import type { ShardSpec } from './grammar'
import type { BaseDetail, SpaceBaseLod } from './meshBuilder'

type V3 = [number, number, number]
type Mesh = Parameters<BaseDetail>[0]

/** Height fractions of the section rings per tier. At LOD0 the odd rings are knapped. */
const RINGS: readonly (readonly number[])[] = [[0, 0.28, 0.5, 0.68, 0.84], [0, 0.5, 0.84], [0, 0.84], [0]]
const scaleAt = (f: number) => f <= 0.5 ? 1 - 0.52 * f : 0.74 - (f - 0.5) * (0.32 / 0.34)
/** The far tiers' round seam stops short of the foot and the tip. */
const SEAM = [0.05, 0.5, 0.84] as const
/** The near tiers' seam fin, by height fraction. */
const FIN: readonly (readonly number[])[] = [[0.05, 0.25, 0.5, 0.7, 0.84], [0.05, 0.5, 0.84]]
/** The outer seam is shorter than the inner one at both ends. */
const OUTER_SEAM = [0.12, 0.5, 0.78] as const
/** How far along each face the near tiers cut a ridge back. */
const BEVEL = 0.14

export function emitShard(
  m: Mesh, s: ShardSpec, lod: SpaceBaseLod, localGroundY?: (lx: number, lz: number) => number,
): void {
  const detailed = lod <= 1
  const nx = Math.cos(s.yaw), nz = Math.sin(s.yaw)
  const tx = -nz, tz = nx
  const centre = (f: number): V3 => [s.x + s.leanX * f, s.y + s.height * f, s.z + s.leanZ * f]
  const at = (f: number, across: number, through: number, grow = 1, shift = 0): V3 => {
    const c = centre(f), k = scaleAt(f) * grow
    const t = through * k + shift
    return [c[0] + tx * across * k + nx * t, c[1], c[2] + tz * across * k + nz * t]
  }
  // The same blade breaks the same way every time: its variation comes from where it stands.
  const hash = (i: number) => {
    const v = Math.sin(s.x * 12.9898 + s.z * 78.233 + i * 37.719) * 43758.5453
    return v - Math.floor(v)
  }
  const half = s.width / 2, out = s.depth * 0.38, inn = -s.depth * 0.62
  // Left edge, outer ridge, right edge, inner ridge.
  const kite: readonly (readonly [number, number])[] = [[-half, 0], [0, out], [half, 0], [0, inn]]
  const section: (readonly [number, number])[] = []
  if (detailed) {
    // Bevel each ridge by cutting its corner back along both faces.
    for (let i = 0; i < 4; i++) {
      const p = kite[i], before = kite[(i + 3) % 4], after = kite[(i + 1) % 4]
      for (const q of [before, after]) section.push([p[0] + (q[0] - p[0]) * BEVEL, p[1] + (q[1] - p[1]) * BEVEL])
    }
  } else section.push(...kite)

  // Bury the foot below the lowest ground under it so a cross-slope never shows daylight. A blade on a
  // raised deck ends inside the deck, as a spire does, and never comes out underneath.
  const raised = s.y > 1.5
  let bottom = s.y - (raised ? 1.2 : 5)
  if (localGroundY && !raised) {
    for (const [a, t] of [[0, 0], ...kite]) {
      const p = at(0, a, t)
      bottom = Math.min(bottom, localGroundY(p[0], p[2]) - 4)
    }
  }

  const inside = centre(0.4)
  // Orient every face away from a point inside the blade, whatever order its corners arrive in.
  const face = (a: V3, b: V3, c: V3, from: V3 = inside) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx
    const outward = fx * (a[0] - from[0]) + fy * (a[1] - from[1]) + fz * (a[2] - from[2])
    if (outward >= 0) m.addTri('trim', a, b, c, true)
    else m.addTri('trim', a, c, b, true)
  }

  const fractions = RINGS[lod]
  const rings = fractions.map((f, r) => {
    // Knapped rings swell or pinch a little and step sideways through the blade.
    const knapped = lod === 0 && r % 2 === 1
    const grow = knapped ? 1 + (hash(r + 3) - 0.5) * 0.07 : 1
    const shift = knapped ? (hash(r + 7) - 0.5) * 0.1 * s.depth : 0
    // The buried ring stays on the blade's own line, so every tier stands where the plan says.
    return section.map(([a, t]) => at(r === 0 ? (bottom - s.y) / s.height : f, a, t, grow, shift))
  })
  const n = section.length
  for (let r = 0; r + 1 < rings.length; r++) {
    const lower = rings[r], upper = rings[r + 1]
    const from = detailed ? centre((fractions[r] + fractions[r + 1]) / 2) : inside
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      face(lower[i], lower[j], upper[j], from)
      face(lower[i], upper[j], upper[i], from)
    }
  }
  const top = rings[rings.length - 1]

  if (!detailed) {
    // The chisel edge: its high end over the right side, its low end over the left.
    const high = centre(1), low = centre(0.9)
    const tips: readonly V3[] = [
      [low[0] - tx * s.width * 0.12, low[1], low[2] - tz * s.width * 0.12],
      [high[0] + tx * s.width * 0.08, high[1], high[2] + tz * s.width * 0.08],
    ]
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
    if (lod === 2) {
      // One straight run up the outer ridge, well under half the inner seam's width.
      const outerAt = (f: number): V3 => {
        const p = at(f, 0, out)
        return [p[0] + nx * 0.03, p[1], p[2] + nz * 0.03]
      }
      m.addBeam('glow', outerAt(OUTER_SEAM[0]), outerAt(OUTER_SEAM[2]), seamRadius * 0.4)
    }
    return
  }

  // The fracture: a jagged line climbing from the low left end to the tip over the right, each
  // point stepping to one face or the other, so the facets below it turn different ways.
  const count = lod === 0 ? 7 : 4
  const line: V3[] = Array.from({ length: count }, (_, j) => {
    const u = j / (count - 1)
    const end = j === 0 || j === count - 1
    const sign = j % 2 ? 1 : -1
    const f = j === count - 1 ? 1 : 0.88 + 0.105 * u + (end ? 0 : sign * (0.012 + 0.02 * hash(j)))
    const c = centre(f)
    const across = s.width * (0.3 * u - 0.17)
    const through = end ? 0 : sign * s.depth * 0.07 * (0.5 + hash(j + 11))
    return [c[0] + tx * across + nx * through, c[1], c[2] + tz * across + nz * through]
  })
  const crown = centre(0.86)
  // Join one face's top edge to the fracture line, advancing whichever is behind.
  const join = (chain: readonly number[]) => {
    const along = (k: number) => (section[chain[k]][0] + half) / s.width
    let i = 0, j = 0
    while (i < chain.length - 1 || j < count - 1) {
      const nextTop = i < chain.length - 1 ? along(i + 1) : Infinity
      const nextLine = j < count - 1 ? (j + 1) / (count - 1) : Infinity
      if (nextTop <= nextLine) { face(top[chain[i]], top[chain[i + 1]], line[j], crown); i++ }
      else { face(top[chain[i]], line[j + 1], line[j], crown); j++ }
    }
  }
  const order = section.map((_, i) => i).sort((p, q) => section[p][0] - section[q][0])
  const front = order.filter(i => section[i][1] >= 0), back = order.filter(i => section[i][1] <= 0)
  join(front)
  join(back)
  // The bevels on the two side edges close onto the ends of the line.
  if (front[0] !== back[0]) face(top[front[0]], top[back[0]], line[0], crown)
  const fl = front[front.length - 1], bl = back[back.length - 1]
  if (fl !== bl) face(top[fl], top[bl], line[count - 1], crown)

  // The seam: a thin lit fin rooted inside the inner bevel, tapering out at the foot and the top.
  const root = inn * (1 - BEVEL) + s.depth * 0.06
  const thick = half * BEVEL * 0.8, proud = s.depth * 0.22
  const glow = (a: V3, b: V3, c: V3, dir: number) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const facing = (uy * vz - uz * vy) * tx * dir + (ux * vy - uy * vx) * tz * dir
    if (facing >= 0) m.addTri('glow', a, b, c, false)
    else m.addTri('glow', a, c, b, false)
  }
  const fin = FIN[lod]
  const rows = fin.map((f, i) => {
    const taper = i === 0 || i === fin.length - 1 ? 0.15 : 1
    return [at(f, -thick, root), at(f, thick, root), at(f, 0, root - proud * taper)] as const
  })
  for (let i = 0; i + 1 < rows.length; i++) {
    const [l0, r0, a0] = rows[i], [l1, r1, a1] = rows[i + 1]
    glow(l0, a0, a1, -1)
    glow(l0, a1, l1, -1)
    glow(r0, a0, a1, 1)
    glow(r0, a1, r1, 1)
  }

  // The outer seam: the same fin at two fifths the width and a third the height, on the outer ridge.
  const outerRoot = out * (1 - BEVEL) - s.depth * 0.03
  const outerRows = OUTER_SEAM.map((f, i) => {
    const taper = i === 1 ? 1 : 0.15
    return [at(f, -thick * 0.4, outerRoot), at(f, thick * 0.4, outerRoot), at(f, 0, outerRoot + proud * 0.33 * taper)] as const
  })
  for (let i = 0; i + 1 < outerRows.length; i++) {
    const [l0, r0, a0] = outerRows[i], [l1, r1, a1] = outerRows[i + 1]
    glow(l0, a0, a1, -1)
    glow(l0, a1, l1, -1)
    glow(r0, a0, a1, 1)
    glow(r0, a1, r1, 1)
  }
}
