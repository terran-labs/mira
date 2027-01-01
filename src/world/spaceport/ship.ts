import { Metalwork, PortLighting, tau, type Detail } from './metalwork'
import { PIN } from './flight'
import { cabin, hatch, lintel, opening, sill } from './boarding'
import type { Tower } from './schedule'

export function buildShip(detail: Detail, lighting: PortLighting, boarding: boolean) {
  const m = new Metalwork()
  const near = detail === 'near', far = detail === 'far'
  const n = near ? 80 : far ? 16 : 40
  const nose: [number, number][] = far
    ? [[4.5, 33], [4.12, 40], [2.72, 46], [1.16, 49], [0, 50]]
    : [[4.5, 33], [4.46, 36], [4.29, 39], [3.98, 41.5], [3.46, 43.9],
      [2.82, 46], [2.15, 47.55], [1.42, 48.8], [.78, 49.6], [.4, 49.9], [0, 50]]
  const door = boarding && !far ? hatch(m) : undefined
  const edge = tau * .3125
  m.turn(near ? 'coal' : 'tile', [[4.5, 1], ...nose], n * 3 / 8, edge, tau - 2 * edge)
  // Interpolate the warm bounce along long courses, independently of weld density.
  // Otherwise the tightly spaced edges turn the light into a series of stripes.
  const barrel: [number, number][] = [[4.5, 1], [4.5, 7], [4.5, 13], [4.5, 21], [4.5, 29]]
  const steps = n * 5 / 8
  const jamb = Math.round(n * (edge-opening) / tau)
  if (door) {
    m.turn('steel', [[4.5,1],[4.5,sill]], steps, -edge, 2*edge)
    for (const a of [-edge, opening]) {
      m.turn('steel', [[4.5,sill],[4.5,lintel]], jamb, a, edge-opening)
    }
    m.turn('steel', [[4.5,lintel], ...barrel.slice(2), ...nose], steps, -edge, 2*edge)
  } else m.turn('steel', [...barrel, ...nose], steps, -edge, 2*edge)
  if (!far) {
    for (let i = 1; i < 18; i++) {
      // The middle shell keeps the heavier seams between barrel sections.
      if (door && !near && i % 3 !== 0) continue
      const y = 1 + 1.8 * i + .048 * Math.sin(2.6 * i)
      const bead = 4.505 + .0012 * Math.sin(i * 1.74)
      const half = .023 + .006 * Math.sin(i * 1.37)
      const seam: [number, number][] = [[4.499, y-half], [bead, y], [4.499, y+half]]
      const paint = i % 3 ? 'weld' : 'satin'
      if (door && y > sill && y < lintel) {
        for (const a of [-edge, opening]) m.turn(paint, seam, jamb, a, edge-opening)
      } else m.turn(paint, seam, steps, -edge, 2*edge)
    }
  }
  if (near) {
    const step = .49
    for (let row = 0; row < 74; row++) {
      for (let col = 0; col < 21; col++) {
        const angle = Math.PI + (col - 10.25 + .5 * (row % 2)) * step / 4.5
        m.tile(angle, 1.35 + row * step * Math.sqrt(3) / 2, 4.51, .274, (row * 13 + col * 17) % 11 < 8)
      }
    }
  }
  m.turn('iron', [[0, 1.35], [4.25, 1.35], [4.5, 1]], n)
  for (const side of [-1, 1]) {
    const bevel = near ? .09 : 0
    m.plate('satin', [[4.25, 1.7], [8.65, 1.7], [8.45, 6.3], [5, 15], [4.25, 15]]
      .map(([x, y]) => [x * side, y]), 0, .66, bevel)
    m.plate('satin', [[4, 37.4], [7.2, 37.4], [7.05, 39.55], [3.35, 45], [3, 45]]
      .map(([x, y]) => [x * side, y]), .84, .54, bevel)
    m.beam('iron', [side * 4.5, 1.55, 0], [side * 4.5, 15.3, 0], .77, .95)
    m.beam('iron', [side * 4.39, 37, .84], [side * 3.12, 45.1, .84], .6, .78)
    if (!far) {
      // Refractory backs, outboard seams and split hinge sleeves.
      m.plate('tile', [[4.38, 1.74], [8.6, 1.74], [8.41, 6.22], [4.98, 14.93], [4.38, 14.93]]
        .map(([x, y]) => [x * side, y]), -.343, .044, 0)
      m.plate('tile', [[4.1, 37.5], [7.13, 37.5], [6.98, 39.52], [3.32, 44.9], [3.1, 44.9]]
        .map(([x, y]) => [x * side, y]), .552, .046, 0)
      for (let i = 0; i < 5; i++) {
        m.box('steel', [side * 4.5, 2.8 + i * 2.72, 0], [.92, 2.12, 1.11])
        m.beam('satin', [side * (4.38 - i * .25), 37.2 + i * 1.56, .84],
          [side * (4.2 - i * .25), 38.36 + i * 1.56, .84], .73, .91)
      }
      m.beam('iron', [side * 8.45, 6.29, 0], [side * 5, 15, 0], .2, .74)
      m.box('ice', [side * 8.61, 2.47, 0], [.17, .92, .69])
      m.box('iron', [side * 4.49, PIN + .47, 0], [.55, 2.38, 1.55])
      m.box('satin', [side * 4.01, 17.8, 1.99], [.28, 31.8, .29])
    }
    m.box('iron', [side * 5.1, PIN + .36, 0], [2.2, .72, 1.22])
  }
  if (!far) {
    for (const y of [1.3, 15.4, 33.35]) m.turn('satin', [[4.53, y], [4.53, y + .19]], n * 5 / 8, -edge, edge * 2)
    // A wrap of recessed observation ports below the nose.
    for (let i = -5; i <= 5; i++) {
      const a = i * .195
      m.turn('window', [[4.46, 36.75], [4.415, 37.54]], 4, a - .077, .154)
      m.turn('warm', [[4.465, 36.8], [4.46, 36.9]], 4, a - .063, .126)
    }
  }
  // Three wide expansion bells alternate with three shorter, inboard bells.
  for (let i = 0; i < 6; i++) {
    const a = i * tau / 6, r = i % 2 ? .74 : 1.29, d = i % 2 ? 1.25 : 2.86
    const x = Math.sin(a) * d, z = Math.cos(a) * d, lip = i % 2 ? .32 : 0
    const sides = far ? 8 : near ? 28 : 16
    if (near) {
      m.turn('satin', [[r + .028, lip], [r + .01, lip + .098]], sides, 0, tau, x, z)
      for (let j = 1; j < 5; j++) {
        const y = lip + (1.4 - lip) * j / 5
        const rim = r * (1 - .38 * j / 5) + .016
        m.turn('weld', [[rim, y], [rim, y + .04]], sides, 0, tau, x, z)
      }
    }
    m.turn('iron', [[r, lip], [r * .62, 1.4]], sides, 0, tau, x, z)
    m.turn('coal', [[0, 1.31], [r * .57, 1.31], [r * .92, lip], [r, lip]], sides, 0, tau, x, z)
  }
  const exterior = m.indexCount
  const display = door && cabin(m, detail)
  const total = m.indexCount
  const ship = m.mesh('Orbital ferry', lighting, 'hull')
  function showBay(tower: Tower, age: number, inside: boolean) {
    if (!door || !display) return
    const open = age >= 17 && age < 300
    const start = open ? door.open : inside ? door.inside : 0
    ship.geometry.setDrawRange(start, (open || inside ? total : exterior) - start)
    if (open || inside) display(ship, tower, Math.max(0, Math.ceil(300-age)))
  }
  showBay(0, 0, false)
  return {ship, showBay}
}
