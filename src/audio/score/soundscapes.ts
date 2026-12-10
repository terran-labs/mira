/**
 * Creative soundscape catalog for Mira's lobby and ten planetary biomes.
 *
 * Pure data and state presets (zero Web Audio or renderer imports) so unit tests,
 * ScoreSynth, Composer, BiomeAmbience, and the Solar Audio Lab share one source of truth.
 */
import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'

export type SoundscapeTarget = 'lobby' | RecipeId
export const SOUNDSCAPE_TARGETS: readonly SoundscapeTarget[] = ['lobby', ...RECIPE_IDS]

export type SoundscapeMode = 'dorian' | 'aeolian' | 'harmonic' | 'phrygian' | 'major' | 'lydian' | 'mixolydian'
export type SoundscapeVoicing = 'warm-open' | 'crystalline' | 'analogue-pulse' | 'sparse-horizon' | 'cathedral' | 'classic-beta'
export type SoundscapeLayer =
  | 'pad' | 'drone' | 'choir' | 'organ' | 'sequencer' | 'pluck' | 'strings' | 'bass'
  | 'drums' | 'theremin' | 'brass' | 'bells' | 'shimmer' | 'air' | 'tags' | 'weather'

export type VariationIndex = 0 | 1 | 2 | 3

export interface SoundscapeProfile {
  readonly id: string
  readonly index: VariationIndex
  readonly name: string
  readonly tagline: string
  readonly description: string
  /** Deterministic seed offset so switching variations shifts key and motif immediately. */
  readonly seedSalt: number
  /** Musical modes selected across calm exploration, high-altitude soaring, and intense battle. */
  readonly calmMode: SoundscapeMode
  readonly altitudeMode: SoundscapeMode
  readonly combatMode: SoundscapeMode
  /** BPM at 0% intensity vs 100% intensity. */
  readonly tempoRange: readonly [number, number]
  readonly voicing: SoundscapeVoicing
  /** When false, chords stay pure and open instead of carrying gritty sus4 tensions. */
  readonly useSuspensions: boolean
  /** Multiplier on pad filter frequency and exact filter Q (0.7..2.4). */
  readonly padCutoffScale: number
  readonly padQ: number
  /** Sub-drone level multiplier and detune beating in cents. */
  readonly droneMix: number
  readonly droneDetune: number
  /** Minimum choir level in this target's rest state (0 removes eerie chanting). */
  readonly choirFloor: number
  /** Minimum high octave halo level in rest/lobby state (0 removes phantom overtones). */
  readonly haloFloor: number
  readonly shimmerGain: number
  readonly hallSend: number
  readonly hallDecayScale: number
  readonly hallDamping: number
  readonly airGain: number
  readonly glassGain: number
  readonly pluckGain: number
  readonly bellGain: number
  /** When true, calm/lobby states weave sparse harp-like plucked tones. */
  readonly lobbyPulse: boolean
  /** Relative balance adjustments per ScoreSynth layer. */
  readonly layerTrims: Partial<Record<SoundscapeLayer, number>>
  /** World environmental bed strength (0 in lobby, 0.25..1.0 on worlds). */
  readonly ambienceGain: number
}

export type GameplayStateId =
  | 'calm'
  | 'cruise'
  | 'fast'
  | 'altitude'
  | 'battle'
  | 'submerged'
  | 'lava'
  | 'hill'
  | 'contested'
  | 'night'
  | 'landmark'

export interface GameplayStatePreset {
  readonly id: GameplayStateId
  readonly label: string
  readonly description: string
  readonly speed: number
  readonly throttle: number
  readonly airborne: boolean
  readonly clearance: number
  readonly altitude: number
  readonly submerged: number
  readonly lava: number
  readonly heat: number
  readonly holding: boolean
  readonly contested: boolean
  readonly progress: number
  readonly wind: number
  readonly hour: number
  readonly landmarkDist: number
  readonly growth: number
  readonly autoBattle: boolean
}

