/**
 * One weather (#954): what stands over a place at a time, for everything that draws it or answers to it.
 *
 * The painted deck, the cloud march, the light map, the fog and the wet ground each used to work the
 * weather out their own way. `weatherAt(x, z, t)` is the one answer. This file loads no renderer, so a test,
 * a bot, the sound or the room can ask. weatherStateNodes.ts is the same answer in a shader, worldWeather.ts
 * the world in play.
 *
 * WHO AGREES. Every field is shared: cover, solid, kind, base, top, rain, wetness, wind and fog. They are
 * worked out from the world's recipe, its world-scope settings, its terrain and the room's clock, and from
 * the registry default of the five cloud settings a player may hold at another value:
 *
 *   post.cloudWeather  post.cloudBaseSpread  post.cloudBase  post.cloudDepth  post.cloudBillow
 *
 * never from their live value. The live values are that player's own view adjustment, applied where the deck
 * is drawn, after the shared answer (weatherStateNodes.ts viewColumnNode). The ground and the light map read
 * the shared answer, so somebody who moves one of those sliders changes only their own picture. While a map
 * is built again in play, players hold the old one for as long as their own device takes. And not for
 * anything that must agree to the bit: browsers may differ in the last place of a sine.
 *
 * ONE FORMULA. `column` goes from a texel of the cloud map to a column of cloud. It is written once over
 * plain arithmetic and runs on numbers here and on shader nodes there, so the picture and the answer cannot
 * drift apart. Its cover is the march's low in the deck; the shelf an anvil spreads near its top is the
 * march's own.
 *
 * WHAT MOVES WHICH COUNTER (see WeatherState):
 *
 *   version    the weather is another weather, all at once: another world or seed; `weather.synoptic`,
 *              `weather.orographic`, `weather.windTerrain`, `weather.systemSpeed`, or the wind's direction
 *              with either of the last two on; a terrain built again; fog banks laid out again; air coming or
 *              going; cloud scale; with `weather.shared` on, that setting itself, cloud speed, storminess,
 *              wind direction, and a step of the clock (JUMP_CELLS); and with systems travelling, `weather.stormCloud`
 *              and a clock that left them seconds behind. Drop or cross-fade a history on this and nothing else.
 *   revision   the cloud map's bytes changed: any of the map changes above, fog feeding cloud, and the same map
 *              at another size. Upload or work out again what was made from them. NEVER clear a history on it.
 *              While systems travel the sky is not in those bytes: its texture is drawn on the graphics card and
 *              changes without a word here. The bytes are then a copy up to KEY_METRES old, renewed as often.
 *   neither    the clock, drift, turnover, the hour, and the sliders a frame reads live (cover, base,
 *              thickness, cap cloud, fog strength): those are in `frame`, and the picture follows them as it always did.
 *
 * WHAT A MAP COSTS THE FRAME IT LANDS ON, however slowly it was built: its own upload, the fog map's, and
 * every reader keyed to `revision` doing its work over (cloudStrata.ts columnExtremes reads the whole map).
 * Travelling weather lands once and then costs a small pass (weatherPass.ts). A reader that has to bound its
 * columns reads `weatherMap.moving.columns`, once: it holds wherever the systems have got to (movingWeather.ts).
 *
 * SYSTEMS TRAVEL with `weather.systemSpeed` over 0 (movingWeather.ts): lows, highs, fronts and storm cells go
 * downwind as a closed form of the clock, and cap cloud, windward banks and rain shadows stay on their land.
 * With `weather.stormCloud` they have lift of their own, and so cloud and rain like a cap's, wherever they are.
 *
 * WHERE IT RAINS. Out of the map's heavy, heaped, moist cloud, as far as the planet's own cover lets any fall: on a
 * fair planet, next to nothing. With `weather.capCloud` over 0 the land's lift counts as such cloud too, and what
 * may fall is up to the cover over the place, FALL_COVER, the cover the sky draws there: no rain out of a thin sky.
 *
 * RAIN AND WETNESS are two numbers. While systems travel the ground remembers rain, over `weather.wetting`
 * seconds going up and `weather.drying` coming down. While they stand still nothing passes and nothing dries:
 * wetness is then only where the rain falling now leaves the ground, so build no drying on it.
 *
 * DRIFT AND TURNOVER are closed forms of the clock, never sums of frame times, and wrap: the drift by many whole
 * worlds at once (DRIFT_MOST) and the turn every TURN_REPEAT. Noise that reads them must repeat over one world and
 * over the turn, as the baked atlas does. The dome's old hashed noise does neither: it jumps at each wrap of the drift,
 * and has a turn of its own that comes round more seldom (DOME_TURN_REPEAT).
 */
