import { defineParam } from '../../shared/params'
import { qualityLevel } from '../core/quality'
import { LOOK_GLACIAL } from './terrain/glacialFields'
import { LOOK_ALPINE } from './terrain/settings'

const scatter = defineParam({
  id: 'light.coldAir', label: 'Cold air glow', group: 'Light', scope: 'client',
  default: 1, min: 0, max: 2, step: .05,
})

/** Keep the same light sources as quality changes. Minimal and Low skip the effect. */
export function coldAirGain(): number {
  const level = qualityLevel.value
  return level < 2 ? 0 : scatter.value * (level === 2 ? .7 : 1)
}

/** Daytime running lights and submerged lenses do not light the air. */
export function coldLampGain(look: number | undefined, night: number, brightness: number, depth: number): number {
  if (depth > 0 || (look !== LOOK_GLACIAL && look !== LOOK_ALPINE)) return 0
  return coldAirGain() * night * Math.min(1, brightness * 8)
}
