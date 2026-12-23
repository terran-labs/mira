/**
 * Issue #808 Phase 3: Staged nocturnal events across the 7 active Lobby biomes
 * (alpine, ice, archipelago, desert, swamp, volcanic, moon).
 *
 * Every solar night (18:00 to 06:00) unfolds across three C1-smooth overlapping acts:
 *   - Act 1 (18:00-21:00): Dusk Settle. A quiet lead-in: it names the act and changes nothing drawn.
 *   - Act 2 (21:00-03:00): Deep Night Feature, deterministic per-night headline from
 *     (worldSeed, nightIndex) shared identically by every client in a room (calm, aurora bloom,
 *     or meteor shower). Hours are the camera's local hours, so the night is counted there too.
 *   - Act 3 (03:00-06:00): Pre-Dawn Mist, valley mist and low haze thicken smoothly before
 *     dissolving cleanly into sunrise.
 *
 * Airless Moon (look === 7 or world.atmosphere <= 0) receives strictly zero mist, zero aurora,
 * and zero meteors. Retired biomes (badlands, obsidian, ares) receive no bespoke staging and
 * follow the general atmosphere rule safely for legacy bookmarks.
 */
import { auroraNoise } from './auroraNoise'
import { cyclePhaseFromSolarHour, solarHourFromCyclePhase } from './dayCycle'
import { sunNightShare } from './dayParams'
import { smoothstep, wrapHour } from './skyMath'
import {
  skyNightAuroraSurge,
  skyNightEventChance,
  skyNightMeteorBurst,
  skyNightMeteorShare,
  skyNightPredawnMist,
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
  /** Act 3 (Pre-Dawn Mist, 03:00-06:00) smooth envelope [0..1]. */
  act3: number
}

export interface NocturnalStage extends NocturnalActWeights {
  /** Selected headline event for this night (strictly 'calm' on airless Moon or when disabled). */
  event: NocturnalEventKind
  /** Deterministic night counter, the same for every client at the same place (flips only at local 06:00). */
  nightIndex: number
  /** Active dominant act: 0 daytime/off, 1 Dusk Settle, 2 Deep Night Feature, 3 Pre-Dawn Mist. */
  act: 0 | 1 | 2 | 3
  /** Smooth aurora strength multiplier (>= 1; strictly 1 on Moon or non-aurora nights). */
  auroraBoost: number
  /** Smooth floor on automatic space-weather activity [0..1] during an Act 2 aurora bloom. */
  auroraActivityFloor: number
  /** Smooth multiplier on how often shooting stars appear (>= 1; strictly 1 on Moon or non-meteor nights). */
  meteorBoost: number
  /** Smooth pre-dawn mist/haze thickening boost (>= 0; strictly 0 on Moon or daytime). */
  mistBoost: number
}

/** Look index of the airless Moon recipe (planetRecipes.ts). */
const LOOK_MOON = 7

/**
 * Biome-specific meteor share offset for the 7 active Lobby biomes (terrain.look):
 *   2 Alpine & 4 Ice favor auroral curtains; 1 Desert, 3 Tropic, 8 Mire, 0 Volcanic lean toward
 *   clear shooting-star showers; 7 Moon is strictly vacuum (never reaches here).
 * Retired looks (5 Obsidian, 6 Badlands, 9 Ares) fall back to the registry default cleanly.
 */
function biomeMeteorBias(lookIdx: number, baseShare: number): number {
  const s = Math.max(0, Math.min(1, baseShare))
  if (s <= 0 || s >= 1) return s
  switch (lookIdx) {
    case 2: // alpine
    case 4: // ice
      return Math.max(0.05, Math.min(0.95, s * 0.72))
    case 1: // desert (clear dry skies favor meteor showers)
      return Math.max(0.05, Math.min(0.95, s + (1 - s) * 0.72))
    case 3: // archipelago (Tropic)
    case 8: // swamp (Mire)
    case 0: // volcanic
      return Math.max(0.05, Math.min(0.95, s + (1 - s) * 0.45))
    default:
      return s
  }
}

/**
 * Relative pre-dawn mist weight for the 7 active Lobby biomes (terrain.look):
 * Alpine valleys, Mire wetlands, and Tropic lagoons pool cool mist before sunrise; Ice and
 * Volcanic carry moderate low haze; Desert stays mostly crisp; Moon is strictly 0.
 */
