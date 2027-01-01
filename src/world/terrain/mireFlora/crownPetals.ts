import { Color, Vector3 } from 'three/webgpu'

interface PetalPoint {
  p: Vector3
  tint: Color
  light: Color
  vein: number
  uv: number[]
  night?: number
  spill?: number
}

// Row numbers on the near petal. Keep every scallop on each rim, then
// spend the remaining rows on the keel and the curl near the lip.
const rim = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const keel = [0, 3, 6, 8, 10, 11, 12]
const upper = [0, 3, 7, 10, 12]
const lower = [0, 3, 6, 9, 11, 12]
const middle = [rim, upper, keel, upper, rim, lower, keel, lower, rim]
const farRim = [0, 3, 5, 7, 8, 10, 11, 12]
const distant = [farRim, [0, 3, 5, 8, 10, 12], farRim]

export function crownPetal(far: boolean, sample: (u: number, t: number) => PetalPoint,
  buffers: { pos: number[], pigment: number[], glow: number[], tissue: number[], index: number[] }) {
  const { pos, pigment, glow, tissue, index } = buffers
  const columns = far ? distant : middle
  let left = 0
  for (const [column, rows] of columns.entries()) {
    const right = pos.length / 3
    for (const row of rows) {
      // The base sits inside the stem. At distance the three columns can
      // start on the same point there and leave two triangles for the bud.
      const u = far && row === 0 ? .5 : column / (columns.length - 1)
      const { p, tint, light, uv, vein, night, spill } = sample(u, row / 12)
      pos.push(p.x, p.y, p.z)
      pigment.push(tint.r, tint.g, tint.b, spill ?? 0)
      glow.push(light.r, light.g, light.b, night ?? 0)
      tissue.push(uv[0], uv[1], vein, 0)
    }
    if (column) {
      // Advance the side with the next row. Both columns end at the
      // same point, so the last span needs just one triangle.
      const previous = columns[column - 1]
      let a = 0, b = 0
      while (a + 1 < previous.length && b + 1 < rows.length) {
        const start = left + a, end = right + b, base = far && !a && !b
        if (previous[a + 1] < rows[b + 1]) {
          if (!base) index.push(start, end, start + 1)
          a++
        } else {
          if (!base) index.push(start, end, end + 1)
          b++
        }
      }
    }
    left = right
  }
}

// Sampling seven ribs on eight sides made the whole bud lean to one side.
// Follow the round envelope and carry the gold of two drops in the colour.
export function farCrownBud(base: Vector3) {
  return (u: number, v: number) => {
    const t = [0, .5, .67, .82, 1][v * 4]
    const angle = u * Math.PI * 2, radius = .62 * Math.sin(t * Math.PI)
    const gold = v === .5 && (u === 2 / 12 || u === 6 / 12)
    return {
      p: new Vector3(Math.cos(angle) * radius, t * 3.05, Math.sin(angle) * radius).add(base),
      tint: new Color(gold ? 0xffda73 : 0xcc466d),
      light: new Color(gold ? 0xffca51 : 0xff9644).multiplyScalar(gold ? 2 : .7 + t), vein: .84,
      night: gold ? 1 : 1.7 * (1 - t) ** .8,
    }
  }
}
