import { Vector3 } from 'three/webgpu'
import { Ribbons } from './hologram'

/** A pair of joined Vs with a graduated, open compass scale. Local -Z is the bearing. */
export function buildGuideArrowGeometry() {
  const lines = new Ribbons()
  for (const side of [-1, 1]) {
    const wing = (tip: number, width: number, sweep: number, thickness: number, alpha: number) => {
      const at = (x: number, z: number) => new Vector3(x * side, -x * 0.55, z)
      lines.band(at(0, tip), at(0, tip + thickness),
        at(width, tip + sweep), at(width, tip + sweep + thickness * 0.62), alpha, alpha * 0.8)
    }
    wing(-0.86, 0.51, 0.72, 0.26, 0.96)
    wing(-0.35, 0.35, 0.52, 0.15, 0.82)
    const point = (a: number, r: number) => new Vector3(side * Math.cos(a) * r, 0, Math.sin(a) * r)
    for (let i = 0; i < 28; i++) {
      const a = -0.56 + 0.07 * i, b = a + 0.07
      lines.band(point(a, 0.69), point(a, 0.753), point(b, 0.69), point(b, 0.753), 0.82 - i * 0.016, 0.82 - (i + 1) * 0.016)
      if (i % 3 === 0) {
        const reach = i % 9 === 0 ? 0.92 : 0.85
        lines.band(point(a - 0.028, 0.78), point(a + 0.028, 0.78), point(a - 0.028, reach), point(a + 0.028, reach), 0.78)
      }
    }
  }
  // Rotation is around the origin, not the centre of the asymmetric scale.
  const geometry = lines.geometry()
  const sphere = geometry.boundingSphere!
  sphere.radius += sphere.center.length()
  sphere.center.set(0, 0, 0)
  return geometry
}

export const EMBLEM_RADIUS = 0.62
export const BEAM_FOOT = EMBLEM_RADIUS + 0.12

/** The open centre and breaks at the cardinal points distinguish Tag from a heading. */
export function buildItMarkerGeometry() {
  const lines = new Ribbons()
  const point = (a: number, r: number) => new Vector3(Math.cos(a) * r, Math.sin(a) * r, 0)
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    const axis = quadrant * Math.PI / 2
    for (let i = 0; i < 16; i++) {
      const a = axis + 0.19 + i * 0.074, b = a + 0.074
      const inner = i === 0 || i === 15 ? 0.36 : 0.425
      lines.band(point(a, inner), point(a, 0.535), point(b, inner), point(b, 0.535), 0.94)
      lines.band(point(a, 0.17), point(a, 0.255), point(b, 0.17), point(b, 0.255), 0.85)
    }
    lines.band(point(axis - 0.09, 0.39), point(axis + 0.09, 0.39),
      point(axis - 0.055, EMBLEM_RADIUS), point(axis + 0.055, EMBLEM_RADIUS), 0.92)
  }
  // Leave real air between the north tick and the beam. Taper the light at both ends.
  const stops = [[0, 0], [0.45, 0.62], [3, 0.42], [13, 0.2], [40, 0]]
  const at = (y: number, side: number) => new Vector3(side * (0.065 + y * 0.002), BEAM_FOOT + y, 0)
  for (let i = 1; i < stops.length; i++) {
    const [a, start] = stops[i - 1], [b, end] = stops[i]
    lines.band(at(a, -1), at(a, 1), at(b, -1), at(b, 1), start, end, 1)
  }
  return lines.geometry()
}
