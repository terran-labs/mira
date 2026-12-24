/** Step, chord-relative degree, gate, stereo placement, and delay within the step. */
export type Figure = readonly [step: number, degree: number, gate: number, pan?: number, delay?: number]
export type TravelVoice = 'pluck' | 'arp' | 'lead' | 'brass' | 'bell' | 'bass'
export type TravelBar = Partial<Record<TravelVoice, readonly Figure[]>> & {
  readonly strings?: readonly [number, number, number] // Closed or open voicing, in scale degrees.
  readonly pad?: readonly [number, number, number, number] // Held through the following bar unless reharmonized.
  readonly kick?: readonly number[]
  readonly snare?: readonly number[]
}

const roadPedal = [[0, 0, 3], [3, 0, 2], [6, 7, 1], [8, 0, 3], [11, 4, 2], [14, 7, 1]] as const
const orbitPedal = [[0, 0, 14]] as const
const mesaStomp = [[0, 0, 4], [6, -1, 2], [10, 0, 4]] as const

/** One written drive form per world. Empty bars leave only the held harmony and existing tails. */
export const WORLD_ARRANGEMENTS = {
  // High Pass. A running offbeat figure holds the road while the long line clears the crest.
  // The exposed answer drops into the rest, then the road comes back under a higher cadence.
  alpine: [
    { bass: [[2, 0, 2], [6, 4, 2], [10, 0, 2], [14, 2, 2]], pluck: [[3, 0, 2], [7, 2, 2], [11, 4, 2], [15, 1, 1]], kick: [0, 10] },
    { lead: [[1, 4, 6], [8, 7, 4], [13, 8, 5]], bass: roadPedal, arp: [[6, 2, 2], [11, 0, 2]], kick: [0, 6, 10], snare: [12] },
    { lead: [[3, 10, 7], [11, 9, 4]], pluck: [[0, 2, 2], [9, 4, 2]], bass: roadPedal, kick: [0, 4, 8, 12] },
    { pluck: [[2, 4, 3], [7, 1, 5, -.22]] },
    { bass: roadPedal, lead: [[2, 7, 5], [9, 11, 6]], kick: [0, 4, 8, 12], arp: [[7, 1, 2], [15, 4, 1]] },
    { bass: roadPedal, lead: [[1, 12, 4], [6, 9, 3], [10, 6, 5]], pluck: [[4, 2, 2], [14, 0, 2]], kick: [0, 4, 8, 12], snare: [4, 12] },
    { bass: [[0, 0, 7], [10, 4, 4]], lead: [[7, 4, 8]], kick: [0, 10] },
  ],
  // After Orbit. An open chord moves like a sustained breath. The low voice answers the distant
  // notes across the bar line; the pulse goes absent in two intervening passages.
  moon: [
    { pad: [0, 4, 9, 11], strings: [-3, 4, 9], pluck: [[4, 11, 8, -.22], [12, 8, 9, .24]], bass: orbitPedal, kick: [0] },
    { lead: [[3, -1, 9], [13, -3, 8]] },
    { pad: [-2, 2, 8, 12], strings: [-5, 2, 8], pluck: [[2, 9, 10, .28], [13, 12, 10, -.26]] },
    {},
    { pad: [0, 3, 5, 10], strings: [-3, 5, 10], bass: orbitPedal, lead: [[6, 1, 10]], kick: [0] },
    { pluck: [[1, 14, 10, -.3], [10, 11, 12, .26]] },
    { pad: [-3, 1, 4, 7], lead: [[2, 0, 10]], strings: [-6, 1, 7], bass: orbitPedal, kick: [0] },
    {},
  ],
  // Glass Cavern. Uneven high drops with lower, offset replies from opposite walls.
  obsidian: [
    { bell: [[1, 7, 4, -.4], [11, 9, 5, .32]], pluck: [[3, -3, 7, .55], [15, 0, 7, -.46]], bass: [[0, 0, 9]], kick: [0] },
    { bell: [[6, 6, 5, .32]], pluck: [[10, -1, 8, -.5]] },
    { pluck: [[4, 2, 7, -.34]] },
    {},
    { bell: [[3, 10, 4, .42], [8, 7, 6, -.42]], pluck: [[6, 1, 7, -.52], [13, -4, 9, .52]], bass: [[0, 0, 12]], kick: [0] },
    { bell: [[12, 6, 5, -.31]], pluck: [[1, -2, 7, .44], [15, -3, 7, .42]] },
  ],
  // Under the Caldera. Lurching 3+3+2 brass and bass, with a decapitated second statement.
  volcanic: [
    { brass: [[0, 0, 4], [6, -1, 4], [12, -3, 3]], bass: [[0, 0, 5], [6, 0, 4], [12, -1, 3]], kick: [0, 12] },
    { brass: [[2, -2, 5], [8, 1, 5]], arp: [[6, 4, 2], [14, 2, 2]], bass: [[0, 0, 4], [10, -1, 3]], kick: [0, 10] },
    { brass: [[5, 1, 7]] },
    { bass: [[3, 0, 4], [9, 4, 3], [13, 0, 2]], brass: [[3, 2, 4], [10, 4, 5]], kick: [3, 13] },
    { brass: [[1, 4, 5], [7, 2, 4], [13, 0, 3]], bass: [[0, 0, 7], [10, -1, 5]], kick: [0, 10], snare: [6] },
    {},
  ],
  // Dunes at Meridian. Turns around the offbeat and dry plucks suspended over bowed double answers.
  desert: [
    { pluck: [[2, 1, 2], [4, 2, 1], [5, 4, 2], [9, 3, 1], [10, 2, 4]], bass: [[0, 0, 5], [11, 4, 4]], kick: [0, 11] },
    { strings: [-3, 2, 6], pluck: [[5, 4, 1], [6, 6, 2], [9, 5, 2], [13, 3, 3]], arp: [[3, -2, 2], [11, 0, 2]], kick: [0, 8] },
    { pluck: [[1, 2, 2], [6, 1, 1], [7, 2, 3]] },
    { strings: [-2, 3, 7], pluck: [[4, 6, 1], [5, 8, 2], [9, 7, 1], [10, 5, 2], [14, 4, 3]], bass: [[0, 0, 4], [8, 4, 5]], kick: [0, 8] },
    { arp: [[2, 2, 2], [6, 1, 2], [12, -1, 3]], pluck: [[4, 6, 2], [9, 3, 3], [14, 0, 3]], bass: [[0, 0, 6]], kick: [0, 10] },
  ],
  // Tidal Lanterns. Interlocking high struck notes and a lower mallet line in uneven groups.
  archipelago: [
    { bell: [[0, 6, 3, -.25], [6, 8, 3, -.3], [12, 7, 4, -.22]], pluck: [[3, 1, 2, .3], [9, 3, 2, .28], [14, 2, 2, .32]], bass: [[0, 0, 5], [9, 4, 4]], kick: [0, 9] },
    { bell: [[3, 5, 4, .3], [10, 9, 4, -.32]], pluck: [[0, 0, 3, -.26], [7, 2, 2, .27], [13, 4, 3, .32]], kick: [0, 10] },
    {},
    { pluck: [[0, -1, 3, -.3], [5, 3, 2, .31], [11, 2, 3, -.33]], bell: [[3, 8, 4, .3], [8, 10, 4, -.31], [14, 7, 4, .36]], bass: [[0, 0, 6], [10, 4, 4]], kick: [0, 10] },
    { bell: [[5, 9, 4, -.32], [13, 6, 6, .22]], pluck: [[1, 4, 3, .31], [8, 2, 3, -.31]], kick: [0] },
    { pluck: [[3, 0, 6, .28]] },
  ],
  // The Blue Meridian. Falling upper notes against an ascending lower answer, then inverted.
  ice: [
    { pad: [-4, 0, 4, 9], strings: [-4, 2, 9], pluck: [[0, 9, 8], [9, 7, 6]], arp: [[4, -4, 8], [13, -2, 5]], bass: [[0, 0, 12]], kick: [0] },
    { pad: [-2, 1, 4, 7], strings: [-2, 1, 7], pluck: [[3, 6, 9]], arp: [[7, 0, 8]] },
    { pad: [0, 2, 4, 6], strings: [0, 4, 6], pluck: [[0, 4, 8]], arp: [[6, 1, 8]], bass: [[0, 0, 10]], kick: [0] },
    {},
    { pad: [-4, 1, 3, 6], strings: [-4, 1, 6], pluck: [[2, 4, 7], [11, 6, 7]], arp: [[5, 2, 10]], bass: [[0, 0, 10]], kick: [0] },
    { pad: [-6, 2, 4, 9], strings: [-6, 2, 9], pluck: [[2, 9, 11]], arp: [[7, -3, 7]] },
    {},
  ],
  // Red Mesa. Short stomp, bent-feeling call and lower answer, then bass pickups into the reprise.
  badlands: [
    { bass: mesaStomp, lead: [[3, 2, 4], [8, -1, 4]], kick: [0, 6, 10], snare: [12] },
    { pluck: [[1, -3, 2], [4, -1, 2], [7, 0, 4]], bass: mesaStomp, kick: [0, 10] },
    { lead: [[3, 4, 4], [9, 1, 5]], pluck: [[14, -2, 2]] },
    { bass: [[2, -1, 2], [5, 0, 4], [12, 4, 3]], kick: [2, 5, 12], lead: [[6, 5, 5], [12, 2, 3]], snare: [8] },
    { bass: mesaStomp, pluck: [[3, 1, 2], [8, -2, 2], [13, 0, 4]], kick: [0, 6, 10] },
  ],
  // Lights in the Mire. Bass arrives late while echo taps reply into the next gap.
  swamp: [
    { bass: [[3, 0, 6], [12, -2, 3]], pluck: [[1, 3, 3, -.36], [8, 1, 4, .48]], kick: [0, 11] },
    { bass: [[6, 0, 6]], arp: [[2, 2, 2], [11, -1, 3]], pluck: [[5, 1, 5, .42], [15, -3, 4, -.42]], kick: [4] },
    {},
    { pluck: [[8, -2, 6, .45]] },
    { bass: [[5, 0, 7], [14, 4, 2]], pluck: [[2, 4, 3, -.38], [11, 2, 4, .47]], kick: [0, 10] },
    { bass: [[2, 0, 6], [11, -1, 5]], arp: [[5, 3, 2], [14, 0, 3]], pluck: [[8, -2, 5, -.42]], kick: [2, 11] },
  ],
  // The Last Relay. A dotted gallop and a brass call. A long unanswered signal precedes the climb home.
  ares: [
    { bass: [[0, 0, 3], [3, 0, 1], [4, 4, 3], [8, 0, 3], [11, 0, 1], [12, 2, 3]], brass: [[2, 4, 5], [9, 7, 5]], kick: [0, 8] },
    { brass: [[0, 8, 5], [7, 7, 4], [13, 4, 4]], arp: [[5, 2, 2], [11, 1, 2]], bass: [[0, 0, 5], [7, 4, 4], [12, 0, 3]], kick: [0, 7] },
    { pluck: [[6, 4, 8]] },
    { brass: [[3, 6, 5], [10, 9, 7]], bass: [[0, 0, 3], [3, 0, 1], [4, 4, 3], [8, 0, 3], [11, 0, 1], [12, 2, 3]], kick: [0, 8] },
    { brass: [[1, 11, 4], [6, 8, 4], [11, 7, 6]], arp: [[4, 4, 2], [9, 3, 2]], bass: [[0, 0, 7], [10, 4, 5]], kick: [0, 10] },
    { pluck: [[2, 0, 8]], bass: [[0, 0, 10]], kick: [0] },
  ],
} as const satisfies Record<string, readonly TravelBar[]>

