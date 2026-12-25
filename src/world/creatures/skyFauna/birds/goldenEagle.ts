import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { bird } from './bird'

const umber = color(0x382521), mantle = color(0x654336), sun = color(0xc48d50)
const shaft = color(0x231e24), ash = color(0xb69d80)
const hackles: Paint = (p, top, side) => {
  const streaks = Math.cos(7 * side + 54 * p.x) ** 2
  return mix(umber, sun, smooth(top, -.62, .85) * (.44 + .36 * streaks))
}
const back: Paint = (p, top, side) => mix(umber, mantle, .5 + .31 * top + .16 * Math.sin(side * 9 + p.x * 28))

export const goldenEagle = bird({
  name: 'Golden eagle', length: .85, span: 2.1,
  bill: .058, tip: .111, eye: [.035,.014,.048], hook: .013, iris: 0x96622f, cere: 0xd9a739, leg: 0xeab43c,
  boots: true, hackles: true, gape: 0xba893f, throat: .022,
  breast: back,
  // The gold comes up out of the brown of the back: laid on whole, it was a collar with an edge.
  nape: (p, top, side, t) => mix(back(p, top, side, t), hackles(p, top, side, t), smooth(t, .05, .6)),
  face: (p, top, side, t) => mix(hackles(p, top, side, t), umber, smooth(p.x, -.043, .055)),
  tail: (p, top) => mix(shaft, ash, smooth(p.x, -.36, -.28) * (.28 + .2 * Math.cos(57 * p.x)) + .07 * top),
  fan: .215, wedge: .048, train: .425, neck: 0,
  outline: [[.15, -.135], [.132, -.214], [.207, -.145], [.127, -.171]],
  split: .785,
  tips: [[.215, .913, .089], [.146, .974, .103], [.064, 1, .106],
    [-.022, .992, .095], [-.109, .964, .076], [-.19, .908, .055]],
  wing: (z, chord, top) => {
    // The three rows bow around the shafts. Let the colour of each
    // overlapping edge dissolve into the plain shoulder.
    const rows = smooth(z,.045,.21) * (1 - smooth(z,.51,.76))
    const curl = .033*Math.cos(65*z + 7*chord)
    const edge = .5 - .5*Math.cos(6*Math.PI*(chord + curl))
    const shoulder = mix(umber, mantle, .62 + rows * (1.12*edge - .56))
    const coverts = mix(shoulder, sun, smooth(top,0,1) * (.17*(1-z) + rows*(.28*edge-.13)))
    // The inner feather roots disappear into brown scapulars. Keep the
    // dark border out on the hand where the primaries part.
    const upper = mix(coverts, shaft, smooth(chord,.62,.98) * smooth(z,.23,.48) + smooth(z,.56,.94))
    const base = smooth(chord, .23, .48) * smooth(z,.11,.36) * (1 - smooth(z, .57, .86))
    const bars = .6 + .31 * Math.cos(36 * chord + 6 * z)
    return mix(upper, mix(mantle, ash, base * bars), smooth(-top, .02, .48))
  },
  vane: (z, top, u) => {
    const outer = mix(shaft, ash, (.23 + .37 * smooth(-top, .04, .76) + .19 * Math.cos(14 * u)) *
      (1 - smooth(u, .55, .96)) * (1 - .37 * z))
    return mix(mantle, outer, smooth(z,.23,.45))
  },
})