export const GAMEPLAY_STATES: readonly GameplayStatePreset[] = [
  {
    id: 'calm',
    label: 'Calm / Explore',
    description: 'Parked or slow wandering across open terrain in clear daylight.',
    speed: 4, throttle: 0.15, airborne: false, clearance: 0, altitude: 25,
    submerged: 0, lava: 0, heat: 0, holding: false, contested: false, progress: 0,
    wind: 0.12, hour: 13, landmarkDist: 500, growth: 0.45, autoBattle: false,
  },
  {
    id: 'cruise',
    label: 'Cruising',
    description: 'Steady exploration pace where the sequencer pulse and bass groove settle in.',
    speed: 26, throttle: 0.65, airborne: false, clearance: 0, altitude: 65,
    submerged: 0, lava: 0, heat: 0, holding: false, contested: false, progress: 0,
    wind: 0.28, hour: 14.5, landmarkDist: 500, growth: 0.85, autoBattle: false,
  },
  {
    id: 'fast',
    label: 'Flat Out',
    description: 'Full-throttle run with kick drum heartbeat, driving bass, and fast wind rush.',
    speed: 58, throttle: 1, airborne: false, clearance: 0, altitude: 90,
    submerged: 0, lava: 0, heat: 0.15, holding: false, contested: false, progress: 0,
    wind: 0.62, hour: 16, landmarkDist: 500, growth: 1, autoBattle: false,
  },
  {
    id: 'altitude',
    label: 'High Altitude',
    description: 'Soaring high above the ridges in thin air with luminous choir and space weather.',
    speed: 48, throttle: 0.78, airborne: true, clearance: 155, altitude: 480,
    submerged: 0, lava: 0, heat: 0, holding: false, contested: false, progress: 0,
    wind: 0.72, hour: 17.8, landmarkDist: 500, growth: 1, autoBattle: false,
  },
  {
    id: 'battle',
    label: 'Plasma Battle',
    description: 'Active plasma combat with live beam bursts, tag chimes, low brass, and urgent percussion.',
    speed: 46, throttle: 0.95, airborne: false, clearance: 0, altitude: 110,
    submerged: 0, lava: 0, heat: 0.9, holding: false, contested: true, progress: 0.45,
    wind: 0.4, hour: 19, landmarkDist: 500, growth: 1, autoBattle: true,
  },
  {
    id: 'submerged',
    label: 'Submerged',
    description: 'Deep under water where the surface lowpass warms the score and reef acoustics bloom.',
    speed: 14, throttle: 0.5, airborne: false, clearance: 0, altitude: -14,
    submerged: 14, lava: 0, heat: 0, holding: false, contested: false, progress: 0,
    wind: 0, hour: 13.5, landmarkDist: 500, growth: 0.9, autoBattle: false,
  },
  {
    id: 'lava',
    label: 'Lava Field',
    description: 'Skirting molten channels where proximity shifts harmony darker with caldera rumble.',
    speed: 22, throttle: 0.62, airborne: false, clearance: 0, altitude: 18,
    submerged: 0, lava: 1, heat: 0.1, holding: false, contested: false, progress: 0,
    wind: 0.3, hour: 18.5, landmarkDist: 500, growth: 0.95, autoBattle: false,
  },
  {
    id: 'hill',
    label: 'Holding Hill',
    description: 'Leading King of the Hill with triumphant choir, modal bells, and open brightness.',
    speed: 12, throttle: 0.35, airborne: false, clearance: 0, altitude: 220,
    submerged: 0, lava: 0, heat: 0.15, holding: true, contested: false, progress: 0.85,
    wind: 0.35, hour: 15, landmarkDist: 500, growth: 1, autoBattle: false,
  },
  {
    id: 'contested',
    label: 'Contested Hill',
    description: 'Rivals pressing the summit under heightened tension and kinetic pulse.',
    speed: 28, throttle: 0.82, airborne: false, clearance: 0, altitude: 240,
    submerged: 0, lava: 0, heat: 0.55, holding: true, contested: true, progress: 0.65,
    wind: 0.45, hour: 18, landmarkDist: 500, growth: 1, autoBattle: true,
  },
  {
    id: 'night',
    label: 'Midnight',
    description: 'Quiet starlit drive at midnight with the distant theremin singing across the ridges.',
    speed: 18, throttle: 0.4, airborne: false, clearance: 0, altitude: 95,
    submerged: 0, lava: 0, heat: 0, holding: false, contested: false, progress: 0,
    wind: 0.18, hour: 23.5, landmarkDist: 500, growth: 0.85, autoBattle: false,
  },
  {
    id: 'landmark',
    label: 'Near Landmark',
    description: 'Coasting close to the planet monolith as its harmonic chord and overtones answer you.',
    speed: 7, throttle: 0.2, airborne: false, clearance: 0, altitude: 140,
    submerged: 0, lava: 0, heat: 0, holding: false, contested: false, progress: 0,
    wind: 0.2, hour: 16.5, landmarkDist: 18, growth: 0.75, autoBattle: false,
  },
] as const

export function gameplayStateById(id: string | null | undefined): GameplayStatePreset {
  return GAMEPLAY_STATES.find(s => s.id === id) ?? GAMEPLAY_STATES[0]
}

interface VariationSpec {
  id: string
  name: string
  tagline: string
  description: string
  seedSalt: number
  calmMode: SoundscapeMode
  altitudeMode: SoundscapeMode
  combatMode: SoundscapeMode
  tempoRange?: readonly [number, number]
  voicing?: SoundscapeVoicing
  useSuspensions?: boolean
  padCutoffScale?: number
  padQ?: number
  droneMix?: number
  droneDetune?: number
  choirFloor?: number
  haloFloor?: number
  shimmerGain?: number
  hallSend?: number
  hallDecayScale?: number
  hallDamping?: number
  airGain?: number
  glassGain?: number
  pluckGain?: number
  bellGain?: number
  lobbyPulse?: boolean
  layerTrims?: Partial<Record<SoundscapeLayer, number>>
  ambienceGain?: number
}

function makeVariations(
  specs: readonly [VariationSpec, VariationSpec, VariationSpec, VariationSpec],
  defaults: Partial<Omit<SoundscapeProfile, 'id' | 'index' | 'name' | 'tagline' | 'description' | 'seedSalt'>>,
): readonly [SoundscapeProfile, SoundscapeProfile, SoundscapeProfile, SoundscapeProfile] {
  return specs.map((spec, idx) => ({
    tempoRange: [60, 100] as const,
    voicing: 'warm-open' as SoundscapeVoicing,
    useSuspensions: true,
    padCutoffScale: 1,
    padQ: 1.15,
    droneMix: 0.8,
    droneDetune: 5,
    choirFloor: 0.08,
    haloFloor: 0,
    shimmerGain: 0.35,
    hallSend: 1.0,
    hallDecayScale: 1.0,
    hallDamping: 0.48,
    airGain: 0.45,
    glassGain: 0.6,
    pluckGain: 0.5,
    bellGain: 0.5,
    lobbyPulse: false,
    layerTrims: {},
    ambienceGain: 0.7,
    ...defaults,
    ...spec,
    index: idx as VariationIndex,
  })) as unknown as readonly [SoundscapeProfile, SoundscapeProfile, SoundscapeProfile, SoundscapeProfile]
}

export const SOUNDSCAPE_CATALOG: Record<
  SoundscapeTarget,
  readonly [SoundscapeProfile, SoundscapeProfile, SoundscapeProfile, SoundscapeProfile]
