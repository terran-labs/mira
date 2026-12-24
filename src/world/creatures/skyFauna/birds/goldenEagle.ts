import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { bird } from './bird'

const umber = color(0x382521), mantle = color(0x654336), sun = color(0xdb994b)
const shaft = color(0x231e24), ash = color(0xb69d80)
const hackles: Paint = (p, top, side) => {
  const streaks = Math.cos(7 * side + 54 * p.x) ** 2
  return mix(umber, sun, smooth(top, -.62, .85) * (.57 + .41 * streaks))
}

export const goldenEagle = bird({
  name: 'Golden eagle', length: .85, span: 2.1,
  bill: .104, hook: .032, iris: 0xb4712b, cere: 0xefb635, leg: 0xeab43c, throat: .022,
  breast: (p, top, side) => mix(umber, mantle, .5 + .31 * top + .16 * Math.sin(side * 9 + p.x * 28)),
  nape: hackles,
  face: (p, top, side, t) => mix(hackles(p, top, side, t), umber, smooth(p.x, -.043, .055)),
  tail: (p, top) => mix(shaft, ash, smooth(p.x, -.36, -.28) * (.28 + .2 * Math.cos(57 * p.x)) + .07 * top),
  fan: .23, wedge: .005,
  outline: [[.173, -.178], [.143, -.222], [.179, -.201], [.166, -.172]],
  fingers: true,
  tips: [[.215, .913, .089], [.146, .974, .103], [.064, 1, .106],
    [-.022, .992, .095], [-.109, .964, .076], [-.19, .908, .055]],
  wing: (z, chord, top) => {
    const shoulder = mix(umber, mantle, .65 + .23 * Math.cos(chord * 18 - z * 4))
    const coverts = mix(shoulder, sun, .23 * smooth(top, 0, 1) * (1 - z))
    return mix(coverts, shaft, smooth(chord, .58, .98) + smooth(z, .56, .94))
  },
  vane: (z, top, u) => mix(shaft, ash, (.22 + .1 * Math.cos(23 * u) - .09 * top) *
    (1 - smooth(u, .64, .94)) * (1 - .63 * z)),
})
