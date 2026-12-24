/**
 * Craft lights and finishes use uniforms. The hull family applies when building
 * an Opal encounter or study, before its envelope and its anchors are measured.
 */
import { defineParam, params } from '../../../../shared/params'
import { uniform } from 'three/tsl'

function live(id: string, label: string, value: number, min: number, max: number, step: number) {
  const param = defineParam<number>({ id, label, group: 'UFO Studies', scope: 'client', default: value, min, max, step })
  return { param, uniform: uniform(param.value) }
}

export const opalHull = defineParam<number>({
  id: 'ufo.opalHull', label: 'Opal hull (next build)', scope: 'client', group: 'UFO Studies',
  default: 0, min: 0, max: 3, step: 1, choices: [0, 1, 2, 3],
})
const study = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('study1065')
if (study && /^[0-3]$/.test(study)) opalHull.value = Number(study)

export const ufoParams = {
  glowIntensity: live('ufo.glowIntensity', 'Craft light brightness', 2.2, 0, 6, 0.05),
  haloReach: live('ufo.haloReach', 'Light halo reach (times core)', 6, 2, 14, 0.5),
  lightBrightness: live('ufo.lightBrightness', 'Pure light body brightness', 1, 0, 3, 0.05),
  surfaceFinish: live('ufo.surfaceFinish', 'Surface grazing highlights and machining', 1, 0, 2, 0.05),
  stoneRelief: live('ufo.stoneRelief', 'Weathered stone relief', 1, 0, 3, 0.05),
  liquidRipple: live('ufo.liquidRipple', 'Liquid metal ripple', 1, 0, 3, 0.05),
  cloudDensity: live('ufo.cloudDensity', 'Cloud ship cloud density', 1, 0, 2, 0.05),
  mistLook: live('ufo.mistLook', 'Hull mist look: 1 pouring sheet, 2 cloud shelf, 3 faint breath', 1, 1, 3, 1),
  mistRate: live('ufo.mistRate', 'Hull mist amount', 1, 0, 2, 0.05),
  mistFall: live('ufo.mistFall', 'Hull mist fall speed', 1, 0.2, 3, 0.05),
  mistOpacity: live('ufo.mistOpacity', 'Hull mist opacity', 0.32, 0, 1, 0.01),
  tendrilSway: live('ufo.tendrilSway', 'Jellyfish tendril sway', 1, 0, 3, 0.05),
} as const

export const UFO_PARAM_IDS: readonly string[] = Object.values(ufoParams).map(l => l.param.def.id)

params.onChange((id, value) => {
  for (const l of Object.values(ufoParams)) if (l.param.def.id === id && typeof value === 'number') l.uniform.value = value
})
