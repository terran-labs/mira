import { Metalwork, tau, type Detail, type Ground, type Point } from './metalwork'

export const PAD_X = 22
export const PAD_Z = 4
export const PAD_Y = .325
export const PAD_DECK = 5.5
export const PAD_EDGE = 9.25
export const PAD_BURY = .025

/** A low, bevelled edge. Keep the markings in the tower batch when the hopper leaves. */
export function landingPad(m: Metalwork, detail: Detail, ground: Ground, side: number, cz = PAD_Z) {
  const cx = side * PAD_X
  const n = detail === 'near' ? 64 : detail === 'middle' ? 32 : 16
  m.turn('iron', [[PAD_DECK, PAD_Y], [0, PAD_Y]], n, 0, tau, cx, cz)
  // Feather the ramp into the actual soil. The inner disk stays level under all four feet.
  function rim(i: number, r: number): Point {
    const a = i * tau / n
    const x = cx + r * Math.sin(a), z = cz + r * Math.cos(a)
    return [x, r === PAD_DECK ? PAD_Y : ground(x, z) - PAD_BURY, z]
  }
  for (let i = 0; i < n; i++) {
    m.face('stone', rim(i, PAD_EDGE), rim(i + 1, PAD_EDGE), rim(i + 1, PAD_DECK), rim(i, PAD_DECK))
  }
  if (detail === 'far') return
  for (let i = 0; i < 8; i++) {
    const a = i * tau / 8
    m.turn('enamel', [[5.12, PAD_Y + .015], [4.89, PAD_Y + .015]], n / 8, a + .05, tau / 8 - .1, cx, cz)
    m.box('ice', [cx + 5 * Math.sin(a), PAD_Y, cz + 5 * Math.cos(a)], [.23, .07, .17], a)
  }
}

/** The pad by the town follows its light paving and inset guidance strip.
 * Same disk and slope as the port, including the buried outer edge. */
export function townLandingPad() {
  const m = new Metalwork()
  const angle = tau / 16
  m.turn('paving', [[2.35, PAD_Y], [0, PAD_Y]], 32)
  m.turn('joint', [[2.4, PAD_Y], [2.35, PAD_Y]], 32)
  for (let i = 0; i < 16; i++) {
    const a = angle * i, gap = .012
    m.turn('paving', [[PAD_DECK, PAD_Y], [2.4, PAD_Y]], 2, a, angle - gap)
    m.turn('joint', [[PAD_DECK, PAD_Y], [2.4, PAD_Y]], 1, a + angle - gap, gap)
    m.turn('paving', [[PAD_EDGE, -PAD_BURY], [PAD_DECK, PAD_Y]], 2, a, angle - gap)
    m.turn('joint', [[PAD_EDGE, -PAD_BURY], [PAD_DECK, PAD_Y]], 1, a + angle - gap, gap)
    m.turn('edgeLight', [[5.24, PAD_Y + .012], [5.08, PAD_Y + .012]], 2, a + .02, angle - .052)
  }
  return m.mesh('Town landing pad')
}

/** Four fixed struts brace the belly. Five pairs of passenger windows
 * sit above the service belt, with a continuous pilot visor above them. */
export function buildShuttle(detail: Detail) {
  const m = new Metalwork()
  const near = detail === 'near', far = detail === 'far'
  const n = near ? 60 : far ? 16 : 30
  m.turn('tile', [[0, 1.15], [1.68, 1.15], [2.32, 2], [2.53, 2.6]], n)
  m.turn('steel', [[2.53, 2.6], [2.6, 2.97], [2.6, 4.94], [2.52, 5.55]], n)
  m.turn('window', [[2.52, 5.55], [2.31, 6.18], [2.02, 6.59]], n)
  m.turn('enamel', [[2.02, 6.59], [1.68, 6.97], [1.09, 7.32], [.57, 7.45], [0, 7.48]], n)
  m.turn('copper', [[2.61, 3.01], [2.61, 3.28]], n)
  for (let i = 0; i < 10; i++) {
    const a = i * tau / 10
    const w = i % 2 ? .162 : .192
    m.turn('window', [[2.636, 3.9], [2.636, 4.83]], far ? 2 : 5, a - w, 2 * w)
    if (!far) {
      m.turn('warm', [[2.65, 4.68], [2.65, 4.75]], 5, a - w + .025, 2 * w - .05)
      m.turn('iron', [[2.54, 5.55], [2.34, 6.18], [2.05, 6.59]], 1, a + .294, .04)
    }
  }
  for (let i = 0; i < 4; i++) {
    const a = (i + .5) * tau / 4
    const point = (r: number, y: number): Point => [Math.sin(a) * r, y, Math.cos(a) * r]
    m.beam('iron', point(2.34, 2.96), point(3.94, .23), .38)
    m.box('iron', point(3.94, .15), [1.06, .3, 1.25], a)
    if (far) continue
    m.beam('enamel', point(2.36, 2.94), point(3.12, 1.7), .58)
    m.beam('satin', point(1.6, 1.34), point(3.94, .28), .21)
    m.box('copper', point(3.94, .32), [.95, .13, .88], a)
    m.box('ice', point(2.7, 2.82), [.36, .1, .24], a)
    const [x, , z] = point(1.04, 0)
    m.turn('iron', [[.5, .79], [.3, 1.25]], near ? 16 : 8, 0, tau, x, z)
    m.turn('coal', [[0, 1.15], [.46, .79], [.5, .79]], near ? 16 : 8, 0, tau, x, z)
  }
  return m.mesh('Passenger hopper')
}
