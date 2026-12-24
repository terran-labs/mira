/**
 * The goat's comb from goatFleece, kept here until it moves to the shared rig.
 * The Yeti parts its hood at the crown, grows a longer bib across the collar
 * and wears the coat away at the wrists and ankles.
 */
import * as THREE from 'three/webgpu'
import { smooth, type Coat } from '../worldFauna/sculpt'
import { growFrom } from '../worldFauna/skin'

interface Groom {
  detail: number
  chest: number
  width: number
  length: number
  shoulder: number
  wrist: number
  head: THREE.Vector3
  size: number
  girth: number
}

export function combYeti(ctx: Coat, fit: Groom, brow = false) {
  const { random, mobile } = ctx
  const { detail, width: spreadScale, length, shoulder, wrist, head, size, girth } = fit
  const near = (mobile ? [630, 4020, 6680] : [3750, 10850, 19730])[detail]
  // No hair below the wrists, on the soles, or reaching across the eyes.
  // The brow is in skull space. The rest of the skin is in the root's frame.
  const coat = (x: number, y: number, z: number) => {
    if (brow) return .22 + .53 * smooth(Math.abs(z), .145, .31)
    const sleeve = smooth(Math.abs(z) / girth, .435, .53)
    const hand = smooth(y, wrist - .023, wrist + .24)
    const base = smooth(y - .24 * x, .05, .228) * (1 - sleeve * (1 - hand))
    const collar = smooth(y, shoulder - .63, shoulder) * (1 - smooth(y, shoulder, head.y + .22))
    const hood = smooth(y, head.y - .22, head.y + .04)
    const cheek = smooth((x - head.x) / size, -.07, .18) * (1 - smooth(Math.abs(z) / size, .24, .39))
    const crest = smooth((y - head.y) / size, .08, .33)
    const mane = .94 + .6 * collar + .33 * hood + .21 * crest
    const back = 1 - smooth(x, -.17, .175)
    const forearm = sleeve * (1 - smooth(y, wrist + .48, wrist + .78))
    const calf = (1 - sleeve) * (1 - smooth(y, .42, .67))
    const drape = (.83 * (back - .19)) * (forearm + calf)
    const belly = smooth(x, .21, .36) * smooth(y, .73, 1.02) * (1 - smooth(y, 1.24, 1.6))
    const hem = belly * (.54 + .23 * Math.sin(19 * z + 13 * y) + .21 * Math.sin(49 * z - 9 * y))
    return base * (mane + drape + hem) * (1 - .975 * cheek * smooth(y, shoulder, head.y) * (1 - crest))
  }
  return (surface: THREE.BufferGeometry, level: number) => {
    const { position, normal, uv, color, skinIndex, skinWeight } = surface.attributes
    const index = surface.index!
    const total = level === 2 ? 0 : level === 1 ? 200 : near
    const fringe = Math.round(.064 * total)
    const count = brow ? fringe : total - fringe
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
      // The grain runs along U in the fur map. Avoid a seam at each socket by
      // projecting the same flowing coordinates on both copies of every rim.
      const mask = coat(x, y, z)
      const fall = -y - .13 * x + .044 * curl
      const across = 2.8 * (z + .63 * x + .019 * curl) + .032 * wave
      uv.setXY(i, fall * 1.28 + .013 * wave, across)
      const ripple = length * mask * relief * (level === 0 ? .084 : level === 1 ? .04 : 0)
      position.setXYZ(i, x + n.x * ripple, y + n.y * ripple, z + n.z * ripple)
      const tint = 1 + (level === 0 ? .14 : .077) * relief * mask
      color.setXYZ(i, color.getX(i) * tint, color.getY(i) * tint, color.getZ(i) * tint)
    }
    if (!count) return

    // Stratify by surface area, so the narrow rows beside a joint never form a cuff.
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const areas = new Float32Array(index.count / 3)
    let area = 0
    for (let k = 0; k < index.count; k += 3) {
      a.fromBufferAttribute(position, index.getX(k))
      b.fromBufferAttribute(position, index.getX(k + 1))
      c.fromBufferAttribute(position, index.getX(k + 2))
      const density = coat((a.x+b.x+c.x)/3, (a.y+b.y+c.y)/3, (a.z+b.z+c.z)/3)
      if (density > .08) area += b.sub(a).cross(c.sub(a)).length() * density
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
    const Index = pos.count > 65535 ? Uint32Array : Uint16Array
    const triangles = new Index(index.count + count * 3)
    triangles.set(index.array)
    const along = new THREE.Vector3(), width = new THREE.Vector3(), shade = new THREE.Vector3()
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
      const crown = smooth(n.y, .36, .92)
      const curl = Math.sin(41 * p.x + 23 * p.y + 34 * Math.abs(p.z))
      const part = brow ? 1 : smooth(p.y, shoulder, head.y + .18)
      const sweep = -.19 - .61 * crown - .24 * part
      along.set(sweep + .21 * curl + .22 * (random() - .5), -1,
        .19 * (random() - .5) + .36 * crown * n.z + .65 * part * Math.tanh(9 * p.z))
      along.addScaledVector(n, -along.dot(n)).normalize()
      const len = length * Math.max(.08, coat(p.x, p.y, p.z)) * (.55 + .67 * random()) * (1 - .31 * crown)
      const spread = len * (.069 + .062 * random()) * (level || mobile ? 1.35 : 1) * spreadScale
      width.crossVectors(along, n).addScaledVector(n, .78 * (random() - .5)).normalize().multiplyScalar(spread)
      // A narrow root tucked inside the wool and a pale tip that turns away from the skin.
      const start = base + i * 3
      if (slots) growFrom(slots, weights, [ia, ib, ic], [1 - r, r - s, s], start, 3)
      // The root stays on its own triangle. Let only the end of a long guard
      // hair trail the arm, towards where it would hang with the hand down.
      if (!brow && slots && weights && Math.abs(p.z) > .5 * girth && p.y < wrist + .63) {
        const tip = start + 2
        const sag = Math.min(.105, len * .78) * smooth(Math.abs(p.z) / girth, .5, .58)
        const keep = 1 - weights.getW(tip)
        const scale = (1 - sag) / keep
        slots.setW(tip, fit.chest)
        weights.setXYZW(tip, weights.getX(tip) * scale, weights.getY(tip) * scale, weights.getZ(tip) * scale, sag)
      }
      p.addScaledVector(n, -.046 * len)
      pos.setXYZ(start, p.x - width.x, p.y - width.y, p.z - width.z)
      pos.setXYZ(start + 1, p.x + width.x, p.y + width.y, p.z + width.z)
      p.addScaledVector(along, len).addScaledVector(n, len * (.22 + .22 * random() + .31 * crown))
      pos.setXYZ(start + 2, p.x, p.y, p.z)
      shade.multiplyScalar(.65 + .44 * random())
      shade.x *= .88
      shade.z *= 1.055
      const u = random(), v = random()
      for (let k = 0; k < 3; k++) {
        if (k === 2) {
          shade.x *= 1.62
          shade.y *= 1.31
          shade.z *= 1.16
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
