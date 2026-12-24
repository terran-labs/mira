import * as T from 'three/webgpu'
import { buildOmegaWheel } from './stockMovingParts'

const take = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('study1065') : null
// Reuse the stock twin spokes' allowance. Only the metal inside the bead changes.
const heavyProfiles = {
  1: { count: 6, stations: 3, width: .078, sweep: .18, dish: -.024, split: false },
  2: { count: 4, stations: 4, width: .116, sweep: 0, dish: .018, split: false },
  3: { count: 5, stations: 2, width: .045, sweep: -.21, dish: 0, split: true },
}

/** Authored Behemoth tire and beadlock; only the shoulder lugs break the smooth tire silhouette. */
export function buildBehemothWheel() {
  const r = 0.645,
    w = 0.23,
    tau = 2 * Math.PI
  return buildOmegaWheel(r, w, (p) => {
    const pitch = (r * tau) / 16
    for (let k = 0; k < 16; k++)
      for (const side of [-1, 1]) {
        const angle = ((k + (side < 0 ? 0 : 0.5)) / 16) * tau
        const depth = r * (k % 2 === 0 ? 0.14 : 0.09),
          radial = r * 0.96 - depth * 0.45
        const matrix = new T.Matrix4().makeRotationX(angle).multiply(new T.Matrix4().makeRotationY(side * 0.14))
        const tilt = new T.Euler().setFromRotationMatrix(matrix, 'ZYX')
        p.box(
          'tyre',
          [0.036, pitch * 0.44, depth],
          [side * w * 0.995, -radial * Math.sin(angle), radial * Math.cos(angle)],
          0,
          [tilt.x, tilt.y, tilt.z],
          (0.6 * 180) / Math.PI,
        )
      }
  }, take === '1' || take === '2' || take === '3' ? heavyProfiles[take] : undefined)
}

let shared: T.Group | undefined
/**
 * The one Behemoth wheel, built once: the off-road shape carries it (omegaVariant), and the loading
 * cover reads its contact points from it (treadWarm.ts) without building a body.
 */
export function omegaBehemothWheel(): T.Group {
  return shared ??= buildBehemothWheel()
}
