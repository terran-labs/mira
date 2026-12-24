import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { rng, smoothstep } from '../noise'

/** Shore ledge, sheet, block, twin, moraine, cleft, scree plate and talus wedge. */
export type GraniteForm = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7

// Dip of the sheet, cross dip, crown, joint lean, spall depth and weathering.
const profiles = [
  [0.24, -0.08, 0.83, 0.14, 0.80, 0.20],
  [-0.08, 0.08, 0.68, -0.24, 0.86, 0.10],
  [-0.14, -0.12, 0.94, 0.03, 0.94, 0.12],
  [0.09, 0.20, 0.88, -0.12, 0.85, 0.11],
  [-0.32, 0.15, 0.79, 0.19, 0.78, 0.17],
  [0.16, -0.13, 0.87, -0.08, 0.91, 0.09],
  [0.12, 0.28, 0.61, 0.27, 0.71, 0.07],
  [-0.43, -0.20, 0.93, -0.19, 0.73, 0.08],
] as const

interface Plane { n: Vector3; d: number; seam: boolean }
function plane(x: number, y: number, z: number, d: number, seam = false): Plane {
  const n = new Vector3(x, y, z)
  return { d: d / n.length(), n: n.normalize(), seam }
}

// Intersect triples of supporting planes. Each retained corner belongs to exactly
// three faces, so the two neighbouring bevels use identical edge endpoints.
function corners(planes: Plane[]) {
  const points: Vector3[] = []
  const faces = planes.map(() => [] as number[])
  for (let i = 0; i < planes.length; i++) for (let j = 0; j < i; j++) for (let k = 0; k < j; k++) {
    const a = planes[i], b = planes[j], c = planes[k]
    const p = new Vector3().crossVectors(b.n, c.n)
    const det = p.dot(a.n)
    if (Math.abs(det) < 1e-8) continue
    p.multiplyScalar(a.d).addScaledVector(new Vector3().crossVectors(c.n, a.n), b.d)
      .addScaledVector(new Vector3().crossVectors(a.n, b.n), c.d).divideScalar(det)
    if (planes.some(h => p.dot(h.n) > h.d + 1e-7)) continue
    for (const f of [i, j, k]) faces[f].push(points.length)
    points.push(p)
  }
  return { points, faces }
}

/**
 * The three boulder levels differ only in coplanar triangles used to interpolate
 * contact shade and edge wear. No change of detail can close a fissure or move a
 * contact point. Only small decorative debris can shed its bevel entirely.
 */
