import { defineParam } from '../../shared/params'
import { MathUtils } from 'three/webgpu'

const clientLight = { group: 'Light', scope: 'client' } as const
export const lowSunShadow = defineParam({ ...clientLight, id: 'light.lowSunShadow', label: 'Stabilize low sun shadows', default: false, betaDefault: true })
export const shadowFloor = defineParam({ ...clientLight, id: 'light.shadowFloor', label: 'Minimum shadow pitch (degrees)', default: 10, min: 1, max: 45, step: 0.5 })
export const fadeStart = defineParam({ ...clientLight, id: 'light.shadowFadeStart', label: 'Shadow fade start (degrees)', default: 1, min: 0, max: 5, step: 0.1 })
export const fadeEnd = defineParam({ ...clientLight, id: 'light.shadowFadeEnd', label: 'Shadow fade end (degrees)', default: 8, min: 6, max: 25, step: 0.1 })
export const grazingBias = defineParam({ ...clientLight, id: 'light.shadowGrazingBias', label: 'Extra normal bias at grazing angles', default: 1, min: 0, max: 3, step: 0.1 })

export function casterHeight(height: number, horizontal: number, floor: number) {
  return Math.max(height, horizontal * Math.tan(MathUtils.degToRad(floor)))
}

export function sunShadowFade(sunY: number) {
  return MathUtils.smoothstep(sunY, Math.sin(MathUtils.degToRad(fadeStart.value)), Math.sin(MathUtils.degToRad(fadeEnd.value)))
}

// CSM places the near side of the view frustum one lightMargin ahead of the
// camera. The cascade's width bounds the frustum diameter in every direction.
export function cascadeFar(far: number, width: number, margin: number, grazing: number) {
  return MathUtils.lerp(far, Math.min(far, width + margin + 1), grazing)
}

export function cascadeNormalBias(texel: number, grazing: number) {
  return Math.max(0.02, texel * 1.5) * (1 + grazing * grazingBias.value)
}
