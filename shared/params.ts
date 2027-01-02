/**
 * Parameter registry: the spine of the game.
 *
 * Every tunable value (physics, vehicle, sky, terrain, network) is declared once with
 * `defineParam`. The declaration drives the slider UI, the network sync, saved presets and
 * the simulation. This file has no browser or Node dependencies so the server can import it
 * to validate and clamp values.
 *
 * Scope:
 *  - 'world'  shared by everyone in a room, synced through the server
 *  - 'client' personal (graphics quality, camera), never sent
 */

import type { Channel } from './channel'
import { TERRAIN_LOD_CAPS, TERRAIN_LOD_RADII } from './terrainLod'

export type ParamValue = number | boolean

export type LobbySettingsGroup = 'Sun' | 'Planets' | 'Orbits' | 'Camera' | 'Mira name' | 'Opening' | 'Lobby music'

export interface ParamDef<T extends ParamValue = ParamValue> {
  /** Unique dotted id, e.g. 'buggy.traction'. Also the wire key. */
  id: string
  label: string
  /** UI folder, e.g. 'Buggy'. */
  group: string
  scope: 'world' | 'client'
  /** This setting controls the lobby scene and appears in this advanced Settings group. */
  lobbyGroup?: LobbySettingsGroup
  default: T
  /** Numbers only. */
  min?: number
  max?: number
  step?: number
  /** Numeric settings backed by discrete resources. Snap presets and local edits alike. */
  choices?: readonly [number, ...number[]]
  /** Optional legacy numeric aliases applied before clamping and choice snapping. */
  aliases?: Readonly<Record<number, number>>
  /** Apply when the slider is released, not while dragging (e.g. terrain regeneration). */
  deferred?: boolean
  /** Synced and saved like any other, but no settings panel shows it: bookkeeping, not a knob. */
  hidden?: boolean
  /**
   * Numbers only: how the settings UI shows and takes the value, without changing what is
   * stored or sent. Shown = (value - offset) * scale; a negative scale reverses the slider.
   * With `power`, shown = scale * power^(value - offset) instead (planet size in metres from
   * a stored power of two), and `step` gives the slider's step in shown units.
   */
  display?: { offset: number; scale: number; power?: number; step?: number }
}

export interface Param<T extends ParamValue> {
  readonly def: ParamDef<T>
  /** Current value. Cheap enough to read every physics step. */
  value: T
}

export type ParamSource = 'local' | 'remote' | 'preset'
export type ParamListener = (id: string, value: ParamValue, source: ParamSource) => void

const registry = new Map<string, Param<ParamValue>>()
const registryList: Param<ParamValue>[] = []
let worldParamCount = 0
const listeners = new Set<ParamListener>()

/** Beta and production share identical parameter defaults (#680). */
export function defaultForChannel<T extends ParamValue>(def: ParamDef<T>, _channel: Channel): T {
  return def.default
}

/** Retained for channel bootstrap callers; beta and production share identical defaults (#680). */
export function applyChannelDefaults(_channel: Channel): void {}

function isBinaryNumericToggle(def: ParamDef): boolean {
  if (def.choices) return def.choices.length === 2 && def.choices.includes(0) && def.choices.includes(1)
  if (def.min === undefined || def.max === undefined || def.step !== 1) return false
  const lo = def.min < def.max ? def.min : def.max
  const hi = def.min < def.max ? def.max : def.min
  return lo === 0 && hi === 1
}

/** Clamp and coerce a raw value to what the definition allows. */
export function sanitize(def: ParamDef, raw: unknown): ParamValue {
  if (typeof def.default === 'boolean') {
    if (typeof raw === 'boolean') return raw
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw !== 0 : def.default
    if (typeof raw === 'string') {
      const s = raw.trim().toLowerCase()
      if (s === 'true' || s === '1') return true
      if (s === 'false' || s === '0' || s === '') return false
      return def.default
    }
    return def.default
  }
  let n: number
  if (typeof raw === 'number') n = raw
  else if (typeof raw === 'boolean' && isBinaryNumericToggle(def)) n = raw ? 1 : 0
  else if (typeof raw === 'string' && raw.trim() !== '') n = Number(raw)
  else n = def.default as number
  if (!Number.isFinite(n)) n = def.default as number
  if (def.id === 'world.seed' || def.id === 'world.nameSeed') n = Math.round(n)
  if (def.aliases) {
    const rounded = Math.round(n)
    if (Object.prototype.hasOwnProperty.call(def.aliases, rounded)) n = def.aliases[rounded]
  }
  const min = def.min, max = def.max
  if (min !== undefined && max !== undefined) {
    // Some original Mars Explorer sliders run high to low, so order the bounds first.
    const lo = min < max ? min : max
    const hi = min < max ? max : min
    if (n < lo) n = lo
    else if (n > hi) n = hi
  } else if (min !== undefined) {
    if (n < min) n = min
  } else if (max !== undefined) {
    if (n > max) n = max
  }
  if (def.choices) {
    const snapped = def.choices.reduce((best, choice) => Math.abs(choice - n) < Math.abs(best - n) ? choice : best)
    return snapped === 0 ? 0 : snapped
  }
  return n === 0 ? 0 : n
}

