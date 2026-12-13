/** The rigid cone shared by both kelp models and their physics collider. */
export const KELP_FOOT_ROWS = 5
export const KELP_FOOT_SIDES = 16
export const KELP_FOOT_BOTTOM = -0.05
export const KELP_FOOT_TOP = 0.21
export const KELP_FOOT_SPAN = KELP_FOOT_TOP - KELP_FOOT_BOTTOM

/** The closed cone shell. A convex wrap would bridge the inward flare and catch near misses. */
export const KELP_FOOT_INDICES = (() => {
  const indices: number[] = []
  for (let row = 0; row < KELP_FOOT_ROWS; row++) {
    const bottom = row * KELP_FOOT_SIDES, top = bottom + KELP_FOOT_SIDES
    for (let side = 0; side < KELP_FOOT_SIDES; side++) {
      const next = (side + 1) % KELP_FOOT_SIDES
      indices.push(bottom + side, top + side, top + next, bottom + side, top + next, bottom + next)
    }
  }
  const upper = KELP_FOOT_ROWS * KELP_FOOT_SIDES
  for (let side = 1; side < KELP_FOOT_SIDES - 1; side++) {
    indices.push(0, side, side + 1, upper, upper + side + 1, upper + side)
  }
  return new Uint32Array(indices)
})()

export function kelpFootRadius(t: number, lobe: number): number {
  return 0.06 + 0.28 * (1 - t * t) + (0.2 + 0.38 * lobe) * (1 - t) ** 3
}

/** Sample the rendered rings with the same height, girth and yaw as the instance. */
export function kelpFootVertices(height: number, girth: number, yaw: number): Float32Array {
  const points = new Float32Array((KELP_FOOT_ROWS + 1) * KELP_FOOT_SIDES * 3)
  let index = 0
  for (let row = 0; row <= KELP_FOOT_ROWS; row++) {
    const t = row / KELP_FOOT_ROWS
    for (let side = 0; side < KELP_FOOT_SIDES; side++) {
      const angle = side * Math.PI * 2 / KELP_FOOT_SIDES
      const radius = kelpFootRadius(t, 0.5 + 0.5 * Math.cos(angle * 6)) * girth
      points[index++] = radius * Math.cos(angle + yaw)
      points[index++] = (KELP_FOOT_BOTTOM + KELP_FOOT_SPAN * t) * height
      points[index++] = radius * Math.sin(angle + yaw)
    }
  }
  return points
}
