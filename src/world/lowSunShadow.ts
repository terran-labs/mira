import { defineParam } from '../../shared/params'
import { MathUtils, Vector3 } from 'three/webgpu'

const clientLight = { group: 'Light', scope: 'client' } as const
export const lowSunShadow = defineParam({ ...clientLight, id: 'light.lowSunShadow', label: 'Stabilize low sun shadows', default: true })
export const shadowFloor = defineParam({ ...clientLight, id: 'light.shadowFloor', label: 'Minimum shadow pitch (degrees)', default: 10, min: 1, max: 45, step: 0.5 })
export const fadeStart = defineParam({ ...clientLight, id: 'light.shadowFadeStart', label: 'Shadow fade start (degrees)', default: 1, min: 0, max: 5, step: 0.1 })
export const fadeEnd = defineParam({ ...clientLight, id: 'light.shadowFadeEnd', label: 'Shadow fade end (degrees)', default: 8, min: 6, max: 25, step: 0.1 })
export const grazingBias = defineParam({ ...clientLight, id: 'light.shadowGrazingBias', label: 'Extra normal bias at grazing angles', default: 1, min: 0, max: 3, step: 0.1 })

let cachedFloorDeg = NaN
let cachedTanFloor = 0
let cachedStartDeg = NaN
let cachedSinStart = 0
let cachedEndDeg = NaN
let cachedSinEnd = 0

/** Unit vector toward the light that casts the shadows now: the sun, or the night's light. Written by Environment. */
export const shadowLight = new Vector3(0, 1, 0)

export function casterHeight(height: number, horizontal: number, floor: number) {
  const safeFloor = Number.isFinite(floor) ? MathUtils.clamp(floor, 0, 89) : 10
  if (safeFloor !== cachedFloorDeg) {
    cachedFloorDeg = safeFloor
    cachedTanFloor = Math.tan(MathUtils.degToRad(safeFloor))
  }
  const safeHoriz = Number.isFinite(horizontal) && horizontal > 0 ? horizontal : 0
  const minHeight = safeHoriz * cachedTanFloor
  if (!Number.isFinite(height)) return minHeight
  return height > minHeight ? height : minHeight
}

export function sunShadowFade(sunY: number) {
  if (!Number.isFinite(sunY)) return 0
  const sDeg = fadeStart.value
  if (sDeg !== cachedStartDeg) {
    cachedStartDeg = sDeg
    cachedSinStart = Math.sin(MathUtils.degToRad(sDeg))
  }
  const eDeg = fadeEnd.value
  if (eDeg !== cachedEndDeg) {
    cachedEndDeg = eDeg
    cachedSinEnd = Math.sin(MathUtils.degToRad(eDeg))
  }
  if (cachedSinEnd <= cachedSinStart) return sunY >= cachedSinEnd ? 1 : 0
  return MathUtils.smoothstep(sunY, cachedSinStart, cachedSinEnd)
}

// CSM places the near side of the view frustum one lightMargin ahead of the
// camera. The cascade's width bounds the frustum diameter in every direction.
export function cascadeFar(far: number, width: number, margin: number, grazing: number) {
  const safeFar = Number.isFinite(far) && far > 0 ? far : 0
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0
  const safeMargin = Number.isFinite(margin) && margin > 0 ? margin : 0
  const g = Number.isFinite(grazing) ? MathUtils.clamp(grazing, 0, 1) : 0
  return MathUtils.lerp(safeFar, Math.min(safeFar, safeWidth + safeMargin + 1), g)
}

export function cascadeNormalBias(texel: number, grazing: number) {
  const g = Number.isFinite(grazing) ? MathUtils.clamp(grazing, 0, 1) : 0
  const t = Number.isFinite(texel) && texel > 0 ? texel : 0
  return Math.max(0.02, t * 1.5) * (1 + g * grazingBias.value)
}
