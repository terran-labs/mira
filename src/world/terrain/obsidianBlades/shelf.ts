import { BufferGeometry, Float32BufferAttribute, Mesh, Vector3 } from 'three/webgpu'
import { RAMP_DECK_GROUPS, RAPIER } from '../../../core/physics'
import { rng } from '../noise'
import type { Ground } from './shape'
import { bladeSurface } from './surface'

export interface Shelf {
  x: number; z: number; ground: number; heading: number
  length: number; width: number; rise: number; thick: number; seed: number
}

/** Drive toward the lip at (x,z), along +Z turned towards +X. The first
 * few centimetres of ramp start in the soil as on launchRampProfile.
 * Fade the cross slope out before the crest so both wheels leave together. */
export function shelfProfile(s: Shelf, heightAt: Ground) {
  const sin = Math.fround(Math.sin(s.heading)), cos = Math.fround(Math.cos(s.heading))
  // Keep the wheel path in one span across. A tyre or skid plate running
  // along a longitudinal joint can catch a triangle even on a welded deck.
  const rows = Math.max(16, Math.ceil(s.length / 1.5)), columns = 1, stride = 2
  const points: Vector3[] = [], indices: number[] = []
  const at = (u: number, d: number) => new Vector3(s.x + u * cos + d * sin, 0, s.z - u * sin + d * cos)
  const r = rng(s.seed)
  const half = s.width / 2, lane = Math.max(4, half - 2.9)
  const top = s.ground + s.rise
  const path = (u: number, count: number, clip: number, drop: number) => {
    const toe = at(u, -s.length), behind = at(u, -s.length - 2)
    const start = heightAt(toe.x, toe.z) - 0.025
    const tangent = (start + 0.025 - heightAt(behind.x, behind.z)) / 2
    const line: number[] = []
    for (let i = 0; i <= count; i++) {
      const t = i / count
      const p = at(u, (t - 1) * s.length - clip * t ** 4)
      p.y = start + (top - drop - start) * t * t + tangent * s.length * t * (1 - t) ** 2
      const k = clip ? points.length : i * stride + (u < 0 ? 0 : 1)
      points[k] = p
      line.push(k)
    }
    return line
  }
  const left = path(-lane, rows, 0, 0), right = path(lane, rows, 0, 0)
  for (let i = 0; i < rows; i++) {
    indices.push(left[i], left[i + 1], right[i], right[i], left[i + 1], right[i + 1])
  }
  const deck = indices.length
  // Four long planes at the shoulder. Carry the smooth curve through
  // the lane. The same four joints under the wheels shorten a long jump.
  const cut = r() < 0.5 ? -1 : 1
  const shoulder = (inner: number[], side: number) => {
    const clip = side === cut ? 1.9 + r() * 1.2 : 0.3 + r() * 0.62
    const outer = path(side * half, 4, clip, clip * s.rise / s.length + r() * 0.44)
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
    return outer
  }
  const a = shoulder(left, -1), b = shoulder(right, 1)
  const ring = [...a, left[rows], right[rows], ...b.reverse(), right[0], left[0]]
  const walls = indices.length
  // Each pair of rings shares vertices in Rapier. The projected end of
  // the upper plate is square to the launch tangent. Ledges underneath
  // fill it back out, leaving no recess deep enough for a wheel.
  const bridge = (upper: number[], lower: number[]) => {
    for (let k = 0; k < upper.length; k++) {
      const next = (k + 1) % upper.length
      indices.push(upper[k], lower[k], upper[next], upper[next], lower[k], lower[next])
    }
  }
  const count = Math.max(3, Math.min(5, Math.ceil(s.rise / 1.5)))
  const bevel = 2 * s.rise / s.length
  let previous = ring
  let depth = 0
  const flank = [0, 0]
  let end = 0
  for (let i = 0; i < count; i++) {
    const last = i + 1 === count
    const thick = Math.min(1.5, i === 0 ? Math.min(s.thick, 0.38 / bevel) : (s.rise - depth) / (count - i) * (0.87 + r() * 0.25))
    const across = i === 0 ? 0 : (r() - 0.5) * 0.28
    const shear = i === 0 ? 0 : (r() - 0.5) * 0.32
    const course = (ledge: boolean) => {
      const next = ring.map(k => {
        const p = points[k]
        const x = (p.x - s.x) * cos - (p.z - s.z) * sin
        const d = (p.x - s.x) * sin + (p.z - s.z) * cos
        const side = x < 0 ? -1 : 1
        const t = 1 + d / s.length
        const u = x + side * flank[x < 0 ? 0 : 1] + across * t
        const q = at(u, d + (end + shear * x / half) * t - (1 - t) * (depth * 0.14 + i * 0.36))
        q.y = p.y - depth
        if (last && !ledge) q.y = Math.min(q.y, heightAt(q.x, q.z) - 0.72)
        return points.push(q) - 1
      })
      bridge(previous, next)
      previous = next
    }
    if (i > 0) {
      flank[0] += 0.33 + r() * 0.86
      flank[1] += 0.33 + r() * 0.86
      end += 0.46 + r() * 0.37
      course(true)
    }
    depth += thick
    end -= i === 0 ? bevel * thick : r() * 0.13
    course(false)
  }

  // Sheared fragments sit against the two flanks. Keep their inner
  // corners outside the lane, even on the smallest shelf.
  const rubble = indices.length
  for (const side of [-1, 1]) {
    const x = side * (half + flank[side < 0 ? 0 : 1])
    for (let i = 0; i < 2; i++) {
      const d = i ? -3 - 2 * r() : 0.2 + r()
      const h = 0.57 + r() * 1.16
      const u = x + side * (i ? 0.7 : -0.85)
      const cap: number[] = [], base: number[] = []
      for (const [dx, dz] of [[-1.5, -2.5], [-1.32, 0.9], [0.35, 1.6], [1.4, 0.45], [1.1, -1.7]]) {
        const p = at(u + dx, d + dz + 0.36 * dx)
        const floor = heightAt(p.x, p.z)
        p.y = floor + h + 0.18 * dz - side * 0.13 * dx
        cap.push(points.push(p) - 1)
        const q = at(u + dx * 1.12, d + dz * 1.12 + 0.36 * dx)
        q.y = Math.min(floor, heightAt(q.x, q.z)) - 0.45
        base.push(points.push(q) - 1)
      }
      for (let j = 2; j < cap.length; j++) indices.push(cap[0], cap[j - 1], cap[j])
      bridge(cap, base)
    }
  }
  return { points, indices, rows, columns, stride, deck, walls, rubble, ring }
}

