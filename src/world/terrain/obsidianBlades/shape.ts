import { Vector3 } from 'three/webgpu'
import { drain } from '../../../core/sliced'
import { length2D, rng, subSeed } from '../noise'

import { glassWave, spread, type Direction } from './direction'
import type { Blade, BladeCluster } from './layout'
export type { Blade, BladeCluster } from './layout'
export type Ground = (x: number, z: number) => number

interface Face {
  loop: number[]
  broken: number
}

/** Each piece stays convex. The contact hull can use these same vertices before
 * any rendering detail is added. Index loops wind outwards. */
export interface Shard extends Direction {
  points: Vector3[]
  faces: Face[]
  seed: number
  foot: number
  height: number
  driftX: number
  driftZ: number
}

function cut(points: Vector3[], faces: Face[], plane: Vector3, limit: number, broken: number) {
  const distances = points.map(p => p.dot(plane) - limit)
  const splits = new Map<number, number>()
  const stride = points.length
  // A cut crosses every shared edge just once. Reuse the intersection so
  // adjacent faces and the cap have identical boundaries, even at the tip.
  for (const face of faces) {
    const next: number[] = []
    let a = face.loop[face.loop.length - 1]
    for (const b of face.loop) {
      if ((distances[a] > 0) !== (distances[b] > 0)) {
        const edge = Math.min(a, b) * stride + Math.max(a, b)
        let k = splits.get(edge)
        if (k === undefined) {
          const t = distances[a] / (distances[a] - distances[b])
          k = points.push(points[a].clone().lerp(points[b], t)) - 1
          splits.set(edge, k)
        }
        next.push(k)
      }
      if (distances[b] <= 0) next.push(b)
      a = b
    }
    face.loop = next
  }
  if (splits.size < 3) return
  const loop = [...splits.values()]
  const c = new Vector3()
  for (const i of loop) c.add(points[i])
  c.multiplyScalar(1 / loop.length)
  const u = points[loop[0]].clone().sub(c).normalize()
  const v = plane.clone().cross(u)
  // Wind the new cap by half plane, then by the sign of the cross
  // product within that half. No polar angle participates in a hull.
  const rim = loop.map(i => {
    const d = points[i].clone().sub(c)
    return { i, x: d.dot(u), y: d.dot(v) }
  })
  rim.sort((a, b) => Number(a.y >= 0) - Number(b.y >= 0) || a.y * b.x - a.x * b.y || b.x - a.x)
  faces.push({ loop: rim.map(p => p.i), broken })
}

function wedge(cluster: BladeCluster, b: Blade, x: number, z: number, lean: Direction, heightAt: Ground, slab: boolean): Shard {
  const r = rng(b.seed)
  // A site reserves a disc against roads, pads and other fixed scenery.
  // Bring the root inside before sampling, including on sloping ground.
  const rootScale = Math.min(1, cluster.radius * 0.8 / Math.max(0.01, length2D(x - cluster.x, z - cluster.z)))
  x = cluster.x + (x - cluster.x) * rootScale
  z = cluster.z + (z - cluster.z) * rootScale
  const foot = heightAt(x, z)
  const across = Math.fround(b.dirZ), along = Math.fround(b.dirX)
  const lateral = glassWave(b.tilt)
  const drift = Math.fround(lateral / Math.sqrt(1 - lateral * lateral))
  const driftX = Math.fround(lean.dirX) * drift, driftZ = Math.fround(lean.dirZ) * drift
  // An unequal heel and cutting edge. The two long faces have different
  // lengths. Scaling the whole section about one point keeps them planar.
  const shoulder = r() * 0.2 - 0.1
  // The blade edge must always lie beyond the extension of both shoulders,
  // or the lip cut can cross the same side more than once.
  const edge = r() * 0.26 - 0.13
  const ring = [
    [-0.36, -0.48], [0.23 + r() * 0.16, -0.5], [0.53, -0.29 + shoulder],
    [0.39 + r() * 0.08, 0.19 + shoulder], [edge, 0.53], [-0.46, 0.29 + shoulder],
    [-0.49, -0.35 + shoulder],
  ]
  const taper = slab ? 0.14 + r() * 0.32 : 0.31 + r() * 0.32
  const shift = r() * 0.21 - 0.105
  const points: Vector3[] = []
  const n = ring.length
  const faces: Face[] = []
  const bottom = -Math.max(0.2, Math.min(0.65, b.depth / b.height * 0.59))
  for (const y of [bottom, 1.36]) {
    for (const [u, v] of ring) points.push(new Vector3(u * (1 - taper * y) + y * shift, y, v * (1 - taper * y)))
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    faces.push({ loop: [i, i + n, j + n, j], broken: i === 2 || i === 5 ? r() * 0.16 : 0.14 + r() * 0.45 })
  }
  faces.push({ loop: ring.map((_, i) => i), broken: 1 })
  faces.push({ loop: ring.map((_, i) => 2 * n - i - 1), broken: 1 })
  // Slice through the shaft obliquely, then break a corner off the lip.
  // On fallen sheets the high side faces the parent block.
  const slope = slab ? 0.82 + r() * 0.6 : 0.24 + r() * 0.81
  cut(points, faces, new Vector3(r() * 0.47 - 0.235, 1, -slope), 0.92, 0.76 + r() * 0.22)
  cut(points, faces, new Vector3((r() < 0.5 ? -1 : 1) * (0.44 + r() * 0.62), 1, 0.11 + r() * 0.4), 1.11, 0.5 + r() * 0.39)
  if (!slab) cut(points, faces, new Vector3(0.31 - r() * 0.62, 0.51 + r() * 0.33, -1), 0.86, 0.59)
  // Drop the offcuts before finding the summit or building a convex hull.
  const kept = faces.filter(face => face.loop.length >= 3)
  const order = [...new Set(kept.flatMap(f => f.loop))]
  const vertices = order.map(i => points[i])
  for (const face of kept) face.loop = face.loop.map(i => order.indexOf(i))
  const peak = Math.max(...vertices.map(p => p.y))
  for (const p of vertices) {
    const u = p.x * b.width, v = p.z * b.depth, y = p.y * b.height / peak
    p.set(x + across * u + along * v + driftX * y, foot + y, z - along * u + across * v + driftZ * y)
  }
  // Scale the whole footprint about its foot, never individual corners.
  // The limiting point solves |root + scale * corner| = radius in XZ.
  let scale = 1
  const rx = x - cluster.x, rz = z - cluster.z
  const room = cluster.radius ** 2 - rx * rx - rz * rz
  for (const p of vertices) {
    const dx = p.x - x, dz = p.z - z
    const d2 = dx * dx + dz * dz, dot = rx * dx + rz * dz
    if (d2 + 2 * dot > room) scale = Math.min(scale, (Math.sqrt(dot * dot + d2 * room) - dot) / d2)
  }
  if (scale < 1) for (const p of vertices) {
    p.x = x + (p.x - x) * scale
    p.z = z + (p.z - z) * scale
  }
  return { points: vertices, faces: kept, seed: b.seed, foot, height: b.height, dirX: b.dirX, dirZ: b.dirZ,
    driftX: driftX * scale, driftZ: driftZ * scale }
}