/** Declare a parameter. Safe to call again with the same id (hot reload): returns the existing one. */
export function defineParam(def: ParamDef<number>): Param<number>
export function defineParam(def: ParamDef<boolean>): Param<boolean>
export function defineParam<T extends ParamValue>(def: ParamDef<T>): Param<T>
export function defineParam<T extends ParamValue>(def: ParamDef<T>): Param<T> {
  const existing = registry.get(def.id)
  if (existing) return existing as unknown as Param<T>
  const param = { def, value: def.default } as Param<T>
  const entry = param as unknown as Param<ParamValue>
  registry.set(def.id, entry)
  registryList.push(entry)
  if (def.scope === 'world') worldParamCount++
  return param
}

export const reyVehicleAimAssist = defineParam<boolean>({
  id: 'input.reyVehicleAimAssist', label: 'Rey vehicle grapple aim assist', group: 'Input', scope: 'client', default: true,
})

export const waterRippleIsotropic = defineParam<boolean>({
  id: 'water.rippleIsotropic', label: 'Round splash waves', group: 'Water', scope: 'client', default: false,
})
export const waterMeniscus = defineParam({
  id: 'water.meniscus', label: 'Contact and spray highlights', group: 'Water', scope: 'client', default: 0, min: 0, max: 2, step: .05,
})
export const waterSplashSheets = defineParam<boolean>({
  id: 'water.splashSheets', label: 'Vehicle splash curtains and tyre flicks', group: 'Water', scope: 'client', default: false,
})

export const voiceVolume = defineParam<number>({
  id: 'audio.voice', label: 'Voice volume', group: 'Audio', scope: 'client',
  default: 0.85, min: 0, max: 1, step: 0.01,
})
/**
 * How far the game's own sound dips while the player hears someone speaking (#854): 0 is no dip,
 * 1 the deepest (12 dB). Vehicles, the world and music dip; voices and interface cues do not.
 */
export const voiceDuck = defineParam<number>({
  id: 'audio.voiceDuck', label: 'Quieten the game under voices', group: 'Audio', scope: 'client',
  default: 0.35, min: 0, max: 1, step: 0.01,
})
/**
 * The dip's timing (#854). Fade down and fade back are time constants of an exponential
 * approach, not durations: the dip is about 95 percent done after three of them (150 ms at the
 * default) and the return about 1.35 s after the hold ends. The hold is how long the dip stays
 * after the last loud moment of speech, so the game does not surge back between phrases. The
 * same values apply to Nearby and Everyone voices. Hidden: the player's Audio panel has one
 * control for the dip, its depth; these three are tuned through the registry and the link.
 */
export const voiceDuckAttack = defineParam<number>({
  id: 'audio.voiceDuckAttack', label: 'Voice dip: fade down (ms)', group: 'Audio', scope: 'client',
  default: 50, min: 10, max: 500, step: 5, hidden: true,
})
export const voiceDuckRelease = defineParam<number>({
  id: 'audio.voiceDuckRelease', label: 'Voice dip: fade back (ms)', group: 'Audio', scope: 'client',
  default: 450, min: 50, max: 2000, step: 10, hidden: true,
})
export const voiceDuckHold = defineParam<number>({
  id: 'audio.voiceDuckHold', label: 'Voice dip: hold after speech (ms)', group: 'Audio', scope: 'client',
  default: 600, min: 100, max: 2000, step: 10, hidden: true,
})
/**
 * Nearby speech is muffled while the listener is under a liquid and rings inside a cavern, as
 * engines do (#868). On for everyone: the owner's choice, 1 January 2027. The Everyone
 * channel stays clear whatever this says.
 */
export const voiceWorld = defineParam({
  id: 'audio.voiceWorld', label: 'Nearby voices follow water and caves', group: 'Audio', scope: 'client',
  default: true,
})
export const voiceRange = defineParam<number>({
  id: 'audio.voiceRange', label: 'Spatial voice range (m)', group: 'Audio', scope: 'client',
  default: 800, min: 100, max: 1600, step: 10,
})
/** Procedural surface-reactive tyre and ground micro-foley (snow crunch, sand hiss, volcanic gravel, wet shore squelch; #1355). */
export const surfaceFoleyVolume = defineParam<number>({
  id: 'audio.surfaceFoley', label: 'Surface micro-foley volume', group: 'Audio', scope: 'client',
  default: 0, min: 0, max: 2, step: 0.05,
})
/** Seeded planetary ambient micro-beds: wind gusts, distant glacial ice creaks, and lava ember crackle (#1355). */
export const planetaryAmbienceVolume = defineParam<number>({
  id: 'audio.planetaryAmbience', label: 'Planetary micro-beds volume', group: 'Audio', scope: 'client',
  default: 0.65, min: 0, max: 2, step: 0.05,
})
/** Event rate scale for procedural ice creaks and ember crackle inside planetary micro-beds (#1355). */
export const planetaryAmbienceDensity = defineParam<number>({
  id: 'audio.planetaryAmbienceDensity', label: 'Planetary micro-bed event density', group: 'Audio', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05, hidden: true,
})
// Retain the old preference for saved settings. The Dimensional portal now controls access.
export const sunPortal = defineParam({
  id: 'lobby.sunPortal', label: 'SolarForge', hidden: true, group: 'Graphics', lobbyGroup: 'Sun',
  scope: 'client', default: true,
})

