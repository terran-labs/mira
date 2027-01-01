import * as T from 'three/webgpu'
import { ConvexHull } from 'three/addons/math/ConvexHull.js'
import { drain, type SliceStep } from '../../core/sliced'

/** Authoring-space planar facets. All normals point out of their solid. */
export interface Facet {
  pts: T.Vector3[]
  mat: string
  plane: T.Plane
}
export type Solid = Facet[]
const epsilon = 1e-7
const pointKey = (v: T.Vector3) => [v.x, v.y, v.z].map((x) => Math.round(x * 1e7)).join(',')
export function facet(pts: T.Vector3[], mat: string): Facet {
  const n = new T.Vector3()
  for (let i = 2; i < pts.length; i++)
    n.add(new T.Vector3().subVectors(pts[i - 1], pts[0]).cross(new T.Vector3().subVectors(pts[i], pts[0])))
  return { pts, mat, plane: new T.Plane().setFromNormalAndCoplanarPoint(n.normalize(), pts[0]) }
}
function ordered(points: T.Vector3[], normal: T.Vector3) {
  const unique = [...new Map(points.map((p) => [pointKey(p), p])).values()]
  const c = unique.reduce((v, p) => v.add(p), new T.Vector3()).divideScalar(unique.length)
  const u = unique[0].clone().sub(c).normalize(),
    v = new T.Vector3().crossVectors(normal, u)
  const angle = (p: T.Vector3) => Math.atan2(v.dot(p) - v.dot(c), u.dot(p) - u.dot(c))
  return unique.sort((a, b) => angle(a) - angle(b))
}
export function convex(points: T.Vector3[], mat: string): Solid {
  const hull = new ConvexHull().setFromPoints(points)
  const planes: { normal: T.Vector3; constant: number; points: T.Vector3[] }[] = []
  for (const face of hull.faces) {
    const corners = [face.edge.head().point, face.edge.next.head().point, face.edge.prev.head().point]
    let same = planes.find((p) => p.normal.dot(face.normal) > 1 - 1e-8 && Math.abs(p.constant - face.constant) < 1e-5)
    if (!same) planes.push((same = { normal: face.normal, constant: face.constant, points: [] }))
    same.points.push(...corners)
  }
  return planes.map((f) => facet(ordered(f.points, f.normal), mat))
}
export function box(size: T.Vector3, at: T.Vector3, mat: string): Solid {
  const pts: T.Vector3[] = []
  for (const z of [-0.5, 0.5])
    for (const y of [-0.5, 0.5]) for (const x of [-0.5, 0.5]) pts.push(new T.Vector3(x, y, z).multiply(size).add(at))
  return [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5]
  ].map((ids) =>
    facet(
      ids.map((i) => pts[i]),
      mat
    )
  )
}
export function transform(s: Solid, fn: (p: T.Vector3) => T.Vector3): Solid {
  return s.map((f) => facet(f.pts.map(fn), f.mat))
}
export function offset(s: Solid, d: number): Solid {
  const normals = new Map<string, T.Vector3>()
  for (const f of s)
    f.pts.forEach((p, i) => {
      const key = pointKey(p)
      let n = normals.get(key)
      if (!n) normals.set(key, (n = new T.Vector3()))
      const prev = f.pts[(i + f.pts.length - 1) % f.pts.length].clone().sub(p),
        next = f.pts[(i + 1) % f.pts.length].clone().sub(p)
      n.addScaledVector(f.plane.normal, prev.angleTo(next))
    })
  for (const n of normals.values()) n.normalize()
  return transform(s, (p) => p.clone().addScaledVector(normals.get(pointKey(p))!, d))
}
function clip(points: T.Vector3[], plane: T.Plane, negative = true): T.Vector3[] {
  const out: T.Vector3[] = []
  let a = points[points.length - 1],
    da = plane.distanceToPoint(a) * (negative ? 1 : -1)
  for (const b of points) {
    const db = plane.distanceToPoint(b) * (negative ? 1 : -1)
    if ((da > epsilon && db < -epsilon) || (da < -epsilon && db > epsilon)) out.push(a.clone().lerp(b, da / (da - db)))
    if (db <= epsilon) out.push(b)
    a = b
    da = db
  }
  return out
}
export function inside(points: T.Vector3[], bounds: Solid) {
  let p = points
  for (const f of bounds) {
    p = clip(p, f.plane)
    if (p.length < 3) return []
  }
  return p
}
/** Clip a closed convex solid, retaining the cut surface and original material roles. */
export function slice(s: Solid, plane: T.Plane, mat: string): Solid {
  const result: Solid = [],
    border: T.Vector3[] = []
  let removed = false
  for (const f of s) {
    if (!f.pts.some((p) => plane.distanceToPoint(p) > epsilon)) {
      result.push(f)
      continue
    }
    removed = true
    const pts = clip(f.pts, plane)
    for (const p of pts) if (Math.abs(plane.distanceToPoint(p)) < epsilon * 4) border.push(p)
    if (pts.length >= 3) result.push({ ...f, pts })
  }
  if (removed && border.length >= 3) {
    const pts = ordered(border, plane.normal)
    if (pts.length >= 3) result.push({ pts, plane, mat })
  }
  return result
}
export function intersect(a: Solid, b: Solid): Solid {
  let result = a
  for (const f of b) {
    result = slice(result, f.plane, f.mat)
    if (!result.length) break
  }
  return result
}
export function outside(face: Facet, b: Solid): Solid {
  if (!inside(face.pts, b).length) return [face]
  let current = face.pts
  const out: Solid = []
  for (const f of b) {
    const allInside = current.every((v) => f.plane.distanceToPoint(v) <= epsilon)
    if (allInside) continue
    const part = clip(current, f.plane, false)
    if (part.length >= 3) out.push({ ...face, pts: part })
    current = clip(current, f.plane)
    if (current.length < 3) break
  }
  return out
}
/** Boundary of the parent convex solid minus convex dies. Skip cutters
 * outside a face before splitting it, preserving broad coplanar body panels. */
