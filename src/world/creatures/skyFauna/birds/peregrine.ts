import { color, mix, smooth } from '../../worldFauna/sculpt'
import { bird } from './bird'

const navy = color(0x192237), slate = color(0x586d85)
const throat = color(0xffefcf), smoke = color(0x4a4650)
const bars = (v: number) => smooth(Math.cos(v), -.35, .66)

export const peregrine = bird({
  name: 'Peregrine', span: 1.05, length: .42,
  bill: .098, hook: .026, iris: 0xe9af3d, cere: 0xffc739, leg: 0xfeb830, throat: .012,
  breast: (p, top, side) => {
    const bar = bars(p.x * 118 + side * side * 4) * (1 - smooth(p.x, .055, .14))
    const breast = mix(throat, smoke, bar * .76)
    return mix(breast, mix(navy, slate, .73 - .26 * bar), smooth(top, -.1, .21))
  },
  nape: (_, top) => mix(throat, navy, smooth(top, -.32, .14)),
  face: (p, top) => {
    const stripe = 1 - smooth(Math.abs(p.x - .028 + p.y * .22), .012, .025)
    return mix(throat, navy, Math.max(stripe, smooth(top, -.19, .1), 1 - smooth(p.x, -.055, -.038)))
  },
  tail: (p, top) => mix(mix(throat, slate, top + .72), navy, .77 * bars(p.x * 69)),
  fan: .151, wedge: .019,
  outline: [[.158, -.119], [.175, -.133], [.214, -.087], [.078, -.109]],
  fingers: false,
  tips: [[-.114, 1, .006], [-.143, .975, .009], [-.159, .93, .006],
    [-.169, .888, .007], [-.17, .847, .006], [-.161, .803, .004]],
  wing: (z, chord, top) => {
    const check = bars(z * 50 + chord * 8)
    const under = mix(throat, smoke, .6 * check)
    return mix(under, mix(slate, navy, chord * .69 + .23 * check), smooth(top, -.29, .12))
  },
  vane: (z, top, u) => mix(mix(throat, smoke, .74 * bars(u * 22)), navy,
    Math.max(smooth(top, -.54, .4), smooth(z, .67, .95), smooth(u, .66, .93))),
})
