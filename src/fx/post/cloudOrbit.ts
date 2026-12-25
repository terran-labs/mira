import { abs, float, min, mix, pow, select, smoothstep } from 'three/tsl'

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

/**
 * Bounded geodesic small-angle projection factor for high-altitude volumetric slabs (#800, #954).
 * Exact (`1 + s^2/6 + 3*s^4/40`) across the local sky dome and strictly C1-capped <= 1.32x across
 * the orbital limb and far side so high-altitude filaments never stretch into warped fans.
 */
export const GEODESIC_FACTOR_CAP = 1.32

export function geodesicTangentFactor(sinSq: number): number {
  const s2 = Number.isFinite(sinSq) ? Math.max(0, Math.min(1, sinSq)) : 0
  const excess = s2 * (1 / 6 + s2 * 0.075)
  const capSpan = GEODESIC_FACTOR_CAP - 1
  return 1 + (capSpan * excess) / (capSpan + excess)
}

export function geodesicTangentFactorNode(sinSq: N): N {
  const s2 = sinSq.clamp(0, 1)
  const excess = s2.mul(float(1 / 6).add(s2.mul(0.075)))
  const capSpan = float(GEODESIC_FACTOR_CAP - 1)
  return float(1).add(capSpan.mul(excess).div(capSpan.add(excess)))
}

/**
 * Orbital limb visibility weight for high-altitude volumetric cirrus slabs: keeps a luminous
 * curved atmosphere halo around the planet's edge while fading cleanly past the grazing rim.
 */
export function cirrusLimbVisibilityNode(orbitBlend: N, cameraRadiusRatio: N, rayHorizontal: N, ring: N = float(1)): N {
  const impact = cameraRadiusRatio.mul(rayHorizontal)
  const rimFade = smoothstep(0.99, 1.11, impact)
  return float(1).sub(orbitBlend.mul(float(1).sub(ring.mul(0.75))).mul(rimFade))
}
