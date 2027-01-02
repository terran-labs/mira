import type { Point, StockParts } from '../omega/stockGeometry'
import { dark, satin, steel, tail, trim } from './variantPanels'

/** The beam wraps from the receiver to the trailing edges of the rear arches.
 * Depth runs forward from the closed tailgate. The step floors and recovery
 * recesses are folds in the beam, open toward the rear. */
export function bajaBumper(kit: StockParts, lip: number, archY: number, near: boolean) {
  const wrap = lip - 0.012
  const corners = near
    ? [0.115, 0.17, 0.326, 0.356, 0.514, 0.544, 0.588, 0.63, 0.912, 0.954, 1.006, wrap - 0.04, wrap]
    : [0.115, 0.17, 0.588, 0.63, 0.912, 0.954, 1.006, wrap]
  const section = (x: number): Point[] => {
    const u = Math.abs(x)
    const corner = Math.max(0, (u - 1.006) / (wrap - 1.006))
    const receiver = u <= 0.115
    const shackle = u === 0.356 || u === 0.514
    const step = u === 0.63 || u === 0.912
    const face = receiver ? 0.119 : 0.006 + corner * 0.226
    const wall = u < 0.588 ? 0.312 : archY - tail - 0.006
    const crown = 0.701 + corner * 0.068
    const shelf = step ? 0.546 : crown - 0.014
    const bottom = 0.377 + Math.max(0, u - 0.544) * 0.085 + corner * 0.066
    const p = (depth: number, height: number): Point => [x, tail + depth, height]
    const profile = [
      p(wall, crown - 0.019),
      p(step ? 0.246 : face + 0.053, crown),
      p(step ? 0.216 : face + 0.032, shelf),
      p(face + 0.013, shelf - 0.002),
      p(face, shelf - 0.022),
    ]
    if (near) {
      profile.push(
        p(face + (shackle ? 0.083 : 0.002), shelf - 0.045),
        p(face + (shackle ? 0.094 : 0.008), shackle ? 0.49 : bottom + 0.077),
      )
    }
    profile.push(p(face + 0.032, bottom + 0.05), p(face + 0.117, bottom), p(wall, bottom + 0.014))
    return profile
  }
  const stations = [...corners.slice().reverse().map(x => -x), ...corners]
  kit.rings(trim, stations.map(section), 0)

  // A folded skid runs back up the departure ramp below the recessed hitch.
  kit.rings(steel, [-0.555, -0.472, 0.472, 0.555].map(x => {
    const rise = Math.abs(x) > 0.5 ? 0.036 : 0
    return [
      [x, tail + 0.057, 0.405 + rise],
      [x, tail + 0.148, 0.351 + rise],
      [x, tail + 0.39, 0.348 + rise],
      [x, tail + 0.39, 0.369 + rise],
      [x, tail + 0.156, 0.377 + rise],
      [x, tail + 0.067, 0.432 + rise],
    ]
  }), 0)
  if (!near) return
  kit.box(dark, [1.946, 0.114, 0.032], [0, tail + 0.127, 0.705], 0, [0, 0, 0], 0)
  for (const s of [-1, 1]) {
    // Rolled step nosing with a dark, ribbed traction insert.
    kit.rings(steel, [0.638, 0.904].map(x => [
      [s * x, tail + 0.014, 0.536],
      [s * x, tail + 0.014, 0.545],
      [s * x, tail + 0.021, 0.552],
      [s * x, tail + 0.196, 0.552],
      [s * x, tail + 0.196, 0.54],
    ]), 0)
    for (let i = 0; i < 5; i++)
      kit.box(dark, [0.233, 0.018, 0.006], [s * 0.771, tail + 0.044 + i * 0.032, 0.553], 0, [0, 0, 0], 0)
    // Short reflectors sit below the recesses, inside a satin metal surround.
    kit.box(satin, [0.198, 0.013, 0.038], [s * 0.771, tail + 0.012, 0.493], 0.004)
    kit.box('CyberAccent', [0.168, 0.009, 0.019], [s * 0.771, tail + 0.008, 0.493], 0, [0, 0, 0], 0)
  }
}