export const adaptiveTerrainDetail = defineParam({
  id: 'terrain.adaptiveDetail', label: 'Adaptive terrain detail distance', group: 'Terrain', scope: 'client', default: true,
})
export const autoTerrainDetail = defineParam({
  id: 'terrain.autoDetail', label: 'Auto-optimize terrain detail', group: 'Terrain', scope: 'client', default: true,
})
export const flightRadius = defineParam<number>({
  id: 'terrain.flightRadius', label: 'Planet radius in flight (multiplier)', group: 'Terrain', scope: 'client',
  default: 1.95, min: 1, max: 2.6, step: 0.05,
})
export const flightFanout = defineParam<number>({
  id: 'terrain.flightFanout', label: 'Mountain spread in flight (1 natural)', group: 'Terrain', scope: 'client',
  default: 0.35, min: 0, max: 1, step: 0.05,
})
export const terrainLodRadius = defineParam<number>({
  id: 'terrain.lodRadius', label: 'Terrain ring radius (cells)', group: 'Terrain', scope: 'client',
  default: 32, min: 32, max: 96, step: 16, choices: TERRAIN_LOD_RADII,
})
export const terrainLodMaxStep = defineParam<number>({
  id: 'terrain.lodMaxStep', label: 'Coarsest terrain cell (m, 0 uncapped)', group: 'Terrain', scope: 'client',
  default: 0, min: 0, max: 64, step: 16, choices: TERRAIN_LOD_CAPS,
})
export const terrainLodBias = defineParam<number>({
  id: 'terrain.lodBias', label: 'Terrain cutover blend width', group: 'Terrain', scope: 'client',
  default: 1, min: 0.5, max: 2, step: 0.1,
})
/** Room voice, the host's switch (src/voice/VoiceControl.ts). Off ends everyone's voice in the room. */
export const voiceOn = defineParam({
  id: 'voice.on', label: 'Room voice (host only)', group: 'Game', scope: 'world', default: true, hidden: true,
})

export const params = {
  get count(): number { return registry.size },
  get worldCount(): number { return worldParamCount },
  all(): Param<ParamValue>[] {
    return registryList.slice()
  },
  get(id: string): Param<ParamValue> | undefined {
    return registry.get(id)
  },
  /** Set a value. Returns false if the id is unknown or the value did not change. */
  set(id: string, raw: unknown, source: ParamSource = 'local'): boolean {
    const p = registry.get(id)
    if (!p) return false
    const v = sanitize(p.def, raw)
    if (v === p.value) return false
    p.value = v
    if (listeners.size > 0) {
      for (const l of listeners) {
        try {
          l(id, v, source)
        } catch {
          // Isolate a failing listener so remaining subscribers and applySnapshot batches finish cleanly.
        }
      }
    }
    return true
  },
  onChange(listener: ParamListener): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  /** All shared values, for late joiners and presets. */
  snapshot(scope: 'world' | 'client' | 'all' = 'world', overridesOnly = false): Record<string, ParamValue> {
    const out: Record<string, ParamValue> = {}
    const allScopes = scope === 'all'
    for (let i = 0; i < registryList.length; i++) {
      const p = registryList[i]
      if (overridesOnly && p.value === p.def.default) continue
      if (allScopes || p.def.scope === scope) out[p.def.id] = p.value
    }
    return out
  },
  applySnapshot(values: Record<string, unknown>, source: ParamSource = 'remote'): void {
    if (!values || typeof values !== 'object') return
    for (const id in values) {
      if (Object.prototype.hasOwnProperty.call(values, id)) this.set(id, values[id], source)
    }
  },
}

// ---------------------------------------------------------------------------------------
// Core world parameters. Feature modules define their own next to the code that reads them.
// ---------------------------------------------------------------------------------------

/** Positive number, metres per second squared, pulling down. Original range 0.81 to 18.81. */
export const worldGravity = defineParam({
  id: 'world.gravity', label: 'Gravity (m/s²)', group: 'World', scope: 'world',
  default: 9.81, min: 0.81, max: 18.81, step: 0.01,
})

// Shared periods in seconds. Keep them fixed across clients and quality levels.
export const PERILUNE_PERIODS = { rotor: 8, bridge: 15 } as const

export const MARS_GRAVITY = 3.72
export const MARS_ATMOSPHERE = 0.32
/** Flight density relative to Earth. The Moon keeps its clear sky at every setting. */
export const worldAtmosphere = defineParam({
  id: 'world.atmosphere', label: 'Atmospheric Density', group: 'World', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.01,
})