/** Two quiet bars announce each world before the player moves. */
export const WORLD_OPENINGS = {
  alpine: [
    { pluck: [[1, -2, 2, undefined, .32], [3, 0, 4], [8, 4, 5, undefined, .23]], arp: [[14, -3, 4]] },
    { pluck: [[2, 2, 3, undefined, .28], [5, 3, 5], [12, 1, 7]], arp: [[9, -1, 3]] },
  ],
  moon: [
    { pad: [-3, 4, 9, 11], pluck: [[2, 12, 10, -.22], [10, 9, 11, .28]] },
    { pad: [-5, 2, 7, 10], pluck: [[3, 6, 11, -.19]], lead: [[10, -3, 11]] },
  ],
  obsidian: [
    { bell: [[0, 2, 6, -.46], [10, 6, 5, .4]], pluck: [[3, -4, 8, .48, .32], [15, -1, 7, -.52, .28]] },
    { bell: [[6, 3, 7, -.35]], pluck: [[10, -3, 8, .46, .38]] },
  ],
  volcanic: [
    { brass: [[0, -3, 8]], pluck: [[9, 0, 4], [14, -1, 5]] },
    { brass: [[4, -2, 7]], pluck: [[13, 2, 5]] },
  ],
  desert: [
    { strings: [-3, 2, 5], pluck: [[1, 2, 2], [4, 3, 1], [5, 5, 2], [11, 4, 1], [12, 2, 5]] },
    { pluck: [[3, 1, 2], [7, 3, 1], [8, 4, 5]], arp: [[14, -2, 4]] },
  ],
  archipelago: [
    { bell: [[2, 5, 3, -.23], [8, 7, 4, -.25]], pluck: [[5, 1, 3, .27, .13], [12, 3, 5, .31]] },
    { bell: [[0, 8, 4, .25], [10, 6, 5, -.3]], pluck: [[4, 4, 3, -.24], [14, 2, 5, .27]] },
  ],
  ice: [
    { pad: [-4, 0, 4, 9], strings: [-4, 2, 9], pluck: [[1, 9, 7], [10, 7, 8]], arp: [[5, -4, 7]] },
    { pad: [-2, 2, 4, 7], pluck: [[5, 5, 10]], arp: [[2, -2, 7], [12, 0, 6]] },
  ],
  badlands: [
    { lead: [[0, -1, 5], [7, 2, 5]], pluck: [[5, -4, 2], [13, -2, 4]] },
    { pluck: [[2, 1, 2], [5, -1, 2], [8, 0, 7]] },
  ],
  swamp: [
    { pluck: [[3, -2, 6, -.38], [11, -4, 8, .48, .39]], arp: [[7, 1, 2]] },
    { pluck: [[6, 2, 5, .35], [14, -1, 7, -.43, .29]], arp: [[2, -1, 4]] },
  ],
  ares: [
    { brass: [[1, 0, 4], [6, 2, 3], [10, 6, 7]], arp: [[9, -2, 2]] },
    { pluck: [[5, 4, 3], [13, 1, 6]], brass: [[9, 4, 5]] },
  ],
} as const satisfies Record<keyof typeof WORLD_ARRANGEMENTS, readonly [TravelBar, TravelBar]>

