import { float, min, mix, select, smoothstep } from 'three/tsl'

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

/** The physical deck height stays fixed. Ease the optical column out at the rendered globe's limb. */
export function cloudLimbVisibility(orbitBlend: N, cameraRadiusRatio: N, rayHorizontal: N): N {
  const impact = cameraRadiusRatio.mul(rayHorizontal)
  return float(1).sub(orbitBlend.mul(smoothstep(0.97, 1.075, impact)))
}
