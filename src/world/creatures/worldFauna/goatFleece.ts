/**
 * A goat grows a short dense undercoat and long guard hairs. Use the existing hair map for
 * the dense layer. Scatter the long ends over the actual skin by area, including the chin
 * and the insides of the knees. They share the skin's normals and draw, even at mid range.
 */
import * as THREE from 'three/webgpu'
import { smooth, type Coat } from './sculpt'
import { groom } from './groom'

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
  const chin = patch === 'chin'
  const lie = new THREE.Vector3()
  const straw = new THREE.Vector3().fromArray(new THREE.Color(0xe0cea2).toArray())
  return groom(ctx, {
    hairs: hairs[patch], length, root: 1, tip: 1.28,
    // Disturb the rows of the undercoat at two scales so the fibres follow little locks.
    under(p, uv, n, shade, level) {
      const { x, y, z } = p
      const curl = Math.sin(19 * y + 12 * z + Math.sin(21 * x))
      const wave = Math.sin(53 * (x - .36 * y) + 31 * Math.abs(z) + 1.9 * curl)
      const tuft = Math.sin(122 * x - 46 * y + 57 * Math.abs(z) + 2.4 * wave)
      const relief = .64 * wave + .36 * tuft
      const bridge = trunk && !kid ? smooth(x, .604, .715) : 0
      if (trunk) {
        const across = x - y * (.47 - .28 * smooth(x, .3, .56)) + .016 * curl + .004 * tuft
        const along = 1.03 * (-y - .38 * x + Math.abs(z)) - .47 * Math.max(0, y - .52) * smooth(x, .24, .5) + .019 * wave
        const row = 3.21 * across + 1.55 * Math.max(0, x - .245) * smooth(y, .46, .73)
        // Short crimped wool on the kid. Break the long grooves in the undercoat too.
        // Across the bridge the map's rows run down the nose, with fewer
        // dark roots in the short hair than in the locks around the neck.
        uv.set(kid ? 2.1 * along : along, kid ? row + .049 * tuft : row + bridge * (1.94 + 3.2 * z - row))
      } else {
        uv.set(uv.x * .4, uv.y + .04 * curl + .013 * tuft)
      }
      // Leave the distant contour alone. Light ridges and warmer roots read through the mipmaps.
      const crest = trunk ? smooth(y, .89, 1.07) : 0
      const ripple = length * relief * (1 - .76 * crest) * (level === 0 ? .092 : level === 1 ? .052 : 0) * (trunk ? 1 - smooth(x, .49, .6) : 1)
      p.addScaledVector(n, ripple)
      const tint = 1 + (level === 0 ? .19 : .098) * relief * (kid ? .71 : 1 - .78 * bridge)
      shade.multiplyScalar(tint)
    },
    thick(a, n, level) {
      if (chin && (a.y >= -.168 || a.x >= .16)) return 0
      if (!trunk) return 1
      if (a.x >= .585 || a.y <= .24) return 0
      const phone = ctx.mobile && level === 0
      const edge = Math.abs(n.y)
      let density = .34 + edge + .48 * smooth(a.x, .29, .52)
      if (phone) {
        // Save the broad flank for the undercoat. Spend the silhouette on
        // the crest, breast, back of the thighs and locks above the hock.
        const ridge = smooth(edge, .24, .83)
        const fringe = smooth(Math.abs(n.x), .36, .82)
        const knee = smooth(a.y, .24, .31) * (1 - smooth(a.y, .36, .51))
        density *= .07 + 1.21 * ridge + 1.08 * fringe + 1.49 * knee
      }
      return density + (phone ? 2.65 : 1.62) * skirt(a)
    },
    lie(p, n, random, along, hair) {
      const phone = ctx.mobile && hair.level === 0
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
        hair.shade.lerp(straw, .47 * fold)
      }
      hair.flare = .39 * crown + (kid ? .24 : 0)
      hair.lift = 1 - .52 * flyaway + (phone ? .34 * crown : 0)
      if (phone && chin) hair.tip = 1.12
      return length * (1 + .21 * mane + .28 * fold) * (1 - .45 * flyaway) * (phone && chin ? .59 : 1) * (.48 + .69 * random()) * (1 - .42 * crown)
    },
  })
}
