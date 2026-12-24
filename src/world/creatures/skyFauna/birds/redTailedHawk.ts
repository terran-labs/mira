import { color, mix, smooth } from '../../worldFauna/sculpt'
import { bird } from './bird'

const dark = color(0x402725), cinnamon = color(0x996044), buff = color(0xf4dfb9)
const rust = color(0xc04e2a), quill = color(0x33262a)

export const redTailedHawk = bird({
  name: 'Red-tailed hawk', length: .52, span: 1.25,
  bill: .1, hook: .027, iris: 0x8e4c2a, cere: 0xf6ba38, leg: 0xeaa637, throat: .021,
  breast: (p, top, side) => {
    const band = 1 - smooth(Math.abs(p.x + .008), .021, .078)
    const streak = .7 + .29 * Math.cos(side * 17 + 28 * p.x)
    return mix(mix(buff, dark, band * streak), cinnamon, smooth(top, -.19, .17))
  },
  nape: (_, top) => mix(buff, cinnamon, smooth(top, -.64, .45)),
  face: (_, top, side) => mix(buff, mix(cinnamon, dark, .4 + .43 * Math.abs(side)), smooth(top, -.9, -.42)),
  fan: .251, wedge: .009,
  tail: (p, top) => {
    const band = 1 - smooth(Math.abs(p.x + .344), .012, .04)
    return mix(mix(color(0xf5b879), rust, top + .81), dark, band * .9)
  },
  outline: [[.178, -.197], [.167, -.235], [.192, -.212], [.161, -.18]],
  fingers: true,
  tips: [[.158, .916, .04], [.098, .973, .049], [.025, 1, .053],
    [-.06, .982, .048], [-.139, .94, .041], [-.19, .878, .032]],
  wing: (z, chord, top) => {
    const patagium = (1 - smooth(chord, .08, .27)) * (1 - smooth(z, .41, .59))
    const under = mix(buff, quill, Math.max(patagium, smooth(chord, .81, .98)))
    const back = mix(cinnamon, dark, .45 + .33 * Math.cos(z * 37 + 3 * chord))
    return mix(under, back, smooth(top, -.16, .25))
  },
  vane: (z, top, u) => {
    const band = .21 + .17 * Math.cos(u * 21)
    return mix(mix(buff, cinnamon, smooth(top, -.1, .54)), quill,
      Math.max(band, smooth(z, .72, .9), smooth(u, .71, .95)))
  },
})
