import type { Point, StockParts } from '../omega/stockGeometry'

/** Seven raised ribs over shallow folded inserts, following the Class A
 * wheel in blender/standard.py. Scale the face with the tire, independently
 * of the barrel bore. The shoulder and rolling surface belong to the tire. */
export function aeroCover(parts: StockParts, radius: number, halfWidth: number) {
  const pitch = 2 * Math.PI / 7
  const alloy = 'CyberAlloy', recess = 'CyberCladding'
  const point = (angle: number, depth: number, r: number, offset = 0): Point => {
    const c = Math.cos(angle), s = Math.sin(angle)
    return [depth * halfWidth, radius * (r * s + offset * c), radius * (r * c - offset * s)]
  }
  // The seven broad, slightly dished faces meet underneath the raised
  // ribs. Each outer edge breaks back toward the rubber at its midpoint.
  for (let k = 0; k < 7; k++) {
    const angle = k * pitch
    parts.rings(recess, [0.055, 0.5, 0.945].map(t => {
      const a = angle + t * pitch
      const r = t === 0.5 ? 0.588 : 0.64
      return [
        point(a, 0.78, 0.18), point(a, 0.951, 0.207), point(a, 1.012, r - 0.017),
        point(a, 1.016, r), point(a, 0.894, r),
      ]
    }), 0)
    parts.rings(alloy, [
      [0.193, 0.067, 1.059],
      [0.566, 0.084, 1.073],
      [0.638, 0.084, 1.059],
      [0.662, 0.068, 1.032],
    ].map(([r, w, x]) => {
      const p = (depth: number, u: number) => point(angle, depth, r, u)
      return [
        p(0.90, -w), p(x - 0.026, -w), p(x, 0.012 - w),
        p(x, w - 0.012), p(x - 0.026, w), p(0.90, w),
      ]
    }), 0)
  }
  // A recessed, unadorned hub with a stepped polygonal surround.
  const ring = (x: number, r: number) =>
    Array.from({ length: 14 }, (_, i) => point(pitch * i / 2, x, r))
  parts.rings(recess, [ring(0.69, 0.25), ring(0.945, 0.246), ring(1.056, 0.183), ring(1.055, 0.161)], 0)
  parts.rings(alloy, [ring(1.046, 0.15), ring(1.071, 0.139)], 0)
}