import { BASE_DIP, BASE_LIFT, OROGRAPHIC_DIP, TOWER_RISE } from '../../fx/post/cloudColumns'
import { COVER_MOST, KIND_TOP, LIFT_COVER, MOIST_TOP } from '../../fx/post/cloudLook'
import { type CloudLaw, type CloudMotion, TURN_RATE, cloudPlaceAt, driftSpeed } from '../../../shared/cloudMotion'
import type { MovingWeather } from './movingWeather'
import { sharedWeather } from './params'
import type { WeatherMap } from './weatherMap'
import { type FogMap, type WeatherMapData, type WeatherSample, fogHourWeights, mireFogScale, sampleFogMap, sampleWeatherMap } from './weatherSample'
import { frameBudget } from './steps'
import { type WindFrame, windAt } from './wind'

type N = any // TSL node

// ---------------------------------------------------------------------------------------
// One formula, for numbers and for shader nodes
// ---------------------------------------------------------------------------------------

/** The arithmetic the formula is written in. `T` is a number or a shader node. */
export interface Arithmetic<T> {
  of(v: number): T
  add(a: T, b: T): T
  sub(a: T, b: T): T
  mul(a: T, b: T): T
  div(a: T, b: T): T
  min(a: T, b: T): T
  max(a: T, b: T): T
  clamp(v: T, lo: T, hi: T): T
  mix(a: T, b: T, k: T): T
  smooth(lo: number, hi: number, v: T): T
  sqrt(v: T): T
  sin(v: T): T
  cos(v: T): T
  exp(v: T): T
  /** The bearing of (x, z), radians. Its arguments are the other way round from Math.atan2. */
  bearing(x: T, z: T): T
  /** `v` less the nearest whole number: the short way round a tile. */
  wrap(v: T): T
  body(cover: T, kind: T, moisture: T): T
}

/**
 * How solid the cloud is over a place, 0 to 1, where the cover is `cover` (0 to COVER_MOST) and the map says
 * `kind` and `moisture`: one curve, given for numbers and for nodes. The number is part of the shared answer,
 * so neither may read a client's live setting (WHO AGREES, above).
 */
export interface CloudBody {
  number(cover: number, kind: number, moisture: number): number
  node(cover: N, kind: N, moisture: N): N
}
/** Until somebody sets another, a cloud is as solid as its cover. */
let body: CloudBody = { number: cover => cover, node: cover => cover }
let bodyBuiltIn = false
/**
 * Set the march's own answer to that, as a module loads. Once a shader holds the curve another one would leave
 * the picture and the numbers apart for good, so the first is kept, for both. It says so and does not throw: this
 * may run in a chunk that loads late, where a player would lose the world and not a shade of cloud.
 */
export function setCloudBody(next: CloudBody): void {
  if (!bodyBuiltIn) body = next
  else if (next !== body) console.error('setCloudBody: too late, a shader already holds the cloud body before this one, which stays. Import the module that sets it ahead of the sky.')
}
/** The curve, for a shader about to be built with it (weatherStateNodes.ts). Settled from here on. */
export function cloudBodyForGraph(): CloudBody { bodyBuiltIn = true; return body }

export const NUMBERS: Arithmetic<number> = {
  of: v => v,
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  min: Math.min,
  max: Math.max,
  clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
  mix: (a, b, k) => a + (b - a) * k,
  smooth: (lo, hi, v) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t) },
  sqrt: Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  exp: Math.exp,
  bearing: (x, z) => Math.atan2(z, x),
  wrap: v => v - Math.round(v),
  body: (cover, kind, moisture) => body.number(cover, kind, moisture),
}

