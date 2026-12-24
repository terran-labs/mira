/**
 * A goat grows a short dense undercoat and long guard hairs. Use the existing hair map for
 * the dense layer. Scatter the long ends over the actual skin by area, including the chin
 * and the insides of the knees. They share the skin's normals and draw, even at mid range.
 */
import * as THREE from 'three/webgpu'
import { smooth, type Coat } from './sculpt'
import { growFrom } from './skin'

type Patch = 'back' | 'chin' | 'tail'
const hairs: Record<Patch, readonly [number, number, number, number]> = {
  // Near desktop, near phone, middle and far. Each guard hair costs one triangle.
  back: [3350, 1240, 134, 0], chin: [260, 88, 10, 0], tail: [55, 10, 2, 0],
}

// The long side locks start on the flank, sweep back and fall over the
// front of the thigh. The fold stays visible when the hind leg comes up.
function skirt(p: THREE.Vector3) {
  const fold = p.x + .111 - .31 * (p.y - .657) + .013 * Math.sin(36 * p.y)
  return smooth(Math.abs(p.z), .109, .164) * (1 - smooth(Math.abs(fold), .034, .122))
    * (1 - smooth(Math.abs(p.y - .657), .075, .18))
}

export function comb(ctx: Coat, patch: Patch, length: number, kid = false) {
  const trunk = patch === 'back'
  const chin = patch === 'chin', random = ctx.random
  return (surface: THREE.BufferGeometry, level: number) => {
    const { position, normal, uv, color, skinIndex, skinWeight } = surface.attributes
    const index = surface.index!
    const phone = ctx.mobile && level === 0
    const count = hairs[patch][level ? level + 1 : phone ? 1 : 0]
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
      if (trunk) {
        const across = x - y * (.47 - .28 * smooth(x, .3, .56)) + .016 * curl + .004 * tuft
        const along = 1.03 * (-y - .38 * x + Math.abs(z)) - .47 * Math.max(0, y - .52) * smooth(x, .24, .5) + .019 * wave
        const row = 3.21 * across + 1.55 * Math.max(0, x - .245) * smooth(y, .46, .73)
        // Short crimped wool on the kid. Break the long grooves in the undercoat too.
        uv.setXY(i, kid ? 2.1 * along : along, kid ? row + .049 * tuft : row)
      } else {
        uv.setXY(i, uv.getX(i) * .4, uv.getY(i) + .04 * curl + .013 * tuft)
      }
      // Leave the distant contour alone. Light ridges and warmer roots read through the mipmaps.
      const crest = trunk ? smooth(y, .89, 1.07) : 0
      const ripple = length * relief * (1 - .76 * crest) * (level === 0 ? .092 : level === 1 ? .052 : 0) * (trunk ? 1 - smooth(x, .49, .6) : 1)
      position.setXYZ(i, x + n.x * ripple, y + n.y * ripple, z + n.z * ripple)
      const tint = 1 + (level === 0 ? .19 : .098) * relief * (kid ? .71 : 1)
      color.setXYZ(i, color.getX(i) * tint, color.getY(i) * tint, color.getZ(i) * tint)
    }
    if (!count) return

    // Stratify by area. Otherwise thin end rings get most of the coat, and the broad
    // parts of the flank look shorn. The long guard hairs stop short of the muzzle and ankles.
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const areas = new Float32Array(index.count / 3)
    let area = 0
    for (let k = 0; k < index.count; k += 3) {
      a.fromBufferAttribute(position, index.getX(k))
      b.fromBufferAttribute(position, index.getX(k + 1))
      c.fromBufferAttribute(position, index.getX(k + 2))
      const edge = Math.abs(normal.getY(index.getX(k)))
      if ((!chin || (a.y < -.168 && a.x < .16)) && (!trunk || (a.x < .585 && a.y > .24))) {
        let density = trunk ? .34 + edge + .48 * smooth(a.x, .29, .52) : 1
        if (trunk && phone) {
          // Save the broad flank for the undercoat. Spend the silhouette on
          // the crest, breast, back of the thighs and locks above the hock.
          const ridge = smooth(edge, .24, .83)
          const fringe = smooth(Math.abs(normal.getX(index.getX(k))), .36, .82)
          const knee = smooth(a.y, .24, .31) * (1 - smooth(a.y, .36, .51))
          density *= .07 + 1.21 * ridge + 1.08 * fringe + 1.49 * knee
        }
        if (trunk) density += (phone ? 2.65 : 1.62) * skirt(a)
        area += b.sub(a).cross(c.sub(a)).length() * density
      }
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
    const triangles = new Uint16Array(index.count + count * 3)
    triangles.set(index.array)
    const along = new THREE.Vector3(), width = new THREE.Vector3(), shade = new THREE.Vector3()
    const lie = new THREE.Vector3()
    const straw = new THREE.Vector3().fromArray(new THREE.Color(0xf1c7ac).toArray())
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
      const crown = trunk ? smooth(n.y, .36, .92) : 0
      const curl = Math.sin(41 * p.x + 23 * p.y + 34 * Math.abs(p.z))
      const mane = trunk ? smooth(p.x, .28, .56) * smooth(p.y, .46, .71) : 0
      const fold = trunk ? skirt(p) * (kid ? .33 : 1) : 0
      const flyaway = chin ? smooth(p.x, .087, .167) : phone && trunk ? smooth(p.y, .75, .96) : 0
      const sweep = trunk ? -.43 - .45 * crown + .21 * mane - .48 * fold : chin ? -.12 : -.14
      along.set(sweep + .15 * curl + .24 * (random() - .5), -1, .19 * (random() - .5) + .3 * crown * n.z)
      along.addScaledVector(n, -along.dot(n)).normalize()
      if (fold > 0) {
        along.lerp(lie.set(-.46, -1, .15 * Math.sign(p.z)).normalize(), fold).normalize()
        shade.lerp(straw, .47 * fold)
      }
      const len = length * (1 + .21 * mane + .28 * fold) * (1 - .45 * flyaway) * (phone && chin ? .59 : 1) * (.48 + .69 * random()) * (1 - .42 * crown)
      const spread = len * (.032 + .052 * random()) * (phone ? 1.74 : level ? 1.27 : 1)
      width.crossVectors(along, n).addScaledVector(n, .78 * (random() - .5)).normalize().multiplyScalar(spread)
      // A narrow root tucked inside the wool and a pale tip that turns away from the skin.
      const start = base + i * 3
      if (slots) growFrom(slots, weights, [ia, ib, ic], [1 - r, r - s, s], start, 3)
      p.addScaledVector(n, -.046 * len)
      pos.setXYZ(start, p.x - width.x, p.y - width.y, p.z - width.z)
      pos.setXYZ(start + 1, p.x + width.x, p.y + width.y, p.z + width.z)
      p.addScaledVector(along, len).addScaledVector(n, len * (.21 + .21 * random() + .39 * crown + (kid ? .24 : 0)) * (1 - .52 * flyaway + (phone ? .34 * crown : 0)))
      pos.setXYZ(start + 2, p.x, p.y, p.z)
      shade.multiplyScalar(.62 + .53 * random())
      const u = random(), v = random()
      for (let k = 0; k < 3; k++) {
        if (k === 2) {
          shade.multiplyScalar(phone && chin ? 1.12 : 1.28)
          n.addScaledVector(along, .18).normalize()
        }
        norms.setXYZ(start + k, n.x, n.y, n.z)
        tint.setXYZ(start + k, shade.x, shade.y, shade.z)
        coords.setXY(start + k, u + (k === 2 ? len * 2.6 : 0), v + (k === 1 ? .014 : 0))
        triangles[index.count + i * 3 + k] = start + k
      }
    }
    surface.setAttribute('position', pos).setAttribute('normal', norms).setAttribute('uv', coords).setAttribute('color', tint)
    if (slots) surface.setAttribute('skinIndex', slots).setAttribute('skinWeight', weights)
    surface.setIndex(new THREE.BufferAttribute(triangles, 1))
  }
}
