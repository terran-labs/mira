import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { bird } from './bird'

const coal = color(0x11101b), ink = color(0x191e2c)
const indigo = color(0x353465), blue = color(0x305069)
const mantle: Paint = (p, top, flank) => {
  const band = .5 + .5 * Math.cos(35 * p.x + 5 * flank * flank)
  return mix(mix(coal, ink, top + .85), mix(indigo, blue, band), smooth(top, -.28, .98) * .69)
}

export const raven = bird({
  name: 'Raven', length: .62, span: 1.2,
  bill: .112, hook: .006, iris: 0x554039, cere: 0x242436, leg: 0x2a2734, throat: .048,
  breast: mantle, nape: mantle, face: mantle,
  tail: (p, top) => mix(coal, indigo, .19 + .4 * top - Math.abs(p.z)),
  fan: .191, wedge: .12,
  outline: [[.148, -.141], [.117, -.185], [.173, -.167], [.132, -.148]],
  fingers: true,
  tips: [[.161, .906, .026], [.11, .975, .035], [.043, 1, .041],
    [-.027, .978, .036], [-.102, .934, .031], [-.17, .86, .027]],
  wing: (z, chord, top) => {
    const glint = .5 + .5 * Math.cos(z * 13 + chord * 6)
    return mix(mix(coal, ink, top + 1), mix(blue, indigo, glint), .52 * smooth(top, -.3, .88))
  },
  vane: (z, top, u) => mix(coal, mix(indigo, blue, Math.sin(z * 15) * .5 + .5),
    .14 + .43 * smooth(top, -.2, .85) * (1 - .77 * u)),
})