export function shelfColliderDesc(s: Shelf, heightAt: Ground) {
  const { points, indices } = shelfProfile(s, heightAt)
  const positions = new Float32Array(points.length * 3)
  for (let i = 0; i < points.length; i++) points[i].toArray(positions, 3 * i)
  return RAPIER.ColliderDesc.trimesh(positions, Uint32Array.from(indices), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    // Give a fast skid plate contact before it grazes a triangle and
    // loses part of a CCD step. The margin stays below the buried toe.
    .setContactSkin(0.02).setCollisionGroups(RAMP_DECK_GROUPS).setFriction(0.8)
}

export function buildObsidianShelves(shelves: readonly Shelf[], heightAt: Ground) {
  if (!shelves.length) return null
  const position: number[] = [], normal: number[] = [], fracture: number[] = [], index: number[] = []
  const across = new Vector3(), along = new Vector3(), n = new Vector3()
  for (const s of shelves) {
    const { points, indices, rows, stride, deck, walls, rubble, ring } = shelfProfile(s, heightAt)
    const phase = rng(s.seed)() * 51
    const base = position.length / 3
    const sin = Math.sin(s.heading), cos = Math.cos(s.heading)
    const flow = (p: Vector3, rough: number, rim: number) => {
      const dx = p.x - s.x, dz = p.z - s.z
      fracture.push(phase + dx * cos - dz * sin, dx * sin + dz * cos, rough, rim)
    }
    for (let i = 0; i <= rows; i++) for (let j = 0; j < stride; j++) {
      const k = i * stride + j
      across.subVectors(points[i * stride + 1], points[i * stride])
      along.subVectors(points[i < rows ? k + stride : k], points[i > 0 ? k - stride : k])
      n.crossVectors(along, across).normalize()
      points[k].toArray(position, position.length)
      normal.push(n.x, n.y, n.z)
      flow(points[k], 0.1, i === rows ? 1 : 0)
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
      const side = Math.floor((i - walls) / 6) % ring.length
      const layer = Math.floor((i - walls) / (6 * ring.length))
      const rough = i < walls ? 0.17 : i >= rubble ? 0.52 : layer % 2 ? 0.26 : 0.38
      for (let j = 0; j < 3; j++) {
        const p = points[indices[i + j]]
        index.push(position.length / 3)
        position.push(p.x, p.y, p.z)
        normal.push(n.x, n.y, n.z)
        if (wall) {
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
  const mesh = new Mesh(geometry, bladeSurface())
  mesh.name = 'Obsidian shelves'
  mesh.receiveShadow = true
  return mesh
}