/** What the deck is, the same everywhere on a world at one moment. A frame's deck is the shared one (WHO AGREES, above). */
export interface WeatherDeck<T = number> {
  /** The low deck's cover (the planet's times its cumulus share) and the planet's own, 0 to 1. */
  cover: T; planetCover: T
  /** How far the land's lift makes cloud here (cloudLook.ts liftShare). */
  liftShare: T
  /** What lets rain fall: 0 the planet's own cover, 1 the cover over the place (weather.capCloud over 0). */
  local: T
  /** post.cloudWeather: how much of the map is drawn. The kind drawn without it. */
  amount: T; usualKind: T
  /** post.cloudBaseSpread: how far a column's base and top follow its weather. */
  spread: T
  /** The usual base's height in the world and the deck's thickness, metres. */
  base: T; thickness: T
}

/** A column of cloud, from the map's four channels. */
export interface WeatherColumn<T = number> {
  /** Cover as the march and the cloud shadows draw it, 0 to COVER_MOST. */
  cover: T
  /** How solid the cloud is at that cover (CloudBody): what a deck drawn without a march covers of the sky. */
  solid: T
  /** 0 a sheet, 0.5 cumulus, 1 a tower. */
  kind: T
  /** Heights in the world, metres. */
  base: T; top: T
  /** Rain falling now, 0 dry to 1 a downpour. The world's weather, whatever a client's cloud settings draw of it. */
  rain: T
}

/** Rain starts and is full at this much map cover and kind; under this much planet cover none falls. */
export const RAIN_COVER = [0.55, 0.95] as const, RAIN_KIND = [0.5, 0.85] as const, RAIN_PLANET = [0.05, 0.3] as const
/** Share of a downpour a dry column (no moisture in the map) still lets fall. */
export const RAIN_DRY = 0.35
/** Where rain answers to the cover over the place, none falls under this much of it and any may from this much. */
export const FALL_COVER = [0.3, 0.6] as const
/** What the land's whole lift is worth to the rain there, in map cover and in kind: a cap is deep, heaped cloud whichever system stands over it. */
const LIFT_RAIN = { cover: 0.45, kind: 0.4 } as const

export const times = <T>(m: Arithmetic<T>, a: T, k: number): T => m.mul(a, m.of(k))
export const plus = <T>(m: Arithmetic<T>, a: T, k: number): T => m.add(a, m.of(k))

/** Rain is the map's, heavy, heaped, moist cloud. */
const rainFrom = <T>(m: Arithmetic<T>, coverage: T, kind: T, moisture: T): T => m.mul(
  m.mul(m.smooth(RAIN_COVER[0], RAIN_COVER[1], coverage), m.smooth(RAIN_KIND[0], RAIN_KIND[1], kind)),
  plus(m, times(m, moisture, 1 - RAIN_DRY), RAIN_DRY))
export const rainLet = <T>(m: Arithmetic<T>, planetCover: T): T => m.smooth(RAIN_PLANET[0], RAIN_PLANET[1], planetCover)
/** The most rain that cover over a place lets fall. */
export const fallAllowed = <T>(m: Arithmetic<T>, cover: T): T => m.smooth(FALL_COVER[0], FALL_COVER[1], cover)

/** Cover at a place, 0 to COVER_MOST, with `amount` of the map drawn: cloudLook.localCover. */
const coverOver = <T>(m: Arithmetic<T>, coverage: T, lift: T, d: Pick<WeatherDeck<T>, 'cover' | 'liftShare'>, amount: T): T => m.clamp(m.add(
  m.mul(d.cover, m.add(m.of(1), m.mul(plus(m, times(m, coverage, 1.8), 0.1 - 1), amount))),
  m.mul(m.mul(times(m, lift, LIFT_COVER), amount), d.liftShare),
), m.of(0), m.of(COVER_MOST))

/** What rain answers to besides the map. */
export type RainRule<T = number> = Pick<WeatherDeck<T>, 'cover' | 'liftShare' | 'local'>
/**
 * Rain before the planet has its say. With `local` 0 the map's alone, to the bit. With 1 it is the less of what the map
 * and the land ask for and what the cover there allows. That is the shared cover, the whole map drawn, whatever a player has the sky draw.
 */
