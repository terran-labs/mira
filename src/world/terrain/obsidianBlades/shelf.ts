import { BufferGeometry, Float32BufferAttribute, Mesh, Vector3 } from 'three/webgpu'
import { RAMP_DECK_GROUPS, RAPIER } from '../../../core/physics'
import { rng } from '../noise'
import type { Ground } from './shape'
import { bladeSurface } from './surface'

import type { Shelf } from './layout'
export type { Shelf } from './layout'

/** Drive toward the lip at (x,z), along +Z turned towards +X. The ground
 * makes the climb. These plates cap only the last metres by the crack. */
export function shelfProfile(s: Shelf, heightAt: Ground, cell = 4) {
  const sin = s.dirX, cos = s.dirZ
  const rows = Math.max(8, Math.ceil(s.length))
  const points: Vector3[] = [], indices: number[] = [], excess: number[] = []
  const at = (u: number, d: number) => new Vector3(s.x + u * cos + d * sin, 0, s.z - u * sin + d * cos)
  const r = rng(s.seed)
  const half = s.width / 2, lane = Math.max(4.2, half * (0.48 + r() * 0.18))
  const top = s.ground + s.rise
  const sample = (u: number, d: number) => {
    const p = at(u, d)
    return heightAt(p.x, p.z)
  }
  // A straight toe crosses three families of edges in Rapier's
  // heightfield, including the diagonal x + z = constant. Interpolating
  // the two ends of a wide plate used to bridge entire valleys.
  const cuts: number[] = []
  const toe = at(0, -s.length)
  const cross = (origin: number, rate: number) => {
    if (!rate) return
    const reach = half * Math.abs(rate)
    for (let k = Math.ceil((origin - reach) / cell); k * cell < origin + reach; k++) {
      cuts.push((k * cell - origin) / rate)
    }
  }
  cross(toe.x, cos)
  cross(toe.z, -sin)
  cross(toe.x + toe.z, cos - sin)
  cuts.sort((a, b) => a - b)
  // A grid corner can appear three times. Avoid a zero area triangle
  // when the two positions are rounded to the same Float32.
  const between = (lo: number, hi: number) => cuts.filter((u, i) =>
    u > lo + .001 && u < hi - .001 && (!i || u - cuts[i - 1] > .001))
  const us = [-lane, ...between(-lane, lane), lane]
  const stride = us.length, columns = stride - 1
  const path = (u: number, count: number, clip: number, column?: number) => {
    const start = sample(u, -s.length)
    const tangent = (start - sample(u, -s.length - 3)) / 3
    const line: number[] = []
    for (let i = 0; i <= count; i++) {
      const t = i / count
      const d = (t - 1) * s.length - clip * t
      const p = at(u, d)
      // Continue from the measured tangent to the nominal lip even if
      // the last cell of the heightfield already slopes into the crack.
      const a = 1 + d / s.length
      const curve = start + tangent * s.length * a * (1 - a) + (top - start) * a * a
      // Leave room for the 25 mm contact skin at the join.
      p.y = curve + (0.27 * a - 0.035) * (1 - a)
      const k = column === undefined ? points.length : i * stride + column
      // Distance along the actual triangles, in excess of a plan projection.
      // Measure each track independently, including shortened shoulders.
      const previous = line[i - 1]
      excess[k] = i ? excess[previous] + p.distanceTo(points[previous]) - (s.length - clip) / count : 0
      points[k] = p
      line.push(k)
    }
    return line
  }
  const tracks = us.map((u, i) => path(u, rows, 0, i))
  const left = tracks[0], right = tracks[columns]
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
    const k = i * stride + j
    indices.push(k, k + stride, k + 1, k + 1, k + stride, k + stride + 1)
  }
  const deck = indices.length
  // Four long planes at the shoulder. Carry the smooth curve through
  // the lane. The same four joints under the wheels shorten a long jump.
  const cut = r() < 0.5 ? -1 : 1
  const shoulder = (inner: number[], side: number) => {
    const clip = side === cut ? 2.1 + r() * 1.27 : 0.3 + r() * 0.62
    const split = side === cut
    // Continue the ground samples into both shoulders without adding
    // breaks to the silhouette of the lip.
    const strips: number[][] = [], corners: number[] = []
    let start = lane, back = 0
    const wing = (fraction: number, setback: number) => {
      const end = lane + fraction * (half - lane)
      const extra = side > 0 ? between(start, end) : between(-end, -start).reverse()
      for (const u of extra) {
        const t = (side * u - start) / (end - start)
        strips.push(path(u, 4, back + t * (setback - back)))
      }
      const line = path(side * end, 4, setback)
      strips.push(line)
      corners.push(line[4])
      start = end
      back = setback
    }
    if (side === cut) {
      wing(0.26, 1.22)
      wing(0.33, 6.8)
      wing(0.64, 7.1)
      wing(0.72, 1.75)
    }
    wing(1, clip)
    const outer = strips[0]
    const tri = (a: number, b: number, c: number) => {
      if (side === -1) indices.push(a, b, c)
      else indices.push(a, c, b)
    }
    for (let i = 0, j = 0; i < 4; i++) {
      const end = Math.round((i + 1) * rows / 4)
      const mid = Math.round((i + 0.5) * rows / 4)
      while (j < mid) tri(outer[i], inner[j + 1], inner[j++])
      tri(outer[i], outer[i + 1], inner[j])
      while (j < end) tri(outer[i + 1], inner[j + 1], inner[j++])
    }
    for (let j = 1; j < strips.length; j++) {
      const a = strips[j - 1], b = strips[j]
      for (let i = 0; i < 4; i++) {
        tri(b[i], b[i + 1], a[i])
        tri(a[i], b[i + 1], a[i + 1])
      }
    }
    corners.pop()
    return [...strips[strips.length - 1], ...corners.reverse()]
  }
  const a = shoulder(left, -1), b = shoulder(right, 1)
  // The buried back stays open like the underside. Closing the two
  // ends with a single vertical face would put the wall back in a dip.
  const ring = [...a, left[rows], right[rows], ...b.reverse()]
  const walls = indices.length
  // Each pair of rings shares vertices in Rapier. The projected end of
  // the upper plate is square to the launch tangent. Ledges underneath
  // fill it back out, leaving no recess deep enough for a wheel.
  const bridge = (upper: number[], lower: number[], closed = false) => {
    const sides = closed ? upper.length : upper.length - 1
    for (let k = 0; k < sides; k++) {
      const next = (k + 1) % upper.length
      indices.push(upper[k], lower[k], upper[next], upper[next], lower[k], lower[next])
    }
  }
  const count = s.rise < 4 || r() < 0.25 ? 2 : 3
  const bevel = Math.max(0, (top - points[left[rows - 1]].y) * rows / s.length)
  const first = Math.min(s.thick, 0.54 + 0.45 * r(), 0.38 / Math.max(0.1, bevel))
  let previous = ring
  let depth = 0
  let end = 0, yaw = 0, dip = 0
  const flank = [0, 0]
  for (let i = 0; i < count; i++) {
    const last = i + 1 === count
    const thick = i === 0 ? first : 0.68 + r() * 1.34
    if (i > 0) yaw += (r() < 0.5 ? -1 : 1) * (0.034 + r() * 0.021)
    const course = (ledge: boolean) => {
      const next = ring.map(k => {
        const p = points[k]
        const x = (p.x - s.x) * cos - (p.z - s.z) * sin
        const d = (p.x - s.x) * sin + (p.z - s.z) * cos
        const t = 1 + d / s.length
        const reach = flank[x < 0 ? 0 : 1]
        // Where a corner broke away, the plate below still sticks out.
        // Keep the translation down the middle small on narrow crossings.
        const broken = x * cut > lane + 0.1 ? 1 : 0
        const shift = t * (end + yaw * x / half + broken * i * 0.92)
        const inBreak = Math.abs(x) < half - 0.1
        const u = inBreak ? x : x + t * (Math.sign(x) * reach + yaw * d)
        const q = at(u, d + shift)
        q.y = p.y - depth - dip * x / half
        if (last && !ledge) q.y = Math.min(q.y, s.ground - 0.4, heightAt(q.x, q.z) - 0.5)
        return points.push(q) - 1
      })
      bridge(previous, next)
      previous = next
    }
    if (i > 0) {
      flank[0] += 0.76 + r() * 0.96
      flank[1] += 0.76 + r() * 0.96
      end += 0.3 + r() * 0.16
      course(true)
    }
    depth += thick
    if (i > 0) dip += (r() - 0.5) * 0.46
    end -= i === 0 ? bevel * first : 0.15 + r() * 0.14
    course(false)
  }

  // A fallen chip rests against each outside corner, partly swallowed
  // by the bank. Neither projects into the centre of the crossing.
  const rubble = indices.length
  for (const side of [-1, 1]) {
    const u = side * (half + flank[side < 0 ? 0 : 1] - 0.65)
    const d = -r() * 1.4
    const h = 0.35 + r() * 0.86
    const span = 0.7 + r() * 0.76, length = 0.31 + r() * 0.46
    const tilt = r() * 0.77 - 0.31
    const y = Math.min(top - 1.2, sample(u, d) + h * (r() + 0.4))
    const cap: number[] = [], base: number[] = []
    for (const [dx, dz] of [[-1.5, -2.5], [-1.32, 0.9], [0.35, 1.6], [1.4, 0.45], [1.1, -1.7]]) {
      const x = span * dx, z = length * (dz + tilt * dx)
      const p = at(u + x, d + z)
      p.y = y + tilt * x - 0.21 * z
      cap.push(points.push(p) - 1)
      const q = at(u + x * 1.16, d + z * 1.16)
      q.y = Math.min(p.y, heightAt(q.x, q.z)) - 0.52
      base.push(points.push(q) - 1)
    }
    for (let j = 2; j < cap.length; j++) indices.push(cap[0], cap[j - 1], cap[j])
    bridge(cap, base, true)
  }
  return { points, indices, excess, rows, columns, stride, deck, walls, rubble, ring }
}

