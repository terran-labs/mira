import { abs, float, max, min, mix, pow, select, smoothstep, sqrt } from 'three/tsl'

type N = any

/** Ease in the orbital treatment only as the camera leaves the deck. Flat worlds stay at zero. */
export function cloudOrbitBlend(altitude: N, deckTop: N, invRadius: N): N {
  return smoothstep(0, 0.85, altitude.sub(deckTop).mul(invRadius))
}

/** Retain the surface march budget, then let the shell and opaque depth bound distant rays. */
export function cloudDeckRayLimit(viewDistance: N, altitude: N, deckTop: N, invRadius: N): N {
  const blend = select(invRadius.greaterThan(0), smoothstep(deckTop, deckTop.mul(2), altitude), float(0))
  return mix(min(viewDistance, 10000), viewDistance, blend)
}

/**
 * Distance limit where a downward ray (`dirY < 0`) meets the curved planet body (#1347).
 * When the camera dips to or below world height zero (e.g. a wave trough or low basin), the
 * opaque guard sphere lowers to just under the camera so every downward ray stops at 0 instead
 * of passing through the planet to clouds on the far side. Computing `h * (2 * radius + h)` also
 * avoids float32 cancellation in `(radius + h)^2 - radius^2` near zero height.
 */
export function cloudPlanetRayLimit(stop: number, originY: number, dirY: number, radius: number, invRadius: number): number {
  if (!(invRadius > 0) || !(dirY < 0)) return stop
  if (originY <= 0) return 0
  const b = (radius + originY) * dirY
  const disc = b * b - originY * (2 * radius + originY)
  if (!(disc >= 0)) return stop
  return Math.min(stop, Math.max(0, -b - Math.sqrt(disc)))
}

/** Shader twin of cloudPlanetRayLimit for curved downward rays (`invR > 0 && direction.y < 0`). */
export function cloudPlanetRayLimitNode(stop: N, originY: N, b: N, radius: N): N {
  const h = max(originY, 0).toVar()
  const disc = b.mul(b).sub(h.mul(radius.mul(2).add(h))).toVar()
  const hit = min(stop, max(0, b.negate().sub(sqrt(max(disc, 0)))))
  return select(originY.lessThanEqual(0), float(0), select(disc.greaterThanEqual(0), hit, stop))
}

/**
 * The physical deck height stays fixed. Ease the optical column out at the rendered globe's limb, by
 * `1 - ring` of the way: at ring 1 (post.cloudLimbRing) the deck stands whole round the planet's edge
 * as it did on 10 December (issue 646).
 */
export function cloudLimbVisibility(orbitBlend: N, cameraRadiusRatio: N, rayHorizontal: N, ring: N = float(0)): N {
  const impact = cameraRadiusRatio.mul(rayHorizontal)
  return float(1).sub(orbitBlend.mul(float(1).sub(ring)).mul(smoothstep(0.97, 1.075, impact)))
}

const hermiteCpu = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t) }

/**
 * How much of a thin layer (mid, cirrus) shows for a camera `cameraY` metres up and a layer at
 * `altitude`: 0 at the layer's own height, 1 from `approach` metres above or below it, smooth between
 * and the same both ways (issue 646). The layer used to be cut by a hard compare of the two heights,
 * so flying through it the streaks across the whole sky vanished or appeared in one frame.
 */
export function thinLayerNear(cameraY: number, altitude: number, approach: number): number {
  return hermiteCpu(Math.abs(cameraY - altitude) / Math.max(1, approach))
}
/** Shader copy of thinLayerNear; `invApproach` is 1 / approach. */
export function thinLayerNearNode(cameraY: N, altitude: N, invApproach: N): N {
  return smoothstep(0, 1, abs(cameraY.sub(altitude)).mul(invApproach))
}
/** How far the switch from a layer seen from under (everywhere) to from over (only over the planet) has gone: 0 at and below the layer, 1 from `approach` above. */
export function thinLayerAbove(cameraY: number, altitude: number, approach: number): number {
  return hermiteCpu((cameraY - altitude) / Math.max(1, approach))
}
export function thinLayerAboveNode(cameraY: N, altitude: N, invApproach: N): N {
  return smoothstep(0, 1, cameraY.sub(altitude).mul(invApproach))
}

/**
 * The owner's cloud visibility (issue 646): `ground` up to the cirrus height, `space` from 2.5 times
 * it, smooth between. Multiplies every layer's opacity. 1 and 1 change nothing.
 */
export function cloudVisibility(ground: number, space: number, cameraY: number, cirrusAltitude: number): number {
  const from = Math.max(1, cirrusAltitude)
  return ground + (space - ground) * hermiteCpu((cameraY - from) / (1.5 * from))
}
export function cloudVisibilityNode(ground: N, space: N, cameraY: N, cirrusAltitude: N): N {
  const from = cirrusAltitude.max(1)
  return mix(ground, space, smoothstep(0, 1, cameraY.sub(from).div(from.mul(1.5))))
}

/**
 * A layer's opacity `alpha` under the owner's visibility `k` (issue 646): below 1 it fades in
 * proportion; above 1 the layer is thicker, as if k times as much cloud lay along the sight line,
 * 1 - (1 - alpha)^k, so it is more present without growing brighter than it is lit.
 */
export function cloudOpacity(alpha: number, k: number): number {
  const a = Math.min(1, Math.max(0, alpha)), kk = Math.max(0, k)
  return kk <= 1 ? a * kk : 1 - Math.pow(1 - a, kk)
}
export function cloudOpacityNode(alpha: N, k: N): N {
  const a = alpha.clamp(0, 1)
  return select(k.lessThanEqual(1), a.mul(k.max(0)), float(1).sub(pow(float(1).sub(a).max(1e-6), k)))
}