// Stable numeric wire values. Links may also name the weather directly.
export const VOLCANIC_SKIES = ['auto', 'void-ion-ring', 'lenticular-anvil', 'pyrocumulus-lightning', 'laminar-strata-rays'] as const
export const volcanicSkyRegime = defineParam<number>({
  id: 'weather.volcanicSkyRegime', group: 'Weather', scope: 'world',
  label: 'Volcanic sky (0 Auto, 1 Ion ring, 2 Lenticular anvil, 3 Dry lightning, 4 Ash rays)',
  default: 0, min: 0, max: 4, step: 1, choices: [0, 1, 2, 3, 4], deferred: true,
})
/**
 * The volcanic skies' own settings (#1373, second pass). All are uniforms: a change builds no shader.
 * They belong to the world, so a room sees one sky, and reset with the recipe like the sky's choice.
 */
export const volcanicSkySeed = defineParam<number>({
  id: 'weather.volcanicSkySeed', group: 'Weather', scope: 'world',
  label: 'Volcanic sky seed (0 follows the world)', default: 0, min: 0, max: 9999, step: 1,
})
export const volcanicSkyLight = defineParam<number>({
  id: 'weather.volcanicSkyLight', group: 'Weather', scope: 'world',
  label: 'Volcanic sky: sun and moon light on cloud and ash', default: 1, min: 0, max: 3, step: 0.05,
})
export const volcanicSkyGlow = defineParam<number>({
  id: 'weather.volcanicSkyGlow', group: 'Weather', scope: 'world',
  label: 'Volcanic sky: vent glow and embers', default: 1, min: 0, max: 3, step: 0.05,
})
export const volcanicSkyDensity = defineParam<number>({
  id: 'weather.volcanicSkyDensity', group: 'Weather', scope: 'world',
  label: 'Volcanic sky: cloud, ash and plume density', default: 1, min: 0.25, max: 2, step: 0.05,
})
export const volcanicRingTilt = defineParam<number>({
  id: 'weather.volcanicRingTilt', group: 'Weather', scope: 'world',
  label: 'Ion ring: tilt (degrees)', default: 0, min: -35, max: 35, step: 1,
})
export const volcanicRingBrightness = defineParam<number>({
  id: 'weather.volcanicRingBrightness', group: 'Weather', scope: 'world',
  label: 'Ion ring: brightness', default: 1, min: 0, max: 3, step: 0.05,
})
export const volcanicLenticularCaps = defineParam<number>({
  id: 'weather.volcanicLenticularCaps', group: 'Weather', scope: 'world',
  label: 'Lenticular anvil: caps in the stack', default: 3, min: 1, max: 3, step: 1,
})
export const volcanicStormRate = defineParam<number>({
  id: 'weather.volcanicStormRate', group: 'Weather', scope: 'world',
  // No faster than 2: the thunder of a stroke must arrive inside its own window (WorldAudio.thunder).
  label: 'Dry lightning: strokes (1 is one every 12 s)', default: 1, min: 0.25, max: 2, step: 0.05,
})
export const volcanicAshRays = defineParam<number>({
  id: 'weather.volcanicAshRays', group: 'Weather', scope: 'world',
  label: 'Ash layers: light shafts', default: 1, min: 0, max: 3, step: 0.05,
})
/** Every setting above, for the lists that reset or share a world's sky. */
export const VOLCANIC_SKY_SETTINGS: readonly string[] = [
  volcanicSkySeed, volcanicSkyLight, volcanicSkyGlow, volcanicSkyDensity, volcanicRingTilt,
  volcanicRingBrightness, volcanicLenticularCaps, volcanicStormRate, volcanicAshRays,
].map(p => p.def.id)

/** Contact samples per metre as a fraction of the full Glacial wake. */
export const snowWakeDensity = defineParam<number>({
  id: 'fx.snowWakeDensity', label: 'Snow wake density', group: 'Effects', scope: 'client',
  default: 1, min: 0, max: 1, step: .05,
})

