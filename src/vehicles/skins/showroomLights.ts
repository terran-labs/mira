/**
 * Shared render-group lighting uniforms for vehicle showroom metallic micro-flake glints
 * and twilight sky-rim readability (#549, #551). Updated once per frame from Environment.ts
 * with zero per-material uniform churn and zero circular imports.
 */
import * as T from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'

export const showroomLights = {
  /** World-space key light direction (unit vector). */
  sunDir: uniform(new T.Vector3(0.4, 0.8, 0.4)).setGroup(renderGroup),
  /** Linear direct key light colour. */
  sunColor: uniform(new T.Vector3(1, 1, 1)).setGroup(renderGroup),
  /** Twilight-weighted upper sky rim colour. */
  skyRimColor: uniform(new T.Vector3(0.2, 0.25, 0.35)).setGroup(renderGroup),
}

export function updateShowroomLightUniforms(
  dir: T.Vector3,
  sunCol: T.Color,
  skyCol: T.Color,
  twilightWeight: number,
): void {
  ;(showroomLights.sunDir.value as T.Vector3).copy(dir)
  ;(showroomLights.sunColor.value as T.Vector3).set(sunCol.r, sunCol.g, sunCol.b)
  // Scale sky rim colour gently by twilight weight plus a subtle baseline overhead ambient tint.
  const w = 0.25 + 0.75 * Math.min(1, Math.max(0, twilightWeight))
  ;(showroomLights.skyRimColor.value as T.Vector3).set(skyCol.r * w, skyCol.g * w, skyCol.b * w)
}
