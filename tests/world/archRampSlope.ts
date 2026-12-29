import { buildArchShape } from '../../src/world/arch/archShapes'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_OPENING_HEIGHT, archRampRun } from '../../src/world/arch/contract'
import { buildFarDeck } from '../../src/world/arch/farMesh'
import { FAR_FINE_CELL, FAR_FINE_SIDE, type FarWorld } from '../../src/world/arch/farWorld'

export const slopeGround = (x: number) => 0.1 * x - 1.65

/** A cross slope exposes a vertical triangle when just one end of the bank is flared. */
export function* rampCorners() {
  const ground = slopeGround
  const shape = buildArchShape(0, { look: 2, designation: 'MIRA', ground })
  const heights = Float32Array.from({ length: FAR_FINE_SIDE ** 2 }, (_, i) => ground((i % FAR_FINE_SIDE - (FAR_FINE_SIDE - 1) / 2) * FAR_FINE_CELL))
  const picture = buildFarDeck({ fine: { cx: 0, cz: 0, heights } } as FarWorld, {
    pose: { p: [0, ARCH_OPENING_HEIGHT / 2, 0], up: [0, 1, 0], n: [0, 0, 1] }, groundY: ground(0), wet: false,
  })
  for (const start of [ARCH_DECK_FRONT, -ARCH_DECK_BACK]) {
    const dir = Math.sign(start), end = start + dir * archRampRun(() => ground(0)).length
    for (const x of [-7, 7]) {
      const corner = (v: Float32Array, lift: number) => {
        let y = -Infinity
        for (let i = 0; i < v.length; i += 3) if (Math.abs(v[i] - x) < 0.001 && Math.abs(v[i + 2] - end) < 0.001) y = Math.max(y, v[i + 1] + lift)
        return y - ground(x)
      }
      let upright = 0, stone = -Infinity
      for (const { position: v, index } of shape.lods) {
        stone = Math.max(stone, corner(v, ARCH_OPENING_HEIGHT / 2))
        for (let i = 0; i < index.length; i += 3) {
          const tri = [3 * index[i], 3 * index[i + 1], 3 * index[i + 2]]
          if (tri.every(k => Math.abs(v[k] - x) < 0.001 && dir * (v[k + 2] - start) >= 0)
            && tri.some(k => dir * (v[k + 2] - start) > 0.001)) {
            for (const k of tri) upright = Math.max(upright, v[k + 1] + ARCH_OPENING_HEIGHT / 2 - ground(x))
          }
        }
      }
      const seen = corner(picture.local, 0)
      yield { end, x, stone, seen, upright }
    }
  }
}