export const spindrift = defineParam<number>({
  id: 'weather.spindrift', label: 'Blowing snow and ice crystals (0 off, 1 light, 2 full)', group: 'Weather', scope: 'client',
  default: 2, min: 0, max: 2, step: 1,
})
export const seaDrift = defineParam<number>({
  id: 'weather.seaDrift', label: 'Low winding snow drift over a frozen sea (0 off, 1 on)', group: 'Weather', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
export const sandGusts = defineParam<number>({
  id: 'weather.sandGusts', label: 'Wind-transport sand gusts on Desert and Mars (0 off, 1 light, 2 full)', group: 'Weather', scope: 'client',
  default: 2, min: 0, max: 2, step: 1,
})

export const localizedThermals = defineParam<number>({
  id: 'weather.localizedThermals', label: 'Localized thermals', group: 'Weather', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})
export const thermalRadius = defineParam<number>({
  id: 'weather.thermalRadius', label: 'Thermal radius scale', group: 'Weather', scope: 'world',
  default: 1, min: 0.5, max: 2, step: 0.05,
})
export const thermalClimb = defineParam<number>({
  id: 'weather.thermalClimb', label: 'Thermal climb limit (m/s)', group: 'Weather', scope: 'world',
  default: 5, min: 1, max: 8, step: 0.1,
})

export const waterWakeCaustics = defineParam<number>({
  id: 'water.wakeCaustics', label: 'Wake and splash caustics', group: 'Water', scope: 'client',
  default: 0, min: 0, max: 1, step: 1,
})

/** Strength of the vehicle contact patch when both real shadow paths are off. */
export const vehicleGroundShade = defineParam({
  id: 'vehicle.groundShade', label: 'Vehicle ground shade', group: 'Graphics', scope: 'client',
  default: 0, min: 0, max: 1, step: 0.01,
})

/** Altitude of the lava or sea surface in metres. */
export const worldLavaAltitude = defineParam({
  id: 'world.lavaAltitude', label: 'Sea level (m)', group: 'World', scope: 'world',
  default: 0, min: -80, max: 60, step: 0.5,
})

const snowFinish = { group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 0.01 } as const
export const snowRidges = defineParam({ ...snowFinish, id: 'terrain.snowRidges', label: 'Snow ridge relief' })
export const snowGlaze = defineParam({ ...snowFinish, id: 'terrain.snowGlaze', label: 'Snow glaze in hollows' })
export const snowGlints = defineParam({ ...snowFinish, id: 'terrain.snowGlints', label: 'Snow crystal glints' })
/**
 * Sun-driven microfacet snow glints (#1473): 1 evaluates seeded crystal facets against the sun
 * half-vector inside direct lighting so crystals flash with sun motion and vanish in shadows;
 * 0 keeps the earlier view-only glints. A quality level sets it (src/core/quality.ts).
 */
export const snowSunGlints = defineParam({
  id: 'terrain.snowSunGlints', label: 'Sunlit snow crystal glints', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

export const seaIceGlint = defineParam<number>({
  id: 'terrain.seaIceGlint', label: 'Sea ice highlight facets', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

/** Shared terrain seed. A world is a seed plus a parameter set. */
export const worldSeed = defineParam({
  id: 'world.seed', label: 'Seed', group: 'World', scope: 'world',
  default: 1, min: 1, max: 999999, step: 1, deferred: true,
})

/** Seconds from room time to the Desert families' timetable. A visitor
 * opening a world on a ride sets it once. Later arrivals read the same
 * value without moving the sun or any other animal's clock. */
export const lizardOffset = defineParam<number>({
  id: 'fauna.lizardOffset', label: 'Desert lizard clock (s)', group: 'World: Animals', scope: 'world',
  default: 0, min: -288, max: 288, hidden: true,
})

/**
 * The world's name, kept apart from its seed so a new seed does not rename the planet, and
 * synced and saved like any world setting. It is a number until names can be typed:
 *  - above 0, the seed of a generated name (src/world/worldName.ts);
 *  - 0, the name the world's seed gave before names had their own setting, so worlds
 *    saved and links shared before this keep the names they were shown with;
 *  - below 0, that older name of the seed -n, pinned when a seed is changed under it.
 */
export const worldNameSeed = defineParam({
  id: 'world.nameSeed', label: 'Name seed', group: 'World', scope: 'world',
  default: 0, min: -999999, max: 999999999, step: 1,
})

export const jetRepulsors = defineParam<number>({ id: 'jet.repulsors', label: 'Hover thruster presence', group: 'Jet', scope: 'world', default: 1, min: 0, max: 2, step: .05 })
export const jetCatchDuration = defineParam<number>({ id: 'jet.catchDuration', label: 'Hover thruster engagement (s)', group: 'Jet', scope: 'world', default: .45, min: .05, max: 1, step: .05 })

/**
 * The jet's belly lift thrusters, drawn while jet.repulsors is above 0: physical exhaust jets,
 * not maglev rings, and about half as intense as the rings of v26.12.607 (the owner, 6 December
 * 2026, issue 367: "make them about twice as subtle ... they should look like actual physical
 * thrusters and not maglev"). How much further a jet reaches and how much brighter it burns
 * under load; how fast its shock diamonds drift under load (0, the default, stands them still);
 * and the light of the whole jet, at rest and under load alike.
 */
export const jetPortReach = defineParam<number>({ id: 'jet.portReach', label: 'Hover thruster reach under load', group: 'Jet', scope: 'client', default: 1.75, min: 0, max: 7, step: .05 })
export const jetPortGlow = defineParam<number>({ id: 'jet.portGlow', label: 'Hover thruster brightness under load', group: 'Jet', scope: 'client', default: .75, min: 0, max: 4, step: .05 })
export const jetPortTravel = defineParam<number>({ id: 'jet.portTravel', label: 'Hover thruster shock drift under load (per s)', group: 'Jet', scope: 'client', default: 0, min: 0, max: 6, step: .1 })
export const jetPortIntensity = defineParam<number>({ id: 'jet.portIntensity', label: 'Hover thruster intensity', group: 'Jet', scope: 'client', default: .5, min: 0, max: 2, step: .05 })

export const MAX_WORLD_VEHICLES = 12
export const MAX_WORLD_BOTS = MAX_WORLD_VEHICLES - 1
export const sunNightSkyFill = defineParam({ id: 'sun.nightSkyFill', label: 'Atmospheric night fill', group: 'Sun', scope: 'world', default: 0.38, min: 0, max: 2, step: 0.01 })
// Whole turns per tile keep both copies of a terrain seam at the same solar hour.
export const sunSpatialScale = defineParam({ id: 'sun.spatialScale', label: 'Solar turns per tile', group: 'Sun', scope: 'world', default: 1, min: 0, max: 4, step: 1 })

export const botCount = defineParam({ id: 'bots.count', label: 'Bot count', group: 'Bots', scope: 'world', default: 4, min: 0, max: MAX_WORLD_BOTS, step: 1 })
/**
 * How much of its landing margin a bot Buggy may spend on a deliberate flip (#596). 0 keeps the
 * full margin, so bots flip only where low gravity gives them room; 1 lets long standard-gravity
 * flights fit a full turn. On in beta for the owner's sign-off.
 */
export const botFlipBoldness = defineParam({
  id: 'bots.flipBoldness', label: 'Flip boldness', group: 'Bots', scope: 'world', default: 1, min: 0, max: 1, step: 0.05,
})

export const driverTrails = defineParam({
  id: 'hud.driverTrails', label: 'Driver trails', group: 'Interface', scope: 'client', default: true,
})
export const driverTrailReach = defineParam<number>({
  id: 'gfx.driverTrailReach', label: 'Driver trail range (m)', group: 'Terrain', scope: 'client',
  default: 110, min: 0, max: 160, step: 5,
})

/** Numeric IDs also appear in exported personal settings. ID 1 is reserved for legacy Frost. */
export const GLASS_LIQUID = 0, GLASS_FLAT = 2, GLASS_HOLODECK = 3
export const glassStyle = defineParam<number>({
  id: 'hud.glass', label: 'Style', group: 'Interface', scope: 'client', default: GLASS_HOLODECK, min: GLASS_LIQUID, max: GLASS_HOLODECK, step: 1,
})
export const surfaceCoverage = defineParam<number>({
  id: 'hud.surfaceCoverage', label: 'Tint', group: 'Interface', scope: 'client', default: 65, min: 0, max: 100, step: 1,
})

/** Airborne wheel-inertia pitch authority (rad/s²) under throttle or braking (#513, #692). */
export const buggyAirGyroPitch = defineParam({
  id: 'buggy.airGyroPitch', label: 'Airborne pitch authority', group: 'Buggy', scope: 'world',
  default: 4.8, min: 0, max: 15, step: 0.1,
})
/**
 * Air attitude arming (#712), shared by every wheeled vehicle with throttle attitude control.
 * Throttle, reverse or brake held unchanged since takeoff gives no air pitch; changing it with the
 * wheels off the ground arms it and the gyro acts on that step, with no confirm wait (the owner,
 * 17 December 2026). `airArmChange` is how far the throttle must move from its takeoff value to
 * count as a change, at least (at its largest, 1, a press from neutral to full still counts; a key or a full press moves it 1 or 2; a held analog stick's drift stays
 * under it), and `airArmLanding` how long a wheel must stay down before the flight is over and
 * every input disarms (so a single scrape in the middle of a jump does not end it).
 */
export const vehicleAirArmChange = defineParam({
  id: 'vehicle.airArmChange', label: 'Air control: throttle change to arm', group: 'Vehicle', scope: 'world',
  default: 0.2, min: 0.02, max: 1, step: 0.01,
})
export const vehicleAirArmLanding = defineParam({
  id: 'vehicle.airArmLanding', label: 'Air control: landing hold (s)', group: 'Vehicle', scope: 'world',
  default: 0.1, min: 0, max: 0.5, step: 0.01,
})
/**
 * Powered e-brake drift trial (#550): off by default (identical on beta and production per #680).
 * Keeps the stock initial rear-lock breakaway, then eases sustained rear brake drag while keeping
 * rear side grip loose so wheeled builds (especially 6x6 Leviathans) carry speed through wide arcs.
 */
export const vehicleEbrakeDriftTrial = defineParam<boolean>({
  id: 'vehicle.ebrakeDriftTrial', label: 'Longer e-brake drift (trial)', group: 'Vehicle', scope: 'world',
  default: false,
})
/**
 * Brake and steer spins on ice and snow (#2059, src/vehicles/chassis/BrakeSpin.ts). Holding the brake
 * with steering turns every vehicle in flat circles as it slides. 0 is the old braking everywhere.
 */
const SPIN = { group: 'Vehicle', scope: 'world' as const }
export const vehicleSpin = defineParam({ ...SPIN, id: 'vehicle.spin', label: 'Brake and steer spins on ice', default: 1, min: 0, max: 1, step: 0.05 })
/** Surface grip at and below which the spin is whole, and at and above which there is none (land ice 0.55, wet ground 0.85). */
export const vehicleSpinGripFull = defineParam({ ...SPIN, id: 'vehicle.spinGripFull', label: 'Full spins at this surface grip or less', default: 0.6, min: 0.05, max: 1.5, step: 0.05 })
export const vehicleSpinGripFrom = defineParam({ ...SPIN, id: 'vehicle.spinGripFrom', label: 'No spins at this surface grip or more', default: 0.85, min: 0.1, max: 1.5, step: 0.05 })
/** Turn rate (deg/s) a spin at full steering settles at. */
export const vehicleSpinRate = defineParam({ ...SPIN, id: 'vehicle.spinRate', label: 'Spin turn rate (deg/s)', default: 180, min: 45, max: 360, step: 5 })
/** Share of its sideways grip a tyre keeps while it pushes against the spin: the rear tyres as it starts. */
export const vehicleSpinLooseGrip = defineParam({ ...SPIN, id: 'vehicle.spinLooseGrip', label: 'Grip of a tyre that fights the spin', default: 0.18, min: 0, max: 1, step: 0.01 })
/** How much the brakes work the inside wheels alone, and the throttle the outside wheels alone. */
export const vehicleSpinBrakeBias = defineParam({ ...SPIN, id: 'vehicle.spinBrakeBias', label: 'Inside wheel braking in a spin', default: 1, min: 0, max: 1, step: 0.05 })
export const vehicleSpinDriveBias = defineParam({ ...SPIN, id: 'vehicle.spinDriveBias', label: 'Outside wheel drive in a spin', default: 1, min: 0, max: 1, step: 0.05 })
/** Share of its grip an outside wheel's motor pulls with off the throttle while the spin builds: heavy trucks need it to come round. */
export const vehicleSpinAssist = defineParam({ ...SPIN, id: 'vehicle.spinAssist', label: 'Outside wheel pull in a spin, off the throttle', default: 0.2, min: 0, max: 1, step: 0.05 })
/** Share of its grip a wheel brakes with once the spin is up to speed: more stops sooner, less slides and turns for longer. */
export const vehicleSpinDrag = defineParam({ ...SPIN, id: 'vehicle.spinDrag', label: 'Braking once a spin is up to speed', default: 0.3, min: 0, max: 1, step: 0.05 })
/** Steering (0 to 1) that asks for a spin; less is straight braking. */
export const vehicleSpinSteer = defineParam({ ...SPIN, id: 'vehicle.spinSteer', label: 'Steering that starts a spin', default: 0.15, min: 0.05, max: 0.9, step: 0.05 })
/** Speed (m/s) below which the brake only stops the vehicle. */
export const vehicleSpinMinSpeed = defineParam({ ...SPIN, id: 'vehicle.spinMinSpeed', label: 'Slowest spin (m/s)', default: 3, min: 0.5, max: 15, step: 0.5 })
/**
 * Most rear grip a brake, throttle and steer drift keeps, under each vehicle's own handbrake setting. At 1 every
 * vehicle drifts on dry ground as tuned. Lower is looser: at 0.5 Omega Tracks circles, and a Balanced Buggy stays sideways.
 */
export const vehicleSpinDryGrip = defineParam({ ...SPIN, id: 'vehicle.spinDryGrip', label: 'Most rear grip in a handbrake turn', default: 1, min: 0.1, max: 1.5, step: 0.05 })
/**
 * Omni-angle tire-to-terrain collision and rotational self-righting torque (#1270).
 * Gives every wheeled vehicle physical omni-directional tire support when rolled, inverted, or
 * scraping steep banks/cliffs, and applies real contact-plane tread traction at the contact lever
 * arm (`r x F`) so spinning and steering tyres physically roll the vehicle back onto its wheels.
 */
export const vehicleOmniTireCollision = defineParam<number>({
  id: 'vehicle.omniTireCollision', label: 'Omni-angle tyre collision', group: 'Vehicle', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})
/** Multiplier on omni-angle tyre rotational traction force during off-camber and side-lying contacts (#1270). */
export const vehicleOmniTireTorque = defineParam<number>({
  id: 'vehicle.omniTireTorque', label: 'Omni-angle tyre righting torque', group: 'Vehicle', scope: 'world',
  default: 1, min: 0, max: 2.5, step: 0.05,
})
/** Pneumatic sidewall and omni-angle tyre contact stiffness scale (#1270). */
export const vehicleOmniTireStiffness = defineParam<number>({
  id: 'vehicle.omniTireStiffness', label: 'Omni-angle tyre stiffness', group: 'Vehicle', scope: 'world',
  default: 1, min: 0.4, max: 2, step: 0.05,
})
/** Airborne gyroscopic roll authority (rad/s²) from steered spinning wheels (#513). */
export const buggyAirGyroRoll = defineParam({
  id: 'buggy.airGyroRoll', label: 'Airborne roll authority', group: 'Buggy', scope: 'world',
  default: 5.2, min: 0, max: 15, step: 0.1,
})
/** Cooperative held midair air-roll authority (rad/s²) with asymmetric horizon recovery (#555). */
export const buggyAirRoll = defineParam({
  id: 'buggy.airRoll', label: 'Airborne held roll', group: 'Buggy', scope: 'world',
  default: 3.2, min: 0, max: 10, step: 0.2,
})
/**
 * Rough-ground mid-turn bump stability (#4): holds counter-steer continuity briefly across
 * 1-2 wheel bump unloads, delays airborne 4WS unlock on low bump hops, and gently damps
 * mid-air yaw spin on crests without pitch/roll auto-levelling.
 */
export const buggyRoughGroundAssist = defineParam({
  id: 'buggy.roughGroundAssist', label: 'Rough-ground assist', group: 'Buggy', scope: 'world',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** Airborne four-wheel steering max reach (degrees) unlocked at all speeds (#513). */
export const buggyAirMaxSteer = defineParam({
  id: 'buggy.airMaxSteer', label: 'Airborne 4WS reach (deg)', group: 'Buggy', scope: 'world',
  default: 45, min: 15, max: 55, step: 1,
})
/** Baja shock main spring stiffness multiplier (1.0 default; #688). */
export const buggySpringRate = defineParam({
  id: 'buggy.springRate', label: 'Spring stiffness', group: 'Buggy', scope: 'world',
  default: 1, min: 0.5, max: 1.8, step: 0.05,
})
/** Baja progressive hydraulic bump-stop velocity dissipation factor (#688). */
export const buggyBumpDamp = defineParam({
  id: 'buggy.bumpDamp', label: 'Hydraulic bump-stop damping', group: 'Buggy', scope: 'world',
  default: 3.5, min: 0, max: 8, step: 0.25,
})
/** Baja suspension wheel travel at rest/low speed in metres (0.40 default; #688). */
export const buggyTravel = defineParam({
  id: 'buggy.travel', label: 'Suspension travel (m)', group: 'Buggy', scope: 'world',
  default: 0.4, min: 0.25, max: 0.7, step: 0.02,
})

/** Maglev leveling stiffness (rad/s²) while Zorbed and grappled in the air (#515). */
export const zorbMaglevLevel = defineParam({
  id: 'zorb.maglevLevel', label: 'Tethered Zorb leveling', group: 'Zorb', scope: 'world',
  default: 10, min: 0, max: 25, step: 0.5,
})
/** Lateral-acceleration turn banking gain while Zorbed and grappled (#515). */
export const zorbMaglevBank = defineParam({
  id: 'zorb.maglevBank', label: 'Tethered Zorb turn bank', group: 'Zorb', scope: 'world',
  default: 0.45, min: 0, max: 1.2, step: 0.05,
})

/**
 * Tyre grip multiplier on Glacial's snowy/opaline glacier land terrain and frozen inland lakes (#1277).
 * Moderately increased from 0.35 to 0.55 so driving, turning, climbing, and braking on Glacial snow
 * feel confident and responsive while keeping a pleasant wintry slide relative to dry ground (1.0).
 */
export const surfaceIceGrip = defineParam({
  id: 'surface.grip.ice', label: 'Tyre grip on ice', group: 'Surfaces', scope: 'world',
  default: 0.55, min: 0.05, max: 1.5, step: 0.05,
})
/** Floating slabs rock under the vehicle. The fixed sea around them is skating ice (#1403). */
export const surfaceIceSlabGrip = defineParam({
  id: 'surface.grip.iceSlab', label: 'Tyre grip on floating ice slabs', group: 'Surfaces', scope: 'world',
  default: 0.9, min: 0.05, max: 1.5, step: 0.05,
})
export const surfaceIceSlabFriction = defineParam({
  id: 'surface.friction.iceSlab', label: 'Collider friction on floating ice slabs', group: 'Surfaces', scope: 'world',
  default: 0.45, min: 0.05, max: 1.0, step: 0.05,
})
export const surfaceSeaIceGrip = defineParam({
  id: 'surface.grip.seaIce', label: 'Tyre grip on the frozen sea', group: 'Surfaces', scope: 'world',
  default: 0.25, min: 0.05, max: 1.5, step: 0.05,
})
export const surfaceSeaIceFriction = defineParam({
  id: 'surface.friction.seaIce', label: 'Collider friction on the frozen sea', group: 'Surfaces', scope: 'world',
  default: 0.06, min: 0.05, max: 1.0, step: 0.01,
})

/**
 * Organic asymmetric celestial convergence alignment (#1616, #1671).
 * 0 is OFF (default, strictly zero-delta normal orbital ephemeris and identical channel parity).
 * Values in (0, 1] smoothly gather 3 bodies in an asymmetric non-collinear composition above
 * the horizon with varied sizes, altitudes, and coherent crescent-to-gibbous lighting.
 */
export const skyConvergence = defineParam({
  id: 'sky.convergence',
  label: 'Celestial convergence (0 off, 1 aligned)',
  group: 'Sky',
  scope: 'client',
  default: 0,
  min: 0,
  max: 1,
  step: 0.005,
})

/**
 * Composition selector for celestial convergence when sky.convergence > 0 (#1671):
 * 0 = organic-triad (asymmetric 3-body convergence with glacial moon, default),
 * 1 = ringed-conjunction (close ice-ringed pair + distant high wanderer),
 * 2 = glacial-moon-triad (prominent cratered glacial moon + two distant worlds).
 */
export const skyConvergenceStyle = defineParam({
  id: 'sky.convergenceStyle',
  label: 'Celestial convergence layout (0 triad, 1 ringed, 2 moon)',
  group: 'Sky',
  scope: 'client',
  default: 0,
  min: 0,
  max: 2,
  step: 1,
})

/**
 * Canonical procedural overhead icy planetary ring arch on Glacial (Sylnathea) (#1671, #1678).
 * 1 is full default strength; 0 suppresses the overhead arch cleanly (also serves as A/B GPU probe switch).
 */
export const skyGlacialRing = defineParam({
  id: 'sky.glacialRing',
  label: 'Glacial icy ring arch (0 off, 1 full)',
  group: 'Sky',
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 0.05,
})
