type Point2 = readonly [number, number]
type Point3 = readonly [number, number, number]

/** Positive for counterclockwise vertices in a plane with y pointing up. */
export function signedArea2D(a: Point2, b: Point2, c: Point2): number {
  return ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
}

/** Area projected onto the plane perpendicular to outward. The normal need not be unit length. */
export function signedArea3D(a: Point3, b: Point3, c: Point3, outward: Point3): number {
  const [x, y, z] = outward
  const length = Math.hypot(x, y, z)
  if (!Number.isFinite(length) || !length) throw new RangeError('Expected a finite nonzero normal')
  const u = b[0] - a[0], v = b[1] - a[1], w = b[2] - a[2]
  const i = c[0] - a[0], j = c[1] - a[1], k = c[2] - a[2]
  return ((v * k - w * j) * x + (w * i - u * k) * y + (u * j - v * i) * z) / (2 * length)
}

/** Reject flips, edge-on projections, collapsed faces and invalid coordinates in one check. */
export function assertOutward(area: number, tolerance = 0): void {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new RangeError('Invalid area tolerance')
  if (!Number.isFinite(area) || area <= tolerance) {
    throw new Error(`Expected outward winding, got signed area ${area} (minimum exclusive ${tolerance})`)
  }
}
