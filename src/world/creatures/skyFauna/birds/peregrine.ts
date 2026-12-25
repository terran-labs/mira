import { color, mix, smooth } from '../../worldFauna/sculpt'
import { bird } from './bird'
import { covertRows } from './plumage'

const navy = color(0x172134), slate = color(0x607a94)
const throat = color(0xffefcf), smoke = color(0x4a4650)
const bars = (v: number) => smooth(Math.cos(v), -.35, .66)

export const peregrine = bird({
  name: 'Peregrine', span: 1.05, length: .42,
  bill: .044, tip: .099, billDepth: .75, eye: [.03,.012,.051], hook: .007, iris: 0xd19d3e,
  cere: 0xe8ad38, gape: 0xb58b37, leg: 0xf5b63c, throat: .012,
  cant: .048, sweep: 1.17, wristLag: .16, wristLead: 1.92,
  breast: (p, top, side) => {
    const bar = bars(p.x * 58 + side * side * 3) * (1 - smooth(p.x, .045, .13))
    const breast = mix(throat, smoke, bar * .76)
    return mix(breast, mix(navy, slate, .73 - .26 * bar), smooth(top, -.1, .21))
  },
  nape: (_, top) => mix(throat, navy, smooth(top, -.32, .14)),
  face: (p, top) => {
    // The moustache curves back into the cream cheek below the eye.
    const stripe = 1 - smooth(Math.abs(p.x - .027 - p.y*.3),.016,.034)
    return mix(throat, navy, Math.max(stripe,smooth(top,-.17,.08),1-smooth(p.x,-.052,-.025)))
  },
  tail: (p, top) => mix(mix(throat, slate, top + .72), navy, .77 * bars(p.x * 69)),
  fan: .142, wedge: .034, neck: 0,
  outline: [[.125,-.16], [.227,-.211], [.363,.061], [-.215,-.232]],
  split: 1, tips: [],
  wing: (z, chord, top) => {
    const check = bars(z * 29 + chord * 15)
    const under = mix(throat, smoke, .73 * check + .56 * smooth(z, .78, .98))
    const back = mix(slate, navy, .18 + .57*chord - .76*covertRows(z,chord))
    return mix(under, back, smooth(top,-.29,.12))
  },
  vane: (z, top, u) => {
    const edge = mix(mix(throat, smoke, .74*bars(u*22)), navy,
      Math.max(smooth(top,-.54,.4),smooth(z,.67,.95),smooth(u,.66,.93)))
    return mix(slate,edge,smooth(z,.13,.39))
  },
})