const rainOver = <T>(m: Arithmetic<T>, coverage: T, kind: T, moisture: T, lift: T, d: RainRule<T>): T => {
  const one = m.of(1), raised = m.mul(lift, d.local)
  return m.min(
    rainFrom(m, m.min(one, m.add(coverage, times(m, raised, LIFT_RAIN.cover))), m.min(one, m.add(kind, times(m, raised, LIFT_RAIN.kind))), moisture),
    m.mix(one, fallAllowed(m, coverOver(m, coverage, lift, d, one)), d.local),
  )
}
/** The map's rain, before the planet has its say. Under a `rule` that is local it has none, and this is the rain. */
export function mapRain(coverage: number, kind: number, moisture: number, lift = 0, rule: RainRule | null = null): number {
  return rule ? rainOver(NUMBERS, coverage, kind, moisture, lift, rule) : rainFrom(NUMBERS, coverage, kind, moisture)
}
/** The planet's say in the rain the ground remembers, which was laid out under `rule` (movingWeather.ts). */
export const soakLet = (rule: RainRule | null, planetCover: number): number => rule ? 1 : rainLet(NUMBERS, planetCover)

/**
 * The one formula, into `out`. Cover is cloudLook.localCover, base and top are cloudColumns.columnSpan (a test holds
 * them equal); for the rain see WHERE IT RAINS, above.
 */
export function column<T>(m: Arithmetic<T>, coverage: T, kindHere: T, moisture: T, lift: T, d: WeatherDeck<T>, out = {} as WeatherColumn<T>): WeatherColumn<T> {
  const zero = m.of(0), one = m.of(1)
  const kind = m.mix(d.usualKind, kindHere, d.amount)
  const k2 = times(m, kind, 2), heaped = m.clamp(k2, zero, one), tower = m.clamp(plus(m, k2, -1), zero, one)
  const sheet = m.sub(one, heaped), cumulus = m.sub(heaped, tower)
  const top0 = m.min(one, m.add(m.add(plus(m, times(m, heaped, KIND_TOP.cumulus - KIND_TOP.sheet), KIND_TOP.sheet),
    times(m, tower, KIND_TOP.tower - KIND_TOP.cumulus)), m.mul(times(m, moisture, MOIST_TOP), d.amount)))
  const shift = m.mul(d.spread, m.clamp(
    m.sub(
      m.sub(times(m, m.mul(cumulus, m.sub(one, moisture)), BASE_LIFT), times(m, m.mul(sheet, plus(m, times(m, moisture, 0.6), 0.4)), BASE_DIP)),
      times(m, m.mul(m.mul(lift, d.amount), plus(m, times(m, moisture, 0.65), 0.35)), OROGRAPHIC_DIP),
    ), m.of(-BASE_DIP), m.of(BASE_LIFT)))
  const rise = m.mul(times(m, tower, TOWER_RISE), d.spread)
  out.cover = coverOver(m, coverage, lift, d, d.amount)
  out.solid = m.body(out.cover, kind, moisture)
  out.kind = kind
  out.base = m.add(d.base, m.mul(shift, d.thickness))
  out.top = m.add(d.base, m.mul(m.add(m.add(top0, shift), rise), d.thickness))
  out.rain = m.mul(rainOver(m, coverage, kindHere, moisture, lift, d), m.mix(rainLet(m, d.planetCover), one, d.local))
  return out
}

/** The column over a place, from the map's channels there. Pass `out` to reuse an object. */
export function weatherColumn(s: WeatherSample, deck: WeatherDeck, out?: WeatherColumn): WeatherColumn {
  return column(NUMBERS, s.coverage, s.kind, s.moisture, s.lift, deck, out)
}

/** How wet ground is that has stood under `rain`, 0 to 1: a little rain wets it, more makes it no wetter. Its shader twin is wetnessNode. */
export function wetnessUnder(rain: number): number {
  const dry = 1 - Math.min(1, Math.max(0, rain))
  return 1 - dry * dry * dry
}

// ---------------------------------------------------------------------------------------
// Cloud drift from the clock
// ---------------------------------------------------------------------------------------