> = {
  lobby: makeVariations([
    {
      id: 'solar-drift',
      name: 'Solar Drift',
      tagline: 'Warm, sunlit, serene',
      description: 'Open Lydian and Major chords on velvety filtered pads with delicate golden chimes, zero chanting choir, and a natural room tail.',
      seedSalt: 101,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'mixolydian',
      tempoRange: [56, 76],
      voicing: 'warm-open',
      useSuspensions: false,
      padCutoffScale: 1.28,
      padQ: 0.85,
      droneMix: 0.38,
      droneDetune: 2.5,
      choirFloor: 0,
      haloFloor: 0,
      shimmerGain: 0.18,
      hallSend: 0.95,
      hallDecayScale: 0.76,
      hallDamping: 0.58,
      airGain: 0.12,
      glassGain: 0.78,
      pluckGain: 0,
      bellGain: 0.22,
      lobbyPulse: false,
      layerTrims: { choir: 0, pad: 0.92, theremin: 0 },
    },
    {
      id: 'celestial-harp',
      name: 'Celestial Harp',
      tagline: 'Delicate orbital sparkle',
      description: 'Light Major-9th chords threaded with soft plucked harp notes and clean crystal tones like sunlight catching orbiting rings.',
      seedSalt: 207,
      calmMode: 'major',
      altitudeMode: 'lydian',
      combatMode: 'dorian',
      tempoRange: [64, 84],
      voicing: 'crystalline',
      useSuspensions: false,
      padCutoffScale: 1.18,
      padQ: 0.78,
      droneMix: 0.25,
      droneDetune: 2,
      choirFloor: 0,
      haloFloor: 0,
      shimmerGain: 0.24,
      hallSend: 1.05,
      hallDecayScale: 0.84,
      hallDamping: 0.52,
      airGain: 0.08,
      glassGain: 0.62,
      pluckGain: 0.74,
      bellGain: 0.18,
      lobbyPulse: true,
      layerTrims: { choir: 0, pad: 0.82, pluck: 1.1, theremin: 0 },
    },
    {
      id: 'warm-horizon',
      name: 'Warm Horizon',
      tagline: 'Golden analog wonder',
      description: '1970s analog space wonder in Mixolydian with gentle slow swell bells, rich warm midrange pads, and zero eerie high halo.',
      seedSalt: 319,
      calmMode: 'mixolydian',
      altitudeMode: 'lydian',
      combatMode: 'dorian',
      tempoRange: [60, 82],
      voicing: 'analogue-pulse',
      useSuspensions: false,
      padCutoffScale: 1.42,
      padQ: 1.02,
      droneMix: 0.52,
      droneDetune: 3.5,
      choirFloor: 0,
      haloFloor: 0,
      shimmerGain: 0.15,
      hallSend: 0.92,
      hallDecayScale: 0.8,
      hallDamping: 0.6,
      airGain: 0.15,
      glassGain: 0.52,
      pluckGain: 0.28,
      bellGain: 0.34,
      lobbyPulse: true,
      layerTrims: { choir: 0, pad: 1.0, bells: 0.85, theremin: 0 },
    },
    {
      id: 'deep-space-classic',
      name: 'Deep Space (Earlier Beta)',
      tagline: 'Original beta cavern mix',
      description: 'The brooding Dorian texture from the recent beta: chanting men choir floor, high beating halo, heavy shimmer, and 7.4 s hall.',
      seedSalt: 0,
      calmMode: 'dorian',
      altitudeMode: 'dorian',
      combatMode: 'phrygian',
      tempoRange: [60, 100],
      voicing: 'classic-beta',
      useSuspensions: true,
      padCutoffScale: 1.0,
      padQ: 2.2,
      droneMix: 1.0,
      droneDetune: 9,
      choirFloor: 0.2,
      haloFloor: 0.055,
      shimmerGain: 0.65,
      hallSend: 1.6,
      hallDecayScale: 1.35,
      hallDamping: 0.45,
      airGain: 1.0,
      glassGain: 1.25,
      pluckGain: 0,
      bellGain: 0.45,
      lobbyPulse: false,
      layerTrims: { choir: 1, pad: 1.15 },
    },
  ], { ambienceGain: 0 }),

  volcanic: makeVariations([
    {
      id: 'caldera-pulse',
      name: 'Caldera Pulse',
      tagline: 'Driving tectonic heat',
      description: 'Restless Phrygian pulse with tight low drums, warm brass weight, and simmering caldera rumble underneath.',
      seedSalt: 1103,
      calmMode: 'dorian',
      altitudeMode: 'mixolydian',
      combatMode: 'phrygian',
      tempoRange: [68, 114],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.12,
      padQ: 1.5,
      droneMix: 1.05,
      droneDetune: 6,
      shimmerGain: 0.22,
      hallSend: 0.95,
      hallDecayScale: 0.95,
      layerTrims: { bass: 1.15, drums: 1.1, brass: 1.1, theremin: 0.7 },
    },
    {
      id: 'magma-cathedral',
      name: 'Magma Cathedral',
      tagline: 'Monumental magma and brass',
      description: 'Deep organ chords, slow heroic harmonic minor fanfares, and towering volcanic cavern reflections.',
      seedSalt: 1129,
      calmMode: 'harmonic',
      altitudeMode: 'dorian',
      combatMode: 'phrygian',
      tempoRange: [58, 98],
      voicing: 'cathedral',
      padCutoffScale: 0.96,
      padQ: 1.3,
      droneMix: 1.15,
      droneDetune: 4,
      choirFloor: 0.16,
      shimmerGain: 0.3,
      hallSend: 1.2,
      hallDecayScale: 1.18,
      layerTrims: { organ: 1.25, brass: 1.2, choir: 1.1, bells: 0.9 },
    },
    {
      id: 'obsidian-drift',
      name: 'Basalt Drift',
      tagline: 'Smoldering nocturnal glow',
      description: 'Sparse ember plucks and warm low pads over cooling basalt shelves without overwhelming combat intensity at rest.',
      seedSalt: 1151,
      calmMode: 'aeolian',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [60, 102],
      voicing: 'sparse-horizon',
      padCutoffScale: 1.05,
      padQ: 1.0,
      droneMix: 0.8,
      droneDetune: 3.5,
      choirFloor: 0.04,
      shimmerGain: 0.28,
      hallSend: 1.05,
      layerTrims: { pluck: 1.15, pad: 0.95, sequencer: 0.85 },
    },
    {
      id: 'solar-forge',
      name: 'Solar Forge',
      tagline: 'Bright molten triumph',
      description: 'Adventurous Mixolydian energy treating the volcano as a powerhouse of creation rather than threat.',
      seedSalt: 1187,
      calmMode: 'mixolydian',
      altitudeMode: 'major',
      combatMode: 'harmonic',
      tempoRange: [66, 112],
      voicing: 'warm-open',
      useSuspensions: false,
      padCutoffScale: 1.24,
      padQ: 0.95,
      droneMix: 0.85,
      droneDetune: 3,
      choirFloor: 0.06,
      shimmerGain: 0.34,
      layerTrims: { strings: 1.15, brass: 1.1, bells: 1.0 },
    },
  ], { ambienceGain: 0.78 }),

  desert: makeVariations([
    {
      id: 'sunlit-dunes',
      name: 'Sunlit Dunes',
      tagline: 'Wide golden thermals',
      description: 'Expansive Lydian pads and warm theremin horizon lines drifting effortlessly across sunlit dune ridges.',
      seedSalt: 2111,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'harmonic',
      tempoRange: [60, 102],
      voicing: 'warm-open',
      useSuspensions: false,
      padCutoffScale: 1.32,
      padQ: 0.88,
      droneMix: 0.62,
      droneDetune: 2.5,
      choirFloor: 0,
      shimmerGain: 0.25,
      hallSend: 1.0,
      hallDecayScale: 0.9,
      layerTrims: { theremin: 1.1, pluck: 0.95, wind: 1.0 } as Partial<Record<SoundscapeLayer, number>>,
    },
    {
      id: 'mirage-glide',
      name: 'Mirage Glide',
      tagline: 'Plucked oasis shimmer',
      description: 'Physical-modeled harp arpeggios and Mixolydian chord color weaving through heat haze and shallow azure water.',
      seedSalt: 2137,
      calmMode: 'mixolydian',
      altitudeMode: 'lydian',
      combatMode: 'dorian',
      tempoRange: [64, 108],
      voicing: 'crystalline',
      lobbyPulse: true,
      padCutoffScale: 1.2,
      padQ: 0.82,
      droneMix: 0.5,
      droneDetune: 3,
      choirFloor: 0,
      shimmerGain: 0.38,
      pluckGain: 0.95,
      layerTrims: { pluck: 1.25, sequencer: 1.05, bells: 0.85 },
    },
    {
      id: 'sandstone-caravan',
      name: 'Sandstone Caravan',
      tagline: 'Propulsive desert trek',
      description: 'Earthy analog bassline and steady percussion rhythm tuned for high-speed canyon runs between mesas.',
      seedSalt: 2161,
      calmMode: 'dorian',
      altitudeMode: 'mixolydian',
      combatMode: 'phrygian',
      tempoRange: [68, 114],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.15,
      padQ: 1.25,
      droneMix: 0.78,
      droneDetune: 4,
      choirFloor: 0.05,
      layerTrims: { sequencer: 1.2, bass: 1.1, drums: 1.05, strings: 1.05 },
    },
    {
      id: 'starlit-oasis',
      name: 'Starlit Oasis',
      tagline: 'Cool midnight stillness',
      description: 'Hushed Aeolian night skies with warm modal bells and clear acoustic air over quiet desert springs.',
      seedSalt: 2179,
      calmMode: 'aeolian',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [56, 94],
      voicing: 'sparse-horizon',
      padCutoffScale: 1.08,
      padQ: 0.9,
      droneMix: 0.58,
      droneDetune: 2.5,
      choirFloor: 0.06,
      hallSend: 1.15,
      hallDecayScale: 1.05,
      glassGain: 1.0,
      layerTrims: { bells: 1.15, theremin: 1.15 },
    },
  ], { ambienceGain: 0.72 }),

  alpine: makeVariations([
    {
      id: 'summit-air',
      name: 'Summit Air',
      tagline: 'Crisp high-peak lift',
      description: 'Clean major and Lydian harmonies with soaring strings and open choir blooming as you clear the timberline.',
      seedSalt: 3109,
      calmMode: 'major',
      altitudeMode: 'lydian',
      combatMode: 'aeolian',
      tempoRange: [62, 106],
      voicing: 'warm-open',
      useSuspensions: false,
      padCutoffScale: 1.35,
      padQ: 0.85,
      droneMix: 0.55,
      droneDetune: 2.5,
      choirFloor: 0.05,
      shimmerGain: 0.36,
      hallSend: 1.12,
      hallDecayScale: 1.0,
      layerTrims: { strings: 1.15, choir: 1.1, weather: 1.1 },
    },
    {
      id: 'pine-mist',
      name: 'Pine & Mist',
      tagline: 'Acoustic mountain hush',
      description: 'Intimate plucked strings, mossy Dorian progressions, and delicate morning breeze through alpine valleys.',
      seedSalt: 3137,
      calmMode: 'dorian',
      altitudeMode: 'major',
      combatMode: 'harmonic',
      tempoRange: [58, 98],
      voicing: 'crystalline',
      lobbyPulse: true,
      padCutoffScale: 1.12,
      padQ: 0.9,
      droneMix: 0.48,
      droneDetune: 3,
      choirFloor: 0.04,
      pluckGain: 0.88,
      layerTrims: { pluck: 1.25, air: 0.75, pad: 0.88 },
    },
    {
      id: 'glacier-flight',
      name: 'Glacier Flight',
      tagline: 'Jetstream velocity',
      description: 'Sweeping analog synth pulse and brisk tempo built for weaving between granite spires and thermal updrafts.',
      seedSalt: 3167,
      calmMode: 'mixolydian',
      altitudeMode: 'lydian',
      combatMode: 'phrygian',
      tempoRange: [70, 118],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.3,
      padQ: 1.18,
      droneMix: 0.72,
      droneDetune: 4.5,
      shimmerGain: 0.42,
      layerTrims: { sequencer: 1.2, brass: 1.1, bass: 1.05 },
    },
    {
      id: 'nordic-twilight',
      name: 'Nordic Twilight',
      tagline: 'Aurora choir over snow',
      description: 'Cathedral fifths and luminous twilight choir voices swelling beneath northern lights.',
      seedSalt: 3191,
      calmMode: 'aeolian',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [56, 96],
      voicing: 'cathedral',
      padCutoffScale: 1.04,
      padQ: 1.05,
      droneMix: 0.75,
      droneDetune: 3.5,
      choirFloor: 0.14,
      shimmerGain: 0.48,
      hallSend: 1.22,
      hallDecayScale: 1.15,
      layerTrims: { choir: 1.25, organ: 1.05, bells: 1.0 },
    },
  ], { ambienceGain: 0.76 }),

  archipelago: makeVariations([
    {
      id: 'turquoise-breeze',
      name: 'Turquoise Breeze',
      tagline: 'Sun-drenched coral lagoons',
      description: 'Buoyant Lydian chords, airy harp patterns, and warm coastal brightness that celebrates island hopping.',
      seedSalt: 4111,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'mixolydian',
      tempoRange: [66, 108],
      voicing: 'warm-open',
      useSuspensions: false,
      lobbyPulse: true,
      padCutoffScale: 1.4,
      padQ: 0.82,
      droneMix: 0.45,
      droneDetune: 2,
      choirFloor: 0,
      shimmerGain: 0.34,
      hallSend: 0.96,
      hallDecayScale: 0.85,
      pluckGain: 0.9,
      layerTrims: { pluck: 1.2, bells: 0.9, bass: 0.95 },
    },
    {
      id: 'lagoon-drift',
      name: 'Lagoon Drift',
      tagline: 'Weightless sea-level float',
      description: 'Warm sine-glass swells and slow coastal surf movement tailored for relaxed underwater reef cruising.',
      seedSalt: 4139,
      calmMode: 'major',
      altitudeMode: 'lydian',
      combatMode: 'dorian',
      tempoRange: [58, 94],
      voicing: 'sparse-horizon',
      useSuspensions: false,
      padCutoffScale: 1.22,
      padQ: 0.78,
      droneMix: 0.5,
      droneDetune: 2.5,
      choirFloor: 0,
      shimmerGain: 0.4,
      hallSend: 1.1,
      layerTrims: { pad: 0.95, air: 0.8, theremin: 0.85 },
    },
    {
      id: 'reef-runner',
      name: 'Reef Runner',
      tagline: 'Quick hovercraft groove',
      description: 'Upbeat Mixolydian arpeggio drive with crisp percussive transients for high-speed skimming across shallow water.',
      seedSalt: 4159,
      calmMode: 'mixolydian',
      altitudeMode: 'major',
      combatMode: 'dorian',
      tempoRange: [72, 116],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.34,
      padQ: 1.15,
      droneMix: 0.68,
      droneDetune: 3.5,
      choirFloor: 0,
      layerTrims: { sequencer: 1.25, drums: 1.12, bass: 1.1, tags: 1.1 },
    },
    {
      id: 'sunset-atoll',
      name: 'Sunset Atoll',
      tagline: 'Warm dusk nostalgia',
      description: 'Gentle Dorian-to-Major sunset chords with lyrical lead melodies and amber reverb reflections.',
      seedSalt: 4177,
      calmMode: 'dorian',
      altitudeMode: 'lydian',
      combatMode: 'aeolian',
      tempoRange: [60, 100],
      voicing: 'crystalline',
      padCutoffScale: 1.16,
      padQ: 0.92,
      droneMix: 0.6,
      droneDetune: 3,
      choirFloor: 0.05,
      shimmerGain: 0.36,
      hallSend: 1.08,
      layerTrims: { theremin: 1.15, strings: 1.05, pad: 0.95 },
    },
  ], { ambienceGain: 0.8 }),

  ice: makeVariations([
    {
      id: 'crystal-aurora',
      name: 'Crystal Aurora',
      tagline: 'Refracted ice prism',
      description: 'High crystalline bell overtones, pure Lydian shimmer, and glassy air hovering above frozen seas.',
      seedSalt: 5107,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'dorian',
      tempoRange: [58, 96],
      voicing: 'crystalline',
      useSuspensions: false,
      padCutoffScale: 1.38,
      padQ: 0.85,
      droneMix: 0.48,
      droneDetune: 2.5,
      choirFloor: 0.04,
      shimmerGain: 0.56,
      hallSend: 1.25,
      hallDecayScale: 1.15,
      hallDamping: 0.36,
      bellGain: 1.1,
      layerTrims: { bells: 1.25, shimmer: 1.2, pluck: 1.1 },
    },
    {
      id: 'polar-horizon',
      name: 'Polar Horizon',
      tagline: 'Still winter vista',
      description: 'Wide open harmonic spacing, crisp white daylight pads, and soft tundra wind with plenty of breathing room.',
      seedSalt: 5147,
      calmMode: 'major',
      altitudeMode: 'lydian',
      combatMode: 'aeolian',
      tempoRange: [56, 92],
      voicing: 'sparse-horizon',
      useSuspensions: false,
      padCutoffScale: 1.22,
      padQ: 0.8,
      droneMix: 0.42,
      droneDetune: 2,
      choirFloor: 0,
      shimmerGain: 0.35,
      hallSend: 1.1,
      layerTrims: { pad: 0.9, theremin: 1.05, strings: 0.95 },
    },
    {
      id: 'sub-zero-pulse',
      name: 'Sub-Zero Pulse',
      tagline: 'Razor ice-drift groove',
      description: 'Tight icy arpeggios and razor-sharp bass momentum tailored for skating sideways across glacial plains.',
      seedSalt: 5171,
      calmMode: 'dorian',
      altitudeMode: 'mixolydian',
      combatMode: 'phrygian',
      tempoRange: [68, 114],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.26,
      padQ: 1.4,
      droneMix: 0.72,
      droneDetune: 4.5,
      shimmerGain: 0.4,
      layerTrims: { sequencer: 1.25, bass: 1.1, drums: 1.05 },
    },
    {
      id: 'frozen-cathedral',
      name: 'Frozen Cathedral',
      tagline: 'Glacial pipe organ & choir',
      description: 'Reverberant winter cathedral texture anchored by pipe organ drawbars and distant soprano-led choir.',
      seedSalt: 5197,
      calmMode: 'aeolian',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [54, 92],
      voicing: 'cathedral',
      padCutoffScale: 1.0,
      padQ: 1.1,
      droneMix: 0.78,
      droneDetune: 4,
      choirFloor: 0.16,
      shimmerGain: 0.5,
      hallSend: 1.32,
      hallDecayScale: 1.22,
      layerTrims: { organ: 1.3, choir: 1.2, brass: 1.05 },
    },
  ], { ambienceGain: 0.75 }),

  obsidian: makeVariations([
    {
      id: 'prism-spire',
      name: 'Prism Spire',
      tagline: 'Sharp volcanic glass',
      description: 'Harmonic minor clarity glinting off black glass needles with precise arpeggio geometry and warm magenta sheen.',
      seedSalt: 6113,
      calmMode: 'harmonic',
      altitudeMode: 'lydian',
      combatMode: 'phrygian',
      tempoRange: [64, 108],
      voicing: 'crystalline',
      padCutoffScale: 1.22,
      padQ: 1.35,
      droneMix: 0.85,
      droneDetune: 4.5,
      shimmerGain: 0.46,
      hallSend: 1.18,
      hallDecayScale: 1.1,
      hallDamping: 0.34,
      layerTrims: { sequencer: 1.15, bells: 1.15, bass: 1.1 },
    },
    {
      id: 'violet-dusk',
      name: 'Violet Dusk',
      tagline: 'Velvet alien twilight',
      description: 'Smooth Dorian twilight pads bathed in deep purple dusk reflections without harsh metallic glare.',
      seedSalt: 6143,
      calmMode: 'dorian',
      altitudeMode: 'mixolydian',
      combatMode: 'harmonic',
      tempoRange: [58, 98],
      voicing: 'warm-open',
      padCutoffScale: 1.08,
      padQ: 0.95,
      droneMix: 0.78,
      droneDetune: 3.5,
      choirFloor: 0.08,
      shimmerGain: 0.36,
      hallSend: 1.15,
      layerTrims: { pad: 1.05, theremin: 1.1, choir: 0.95 },
    },
    {
      id: 'glass-magma',
      name: 'Glass & Magma',
      tagline: 'High-contrast synth drive',
      description: 'Restless Phrygian sub-bass colliding with bright plucked glass harmonics.',
      seedSalt: 6163,
      calmMode: 'aeolian',
      altitudeMode: 'dorian',
      combatMode: 'phrygian',
      tempoRange: [68, 116],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.18,
      padQ: 1.65,
      droneMix: 1.0,
      droneDetune: 6,
      shimmerGain: 0.34,
      layerTrims: { bass: 1.2, drums: 1.1, brass: 1.15, pluck: 1.0 },
    },
    {
      id: 'neon-monolith',
      name: 'Neon Monolith',
      tagline: 'Hypnotic nocturnal resonance',
      description: 'Long cathedral decays and stark fifths circling the obsidian shard spires at midnight.',
      seedSalt: 6197,
      calmMode: 'dorian',
      altitudeMode: 'harmonic',
      combatMode: 'phrygian',
      tempoRange: [60, 102],
      voicing: 'cathedral',
      padCutoffScale: 1.02,
      padQ: 1.2,
      droneMix: 0.92,
      droneDetune: 5,
      choirFloor: 0.12,
      shimmerGain: 0.45,
      hallSend: 1.28,
      hallDecayScale: 1.2,
      layerTrims: { organ: 1.2, choir: 1.15, bells: 1.1 },
    },
  ], { ambienceGain: 0.82 }),

  badlands: makeVariations([
    {
      id: 'red-rock-frontier',
      name: 'Red Rock Frontier',
      tagline: 'Wide canyon Americana',
      description: 'Sunbaked Mixolydian chords, acoustic plucks, and noble brass swells made for dusty canyon vistas.',
      seedSalt: 7109,
      calmMode: 'mixolydian',
      altitudeMode: 'major',
      combatMode: 'dorian',
      tempoRange: [64, 108],
      voicing: 'warm-open',
      useSuspensions: false,
      lobbyPulse: true,
      padCutoffScale: 1.28,
      padQ: 0.92,
      droneMix: 0.68,
      droneDetune: 3,
      choirFloor: 0.04,
      shimmerGain: 0.24,
      pluckGain: 0.85,
      layerTrims: { pluck: 1.2, brass: 1.12, strings: 1.1 },
    },
    {
      id: 'canyon-wind',
      name: 'Canyon Wind',
      tagline: 'Lone silhouette in stone',
      description: 'Spacious desert Dorian pads with haunting slide-like theremin phrases answering sculpted cliff echoes.',
      seedSalt: 7129,
      calmMode: 'dorian',
      altitudeMode: 'lydian',
      combatMode: 'phrygian',
      tempoRange: [58, 98],
      voicing: 'sparse-horizon',
      padCutoffScale: 1.12,
      padQ: 1.0,
      droneMix: 0.65,
      droneDetune: 3,
      choirFloor: 0.04,
      hallSend: 1.14,
      hallDecayScale: 1.05,
      layerTrims: { theremin: 1.25, air: 0.85, pad: 0.92 },
    },
    {
      id: 'mesa-rally',
      name: 'Mesa Rally',
      tagline: 'Kinetic off-road pulse',
      description: 'Forward-leaning bass drive and percussive momentum engineered for leaping river fords and switchbacks.',
      seedSalt: 7159,
      calmMode: 'mixolydian',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [72, 118],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.25,
      padQ: 1.3,
      droneMix: 0.82,
      droneDetune: 4,
      layerTrims: { sequencer: 1.2, drums: 1.18, bass: 1.15 },
    },
    {
      id: 'painted-dusk',
      name: 'Painted Dusk',
      tagline: 'Copper sky and bells',
      description: 'Warm Lydian evening stillness illuminated by resonant metallic bells as canyon walls turn ember red.',
      seedSalt: 7187,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'aeolian',
      tempoRange: [58, 96],
      voicing: 'crystalline',
      useSuspensions: false,
      padCutoffScale: 1.24,
      padQ: 0.86,
      droneMix: 0.54,
      droneDetune: 2.5,
      choirFloor: 0.04,
      shimmerGain: 0.34,
      layerTrims: { bells: 1.2, pluck: 1.05, pad: 0.96 },
    },
  ], { ambienceGain: 0.74 }),

  moon: makeVariations([
    {
      id: 'apollo-quiet',
      name: 'Apollo Quiet',
      tagline: 'Vacuum clarity & awe',
      description: 'Crystal-clean Lydian tones floating in pure vacuum silence: zero external wind noise, pure onboard instrumentation.',
      seedSalt: 8111,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'dorian',
      tempoRange: [54, 90],
      voicing: 'sparse-horizon',
      useSuspensions: false,
      padCutoffScale: 1.3,
      padQ: 0.78,
      droneMix: 0.38,
      droneDetune: 2,
      choirFloor: 0,
      shimmerGain: 0.38,
      hallSend: 1.18,
      hallDecayScale: 1.05,
      airGain: 0.04,
      glassGain: 0.92,
      layerTrims: { air: 0.05, pad: 0.9, bells: 1.05 },
    },
    {
      id: 'earthrise',
      name: 'Earthrise',
      tagline: 'Majestic orbital wonder',
      description: 'Lush Major choir swells and noble brass rising slowly over sunlit crater rims.',
      seedSalt: 8147,
      calmMode: 'major',
      altitudeMode: 'lydian',
      combatMode: 'aeolian',
      tempoRange: [58, 96],
      voicing: 'warm-open',
      useSuspensions: false,
      padCutoffScale: 1.36,
      padQ: 0.85,
      droneMix: 0.45,
      droneDetune: 2.5,
      choirFloor: 0.08,
      shimmerGain: 0.42,
      hallSend: 1.2,
      airGain: 0.03,
      layerTrims: { choir: 1.15, strings: 1.15, brass: 1.1, air: 0.05 },
    },
    {
      id: 'sea-of-tranquility',
      name: 'Sea of Tranquility',
      tagline: 'Delicate telemetry & harp',
      description: 'Sparse plucked tones, soft glass shimmer, and distant radio telemetry across endless grey regolith.',
      seedSalt: 8171,
      calmMode: 'dorian',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [56, 92],
      voicing: 'crystalline',
      lobbyPulse: true,
      padCutoffScale: 1.18,
      padQ: 0.8,
      droneMix: 0.32,
      droneDetune: 2,
      choirFloor: 0,
      shimmerGain: 0.45,
      pluckGain: 0.95,
      airGain: 0.02,
      layerTrims: { pluck: 1.25, weather: 1.15, air: 0.04 },
    },
    {
      id: 'low-g-bounce',
      name: 'Low-G Bounce',
      tagline: 'Playful 1/6th gravity synth',
      description: 'Breezy Mixolydian analog arpeggio built to score giant slow-motion crater arcs in lunar gravity.',
      seedSalt: 8191,
      calmMode: 'mixolydian',
      altitudeMode: 'major',
      combatMode: 'dorian',
      tempoRange: [64, 108],
      voicing: 'analogue-pulse',
      useSuspensions: false,
      padCutoffScale: 1.32,
      padQ: 1.08,
      droneMix: 0.55,
      droneDetune: 3,
      choirFloor: 0,
      airGain: 0.02,
      layerTrims: { sequencer: 1.25, theremin: 1.1, drums: 0.95, air: 0.04 },
    },
  ], { ambienceGain: 0.15 }),

  swamp: makeVariations([
    {
      id: 'luminous-fen',
      name: 'Luminous Fen',
      tagline: 'Warm misty wetland',
      description: 'Gentle Dorian and Lydian warmth with earthy low pads, soft harp droplets, and glowing night marsh stillness.',
      seedSalt: 9109,
      calmMode: 'dorian',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [58, 96],
      voicing: 'warm-open',
      padCutoffScale: 1.1,
      padQ: 0.9,
      droneMix: 0.72,
      droneDetune: 3,
      choirFloor: 0.04,
      shimmerGain: 0.34,
      hallSend: 1.12,
      hallDecayScale: 1.0,
      layerTrims: { pad: 1.0, pluck: 1.1, bells: 0.95 },
    },
    {
      id: 'biolume-drift',
      name: 'Biolume Drift',
      tagline: 'Glowing underwater spore mist',
      description: 'Iridescent Major-7th crystalline sparkles drifting effortlessly over olive reed banks and night algae.',
      seedSalt: 9137,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'dorian',
      tempoRange: [60, 98],
      voicing: 'crystalline',
      useSuspensions: false,
      lobbyPulse: true,
      padCutoffScale: 1.24,
      padQ: 0.82,
      droneMix: 0.55,
      droneDetune: 2.5,
      choirFloor: 0,
      shimmerGain: 0.48,
      pluckGain: 0.9,
      layerTrims: { shimmer: 1.2, pluck: 1.2, bells: 1.1 },
    },
    {
      id: 'canopy-pulse',
      name: 'Canopy Pulse',
      tagline: 'Grooving through fog banks',
      description: 'Elastic Mixolydian analog bass and crisp mid-tempo drums gliding between warm reed islands.',
      seedSalt: 9161,
      calmMode: 'mixolydian',
      altitudeMode: 'lydian',
      combatMode: 'phrygian',
      tempoRange: [66, 110],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.18,
      padQ: 1.2,
      droneMix: 0.8,
      droneDetune: 4,
      layerTrims: { bass: 1.12, sequencer: 1.15, drums: 1.08 },
    },
    {
      id: 'night-marsh',
      name: 'Night Marsh',
      tagline: 'Nocturnal water & theremin',
      description: 'Lush Aeolian dusk textures led by a velvety singing theremin above bio-lit waters.',
      seedSalt: 9187,
      calmMode: 'aeolian',
      altitudeMode: 'dorian',
      combatMode: 'phrygian',
      tempoRange: [56, 94],
      voicing: 'sparse-horizon',
      padCutoffScale: 1.04,
      padQ: 0.96,
      droneMix: 0.78,
      droneDetune: 3.5,
      choirFloor: 0.08,
      shimmerGain: 0.4,
      hallSend: 1.18,
      layerTrims: { theremin: 1.25, choir: 1.05, air: 0.8 },
    },
  ], { ambienceGain: 0.85 }),

  ares: makeVariations([
    {
      id: 'blue-sunset',
      name: 'Blue Sunset',
      tagline: 'Thin amber air & blue dusk',
      description: 'Expansive Lydian pads, delicate high bells for two small moons, and attenuated butterscotch wind rush.',
      seedSalt: 10111,
      calmMode: 'lydian',
      altitudeMode: 'major',
      combatMode: 'dorian',
      tempoRange: [58, 98],
      voicing: 'sparse-horizon',
      useSuspensions: false,
      padCutoffScale: 1.28,
      padQ: 0.86,
      droneMix: 0.56,
      droneDetune: 2.5,
      choirFloor: 0.04,
      shimmerGain: 0.36,
      hallSend: 1.15,
      hallDecayScale: 1.05,
      airGain: 0.28,
      layerTrims: { pad: 1.0, bells: 1.1, theremin: 1.1, air: 0.45 },
    },
    {
      id: 'red-frontier',
      name: 'Red Frontier',
      tagline: 'Hopeful pioneer exploration',
      description: 'Heroic Major and Mixolydian brass and warm strings built for launching across 0.38g craters and rift canyons.',
      seedSalt: 10139,
      calmMode: 'major',
      altitudeMode: 'lydian',
      combatMode: 'harmonic',
      tempoRange: [64, 108],
      voicing: 'warm-open',
      useSuspensions: false,
      padCutoffScale: 1.32,
      padQ: 0.92,
      droneMix: 0.65,
      droneDetune: 3,
      choirFloor: 0.06,
      shimmerGain: 0.3,
      airGain: 0.28,
      layerTrims: { strings: 1.18, brass: 1.15, choir: 1.05, air: 0.45 },
    },
    {
      id: 'olympus-drift',
      name: 'Olympus Drift',
      tagline: 'Caldera rim contemplation',
      description: 'Spacious Dorian guitar-like plucks and clean crystal tones floating high over shield volcano frost.',
      seedSalt: 10169,
      calmMode: 'dorian',
      altitudeMode: 'lydian',
      combatMode: 'aeolian',
      tempoRange: [56, 94],
      voicing: 'crystalline',
      lobbyPulse: true,
      padCutoffScale: 1.16,
      padQ: 0.84,
      droneMix: 0.5,
      droneDetune: 2.5,
      choirFloor: 0.04,
      pluckGain: 0.9,
      airGain: 0.25,
      layerTrims: { pluck: 1.2, weather: 1.15, air: 0.4 },
    },
    {
      id: 'dust-storm-drive',
      name: 'Dust Storm Drive',
      tagline: 'High-speed rover surge',
      description: 'Propulsive analog synth sequencer and gritty bass pulse slicing through Martian rust dunes.',
      seedSalt: 10193,
      calmMode: 'mixolydian',
      altitudeMode: 'dorian',
      combatMode: 'phrygian',
      tempoRange: [70, 116],
      voicing: 'analogue-pulse',
      padCutoffScale: 1.24,
      padQ: 1.35,
      droneMix: 0.85,
      droneDetune: 4.5,
      airGain: 0.35,
      layerTrims: { sequencer: 1.25, bass: 1.15, drums: 1.1, air: 0.55 },
    },
  ], { ambienceGain: 0.48 }),
}

