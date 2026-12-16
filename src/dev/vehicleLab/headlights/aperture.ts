import * as T from 'three/webgpu'
import { isSharedGeometry } from '../../../vehicles/skins/mergeStatic'

/** An opening as seen looking along the aircraft's longitudinal axis.
 * The slope follows the host chine, the exponent rounds the corners. */
export interface Aperture {
  x: number
  y: number
  width: number
  height: number
  slope: number
  exponent: number
  back: number
  /** Aft cut plane slope along the span, measured from the aperture center. */
  backSweep?: number
  recess: number
}

export function outline(a: Aperture, side: number, t: number, scale = 1) {
  const power = (v: number) => Math.sign(v) * Math.abs(v) ** (2 / a.exponent)
  const u = a.width * power(Math.cos(t)) * scale
  return new T.Vector2(side * (a.x + u), a.y + a.slope * u + a.height * power(Math.sin(t)) * scale)
}

interface Vertex {
  p: T.Vector3
  n: T.Vector3
  uv: T.Vector2
  surfaceId: number
}
type Face = [T.Vector3, T.Vector3, T.Vector3]

/** Clip the actual shipped triangles against a short convex prism. Copy the cut skin
 * to the window, including its original interpolated normals. Every untouched triangle
 * still uses the original index and attributes. */
export function cutBay(host: T.Mesh[], a: Aperture, side: number) {
  const ring = Array.from({ length: 40 }, (_, i) => outline(a, side, (i * Math.PI) / 20))
  const planes = ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length]
    const nx = side * (q.y - p.y),
      ny = side * (p.x - q.x)
    return (v: T.Vector3) => nx * (v.x - p.x) + ny * (v.y - p.y)
  })
  const aft = (x: number, z: number) => z - a.back - (a.backSweep ?? 0) * (side * x - a.x)
  planes.unshift(p => aft(p.x, p.z))
  const faces: Face[] = [],
    glassPos: number[] = [],
    glassNorm: number[] = []
  const centreX = a.x * side,
    halfY = a.height + Math.abs(a.width * a.slope)
  for (const mesh of host) {
    const g = mesh.geometry,
      pos = g.getAttribute('position'),
      norm = g.getAttribute('normal'),
      uv = g.getAttribute('uv'),
      surfaceId = g.getAttribute('surfaceId')
    const src = g.index?.array ?? Array.from({ length: pos.count }, (_, i) => i)
    const retained: number[] = [],
      extra: Vertex[] = []
    const pt = (i: number) => new T.Vector3().fromBufferAttribute(pos, i)
    for (let i = 0; i < src.length; i += 3) {
      const ids = [src[i], src[i + 1], src[i + 2]]
      if (
        ids.every((j) => pos.getX(j) < centreX - a.width) ||
        ids.every((j) => pos.getX(j) > centreX + a.width) ||
        ids.every((j) => pos.getY(j) < a.y - halfY) ||
        ids.every((j) => pos.getY(j) > a.y + halfY) ||
        ids.every((j) => aft(pos.getX(j), pos.getZ(j)) > 0)
      ) {
        retained.push(...ids)
        continue
      }
      let inside = ids.map((j) => ({
        p: pt(j),
        n: new T.Vector3().fromBufferAttribute(norm, j),
        uv: new T.Vector2(uv.getX(j), uv.getY(j)),
        surfaceId: surfaceId?.getX(j) ?? 0,
      }))
      const fragments: Vertex[][] = []
      for (const plane of planes) {
        const keep: Vertex[] = [],
          outside: Vertex[] = []
        for (let j = 0; j < inside.length; j++) {
          const prev = inside[(j + inside.length - 1) % inside.length],
            cur = inside[j]
          const d0 = plane(prev.p),
            d1 = plane(cur.p)
          const prevInside = d0 <= 0,
            curInside = d1 <= 0
          if (prevInside !== curInside) {
            const k = d0 / (d0 - d1)
            const v = {
              p: prev.p.clone().lerp(cur.p, k),
              n: prev.n.clone().lerp(cur.n, k),
              uv: prev.uv.clone().lerp(cur.uv, k),
              // A palette slot is a discrete material identity.
              surfaceId: k < 0.5 ? prev.surfaceId : cur.surfaceId,
            }
            keep.push(v)
            outside.push(v)
          }
          if (curInside) keep.push(cur)
          else outside.push(cur)
        }
        if (outside.length >= 3) fragments.push(outside)
        inside = keep
        if (inside.length < 3) break
      }
      if (inside.length < 3) {
        retained.push(...ids)
        continue
      }
      faces.push([pt(ids[0]), pt(ids[1]), pt(ids[2])])
      for (const poly of fragments) {
        const base = pos.count + extra.length
        extra.push(...poly)
        for (let k = 2; k < poly.length; k++) retained.push(base, base + k - 1, base + k)
      }
      for (let k = 2; k < inside.length; k++)
        for (const v of [inside[0], inside[k - 1], inside[k]]) {
          glassPos.push(v.p.x, v.p.y, v.p.z)
          glassNorm.push(v.n.x, v.n.y, v.n.z)
        }
    }
    if (retained.length === src.length && !extra.length) continue
    const extend = (attr: T.BufferAttribute | T.InterleavedBufferAttribute, data: number[]) => {
      const values = new Float32Array(attr.count * attr.itemSize + data.length)
      values.set(attr.array as Float32Array)
      values.set(data, attr.count * attr.itemSize)
      return new T.Float32BufferAttribute(values, attr.itemSize)
    }
    const cut = new T.BufferGeometry()
    cut.setAttribute(
      'position',
      extend(
        pos,
        extra.flatMap((v) => v.p.toArray()),
      ),
    )
    cut.setAttribute(
      'normal',
      extend(
        norm,
        extra.flatMap((v) => v.n.normalize().toArray()),
      ),
    )
    cut.setAttribute(
      'uv',
      extend(
        uv,
        extra.flatMap((v) => v.uv.toArray()),
      ),
    )
    if (surfaceId) cut.setAttribute('surfaceId', extend(surfaceId, extra.map(v => v.surfaceId)))
    cut.setIndex(retained)
    mesh.geometry = cut
    if (!isSharedGeometry(g)) g.dispose()
  }
  const glass = new T.BufferGeometry()
  glass.setAttribute('position', new T.Float32BufferAttribute(glassPos, 3))
  glass.setAttribute('normal', new T.Float32BufferAttribute(glassNorm, 3))
  const ray = new T.Ray(new T.Vector3(), new T.Vector3(0, 0, 1)),
    hit = new T.Vector3()
  function surface(x: number, y: number) {
    ray.origin.set(x, y, -8)
    let first = Infinity
    for (const [v0, v1, v2] of faces)
      if (ray.intersectTriangle(v0, v1, v2, false, hit)) first = Math.min(first, hit.z)
    if (!Number.isFinite(first)) throw new Error('Lamp opening extends beyond the jet skin at ' + x + ', ' + y)
    return first
  }
  return { glass, surface }
}
