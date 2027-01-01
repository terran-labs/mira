/**
 * Issue #808 Phase 3: Staged nocturnal events across the 7 active Lobby biomes
 * (alpine, ice, archipelago, desert, swamp, volcanic, moon).
 *
 * Every solar night (18:00 to 06:00) unfolds across two C1-smooth overlapping acts:
 *   - Act 1 (18:00-21:00): Dusk Settle. A quiet lead-in: it names the act and changes nothing drawn.
 *   - Act 2 (21:00-03:00): Deep Night Feature. An aurora the world's own weather brings
 *     (weather.auroraFrequency) grows brighter toward the middle of the night and settles again.
 *     About one night in ten puts on a large aurora of its own (sky.nightAuroraChance; owner,
 *     24 December 2026), and some others bring a meteor shower. Both are chosen from
 *     (worldSeed, nightIndex) so every client in a room has the same.
 *     Hours are the camera's local hours, so the night is counted there too.
 * Nothing is staged before sunrise: thicker mist there was invisible in the dark and only washed
 * out the dawn, which has fog banks of its own (weather/fogMap.ts, FOG_DAWN).
 *
 * Airless Moon (look === 7 or world.atmosphere <= 0) receives strictly zero aurora and
 * zero meteors. Retired biomes (badlands, obsidian, ares) receive no bespoke staging and
 * follow the general atmosphere rule safely for legacy bookmarks.
 */
import { auroraNoise } from './auroraNoise'
import { currentDeclination, cyclePhaseFromSolarHour, solarHourFromCyclePhase } from './dayCycle'
import { sunNightShare } from './dayParams'
import { sunTilt } from './skyParams'
import { clamp, daylightWindow, smoothstep, wrapHour } from './skyMath'
import {
  skyNightAuroraChance,
  skyNightAuroraSurge,
  skyNightMeteorBurst,
  skyNightMeteorChance,
  skyNocturnalEvents,
} from './nocturnalParams'

export type NocturnalEventKind = 'calm' | 'aurora' | 'meteors'

export interface NocturnalActWeights {
  /** Normalized progress across solar night [0..1] (0 at 18:00, 0.5 at 00:00, 1 at 06:00), -1 in day. */
  nightProgress: number
  /** Act 1 (Dusk Settle, 18:00-21:00) smooth envelope [0..1]. */
  act1: number
  /** Act 2 (Deep Night Feature, 21:00-03:00) smooth envelope [0..1]. */
  act2: number
}

export interface NocturnalStage extends NocturnalActWeights {
  /** What this night stages of its own; an aurora from the weather is not counted here. */
  event: NocturnalEventKind
  /** Deterministic night counter, the same for every client at the same place (flips only at local 06:00). */
  nightIndex: number
  /** Active dominant act: 0 daytime/off, 1 Dusk Settle, 2 Deep Night Feature. */
  act: 0 | 1 | 2
  /** Smooth multiplier on whatever aurora is out (>= 1; strictly 1 on the Moon and outside Act 2). */
  auroraBoost: number
  /** Smooth floor on automatic space-weather activity [0..1] on a night that stages its own aurora. */
  auroraActivityFloor: number
  /** Smooth multiplier on how often shooting stars appear (>= 1; strictly 1 on Moon or non-meteor nights). */
  meteorBoost: number
}

/** Look index of the airless Moon recipe (planetRecipes.ts). */
const LOOK_MOON = 7

/**
 * How a world leans on sky.nightMeteorChance, by terrain.look: Desert's dry air shows more showers,
 * and Mire's cloud and thick air hide most of theirs. Every other world takes the setting as it is.
 */
function showerLeaning(lookIdx: number): number {
  return lookIdx === 1 ? 1.4 : lookIdx === 8 ? 0.6 : 1
}

/**
 * How a world leans on sky.nightAuroraChance. Desert, Badlands and Ares IV show light only at extreme
 * peaks (auroraConfluence.ts, #317), so a staged aurora there would be a dark night without a shower.
 */
function auroraLeaning(lookIdx: number): number {
  return lookIdx === 1 || lookIdx === 6 || lookIdx === 9 ? 0 : 1
}

/**
 * Which night it is where the camera stands, from shared settings and the room clock alone, so
 * every client at that place agrees. It counts local sunrises: constant from one local 06:00 to
 * the next, when every act weight is 0.
 *
 *  - `longitude` (radians, surfaceObserver) matters because the acts run on the camera's local
 *    hour. Counted at the prime meridian, the night would change under a player far to the east or
 *    west in the middle of their own night.
 *  - The count up to the anchor runs at the recipe's own day, as the seasons' does (dayCycle.ts,
 *    seasonOrbitTime), so moving the anchor without moving the hour (a pause, a reload, a host
 *    handover) keeps tonight's event. With the clock stopped (`dayLength` 0) it holds.
 */
