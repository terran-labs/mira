/**
 * Shared render-group lighting uniforms for vehicle showroom metallic micro-flake glints,
 * twilight sky-rim readability (#549, #551), and coherent dark-sky IBL lift on Fire (#2125).
 * Updated once per frame from Environment.ts with zero per-material uniform churn and zero circular imports.
 */
import * as T from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'

/**
 * Sky-reflection lift for vehicles under Fire's dark cosmic vault (#2125).
 * SkyEnvironmentMap holds scene.environmentIntensity at 0.15 across the scene, while Fire's
 * ground undoes that factor (FIRE_REFLECTION = 1 / 0.15) to mirror the darkened #1813 sky.
 * Lifting vehicle IBL coherently on Fire (strictly 1 on every other biome, easing down under
 * bright storm ash) keeps metallic, glossy, and satin vehicles mirroring the blue horizon rim
 * and starlight sky in balance with the volcanic ground beneath them.
 */
export function fireVehicleEnvLift(fireCosmic: number, fireStorm = 0): number {
  const cosmic = Number.isFinite(fireCosmic) ? Math.min(1, Math.max(0, fireCosmic)) : 0
  if (cosmic <= 0) return 1
  const storm = Number.isFinite(fireStorm) ? Math.min(1, Math.max(0, fireStorm)) : 0
  return 1 + 2.75 * cosmic * (1 - 0.55 * storm)
}

export const showroomLights = {
  /** World-space key light direction (unit vector). */
  sunDir: uniform(new T.Vector3(0.4, 0.8, 0.4)).setGroup(renderGroup),
  /** Linear direct key light colour. */
  sunColor: uniform(new T.Vector3(1, 1, 1)).setGroup(renderGroup),
  /** Twilight-weighted upper sky rim colour. */
  skyRimColor: uniform(new T.Vector3(0.2, 0.25, 0.35)).setGroup(renderGroup),
  /** Coherent sky-reflection lift on dark cosmic skies (1 on all non-Fire biomes). */
  envLift: uniform(1).setGroup(renderGroup),
}

export function updateShowroomLightUniforms(
  dir: T.Vector3,
  sunCol: T.Color,
  skyCol: T.Color,
  twilightWeight: number,
  envLift = 1,
): void {
  ;(showroomLights.sunDir.value as T.Vector3).copy(dir)
  ;(showroomLights.sunColor.value as T.Vector3).set(sunCol.r, sunCol.g, sunCol.b)
  // Scale sky rim colour gently by twilight weight plus a subtle baseline overhead ambient tint.
  const w = 0.25 + 0.75 * Math.min(1, Math.max(0, twilightWeight))
  ;(showroomLights.skyRimColor.value as T.Vector3).set(skyCol.r * w, skyCol.g * w, skyCol.b * w)
  showroomLights.envLift.value = Number.isFinite(envLift) && envLift > 0 ? envLift : 1
}
