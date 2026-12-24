/**
 * A goat grows a short dense undercoat and long guard hairs. Use the existing hair map for
 * the dense layer. Scatter the long ends over the actual skin by area, including the chin
 * and the insides of the knees. They share the skin's normals and draw, even at mid range.
 */
import * as THREE from 'three/webgpu'
import { smooth, type Coat } from './sculpt'

type Patch = 'back' | 'ruff' | 'thigh' | 'cuff' | 'chin' | 'tail'
const hairs: Record<Patch, number> = { back: 1650, ruff: 975, thigh: 125, cuff: 210, chin: 295, tail: 72 }

export function comb(ctx: Coat, patch: Patch, length: number) {
  const trunk = patch === 'back', mane = patch === 'ruff', side = trunk || mane
  const chin = patch === 'chin', random = ctx.random
  return (surface: THREE.BufferGeometry, level: number) => {
    const { position, normal, uv, color } = surface.attributes
    const index = surface.index!
    const count = Math.round(hairs[patch] * (level === 2 ? 0 : level === 1 ? .18 : ctx.mobile ? .54 : 1))
    const p = new THREE.Vector3(), n = new THREE.Vector3()
    // The flank hair falls down and back. Across the withers it parts to either side.
    // Disturb the rows of the undercoat at two scales so the fibres follow little locks.
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i)
      n.fromBufferAttribute(normal, i)
      const { x, y, z } = p
      const curl = Math.sin(19 * y + 12 * z + Math.sin(21 * x))
      const wave = Math.sin(53 * (x - .36 * y) + 31 * Math.abs(z) + 1.9 * curl)
      const tuft = Math.sin(122 * x - 46 * y + 57 * Math.abs(z) + 2.4 * wave)
      const relief = .64 * wave + .36 * tuft
      if (side) {
        const across = x - y * (trunk ? .42 : .27) + .012 * curl + .004 * tuft
        uv.setXY(i, 2.45 * (-y - .38 * x + Math.abs(z)) + .04 * wave, 4.3 * across)
      } else {
        uv.setXY(i, uv.getX(i) * .81, uv.getY(i) + .04 * curl + .018 * tuft)
      }
      // Leave the distant contour alone. Light ridges and warmer roots read through the mipmaps.
      const ripple = length * relief * (level === 0 ? .087 : level === 1 ? .036 : 0)
      position.setXYZ(i, x + n.x * ripple, y + n.y * ripple, z + n.z * ripple)
      const tint = 1 + (level === 0 ? .115 : .061) * relief
      color.setXYZ(i, color.getX(i) * tint, color.getY(i) * tint, color.getZ(i) * tint)
    }
    if (!count) return

    // Stratify by area. Otherwise thin end rings get most of the coat, and the broad
    // parts of the flank look shorn. The jaw and its beard share one bone.
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const areas = new Float32Array(index.count / 3)
    let area = 0
    for (let k = 0; k < index.count; k += 3) {
      a.fromBufferAttribute(position, index.getX(k))
      b.fromBufferAttribute(position, index.getX(k + 1))
      c.fromBufferAttribute(position, index.getX(k + 2))
      if (!chin || a.y < -.14) area += b.sub(a).cross(c.sub(a)).length()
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
    const triangles = new Uint16Array(index.count + count * 3)
    triangles.set(index.array)
    const along = new THREE.Vector3(), width = new THREE.Vector3(), shade = new THREE.Vector3()
    let face = 0
    for (let i = 0; i < count; i++) {
      const sample = (i + random()) * area / count
      while (face + 1 < areas.length && sample >= areas[face]) face++
      const j = face * 3, ia = index.getX(j), ib = index.getX(j + 1), ic = index.getX(j + 2)
      const r = Math.sqrt(random()), s = random() * r
      const blend = (dest: THREE.Vector3, attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) =>
        dest.fromBufferAttribute(attr, ia).multiplyScalar(1 - r)
          .addScaledVector(a.fromBufferAttribute(attr, ib), r - s).addScaledVector(b.fromBufferAttribute(attr, ic), s)
      blend(p, position)
      blend(n, normal).normalize()
      blend(shade, color)
      const crown = side ? smooth(n.y, .36, .92) : 0
      const curl = Math.sin(41 * p.x + 23 * p.y + 34 * Math.abs(p.z))
      const sweep = trunk ? -.43 - .45 * crown : mane ? -.22 - .5 * crown : chin ? -.08 : -.14
      along.set(sweep + .15 * curl + .24 * (random() - .5), -1, .19 * (random() - .5) + .3 * crown * n.z)
      along.addScaledVector(n, -along.dot(n)).normalize()
      const len = length * (.48 + .69 * random()) * (1 - .42 * crown)
      const spread = len * (.024 + .048 * random()) * (level ? 1.65 : 1)
      width.crossVectors(along, n).addScaledVector(n, .78 * (random() - .5)).normalize().multiplyScalar(spread)
      // A narrow root tucked inside the wool and a pale tip that turns away from the skin.
      const start = base + i * 3
      p.addScaledVector(n, -.046 * len)
      pos.setXYZ(start, p.x - width.x, p.y - width.y, p.z - width.z)
      pos.setXYZ(start + 1, p.x + width.x, p.y + width.y, p.z + width.z)
      p.addScaledVector(along, len).addScaledVector(n, len * (.19 + .17 * random() + .34 * crown))
      pos.setXYZ(start + 2, p.x, p.y, p.z)
      shade.multiplyScalar(.79 + .35 * random())
      const u = random(), v = random()
      for (let k = 0; k < 3; k++) {
        if (k === 2) {
          shade.multiplyScalar(1.16)
          n.addScaledVector(along, .18).normalize()
        }
        norms.setXYZ(start + k, n.x, n.y, n.z)
        tint.setXYZ(start + k, shade.x, shade.y, shade.z)
        coords.setXY(start + k, u + (k === 2 ? len * 2.6 : 0), v + (k === 1 ? .014 : 0))
        triangles[index.count + i * 3 + k] = start + k
      }
    }
    surface.setAttribute('position', pos).setAttribute('normal', norms).setAttribute('uv', coords).setAttribute('color', tint)
    surface.setIndex(new THREE.BufferAttribute(triangles, 1))
  }
}
