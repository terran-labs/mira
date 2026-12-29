import { Metalwork, tau, type Detail } from './metalwork'
import { PIN } from './flight'

export function buildShip(detail: Detail) {
  const m = new Metalwork()
  const near = detail === 'near', far = detail === 'far'
  const n = near ? 80 : far ? 16 : 40
  const nose: [number, number][] = far
    ? [[4.5, 33], [4.12, 40], [2.72, 46], [1.16, 49], [0, 50]]
    : [[4.5, 33], [4.46, 36], [4.29, 39], [3.98, 41.5], [3.46, 43.9],
      [2.82, 46], [2.15, 47.55], [1.42, 48.8], [.78, 49.6], [.4, 49.9], [0, 50]]
  const edge = tau * .3125
  m.turn('tile', [[4.5, 1], ...nose], n * 3 / 8, edge, tau - 2 * edge)
  m.turn('steel', [[4.5, 1], ...nose], n * 5 / 8, -edge, 2 * edge)
  m.turn('iron', [[0, 1.35], [4.25, 1.35], [4.5, 1]], n)
  for (const side of [-1, 1]) {
    const bevel = near ? .09 : 0
    m.plate('satin', [[4.25, 1.7], [8.65, 1.7], [8.45, 6.3], [5, 15], [4.25, 15]]
      .map(([x, y]) => [x * side, y]), 0, .66, bevel)
    m.plate('satin', [[4, 37.4], [7.2, 37.4], [7.05, 39.55], [3.35, 45], [3, 45]]
      .map(([x, y]) => [x * side, y]), .84, .54, bevel)
    m.beam('iron', [side * 4.5, 1.55, 0], [side * 4.5, 15.3, 0], .77, .95)
    m.beam('iron', [side * 4.39, 37, .84], [side * 3.12, 45.1, .84], .6, .78)
    m.box('iron', [side * 5.1, PIN + .36, 0], [2.2, .72, 1.22])
  }
  // Three wide expansion bells alternate with three shorter, inboard bells.
  for (let i = 0; i < 6; i++) {
    const a = i * tau / 6, r = i % 2 ? .74 : 1.29, d = i % 2 ? 1.25 : 2.86
    const x = Math.sin(a) * d, z = Math.cos(a) * d, lip = i % 2 ? .32 : 0
    const sides = far ? 8 : near ? 28 : 16
    m.turn('iron', [[r, lip], [r * .62, 1.4]], sides, 0, tau, x, z)
    m.turn('coal', [[0, 1.31], [r * .57, 1.31], [r * .92, lip], [r, lip]], sides, 0, tau, x, z)
  }
  return m.mesh('Orbital ferry')
}
