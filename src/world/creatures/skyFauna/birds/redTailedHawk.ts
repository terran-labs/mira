import { color, mix, smooth } from '../../worldFauna/sculpt'
import { raptor } from './raptor'

const dark = color(0x402725), cinnamon = color(0x996044), buff = color(0xf4dfb9)
const rust = color(0xc04e2a), quill = color(0x33262a)

export const redTailedHawk = raptor({
  name: 'Red-tailed hawk', length: .52, span: 1.25,
  tip: .126, eye: [.025, .016, .052], billDepth: .95,
  bill: .072, hook: .027, iris: 0x8e4c2a, cere: 0xf6ba38, leg: 0xeaa637, throat: .021,
  breast: (p, top, side) => {
    // The streaks stop above the pale feather trousers.
    const band = (1 - smooth(Math.abs(p.x - .042), .026, .082)) * smooth(p.y, -.139, -.094)
    const streak = .74 + .26 * Math.cos(side * 14 + 12 * p.x)
    const back = smooth(top, -.08, .19) * smooth(p.y, -.104, -.072)
    return mix(mix(buff, dark, band * streak), cinnamon, back)
  },
  nape: (_, top) => mix(buff, cinnamon, smooth(top, -.64, .45)),
  face: (_, top, side) => mix(buff, mix(cinnamon, dark, .4 + .43 * Math.abs(side)), smooth(top, -.9, -.42)),
  fan: .24, wedge: .069, neck: 0, wristLead: 1.78, wristLag: .31,
  tail: (p, top) => {
    // The subterminal band curves with the ends of the rust feathers.
    const band = 1 - smooth(Math.abs(p.x + .377 - .25 * Math.abs(p.z)), .012, .036)
    return mix(mix(color(0xf5b879), rust, top + .81), dark, band * .9)
  },
  outline: [[.154, -.155], [.122, -.337], [.25, -.205], [.109, -.187]],
  split: .812,
  tips: [[.156, .905, .034], [.084, .974, .042], [-.012, 1, .046],
    [-.112, .973, .038], [-.197, .894, .027]],
  wing: (z, chord, top) => {
    const patagium = (1 - smooth(chord, .135, .26)) * (1 - smooth(z, .38, .53))
    const under = mix(buff, quill, Math.max(patagium, smooth(chord, .81, .98)))
    const back = mix(cinnamon, dark, .45 + .33 * Math.cos(z * 37 + 3 * chord))
    return mix(under, back, smooth(top, -.16, .25))
  },
  vane: (z, top, u) => {
    const band = .19 + .16 * Math.cos(u * 13)
    return mix(mix(buff, cinnamon, smooth(top, -.1, .54)), quill,
      Math.max(band, smooth(z, .72, .9), smooth(u, .71, .95)))
  },
})
