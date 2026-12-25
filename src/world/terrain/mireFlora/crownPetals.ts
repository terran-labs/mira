import type { Color, Vector3 } from 'three/webgpu'

interface PetalPoint {
  p: Vector3
  tint: Color
  light: Color
  vein: number
  uv: number[]
}

// Row numbers on the near petal. Keep every scallop on each rim, then
// spend the remaining rows on the keel and the curl near the lip.
const rim = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const keel = [0, 3, 6, 8, 10, 11, 12]
const upper = [0, 3, 7, 10, 12]
const lower = [0, 3, 6, 9, 11, 12]
const columns = [rim, upper, keel, upper, rim, lower, keel, lower, rim]

export function middleCrownPetal(sample: (u: number, t: number) => PetalPoint,
  buffers: { pos: number[], pigment: number[], glow: number[], tissue: number[], index: number[] }) {
  const { pos, pigment, glow, tissue, index } = buffers
  let left = 0
  for (const [column, rows] of columns.entries()) {
    const right = pos.length / 3
    for (const row of rows) {
      const { p, tint, light, uv, vein } = sample(column / 8, row / 12)
      pos.push(p.x, p.y, p.z)
      pigment.push(tint.r, tint.g, tint.b)
      glow.push(light.r, light.g, light.b)
      tissue.push(uv[0], uv[1], vein, 0)
    }
    if (column) {
      // Advance the side with the next row. Both columns end at the
      // same point, so the last span needs just one triangle.
      const previous = columns[column - 1]
      let a = 0, b = 0
      while (a + 1 < previous.length && b + 1 < rows.length) {
        const start = left + a, end = right + b
        if (previous[a + 1] < rows[b + 1]) {
          index.push(start, end, start + 1)
          a++
        } else {
          index.push(start, end, end + 1)
          b++
        }
      }
    }
    left = right
  }
}
