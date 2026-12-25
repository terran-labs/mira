/**
 * Settings for the Chime's ash plates (issue 1095). None changes what a plate writes, which is
 * fixed by the world's seed and the notes. The two that place, remove or tilt solid glass belong
 * to the world, so one player never drives through a plate another runs into; server/room.ts
 * imports this file to know them. The rest are looks, and personal.
 */
import { defineParam } from '../../../shared/params'

const GROUP = 'Chime'

/** Ash plates stand in the Fire world's glass country. */
export const chimePlates = defineParam<boolean>({ id: 'chime.plates', label: 'Ash plates', group: GROUP, scope: 'world', default: true as boolean })
/** Degrees the plate leans toward whoever approaches, so a driver reads it and not its edge. */
export const chimePlateTilt = defineParam<number>({ id: 'chime.plateTilt', label: 'Plate lean (degrees)', group: GROUP, scope: 'world', default: 24, min: 0, max: 45, step: 1, deferred: true })
/** The light inside the glass. */
export const chimeGlow = defineParam<number>({ id: 'chime.glow', label: 'Light in the glass', group: GROUP, scope: 'client', default: 1, min: 0, max: 4, step: 0.05 })
/** Grains of ash drawn on a plate near the camera. The level's row in PRESET_TABLE sets it. 0: the plate's own ash only. */
export const chimeAshGrains = defineParam<number>({ id: 'chime.ashGrains', label: 'Ash grains a plate', group: GROUP, scope: 'client', default: 5000, min: 0, max: 8000, step: 100 })
/** How many plates carry drawn grains at once, nearest first. The level's row in PRESET_TABLE sets it. */
export const chimeGrainPlates = defineParam<number>({ id: 'chime.grainPlates', label: 'Plates with drawn grains', group: GROUP, scope: 'client', default: 3, min: 0, max: 4, step: 1 })

/** The laboratory's test voice: a note in semitones above 220 Hz, a chord built on it, and whether it sounds. */
export const chimeLabNote = defineParam<number>({ id: 'chime.labNote', label: 'Test note (semitones above 220 Hz)', group: GROUP, scope: 'client', default: 0, min: -1, max: 24, step: 1 })
export const chimeLabChord = defineParam<number>({ id: 'chime.labChord', label: 'Chord (0 one note, 1 third, 2 fifth, 3 triad)', group: GROUP, scope: 'client', default: 0, min: 0, max: 3, step: 1, choices: [0, 1, 2, 3] })
export const chimeLabTone = defineParam<boolean>({ id: 'chime.labTone', label: 'Sound the test tone', group: GROUP, scope: 'client', default: true })

/** The most grains a plate can carry: its buffers are this long at every level. */
export const GRAIN_MAX = 8000
