/**
 * Opt-in capture-only rendering limits for offline 4K filming (#620).
 *
 * Every control defaults to `0` (inactive) on all channels so ordinary play (Ultra, High,
 * Medium, automatic quality scaling, initial load, WGSL shaders, and GPU pipelines) stays
 * bit-for-bit identical when capture mode is off.
 *
 * Call `applyCaptureLimits(...)` before filming and `restoreCaptureLimits()` when leaving
 * capture mode so all prior rendering and auto-quality settings return cleanly.
 */
import { defineParam, params, type ParamValue } from '../../shared/params'

/** Maximum far-object visibility reach override (metres) permitted in capture mode. */
export const CAPTURE_FAR_OBJECTS_MAX = 4000
/** Maximum sun-shadow cascade reach override (metres) permitted in capture mode. */
export const CAPTURE_SHADOW_FAR_MAX = 2400
/** Minimum active sun-shadow cascade reach override (metres). */
export const CAPTURE_SHADOW_FAR_MIN = 200
/** Ordinary desktop Ultra grass treadmill drawn edge (`176 * 0.8 * 0.5 * 0.95 = 66.88 m`). */
export const NORMAL_GRASS_DRAWN_REACH = 176 * 0.8 * 0.5 * 0.95
/** Maximum ground-cover reach override (metres) permitted in capture mode (bounds treadmill <= 480 cells). */
export const CAPTURE_GROUND_COVER_MAX = 180
/** Hard upper cell count per side for expanded capture ground-cover treadmills. */
export const CAPTURE_GROUND_COVER_MAX_GRID = 480

/** Opt-in far-object visibility override in metres (0 = normal tier limits). */
export const captureFarObjects = defineParam({
  id: 'capture.farObjects',
  label: 'Capture far-object reach (m, 0 off)',
  group: 'Graphics',
  scope: 'client',
  default: 0,
  min: 0,
  max: CAPTURE_FAR_OBJECTS_MAX,
  step: 50,
})

/** Opt-in sun-shadow cascade far distance override in metres (0 = normal 1000 m cap). */
export const captureShadowFar = defineParam({
  id: 'capture.shadowFar',
  label: 'Capture sun-shadow reach (m, 0 off)',
  group: 'Graphics',
  scope: 'client',
  default: 0,
  min: 0,
  max: CAPTURE_SHADOW_FAR_MAX,
  step: 50,
})

/** Opt-in ground-cover drawn reach override in metres (0 = normal ~67 m grass treadmill). */
export const captureGroundCoverReach = defineParam({
  id: 'capture.groundCoverReach',
  label: 'Capture ground-cover reach (m, 0 off)',
  group: 'Graphics',
  scope: 'client',
  default: 0,
  min: 0,
  max: CAPTURE_GROUND_COVER_MAX,
  step: 5,
})

/** Opt-in volumetric cloud resolution scale override (0 = normal tier scale up to 0.5; up to 1.0 full res). */
export const captureCloudScale = defineParam({
  id: 'capture.cloudScale',
  label: 'Capture cloud resolution scale (0 off)',
  group: 'Graphics',
  scope: 'client',
  default: 0,
  min: 0,
  max: 1,
  step: 0.05,
})

/** Opt-in ambient-occlusion and prepass resolution scale override (0 = normal 0.5 half res; up to 1.0 full res). */
export const captureAoScale = defineParam({
  id: 'capture.aoScale',
  label: 'Capture AO resolution scale (0 off)',
  group: 'Graphics',
  scope: 'client',
  default: 0,
  min: 0,
  max: 1,
  step: 0.05,
})

export interface CaptureLimitsInput {
  farObjects: number
  shadowFar: number
  groundCoverReach: number
  cloudScale: number
  aoScale: number
}

export interface CaptureLimitsState extends CaptureLimitsInput {
  active: boolean
}

/** Recommended offline 4K filming preset lifting all five Ultra caps cleanly. */
export const CAPTURE_4K_PRESET: Readonly<CaptureLimitsInput> = {
  farObjects: 2400,
  shadowFar: 1600,
  groundCoverReach: 130,
  cloudScale: 1,
  aoScale: 1,
}

const CAPTURE_PARAM_IDS = [
  captureFarObjects.def.id,
  captureShadowFar.def.id,
  captureGroundCoverReach.def.id,
  captureCloudScale.def.id,
  captureAoScale.def.id,
] as const

const finitePositive = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0)

/** True when any capture-only rendering limit is currently active (> 0). */
export function isCaptureLimitsActive(): boolean {
  return finitePositive(captureFarObjects.value) > 0
    || finitePositive(captureShadowFar.value) > 0
    || finitePositive(captureGroundCoverReach.value) > 0
    || finitePositive(captureCloudScale.value) > 0
    || finitePositive(captureAoScale.value) > 0
}

/** Snapshot of all capture-only limit values for diagnostics and tests. */
export function captureLimitsState(): CaptureLimitsState {
  const farObjects = finitePositive(captureFarObjects.value)
  const shadowFar = finitePositive(captureShadowFar.value)
  const groundCoverReach = finitePositive(captureGroundCoverReach.value)
  const cloudScale = finitePositive(captureCloudScale.value)
  const aoScale = finitePositive(captureAoScale.value)
  return {
    active: farObjects > 0 || shadowFar > 0 || groundCoverReach > 0 || cloudScale > 0 || aoScale > 0,
    farObjects,
    shadowFar,
    groundCoverReach,
    cloudScale,
    aoScale,
  }
}