export interface DriftLaw extends CloudLaw {
  /** Lattice cells across the world: the noise repeats over them, so the drift comes round after a whole number of worlds. */
  cells: number
}

/** The cloud noise repeats after turning over by this many units. */
const TURN_REPEAT = 250
/**
 * The dome's noise turns over as fast and repeats nowhere, so each time its turn comes round every cloud of the lowest levels
 * is another at once. Every 1,024 that is about every five days at the usual speed, where TURN_REPEAT would be every 29 hours.
 * Further still and the finest wisps, which take seven times the turn, are read too coarsely.
 * TODO(#954): the cross-fade planned for the cloud speed slider should cover this wrap too, and the drift's (DRIFT_MOST), so
 * that all of these jumps go together.
 */
export const DOME_TURN_REPEAT = 1024

/**
 * The drift is kept under this many lattice cells, and comes round after as many whole worlds as fit. Noise that repeats over
 * a world sees no difference. The dome's does not repeat, and its clouds jump when the drift comes round: about every day and
 * a half at the usual speed, where one world would be every ten minutes. Further still and a shader's numbers are too coarse
 * for the wisps: at 4096 cells they are a two thousandth of a cell apart, some six centimetres.
 */
const DRIFT_MOST = 4096

const wrapTo = (v: number, size: number) => v - Math.floor(v / size) * size

const _place = { x: 0, z: 0, turn: 0 }

function wrapDrift(place: { x: number; z: number }, cells: number, out: { x: number; z: number }): { x: number; z: number } {
  const round = !(cells > 0 && Number.isFinite(cells)) ? DRIFT_MOST : cells * Math.max(1, Math.floor(DRIFT_MOST / cells))
  const real = Number.isFinite(place.x) && Number.isFinite(place.z)
  out.x = real ? wrapTo(place.x, round) : 0
  out.z = real ? wrapTo(place.z, round) : 0
  return out
}

/** Cloud drift at room second `t`, in lattice cells from 0 to DRIFT_MOST, downwind with a slow sway. Added to the noise's place, as clouds.offset is. */
export function cloudDriftAt(law: CloudMotion & { cells: number }, t: number, out = { x: 0, z: 0 }): { x: number; z: number } {
  return wrapDrift(cloudPlaceAt(law, t, _place), law.cells, out)
}

const turnWithin = (v: number, round: number): number => Number.isFinite(v) ? wrapTo(v, round) : 0

/** How far the cloud noise has turned over at room second `t`: `time * speed * 300`, kept within the turn both baked volumes repeat on, or within `round`. */
export function cloudTurnAt(speed: number, t: number, round = TURN_REPEAT): number {
  return turnWithin(speed * TURN_RATE * t, round)
}

// ---------------------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------------------

/** Everything the answer is worked out from. Pure data, so a test or a tool can ask without a world. */
export interface WeatherFrame {
  map: WeatherMapData
  /** The map's own answers for another moment, and what the ground remembers of the rain. Null or absent while systems stand still. */
  moving?: MovingWeather | null
  fog: FogMap | null
  deck: WeatherDeck
  /** world.atmosphere: with none there is no weather. */
  air: number
  wind: WindFrame
  /** weather.fogBanks, fogCoast, fogValley and fogAllDay. */
  banks: { strength: number; coast: number; valley: number; allDay: number; mire?: boolean }
  /** The local hour at a place at room second `t`. */
  hourAt(t: number, x: number, z: number): number
  sunriseAt?(t: number, z: number): number
}

export interface WeatherAt extends WeatherColumn {
  /**
   * How wet the ground is, 0 to 1. Kept apart from `rain` because ground stays wet after rain has passed. While
   * the systems stand still none does, and this is only where steady rain leaves it (wetnessUnder).
   */
  wetness: number
  /** Metres a second. */
  windX: number; windZ: number
  /** How thick the fog lies at its floor, 0 to 1 of a full dawn bank, and the height of its top in the world, metres. */
  fog: number; fogTop: number
}

export const emptyWeather = (): WeatherAt => ({ cover: 0, solid: 0, kind: 0, base: 0, top: 0, rain: 0, wetness: 0, windX: 0, windZ: 0, fog: 0, fogTop: 0 })