function biomePredawnMistWeight(lookIdx: number): number {
  switch (lookIdx) {
    case 2: // alpine
    case 3: // archipelago (Tropic)
    case 8: // swamp (Mire)
      return 1.0
    case 0: // volcanic
    case 4: // ice
      return 0.6
    case 1: // desert
      return 0.3
    case 7: // moon (airless)
      return 0
    default:
      return 0.5
  }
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
 * C1-smooth overlapping envelopes for the three nocturnal acts across solar night (18:00 to 06:00).
 * Daytime hours [06:00, 18:00] return exact 0 on all three acts; midnight (23:59 -> 00:01) is
 * strictly continuous in the middle of Act 2.
 */
export function nocturnalActWeights(
  hour: number,
  out: NocturnalActWeights = { nightProgress: -1, act1: 0, act2: 0, act3: 0 },
): NocturnalActWeights {
  if (!Number.isFinite(hour)) {
    out.nightProgress = -1
    out.act1 = 0
    out.act2 = 0
    out.act3 = 0
    return out
  }
  const h = wrapHour(hour)
  // Solar night is [18, 24) U [0, 6); map continuously to t in [0, 1).
  if (h >= 6 && h < 18) {
    out.nightProgress = -1
    out.act1 = 0
    out.act2 = 0
    out.act3 = 0
    return out
  }
  const nightHours = h >= 18 ? h - 18 : h + 6
  const t = nightHours / 12
  out.nightProgress = t
  // Act 1 (Dusk Settle): rises 18:15..19:30, fades 20:30..22:00.
  out.act1 = smoothstep(0.02, 0.125, t) * (1 - smoothstep(0.21, 0.33, t))
  // Act 2 (Deep Night Feature): rises 20:25..22:20, plateaus across midnight, fades 01:40..03:35.
  out.act2 = smoothstep(0.20, 0.36, t) * (1 - smoothstep(0.64, 0.80, t))
  // Act 3 (Pre-Dawn Mist): rises 02:10..03:50, peaks 04:00..05:00, dissolves cleanly by 06:00 sunrise.
  out.act3 = smoothstep(0.68, 0.82, t) * (1 - smoothstep(0.91, 1.0, t))
  return out
}

/**
 * Deterministic headline event selection for a given world seed, night index, and biome.
 * Strictly returns `'calm'` on airless worlds (`airVis <= 0` or Moon `look === 7`) or when
 * `eventChance <= 0`.
 */
export function pickNocturnalEvent(
  lookIdx: number,
  worldSeed: number,
  nightIndex: number,
  airVis: number,
  eventChance: number = skyNightEventChance.value,
  meteorShare: number = skyNightMeteorShare.value,
): NocturnalEventKind {
  const safeAir = Number.isFinite(airVis) ? airVis : 0
  const safeLook = Number.isFinite(lookIdx) ? Math.round(lookIdx) : 0
  if (safeAir <= 0.01 || safeLook === LOOK_MOON) return 'calm'
  const chance = Number.isFinite(eventChance) ? Math.max(0, Math.min(1, eventChance)) : 0
  if (!(chance > 0)) return 'calm'
  const seed = Number.isFinite(worldSeed) ? Math.round(worldSeed) : 0
  const night = Number.isFinite(nightIndex) ? Math.round(nightIndex) : 0
  // Salted independent hashes so event selection never correlates with aurora.ts night roll.
  const triggerRoll = auroraNoise(seed ^ 0x51a7, night * 3 + 11)
  if (chance < 1 && triggerRoll >= chance) return 'calm'
  const kindRoll = auroraNoise(seed ^ 0x3c91, night * 3 + 29)
  const effectiveMeteorShare = biomeMeteorBias(safeLook, Number.isFinite(meteorShare) ? meteorShare : 0.35)
  return kindRoll < effectiveMeteorShare ? 'meteors' : 'aurora'
}

export function createNocturnalStage(): NocturnalStage {
  return {
    event: 'calm',
    nightIndex: 0,
    act: 0,
    nightProgress: -1,
    act1: 0,
    act2: 0,
    act3: 0,
    auroraBoost: 1,
    auroraActivityFloor: 0,
    meteorBoost: 1,
    mistBoost: 0,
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
    out.act3 = 0
    out.auroraBoost = 1
    out.auroraActivityFloor = 0
    out.meteorBoost = 1
    out.mistBoost = 0
    return out
  }

  nocturnalActWeights(hour, out)
  if (out.nightProgress < 0) {
    out.event = 'calm'
    out.act = 0
    out.auroraBoost = 1
    out.auroraActivityFloor = 0
    out.meteorBoost = 1
    out.mistBoost = 0
    return out
  }

  const event = pickNocturnalEvent(safeLook, worldSeed, safeNight, safeAir)
  out.event = event
  out.act = out.act2 >= out.act1 && out.act2 >= out.act3 && out.act2 > 0.01 ? 2
    : out.act3 >= out.act1 && out.act3 > 0.01 ? 3
      : out.act1 > 0.01 ? 1
        : 0

  const auroraSurge = Math.max(1, Number.isFinite(skyNightAuroraSurge.value) ? skyNightAuroraSurge.value : 1)
  const meteorBurst = Math.max(1, Number.isFinite(skyNightMeteorBurst.value) ? skyNightMeteorBurst.value : 1)
  const predawnMist = Math.max(0, Number.isFinite(skyNightPredawnMist.value) ? skyNightPredawnMist.value : 0)

  if (event === 'aurora' && auroraAllowed) {
    out.auroraBoost = 1 + (auroraSurge - 1) * out.act2
    out.auroraActivityFloor = 0.88 * out.act2
  } else {
    out.auroraBoost = 1
    out.auroraActivityFloor = 0
  }

  out.meteorBoost = event === 'meteors' ? 1 + (meteorBurst - 1) * out.act2 : 1
  out.mistBoost = predawnMist * out.act3 * safeAir * biomePredawnMistWeight(safeLook)
  return out
}

/** What the sky and fog are drawn with: the stage's four effects, eased. */
export type NocturnalEffects = Pick<NocturnalStage, 'auroraBoost' | 'auroraActivityFloor' | 'meteorBoost' | 'mistBoost'>

/** Seconds for a changed night to settle in. The acts themselves move far slower than this. */
const EFFECT_SETTLE_SECONDS = 3

export function createNocturnalEffects(): NocturnalEffects {
  return { auroraBoost: Number.NaN, auroraActivityFloor: 0, meteorBoost: 1, mistBoost: 0 }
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
  shown.mistBoost += (stage.mistBoost - shown.mistBoost) * k
}