export const AUDIO_VARIATION_STORAGE_KEY = 'mira.audioVariations.v1'

export function cleanVariationIndex(raw: unknown): VariationIndex {
  const n = typeof raw === 'number' ? Math.round(raw) : Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  if (n >= 3) return 3
  return n as VariationIndex
}

export function cleanSoundscapeTarget(raw: unknown): SoundscapeTarget {
  if (raw === 'mire') return 'swamp'
  if (typeof raw === 'string' && (SOUNDSCAPE_TARGETS as readonly string[]).includes(raw)) {
    return raw as SoundscapeTarget
  }
  return 'lobby'
}

export function readSavedVariations(): Partial<Record<SoundscapeTarget, VariationIndex>> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(AUDIO_VARIATION_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Partial<Record<SoundscapeTarget, VariationIndex>> = {}
    for (const target of SOUNDSCAPE_TARGETS) {
      if (parsed && target in parsed) out[target] = cleanVariationIndex(parsed[target])
    }
    return out
  } catch {
    return {}
  }
}

export function getSavedVariationIndex(target: SoundscapeTarget): VariationIndex {
  return readSavedVariations()[target] ?? 0
}

export function setSavedVariationIndex(target: SoundscapeTarget, index: number): VariationIndex {
  const clean = cleanVariationIndex(index)
  try {
    if (typeof localStorage !== 'undefined') {
      const next = { ...readSavedVariations(), [target]: clean }
      localStorage.setItem(AUDIO_VARIATION_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    /* Storage optional in headless/private contexts. */
  }
  return clean
}

export function resetSavedVariations(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(AUDIO_VARIATION_STORAGE_KEY)
  } catch {
    /* Storage optional. */
  }
}

export function getSoundscapeVariation(
  target: SoundscapeTarget,
  indexOverride?: number,
): SoundscapeProfile {
  const list = SOUNDSCAPE_CATALOG[target]
  const index = indexOverride !== undefined ? cleanVariationIndex(indexOverride) : getSavedVariationIndex(target)
  return list[index]
}
