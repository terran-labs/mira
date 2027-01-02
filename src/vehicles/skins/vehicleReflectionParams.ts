/**
 * Client parameters for fleet-wide vehicle reflections (#2105).
 * Kept dependency-free so `src/core/quality.ts` can register `PRESET_TABLE` rows
 * without circular imports.
 */
import { defineParam } from '../../../shared/params'

/** Active reflection prototype mode (0 baseline, 1 brushed+horizon, 2 local probe, 3 probe+SSR). */
export const vehicleReflections = defineParam<number>({
  id: 'gfx.vehicleReflections',
  label: 'Vehicle reflections: 0 baseline, 1 brushed+horizon, 2 local probe, 3 probe+SSR',
  group: 'Graphics',
  scope: 'client',
  default: 0,
  min: 0,
  max: 3,
  step: 1,
})

/** Quality-gated local CubeCamera reflection probe (Desktop High/Cinematic/Ultra, ?vehicleProbe=0|1). */
export const vehicleProbe = defineParam<number>({
  id: 'gfx.vehicleProbe',
  label: 'Local vehicle reflection probe',
  group: 'Graphics',
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})