/** Replace selected bars on the second pass. Keep the pulse break and change who answers it. */
export const WORLD_REPRISES = {
  alpine: {
    0: { bass: roadPedal, lead: [[3, 7, 8], [12, 6, 5]], kick: [0, 8] },
    4: { bass: roadPedal, pluck: [[1, 9, 4], [7, 11, 4], [13, 8, 4]], lead: [[5, 3, 10]], kick: [0, 4, 8, 12] },
  },
  moon: {
    0: { pad: [-4, 0, 7, 12], lead: [[3, -2, 11]], pluck: [[13, 11, 11, .23]] },
    4: { pad: [-5, 2, 6, 10], strings: [-5, 2, 10], pluck: [[1, 14, 9, -.3], [11, 10, 12, .24]], bass: orbitPedal, kick: [0] },
  },
  obsidian: {
    0: { pluck: [[2, 5, 4, .4], [9, 2, 5, -.4]], bell: [[6, -2, 5, -.5], [14, 0, 5, .53]], bass: [[0, 0, 9]], kick: [0] },
    4: { pluck: [[1, 8, 5, -.42], [11, 4, 6, .42]], bell: [[7, 1, 5, .48]], bass: [[3, 0, 8]], kick: [3] },
  },
  volcanic: {
    0: { bass: [[0, 0, 5], [9, -1, 5]], brass: [[2, 2, 5], [9, -2, 5]], kick: [0, 9] },
    3: { bass: [[0, 0, 6], [9, 4, 5]], arp: [[0, 0, 3], [6, -1, 3], [12, -3, 4]], brass: [[4, 4, 9]], kick: [0, 9] },
  },
  desert: {
    0: { strings: [-3, 1, 6], arp: [[3, -1, 2], [6, 2, 1], [7, 3, 4], [13, 0, 3]], bass: [[0, 0, 6]], kick: [0, 10] },
    3: { strings: [-4, 2, 8], pluck: [[0, 7, 2], [5, 6, 1], [6, 5, 3], [11, 4, 2]], bass: [[3, 0, 8]], kick: [3, 11] },
  },
  archipelago: {
    0: { pluck: [[0, 6, 3, .3], [6, 8, 3, .27], [12, 7, 4, .25]], bell: [[3, 1, 3, -.27], [9, 3, 3, -.28]], bass: [[0, 0, 6]], kick: [0, 9] },
    3: { pluck: [[2, 3, 3, -.32], [8, 7, 4, .31]], bell: [[5, 9, 4, .29], [13, 6, 5, -.31]], bass: [[0, 0, 8]], kick: [0, 12] },
  },
  ice: {
    0: { pad: [-4, 1, 5, 10], arp: [[0, 8, 8], [8, 7, 8]], pluck: [[5, -4, 8], [13, -2, 8]], bass: [[0, 0, 12]], kick: [0] },
    4: { pad: [-4, 0, 6, 9], strings: [-4, 2, 9], arp: [[2, 4, 9], [12, 1, 5]], pluck: [[6, -2, 8]], bass: [[0, 0, 10]], kick: [0] },
  },
  badlands: {
    0: { pluck: [[1, 3, 3], [6, 2, 2], [10, -1, 4]], bass: mesaStomp, kick: [0, 10] },
    3: { lead: [[1, 5, 5], [8, 4, 3], [13, 0, 6]], pluck: [[6, -2, 2], [11, -1, 2]], bass: [[0, 0, 5], [9, 4, 5]], kick: [0, 9] },
  },
  swamp: {
    0: { bass: [[6, 0, 5], [13, -3, 3]], arp: [[0, 3, 3], [9, 1, 4]], pluck: [[4, -1, 5, .42], [14, -3, 5, -.48]], kick: [0, 13] },
    4: { bass: [[2, 0, 7], [11, 4, 4]], pluck: [[5, 4, 4, -.4], [14, -2, 6, .44]], kick: [2, 11] },
  },
  ares: {
    0: { bass: [[0, 0, 3], [3, 0, 1], [4, 4, 3], [10, 0, 5]], arp: [[2, 4, 3], [9, 7, 5]], brass: [[12, 8, 5]], kick: [0, 10] },
    3: { brass: [[0, 9, 6], [8, 11, 7]], pluck: [[6, 3, 3], [14, 6, 4]], bass: [[0, 0, 6], [8, 4, 6]], kick: [0, 8] },
  },
} as const satisfies Record<keyof typeof WORLD_ARRANGEMENTS, Readonly<Partial<Record<number, TravelBar>>>>
