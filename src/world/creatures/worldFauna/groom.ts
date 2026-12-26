/** Guard hairs sampled on the finished skin. All distances are metres in the sculpt's frame. */
import * as THREE from 'three/webgpu'
import type { Coat } from './sculpt'
import { growFrom } from './skin'

/** Reused for each hair. The brush may adjust the colour and shape before the tip is placed. */
export interface GuardHair {
  readonly level: number
  /** Linear RGB, interpolated from the surface at the root. */
  readonly shade: THREE.Vector3
  /** Width multiplier, extra outward slope and overall lift multiplier. */
  spread: number
  flare: number
  lift: number
  root: number
  tip: number
  /** Face the shorter point of a standing lock the other way. */
  reverseFork: boolean
}

export interface Groom {
  /** One triangle per hair. Near desktop, near phone, middle and far. */
  hairs: readonly [number, number, number, number]
  /** Fork the middle locks in pairs. Preserve the old number of samples
   * on the shared stream so the next body part keeps its seed. */
  middle?: { samples: number; extra: () => number }
  /** Default length if the brush only writes a direction. */
  length: number
  /** Colour multipliers relative to the skin, before variation between hairs. */
  root: number
  tip: number
  /** Relative density at the first corner of each face. Zero leaves the face bare. */
  thick?(p: THREE.Vector3, n: THREE.Vector3, level: number): number
  /** Write a unit direction into along and optionally return the length in metres. */
  lie(p: THREE.Vector3, n: THREE.Vector3, random: () => number, along: THREE.Vector3, hair: GuardHair): number | void
  /** Shape and paint the undercoat in place, including on levels with no guard hairs. */
  under?(p: THREE.Vector3, uv: THREE.Vector2, n: THREE.Vector3, shade: THREE.Vector3, level: number): void
}

/** Pass the result to Sculpt.finish. Sampling order determines the seed for the
 * next part. The comb returns the vertex offset of a paired point, or zero. */
