import * as T from 'three/webgpu'

export type DoorSide = -1 | 1
// Just outside the widest section of the skin, below the foot of the A-post.
// The leading edge stays behind the fixed wheel flare even on the track build.
export const HINGE_X = 1.035, HINGE_Z = -.97
const SWING = T.MathUtils.degToRad(67)
const shell = { front: HINGE_Z, rear: .16, sill: -.377, belt: .48, inner: .755 }
// Take the armrest and pull, stopping above the fixed seat cushion.
const lining = { front: -.55, rear: .20, sill: -.05, belt: .48, inner: .64 }

// The forward jamb skirts the track pod, then turns in around the dash.
// These planes are also the mould lines of the door's edge returns.
const flare = (height: number, tracks: boolean) => tracks ? -.675 - .72 * height : -.83 - .24 * height
const dash = (width: number) => -.495 - 2.1 * (width - .79)
const rebate = (width: number) => .38 * (HINGE_X - width)
export const doorFront = (height: number, width: number, tracks: boolean) => Math.max(shell.front, flare(height, tracks), dash(width))
export const doorBack = (width: number) => shell.rear - rebate(width)

/** The baked hull is triangle soup. Cut long faces (especially the inner tub)
 * on the actual jambs, preserving UVs, normals and paint IDs at the cuts.
 * Pack the moving vertices together so the door costs no extra draw. */
