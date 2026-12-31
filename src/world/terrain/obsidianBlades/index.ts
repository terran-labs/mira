import { BufferGeometry, Float32BufferAttribute, Mesh, Vector3 } from 'three/webgpu'
import { rng } from '../noise'
import { clusterShards, type BladeCluster, type Ground, type Shard } from './shape'
import { bladeSurface } from './surface'
export { buildObsidianShelves, shelfColliderDesc, shelfProfile, type Shelf } from './shelf'

/** One opaque draw for the first look. Keep each shard's corners sharp but
 * roll the normal over a narrow strip where two fracture planes meet. */
export function bladeGeometry(shards: readonly Shard[]) {
  const position: number[] = [], normal: number[] = [], fracture: number[] = [], index: number[] = []
  const a = new Vector3(), b = new Vector3(), p = new Vector3(), n = new Vector3(), centre = new Vector3()
  for (const shard of shards) {
    const { points, faces, height, foot, turn, driftX, driftZ } = shard
    const sin = Math.sin(turn), cos = Math.cos(turn)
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
      position.push(point.x, point.y, point.z)
      normal.push(direction.x, direction.y, direction.z)
      // Coordinates follow the actual lean of the flow. No pattern jumps
      // when the planet wraps or two sides of a fracture meet.
      const dy = point.y - origin.y
      const u = (point.x - origin.x - driftX * dy) * sin + (point.z - origin.z - driftZ * dy) * cos
      fracture.push(u + grain, point.y - foot, broken, edge)
    }
    for (let fi = 0; fi < faces.length; fi++) {
      const { loop, broken } = faces[fi]
      const axis = axes[fi], start = position.length / 3, count = loop.length
      centre.set(0, 0, 0)
      for (const i of loop) centre.add(points[i])
      centre.multiplyScalar(1 / count)
      const inset = height > 4, fraction = 0.026 + r() * 0.038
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
        index.push(left, right, right + 1, left, right + 1, left + 1)
      }
      for (let j = 2; j < count; j++) index.push(first, first + step * (j - 1), first + step * j)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3))
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3))
  geometry.setAttribute('fracture', new Float32BufferAttribute(fracture, 4))
  geometry.setIndex(index)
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
