/**
 * Client-scoped parameters and compile-time gating for 2-Cascade Toroidal DDGI outdoor GI (#1339).
 *
 * Kept in a leaf module with zero renderer or material imports so `core/quality.ts`,
 * `fx/gi/ToroidalDDGI.ts`, `fx/gi/ddgiNodes.ts`, terrain, architecture, and vehicle shaders
 * share one authoritative state with zero circular dependencies and zero beta/prod divergence.
 */
import { defineParam } from '../../../shared/params'
import { flashSwitches } from '../../core/flashSwitches'

/**
 * Realtime 2-cascade toroidal DDGI outdoor global illumination.
 * Quality-preset owned in `core/quality.ts`: ON for Desktop High/Cinematic/Ultra (level >= 3),
 * OFF on Desktop Minimal/Low/Medium and across Mobile levels so phones pay 0.0 ms and compile
 * zero DDGI shader code. Override for a visit via `?ddgi=0` or `?ddgi=1`.
 */
export const gfxDdgi = defineParam<number>({
  id: 'gfx.ddgi',
  label: 'Realtime outdoor GI (toroidal DDGI)',
  group: 'Graphics',
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/** Global multiplier on DDGI indirect diffuse bounce intensity (0..2). */
export const ddgiIntensity = defineParam<number>({
  id: 'gfx.ddgiIntensity',
  label: 'Outdoor GI bounce intensity',
  group: 'Graphics',
  scope: 'client',
  default: 1.0,
  min: 0,
  max: 2,
  step: 0.05,
})

/**
 * Whether DDGI shader code should be compiled into world/vehicle materials right now.
 * Returns `false` when `?ddgi=0` is active or `gfx.ddgi < 0.5` (including Mobile Medium / Low /
 * Minimal), guaranteeing zero compiled DDGI instructions and zero storage buffer bindings.
 * `value` is another level's `gfx.ddgi`, for a graph prepared before that level is entered.
 */
export function ddgiCompiledEnabled(value = gfxDdgi.value): boolean {
  if (flashSwitches.ddgi0) return false
  if (flashSwitches.ddgi1) return true
  return value >= 0.5
}
