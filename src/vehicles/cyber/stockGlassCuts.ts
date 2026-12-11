import { Vector3 } from 'three/webgpu'
import { convex, type Solid } from './cyberSolid'

type Plan = readonly (readonly [number, number])[]
const peak = 0.375
const frontSlope = (0.997 - 1.791) / (2.8 - peak)
const deckSlope = (1.791 - 1.358) / (peak + 2.84)
const frontZ = (y: number) => 1.791 + frontSlope * (y - peak)
const deckZ = (y: number) => 1.358 + deckSlope * (y + 2.84)
const top = (y: number) => (y > peak ? frontZ(y) : deckZ(y)) - 0.045
const sill = (y: number) => 1.271 + (0.112 * (y - 1.299)) / (-0.861 - 1.299)

let cuts: Solid[] | undefined

// The body, glass and both distant meshes clip against the same immutable solids.
export function buildCyberWindowCutters(): Solid[] {
  if (cuts) return cuts
  function roofSlab(plan: Plan, zAt: (y: number) => number, slope: number) {
    const normal = new Vector3(0, -slope, 1).normalize()
    return convex(
      [0.03, -0.12].flatMap((d) => plan.map(([x, y]) => new Vector3(x, y, zAt(y)).addScaledVector(normal, d))),
      'CyberCladding',
    )
  }
  function sideSlab(y0: number, y1: number) {
    const stations = y1 < peak && peak < y0 ? [y0, peak, y1] : [y0, y1]
    const profile = [...stations.map((y) => [y, top(y)]), [y1, sill(y1)]]
    if (Math.abs(top(y0) - sill(y0)) >= 0.02) profile.push([y0, sill(y0)])
    return convex(
      [-1.4, 1.4].flatMap((x) => profile.map(([y, z]) => new Vector3(x, y, z))),
      'CyberCladding',
    )
  }
  let tip = 1.85
  while (top(tip) - sill(tip) < 0.004 && tip > 1) tip -= 0.005
  return cuts = [
    roofSlab(
      [
        [-0.925, 1.999 - 0.121 * 0.925],
        [0, 1.999],
        [0.925, 1.999 - 0.121 * 0.925],
        [0.745, peak + 0.015],
        [-0.745, peak + 0.015],
      ],
      frontZ,
      frontSlope,
    ),
    roofSlab(
      [
        [-0.745, peak - 0.015],
        [0.745, peak - 0.015],
        [0.78, -0.862],
        [-0.78, -0.862],
      ],
      deckZ,
      deckSlope,
    ),
    sideSlab(tip, -0.04),
    sideSlab(-0.12, -0.9),
  ]
}