export function groom(ctx: Coat, style: Groom) {
  return (surface: THREE.BufferGeometry, level: number) => {
    const { position, normal, uv, color, skinIndex, skinWeight } = surface.attributes
    const index = surface.index!
    const phone = ctx.mobile && level === 0
    const count = style.hairs[level ? level + 1 : phone ? 1 : 0]
    const p = new THREE.Vector3(), n = new THREE.Vector3(), shade = new THREE.Vector3()
    if (style.under) {
      const st = new THREE.Vector2()
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i)
        n.fromBufferAttribute(normal, i)
        shade.fromBufferAttribute(color, i)
        st.set(uv.getX(i), uv.getY(i))
        style.under(p, st, n, shade, level)
        position.setXYZ(i, p.x, p.y, p.z)
        uv.setXY(i, st.x, st.y)
        color.setXYZ(i, shade.x, shade.y, shade.z)
      }
    }
    if (!count) return 0

    // Stratify by surface area so closely spaced rings do not steal hair from broad faces.
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const areas = new Float32Array(index.count / 3)
    let area = 0
    for (let k = 0; k < index.count; k += 3) {
      a.fromBufferAttribute(position, index.getX(k))
      b.fromBufferAttribute(position, index.getX(k + 1))
      c.fromBufferAttribute(position, index.getX(k + 2))
      n.fromBufferAttribute(normal, index.getX(k))
      const density = style.thick?.(a, n, level) ?? 1
      if (density > 0) area += b.sub(a).cross(c.sub(a)).length() * density
      areas[k / 3] = area
    }
    if (!area) return 0
    const base = position.count
    const extend = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
      const buffer = new THREE.BufferAttribute(new Float32Array((base + 3 * count) * attr.itemSize), attr.itemSize)
      buffer.array.set(attr.array)
      return buffer
    }
    const pos = extend(position), norms = extend(normal), tint = extend(color), coords = extend(uv)
    // On a skin that bends, each hair moves with the triangle it grows from.
    const slots = skinIndex && new THREE.BufferAttribute(new Uint16Array((base + 3 * count) * 4), 4)
    if (slots) slots.array.set(skinIndex.array)
    const weights = skinWeight && extend(skinWeight)
    // A short-haired body can still pass the 16-bit limit when the last tips go in.
    const Index = base + 3 * count > 65535 ? Uint32Array : Uint16Array
    const triangles = new Index(index.count + count * 3)
    triangles.set(index.array)
    const along = new THREE.Vector3(), width = new THREE.Vector3()
    const hair: GuardHair = { level, shade, spread: 1, flare: 0, lift: 1, root: style.root, tip: style.tip, reverseFork: false }
    // Three numbers to a corner. The order of the sums is part of the result: every lock depends on it to the last digit.
    const blend = (dest: THREE.Vector3, from: ArrayLike<number>, ia: number, ib: number, ic: number, r: number, s: number) => {
      const i = ia * 3, j = ib * 3, k = ic * 3, q = 1 - r, t = r - s
      dest.x = from[i] * q + from[j] * t + from[k] * s
      dest.y = from[i + 1] * q + from[j + 1] * t + from[k + 1] * s
      dest.z = from[i + 2] * q + from[j + 2] * t + from[k + 2] * s
      return dest
    }
    const skinAt = position.array, skinWay = normal.array, skinTint = color.array, faces = index.array
    const corners = [0, 0, 0], by = [0, 0, 0]
    const at = pos.array, way = norms.array, dye = tint.array, map = coords.array
    const middle = level === 1 ? style.middle : undefined
    const roots = middle ? Math.max(middle.samples, Math.ceil(count / 2)) : count
    const paired = middle && roots < count ? [pos, norms, tint, coords, slots, weights] : undefined
    const under = new THREE.Vector3()
    let face = 0
    for (let i = 0; i < roots; i++) {
      const random = middle && i >= middle.samples ? middle.extra : ctx.random
      const sample = (i + random()) * area / roots
      while (face + 1 < areas.length && sample >= areas[face]) face++
      const j = face * 3, ia = faces[j], ib = faces[j + 1], ic = faces[j + 2]
      const r = Math.sqrt(random()), s = random() * r
      blend(p, skinAt, ia, ib, ic, r, s)
      blend(n, skinWay, ia, ib, ic, r, s).normalize()
      blend(shade, skinTint, ia, ib, ic, r, s)
      if (middle) under.copy(shade)
      hair.spread = 1
      hair.flare = 0
      hair.lift = 1
      hair.reverseFork = false
      hair.root = style.root
      hair.tip = middle ? 1.12 : style.tip
      const drawn = style.lie(p, n, random, along, hair)
      const len = typeof drawn === 'number' ? drawn : style.length
      const spread = len * (.032 + .052 * random()) * (phone ? 1.74 : level ? 1.27 : 1) * hair.spread
      width.crossVectors(along, n).addScaledVector(n, .78 * (random() - .5)).normalize().multiplyScalar(spread)
      // A narrow root tucked inside the wool and a pale tip that turns away from the skin.
      const start = base + i * 3
      if (slots) {
        corners[0] = ia; corners[1] = ib; corners[2] = ic
        by[0] = 1 - r; by[1] = r - s; by[2] = s
        growFrom(slots, weights, corners, by, start, 3)
      }
      p.addScaledVector(n, -.046 * len)
      const to = start * 3
      at[to] = p.x - width.x; at[to + 1] = p.y - width.y; at[to + 2] = p.z - width.z
      at[to + 3] = p.x + width.x; at[to + 4] = p.y + width.y; at[to + 5] = p.z + width.z
      p.addScaledVector(along, len).addScaledVector(n, len * (.21 + .21 * random() + hair.flare) * hair.lift)
      at[to + 6] = p.x; at[to + 7] = p.y; at[to + 8] = p.z
      shade.multiplyScalar(.62 + .53 * random())
      if (middle) shade.lerp(under, .84)
      const u = random(), v = random()
      for (let k = 0; k < 3; k++) {
        const gain = k === 2 ? hair.tip : hair.root
        const tone = middle && k < 2 ? under : shade
        if (k === 2) n.addScaledVector(along, .18).normalize()
        const c = to + k * 3
        way[c] = n.x; way[c + 1] = n.y; way[c + 2] = n.z
        dye[c] = tone.x * gain; dye[c + 1] = tone.y * gain; dye[c + 2] = tone.z * gain
        map[(start + k) * 2] = u + (k === 2 ? len * 2.6 : 0)
        map[(start + k) * 2 + 1] = v + (k === 1 ? .014 : 0)
        triangles[index.count + i * 3 + k] = start + k
      }
      // Two overlapping blades leave the same root with the same joint
      // weights. The shorter point turns out just before the longer one.
      if (paired && i + roots < count) {
        const other = start + roots * 3
        for (const attr of paired) if (attr) {
          const d = attr.itemSize
          attr.array.copyWithin(other * d, start * d, (start + 3) * d)
        }
        for (let k = 0; k < 3; k++) {
          triangles[index.count + (i + roots) * 3 + k] = other + (hair.reverseFork && k < 2 ? 1 - k : k)
          const w = width.getComponent(k), j = other * 3 + k
          at[to + k + 3] -= .64 * w
          at[j] += .64 * w
          at[j + 6] += .54 * w - (.13 + .14 * u) * len * along.getComponent(k)
          at[to + k + 6] -= .43 * w
        }
      }
    }
    surface.setAttribute('position', pos).setAttribute('normal', norms).setAttribute('uv', coords).setAttribute('color', tint)
    if (slots) surface.setAttribute('skinIndex', slots).setAttribute('skinWeight', weights)
    surface.setIndex(new THREE.BufferAttribute(triangles, 1))
    return paired ? 3 * roots : 0
  }
}
