import { data } from './cage/cage250'
import { data as far } from './cage/cage60'
import { candidate, type CageData } from './cage/generator'
import { NACELLE } from './nacelle'
import { foil, study } from './study'

/**
 * Replace the chrome duct, liner and lamp disc in the fitted half cage before mirroring.
 * The shoulder shares its eight outer edges with the fender. Loop subdivision and the
 * paint shader then see just one surface, including across the old duct boundary.
 */
function fairedBody(): CageData {
  const v = data.v.slice(), f: number[] = [], t: number[] = [], c: number[] = [], s: number[] = []
  const duct = new Set([262, 263, 264, 265, 295, 296, 297, 298, 308, 309])
  for (let i = 0; i < data.t.length; i++) {
    const a = data.f[3 * i], b = data.f[3 * i + 1], d = data.f[3 * i + 2]
    if (duct.has(a) || duct.has(b) || duct.has(d)) continue
    // The six faces around the flank centre are rebuilt as a continuous recessed panel below.
    if (study && (a === 26 || b === 26 || d === 26)) continue
    f.push(a, b, d)
    t.push(data.t[i])
  }
  for (let i = 0; i < data.c.length; i += 2) {
    const a = data.c[i], b = data.c[i + 1]
    if (duct.has(a) || duct.has(b) || (a === 82 && b === 99)) continue
    c.push(a, b)
    s.push(data.s![i / 2])
  }

  // Carry the cheek back to the shock tower. Coordinates in the fitted cage are mm.
  const shoulder = [99, 98, 97, 16, 17, 96, 100, 101]
  const points = [
    [758, 362, -1575], [713, 220, -1660], [606, 194, -1786], [494, 240, -1830],
    [463, 350, -1833], [496, 478, -1785], [622, 533, -1692], [761, 495, -1546],
  ]
  shoulder.forEach((id, i) => v.splice(3 * id, 3, ...points[i]))
  const paint = data.roles.indexOf('paint')
  const tri = (a: number, b: number, d: number) => { f.push(a, b, d); t.push(paint) }
  if (study) {
    // The fitted half cage is in mm. Move the crown, not the socket or the wheel opening.
    for (const id of [5, 6, 7, 32, 39, 68, 71, 141, 343, 344]) {
      v[3 * id + 1] += 1000 * study.shoulder
    }
    for (const id of [10, 11, 20, 21, 22]) v[3 * id + 1] += 650 * study.shoulder
    for (const id of [105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 197, 198, 199,
      327, 328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 342, 345, 346]) {
      const i = id * 3
      const [x, y, z] = foil(v[i] / 1000, v[i + 1] / 1000, v[i + 2] / 1000)
      // The upper fork follows the foil. Blend its knee back to the fixed haunch.
      const weight = id === 345 ? .72 : 1
      v[i] += weight * (x * 1000 - v[i])
      v[i + 1] += weight * (y * 1000 - v[i + 1])
      v[i + 2] += weight * (z * 1000 - v[i + 2])
    }
    // Carry the stripe round the nose and back across the deck, without moving the cockpit rim.
    for (const id of [46, 48, 49, 120, 123, 125, 126, 128, 129, 131]) {
      v[id * 3] *= study.stripe / .18
    }
    // Two nested loops share actual edges with the haunch. The lip catches the sky,
    // the return falls into shade. No floating decals or coplanar covers.
    const border = [29, 102, 104, 28, 27, 55]
    const { mouth, tilt, flare, lip } = study
    const loop = (scale: number, depth: number) => border.map(id => {
      const i = id * 3
      const dy = v[i + 1] - 269
      const j = v.length / 3
      v.push(v[i] + 1000 * (flare - depth), 269 + dy * scale,
        317 + (v[i + 2] - 317 + tilt * dy) * scale)
      return j
    })
    const edge = loop(mouth, 0), inner = loop(mouth - .14, .042)
    const bevel = data.roles.indexOf(lip), frame = data.roles.indexOf('frame')
    // Fold the back of the inlet into two dark pockets. Their common ridge tapers
    // into the inner lip at both ends, so the divider has no floating edges.
    const pocket = (side: number) => {
      const dy = side * mouth * 66
      const id = v.length / 3
      v.push(805 + 1000 * flare, 269 + dy, 317 + tilt * dy)
      return id
    }
    const top = pocket(1), bottom = pocket(-1)
    v[26 * 3] = 937 + 1000 * flare
    for (let i = 0; i < border.length; i++) {
      const j = (i + 1) % border.length
      f.push(border[i], edge[i], border[j], edge[i], edge[j], border[j],
        edge[i], inner[i], edge[j], inner[i], inner[j], edge[j], inner[i], i < 3 ? top : bottom, inner[j])
      t.push(paint, paint, bevel, bevel, frame)
    }
    f.push(inner[0], 26, top, top, 26, inner[3], inner[3], 26, bottom, bottom, 26, inner[0])
    const chrome = data.roles.indexOf('chrome')
    t.push(chrome, chrome, frame, frame)
  }
  const { x, y, z, face, rx, ry } = NACELLE
  // Clockwise as seen from in front. Roll over the lip and return under the bezel.
  const ring = (radius: number, height: number) => Array.from({ length: 12 }, (_, i) => {
    const angle = i * Math.PI / 6, across = rx * radius * Math.cos(angle)
    const id = v.length / 3
    v.push(1000 * (x - face[2] * across + face[0] * height),
      1000 * (y - ry * radius * Math.sin(angle)), 1000 * (z + face[0] * across + face[2] * height))
    return id
  })
  let outer = ring(1.65, .004)
  // Two shoulder edges meet three ring edges in each quadrant.
  for (let i = 0; i < 4; i++) {
    const a = shoulder[2 * i], b = shoulder[2 * i + 1], d = shoulder[(2 * i + 2) % 8]
    const u = outer[3 * i], mid = outer[3 * i + 1], next = outer[3 * i + 2]
    tri(a, b, mid)
    tri(a, mid, u)
    tri(b, next, mid)
    tri(b, d, next)
    tri(d, outer[(3 * i + 3) % 12], next)
  }
  for (const inner of [ring(1.38, .024), ring(1.22, .021), ring(1.15, -.024)]) {
    outer.forEach((id, i) => {
      const j = (i + 1) % outer.length
      tri(id, outer[j], inner[j])
      tri(id, inner[j], inner[i])
    })
    outer = inner
  }
  return {
    ...data, v, f, t, c, s,
    // One normal per paint vertex all the way from the fender to the bezel.
    smoothAt: (px, py, pz) => Math.abs(Math.abs(px) - x) < .2 && Math.abs(py - y) < .18 && pz < -1.5,
  }
}

export const buggyBody = candidate('cage250', fairedBody(), far)
