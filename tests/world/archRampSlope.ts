import { looseStone, RAMP_BANK, RAMP_HALF } from '../../src/world/arch/archRamp'
import { buildArchShape } from '../../src/world/arch/archShapes'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_OPENING_HEIGHT, archRampRun } from '../../src/world/arch/contract'
import { buildFarDeck } from '../../src/world/arch/farMesh'
import { FAR_FINE_CELL, FAR_FINE_SIDE, type FarWorld } from '../../src/world/arch/farWorld'

/** Least ground cover along each outside edge of the bank, including both ends. */
export function bankDepths(shape: ReturnType<typeof buildArchShape>, ground: (x: number, z: number) => number, start: number, end: number): number[] {
  const { position: v, index } = shape.lods[0]
  const dir = Math.sign(end - start)
  const edge = RAMP_HALF + RAMP_BANK
  return [-edge, edge].map(x => {
    let depth = Infinity, from = Infinity, to = -Infinity
    for (let i = 0; i < index.length; i++) {
      const a = index[i] * 3, b = index[i % 3 === 2 ? i - 2 : i + 1] * 3
      if (v[a] !== x || v[b] !== x) continue
      const z = v[a + 2], dz = v[b + 2] - z
      if (dir * dz <= 0 || dir * (z - start) < -0.001 || dir * (z + dz - end) > 0.001) continue
      from = Math.min(from, dir * z)
      to = Math.max(to, dir * (z + dz))
      const count = Math.ceil(Math.abs(dz) * 2)
      for (let j = 0; j <= count; j++) {
        const y = v[a + 1] + (v[b + 1] - v[a + 1]) * j / count + ARCH_OPENING_HEIGHT / 2
        depth = Math.min(depth, ground(x, z + dz * j / count) - y)
      }
    }
    if (Math.abs(from - dir * start) > 0.001 || Math.abs(to - dir * end) > 0.001) throw Error('Missing ramp bank')
    return depth
  })
}

export const slopeGround = (x: number, _z: number) => 0.1 * x - 1.65
export const hollowGround = (x: number, z: number) => slopeGround(x, z) - Math.max(0, 1 - Math.abs(z - 18) / 3)

/** Sample the solid every 5 cm. Report a road over a hollow separately
 * only if one cross section of the same patch stands clear from edge to edge. */
export function loosePatches(
  shape: ReturnType<typeof buildArchShape>, ground: (x: number, z: number) => number, start: number, end: number,
  road?: (height: number, length: number) => void,
): number[] {
  const edge = RAMP_HALF + RAMP_BANK
  const columns = 40 * edge + 1, rows = Math.ceil(Math.abs(end - start) * 20) + 1
  const dz = (end - start) / (rows - 1), heights = new Float32Array(columns * rows)
  const mesh = shape.colliders.find(c => c.kind === 'trimesh' && c.points && Math.abs(c.points[2] - start) < 0.001)
  if (!mesh?.points || !mesh.indices) throw Error('Missing ramp solid')
  const { points: v, indices } = mesh
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2]
    const ax = v[a] - v[b], az = v[a + 2] - v[b + 2], cx = v[c] - v[b], cz = v[c + 2] - v[b + 2]
    const det = ax * cz - az * cx
    if (det <= 0) continue // bottom
    const first = Math.round((edge + Math.min(v[a], v[b], v[c])) * 20)
    const last = Math.round((edge + Math.max(v[a], v[b], v[c])) * 20)
    for (let j = 0; j < rows; j++) for (let k = first; k <= last; k++) {
      const x = k / 20 - edge, z = start + j * dz
      const u = ((x - v[b]) * cz - (z - v[b + 2]) * cx) / det
      const w = ((z - v[b + 2]) * ax - (x - v[b]) * az) / det
      if (u < -1e-5 || w < -1e-5 || u + w > 1.00001) continue
      const y = v[b + 1] + u * (v[a + 1] - v[b + 1]) + w * (v[c + 1] - v[b + 1])
      heights[j * columns + k] = y - ground(x, z)
    }
  }
  const peaks: number[] = []
  looseStone(heights, columns, (patch, peak) => {
    const proud = new Uint16Array(rows)
    let first = rows, last = 0
    for (const p of patch) {
      if (heights[p] <= 0) continue
      const row = Math.floor(p / columns)
      first = Math.min(first, row)
      last = Math.max(last, row)
      if (Math.abs(p % columns - edge * 20) <= RAMP_HALF * 20) proud[row]++
    }
    if (proud.includes(2 * RAMP_HALF * 20 + 1)) road?.(peak, (last - first) * Math.abs(dz))
    else peaks.push(peak)
  })
  return peaks
}

/** A cross slope exposes a vertical triangle when just one end of the bank is flared. */
export function* rampCorners(ground = slopeGround) {
  const shape = buildArchShape(0, { look: 2, designation: 'MIRA', ground })
  const at = (i: number) => (i - (FAR_FINE_SIDE - 1) / 2) * FAR_FINE_CELL
  const heights = Float32Array.from({ length: FAR_FINE_SIDE ** 2 }, (_, i) => ground(at(i % FAR_FINE_SIDE), at(Math.floor(i / FAR_FINE_SIDE))))
  const picture = buildFarDeck({ fine: { cx: 0, cz: 0, heights } } as FarWorld, {
    pose: { p: [0, ARCH_OPENING_HEIGHT / 2, 0], up: [0, 1, 0], n: [0, 0, 1] }, groundY: ground(0, 0), wet: false,
  })
  for (const start of [ARCH_DECK_FRONT, -ARCH_DECK_BACK]) {
    const dir = Math.sign(start), end = start + dir * archRampRun(out => ground(0, start + dir * out)).length
    const depths = bankDepths(shape, ground, start, end)
    for (const x of [-7, 7]) {
      const corner = (v: Float32Array, lift: number) => {
        let y = -Infinity
        for (let i = 0; i < v.length; i += 3) if (Math.abs(v[i] - x) < 0.001 && Math.abs(v[i + 2] - end) < 0.001) y = Math.max(y, v[i + 1] + lift)
        return y - ground(x, end)
      }
      let upright = 0, stone = -Infinity
      for (const { position: v, index } of shape.lods) {
        stone = Math.max(stone, corner(v, ARCH_OPENING_HEIGHT / 2))
        for (let i = 0; i < index.length; i += 3) {
          const tri = [3 * index[i], 3 * index[i + 1], 3 * index[i + 2]]
          if (tri.every(k => Math.abs(v[k] - x) < 0.001 && dir * (v[k + 2] - start) >= 0)
            && tri.some(k => dir * (v[k + 2] - start) > 0.001)) {
            for (const k of tri) upright = Math.max(upright, v[k + 1] + ARCH_OPENING_HEIGHT / 2 - ground(x, v[k + 2]))
          }
        }
      }
      const seen = corner(picture.local, 0)
      yield { end, x, stone, seen, upright, depth: depths[x < 0 ? 0 : 1] }
    }
  }
}
