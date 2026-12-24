/**
 * Solar Audio Lab (`?section=audio` / `?forge=audio`):
 * Live studio workbench to audition Mira's Lobby music and all ten planetary biomes across
 * four creative variations per environment, real-time gameplay state radios (explore, cruise,
 * high altitude, laser battle, submerged, lava, KOTH, midnight, landmark), and mix sliders.
 *
 * Uses 100% live Web Audio synthesis matching gameplay (`Score`, `ScoreSynth`, `BiomeAmbience`,
 * `UnderwaterAmbience`, `LandmarkVoice`, `synthCue`). AudioContext initializes lazily inside the
 * first Play click to satisfy Safari and iPadOS autoplay rules.
 */
import { params, worldSeed, type Param } from '../../../shared/params'
import { underwaterAmbience as underwaterVolume } from '../../../shared/previewParams'
import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import { PLANETS, planetById, type PlanetRecipe } from '../../world/planets'
import { AtmosphericMix } from '../../audio/AtmosphericMix'
import { airGain, atmoDensity } from '../../audio/atmoAcoustics'
import { BiomeAmbience } from '../../audio/BiomeAmbience'
import { synthCue } from '../../audio/Cues'
import { cuesVolume, effectsVolume, masterVolume, musicMuted, musicVolume, muted, worldVolume } from '../../audio/params'
import { Engine, noiseBuffer, unit, type MotionAudio } from '../../audio/Engine'
import { LandmarkVoice } from '../../audio/landmarkVoice'
import { UnderwaterAmbience } from '../../audio/UnderwaterAmbience'
import { landmarkResonance } from '../../world/terrain/landmarkResonance'
import { GROUNDS } from '../../audio/score/demo'
import {
  Score,
  biomeVariation,
  lobbyGlass,
  lobbyHall,
  lobbyPad,
  lobbyPluck,
  lobbyShimmer,
  lobbyStyle,
  scoreEnergy,
  scoreLite,
  scoreNetworkHall,
  scoreReverb,
  scoreTagNotes,
  scoreTempo,
  scoreWeather,
  type ScoreInput,
} from '../../audio/score/Score'
import { worldThemeFor } from '../../audio/score/WorldThemes'
import { LAYERS, applySubmerge, type Layer } from '../../audio/score/ScoreSynth'
import {
  GAMEPLAY_STATES,
  SOUNDSCAPE_CATALOG,
  SOUNDSCAPE_TARGETS,
  cleanSoundscapeTarget,
  cleanVariationIndex,
  gameplayStateById,
  getSoundscapeVariation,
  readSavedVariations,
  setSavedVariationIndex,
  type GameplayStateId,
  type SoundscapeProfile,
  type SoundscapeTarget,
  type VariationIndex,
} from '../../audio/score/soundscapes'

interface LabAudioState {
  target: SoundscapeTarget
  variation: VariationIndex
  gameplayState: GameplayStateId
  travelOverride?: number
  seed: number
  speed: number
  throttle: number
  airborne: boolean
  clearance: number
  altitude: number
  submerged: number
  lava: number
  heat: number
  holding: boolean
  contested: boolean
  progress: number
  wind: number
  hour: number
  landmarkDist: number
  growth: number
  autoBattle: boolean
  ground: number
  masterVolume: number
  warmth: number
  shimmer?: number
  ambienceLevel: number
  enableScore: boolean
  enableBiome: boolean
  enableUnderwater: boolean
  enableLandmark: boolean
  enableBattleSfx: boolean
}

function travelForPreset(id: GameplayStateId): number | undefined {
  if (id === 'calm') return 0
  if (id === 'cruise' || id === 'fast') return 1
}

const isOpeningAudition = (id: GameplayStateId): boolean => id === 'calm' || id === 'cruise'

export function auditionPresetGrowth(preset: Pick<ReturnType<typeof gameplayStateById>, 'id' | 'growth'>): number {
  return isOpeningAudition(preset.id) ? 0 : preset.growth
}

/** Snapshot the game levels for an explicit Lab audition without inheriting its mute switches. */
export function createAuditionMix() {
  const positiveLevel = (param: Param<number>) => param.value > 0 ? param.value : param.def.default
  const master = positiveLevel(masterVolume)
  const music = positiveLevel(musicVolume)
  const scoreSettings: Partial<Record<string, number | boolean>> = {
    [muted.def.id]: false,
    [musicMuted.def.id]: false,
    [masterVolume.def.id]: master,
    [musicVolume.def.id]: music,
  }
  return { master, music, scoreSettings }
}

export const CONTINUOUS_DRIVE_SECONDS = 70

/** The fixed parked, acceleration, cruise and coast input for the Lab drive. */
export function continuousDriveInput(seconds: number): { speed: number; throttle: number } {
  const time = Math.max(0, seconds)
  return {
    speed: 36 * (time < 60 ? unit((time - 3) / 4) : unit(1 - (time - 60) / 2)),
    throttle: time >= 3 && time < 60 ? 0.72 : 0,
  }
}

function buildScoreInput(state: LabAudioState, profile: SoundscapeProfile, air: number): ScoreInput {
  const playing = state.target !== 'lobby'
  return {
    playing,
    speed: playing ? state.speed : 0,
    throttle: playing ? state.throttle : 0,
    airborne: playing && state.airborne,
    clearance: playing && state.airborne ? state.clearance : 0,
    altitude: playing ? state.altitude : 0,
    submerged: playing ? state.submerged : 0,
    lava: playing ? state.lava : 0,
    wind: playing ? state.wind : 0,
    air,
    biome: playing ? state.target as RecipeId : undefined,
    profile,
    hourOverride: state.hour,
    growthOverride: playing ? state.growth : 0,
    travelOverride: playing ? state.travelOverride : undefined,
    warmthOverride: state.warmth,
    shimmerOverride: state.shimmer,
    relief: playing ? Object.values(GROUNDS)[Math.round(state.ground)] : undefined,
  }
}

