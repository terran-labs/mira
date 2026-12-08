import { airAt, atmoLive } from '../world/sky/planetaryAtmo'
import { skyAtmoHeight } from '../world/sky/skyParams'
import { atmosphereValue } from '../world/weather/params'

const shape = { radius: 0, height: 720 }
/** Same exponential scale height as the sky. Radius does not enter the vertical column. */
export function atmoDensity(altitude: number, surfaceAir: number, shellHeight = 720): number {
  if (!Number.isFinite(surfaceAir) || surfaceAir <= 0 || !(shellHeight > 0) || !Number.isFinite(shellHeight) || Number.isNaN(altitude)) return 0
  shape.height = shellHeight
  return altitude <= 0 ? surfaceAir : surfaceAir * airAt(altitude, shape)
}

/** Disabling the sky shader never disables the listener's air column. */
export const atmoAirDensityNow = (altitude: number): number =>
  atmoDensity(altitude, atmosphereValue(), atmoLive.on ? atmoLive.height : skyAtmoHeight.value)

/** Pressure relative to the surface mix. Dense air cannot amplify the authored gain. */
export const airGain = (density: number): number => Number.isFinite(density) && density > 1e-4 ? Math.min(1, density) : 0
export const airCutoff = (gain: number): number => 320 + (20000 - 320) * gain
export const hullRoarShare = (gain: number): number => .22 + .78 * gain
export const hullRoarCutoff = (gain: number, engineCutoff: number): number => 240 + (engineCutoff - 240) * gain

/** The local engine uses its own load-dependent cutoff; a fully powered jet is the reference here. */
export function atmoAcousticState(density: number, engineCutoff = 3850) {
  density = Number.isFinite(density) ? Math.max(0, density) : 0
  const gain = airGain(density)
  return { density, airGain: gain, airCutoff: airCutoff(gain), hullRoarShare: hullRoarShare(gain),
    hullRoarCutoff: hullRoarCutoff(gain, Number.isFinite(engineCutoff) ? Math.max(0, Math.min(20000, engineCutoff)) : 240) }
}
