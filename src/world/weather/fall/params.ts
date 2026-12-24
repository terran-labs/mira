/** The settings of falling weather (#954). All client scope: a look and a sound on this screen, nothing shared. */
import { defineParam } from '../../../../shared/params'

const group = 'Weather', scope = 'client' as const

/**
 * What falls from the sky, off by default. 0 is the game without it: no mesh, no material, no sound node.
 * 1 separate flakes, 2 flakes and far curtains, 3 the same arriving in squalls. Read when the effect is
 * built, and a change is built behind the settings veil.
 */
export const weatherFall = defineParam<number>({
  id: 'weather.fall', label: 'Falling snow, rain and ash: 0 off, 1 flakes, 2 flakes and curtains, 3 squalls (preview)',
  group, scope, default: 0, min: 0, max: 3, step: 1, deferred: true,
})

/** How many are drawn, and how many far curtains. Each quality level sets them (PRESET_TABLE); the defaults are Ultra's. */
export const fallCount = defineParam<number>({
  id: 'weather.fallCount', label: 'Falling weather: flakes drawn', group, scope, default: 14000, min: 0, max: 16000, step: 100,
})
export const fallVeils = defineParam<number>({
  id: 'weather.fallVeils', label: 'Falling weather: far curtains drawn', group, scope, default: 24, min: 0, max: 32, step: 1,
})

/** For films and comparisons: holds the fall at this strength whatever the weather. Below 0 it follows the weather. */
export const fallHold = defineParam<number>({
  id: 'weather.fallHold', label: 'Falling weather: hold at this strength (below 0 follows the weather)', group, scope,
  default: -1, min: -1, max: 1, step: 0.05,
})

export const fallSize = defineParam<number>({
  id: 'weather.fallSize', label: 'Falling weather: size', group, scope, default: 1, min: 0.3, max: 3, step: 0.05,
})
export const fallSpeed = defineParam<number>({
  id: 'weather.fallSpeed', label: 'Falling weather: speed', group, scope, default: 1, min: 0.2, max: 3, step: 0.05,
})
export const fallStreak = defineParam<number>({
  id: 'weather.fallStreak', label: 'Falling weather: streaking with speed', group, scope, default: 1, min: 0, max: 3, step: 0.05,
})
export const fallOpacity = defineParam<number>({
  id: 'weather.fallOpacity', label: 'Falling weather: how solid', group, scope, default: 1, min: 0, max: 2, step: 0.05,
})
export const fallVeilOpacity = defineParam<number>({
  id: 'weather.fallVeilOpacity', label: 'Falling weather: how solid the far curtains are', group, scope, default: 1, min: 0, max: 3, step: 0.05,
})
/** Squalls: how far the air clears between gusts, 0 not at all to 1 wholly, and the metres from one to the next. */
export const fallSquall = defineParam<number>({
  id: 'weather.fallSquall', label: 'Falling weather: how far it clears between squalls', group, scope, default: 0.8, min: 0, max: 1, step: 0.05,
})
export const fallSquallLength = defineParam<number>({
  id: 'weather.fallSquallLength', label: 'Falling weather: distance between squalls (m)', group, scope, default: 90, min: 30, max: 400, step: 10,
})
export const fallVolume = defineParam<number>({
  id: 'weather.fallVolume', label: 'Falling weather: volume', group, scope, default: 1, min: 0, max: 2, step: 0.05,
})
