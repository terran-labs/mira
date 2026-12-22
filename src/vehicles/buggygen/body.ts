import { data } from './cage/cage250'
import { data as far } from './cage/cage60'
import { candidate, type CageData } from './cage/generator'
import { NACELLE } from './nacelle'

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