/**
 * Effective far-object draw distance for a subsystem with ordinary cap `normalCap`.
 * Returns exact `Math.min(normalCap, qualityDrawDistance)` while `capture.farObjects` is 0.
 */
export function effectiveFarObjectCap(normalCap: number, qualityDrawDistance: number): number {
  const cap = finitePositive(captureFarObjects.value)
  if (cap <= 0) return Math.min(normalCap, qualityDrawDistance)
  return Math.max(normalCap, Math.min(CAPTURE_FAR_OBJECTS_MAX, cap))
}

/**
 * Effective upper clamp for subsystems that enforce an internal ceiling (e.g. 900 m Grottos/SeaCaves).
 * Returns exact `normalCeiling` while `capture.farObjects` is 0.
 */
export function effectiveSubsystemCeiling(normalCeiling: number): number {
  const cap = finitePositive(captureFarObjects.value)
  if (cap <= 0) return normalCeiling
  return Math.max(normalCeiling, Math.min(CAPTURE_FAR_OBJECTS_MAX, cap))
}

/**
 * Effective sun-shadow cascade reach in metres.
 * Returns exact `defaultFar` (1000 m) while `capture.shadowFar` is 0.
 */
export function effectiveShadowFar(defaultFar = 1000): number {
  const cap = finitePositive(captureShadowFar.value)
  if (cap <= 0) return defaultFar
  return Math.max(CAPTURE_SHADOW_FAR_MIN, Math.min(CAPTURE_SHADOW_FAR_MAX, cap))
}

/**
 * Effective treadmill grid dimension `n` for a non-mote ground-cover layer.
 * Returns exact `baseN` while `capture.groundCoverReach` is 0.
 */
export function effectiveGroundCoverGridN(baseN: number, spacing: number, block = 8): number {
  const reach = finitePositive(captureGroundCoverReach.value)
  if (reach <= 0 || !(spacing > 0) || !(baseN > 0)) return baseN
  const clampedReach = Math.min(CAPTURE_GROUND_COVER_MAX, reach)
  const mult = clampedReach / NORMAL_GRASS_DRAWN_REACH
  if (mult <= 1) return baseN
  const scaled = Math.ceil((baseN * mult) / block) * block
  return Math.min(CAPTURE_GROUND_COVER_MAX_GRID, Math.max(baseN, scaled))
}

/**
 * Effective volumetric cloud resolution scale for live rendering (`!preset && !cloudsKept`).
 * Returns exact `normalScale` while `capture.cloudScale` is 0.
 */
export function effectiveCloudScale(normalScale: number): number {
  const cap = finitePositive(captureCloudScale.value)
  if (cap <= 0) return normalScale
  return Math.max(0.25, Math.min(1, Math.round(cap * 20) / 20))
}

/**
 * Effective prepass / ambient occlusion resolution scale for live rendering (`!preset`).
 * Returns exact `0.5` while `capture.aoScale` is 0.
 */
export function effectiveAoScale(): number {
  const cap = finitePositive(captureAoScale.value)
  if (cap <= 0) return 0.5
  return Math.max(0.5, Math.min(1, Math.round(cap * 20) / 20))
}

let savedBeforeCapture: Map<string, ParamValue> | null = null

/**
 * Activate capture-only rendering limits, snapshotting prior values on first entry so
 * `restoreCaptureLimits()` cleanly restores ordinary play and automatic quality scaling.
 */
export function applyCaptureLimits(
  overrides: Partial<CaptureLimitsInput> = CAPTURE_4K_PRESET,
  options: { pauseAutoQuality?: boolean } = {},
): CaptureLimitsState {
  const pauseAuto = options.pauseAutoQuality !== false
  if (!savedBeforeCapture) {
    savedBeforeCapture = new Map<string, ParamValue>()
    for (const id of CAPTURE_PARAM_IDS) {
      const p = params.get(id)
      if (p) savedBeforeCapture.set(id, p.value)
    }
    if (pauseAuto) {
      const autoParam = params.get('gfx.auto')
      if (autoParam) savedBeforeCapture.set('gfx.auto', autoParam.value)
    }
  }
  if (pauseAuto && params.get('gfx.auto')) {
    params.set('gfx.auto', false)
  }
  if (overrides.farObjects !== undefined) params.set(captureFarObjects.def.id, overrides.farObjects)
  if (overrides.shadowFar !== undefined) params.set(captureShadowFar.def.id, overrides.shadowFar)
  if (overrides.groundCoverReach !== undefined) params.set(captureGroundCoverReach.def.id, overrides.groundCoverReach)
  if (overrides.cloudScale !== undefined) params.set(captureCloudScale.def.id, overrides.cloudScale)
  if (overrides.aoScale !== undefined) params.set(captureAoScale.def.id, overrides.aoScale)
  return captureLimitsState()
}

/**
 * Leave capture mode and restore every snapshotted parameter (or reset all `capture.*`
 * overrides back to `0` if called without a prior `applyCaptureLimits`).
 */
export function restoreCaptureLimits(): CaptureLimitsState {
  if (savedBeforeCapture) {
    const restore = savedBeforeCapture
    savedBeforeCapture = null
    for (const [id, value] of restore) {
      if (params.get(id)) params.set(id, value)
    }
  } else {
    for (const id of CAPTURE_PARAM_IDS) {
      if (params.get(id)) params.set(id, 0)
    }
  }
  return captureLimitsState()
}