export function shelfColliderDesc(s: Shelf, heightAt: Ground, cell = 4) {
  return capCollider(shelfProfile(s, heightAt, cell))
}

export type Cap = ReturnType<typeof shelfProfile>

export function capCollider({ points, indices }: Cap) {
  const positions = new Float32Array(points.length * 3)
  for (let i = 0; i < points.length; i++) points[i].toArray(positions, 3 * i)
  return RAPIER.ColliderDesc.trimesh(positions, Uint32Array.from(indices), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    // Give a fast skid plate contact before it grazes a triangle and
    // loses part of a CCD step. The margin stays below the buried toe.
    .setContactSkin(0.025).setCollisionGroups(RAMP_DECK_GROUPS).setFriction(0.8)
}

export function buildObsidianShelves(shelves: readonly Shelf[], heightAt: Ground) {
  if (!shelves.length) return null
  const mesh = new Mesh(capGeometry(shelves, heightAt), bladeSurface())
  mesh.name = 'Obsidian shelves'
  mesh.receiveShadow = true
  return mesh
}

/** From a distance retain the exact broken lip and shoulder, joining
 * the front directly to the buried rim without the small steps or chips. */
export function distantCap(cap: Cap): Cap {
  const { ring, walls, rubble } = cap
  const indices = cap.indices.slice(0, walls)
  const bottom = rubble - 6 * (ring.length - 1)
  for (let i = 0; i + 1 < ring.length; i++) {
    const j = i + 1
    const a = cap.indices[bottom + i * 6 + 1], b = cap.indices[bottom + i * 6 + 5]
    indices.push(ring[i], a, ring[j], ring[j], a, b)
  }
  return { ...cap, indices, rubble: indices.length }
}

export function capGeometry(shelves: readonly Shelf[], heightAt: Ground, cap?: Cap, inset = false) {
  const position: number[] = [], normal: number[] = [], fracture: number[] = [], index: number[] = []
  const across = new Vector3(), along = new Vector3(), n = new Vector3()
  for (const s of shelves) {
    const { points, indices, excess, rows, stride, deck, walls, rubble, ring } = cap ?? shelfProfile(s, heightAt)
    const phase = rng(s.seed)() * 51
    const base = position.length / 3
    const sin = s.dirX, cos = s.dirZ
    // In the shared field, these four floats are an inset frame instead
    // of blade grain. The terrain owns the colour, normal and reflection.
    const frame = (k: number, deck: boolean) => {
      const p = points[k]
      const run = (p.x - s.x) * sin + (p.z - s.z) * cos + s.length
      const blend = deck ? Math.max(0, Math.min(1, run / 1.8)) : 1
      const own = blend * blend * (3 - 2 * blend)
      // Full volcanic rock, unoccluded. At the buried toe use the atlas
      // instead. Normal length carries the extra metres up the slope.
      const scale = 1 + (deck ? excess[k] * own : 0)
      fracture.push(n.x * scale, n.y * scale, n.z * scale, 15 * 512 + 255 * 2 + 1 - own)
    }
    const flow = (p: Vector3, rough: number, rim: number) => {
      const dx = p.x - s.x, dz = p.z - s.z
      fracture.push(phase + dx * cos - dz * sin, dx * sin + dz * cos, rough, rim)
    }
    for (let i = 0; i <= rows; i++) for (let j = 0; j < stride; j++) {
      const k = i * stride + j
      across.subVectors(points[j + 1 < stride ? k + 1 : k], points[j ? k - 1 : k])
      along.subVectors(points[i < rows ? k + stride : k], points[i > 0 ? k - stride : k])
      n.crossVectors(along, across).normalize()
      points[k].toArray(position, position.length)
      normal.push(n.x, n.y, n.z)
      if (inset) frame(k, true)
      else flow(points[k], 0.1, i === rows ? 1 : 0)
    }
    for (let i = 0; i < deck; i++) index.push(base + indices[i])
    // Split fracture normals in the colour mesh only. Keep the same
    // triangle diagonals in the wall, shoulder and collision surface.
    const alongRing: number[] = [0]
    for (let i = 0; i < ring.length; i++) {
      alongRing.push(alongRing[i] + points[ring[i]].distanceTo(points[ring[(i + 1) % ring.length]]))
    }
    for (let i = deck; i < indices.length; i += 3) {
      const a = points[indices[i]], b = points[indices[i + 1]], c = points[indices[i + 2]]
      n.crossVectors(along.subVectors(b, a), across.subVectors(c, a)).normalize()
      const wall = i >= walls && i < rubble
      const side = Math.floor((i - walls) / 6) % (ring.length - 1)
      const layer = Math.floor((i - walls) / (6 * (ring.length - 1)))
      const rough = i < walls ? 0.17 : i >= rubble ? 0.52 : layer % 2 ? 0.26 : 0.38
      for (let j = 0; j < 3; j++) {
        const p = points[indices[i + j]]
        index.push(position.length / 3)
        position.push(p.x, p.y, p.z)
        normal.push(n.x, n.y, n.z)
        if (inset) frame(indices[i + j], i < walls)
        else if (wall) {
          const offset = [0, 0, 1, 1, 0, 1][(i - walls + j) % 6]
          const depth = points[ring[(side + offset) % ring.length]].y - p.y
          const upper = [1, 0, 1, 1, 0, 0][(i - walls + j) % 6]
          fracture.push(phase + depth, alongRing[side + offset], rough, layer % 2 ? 1 - upper : upper)
        } else flow(p, rough, 0)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3))
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3))
  geometry.setAttribute('fracture', new Float32BufferAttribute(fracture, 4))
  geometry.setIndex(index)
  return geometry
}
