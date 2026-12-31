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
  const rows = Math.max(16, Math.ceil(s.length / 1.5)), columns = 3
  const stride = columns + 1
  const points: Vector3[] = [], indices: number[] = []
  const at = (u: number, d: number) => new Vector3(s.x + u * cos + d * sin, 0, s.z - u * sin + d * cos)
  const r = rng(s.seed)
  const notch = [0.2 + r() * 0.58, 0.2 + r() * 0.58]
  const top = s.ground + s.rise
  for (let j = 0; j <= columns; j++) {
    const side = j < 2 ? -1 : 1
    const u = side * (s.width / 2 - (j === 1 || j === 2 ? Math.min(1.6, s.width / 8) : 0))
    const toe = at(u, -s.length), behind = at(u, -s.length - 2)
    const start = heightAt(toe.x, toe.z) - 0.025
    const tangent = (start + 0.025 - heightAt(behind.x, behind.z)) / 2
    const clip = j === 0 ? notch[0] : j === columns ? notch[1] : 0
    for (let i = 0; i <= rows; i++) {
      const t = i / rows
      const d = (t - 1) * s.length
      const p = at(u, d - clip * Math.max(0, 1 + d / 2))
      p.y = start + (top - start) * t * t + tangent * s.length * t * (1 - t) ** 2
      points[i * stride + j] = p
    }
  }
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
    const k = i * stride + j
    indices.push(k, k + stride, k + 1, k + 1, k + stride, k + stride + 1)
  }
  const deck = indices.length
  // The same perimeter indices are shared by the deck and the walls in
  // Rapier. Only the render mesh splits normals at the edge.
  const ring: number[] = []
  for (let i = 0; i < rows; i++) ring.push(i * stride)
  for (let j = 0; j < columns; j++) ring.push(rows * stride + j)
  for (let i = rows; i > 0; i--) ring.push(i * stride + columns)
  for (let j = columns; j > 0; j--) ring.push(j)
  const bottom = points.length
  for (const k of ring) {
    const p = points[k]
    const floor = Math.min(p.y - s.thick, heightAt(p.x, p.z) - 1)
    points.push(new Vector3(p.x, floor, p.z))
  }
  for (let k = 0; k < ring.length; k++) {
    const next = (k + 1) % ring.length
    indices.push(ring[k], bottom + k, ring[next], ring[next], bottom + k, bottom + next)
  }
  return { points, indices, rows, columns, stride, deck, bottom, ring }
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
    const { points, indices, rows, columns, stride, deck, bottom, ring } = shelfProfile(s, heightAt)
    const phase = rng(s.seed)() * 51
    const base = position.length / 3
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= columns; j++) {
      const k = i * stride + j
      across.subVectors(points[j < columns ? k + 1 : k], points[j > 0 ? k - 1 : k])
      along.subVectors(points[i < rows ? k + stride : k], points[i > 0 ? k - stride : k])
      n.crossVectors(along, across).normalize()
      points[k].toArray(position, position.length)
      normal.push(n.x, n.y, n.z)
      const cross = points[k].distanceTo(points[i * stride])
      fracture.push(phase + cross, s.length * i / rows, 0.12, i === rows ? 1 : 0)
    }
    for (let i = 0; i < deck; i++) index.push(base + indices[i])
    let distance = 0
    for (let k = 0; k < ring.length; k++) {
      const next = (k + 1) % ring.length
      const a = points[ring[k]], b = points[ring[next]]
      const v = position.length / 3
      n.set(a.z - b.z, 0, b.x - a.x).normalize()
      const step = a.distanceTo(b)
      for (const j of [k, next]) {
        const p = points[ring[j]], q = points[bottom + j]
        position.push(p.x, p.y, p.z, q.x, q.y, q.z)
        normal.push(n.x, n.y, n.z, n.x, n.y, n.z)
        const d = distance + (j === k ? 0 : step)
        fracture.push(phase, d, 0.39, 1, phase + p.y - q.y, d, 0.48, 1 - 2.2 * (p.y - q.y))
      }
      index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3)
      distance += step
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
