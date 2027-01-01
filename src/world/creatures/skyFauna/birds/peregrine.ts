import { color, mix, smooth } from '../../worldFauna/sculpt'
import { raptor } from './raptor'

const navy = color(0x192237), slate = color(0x586d85)
const throat = color(0xffefcf), smoke = color(0x4a4650)
const bars = (v: number) => smooth(Math.cos(v), -.35, .66)

export const peregrine = raptor({
  name: 'Peregrine', span: 1.05, length: .42,
  tip: .118, eye: [.023, .016, .052], billDepth: .86,
  bill: .064, hook: .026, iris: 0xe9af3d, cere: 0xffc739, leg: 0xfeb830, throat: .012,
  breast: (p, top, side) => {
    const bar = bars(p.x * 50 - .25 + side * side * 2.6) * (1 - smooth(p.x, .074, .145))
    const breast = mix(throat, smoke, bar * .86)
    const back = smooth(top, -.1, .21) * smooth(p.y, -.104, -.072)
    return mix(breast, mix(navy, slate, .73 - .26 * bar), back)
  },
  nape: (_, top) => mix(throat, navy, smooth(top, -.32, .14)),
  face: (p, top) => {
    // Leave a pale cheek behind the dark stroke dropping from the eye.
    const stripe = 1 - smooth(Math.abs(p.x - .021 - p.y * .19), .012, .028)
    return mix(throat, navy, Math.max(stripe, smooth(top, -.09, .16), 1 - smooth(p.x, -.055, -.038)))
  },
  tail: (p, top) => mix(mix(throat, slate, top + .72), navy, .77 * bars(p.x * 69)),
  fan: .143, wedge: .041, neck: 0, wristLead: 1.68, wristLag: .23, sweep: 1.12,
  // Bow the wrist forward before the long, unslotted hand sweeps back.
  outline: [[.148, -.109], [.14, -.238], [.438, -.067], [-.196, -.209]],
  split: 1, tips: [],
  wing: (z, chord, top) => {
    const check = bars(z * 29 + chord * 15)
    const under = mix(throat, smoke, .73 * check + .56 * smooth(z, .78, .98))
    return mix(under, mix(slate, navy, chord * .69 + .23 * check), smooth(top, -.29, .12))
  },
  vane: (z, top, u) => mix(mix(throat, smoke, .74 * bars(u * 22)), navy,
    Math.max(smooth(top, -.54, .4), smooth(z, .67, .95), smooth(u, .66, .93))),
})