export async function mountAudio(
  panel: HTMLElement,
  q: URLSearchParams,
  signal: AbortSignal,
  portal: boolean,
): Promise<void> {
  const auditionPicks = { ...readSavedVariations(), lobby: cleanVariationIndex(lobbyStyle.value) }
  const initialTarget = cleanSoundscapeTarget(q.get('world') ?? 'alpine')
  const initialVar: VariationIndex = q.has('variation')
    ? cleanVariationIndex(q.get('variation'))
    : auditionPicks[initialTarget] ?? cleanVariationIndex(biomeVariation.value)
  auditionPicks[initialTarget] = initialVar
  const initialPreset = gameplayStateById(q.get('state'))
  const rawSeed = Number(q.get('seed'))
  const initialSeed = Number.isInteger(rawSeed) && rawSeed >= 1 && rawSeed <= 999998 ? rawSeed : (worldSeed.value || 1234)
  const initialProfile = getSoundscapeVariation(initialTarget, initialVar)

  // Keep per-audition controls off the shared client registry. Score reads this
  // object every update, including when it switches instrument or hall tiers.
  const mix = createAuditionMix()
  const { scoreSettings } = mix
  const scoreDials = [scoreEnergy, scoreTempo, scoreReverb, lobbyPad, lobbyGlass, lobbyShimmer, lobbyHall, lobbyPluck]
  for (const dial of scoreDials) scoreSettings[dial.def.id] = dial.value
  const dialValue = (dial: (typeof scoreDials)[number]) => Number(scoreSettings[dial.def.id] ?? dial.value)

  const state: LabAudioState = {
    target: initialTarget,
    variation: initialVar,
    gameplayState: initialPreset.id,
    travelOverride: travelForPreset(initialPreset.id),
    seed: initialSeed,
    speed: initialPreset.id === 'calm' ? 0 : initialPreset.speed,
    throttle: initialPreset.id === 'calm' ? 0 : initialPreset.throttle,
    airborne: initialPreset.airborne,
    clearance: initialPreset.clearance,
    altitude: initialPreset.altitude,
    submerged: initialPreset.submerged,
    lava: initialPreset.lava,
    heat: initialPreset.heat,
    holding: initialPreset.holding,
    contested: initialPreset.contested,
    progress: initialPreset.progress,
    wind: initialPreset.wind,
    hour: initialPreset.hour,
    landmarkDist: initialPreset.landmarkDist,
    growth: auditionPresetGrowth(initialPreset),
    autoBattle: initialPreset.autoBattle,
    ground: 1,
    masterVolume: mix.master,
    warmth: 0.5,
    ambienceLevel: initialProfile.ambienceGain,
    enableScore: true,
    enableBiome: true,
    enableUnderwater: true,
    enableLandmark: true,
    enableBattleSfx: true,
  }

  panel.innerHTML = `
    <article class="audio-stage">
      <header class="audio-hero">
        <div class="audio-hero-meta">
          <small id="audio-eyebrow"></small>
          <span class="audio-mode-pill" id="audio-mode-badge"></span>
        </div>
        <h2 id="audio-title"></h2>
        <p id="audio-desc" class="audio-desc"></p>
      </header>

      <div class="audio-transport">
        <button type="button" class="audio-play-btn" id="audio-play">Play Soundscape</button>
        <button type="button" id="audio-restart">Restart</button>
        <button type="button" id="audio-continuous-drive" aria-pressed="false">Continuous Drive</button>
        <label class="check"><input type="checkbox" id="audio-buggy-motor">Buggy motor</label>
        <label class="check"><input type="checkbox" data-bus="enableScore" checked>Adaptive Score</label>
        <div class="audio-cycle">
          <button type="button" id="audio-prev-var" title="Previous variation">Prev</button>
          <button type="button" id="audio-next-var" title="Next variation">Next Variation</button>
        </div>
        <button type="button" id="audio-save-pick">Save &amp; Apply Variation</button>
        <button type="button" id="audio-copy-picks">Copy Saved Picks</button>
      </div>

      <fieldset id="audio-primary-states" class="audio-primary-states">
        <legend>Quick Auditions</legend>
        <div class="state-radios" id="audio-opening-states"></div>
      </fieldset>
      <div class="audio-form">
        <p id="audio-form-progress" role="status" aria-live="off">Ready to play</p>
        <progress id="audio-drive-progress" max="70" value="0" aria-label="Continuous drive elapsed time" hidden></progress>
      </div>

      <section class="audio-section" aria-labelledby="audio-world-heading">
        <div class="audio-section-head"><h3 id="audio-world-heading">World Scores</h3></div>
        <button type="button" class="audio-lobby-btn" id="audio-pick-lobby">Galaxy Lobby (Home Screen)</button>
        <div class="audio-world-grid" id="audio-world-grid" role="group" aria-label="Choose a world score"></div>
      </section>

      <div class="audio-viz-wrap">
        <canvas id="audio-viz" width="720" height="170" aria-label="Live frequency and waveform monitor"></canvas>
        <pre id="audio-readout" class="audio-readout">Press Play Soundscape to initialize Web Audio synthesis</pre>
      </div>

      <section class="audio-section" aria-labelledby="audio-var-heading">
        <div class="audio-section-head">
          <h3 id="audio-var-heading">Creative Variations</h3>
          <small id="audio-var-note" role="status"></small>
        </div>
        <div class="variation-grid" id="audio-variations" role="radiogroup" aria-labelledby="audio-var-heading"></div>
      </section>

      <section class="audio-section" aria-labelledby="audio-cue-heading">
        <div class="audio-section-head">
          <h3 id="audio-cue-heading">Live Event Triggers</h3>
          <small>Audition combat lasers, flight surges, and thematic releases on top of the active variation</small>
        </div>
        <div class="audio-triggers">
          <button type="button" id="trig-laser">Laser Burst</button>
          <button type="button" id="trig-hit">Take Hit</button>
          <button type="button" id="trig-surge">Take-Off Surge</button>
          <button type="button" id="trig-climb">Build to Release</button>
          <button type="button" id="trig-win">Victory Release</button>
          <button type="button" id="trig-splash">Water Splash</button>
          <button type="button" id="trig-reseed">New Theme Seed</button>
        </div>
      </section>

      <details class="audio-mixer-fold">
        <summary>Instrument Layers &amp; Engine Options</summary>
        <div class="audio-mixer-body">
          <div class="audio-bus-toggles" id="audio-buses">
            <label class="check"><input type="checkbox" data-bus="enableBiome" checked>Biome Ambience Bed</label>
            <label class="check"><input type="checkbox" data-bus="enableUnderwater" checked>Underwater Reef / Creak</label>
            <label class="check"><input type="checkbox" data-bus="enableLandmark" checked>Landmark Chord</label>
            <label class="check"><input type="checkbox" data-bus="enableBattleSfx" checked>Laser &amp; Cues SFX</label>
          </div>
          <div class="audio-layers-grid" id="audio-layers"></div>
          <div class="audio-engine-row">
            <label>Seed <input type="number" id="audio-seed" min="1" max="999998" step="1"></label>
            <label class="check"><input type="checkbox" id="audio-lite">Lighter phone synth</label>
            <label class="check"><input type="checkbox" id="audio-fdn">Algorithmic hall (FDN)</label>
            <label class="check"><input type="checkbox" id="audio-tags">Tag beams play notes</label>
            <label class="check"><input type="checkbox" id="audio-weather">High-altitude space weather</label>
          </div>
        </div>
      </details>
    </article>

    <aside class="bench audio-bench">
      <h2>Audio Console</h2>

      <fieldset id="audio-state-fieldset">
        <legend>Gameplay State Mode</legend>
        <p class="audio-hint" id="audio-state-hint"></p>
        <div class="state-radios" id="audio-states" role="radiogroup" aria-label="Gameplay states"></div>
      </fieldset>

      <fieldset id="audio-world-sliders">
        <legend>World State Controls</legend>
        <div id="audio-state-dials"></div>
        <div class="dayparts" id="audio-dayparts" aria-label="Time of day"></div>
        <label class="check"><input type="checkbox" id="audio-autobattle">Auto-fire plasma battle lasers</label>
      </fieldset>

      <fieldset>
        <legend>Soundscape Mix &amp; Lobby Knobs</legend>
        <div id="audio-mix-dials"></div>
        <div id="audio-lobby-dials"></div>
      </fieldset>
    </aside>`

  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!
  const playBtn = find<HTMLButtonElement>('audio-play')
  const driveBtn = find<HTMLButtonElement>('audio-continuous-drive')
  const primaryStates = find<HTMLFieldSetElement>('audio-primary-states')
  const openingStates = find('audio-opening-states')
  const formProgress = find('audio-form-progress')
  const driveProgress = find<HTMLProgressElement>('audio-drive-progress')
  const motorCheck = find<HTMLInputElement>('audio-buggy-motor')
  const drive = { active: false, elapsed: 0, last: 0 }
  const readout = find<HTMLElement>('audio-readout')
  const viz = find<HTMLCanvasElement>('audio-viz')
  const vctx = viz.getContext('2d')!
  const variationsBox = find<HTMLElement>('audio-variations')
  const statesBox = find<HTMLElement>('audio-states')
  const worldGrid = find<HTMLElement>('audio-world-grid')
  const lobbyPickBtn = find<HTMLButtonElement>('audio-pick-lobby')
  const stateFieldset = find<HTMLFieldSetElement>('audio-state-fieldset')
  const worldSlidersFieldset = find<HTMLFieldSetElement>('audio-world-sliders')
  const stateHint = find<HTMLElement>('audio-state-hint')
  const stateDialsBox = find<HTMLElement>('audio-state-dials')
  const mixDialsBox = find<HTMLElement>('audio-mix-dials')
  const lobbyDialsBox = find<HTMLElement>('audio-lobby-dials')
  const layersBox = find<HTMLElement>('audio-layers')
  const seedInput = find<HTMLInputElement>('audio-seed')
  const autoBattleCheck = find<HTMLInputElement>('audio-autobattle')

  function saveUrl(): void {
    q.set('section', 'audio')
    q.set('world', state.target)
    q.set('variation', String(state.variation))
    q.set('state', state.gameplayState)
    q.set('seed', String(state.seed))
    history.replaceState(null, '', '?' + q)
  }

  function currentProfile(): SoundscapeProfile {
    return getSoundscapeVariation(state.target, state.variation)
  }

  function targetAccentHex(recipe: PlanetRecipe | undefined): string {
    if (state.target === 'lobby') return '#d4a656'
    return recipe ? '#' + recipe.swatch[0].toString(16).padStart(6, '0') : '#5fd4ff'
  }

  function targetTitle(): string {
    if (state.target === 'lobby') return 'Galaxy Lobby'
    return PLANETS.find(p => p.id === state.target)?.label ?? state.target
  }

  // Keep all ten scores directly selectable on desktop and phone.
  for (const recipe of PLANETS) {
    const title = worldThemeFor(getSoundscapeVariation(recipe.id as RecipeId, 0))?.title ?? recipe.label
    const btn = document.createElement('button')
    btn.type = 'button'
    const track = document.createElement('strong'), planet = document.createElement('span')
    track.textContent = title
    planet.textContent = recipe.label
    btn.append(track, planet)
    btn.dataset.world = recipe.id
    btn.style.setProperty('--planet-ink', '#' + recipe.swatch[0].toString(16).padStart(6, '0'))
    btn.addEventListener('click', () => selectTarget(recipe.id as RecipeId), { signal })
    worldGrid.append(btn)
  }
  lobbyPickBtn.addEventListener('click', () => selectTarget('lobby'), { signal })

  // Build gameplay state radio cards
  const stateRadios = new Map<GameplayStateId, HTMLInputElement>()
  for (const preset of GAMEPLAY_STATES) {
    const label = document.createElement('label')
    label.className = 'state-radio-pill'
    label.title = preset.description
    const input = document.createElement('input')
    input.type = 'radio'
    input.name = 'audio-state'
    input.value = preset.id
    input.checked = preset.id === state.gameplayState
    input.addEventListener('change', () => {
      if (input.checked) applyGameplayPreset(preset.id)
    }, { signal })
    const text = document.createElement('span')
    text.textContent = preset.id === 'calm' ? 'Parked' : preset.id === 'cruise' ? 'Underway' : preset.label
    label.append(input, text)
    const group = isOpeningAudition(preset.id) ? openingStates : statesBox
    group.append(label)
    stateRadios.set(preset.id, input)
  }

  // Dial helper
  type DialBinding = {
    get: () => number
    set: (v: number) => void
    format: (v: number) => string
    input: HTMLInputElement
    output: HTMLOutputElement
  }
  const dialBindings: DialBinding[] = []

  function addDial(
    parent: HTMLElement,
    id: string,
    labelText: string,
    min: number,
    max: number,
    step: number,
    get: () => number,
    set: (v: number) => void,
    format: (v: number) => string,
  ): DialBinding {
    const label = document.createElement('label')
    label.className = 'dial'
    label.textContent = labelText
    const output = document.createElement('output')
    output.htmlFor = id
    const input = document.createElement('input')
    input.id = id
    input.type = 'range'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.value = String(get())
    output.value = format(get())
    input.addEventListener('input', () => {
      const value = input.valueAsNumber
      if (!Number.isFinite(value)) return
      set(value)
      output.value = format(value)
    }, { signal })
    label.append(output, input)
    parent.append(label)
    const binding = { get, set, format, input, output }
    dialBindings.push(binding)
    return binding
  }

  function refreshDials(): void {
    for (const d of dialBindings) {
      const val = d.get()
      d.input.value = String(val)
      d.output.value = d.format(val)
    }
    autoBattleCheck.checked = state.autoBattle
    seedInput.value = String(state.seed)
  }

  const pctFmt = (v: number) => `${Math.round(v * 100)}%`
  const hourFmt = (h: number) => `${String(Math.floor(h % 24)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`

  // World state dials
  addDial(stateDialsBox, 'dial-speed', 'Speed (m/s)', 0, 60, 1, () => state.speed, v => {
    state.speed = v
    state.throttle = unit(v / 55)
    state.travelOverride = v === 0 ? 0 : undefined
  }, v => `${Math.round(v)} m/s`)
  addDial(stateDialsBox, 'dial-altitude', 'Altitude (m)', -20, 600, 5, () => state.altitude, v => {
    state.altitude = v
  }, v => `${Math.round(v)} m`)
  addDial(stateDialsBox, 'dial-clearance', 'Airborne Height (m)', 0, 200, 1, () => state.clearance, v => {
    state.clearance = v
    state.airborne = v > 2
  }, v => `${Math.round(v)} m`)
  addDial(stateDialsBox, 'dial-heat', 'Laser Battle Heat', 0, 1, 0.01, () => state.heat, v => {
    state.heat = v
    if (score) score.mood.heat = Math.max(score.mood.heat, v)
  }, pctFmt)
  addDial(stateDialsBox, 'dial-submerged', 'Submersion Depth (m)', 0, 30, 0.5, () => state.submerged, v => {
    state.submerged = v
  }, v => `${v.toFixed(1)} m`)
  addDial(stateDialsBox, 'dial-lava', 'Lava Proximity', 0, 1, 0.01, () => state.lava, v => {
    state.lava = v
  }, pctFmt)
  addDial(stateDialsBox, 'dial-wind', 'Wind Strength', 0, 1, 0.01, () => state.wind, v => {
    state.wind = v
  }, pctFmt)
  addDial(stateDialsBox, 'dial-hour', 'Local Hour', 0, 23.75, 0.25, () => state.hour, v => {
    state.hour = v
  }, hourFmt)
  addDial(stateDialsBox, 'dial-landmark', 'Landmark Distance (m)', 5, 500, 5, () => state.landmarkDist, v => {
    state.landmarkDist = v
  }, v => `${Math.round(v)} m`)
  addDial(stateDialsBox, 'dial-growth', 'Arc Build Progress', 0, 1, 0.01, () => state.growth, v => {
    state.growth = v
  }, pctFmt)

  // Daypart buttons
  const dayparts = find<HTMLElement>('audio-dayparts')
  for (const [name, h] of [['Dawn', 6], ['Noon', 13], ['Dusk', 18], ['Midnight', 23.5]] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = name
    b.addEventListener('click', () => { state.hour = h; refreshDials() }, { signal })
    dayparts.append(b)
  }
  autoBattleCheck.addEventListener('change', () => { state.autoBattle = autoBattleCheck.checked }, { signal })

  // Soundscape Mix dials
  addDial(mixDialsBox, 'dial-master', 'Master Volume', 0, 1, 0.01, () => state.masterVolume, v => {
    state.masterVolume = v
    scoreSettings[masterVolume.def.id] = v
  }, pctFmt)
  addDial(mixDialsBox, 'dial-energy', 'Score Intensity', 0, 2, 0.02, () => dialValue(scoreEnergy), v => {
    scoreSettings[scoreEnergy.def.id] = v
  }, v => `${v.toFixed(2)}x`)
  addDial(mixDialsBox, 'dial-tempo', 'Tempo Scale', 0.6, 1.4, 0.02, () => dialValue(scoreTempo), v => {
    scoreSettings[scoreTempo.def.id] = v
  }, v => `${v.toFixed(2)}x`)
  addDial(mixDialsBox, 'dial-reverb', 'Hall Size', 0, 1.5, 0.02, () => dialValue(scoreReverb), v => {
    scoreSettings[scoreReverb.def.id] = v
  }, v => `${v.toFixed(2)}`)
  addDial(mixDialsBox, 'dial-warmth', 'Pad Warmth', 0, 1, 0.01, () => state.warmth, v => {
    state.warmth = v
  }, pctFmt)
  addDial(mixDialsBox, 'dial-shimmer', 'Shimmer Glow', 0, 1, 0.01, () => state.shimmer ?? currentProfile().shimmerGain, v => {
    state.shimmer = v
  }, pctFmt)
  addDial(mixDialsBox, 'dial-ambience', 'Biome Ambience', 0, 1.5, 0.02, () => state.ambienceLevel, v => {
    state.ambienceLevel = v
  }, pctFmt)

  // Lobby fine tuning applies on top of each profile at the same scale as gameplay.
  const lobbyHeader = document.createElement('p')
  lobbyHeader.className = 'audio-sublegend'
  lobbyHeader.textContent = 'Lobby Fine Balance'
  lobbyDialsBox.append(lobbyHeader)
  addDial(lobbyDialsBox, 'dial-l-pad', 'Pads & Drone', 0, 1.5, 0.02, () => dialValue(lobbyPad), v => { scoreSettings[lobbyPad.def.id] = v }, v => v.toFixed(2))
  addDial(lobbyDialsBox, 'dial-l-glass', 'Glass Chimes', 0, 2, 0.02, () => dialValue(lobbyGlass), v => { scoreSettings[lobbyGlass.def.id] = v }, v => v.toFixed(2))
  addDial(lobbyDialsBox, 'dial-l-shim', 'Lobby Shimmer', 0, 1, 0.01, () => dialValue(lobbyShimmer), v => { scoreSettings[lobbyShimmer.def.id] = v }, v => v.toFixed(2))
  addDial(lobbyDialsBox, 'dial-l-hall', 'Lobby Hall Send', 0.5, 2, 0.02, () => dialValue(lobbyHall), v => { scoreSettings[lobbyHall.def.id] = v }, v => v.toFixed(2))
  addDial(lobbyDialsBox, 'dial-l-pluck', 'Harp / Plucked Note', 0, 1, 0.01, () => dialValue(lobbyPluck), v => { scoreSettings[lobbyPluck.def.id] = v }, v => v.toFixed(2))

  // Layer & engine options
  const layerChecks = new Map<Layer, HTMLInputElement>()
  for (const name of LAYERS) {
    const label = document.createElement('label')
    label.className = 'check'
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.checked = true
    cb.addEventListener('change', () => {
      if (score) score.synth.trim[name] = cb.checked ? 1 : 0
    }, { signal })
    label.append(cb, name)
    layersBox.append(label)
    layerChecks.set(name, cb)
  }
  for (const cb of panel.querySelectorAll<HTMLInputElement>('[data-bus]')) {
    const key = cb.dataset.bus as 'enableScore' | 'enableBiome' | 'enableUnderwater' | 'enableLandmark' | 'enableBattleSfx'
    cb.checked = state[key]
    cb.addEventListener('change', () => { state[key] = cb.checked }, { signal })
  }

  for (const [id, param] of [
    ['audio-lite', scoreLite], ['audio-fdn', scoreNetworkHall],
    ['audio-tags', scoreTagNotes], ['audio-weather', scoreWeather],
  ] as const) {
    const checkbox = find<HTMLInputElement>(id)
    checkbox.checked = param.value
    scoreSettings[param.def.id] = param.value
    checkbox.addEventListener('change', () => {
      scoreSettings[param.def.id] = checkbox.checked
    }, { signal })
  }
  seedInput.addEventListener('change', () => {
    state.seed = Math.max(1, Math.min(999998, Math.round(seedInput.valueAsNumber) || 1))
    seedInput.value = String(state.seed)
    score?.setSeed(state.seed)
    saveUrl()
  }, { signal })

  // Audio graph (lazy created on Play click)
  let ctx: AudioContext | undefined
  let masterGain: GainNode | undefined
  let musicGain: GainNode | undefined
  let cueBus: GainNode | undefined
  let worldBus: GainNode | undefined
  let submergeFilter: BiquadFilterNode | undefined
  let analyser: AnalyserNode | undefined
  let noiseBuf: AudioBuffer | undefined
  let score: Score | undefined
  let buggyMotor: Engine | undefined
  const buggyMotion: MotionAudio = { kind: 'buggy', speed: 0, throttle: 0, airborne: false,
    grounded: true, rollingContact: 1, rollingSurface: 'road' }
  let biomeAmbience: BiomeAmbience | undefined
  let underwaterAmbience: UnderwaterAmbience | undefined
  let landmarkVoice: LandmarkVoice | undefined
  let atmoMix: AtmosphericMix | undefined
  let isPlaying = false
  let playbackFailed = false
  let resuming = false
  let lastDepth = NaN
  const gainTargets = new WeakMap<GainNode, number>()

  function setGainTarget(node: GainNode | undefined, target: number, now: number, seconds: number): void {
    if (!node || gainTargets.get(node) === target) return
    gainTargets.set(node, target)
    node.gain.setTargetAtTime(target, now, seconds)
  }
  let nextAutoShot = 0
  let startedAt = 0

  function notifyPortalAudio(active: boolean): void {
    if (portal) parent.postMessage({ type: 'mira-lab-audio', active }, location.origin)
  }

  function ensureAudio(): void {
    if (ctx) return
    ctx = new AudioContext()
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -6
    limiter.knee.value = 0
    limiter.ratio.value = 20
    limiter.attack.value = 0.003
    limiter.release.value = 0.15

    analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    masterGain = ctx.createGain()
    masterGain.gain.value = state.masterVolume

    submergeFilter = ctx.createBiquadFilter()
    submergeFilter.type = 'lowpass'
    submergeFilter.frequency.value = 20000

    musicGain = ctx.createGain()
    musicGain.gain.value = 0
    cueBus = ctx.createGain()
    cueBus.gain.value = effectsVolume.value
    worldBus = ctx.createGain()
    worldBus.gain.value = worldVolume.value

    atmoMix = new AtmosphericMix(ctx, submergeFilter)
    musicGain.connect(submergeFilter)
    cueBus.connect(submergeFilter)
    worldBus.connect(atmoMix.filter)
    submergeFilter.connect(masterGain).connect(limiter).connect(analyser).connect(ctx.destination)

    noiseBuf = noiseBuffer(ctx)
    score = new Score(ctx, musicGain, state.seed, scoreSettings)
    for (const [layer, cb] of layerChecks) score.synth.trim[layer] = cb.checked ? 1 : 0
    biomeAmbience = new BiomeAmbience(ctx, worldBus, noiseBuf)
    underwaterAmbience = new UnderwaterAmbience(ctx, masterGain, noiseBuf, state.seed)
    landmarkVoice = new LandmarkVoice(ctx, submergeFilter)
    startedAt = performance.now()
    Object.assign(window, { audioLab: { score, context: ctx, biomeAmbience, underwaterAmbience, landmarkVoice, state, drive,
      get buggyMotor() { return buggyMotor } } })
  }

  function fireBeam(hit: boolean): void {
    if (!ctx || !cueBus || !noiseBuf || !isPlaying) return
    if (state.enableBattleSfx) synthCue(ctx, cueBus, hit ? 'tagged' : 'beam', noiseBuf)
    score?.combat(hit ? 0.35 : 0.16)
    state.heat = Math.min(1, state.heat + (hit ? 0.28 : 0.12))
    refreshDials()
  }

  function renderVariations(): void {
    const list = SOUNDSCAPE_CATALOG[state.target]
    variationsBox.replaceChildren()
    for (const profile of list) {
      const card = document.createElement('label')
      card.className = 'variation-card'
      card.dataset.variation = String(profile.index)
      const radio = document.createElement('input')
      radio.type = 'radio'
      radio.name = 'audio-variation'
      radio.value = String(profile.index)
      radio.checked = profile.index === state.variation
      radio.addEventListener('change', () => {
        if (radio.checked) selectVariation(profile.index)
      }, { signal })

      const head = document.createElement('div')
      head.className = 'variation-head'
      const dot = document.createElement('span')
      dot.className = 'variation-radio-dot'
      dot.setAttribute('aria-hidden', 'true')
      const title = document.createElement('strong')
      title.textContent = `${profile.index + 1}. ${profile.name}`
      const tag = document.createElement('span')
      tag.className = 'variation-mode'
      tag.textContent = profile.calmMode
      head.append(dot, title, tag)

      const tagline = document.createElement('small')
      tagline.className = 'variation-tagline'
      tagline.textContent = profile.tagline

      const desc = document.createElement('p')
      desc.className = 'variation-desc'
      desc.textContent = profile.description

      card.append(radio, head, tagline, desc)
      variationsBox.append(card)
    }
  }

  function syncUI(): void {
    const profile = currentProfile()
    const accent = targetAccentHex(planetById(state.target))
    panel.style.setProperty('--audio-accent', accent)
    find('audio-eyebrow').textContent = state.target === 'lobby'
      ? 'Lobby Soundscape · Solar Lab'
      : `${targetTitle()} Biome · Soundscape Lab`
    const theme = worldThemeFor(profile)
    find('audio-title').textContent = theme?.title ?? `${profile.index + 1}. ${profile.name}`
    find('audio-desc').textContent = profile.description
    find('audio-mode-badge').textContent = state.target === 'lobby'
      ? `${profile.calmMode} · ${profile.tempoRange[0]} BPM`
      : theme ? `${theme.restBpm} BPM parked · ${theme.cruiseBpm} BPM underway` : `${profile.calmMode} / ${profile.altitudeMode} / ${profile.combatMode}`

    const inLobby = state.target === 'lobby'
    lobbyPickBtn.setAttribute('aria-pressed', String(inLobby))
    for (const btn of worldGrid.querySelectorAll<HTMLButtonElement>('button')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.world === state.target))
    }
    stateFieldset.disabled = inLobby
    primaryStates.disabled = inLobby
    driveBtn.disabled = inLobby
    motorCheck.disabled = inLobby
    worldSlidersFieldset.disabled = inLobby
    lobbyDialsBox.hidden = !inLobby
    stateHint.textContent = inLobby
      ? 'Lobby stays serene at rest. Pick any planet above to audition flight, battle, water, and lava.'
      : 'Parked and Underway start at the opening. Use Arc Build Progress to hear later sections.'

    for (const [id, radio] of stateRadios) radio.checked = !drive.active && id === state.gameplayState
    syncSaveStatus()
    renderVariations()
    refreshDials()
    saveUrl()
  }

  function syncSaveStatus(): void {
    const saved = readSavedVariations()[state.target]
    const applied = saved === state.variation && (state.target !== 'lobby' || lobbyStyle.value === state.variation)
    find('audio-var-note').textContent = applied ? 'Saved variation' : 'Temporary audition'
  }

  function applyVariationMix(p: SoundscapeProfile): void {
    state.warmth = 0.5
    state.shimmer = undefined
    state.ambienceLevel = p.ambienceGain
  }

  function cueWorldOpening(): void {
    if (state.target !== 'lobby' && isOpeningAudition(state.gameplayState)) score?.cue('still')
  }

  function leaveDrive(): void {
    if (!drive.active) return
    drive.active = false
    stateRadios.get(state.gameplayState)!.checked = true
    driveProgress.hidden = true
    driveBtn.setAttribute('aria-pressed', 'false')
  }

  function restartSoundscape(): void {
    if (drive.active) {
      drive.elapsed = 0
      drive.last = ctx?.currentTime ?? 0
      driveProgress.value = 0
      if (score) {
        score.growth = 0
        score.mood.heat = 0
      }
    }
    score?.resetTravel()
    score?.cue('still')
  }

  function selectTarget(next: SoundscapeTarget): void {
    const changed = next !== state.target
    state.target = next
    state.variation = auditionPicks[next] ?? cleanVariationIndex(biomeVariation.value)
    const p = currentProfile()
    applyVariationMix(p)
    if (changed) {
      if (next === 'lobby') leaveDrive()
      if (drive.active) restartSoundscape()
      else cueWorldOpening()
    }
    if (score && state.heat > 0) score.mood.heat = state.heat
    syncUI()
  }

  function selectVariation(idx: VariationIndex): void {
    const changed = idx !== state.variation
    state.variation = idx
    auditionPicks[state.target] = idx
    const p = currentProfile()
    applyVariationMix(p)
    if (changed) {
      if (drive.active) restartSoundscape()
      else cueWorldOpening()
    }
    syncUI()
  }

  function applyGameplayPreset(id: GameplayStateId): void {
    const preset = gameplayStateById(id)
    const changed = preset.id !== state.gameplayState || drive.active
    leaveDrive()
    state.gameplayState = preset.id
    state.speed = id === 'calm' ? 0 : preset.speed
    state.throttle = id === 'calm' ? 0 : preset.throttle
    state.travelOverride = travelForPreset(id)
    state.airborne = preset.airborne
    state.clearance = preset.clearance
    state.altitude = preset.altitude
    state.submerged = preset.submerged
    state.lava = preset.lava
    state.heat = preset.heat
    state.holding = preset.holding
    state.contested = preset.contested
    state.progress = preset.progress
    state.wind = preset.wind
    state.hour = preset.hour
    state.landmarkDist = preset.landmarkDist
    state.growth = auditionPresetGrowth(preset)
    state.autoBattle = preset.autoBattle
    if (score) {
      score.mood.heat = preset.heat
      score.setMatch({ holding: preset.holding, contested: preset.contested, progress: preset.progress })
    }
    if (changed) cueWorldOpening()
    syncUI()
  }

  async function togglePlay(): Promise<void> {
    if (resuming || signal.aborted) return
    if (!isPlaying) {
      ensureAudio()
      resuming = true
      try {
        await ctx!.resume()
        playbackFailed = ctx!.state !== 'running'
      } catch {
        playbackFailed = true
      } finally { resuming = false }
      if (signal.aborted || playbackFailed) return
    }
    isPlaying = !isPlaying
    drive.last = ctx!.currentTime
    if (isPlaying) {
      if (state.target === 'lobby') score!.cue('still')
      nextAutoShot = ctx!.currentTime + 0.4
    }
    score!.setActive(isPlaying && state.enableScore, 0.8)
    playBtn.textContent = isPlaying ? 'Pause Soundscape' : 'Play Soundscape'
    playBtn.setAttribute('aria-pressed', String(isPlaying))
    notifyPortalAudio(isPlaying)
  }

  playBtn.addEventListener('click', () => void togglePlay(), { signal })
  find('audio-restart').addEventListener('click', restartSoundscape, { signal })
  driveBtn.addEventListener('click', async () => {
    if (state.target === 'lobby' || resuming) return
    drive.active = true
    for (const radio of stateRadios.values()) radio.checked = false
    driveProgress.hidden = false
    driveBtn.setAttribute('aria-pressed', 'true')
    restartSoundscape()
    if (!isPlaying) await togglePlay()
  }, { signal })
  worldSlidersFieldset.addEventListener('input', leaveDrive, { signal, capture: true })
  find('audio-dayparts').addEventListener('click', leaveDrive, { signal, capture: true })
  find('audio-prev-var').addEventListener('click', () => selectVariation(((state.variation + 3) % 4) as VariationIndex), { signal })
  find('audio-next-var').addEventListener('click', () => selectVariation(((state.variation + 1) % 4) as VariationIndex), { signal })

  const pendingTimers = new Set<number>()
  const scheduleTimer = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      pendingTimers.delete(id)
      if (!signal.aborted) fn()
    }, ms)
    pendingTimers.add(id)
  }

  find('trig-laser').addEventListener('click', async () => {
    if (!isPlaying) await togglePlay()
    if (signal.aborted) return
    for (let i = 0; i < 4; i++) scheduleTimer(() => fireBeam(i === 2), i * 110)
  }, { signal })
  find('trig-hit').addEventListener('click', async () => {
    if (!isPlaying) await togglePlay()
    fireBeam(true)
  }, { signal })
  find('trig-surge').addEventListener('click', async () => {
    if (!isPlaying) await togglePlay()
    score?.cue('surge')
  }, { signal })
  find('trig-climb').addEventListener('click', async () => {
    if (!isPlaying) await togglePlay()
    score?.cue('climb')
  }, { signal })
  find('trig-win').addEventListener('click', async () => {
    if (!isPlaying) await togglePlay()
    score?.accent(1)
  }, { signal })
  find('trig-splash').addEventListener('click', async () => {
    if (!isPlaying) await togglePlay()
    if (ctx && submergeFilter && noiseBuf && state.enableBattleSfx && cuesVolume.value > 0) {
      synthCue(ctx, submergeFilter, 'splash', noiseBuf, undefined, { level: cuesVolume.value })
    }
  }, { signal })
  find('trig-reseed').addEventListener('click', () => {
    state.seed = 1 + Math.floor(Math.random() * 999998)
    score?.setSeed(state.seed)
    refreshDials()
    saveUrl()
  }, { signal })

  const savePickButton = find<HTMLButtonElement>('audio-save-pick')
  savePickButton.addEventListener('click', () => {
    setSavedVariationIndex(state.target, state.variation)
    if (state.target === 'lobby') params.set(lobbyStyle.def.id, state.variation)
    if (readSavedVariations()[state.target] === state.variation) syncSaveStatus()
    else find('audio-var-note').textContent = 'Could not save variation'
  }, { signal })

  find('audio-copy-picks').addEventListener('click', async () => {
    const saved = readSavedVariations()
    const lines = ['## Mira Audio Soundscape Picks', '']
    for (const target of SOUNDSCAPE_TARGETS) {
      const idx = saved[target] ?? cleanVariationIndex(target === 'lobby' ? lobbyStyle.value : biomeVariation.value)
      const prof = getSoundscapeVariation(target, idx)
      const label = target === 'lobby' ? 'Galaxy Lobby' : (PLANETS.find(p => p.id === target)?.label ?? target)
      lines.push(`- **${label}**: Variation ${prof.index + 1} (${prof.name})`)
    }
    const text = lines.join('\n')
    let ok = false
    try { await navigator.clipboard.writeText(text); ok = true } catch { /* clipboard optional */ }
    const copyBtn = find<HTMLButtonElement>('audio-copy-picks')
    copyBtn.textContent = ok ? 'Copied Picks!' : 'Clipboard unavailable'
    scheduleTimer(() => { copyBtn.textContent = 'Copy Saved Picks' }, 2000)
  }, { signal })

  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space' && !event.repeat && !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement?.tagName ?? '')) {
      event.preventDefault()
      void togglePlay()
    }
  }, { signal })

  syncUI()

  const bins = new Uint8Array(1024)
  const wave = new Float32Array(1024)
  const lmState = { ...landmarkResonance, active: true, effect: 1, x: 0, y: 140, z: -400 }
  const lisPos = { x: 0, y: 140, z: 0 }
  const lisRot = { x: 0, y: 0, z: 0, w: 1 }

  let raf = 0
  const frame = () => {
    if (signal.aborted) return
    raf = requestAnimationFrame(frame)
    const recipe = planetById(state.target)
    const accent = targetAccentHex(recipe)

    if (ctx && score && submergeFilter && analyser) {
      const now = ctx.currentTime
      const elapsed = (performance.now() - startedAt) / 1000
      const playingWorld = state.target !== 'lobby'
      const profile = currentProfile()
      const surfaceAir = recipe?.values['world.atmosphere']
      const altitude = drive.active ? 140 : state.altitude
      const density = playingWorld ? atmoDensity(Math.max(0, altitude), typeof surfaceAir === 'number' ? surfaceAir : 1) : 1
      const transmission = airGain(density)

      const scoreEnabled = isPlaying && state.enableScore
      setGainTarget(masterGain, state.masterVolume, now, 0.03)
      setGainTarget(musicGain, scoreEnabled ? mix.music * (playingWorld ? 1 : 2.5) : 0, now, 0.08)
      setGainTarget(cueBus, effectsVolume.value, now, 0.03)
      setGainTarget(worldBus, worldVolume.value, now, 0.03)
      if (scoreEnabled !== score.playing) score.setActive(scoreEnabled, 0.25)

      if (drive.active && isPlaying) {
        drive.elapsed = Math.min(CONTINUOUS_DRIVE_SECONDS, drive.elapsed + Math.max(0, now - drive.last))
        driveProgress.value = drive.elapsed
      }
      drive.last = now
      score.setMatch(playingWorld && !drive.active ? { holding: state.holding, contested: state.contested, progress: state.progress } : null)
      const scoreInput = buildScoreInput(state, profile, transmission)
      if (drive.active) {
        Object.assign(scoreInput, continuousDriveInput(drive.elapsed), {
          airborne: false, altitude, clearance: 0, submerged: 0, lava: 0, wind: transmission > 0 ? 0.15 : 0,
          hourOverride: 14, growthOverride: undefined, travelOverride: undefined, relief: undefined,
        })
      }
      score.update(scoreInput, now)
      if (!motorCheck.checked || !playingWorld) {
        buggyMotor?.dispose()
        buggyMotor = undefined
      } else {
        const motorAudible = isPlaying && state.masterVolume > 0
        if (motorAudible && noiseBuf) buggyMotor ??= new Engine(ctx, submergeFilter, noiseBuf)
        if (buggyMotor) {
          buggyMotion.speed = scoreInput.speed
          buggyMotion.throttle = scoreInput.throttle
          buggyMotion.airborne = scoreInput.airborne
          buggyMotion.grounded = !scoreInput.airborne
          buggyMotion.altitude = scoreInput.altitude
          buggyMotion.wheelSpeed = scoreInput.speed
          buggyMotor.update(buggyMotion, motorAudible, now, transmission)
        }
      }
      const depth = playingWorld ? score.mood.depth : 0
      if (!(Math.abs(depth - lastDepth) <= 1e-4)) {
        applySubmerge(submergeFilter, depth, now)
        lastDepth = depth
      }

      atmoMix?.update(playingWorld && scoreInput.submerged <= 0 ? density : undefined, now)

      biomeAmbience?.update(
        isPlaying && playingWorld && state.enableBiome ? state.target : 'lobby',
        scoreInput.altitude,
        scoreInput.submerged,
        scoreInput.wind ?? 0,
        isPlaying && playingWorld && state.enableBiome,
        state.ambienceLevel,
        now,
      )

      underwaterAmbience?.update(
        isPlaying && playingWorld && state.enableUnderwater ? scoreInput.submerged : 0,
        Math.max(0.5, 14 - scoreInput.submerged * 0.4),
        isPlaying && playingWorld && state.enableUnderwater ? underwaterVolume.value * worldVolume.value : 0,
      )

      const biomeIdx = playingWorld ? Math.max(0, RECIPE_IDS.indexOf(state.target as RecipeId)) : 0
      lmState.active = isPlaying && playingWorld && state.enableLandmark && !drive.active
      lmState.kind = biomeIdx
      lmState.seed = state.seed
      lmState.z = -state.landmarkDist
      lmState.swell = state.landmarkDist < 80 ? 0.85 : 0.2
      lmState.clock = elapsed
      landmarkVoice?.update(lmState, lisPos, lisRot, lmState.active, now, worldVolume.value, transmission)

      if (isPlaying && playingWorld && !drive.active && state.autoBattle && now >= nextAutoShot) {
        fireBeam(Math.floor(elapsed * 2) % 4 === 3)
        nextAutoShot = now + 0.55 + (Math.sin(elapsed * 3.1) * 0.5 + 0.5) * 0.65
      }

      const m = score.mood
      const pct = (v: number) => `${Math.round(v * 100)}%`.padStart(4)
      const audioSuspended = playbackFailed || (isPlaying && ctx.state !== 'running')
      const labMuted = state.masterVolume <= 0
      const phrase = scoreEnabled && !labMuted && !audioSuspended ? score.worldPhrase : null
      let form = 'Waiting for the opening'
      if (audioSuspended) form = isPlaying ? 'Audio suspended. Pause, then press Play to retry.' : 'Audio could not start. Press Play to retry.'
      else if (!isPlaying) form = 'Score paused'
      else if (labMuted) form = 'Lab muted. Raise Master Volume in the Audio Console.'
      else if (!state.enableScore) form = 'Score disabled. Turn on Adaptive Score to hear music.'
      else if (phrase) {
        if (phrase.form === 'travel') {
          const pass = phrase.pass === 2 ? 'Second pass' : 'First pass'
          form = (phrase.break ? 'Pulse break · ' : '') + pass + ' · Bar ' + phrase.bar + ' of ' + phrase.length
        } else if (phrase.form === 'opening') form = 'Opening · Bar ' + phrase.bar + ' of ' + phrase.length
        else if (phrase.form === 'arc') form = 'Later arc · ' + phrase.role
        else form = 'Resting theme'
      } else if (!playingWorld) form = 'Lobby soundscape'
      if (phrase) form = phrase.title + ' · ' + form
      if (drive.active && drive.elapsed >= CONTINUOUS_DRIVE_SECONDS) form += ' · Drive complete'
      if (formProgress.textContent !== form) formProgress.textContent = form
      const playbackStatus = audioSuspended ? 'AUDIO SUSPENDED' : !isPlaying ? 'PAUSED'
        : labMuted ? 'LAB MUTED' : !state.enableScore ? 'SCORE DISABLED' : 'PLAYING'
      readout.textContent = [
        `${playbackStatus}  mode ${score.mode.padEnd(10)}  ${Math.round(score.tempo)} bpm`,
        `travel ${pct(m.travel ?? 0)}   intensity ${pct(m.intensity)}   heat ${pct(m.heat)}   lift ${pct(m.lift)}   darkness ${pct(m.darkness)}   submerged ${pct(m.depth)}`,
      ].join('\n')

      analyser.getByteFrequencyData(bins)
      analyser.getFloatTimeDomainData(wave)
      vctx.fillStyle = '#12100d'
      vctx.fillRect(0, 0, viz.width, viz.height)
      vctx.fillStyle = accent
      vctx.globalAlpha = 0.86
      const bars = 120
      const stepW = viz.width / bars
      for (let i = 0; i < bars; i++) {
        const bin = Math.min(1023, Math.floor(2 * (460 ** (i / bars))))
        const h = (bins[bin] / 255) * (viz.height - 28)
        vctx.fillRect(i * stepW + 1, viz.height - h, Math.max(2, stepW - 2), h)
      }
      vctx.globalAlpha = 0.9
      vctx.strokeStyle = '#fff3d6'
      vctx.lineWidth = 1.6
      vctx.beginPath()
      const midY = viz.height * 0.44
      for (let x = 0; x < viz.width; x += 2) {
        const idx = Math.floor((x / viz.width) * wave.length)
        const y = midY + wave[idx] * (viz.height * 0.34)
        if (x === 0) vctx.moveTo(x, y)
        else vctx.lineTo(x, y)
      }
      vctx.stroke()
      vctx.globalAlpha = 1
    } else {
      vctx.fillStyle = '#14120f'
      vctx.fillRect(0, 0, viz.width, viz.height)
      vctx.strokeStyle = accent
      vctx.globalAlpha = 0.45
      vctx.lineWidth = 2
      vctx.beginPath()
      const mid = viz.height * 0.5
      for (let x = 0; x < viz.width; x += 4) {
        const y = mid + Math.sin(x * 0.024) * 14
        if (x === 0) vctx.moveTo(x, y)
        else vctx.lineTo(x, y)
      }
      vctx.stroke()
      vctx.globalAlpha = 1
    }
  }
  raf = requestAnimationFrame(frame)

  signal.addEventListener('abort', () => {
    isPlaying = false
    for (const id of pendingTimers) clearTimeout(id)
    pendingTimers.clear()
    cancelAnimationFrame(raf)
    notifyPortalAudio(false)
    biomeAmbience?.dispose()
    underwaterAmbience?.dispose()
    landmarkVoice?.dispose()
    atmoMix?.dispose()
    buggyMotor?.dispose(true)
    score?.dispose()
    if (ctx) void ctx.close().catch(() => {})
  }, { once: true })
}