export function clusterShards(cluster: BladeCluster, heightAt: Ground): Shard[] {
  return drain(clusterShardSteps(cluster, heightAt))
}

export function* clusterShardSteps(cluster: BladeCluster, heightAt: Ground): Generator<void, Shard[]> {
  const pieces: Shard[] = []
  if (!cluster.blades.length) return pieces
  const main = cluster.blades.reduce((a, b) => a.height >= b.height ? a : b)
  for (const b of cluster.blades) {
    const x = cluster.x + b.dx, z = cluster.z + b.dz
    pieces.push(wedge(cluster, b, x, z, cluster, heightAt, false))
    const r = rng(subSeed(b.seed, 1))
    const sin = b.dirX, cos = b.dirZ
    // Partly detached leaves of the same flow split away along the two
    // broad walls. Keep large stretches of unbroken black between splits.
    const leaves = b === main ? 5 : b.height > main.height * 0.38 ? 1 : 0
    const side = r() < 0.5 ? 1 : -1
    for (let i = 0; i < leaves; i++) {
      const u = side * (i % 2 ? -1 : 1) * b.width * (0.32 + r() * 0.19)
      const v = b.depth * (i === 2 ? 0.28 : i === 3 ? -0.46 : i === 4 ? 0.47 : r() * 0.46 - 0.31)
      const leaf = {
        ...b, seed: subSeed(b.seed, 10 + i), ...spread(b, r() * 0.38 - 0.19),
        width: b.width * (0.14 + r() * 0.21), depth: b.depth * (0.19 + r() * 0.28),
        height: b.height * (i === 2 ? 0.25 + r() * 0.17 : i === 3 ? 0.53 + r() * 0.26 : i === 4 ? 0.39 + r() * 0.21 : 0.49 + r() * 0.47),
        tilt: b.tilt * (0.73 + r() * 0.44),
      }
      pieces.push(wedge(cluster, leaf, x + u * cos + v * sin, z - u * sin + v * cos, cluster, heightAt, false))
    }
    yield
    // Broad, low sheets run down from the spine. Group the little blocks
    // along the same joints as the long ones instead of a ring of gravel.
    const aprons = b === main ? 5 : 2
    for (let i = 0; i < aprons; i++) {
      const turn = spread(b, (r() - 0.5) * 2.1, i % 2 ? 1 : -1)
      const reach = Math.min(cluster.radius * 0.71, b.depth * (0.55 + r() * 0.5))
      const h = Math.min(b.height * 0.22, reach * (0.28 + r() * 0.36))
      const count = b === main ? 3 : 2
      for (let j = 0; j < count; j++) {
        const scale = j ? 0.24 + r() * 0.46 : 1
        const length = reach * (j ? 0.73 + r() * 0.45 : 0.58)
        const offset = (r() - 0.5) * b.width * 1.9
        const sx = x - turn.dirX * length + turn.dirZ * offset
        const sz = z - turn.dirZ * length - turn.dirX * offset
        const slab = {
          ...b, seed: subSeed(b.seed, i * 4 + j + 32), tilt: 0.21 + r() * 0.52,
          ...spread(turn, (r() - 0.5) * 0.56), width: b.width * (0.43 + r() * 0.64) * scale,
          depth: reach * (1.0 + r() * 0.43) * scale, height: h * scale,
        }
        pieces.push(wedge(cluster, slab, sx, sz, turn, heightAt, true))
      }
      if (i % 2 === 1) yield
    }
  }
  return pieces
}
