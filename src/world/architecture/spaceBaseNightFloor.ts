/**
 * Shared #715/#814 outdoor night minimum with biome ground-bounce tinting for Space Bases (#1317).
 *
 * Keeps space base masonry, decks, ramps, columns, and volcanic glass blades in coherent
 * night-lighting harmony with the surrounding terrain (warm terracotta ground bounce on Fire,
 * cool slate/ice on Alpine and Glacial) without extra draw calls, lights, samplers, or
 * replacing the standard direct lighting model. Daylight is untouched (`openGroundMinimumRadiance = 0`).
 */
import type * as THREE from 'three/webgpu'
import { normalView, vec3 } from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { outdoorMinimum } from '../terrain/alpineCliffs/surface'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Biome ground-bounce tint share on space base surfaces at night (#1317). */
export const SPACE_BASE_NIGHT_BOUNCE = 0.55

/**
 * Attach the terrain's shared outdoor night floor to the space base solid material so bases
 * never read as dark cutouts against the surrounding ground at `sunY < 0`.
 */
export function applySpaceBaseNightFloor(mat: THREE.MeshStandardNodeMaterial, albedo: N): void {
  mat.userData.ownNightMinimum = true
  const prev = mat.emissiveNode as N
  const floor = outdoorMinimum(normalView, albedo, null, SPACE_BASE_NIGHT_BOUNCE).floor
  mat.emissiveNode = skipInNormalsPrePass(prev ? vec3(prev).add(floor) : floor, vec3(0.0))
}