const _sample: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }, _soak: WeatherSample = { ..._sample }
const _fog = { coast: 0, valley: 0, top: 0 }, _hours = { coast: 0, valley: 0 }, _wind = { x: 0, y: 0, z: 0 }

/**
 * The weather at world (x, z) at room second `t`. Wind is felt at height `y`, the sea's unless given. Cheap for
 * the moment that is shown. For another one, with systems travelling, the rain the ground there remembers is worked
 * out afresh: ask that of a place or two, not of every wheel.
 */
export function weatherAt(f: WeatherFrame, x: number, z: number, t: number, out: WeatherAt = emptyWeather(), y = f.wind.sea): WeatherAt {
  if (!(f.air > 0) || !Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(t)) {
    out.cover = out.solid = out.kind = out.rain = out.wetness = out.windX = out.windZ = out.fog = 0
    out.base = out.top = f.deck.base; out.fogTop = f.fog?.sea ?? 0
    return out
  }
  const m = f.moving
  weatherColumn(m ? m.sampleAt(x, z, t, _sample) : sampleWeatherMap(f.map, x, z, _sample), f.deck, out)
  out.wetness = wetnessUnder(!m ? out.rain
    : (m.shows(t) ? sampleWeatherMap(m.soak, x, z, _soak).coverage : m.soakAt(x, z, t)) * soakLet(m.rule, f.deck.planetCover))
  windAt(f.wind, x, y, z, t, _wind)
  out.windX = _wind.x; out.windZ = _wind.z
  out.fog = 0; out.fogTop = f.fog?.sea ?? 0
  if (f.fog && f.banks.strength > 0) {
    sampleFogMap(f.fog, x, z, _fog)
    const hour = f.hourAt(t, x, z)
    const allDay = f.banks.allDay * (f.banks.mire ? mireFogScale(hour) : 1)
    fogHourWeights(Number.isFinite(hour) ? hour : 12, allDay, _hours, f.sunriseAt?.(t, z))
    const coast = _fog.coast * f.banks.coast * _hours.coast, valley = _fog.valley * f.banks.valley * _hours.valley
    out.fog = Math.min(1, (coast + valley) * f.banks.strength * Math.min(1, f.air))
    out.fogTop = f.fog.sea + (coast + valley > 0 ? _fog.top * valley / (coast + valley) : 0)
  }
  return out
}

// ---------------------------------------------------------------------------------------
// The world's own state
// ---------------------------------------------------------------------------------------

/** What the state needs of the world. Read when asked, so it holds no copy that can go stale. */
export interface WeatherSource {
  /** Fills in the frame for now. Called once an update. */
  frame(): WeatherFrame
  law(): DriftLaw
  /**
   * What moves the clouds at room second `t` with the sliders at `law`: the room's record of them, or a law from the start of
   * time (roomClouds.ts). Asked only while they come from the clock, and `fresh` on the first time of each such while. Absent,
   * the sliders themselves.
   */
  motion?(law: DriftLaw, t: number, fresh: boolean): CloudMotion
  /** Room seconds. */
  now(): number
  /** The cloud map's own counters (weatherMap.ts). */
  readonly weatherMap: Pick<WeatherMap, 'layout' | 'revision' | 'map' | 'step' | 'move'>
  /** Work at a fog map asked for in play (fogBanks.ts). False with none waiting. */
  stepFog?(budgetMs: number): boolean
  /** Told after every update, and with null when the world is gone: how the shaders hear (weatherStateNodes.ts). */
  show?(state: WeatherState | null): void
}

export interface WeatherState {
  /** weather.shared is on in this world (params.ts sharedWeather): drift comes from the room's clock. */
  readonly shared: boolean
  /** The weather jumped. Key a history to this, and to nothing else here (the list at the top of the file). */
  readonly version: number
  /** The cloud map's bytes changed. Never a reason to drop a history. */
  readonly revision: number
  /** This frame's inputs. One object, filled in again by each update. */
  readonly frame: WeatherFrame
  /** Cloud drift now in lattice cells, and the noise's turning over: the baked clouds' and the dome's. */
  readonly drift: { readonly x: number; readonly z: number }
  readonly turn: number
  readonly domeTurn: number
  /** weatherAt for this world, at the last update's time unless given one. */
  at(x: number, z: number, t?: number, out?: WeatherAt, y?: number): WeatherAt
  /**
   * Once a frame, before anything reads it, with the room's seconds: the clock itself, not one that eases
   * after a pause, or the deck would race to catch up. True when the cloud map was replaced on this call.
   * `hold` keeps a map build in play from doing any work this frame.
   */
  update(now?: number, hold?: boolean): boolean
  dispose(): void
}

