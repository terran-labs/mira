import { BufferGeometry, BufferAttribute, Mesh, Vector3 } from 'three/webgpu'
import { drain } from '../../../core/sliced'
import { rng } from '../noise'
import { clusterShards, type BladeCluster, type Ground, type Shard } from './shape'
import { bladeSurface } from './surface'

/** Keep each shard's corners sharp but
 * roll the normal over a narrow strip where two fracture planes meet. */
export function bladeGeometry(shards: readonly Shard[], close = true) {
  return drain(bladeGeometrySteps(shards, close))
}

export function* bladeGeometrySteps(shards: readonly Shard[], close = true): Generator<void, BufferGeometry> {
  // Each corner contributes one vertex, plus one along a rolled edge.
  // Fill typed arrays directly to avoid growing and copying four lists.
  let vertices = 0, elements = 0
  for (const shard of shards) {
    const inset = close && shard.height > 4
    for (const { loop } of shard.faces) {
      vertices += loop.length * (inset ? 2 : 1)
      elements += 3 * ((inset ? 3 : 1) * loop.length - 2)
    }
  }
  const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3)
  const fracture = new Float32Array(vertices * 4)
  const index = vertices < 65535 ? new Uint16Array(elements) : new Uint32Array(elements)
  let vertex = 0, element = 0
  function triangle(i: number, j: number, k: number) {
    index[element++] = i
    index[element++] = j
    index[element++] = k
  }
  const a = new Vector3(), b = new Vector3(), p = new Vector3(), n = new Vector3(), centre = new Vector3()
  for (let i = 0; i < shards.length; i++) {
    if (i && i % 6 === 0) yield
    const shard = shards[i]
    const { points, faces, height, foot, dirX: sin, dirZ: cos, driftX, driftZ } = shard
    const r = rng(shard.seed)
    const corners = points.map(() => new Vector3())
    const axes = faces.map(({ loop }) => {
      const [i, j, k] = loop
      const axis = new Vector3().crossVectors(a.subVectors(points[j], points[i]), b.subVectors(points[k], points[i])).normalize()
      for (const v of loop) corners[v].add(axis)
      return axis
    })
    for (const v of corners) v.normalize()
    const origin = points[0]
    const grain = r() * 47
    const emit = (point: Vector3, direction: Vector3, broken: number, edge: number) => {
      const pos = vertex * 3
      position[pos] = point.x
      position[pos + 1] = point.y
      position[pos + 2] = point.z
      normal[pos] = direction.x
      normal[pos + 1] = direction.y
      normal[pos + 2] = direction.z
      // Coordinates follow the actual lean of the flow. No pattern jumps
      // when the planet wraps or two sides of a fracture meet.
      const dy = point.y - origin.y
      const u = (point.x - origin.x - driftX * dy) * sin + (point.z - origin.z - driftZ * dy) * cos
      const at = 4 * vertex++
      fracture[at] = u + grain
      fracture[at + 1] = point.y - foot
      fracture[at + 2] = broken
      fracture[at + 3] = edge
    }
    for (let fi = 0; fi < faces.length; fi++) {
      const { loop, broken } = faces[fi]
      const axis = axes[fi], start = vertex, count = loop.length
      centre.set(0, 0, 0)
      for (const i of loop) centre.add(points[i])
      centre.multiplyScalar(1 / count)
      const inset = close && height > 4, fraction = 0.026 + r() * 0.038
      for (const i of loop) {
        const point = points[i]
        if (inset) {
          emit(point, n.copy(axis).lerp(corners[i], 0.72).normalize(), broken, 1)
          p.copy(point).lerp(centre, fraction)
          emit(p, n.subVectors(point, centre).normalize().multiplyScalar(0.048).add(axis).normalize(), broken, 0)
        } else emit(point, n.copy(axis).lerp(corners[i], 0.21).normalize(), broken, 0)
      }
      const step = inset ? 2 : 1, first = start + step - 1
      if (inset) for (let j = 0; j < count; j++) {
        const left = start + 2 * j, right = start + 2 * ((j + 1) % count)
        triangle(left, right, right + 1)
        triangle(left, right + 1, left + 1)
      }
      for (let j = 2; j < count; j++) triangle(first, first + step * (j - 1), first + step * j)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setAttribute('normal', new BufferAttribute(normal, 3))
  geometry.setAttribute('fracture', new BufferAttribute(fracture, 4))
  geometry.setIndex(new BufferAttribute(index, 1))
  return geometry
}

export function buildObsidianBlades(clusters: readonly BladeCluster[], heightAt: Ground) {
  const pieces = clusters.flatMap(c => clusterShards(c, heightAt))
  if (!pieces.length) return null
  const mesh = new Mesh(bladeGeometry(pieces), bladeSurface())
  mesh.name = 'Obsidian blades'
  mesh.receiveShadow = true
  return mesh
}
