/**
 * Headlights light dark ground (#715). The owner, 15 December 2026, on the dark-world night card:
 * "Both" — dark rock returns more of the lamps' light so there is a visible pool ahead, and open
 * ground gets a small visible minimum. This is the first half.
 *
 * Lamp light on a surface is its reflectance times the light. Volcanic basalt and black glass reflect a
 * few percent, so at the shipped night level a headlight left almost no visible pool on Volcanic, and
 * the world's display grade crushed what there was. Here the lamps alone see every surface as reflecting
 * at least `light.headlightDarkGround`: on darker surfaces their light is raised in proportion, capped.
 * It reads the surface's own colour, never a world's name, and it changes only the lamps' light, so the
 * unlit night stays exactly as dark. The player's spot lights apply it per pixel (headlightSpot.ts);
 * other vehicles' ground pools apply it to the ground tint on the CPU (pools.ts).
 *
 * Plain numbers and the registry only, so both share one definition and the tests read it.
 */
import type { Material } from 'three/webgpu'
import { defineParam } from '../../../shared/params'

/** The least reflectance the headlights see on any surface, as luminance (0 turns the lift off). */
export const headlightDarkGround = defineParam({
  id: 'light.headlightDarkGround', label: 'Headlights on dark ground: least reflectance the lamps see', group: 'Light', scope: 'client',
  default: 0.12, min: 0, max: 0.5, step: 0.01,
})
/** The most the lamps' light is raised on the darkest surface, so a black decal does not glow. */
export const LAMP_DARK_GAIN_MAX = 8

/**
 * Headlights light this material as dark as it is painted, because it is no ground (#1065): the lift turned an animal's
 * pupils, nose and mouth as grey as a road. Mark it before its first draw; the shader is built without the lift. The
 * mark is the material's own property, as `curved` is (curve.ts), because three reads those into the program's key and
 * does not read `userData`: a road that is otherwise the same can never be handed the animal's shader, nor the animal
 * the road's. A clone has neither the mark nor the key, and is marked again if it is an animal too.
 */
export function lampsAsPainted<M extends Material>(material: M): M {
  return Object.assign(material, { lampsAsPainted: true })
}

/** How much the lamps' light is raised on a surface of reflectance luminance `albedo`: 1 on ordinary ground. */
export function lampGroundGain(albedo: number, least: number): number {
  if (!(least > 0)) return 1
  const gain = least / Math.max(albedo, 1e-4)
  return gain < 1 ? 1 : gain > LAMP_DARK_GAIN_MAX ? LAMP_DARK_GAIN_MAX : gain
}
