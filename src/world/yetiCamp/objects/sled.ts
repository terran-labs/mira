import { ash, bark, type Camp, cord, cos, fleece, path, PI, sin } from './surface'

/** A child has copied the upturned runners and tow loop. Only the big sled carries bedding. */
export function sled(c: Camp, small: boolean) {
  const size = small ? .53 : 1
  const across = small ? 7.96 : 6.57
  const along = small ? -.71 : -2.08
  const angle = small ? -.27 : .065
  const at = (x: number, z: number, h: number) =>
    c.foot(across + size * (x * cos(angle) + z * sin(angle)),
      along + size * (z * cos(angle) - x * sin(angle)), size * h)
  const plank = (z: number) => c.rod([at(-.72, z, .17), at(.72, z, .17)], .068 * size)
  const ends = [-1.12, .79]
  for (const z of ends) plank(z)
  if (c.detail) for (const z of [-.5, .15]) plank(z)

  for (const s of [-1, 1]) {
    const x = .565 * s
    const runner = [-1.42, -1.12, -.5, .15, .79].map(z => at(x, z, .057))
    runner.push(...path(c.steps(3, 5, 6, 9), t => at(x, .98 + .62 * sin(t * 1.76), .057 + .49 * (1 - cos(t * 1.76)))))
    c.rod(runner, .096 * size, bark)
    for (const z of ends) {
      // The crossing ties go over the slat and tuck back under the runner.
      for (const dir of [-1, 1]) {
        c.rod(path(c.steps(2, 4, 5, 7), t => {
          const u = t * 2 - 1
          return at(x + dir * .094 * u, z + .153 * u, .057 + .19 * (1 - u ** 2))
        }), .026 * size, cord)
      }
    }
  }
  c.wool.panel(c.steps(2, 4, 6, 8), c.steps(3, 6, 9, 12),
    (u, v) => at(.94 * (u - .5), -1.12 + 1.91 * v, .24 - .047 * sin(3 * PI * v) ** 2 * sin(PI * u)))
  const loop = path(c.steps(6, 10, 12, 18), t => {
    const a = PI * t
    return at(.565 * cos(a), 1.59 + 1.24 * sin(a), .014 + .582 * (1 - sin(a)) ** 3)
  })
  c.rod(loop, .032 * size, small ? fleece : cord)
  if (small) return

  // An exposed spiral at either end shows which way the blanket was rolled.
  const roll = (x: number, a: number, r: number) => at(x, -.59 + r * sin(a), .475 + r * cos(a))
  const turns = c.steps(6, 10, 14, 22)
  c.frame.panel(turns, 2, (u, v) => roll(1.06 * (v - .5), 2 * PI * u, .255 - .022 * sin(PI * v)),
    (u, v) => ash.clone().multiplyScalar(.89 + .18 * cos(2 * PI * u) + .12 * sin(PI * v)), true)
  for (const side of [-1, 1]) {
    if (c.detail === 2) {
      c.rod(path(turns * 2, t => roll(.532 * side, t * 4 * PI, .04 + .2 * t)), .019, fleece)
    }
    c.rod(path(turns, t => roll((.28 + .08 * t) * side, 2 * PI * t, .249)), .037, cord)
    if (c.detail) {
      c.rod([roll(.28 * side, 0, .25), at(.58 * side, .79, .22)], .025, cord)
      c.rod([roll(.36 * side, 0, .25), at(.58 * side, -1.12, .22)], .025, cord)
    }
  }
}