export function nocturnalNightIndex(
  anchorHour: number,
  anchorTime: number,
  dayLength: number,
  recipeDay: number,
  now: number,
  longitude = 0,
  nightShare: number = sunNightShare.value,
): number {
  if (!Number.isFinite(anchorTime) || !(recipeDay > 0) || !Number.isFinite(recipeDay)) return 0
  const anchorPhase = cyclePhaseFromSolarHour(Number.isFinite(anchorHour) ? anchorHour : 0, nightShare)
  const running = dayLength > 0 && Number.isFinite(dayLength) && Number.isFinite(now)
  const phase = anchorPhase + (running ? (now - anchorTime) / dayLength : 0)
  const cycles = Math.floor(phase)
  const sunrises = Math.round(anchorTime / recipeDay - anchorPhase) + cycles
  const sinceSunrise = wrapHour(solarHourFromCyclePhase(phase - cycles, nightShare) - 6) / 24
  const turns = Number.isFinite(longitude) ? longitude / (2 * Math.PI) : 0
  return sunrises + Math.floor(sinceSunrise + turns - Math.floor(turns + 0.5))
}

/**
 * C1-smooth overlapping envelopes for the two nocturnal acts across the actual geometric night
 * `[sunsetHour, 24) U [0, sunriseHour)` (#1335). When omitted, `sunriseHour` and `sunsetHour`
 * come from the current spherical daylight window (`daylightWindow(sunTilt.value, currentDeclination())`).
 * Sunlit daytime hours `[sunriseHour, sunsetHour)` return exact 0 on both acts; midnight
 * (23:59 -> 00:01) is strictly continuous at the center (`t = 0.5`) of Act 2.
 */
export function nocturnalActWeights(
  hour: number,
  out: NocturnalActWeights = { nightProgress: -1, act1: 0, act2: 0 },
  sunriseHour?: number,
  sunsetHour?: number,
): NocturnalActWeights {
  if (!Number.isFinite(hour)) {
    out.nightProgress = -1
    out.act1 = 0
    out.act2 = 0
    return out
  }
  let rise = sunriseHour
  let set = sunsetHour
  if (rise === undefined || set === undefined || !Number.isFinite(rise) || !Number.isFinite(set)) {
    const win = daylightWindow(sunTilt.value, currentDeclination())
    rise = win.sunrise
    set = win.sunset
  }
  rise = clamp(rise, 0, 12)
  set = clamp(set, 12, 24)
  const nightSpan = (24 - set) + rise
  const h = wrapHour(hour)
  // Polar day (sun never sets) or sunlit daytime [rise, set): strictly neutral.
  if (nightSpan <= 1e-6 || (h >= rise && h < set)) {
    out.nightProgress = -1
    out.act1 = 0
    out.act2 = 0
    return out
  }
  const nightHours = h >= set ? h - set : (24 - set) + h
  const t = clamp(nightHours / nightSpan, 0, 1)
  out.nightProgress = t
  // Act 1 (Dusk Settle): rises right after sunset, fades as deep night settles.
  out.act1 = smoothstep(0.02, 0.125, t) * (1 - smoothstep(0.21, 0.33, t))
  // Act 2 (Deep Night Feature): rises into full dark, plateaus across midnight (t = 0.5), fades before dawn twilight.
  out.act2 = smoothstep(0.20, 0.36, t) * (1 - smoothstep(0.64, 0.80, t))
  return out
}

/**
 * What a night stages of its own, for a world seed, night index and biome: a large aurora, or else
 * a meteor shower. The aurora is rolled first, so its chance is the share of nights that have one.
 * A chance of 1 is every night on any world with air.
 * Strictly `'calm'` on airless worlds (`airVis <= 0` or Moon `look === 7`).
 */
export function pickNocturnalEvent(
  lookIdx: number,
  worldSeed: number,
  nightIndex: number,
  airVis: number,
  meteorChance: number = skyNightMeteorChance.value,
  auroraChance: number = skyNightAuroraChance.value,
): NocturnalEventKind {
  const safeAir = Number.isFinite(airVis) ? airVis : 0
  const safeLook = Number.isFinite(lookIdx) ? Math.round(lookIdx) : 0
  if (safeAir <= 0.01 || safeLook === LOOK_MOON) return 'calm'
  const seed = Number.isFinite(worldSeed) ? Math.round(worldSeed) : 0
  const night = Number.isFinite(nightIndex) ? Math.round(nightIndex) : 0
  // Two salts, so neither roll follows the other or the weather's own (auroraConfluence.ts).
  const aurora = auroraChance >= 1 ? 1 : auroraChance * auroraLeaning(safeLook)
  if (aurora > 0 && auroraNoise(seed ^ 0x3c91, night * 3 + 29) < aurora) return 'aurora'
  const meteors = meteorChance >= 1 ? 1 : meteorChance * showerLeaning(safeLook)
  if (meteors > 0 && auroraNoise(seed ^ 0x51a7, night * 3 + 11) < meteors) return 'meteors'
  return 'calm'
}

