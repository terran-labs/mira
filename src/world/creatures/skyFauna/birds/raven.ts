import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { raptor } from './raptor'

// Keep the blue and violet faint so the back stays black under a blue sky.
const coal = color(0x121318), ink = color(0x282b32)
const indigo = color(0x2b2a40), blue = color(0x25343f)
const mantle: Paint = (p, top, flank) => {
  const band = .5 + .5 * Math.cos(35 * p.x + 5 * flank * flank)
  return mix(mix(coal, ink, .86 - .34 * band), mix(indigo, blue, band), smooth(top, -.28, .98) * .5)
}

export const raven = raptor({
  name: 'Raven', length: .62, span: 1.2,
  tip: .161, eye: [.021, .017, .052], billDepth: 1.18, cant: .13,
  bill: .128, hook: .003, iris: 0x554039, cere: 0x242436, leg: 0x363646, throat: .028,
  breast: (p, top, side, t) => {
    // Short wings put the roots close to the spine. Taper the back
    // behind the elbow and carry the breast forward under the wrist.
    const shoulder = smooth(p.x, .005, .071) * (1 - smooth(p.x, .071, .125))
    const back = smooth(p.y, 0, .026) * (1 - smooth(p.x, -.058, .005))
    const flank = smooth(p.y, -.09, -.045) * (1 - smooth(p.y, -.01, .025))
    p.z *= 1 - .13 * back + .035 * flank
    p.x += .015 * shoulder * smooth(p.y, -.09, 0)
    p.y -= .012 * shoulder
    // Draw the lower throat into pointed tufts on the neck skin itself.
    const bib = smooth(p.x, .15, .21) * (1 - smooth(p.x, .21, .26)) * smooth(-top, .28, .87)
    const tuft = bib * (.55 + .45 * Math.cos(side * 12))
    p.y -= .021 * tuft
    return mantle(p, top, side, t).multiplyScalar(1 - .29 * tuft)
  },
  nape: mantle, face: mantle,
  tail: (p, top) => mix(coal, ink, .63 + .22 * Math.cos(47 * p.z) - .13 * top),
  fan: .154, wedge: .179, neck: .041, wristLead: 1.63, wristLag: .34,
  outline: [[.13, -.144], [.066, -.247], [.217, -.127], [.058, -.142]],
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
