import * as T from 'three/webgpu'
// The front shut lines on the Class A shell. Leave the rocker, roof rail,
// pillars and floor fixed. The runner first clears the paint, then slides aft.
const shell = { front: -.96, rear: .16, sill: -.405, belt: .48, inner: -.755 }
// Both the stock armrest and the sculpted pull project into the cabin.
// Take the lining with the door, stopping above the fixed seat cushion.
const lining = { front: -.55, rear: .20, sill: -.05, belt: .48, inner: -.64 }
const outboard = -.375, travel = shell.rear - shell.front + .04

/** The baked hull is triangle soup. Cut long faces (especially the inner tub)
 * on the actual jambs, preserving UVs, normals and paint IDs at the cuts.
 * Pack the moving vertices together so the door costs no extra draw. */
export function cutDriverDoor(group: T.Group, part: 'shell' | 'lining'): void {
  const { front, rear, sill, belt, inner } = part === 'shell' ? shell : lining
  const planes = [[0, inner, -1], [1, sill, 1], [1, belt, -1], [2, front, 1], [2, rear, -1]]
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
    const onMirror = (v: number) => p.getX(v) < -.95 && p.getY(v) > .30 && p.getY(v) < .65
      && p.getZ(v) < -.54 && p.getZ(v) > -.79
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
      // The inboard lip of the mirror housing is at x = -.96. Test the
      // whole triangle so the bezel and reflector never split at the belt.
      if (onMirror(i) && onMirror(i + 1) && onMirror(i + 2)) {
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
        // A cut across a quad can produce two quads. Use signed distance,
        // not vertex count, to distinguish that from a coplanar face.
        if (poly.some(i => (value(i, axis) - limit) * sign < 0)) faces(outside, fixed)
        poly = inside
        if (poly.length < 3) break
      }
      faces(poly, moving)
    }
    if (!moving.length) continue
    for (const [name, attr] of attributes) {
      const size = attr.itemSize
      const data = new Float32Array((fixed.length + moving.length) * size)
      const interpolated = new Float32Array(cuts.length * size)
      const get = (i: number, k: number) => i < p.count ? attr.getComponent(i, k) : interpolated[(i - p.count) * size + k]
      cuts.forEach(({ a, b, t }, j) => {
        for (let k = 0; k < size; k++) interpolated[j * size + k] = T.MathUtils.lerp(get(a, k), get(b, k), t)
      })
      let offset = 0
      for (const indices of [fixed, moving]) for (const i of indices) {
        for (let k = 0; k < size; k++) data[offset++] = get(i, k)
      }
      geometry.setAttribute(name, new T.BufferAttribute(data, size))
    }
    // Two relative translations let cached trucks share the hull and all
    // vertex buffers. Only the two weights belong to an individual truck.
    geometry.morphTargetsRelative = true
    geometry.morphAttributes.position = [0, 2].map(axis => {
      const delta = new Float32Array((fixed.length + moving.length) * 3)
      for (let i = 0; i < moving.length; i++) delta[(fixed.length + i) * 3 + axis] = axis === 0 ? outboard : travel
      return new T.BufferAttribute(delta, 3)
    })
    mesh.updateMorphTargets()
  }
}

export function mountDriverDoor(body: T.Group) {
  const panels: number[][] = []
  for (const mesh of body.children) {
    if (mesh instanceof T.Mesh && mesh.morphTargetInfluences) panels.push(mesh.morphTargetInfluences)
  }
  const offset = new T.Vector3()
  return {
    offset,
    slide(amount: number) {
      const out = T.MathUtils.smoothstep(amount, 0, .32)
      const aft = T.MathUtils.smoothstep(amount, .22, 1)
      offset.set(outboard * out, 0, travel * aft)
      for (const weights of panels) {
        weights[0] = out
        weights[1] = aft
      }
    },
  }
}
