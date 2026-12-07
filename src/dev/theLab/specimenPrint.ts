/** Small procedural relief prints for the build index. Each model is sampled across
 * its surface; the same oblique projection gives the six plates a consistent scale. */
type Point = [number, number, number]
type Surface = (u: number, v: number) => Point
const tau = Math.PI * 2
const project = ([x, y, z]: Point) => [200 + 1.04 * x + 0.64 * z, 95 - y + 0.22 * z - 0.13 * x]

function relief(surface: Surface, rows = 19, columns = 64) {
  const lines: string[] = []
  for (let row = 0; row <= rows; row++) {
    const points = Array.from({ length: columns + 1 }, (_, col) =>
      project(surface(col / columns, row / rows)).map(n => n.toFixed(1)).join(','))
    lines.push('<path d="M' + points.join('L') + '"/>')
  }
  return lines.join('')
}

const volcano: Surface = (u, v) => {
  const a = tau * u
  const ridge = 6 * Math.sin(a * 5 + v * 2) + 3 * Math.cos(a * 9)
  const r = (24 + v * 75) * (1 + .11 * Math.cos(a * 3)) + ridge * v
  const breach = 18 * Math.exp(-8 * (1 - Math.cos(a - .9)))
  return [r * Math.cos(a), (61 - breach + ridge * .42) * (1 - v) ** 1.5 - 19, r * Math.sin(a)]
}
const hull: Surface = (u, v) => {
  const a = u * tau, t = v * Math.PI
  const body = Math.sin(t)
  return [92 * Math.cos(t), 17 * body * Math.sin(a) + 13 * Math.exp(-8 * (v - .58) ** 2) * body - 6,
    38 * body * Math.cos(a) * (.55 + v)]
}
const manta: Surface = (u, v) => {
  const a = tau * u, r = .06 + .94 * v
  const wing = Math.sin(a)
  return [r * 95 * wing, r * r * 25 * Math.abs(wing) ** 3 - 14 * r * Math.cos(a),
    r * (30 * Math.cos(a) + 42 * Math.abs(wing) ** 2 - 14 * Math.cos(2 * a))]
}
const grove: Surface = (u, v) => {
  const a = tau * u, r = 2 + 45 * Math.sin(v * Math.PI * .84) ** .74
  return [r * Math.cos(a), 54 - 32 * v * v + 1.5 * v * Math.sin(9 * a), r * Math.sin(a)]
}
const orb: Surface = (u, v) => {
  const t = Math.PI * v, a = tau * u, r = 36
  return [r * Math.sin(t) * Math.cos(a), r * Math.cos(t) + 6, r * Math.sin(t) * Math.sin(a)]
}
const wake: Surface = (u, v) => {
  const x = (u - .5) * 172, z = (v - .5) * 103
  const ridge = Math.abs(z) - (88 - x) * .29
  return [x, 1.7 * Math.cos(.1 * x + .13 * z) + 15 * Math.cos(ridge * .38) * Math.exp(-ridge * ridge / 155), z]
}

/** `print` names a plate: volcano, hull, manta, grove, orb or wake (the default). */
export function specimenPrint(id: string) {
  let lines = ''
  switch (id) {
    case 'volcano':
      lines = relief(volcano, 28)
      break
    case 'hull':
      lines = relief(hull, 42) + relief((u,v) => { const [x,y,z] = hull(u,v); return [x*.66,y*.57-11,z*.32-29] }, 22)
      break
    case 'manta':
      lines = relief(manta, 23) + '<path d="M219 103 Q233 124 269 130 T306 127"/>'
      break
    case 'grove':
      for (const [x,y,s] of [[-58,15,.68], [55,20,.73], [0,5,1]]) {
        lines += '<g transform="translate(' + (200 + x) + ' ' + y + ') scale(' + s + ') translate(-200)">'
          + relief((u,v) => [5 * Math.cos(tau*u)*(1+.8*v), 40 - v*57, 5*Math.sin(tau*u)*(1+.8*v)], 12)
          + relief(grove, 18) + '</g>'
      }
      break
    case 'orb':
      lines = relief(orb, 20) + '<g transform="rotate(-16 200 85)"><ellipse cx="200" cy="85" rx="76" ry="14"/><ellipse cx="200" cy="85" rx="84" ry="16"/></g>'
      break
    default: lines = relief(wake, 37)
  }
  return '<svg viewBox="0 0 400 155" preserveAspectRatio="xMidYMid meet"><g fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.15">' + lines + '</g></svg>'
}