/**
 * How far an update may carry the deck and leave it the same weather to look at, in lattice cells: a few metres of
 * a cloud some hundred across. At the usual drift that is two seconds, so a hitch is no jump however long its frame
 * was, and a clock set right or a page come back is one.
 */
export const JUMP_CELLS = 0.05

let active: WeatherState | null = null
/** The weather of the world in play, for whoever has no path to its Environment. Null in the lobby and in a fixture. */
export function activeWeather(): WeatherState | null { return active }

export function createWeatherState(source: WeatherSource): WeatherState {
  let version = 1, frame = source.frame(), turn = 0, domeTurn = 0, clock = source.now()
  const drift = { x: 0, z: 0 }
  const seen = { layout: source.weatherMap.layout, fog: frame.fog, air: frame.air > 0, clock: NaN, law: { ...source.law() }, on: sharedWeather(), motion: null as CloudMotion | null }
  const update = (now = source.now(), hold = false): boolean => {
    const budget = frameBudget(now - clock)
    clock = now
    source.weatherMap.move(now, hold, budget)
    // One map at a time, the fog's first: the cloud's takes its share of the fog as it is built.
    const placed = !hold && !source.stepFog?.(budget) && source.weatherMap.step(budget)
    frame = source.frame()
    const law = source.law(), map = source.weatherMap, on = sharedWeather()
    let jumped = map.layout !== seen.layout || seen.fog !== null && frame.fog !== seen.fog
    if (seen.air !== frame.air > 0) jumped = true
    const was = seen.law
    if (on !== seen.on || law.cells !== was.cells) jumped = true
    if (on && law.seed !== was.seed) jumped = true
    const motion = on ? source.motion?.(law, clock, !seen.motion) ?? law : law
    // A change carried on from where the clouds are is none to look at. Without a record every cloud is elsewhere at once.
    if (on && seen.motion && seen.motion !== motion) {
      const from = cloudPlaceAt(seen.motion, clock), to = cloudPlaceAt(motion, clock)
      if (!(Math.hypot(from.x - to.x, from.z - to.z) <= JUMP_CELLS && Math.abs(from.turn - to.turn) <= JUMP_CELLS)) jumped = true
    }
    if (on && driftSpeed(motion) * Math.abs(clock - seen.clock) > JUMP_CELLS) jumped = true
    // The sliders' own object is filled in again each frame, so what it said is kept as a copy.
    seen.motion = !on ? null : motion === law ? { ...law } : motion
    seen.layout = map.layout; seen.fog = frame.fog; seen.air = frame.air > 0; seen.clock = clock
    was.seed = law.seed; was.speed = law.speed; was.storminess = law.storminess; was.heading = law.heading; was.cells = law.cells
    seen.on = on
    if (jumped) version++
    const { turn: turned } = cloudPlaceAt(motion, clock, _place)
    turn = turnWithin(turned, TURN_REPEAT)
    domeTurn = turnWithin(turned, DOME_TURN_REPEAT)
    wrapDrift(_place, law.cells, drift)
    source.show?.(state)
    return placed
  }
  const state: WeatherState = {
    get shared() { return sharedWeather() },
    get version() { return version },
    get revision() { return source.weatherMap.revision },
    get frame() { return frame },
    drift,
    get turn() { return turn },
    get domeTurn() { return domeTurn },
    at: (x, z, t = clock, out, y) => weatherAt(frame, x, z, t, out, y),
    update,
    dispose() { if (active === state) { active = null; source.show?.(null) } },
  }
  update()
  // The world has just been made: the clock's first real frame is no jump from here.
  seen.clock = NaN
  active = state
  return state
}
