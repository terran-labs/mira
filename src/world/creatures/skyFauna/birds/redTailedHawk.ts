import { color, mix, smooth } from '../../worldFauna/sculpt'
import { bird } from './bird'
import { covertRows } from './plumage'

const dark = color(0x402725), cinnamon = color(0x996044), buff = color(0xf4dfb9)
const rust = color(0xc55731), quill = color(0x33262a), peach = color(0xf4bd8b)

export const redTailedHawk = bird({
  name: 'Red-tailed hawk', length: .52, span: 1.25,
  bill: .046, tip: .103, billDepth: .78, eye: [.034,.014,.049], hook: .008, iris: 0x946335,
  cere: 0xd89e33, gape: 0xb38741, leg: 0xeaaa3b, throat: .021,
  cant: .065, sweep: .78, wristLag: .23, wristLead: 1.73,
  breast: (p, top, side) => {
    // A broken band of short brown streaks below the cream chest.
    const band = 1 - smooth(Math.abs(p.x + .026),.022,.086)
    const streak = .52 + .46 * Math.cos(Math.abs(side)*28 + p.x*31)
    return mix(mix(buff,dark,band*streak),cinnamon,smooth(top,-.18,.23))
  },
  nape: (_, top) => mix(buff, cinnamon, smooth(top, -.64, .45)),
  face: (_, top, side) => mix(buff, mix(cinnamon, dark, .4 + .43 * Math.abs(side)), smooth(top, -.9, -.42)),
  fan: .265, wedge: .086, neck: 0,
  tail: (p, top) => {
    const band = 1 - smooth(Math.abs(p.x + .324 - .25*Math.abs(p.z)),.008,.026)
    return mix(mix(peach,rust,.73 + .26*top),dark,band*.72)
  },
  outline: [[.144,-.193], [.17,-.304], [.254,-.277], [.14,-.189]],
  split: .806,
  tips: [[.162,.904,.034], [.083,.971,.042], [-.015,1,.046],
    [-.121,.965,.035], [-.211,.887,.023]],
  wing: (z, chord, top) => {
    const patagium = (1 - smooth(chord, .135, .26)) * (1 - smooth(z, .38, .53))
    const barring = .18 * (1 + Math.cos(31*z + 19*chord))
    const under = mix(buff, quill, Math.max(patagium, smooth(chord,.81,.98), barring))
    const back = mix(cinnamon,dark,.54 - .75*covertRows(z,chord) + .09*Math.cos(z*37))
    return mix(under, back, smooth(top,-.32,.1))
  },
  vane: (z, top, u) => {
    const band = .19 + .16 * Math.cos(u * 13)
    const edge = mix(mix(buff,cinnamon,smooth(top,-.1,.54)),quill,
      Math.max(band,smooth(z,.72,.9),smooth(u,.71,.95)))
    return mix(cinnamon,edge,smooth(z,.18,.46))
  },
})
