/** How plasma takes on colour as it gets hotter (issue 825), shared by the volumes and the sparks. */
import { max, mix, smoothstep, vec3 } from 'three/tsl'

type N = any // TSL's arithmetic nodes are dynamically typed.

/** 0 for a green, blue or white light, 1 for a pure red. */
export function redness(tint: N): N {
  return tint.x.sub(max(tint.y, tint.z)).div(max(max(max(tint.x, tint.y), tint.z), 1e-4)).clamp(0, 1)
}

/** `tint` on its way to white heat by `k`. Red and amber get there through orange and yellow, as hot things do, not through pink. */
export function whiteHot(tint: N, k: N | number): N {
  const peak = max(max(tint.x, tint.y), tint.z)
  return mix(tint, mix(vec3(1), vec3(1, 0.72, 0.22), redness(tint)).mul(peak), k)
}

/**
 * The light of gas `dense` thick. Red gas is deep red where it is thin and orange where it is thick,
 * and is held back as it thickens: the frame's tone curve turns a very bright pure red into salmon.
 */
export function gasLight(tint: N, dense: N): N {
  const red = redness(tint).toVar()
  const orange = vec3(tint.x, tint.y.add(tint.x.mul(smoothstep(0.15, 1.3, dense).mul(0.12))), tint.z.mul(0.25))
  return mix(tint, orange, red).mul(dense.div(dense.mul(red).mul(0.75).add(1)))
}
