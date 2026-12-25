import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { bird } from './bird'
import { covertRows } from './plumage'

// Keep the underside black. Cool colour follows the curve of the back.
const coal = color(0x121318), ink = color(0x282b32)
const blue = color(0x2e4261), green = color(0x255048)
const mantle: Paint = (p, top, flank) => {
  const band = .5 + .5 * Math.cos(35 * p.x + 5 * flank * flank)
  return mix(mix(coal, ink, .86 - .34 * band), mix(green, blue, band), smooth(top, -.28, .98) * .42)
}

export const raven = bird({
  name: 'Raven', length: .62, span: 1.2,
  bill: .107, tip: .142, billDepth: 1.24, eye: [.022,.014,.054], hook: .001,
  iris: 0x624e41, cere: 0x222532, leg: 0x383747, throat: .062, beard: true,
  cant: .21, sweep: .91, wristLag: .38, wristLead: 1.78,
  breast: mantle, nape: mantle, face: mantle,
  tail: (p, top) => mix(coal, ink, .63 + .22 * Math.cos(47 * p.z) - .13 * top),
  fan: .176, wedge: .157, neck: .041,
  outline: [[.109,-.157], [.156,-.208], [.217,-.145], [.088,-.123]],
  split: .776,
  tips: [[.099,.943,.019], [.037,.992,.027], [-.035,1,.034],
    [-.103,.966,.022], [-.163,.892,.014]],
  wing: (z, chord, top) => {
    const glint = .5 + .5 * Math.cos(z * 13 + chord * 6)
    const rows = covertRows(z,chord)
    const sheen = (.34 + .54*rows) * smooth(top,-.22,.71) * (1 - smooth(z,.62,.94))
    return mix(mix(coal,ink,.58 + .83*rows), mix(blue,green,glint), sheen)
  },
  vane: (z, top, u) => mix(coal, mix(green, blue, Math.sin(z * 15) * .5 + .5),
    .12 + .09 * Math.cos(u * 13) + .21 * smooth(top, -.2, .85) * (1 - .77 * u)),
})