export function cutFrontDoors(group: T.Group, part: 'shell' | 'lining', tracks: boolean): void {
  const { front, rear, sill, belt, inner } = part === 'shell' ? shell : lining
  for (const mesh of group.children) {
    if (!(mesh instanceof T.Mesh)) continue
    const geometry: T.BufferGeometry = mesh.geometry
    const p = geometry.attributes.position
    if (geometry.index || !geometry.attributes.surfaceId) continue
    const attributes = Object.entries(geometry.attributes)
    const fixed: number[] = [], left: number[] = [], right: number[] = []
    const faces = (poly: number[], dest: number[]) => {
      for (let j = 2; j < poly.length; j++) dest.push(poly[0], poly[j - 1], poly[j])
    }
    const onMirror = (v: number) => Math.abs(p.getX(v)) > .95 && p.getY(v) > .30 && p.getY(v) < .65
      && p.getZ(v) < -.54 && p.getZ(v) > -.79
    const cuts: { a: number; b: number; t: number }[] = []
    const extra: number[][] = []
    const value = (i: number, axis: number) => i < p.count ? p.getComponent(i, axis) : extra[i - p.count][axis]
    // Split a triangle at both jambs even if it spans the whole tub.
    const split = (poly: number[], distance: (v: number) => number) => {
      const inside: number[] = [], outside: number[] = []
      let hasOutside = false
      for (let j = 0; j < poly.length; j++) {
        const a = poly[j], b = poly[(j + 1) % poly.length]
        const da = distance(a), db = distance(b)
        if (da >= 0) inside.push(a)
        if (da <= 0) outside.push(a)
        if (da < 0) hasOutside = true
        if (da * db < 0) {
          const t = da / (da - db), index = p.count + cuts.length
          extra.push([0, 1, 2].map(k => T.MathUtils.lerp(value(a, k), value(b, k), t)))
          cuts.push({ a, b, t })
          inside.push(index); outside.push(index)
        }
      }
      return [inside, hasOutside ? outside : []]
    }
    const jambs = [
      (i: number) => value(i, 1) - sill,
      (i: number) => belt - value(i, 1),
      (i: number) => value(i, 2) - front,
      (i: number) => value(i, 2) - flare(value(i, 1), tracks),
      (i: number) => value(i, 2) - dash(Math.abs(value(i, 0))),
      // Rebate the latch edge. The inside corner swings aft during the
      // first few degrees and needs room to pass the stationary rear door.
      (i: number) => rear - value(i, 2) - rebate(Math.abs(value(i, 0))),
    ]
    const cut = (poly: number[], moving: number[]) => {
      for (const plane of jambs) {
        const [inside, outside] = split(poly, plane)
        faces(outside, fixed)
        if (inside.length < 3) return
        poly = inside
      }
      faces(poly, moving)
    }
    for (let i = 0; i < p.count; i += 3) {
      const minX = Math.min(p.getX(i), p.getX(i + 1), p.getX(i + 2))
      const maxX = Math.max(p.getX(i), p.getX(i + 1), p.getX(i + 2))
      if ((minX > -inner && maxX < inner)
        || Math.max(p.getZ(i), p.getZ(i + 1), p.getZ(i + 2)) < front
        || Math.min(p.getZ(i), p.getZ(i + 1), p.getZ(i + 2)) > rear
        || Math.max(p.getY(i), p.getY(i + 1), p.getY(i + 2)) < sill) {
        fixed.push(i, i + 1, i + 2)
      } else if (onMirror(i) && onMirror(i + 1) && onMirror(i + 2)) {
        // The entire housing crosses the belt, including its reflector.
        ;(minX < 0 ? left : right).push(i, i + 1, i + 2)
      } else if (Math.min(p.getY(i), p.getY(i + 1), p.getY(i + 2)) > belt) {
        fixed.push(i, i + 1, i + 2)
      } else {
        const [driver, rest] = split([i, i + 1, i + 2], j => -inner - value(j, 0))
        const [passenger, centre] = split(rest, j => value(j, 0) - inner)
        faces(centre, fixed)
        if (driver.length) cut(driver, left)
        if (passenger.length) cut(passenger, right)
      }
    }
    if (!left.length && !right.length) continue
    for (const [name, attr] of attributes) {
      const size = attr.itemSize
      const data = new Float32Array((fixed.length + left.length + right.length) * size)
      const interpolated = new Float32Array(cuts.length * size)
      const get = (i: number, k: number) => i < p.count ? attr.getComponent(i, k) : interpolated[(i - p.count) * size + k]
      cuts.forEach(({ a, b, t }, j) => {
        for (let k = 0; k < size; k++) interpolated[j * size + k] = T.MathUtils.lerp(get(a, k), get(b, k), t)
      })
      let offset = 0
      for (const indices of [fixed, left, right]) for (const i of indices) {
        for (let k = 0; k < size; k++) data[offset++] = get(i, k)
      }
      geometry.setAttribute(name, new T.BufferAttribute(data, size))
    }
    // Rigid yaw in the existing packed draw. For r measured from the hinge,
    // delta = (cos(a)-1) r + sin(a) (up x r). Normals rotate about zero.
    // Geometry stays shared. Each truck owns just the four scalar weights.
    geometry.morphTargetsRelative = true
    for (const name of ['position', 'normal'] as const) {
      const attr = geometry.attributes[name]
      const targets = geometry.morphAttributes[name] = [] as T.BufferAttribute[]
      let start = fixed.length
      for (const side of [-1, 1] as const) {
        const radial = new T.BufferAttribute(new Float32Array(attr.count * 3), 3)
        const tangent = new T.BufferAttribute(new Float32Array(attr.count * 3), 3)
        const end = start + (side < 0 ? left : right).length
        for (let i = start; i < end; i++) {
          const x = attr.getX(i) - (name === 'position' ? side * HINGE_X : 0)
          const z = attr.getZ(i) - (name === 'position' ? HINGE_Z : 0)
          radial.setXYZ(i, x, 0, z)
          tangent.setXYZ(i, z, 0, -x)
        }
        targets.push(radial, tangent)
        start = end
      }
    }
    mesh.updateMorphTargets()
  }
}

export function mountFrontDoors(body: T.Group) {
  const panels: number[][] = []
  for (const mesh of body.children) {
    if (mesh instanceof T.Mesh && mesh.morphTargetInfluences) panels.push(mesh.morphTargetInfluences)
  }
  const left = new T.Matrix4(), right = new T.Matrix4()
  return {
    left, right,
    swing(side: DoorSide, amount: number) {
      const angle = side * SWING * amount
      const c = Math.cos(angle), s = Math.sin(angle)
      const hinge = side * HINGE_X
      const matrix = side < 0 ? left : right
      matrix.makeRotationY(angle).setPosition(hinge * (1 - c) - HINGE_Z * s, 0, HINGE_Z * (1 - c) + hinge * s)
      for (const weights of panels) {
        weights[side + 1] = c - 1
        weights[side + 2] = s
      }
    },
  }
}
