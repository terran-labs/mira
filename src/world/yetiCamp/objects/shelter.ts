import { ash, bark, type Camp, cord, cos, fleece, path, PI, sin, V } from './surface'

/** Bent poles, tallest over the open mouth. The cloth draws in between the three bows. */
export function shelter(c: Camp) {
  const { frame, wool, phase, detail } = c
  const spans = c.steps(8, 16, 24, 32), depth = c.steps(2, 4, 6, 10)
  // Each bow sits on its own two feet. A bump under the shelter cannot kink the roof.
  const feet = path(depth, v => {
    const width = 2.76 - .42 * v - .1 * sin(2 * PI * v) ** 2, z = -6.06 - 2.52 * v
    return { width, left: c.ground(-width, z), right: c.ground(width, z), z }
  })
  function arch(u: number, v: number) {
    const a = PI * u
    const dip = sin(2 * PI * v) ** 2
    const { width, left, right, z } = feet[Math.round(v * depth)]
    const x = -width * cos(a)
    const lift = (3.46 - .78 * v - .16 * dip) * sin(a)
    const y = left + (right - left) * (.5 - .5 * cos(a)) - .085 + lift + .055 * sin(2 * a + phase) * sin(a)
    return new V(x, y, z)
  }

  // Grey skirts take the dirt. The long cream centre sheet turns over both seams.
  for (const side of [0, .75]) {
    frame.panel(spans / 4, depth, (u, v) => arch(side + u / 4, v), (u, v) => {
      const rise = side ? 1 - u : u
      return ash.clone().multiplyScalar(.46 + .64 * rise - .12 * v)
    })
  }
  wool.panel(spans / 2, depth, (u, v) => arch(.25 + u / 2, v))
  for (const u of [.25, .75]) c.rod(path(depth, v => arch(u, v)), .036, cord)
  for (const v of [0, .5, 1]) {
    c.rod(path(spans, u => arch(u, v)), v === 0 ? .086 : .056)
    if (detail) for (const u of [.25, .75]) {
      // Pale binding at each crossing.
      c.rod(path(3, t => arch(u + (t - .5) * .024, v)), v === 0 ? .104 : .073, fleece)
    }
  }

  // Close the back against the wind. Stop inside the bow at either foot.
  const back = path(spans, u => arch(.005 + .99 * u, 1))
  const floor = back.map(p => c.ground(p.x, p.z) - .085)
  frame.panel(spans, depth, (u, v) => {
    const j = Math.round(u * spans), p = back[j].clone()
    p.y -= (p.y - floor[j]) * (1 - v)
    p.z -= sin(PI * u) * sin(PI * v) * (.19 + .045 * sin(10 * PI * u + phase))
    return p
  }, (u, v) => ash.clone().multiplyScalar(.38 + .4 * v + .09 * sin(10 * PI * u + phase)))

  // The door is gathered to one side for company, then fans out again below its tie.
  const door = (u: number, v: number) => {
    const top = arch(.86 - .25 * u, 0)
    const gather = Math.abs(v - .36) / .64
    const x = 2.38 + (top.x - 2.38) * gather ** 1.6 + .12 * (.5 - u) * (1 - v)
    const y = (c.ground(x, top.z) + .07) * (1 - v) + top.y * v
    const z = top.z + (.12 + .075 * sin(6 * PI * u + phase)) * sin(PI * v)
    return new V(x, y, z)
  }
  wool.panel(c.steps(3, 6, 10, 16), c.steps(3, 5, 8, 12), door)
  if (!detail) return
  const tie = door(.5, .36)
  c.rod(path(c.steps(0, 8, 10, 16), t => tie.clone().add(new V(.25 * cos(2 * PI * t), .12 * t - .06, .19 * sin(2 * PI * t) - .08))), .035)
}

/** Windbreak bays turn toward the rack. Each edge hangs from the same two stakes as its panel. */
export function windbreak(c: Camp) {
  const stakes = [[-2.76, -6.06, 2.04], [-4.56, -5.62, 1.86], [-5.97, -4.36, 1.65], [-6.63, -2.64, 1.38]]
  const tops = stakes.map(([x, z, height]) => {
    const p = c.foot(x, z, height)
    c.rod([c.foot(x, z), p.clone().add(new V(0, .16, 0))], .075)
    if (c.detail) c.rod([p.clone().add(new V(0, -.065, 0)), p.clone().add(new V(0, .07, 0))], .091, cord)
    return p
  })
  const cols = c.steps(3, 5, 8, 12)
  for (let i = 1; i < tops.length; i++) {
    const sheet = (u: number, v: number) => {
      const p = tops[i - 1].clone().lerp(tops[i], u)
      const sag = sin(PI * u)
      const belly = sag * sin(PI * v) * (.15 + .047 * sin(6 * PI * u + c.phase + i))
      p.x += belly * i / 3
      p.z += belly * (1 - i / 4)
      p.y -= (1 - v) * (p.y - c.ground(p.x, p.z) + .085) + .17 * sag * v
      return p
    }
    c.wool.panel(cols, c.steps(1, 3, 4, 6), sheet)
    c.rod(path(cols, t => sheet(t, 1)), .036, bark)
    if (c.detail) c.rod(path(cols, t => sheet(t, .82)), .026, ash)
  }
}