export const carve = (a: Solid, cutters: Solid[]): Solid => drain(carveSteps(a, cutters))

/** The same as `flatMap`, with a pause after every face (#866). */
export function* eachFace(faces: Solid, make: (face: Facet) => Solid): Generator<SliceStep, Solid> {
  const out: Solid = []
  for (const face of faces) {
    out.push(...make(face))
    yield
  }
  return out
}

/** `carve`, with a pause after every cut (#866). */
export function* carveSteps(a: Solid, cutters: Solid[]): Generator<SliceStep, Solid> {
  const cuts = cutters.filter((s) => s.length)
  let shell = a
  for (const cut of cuts) {
    shell = shell.flatMap((f) => outside(f, cut))
    yield
  }
  for (const [i, cut] of cuts.entries())
    for (const f of cut) {
      const pts = inside(f.pts, a)
      if (pts.length < 3) continue
      let walls: Solid = [{ pts: pts.reverse(), mat: f.mat, plane: f.plane.clone().negate() }]
      for (let j = 0; j < cuts.length && walls.length; j++)
        if (i !== j) walls = walls.flatMap((w) => outside(w, cuts[j]))
      shell.push(...walls)
      yield
    }
  return shell
}
export function solidGroup(name: string, solids: Solid[]): T.Group {
  const group = new T.Group()
  group.name = name
  const byMat = new Map<string, { positions: number[]; normals: number[]; indices: number[] }>()
  for (const s of solids)
    for (const { pts, plane, mat } of s) {
      if (pts.length < 3 || plane.normal.lengthSq() < 0.5) continue
      let attrs = byMat.get(mat)
      if (!attrs) byMat.set(mat, (attrs = { positions: [], normals: [], indices: [] }))
      const b = attrs.positions.length / 3
      for (const p of pts) {
        attrs.positions.push(p.x, p.z, -p.y)
        attrs.normals.push(plane.normal.x, plane.normal.z, -plane.normal.y)
      }
      for (let i = 2; i < pts.length; i++) attrs.indices.push(b, b + i - 1, b + i)
    }
  for (const [role, b] of byMat) {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(b.positions, 3))
    g.setAttribute('normal', new T.Float32BufferAttribute(b.normals, 3))
    g.setIndex(b.indices)
    const mat = new T.MeshBasicMaterial()
    mat.name = role
    group.add(new T.Mesh(g, mat))
  }
  return group
}
