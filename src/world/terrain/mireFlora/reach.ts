import { biomeFloraReach, mireFloraReach } from '../../../../shared/params'
import {
  levelNumber,
  presetCell,
  qualityLevel,
  resolvedQualityProfile,
  type QualityLevel,
  type QualityProfile,
} from '../../../core/quality'

// Keep the shoreline flowers and the taller stands in the same band of mist.
export const MIRE_PHONE_REACH = 160
export const MIRE_DESKTOP_REACH = 280
/** Outer share of far reach over which glowing and distant flora smoothly fade out (#2108). */
export const FLORA_OUTER_FADE_FRACTION = 0.22

/**
 * Smooth outer distance falloff over the outer `fadeFraction` of `reach` (default 22%).
 * Returns 1 inside `reach * (1 - fadeFraction)`, smoothly eases via cubic Hermite to 0 at `reach`,
 * and guarantees finite outputs in [0, 1] with zero NaN or negative values.
 */
export function outerDistanceFade(
  distance: number,
  reach: number,
  fadeFraction = FLORA_OUTER_FADE_FRACTION,
): number {
  if (!Number.isFinite(distance) || !Number.isFinite(reach) || !(reach > 0)) return 0
  if (distance <= 0) return 1
  if (distance >= reach) return 0
  const band = Math.max(1e-4, Math.min(0.95, Number.isFinite(fadeFraction) ? fadeFraction : FLORA_OUTER_FADE_FRACTION))
  const start = reach * (1 - band)
  if (distance <= start) return 1
  const t = Math.max(0, Math.min(1, (distance - start) / (reach - start)))
  return 1 - t * t * (3 - 2 * t)
}

/**
 * Active Mire glowing flora far reach in metres for the active quality profile and level (#2108).
 * Mobile profiles and Desktop Minimal/Low/Medium stay strictly at MIRE_PHONE_REACH (160 m).
 * Desktop High / Cinematic / Ultra read `flora.mireReach` (400 / 620 / 760 m) from PRESET_TABLE.
 */
export function resolvedMireReach(
  profile: QualityProfile = resolvedQualityProfile(),
  level: QualityLevel = levelNumber(qualityLevel.value),
  paramValue = mireFloraReach.value,
): number {
  const safeParam = Number.isFinite(paramValue) && paramValue > 0 ? paramValue : MIRE_PHONE_REACH
  if (profile === 'mobile' || level <= 2) return Math.min(safeParam, MIRE_PHONE_REACH)
  if (safeParam === mireFloraReach.def.default) {
    const preset = Number(presetCell(mireFloraReach.def.id, level, profile))
    if (Number.isFinite(preset) && preset > 0) return preset
  }
  return safeParam
}

/**
 * Active biome flora draw-distance multiplier (`flora.biomeReach`, #2108).
 * Mobile profiles and Desktop Minimal/Low/Medium remain strictly at 1.0 (zero extra draws or triangles).
 * Desktop High / Cinematic / Ultra scale cleanly from PRESET_TABLE (1.3 / 1.65 / 2.0).
 */
export function resolvedBiomeReach(
  profile: QualityProfile = resolvedQualityProfile(),
  level: QualityLevel = levelNumber(qualityLevel.value),
  paramValue = biomeFloraReach.value,
): number {
  const safeParam = Number.isFinite(paramValue) && paramValue > 0 ? paramValue : 1
  if (profile === 'mobile' || level <= 2) return Math.min(safeParam, 1)
  if (safeParam === biomeFloraReach.def.default) {
    const preset = Number(presetCell(biomeFloraReach.def.id, level, profile))
    if (Number.isFinite(preset) && preset > 0) return preset
  }
  return safeParam
}
