/**
 * UFO Studies knobs on the parameter registry (shared/params.ts). Client scope: these shape
 * the lab only. Nothing in the game imports this file. If craft enter worlds later, the ones
 * a room must agree on (encounter period and chance) move to world scope.
 */
import { defineParam } from '../../../../shared/params'

const group = 'UFO Studies'

export const ufoHoverAltitude = defineParam<number>({ id: 'ufo.hoverAltitude', label: 'Hover height above ground (m)', group, scope: 'client', default: 42, min: 6, max: 400, step: 1 })
export const ufoHoverDistance = defineParam<number>({ id: 'ufo.hoverDistance', label: 'Hover distance from the observer (m)', group, scope: 'client', default: 150, min: 30, max: 600, step: 5 })
export const ufoMaterialiseSeconds = defineParam<number>({ id: 'ufo.materialiseSeconds', label: 'Materialise time (s)', group, scope: 'client', default: 3.4, min: 0.4, max: 12, step: 0.1 })
export const ufoDepartSeconds = defineParam<number>({ id: 'ufo.departSeconds', label: 'Departure time (s)', group, scope: 'client', default: 2.6, min: 0.3, max: 12, step: 0.1 })
export const ufoCruiseSpeed = defineParam<number>({ id: 'ufo.cruiseSpeed', label: 'Low cruise speed over the horizon (m/s)', group, scope: 'client', default: 14, min: 2, max: 80, step: 1 })
export const ufoPlungeSpeed = defineParam<number>({ id: 'ufo.plungeSpeed', label: 'Plunge speed from altitude (m/s)', group, scope: 'client', default: 2200, min: 200, max: 8000, step: 50 })
export const ufoPlungeHeight = defineParam<number>({ id: 'ufo.plungeHeight', label: 'Plunge start height (m)', group, scope: 'client', default: 3000, min: 300, max: 12000, step: 100 })
export const ufoIdleSeconds = defineParam<number>({ id: 'ufo.idleSeconds', label: 'Idle time (s)', group, scope: 'client', default: 26, min: 4, max: 600, step: 1 })
export const ufoActChance = defineParam<number>({ id: 'ufo.actChance', label: 'Chance an encounter does something', group, scope: 'client', default: 0.6, min: 0, max: 1, step: 0.05 })
export const ufoEncounterMinutes = defineParam<number>({ id: 'ufo.encounterMinutes', label: 'Encounter slot length (min)', group, scope: 'client', default: 15, min: 1, max: 240, step: 1 })
export const ufoEncounterChance = defineParam<number>({ id: 'ufo.encounterChance', label: 'Chance a slot holds an encounter', group, scope: 'client', default: 0.3, min: 0, max: 1, step: 0.05 })
export const ufoBeamLift = defineParam<number>({ id: 'ufo.beamLift', label: 'Tractor beam lift (m)', group, scope: 'client', default: 1.2, min: 0.2, max: 6, step: 0.1 })
export const ufoBeamSeconds = defineParam<number>({ id: 'ufo.beamSeconds', label: 'Tractor beam hold (s)', group, scope: 'client', default: 4, min: 1, max: 12, step: 0.5 })
export const ufoBeamStrength = defineParam<number>({ id: 'ufo.beamStrength', label: 'Tractor beam pull (times weight)', group, scope: 'client', default: 1.25, min: 0.5, max: 3, step: 0.05 })
export const ufoBeamRadius = defineParam<number>({ id: 'ufo.beamRadius', label: 'Tractor beam radius at the ground (m)', group, scope: 'client', default: 4.5, min: 1.5, max: 14, step: 0.25 })
