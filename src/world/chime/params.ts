/**
 * Settings for the Chime's ash plates (issue 1095). All personal: none changes what a plate
 * writes, which is fixed by the world's seed and the notes, the same for everyone in a room.
 */
import { defineParam } from '../../../shared/params'

const GROUP = 'Chime'

/** Ash plates stand in the Fire world's glass country. */
export const chimePlates = defineParam<boolean>({ id: 'chime.plates', label: 'Ash plates', group: GROUP, scope: 'client', default: true, deferred: true })
/**
 * The glass, three looks for the owner to choose between (docs/ART-STYLE.md section 7 asks for
 * three previews of a new look): 1 black obsidian over ember light, 2 smoked see-through glass
 * with magenta veins, 3 milky opal.
 */
export const chimePlateLook = defineParam<number>({ id: 'chime.plateLook', label: 'Plate glass (1 obsidian, 2 smoked, 3 opal)', group: GROUP, scope: 'client', default: 1, min: 1, max: 3, step: 1, choices: [1, 2, 3], deferred: true })
/** Degrees the plate leans toward whoever approaches, so a driver reads it and not its edge. */
export const chimePlateTilt = defineParam<number>({ id: 'chime.plateTilt', label: 'Plate lean (degrees)', group: GROUP, scope: 'client', default: 15, min: 0, max: 45, step: 1, deferred: true })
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
