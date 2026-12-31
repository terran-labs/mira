/**
 * One atmosphere for land and every kind of water (#631).
 *
 * The owner, 11 December 2026: "Why is there any difference whatsoever when rendering lakes and
 * seas? Shouldn't they all be the same water shader?" and the rule that followed: same water, same
 * optics, same atmosphere. Land, the sea, lakes, rivers and pools take the air between the camera and
 * a point from this one evaluation, so two surfaces at the same distance and height match by
 * construction: the height haze, the planet's aerial scattering, the Balanced horizon veil with its
 * steep sight line weight (#559, #607) and the fog banks.
 *
 * The air is a pair: what of the surface comes through (`transmit`, per channel) and the light the
 * air adds in front of it (`inscatter`), both linear and before tone mapping, so
 *
 *   seen = surface * transmit + inscatter        (applyAir)
 *
 * Water uses it twice and air is counted once:
 *  - its own surface result (reflection, sun, foam and the bed seen through the water) takes
 *    airTo at the surface point, once;
 *  - the opaque scene it refracts already carries the air from the camera to the bed, put there by
 *    the bed's own material; airUndo takes that out with the same evaluation at the bed point before
 *    the water path is applied.
 *
 * With no weather fog on the material (a lab, a test, a world built before Environment) the air is
 * neutral: transmit 1, inscatter 0. Call inside an existing Fn scope: the evaluation is materialized
 * once per fragment.
 */
import { max, vec3 } from 'three/tsl'
import { airFogOf } from '../water/underwater'
import { fogLayersOf, type AirPoint, type AirSample } from './fog'

type N = any // TSL node

export type { AirPoint, AirSample }

/** The least transmission airUndo divides by: past it the bed's own colour is not recoverable. */
export const AIR_UNDO_MIN_TRANSMIT = 1e-3

/** The neutral air: nothing between the camera and the point. */
export function noAir(): AirSample {
  return { transmit: vec3(1), inscatter: vec3(0) }
}

/**
 * The air between the camera and `point` (a flat world position, the shading convention: curve.ts
 * moves only drawn positions), `dist` metres along the rendered sight line. `dir` is the unit world
 * sight line, needed only when `point` is not this fragment's own position and the sky colour behind
 * it should follow a different ray; absent, the fragment's own ray is used.
 */
export function airTo(fogNode: unknown, point?: N, dist?: N, dir?: N): AirSample {
  const layers = fogLayersOf(airFogOf(fogNode))
  if (!layers?.airAt) return noAir()
  if (point === undefined) return layers.airAt()
  return layers.airAt({ world: point, dist, dir } as AirPoint)
}

/** `rgb` seen through `air`. */
export function applyAir(rgb: N, air: AirSample): N {
  return rgb.mul(air.transmit).add(air.inscatter)
}

/**
 * The colour a surface had before `air` was put on it: for the opaque scene copy water refracts,
 * whose bed fragment already took the air from the camera to the bed in its own pass.
 */
export function airUndo(seen: N, air: AirSample): N {
  return seen.sub(air.inscatter).div(max(air.transmit, vec3(AIR_UNDO_MIN_TRANSMIT))).max(vec3(0))
}

/** The terms of one air evaluation, for the CPU mirror (tests and tools): what airAt composes. */
export interface AirTerms {
  /** The height haze and aerial air's share per channel, and their colour. */
  hazeFactor: [number, number, number]
  hazeColor: [number, number, number]
  /** Balanced A's shallow haze damp (horizonTerrainUniform.w): the share of the haze land keeps is 1 minus it. */
  lowDamp: number
  /** The horizon veil already weighted by the sight line's drop, and the sky horizon colour it melts to. */
  veil: number
  skyHorizon: [number, number, number]
  /** The fog banks' share and colour. */
  bank: number
  bankColor: [number, number, number]
  /** The open-water horizon melt's weight (0 off) and the colour it melts toward. */
  melt?: number
  meltTarget?: [number, number, number]
}

/** airAt on the CPU: the same composition, step for step. */
export function composeAirCpu(t: AirTerms): { transmit: [number, number, number]; inscatter: [number, number, number] } {
  const transmit: [number, number, number] = [1, 1, 1], inscatter: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const a = Math.min(1, Math.max(0, t.hazeFactor[i] * (1 - t.lowDamp)))
    let T = 1 - a, S = t.hazeColor[i] * a
    const m = t.melt ?? 0, hF = t.hazeFactor[i], target = t.meltTarget?.[i] ?? t.hazeColor[i]
    T = T + (1 - hF - T) * m; S = S + (target * hF - S) * m
    T *= 1 - t.veil; S = S + (t.skyHorizon[i] - S) * t.veil
    T *= 1 - t.bank; S = S + (t.bankColor[i] - S) * t.bank
    transmit[i] = T; inscatter[i] = S
  }
  return { transmit, inscatter }
}

/**
 * The sea horizon melt's grazing sine for a sight line dropping `drop` (minus the unit ray's y) from a
 * camera `above` metres over the sea on a globe of 1 / `invR` (0 flat): the sea's own grazing sine
 * where the ray meets it, mirrored about the horizon line for rays above it. Exact on the sphere: the
 * sine rule at the planet's centre gives (R + h) cos(drop angle) = R cos(grazing). As fog.ts airAt.
 */
export function seaMeltGrazingCpu(drop: number, above: number, invR: number, distance?: number): number {
  const h = Math.max(above, 0.05)
  const k = 1 + h * invR
  const dip = Math.acos(Math.min(1, 1 / k))
  const angle = Math.asin(Math.max(-1, Math.min(1, drop)))
  const below = Math.max(angle, 2 * dip - angle)
  const c = k * Math.cos(Math.min(below, Math.PI / 2))
  const angular = Math.sqrt(Math.max(1 - c * c, 0))
  if (distance === undefined) return angular
  const atDepth = h * (1 + k) * 0.5 / Math.max(distance, 1e-3) - distance * invR * 0.5
  return Math.max(angular, atDepth)
}
