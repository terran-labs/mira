import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { bird } from './bird'

// Black first. The violet and blue are a sheen on it: any stronger, and under a blue sky the whole bird turns navy.
const coal = color(0x121318), ink = color(0x282b32)
const indigo = color(0x2b2a40), blue = color(0x25343f)
const mantle: Paint = (p, top, flank) => {
  const band = .5 + .5 * Math.cos(35 * p.x + 5 * flank * flank)
  return mix(mix(coal, ink, .86 - .34 * band), mix(indigo, blue, band), smooth(top, -.28, .98) * .5)
}

export const raven = bird({
  name: 'Raven', length: .62, span: 1.2,
  bill: .128, hook: .003, iris: 0x554039, cere: 0x242436, leg: 0x363646, throat: .021,
  breast: mantle, nape: mantle, face: mantle,
  tail: (p, top) => mix(coal, ink, .63 + .22 * Math.cos(47 * p.z) - .13 * top),
  fan: .154, wedge: .179, train: .45, neck: .041,
  outline: [[.13, -.108], [.094, -.159], [.165, -.102], [.058, -.142]],
  split: .85,
  tips: [[.082, .932, .011], [.036, .984, .026], [-.03, 1, .034],
    [-.096, .978, .021], [-.16, .918, .014]],
  wing: (z, chord, top) => {
    const glint = .5 + .5 * Math.cos(z * 13 + chord * 6)
    const rows = .59 + .36 * Math.cos(20 * chord - z * 5)
    return mix(mix(coal, ink, rows), mix(blue, indigo, glint), .5 * smooth(top, -.3, .88))
  },
  vane: (z, top, u) => mix(coal, mix(indigo, blue, Math.sin(z * 15) * .5 + .5),
    .3 + .21 * Math.cos(u * 13) + .31 * smooth(top, -.2, .85) * (1 - .77 * u)),
})