export function createNocturnalStage(): NocturnalStage {
  return {
    event: 'calm',
    nightIndex: 0,
    act: 0,
    nightProgress: -1,
    act1: 0,
    act2: 0,
    auroraBoost: 1,
    auroraActivityFloor: 0,
    meteorBoost: 1,
  }
}

/**
 * Evaluate the live staged nocturnal state for this frame without allocations.
 * Respects `sky.nocturnalEvents` and vacuum/Moon gating (`airVis <= 0` or `look === 7`). The
 * caller passes `auroraAllowed` false when auroras are turned off (weather.auroraFrequency 0) or
 * held by hand (sky.auroraActivity 0 or more): the stage then leaves the aurora alone.
 */
export function evaluateNocturnalStage(
  lookIdx: number,
  worldSeed: number,
  nightIndex: number,
  hour: number,
  airVis: number,
  out: NocturnalStage = createNocturnalStage(),
  auroraAllowed = true,
  sunriseHour?: number,
  sunsetHour?: number,
): NocturnalStage {
  const safeAir = Number.isFinite(airVis) ? Math.max(0, Math.min(1, airVis)) : 0
  const safeLook = Number.isFinite(lookIdx) ? Math.round(lookIdx) : 0
  const safeNight = Number.isFinite(nightIndex) ? Math.round(nightIndex) : 0
  out.nightIndex = safeNight

  const enabled = Boolean(skyNocturnalEvents.value) && safeAir > 0.01 && safeLook !== LOOK_MOON
  if (!enabled) {
    out.event = 'calm'
    out.act = 0
    out.nightProgress = -1
    out.act1 = 0
    out.act2 = 0
    out.auroraBoost = 1
    out.auroraActivityFloor = 0
    out.meteorBoost = 1
    return out
  }

  nocturnalActWeights(hour, out, sunriseHour, sunsetHour)
  if (out.nightProgress < 0) {
    out.event = 'calm'
    out.act = 0
    out.auroraBoost = 1
    out.auroraActivityFloor = 0
    out.meteorBoost = 1
    return out
  }

  const event = pickNocturnalEvent(safeLook, worldSeed, safeNight, safeAir)
  out.event = event
  out.act = out.act2 >= out.act1 && out.act2 > 0.01 ? 2 : out.act1 > 0.01 ? 1 : 0

  const auroraSurge = Math.max(1, Number.isFinite(skyNightAuroraSurge.value) ? skyNightAuroraSurge.value : 1)
  const meteorBurst = Math.max(1, Number.isFinite(skyNightMeteorBurst.value) ? skyNightMeteorBurst.value : 1)

  out.auroraBoost = auroraAllowed ? 1 + (auroraSurge - 1) * out.act2 : 1
  out.auroraActivityFloor = event === 'aurora' && auroraAllowed ? 0.88 * out.act2 : 0

  out.meteorBoost = event === 'meteors' ? 1 + (meteorBurst - 1) * out.act2 : 1
  return out
}

/** What the sky is drawn with: the stage's three effects, eased. */
export type NocturnalEffects = Pick<NocturnalStage, 'auroraBoost' | 'auroraActivityFloor' | 'meteorBoost'>

/** Seconds for a changed night to settle in. The acts themselves move far slower than this. */
const EFFECT_SETTLE_SECONDS = 3

export function createNocturnalEffects(): NocturnalEffects {
  return { auroraBoost: Number.NaN, auroraActivityFloor: 0, meteorBoost: 1 }
}

/**
 * Ease the drawn effects toward the stage. The acts are smooth, but the night they belong to can
 * change at once (a host moving the hour or the day's pace, or a player crossing the far meridian),
 * and an aurora must not appear or vanish between two frames. The first sample is taken as it is.
 */
export function followNocturnalStage(shown: NocturnalEffects, stage: Readonly<NocturnalStage>, dt: number): void {
  const k = Number.isFinite(shown.auroraBoost) ? (dt > 0 ? 1 - Math.exp(-dt / EFFECT_SETTLE_SECONDS) : 0) : 1
  shown.auroraBoost = k === 1 ? stage.auroraBoost : shown.auroraBoost + (stage.auroraBoost - shown.auroraBoost) * k
  shown.auroraActivityFloor += (stage.auroraActivityFloor - shown.auroraActivityFloor) * k
  shown.meteorBoost += (stage.meteorBoost - shown.meteorBoost) * k
}
