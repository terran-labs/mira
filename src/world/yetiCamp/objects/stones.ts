import * as THREE from 'three/webgpu'
import { type Camp, cos, PI, sin, V } from './surface'

/** Equinox sunset in the hearth's horizontal frame. */
export type Sunset = { x: number; z: number }

const halfSpan = .67

/** Each stone fits in a 60 cm radius. Check both feet against the clear ground
 * between pieces of furniture. The walkers turn in front of the sign at z = 4.9. */
function sunsetSight(sunset?: Sunset) {
  if (!sunset) return
  const length = Math.hypot(sunset.x, sunset.z)
  if (!Number.isFinite(length) || !length) return
  const dx = sunset.x / length, dz = sunset.z / length
  const x = 8.2 * dx, z = 8.2 * dz
  const clear = (side: number) => {
    const sx = x + side * halfSpan * dz, sz = z - side * halfSpan * dx
    return (sx > 3.6 && sz < -4.5) // between shelter and sleds
      || (sx > 7 && sz > 1.7 && sz < 4.3) // outside the visitor sign
      || (sx < -4.7 && sz > 2.8 && sz < 4.3) // beyond the drying rack
  }
  // If the hearth has no clear view through the gap, sight along the grooves
  // from the original bay. A circle of radius 1.27 m fits here at every bearing.
  return clear(-1) && clear(1) ? { x, z, dx, dz } : { x: 4.35, z: -6.56, dx, dz }
}

export function sightStones(c: Camp, sunset?: Sunset) {
  const sight = sunsetSight(sunset)
  const slate = new THREE.Color(0x57565b), worn = new THREE.Color(0xb5afa1)
  const ochre = new THREE.Color(0xe6a25a)
  for (const side of [-1, 1]) {
    const x = sight ? sight.x + side * halfSpan * sight.dz : 4.35 + side * .55
    const z = sight ? sight.z - side * halfSpan * sight.dx : -6.56 + side * .36
    const base = sight ? c.ground(x, z) : 0
    const phase = c.phase + side
    const cleft = (u: number, v: number) => Math.exp(-((v - .58 + .083 * sin(2 * PI * u + phase)) ** 2) * 380)
    // Even rings put opposing vertices exactly on the sight line at every
    // distance. A shallow cut exposes warm mineral at its sunset end only.
    const crown = (v: number) => sight ? THREE.MathUtils.smoothstep(v, .6, .9) : 0
    const groove = (u: number, v: number) => u === 0 || u === .5 ? crown(v) : 0
    c.frame.panel(c.steps(6, sight ? 8 : 9, 12, 18), c.steps(4, 6, 9, 14), (u, v) => {
      // Leave a broad, smooth rim so the cap spans the cut without folding.
      const a = 2 * PI * u, b = -.82 + v * (sight ? 2 : 2.34)
      const grain = .086 * sin(3 * a + 4 * v + phase) + .054 * cos(7 * a - 9 * v)
      const r = cos(b) * ((sight ? .46 : .48) - .105 * v + grain * (1 - crown(v)) - .047 * cleft(u, v))
      const h = .43 + (.98 - .16 * side) * sin(b) + .075 * sin(2 * a + phase) * cos(b)
      if (!sight) return c.foot(x + r * cos(a) + .12 * side * v, z + .76 * r * sin(a), h)
      const along = .76 * r * cos(a), across = r * sin(a)
      return new V(x + along * sight.dx + across * sight.dz, base + h - .105 * groove(u, v),
        z + along * sight.dz - across * sight.dx)
    }, (u, v) => {
      const stone = slate.clone().lerp(worn, .16 + .43 * v + .09 * sin(12 * PI * u + phase + v))
        .multiplyScalar((.68 + .4 * v) * (1 - .35 * cleft(u, v)))
      return u === 0 ? stone.lerp(ochre, groove(u, v)) : stone.multiplyScalar(1 - .53 * groove(u, v))
    }, true)
  }
}
