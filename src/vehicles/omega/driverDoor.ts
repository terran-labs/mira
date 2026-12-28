import * as T from 'three/webgpu'
import { markRange } from '../../fx/updateRanges'
import { isSharedGeometry } from '../skins/mergeStatic'
import { releaseVehicleGeometry } from '../skins/geometryLifetime'

// The front shut lines on the Class A shell. Leave the rocker, roof rail,
// pillars and floor fixed. The runner first clears the paint, then slides aft.
export const DRIVER_DOOR = { front: -.96, rear: .16, sill: -.405, belt: .48, inner: -.755 }
const { front, rear, sill, belt, inner } = DRIVER_DOOR
const planes = [[0, inner, -1], [1, sill, 1], [1, belt, -1], [2, front, 1], [2, rear, -1]]

/** The baked hull is triangle soup. Cut long faces (especially the inner tub)
 * on the actual jambs, preserving UVs, normals and paint IDs at the cuts.
 * Pack the moving vertices together so the door costs no extra draw. */
export function cutDriverDoor(group: T.Group): void {
  for (const mesh of group.children) {
    if (!(mesh instanceof T.Mesh)) continue
    const geometry: T.BufferGeometry = mesh.geometry
    const p = geometry.attributes.position
    if (geometry.index || !geometry.attributes.surfaceId) continue
    const attributes = Object.entries(geometry.attributes)
    const fixed: number[] = [], moving: number[] = []
    const faces = (poly: number[], dest: number[]) => {
      for (let j = 2; j < poly.length; j++) dest.push(poly[0], poly[j - 1], poly[j])
    }
    const cuts: { a: number; b: number; t: number }[] = []
    const extra: number[][] = []
    const value = (i: number, axis: number) => i < p.count ? p.getComponent(i, axis) : extra[i - p.count][axis]
    for (let i = 0; i < p.count; i += 3) {
      if (Math.min(p.getX(i), p.getX(i + 1), p.getX(i + 2)) > inner
        || Math.max(p.getZ(i), p.getZ(i + 1), p.getZ(i + 2)) < front
        || Math.min(p.getZ(i), p.getZ(i + 1), p.getZ(i + 2)) > rear
        || Math.max(p.getY(i), p.getY(i + 1), p.getY(i + 2)) < sill) {
        fixed.push(i, i + 1, i + 2)
        continue
      }
      // Keep the wing mirror and its stalk together above the belt.
      if (p.getX(i) < -.975 && p.getY(i) > .32 && p.getY(i) < .65 && p.getZ(i) < -.54 && p.getZ(i) > -.79) {
        moving.push(i, i + 1, i + 2)
        continue
      }
      if (Math.min(p.getY(i), p.getY(i + 1), p.getY(i + 2)) > belt) {
        fixed.push(i, i + 1, i + 2)
        continue
      }
      let poly = [i, i + 1, i + 2]
      for (const [axis, limit, sign] of planes) {
        const inside: number[] = [], outside: number[] = []
        for (let j = 0; j < poly.length; j++) {
          const a = poly[j], b = poly[(j + 1) % poly.length]
          const da = (value(a, axis) - limit) * sign, db = (value(b, axis) - limit) * sign
          if (da >= 0) inside.push(a)
          if (da <= 0) outside.push(a)
          if (da * db < 0) {
            const t = da / (da - db), index = p.count + cuts.length
            extra.push([0, 1, 2].map(k => T.MathUtils.lerp(value(a, k), value(b, k), t)))
            cuts.push({ a, b, t })
            inside.push(index); outside.push(index)
          }
        }
        if (inside.length !== poly.length || outside.length !== poly.length) faces(outside, fixed)
        poly = inside
        if (poly.length < 3) break
      }
      faces(poly, moving)
    }
    if (!moving.length) continue
    geometry.userData.doorStart = fixed.length
    for (const [name, attr] of attributes) {
      const size = attr.itemSize
      const data = new Float32Array((fixed.length + moving.length) * size)
      const interpolated = new Float32Array(cuts.length * size)
      const get = (i: number, k: number) => i < p.count ? attr.getComponent(i, k) : interpolated[(i - p.count) * size + k]
      cuts.forEach(({ a, b, t }, j) => {
        for (let k = 0; k < size; k++) interpolated[j * size + k] = T.MathUtils.lerp(get(a, k), get(b, k), t)
      })
      let offset = 0
      for (const part of [fixed, moving]) for (const i of part) {
        for (let k = 0; k < size; k++) data[offset++] = get(i, k)
      }
      geometry.setAttribute(name, new T.BufferAttribute(data, size))
    }
  }
}

/** Share the static templates, never the positions a particular truck moves. */
export function mountDriverDoor(body: T.Group) {
  const panels: { position: T.BufferAttribute; home: Float32Array; start: number }[] = []
  for (const mesh of body.children) {
    if (!(mesh instanceof T.Mesh)) continue
    const shared = mesh.geometry
    const start = shared.userData.doorStart
    if (start === undefined) continue
    if (isSharedGeometry(shared)) {
      mesh.geometry = shared.clone()
      releaseVehicleGeometry(shared)
    }
    const position = mesh.geometry.attributes.position as T.BufferAttribute
    panels.push({ position, home: new Float32Array(position.array.slice(start * 3)), start })
  }
  const offset = new T.Vector3()
  return { offset, slide(amount: number) {
    offset.x = -.295 * T.MathUtils.smoothstep(amount, 0, .32)
    offset.z = (rear - front + .04) * T.MathUtils.smoothstep(amount, .22, 1)
    for (const { position, home, start } of panels) {
      for (let i = 0; i < home.length; i += 3) {
        position.setXYZ(start + i / 3, home[i] + offset.x, home[i + 1], home[i + 2] + offset.z)
      }
      markRange(position, start * 3, home.length)
      position.needsUpdate = true
    }
  } }
}
