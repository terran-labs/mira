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
  tip: number
}

export interface Groom {
  /** One triangle per hair. Near desktop, near phone, middle and far. */
  hairs: readonly [number, number, number, number]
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

/** Pass the result to Sculpt.finish. Sampling order also determines the seed for the next part. */
export function groom(ctx: Coat, style: Groom) {
  const random = ctx.random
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
    if (!count) return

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
    if (!area) return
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
    const hair: GuardHair = { level, shade, spread: 1, flare: 0, lift: 1, tip: style.tip }
    const blend = (dest: THREE.Vector3, attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
      ia: number, ib: number, ic: number, r: number, s: number) =>
      dest.fromBufferAttribute(attr, ia).multiplyScalar(1 - r)
        .addScaledVector(a.fromBufferAttribute(attr, ib), r - s).addScaledVector(b.fromBufferAttribute(attr, ic), s)
    let face = 0
    for (let i = 0; i < count; i++) {
      const sample = (i + random()) * area / count
      while (face + 1 < areas.length && sample >= areas[face]) face++
      const j = face * 3, ia = index.getX(j), ib = index.getX(j + 1), ic = index.getX(j + 2)
      const r = Math.sqrt(random()), s = random() * r
      blend(p, position, ia, ib, ic, r, s)
      blend(n, normal, ia, ib, ic, r, s).normalize()
      blend(shade, color, ia, ib, ic, r, s)
      hair.spread = 1
      hair.flare = 0
      hair.lift = 1
      hair.tip = style.tip
      const drawn = style.lie(p, n, random, along, hair)
      const len = typeof drawn === 'number' ? drawn : style.length
      const spread = len * (.032 + .052 * random()) * (phone ? 1.74 : level ? 1.27 : 1) * hair.spread
      width.crossVectors(along, n).addScaledVector(n, .78 * (random() - .5)).normalize().multiplyScalar(spread)
      // A narrow root tucked inside the wool and a pale tip that turns away from the skin.
      const start = base + i * 3
      if (slots) growFrom(slots, weights, [ia, ib, ic], [1 - r, r - s, s], start, 3)
      p.addScaledVector(n, -.046 * len)
      pos.setXYZ(start, p.x - width.x, p.y - width.y, p.z - width.z)
      pos.setXYZ(start + 1, p.x + width.x, p.y + width.y, p.z + width.z)
      p.addScaledVector(along, len).addScaledVector(n, len * (.21 + .21 * random() + hair.flare) * hair.lift)
      pos.setXYZ(start + 2, p.x, p.y, p.z)
      shade.multiplyScalar(.62 + .53 * random())
      const u = random(), v = random()
      for (let k = 0; k < 3; k++) {
        const gain = k === 2 ? hair.tip : style.root
        if (k === 2) n.addScaledVector(along, .18).normalize()
        norms.setXYZ(start + k, n.x, n.y, n.z)
        tint.setXYZ(start + k, shade.x * gain, shade.y * gain, shade.z * gain)
        coords.setXY(start + k, u + (k === 2 ? len * 2.6 : 0), v + (k === 1 ? .014 : 0))
        triangles[index.count + i * 3 + k] = start + k
      }
    }
    surface.setAttribute('position', pos).setAttribute('normal', norms).setAttribute('uv', coords).setAttribute('color', tint)
    if (slots) surface.setAttribute('skinIndex', slots).setAttribute('skinWeight', weights)
    surface.setIndex(new THREE.BufferAttribute(triangles, 1))
  }
}