export function fracturedGranite(form: GraniteForm, detail: number, debris = false): BufferGeometry {
  const random = rng(807 + form)
  const [dip, tilt, height, lean, chip, wear] = profiles[form]
  const planes = [
    plane(dip, 1, tilt, height), plane(-dip * 0.3, -1, 0.04, 0.78),
    plane(1, lean, 0.07, 0.88), plane(-1, -lean * 0.7, -0.04, 0.92),
    plane(0.12, -lean, 1, 0.75), plane(-0.08, lean * 0.3, -1, 0.81),
  ]
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    planes.push(plane(x, random() * 0.35 - 0.1, z, 1.10 + random() * 0.25))
    const spall = plane(x * (0.44 + random() * 0.60), 1, z * (0.35 + random() * 0.50), chip + random() * 0.51)
    if (!debris || detail > 0) planes.push(spall)
  }
  const pos: number[] = [], normals: number[] = [], ao: number[] = [], indices: number[] = []
  // Two signed distances in the block's own joint frame, rim wear and
  // exposure to daylight. These follow the instance through scale and tilt.
  const joint: number[] = []
  const vertex = (p: Vector3, n: Vector3, shade: number, rim = 0) => {
    joint.push(p.x + lean * p.y + 0.07 * p.z, dip * p.x + p.y + tilt * p.z, rim, shade)
    pos.push(p.x, p.y, p.z)
    normals.push(n.x, n.y, n.z)
    return ao.push(shade * smoothstep(-0.29, 0.41, p.y)) - 1
  }
  function piece(cuts: Plane[]) {
    const { points, faces } = corners(cuts)
    const beveled = !debris
    const incident = points.map(() => [] as Vector3[])
    faces.forEach((face, i) => {
      for (const id of face) incident[id].push(cuts[i].n)
    })
    const caps = points.map(() => [] as number[])
    const nextCap = new Map<number, number>()
    const edges = new Map<number, [number, number]>()
    const seam = cuts.find(h => h.seam)
    const shade = (p: Vector3) => seam ? 0.22 + 0.78 * smoothstep(0, 0.21, seam.d - p.dot(seam.n)) : 1
    faces.forEach((face, fi) => {
      if (face.length < 3) return
      const { n } = cuts[fi]
      const center = new Vector3()
      for (const id of face) center.add(points[id])
      center.divideScalar(face.length)
      const u = points[face[0]].clone().sub(center).normalize(), v = new Vector3().crossVectors(n, u)
      const angle = (id: number) => Math.atan2(points[id].dot(v) - center.dot(v), points[id].dot(u) - center.dot(u))
      face.sort((a, b) => angle(a) - angle(b))
      // Inset each polygon in its own plane. Across a rib the two face normals
      // interpolate, while the interior of a joint stays perfectly flat.
      const inset = beveled ? wear * (0.70 + random() * 0.68) : 0
      const ring = face.map(id => {
        const p = points[id].clone().lerp(center, inset)
        const bend = Math.max(...incident[id].map(other => 1 - n.dot(other)))
        // Only the close mesh has a centre vertex on every face. A rim
        // weight on a distant polygon would brighten the entire face.
        const rim = detail > 1 && beveled ? smoothstep(0.08, 0.84, bend) : 0
        const index = vertex(p, n, shade(p), rim)
        caps[id].push(index)
        return index
      })
      // A shallow recessed flake on a broken shoulder. Keep it in every
      // triangulation so a tyre follows the hollow as well as the outer rim.
      const spall = !debris && fi >= 6 && fi % 4 === 3 && n.y > 0
      if (spall || (!debris && (detail > 1 || (detail > 0 && n.y > 0.4)))) {
        if (spall) {
          const radius = Math.min(...face.map(id => points[id].distanceTo(center)))
          center.addScaledVector(n, -0.09 * radius)
        }
        const mid = vertex(center, n, shade(center) * (spall ? 0.69 : 1))
        ring.forEach((id, i) => indices.push(mid, id, ring[(i + 1) % ring.length]))
      } else {
        for (let i = 2; i < ring.length; i++) indices.push(ring[0], ring[i - 1], ring[i])
      }
      if (!beveled) return
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length, a = face[i], b = face[j]
        const pair = edges.get(b * points.length + a)
        if (!pair) edges.set(a * points.length + b, [ring[i], ring[j]])
        else {
          indices.push(ring[j], ring[i], pair[1], ring[j], pair[1], pair[0])
          // Reverse the exposed short sides of the strip to close each corner.
          // Using a face normal to guess this winding fails at acute joints.
          nextCap.set(pair[1], ring[i])
          nextCap.set(ring[j], pair[0])
        }
      }
    })
    if (!beveled) return
    for (const [a] of caps) {
      const b = nextCap.get(a)!
      indices.push(a, b, nextCap.get(b)!)
    }
  }

  if (form === 3 || form === 5) {
    // Two closed solids with a tapering, oblique daylight crack.
    const rake = form === 3 ? 0.24 : -0.34
    piece([...planes, plane(1, 0.17, rake, 0.11, true)])
    piece([...planes, plane(-1, -0.10, -rake, -0.20, true), plane(0.06, 1, -0.12, 0.64)])
  } else piece(planes)

  let reach = 0
  for (let i = 0; i < pos.length; i += 3) reach = Math.max(reach, Math.hypot(pos[i], pos[i + 2]))
  const scale = 1.035 / reach
  const normal = new Vector3(), normalScale = new Vector3(1, scale, 1)
  for (let i = 0; i < pos.length; i += 3) {
    pos[i] *= scale
    pos[i + 2] *= scale
    normal.fromArray(normals, i).multiply(normalScale).normalize().toArray(normals, i)
  }
  const geometry = new BufferGeometry()
  geometry.setIndex(indices)
  geometry.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  geometry.setAttribute('aStoneAo', new Float32BufferAttribute(ao, 1))
  geometry.setAttribute('aStoneJoint', new Float32BufferAttribute(joint, 4))
  geometry.computeBoundingSphere()
  return geometry
}
