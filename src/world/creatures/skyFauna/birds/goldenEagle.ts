import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { raptor } from './raptor'

const umber = color(0x382521), mantle = color(0x654336), sun = color(0xc48d50)
const shaft = color(0x231e24), ash = color(0xb69d80)
const hackles: Paint = (p, top, side) => {
  const streaks = Math.cos(7 * side + 54 * p.x) ** 2
  return mix(umber, sun, smooth(top, -.62, .85) * (.44 + .36 * streaks))
}
const back: Paint = (p, top, side) => mix(umber, mantle, .5 + .31 * top + .16 * Math.sin(side * 9 + p.x * 28))

export const goldenEagle = raptor({
  name: 'Golden eagle', length: .85, span: 2.1,
  boots: true, hackles: true, tip: .131, gape: 0xbc8730, eye: [.026, .016, .054],
  bill: .077, hook: .032, iris: 0xb4712b, cere: 0xefb635, leg: 0xeab43c, throat: .022,
  breast: back,
  // The gold comes up out of the brown of the back: laid on whole, it was a collar with an edge.
  nape: (p, top, side, t) => mix(back(p, top, side, t), hackles(p, top, side, t), smooth(t, .05, .6)),
  face: (p, top, side, t) => mix(hackles(p, top, side, t), umber, smooth(p.x, -.043, .055)),
  tail: (p, top) => mix(shaft, ash, smooth(p.x, -.36, -.28) * (.28 + .2 * Math.cos(57 * p.x)) + .07 * top),
  fan: .215, wedge: .048, neck: 0, wristLead: 1.81,
  outline: [[.15, -.135], [.08, -.345], [.286, -.127], [.127, -.171]],
  split: .785,
  tips: [[.215, .913, .089], [.146, .974, .103], [.064, 1, .106],
    [-.022, .992, .095], [-.109, .964, .076], [-.19, .908, .055]],
  wing: (z, chord, top) => {
    const shoulder = mix(umber, mantle, .65 + .23 * Math.cos(chord * 18 - z * 4))
    const coverts = mix(shoulder, sun, .23 * smooth(top, 0, 1) * (1 - z))
    const upper = mix(coverts, shaft, smooth(chord, .58, .98) + smooth(z, .56, .94))
    const base = smooth(chord, .23, .48) * (1 - smooth(z, .57, .86))
    const bars = .6 + .31 * Math.cos(36 * chord + 6 * z)
    return mix(upper, mix(mantle, ash, base * bars), smooth(-top, .02, .48))
  },
  vane: (z, top, u) => mix(shaft, ash, (.23 + .37 * smooth(-top, .04, .76) + .19 * Math.cos(14 * u)) *
    (1 - smooth(u, .55, .96)) * (1 - .37 * z)),
})
