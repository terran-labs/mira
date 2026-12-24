/**
 * One weather (#954): what stands over a place at a time, for everything that draws it or answers to it.
 *
 * The painted deck, the cloud march, the light map, the fog and the wet ground each used to work the
 * weather out their own way. `weatherAt(x, z, t)` is the one answer: cover, kind, base and top, rain, the
 * wet ground under it, wind and fog. It is a pure function of the world's seed, its settings, its terrain
 * and the room's clock, so every player in a room is told the same.
 *
 *  - The maps are weatherMap.ts (cloud) and fogMap.ts (fog). This reads them and builds nothing.
 *  - `weatherColumn` is the one formula from a texel of the cloud map to a column of cloud. It is written
 *    once over plain arithmetic, and runs on numbers (weatherAt) and on shader nodes (weatherColumnNode),
 *    so the picture and the answer cannot drift apart.
 *  - Cloud drift and its slow turning over are closed forms of the clock, never sums of frame times.
 *
 * What moves which counter (consumers key to these, see WeatherState):
 *
 *   version    the weather is another weather, all at once: another world or seed; `weather.synoptic`,
 *              `weather.orographic`, `weather.windTerrain`, or the wind's direction with that last one on;
 *              a terrain built again; and with `weather.shared` on, cloud speed, storminess, wind direction
 *              or cloud scale, which move the drift, and that setting itself. Drop or cross-fade a history
 *              on this and nothing else.
 *   revision   the maps' bytes changed: any of the map changes above, fog feeding cloud, the same map at
 *              another size. Upload or work out again what was made from them. NEVER clear a history on it.
 *   neither    the clock, drift, turnover, the hour, and the sliders a frame reads live (cover, base,
 *              thickness, fog strength): those are in `frame`, and the picture follows them as it always did.
 *
 * To put a cloud noise on the room's clock, wrap the product it already has:
 *
 *   import { sharedTurn } from '../../world/weather/weatherState'
 *   const evolve: N = sharedTurn(time.mul(speed).mul(300))          // cloudStrata.ts, AlienSkyMesh.ts (both places)
 *   u.slice.add(sharedTurn((time as N).mul(uSpeedRate), 0.004))     // cloudShadow.ts, whose rate holds the 0.004
 *
 * With `weather.shared` off that is the product passed in, untouched.
 *
 * Not for anything a server must agree on to the bit: browsers may differ in the last place of a sine.
 */
import { Vector4 } from 'three/webgpu'
import { clamp, float, max, min, mix, renderGroup, smoothstep, uniform } from 'three/tsl'
import { sunSpatialScale, worldSeed } from '../../../shared/params'
import { BASE_DIP, BASE_LIFT, OROGRAPHIC_DIP, TOWER_RISE } from '../../fx/post/cloudColumns'
import { COVER_MOST, KIND_TOP, LIFT_COVER, MOIST_TOP, deckThickness, strataFor } from '../../fx/post/cloudLook'
import { postCloudBase, postCloudBaseSpread, postCloudBillow, postCloudDepth, postCloudWeather } from '../../fx/post/params'
import { currentHour } from '../sky/dayCycle'
import { solarCoordinates } from '../sky/skyMath'
import { sunTilt } from '../sky/skyParams'
import type { Terrain } from '../Terrain'
import { CLOUD_STORM_SPEEDUP } from './clouds'
import { type FogMap, fogAllDay, fogBanks, fogCoast, fogHourWeights, fogValley, sampleFogMap } from './fogMap'
import { atmosphereValue, weatherShared } from './params'
import { type WeatherMap, type WeatherMapData, type WeatherSample, sampleWeatherMap } from './weatherMap'
import { type WindFrame, currentWindFrame, prevailingWindBaseHeading, weatherTime, windAt } from './wind'

type N = any // TSL node

// ---------------------------------------------------------------------------------------
// One formula, for numbers and for shader nodes
// ---------------------------------------------------------------------------------------

/** The arithmetic the formula is written in. `T` is a number or a shader node. */
interface Arithmetic<T> {
  of(v: number): T
  add(a: T, b: T): T
  sub(a: T, b: T): T
  mul(a: T, b: T): T
  min(a: T, b: T): T
  clamp(v: T, lo: T, hi: T): T
  mix(a: T, b: T, k: T): T
  smooth(lo: number, hi: number, v: T): T
  body(cover: T): T
}

/** How solid a cloud is where the cover is `cover`, 0 to COVER_MOST: the same curve for numbers and for nodes. */
export interface CloudBody { number(cover: number): number; node(cover: N): N }
/**
 * The march's own answer to that, for a deck that integrates the column without marching it (#954). Slice
 * D sets it from cloudRelief.ts as that module loads, before any graph is built. Until then a cloud is as
 * solid as its cover.
 */
let body: CloudBody = { number: cover => cover, node: cover => cover }
export function setCloudBody(next: CloudBody): void { body = next }

const NUMBERS: Arithmetic<number> = {
  of: v => v,
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  min: Math.min,
  clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
  mix: (a, b, k) => a + (b - a) * k,
  smooth: (lo, hi, v) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t) },
  body: cover => body.number(cover),
}

const NODES: Arithmetic<N> = {
  of: v => float(v),
  add: (a, b) => a.add(b),
  sub: (a, b) => a.sub(b),
  mul: (a, b) => a.mul(b),
  min: (a, b) => min(a, b),
  clamp: (v, lo, hi) => clamp(v, lo, hi),
  mix: (a, b, k) => mix(a, b, k),
  smooth: (lo, hi, v) => smoothstep(float(lo), float(hi), v),
  body: cover => body.node(cover),
}

/** What the deck is, the same everywhere on a world at one moment. */
export interface WeatherDeck<T = number> {
  /** The low deck's cover (the planet's times its cumulus share) and the planet's own, 0 to 1. */
  cover: T; planetCover: T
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

/**
 * The one formula. Cover is cloudLook.localCover, base and top are cloudColumns.columnSpan (a test holds
 * them equal); rain is heavy, heaped, moist cloud under a sky that has cloud.
 */
function column<T>(m: Arithmetic<T>, coverage: T, kindHere: T, moisture: T, lift: T, d: WeatherDeck<T>): WeatherColumn<T> {
  const zero = m.of(0), one = m.of(1)
  const times = (a: T, k: number) => m.mul(a, m.of(k)), plus = (a: T, k: number) => m.add(a, m.of(k))
  const shaped = m.add(
    m.mul(d.cover, m.add(one, m.mul(plus(times(coverage, 1.8), 0.1 - 1), d.amount))),
    m.mul(m.mul(times(lift, LIFT_COVER), d.amount), m.min(one, d.planetCover)),
  )
  const kind = m.mix(d.usualKind, kindHere, d.amount)
  const k2 = times(kind, 2), heaped = m.clamp(k2, zero, one), tower = m.clamp(plus(k2, -1), zero, one)
  const sheet = m.sub(one, heaped), cumulus = m.sub(heaped, tower)
  const top0 = m.min(one, m.add(m.add(plus(times(heaped, KIND_TOP.cumulus - KIND_TOP.sheet), KIND_TOP.sheet),
    times(tower, KIND_TOP.tower - KIND_TOP.cumulus)), m.mul(times(moisture, MOIST_TOP), d.amount)))
  const shift = m.mul(d.spread, m.clamp(
    m.sub(
      m.sub(times(m.mul(cumulus, m.sub(one, moisture)), BASE_LIFT), times(m.mul(sheet, plus(times(moisture, 0.6), 0.4)), BASE_DIP)),
      times(m.mul(m.mul(lift, d.amount), plus(times(moisture, 0.65), 0.35)), OROGRAPHIC_DIP),
    ), m.of(-BASE_DIP), m.of(BASE_LIFT)))
  const rise = m.mul(times(tower, TOWER_RISE), d.spread)
  const cover = m.clamp(shaped, zero, m.of(COVER_MOST))
  return {
    cover,
    solid: m.body(cover),
    kind,
    base: m.add(d.base, m.mul(shift, d.thickness)),
    top: m.add(d.base, m.mul(m.add(m.add(top0, shift), rise), d.thickness)),
    rain: m.mul(m.mul(m.smooth(RAIN_COVER[0], RAIN_COVER[1], coverage), m.smooth(RAIN_KIND[0], RAIN_KIND[1], kindHere)),
      m.mul(plus(times(moisture, 1 - RAIN_DRY), RAIN_DRY), m.smooth(RAIN_PLANET[0], RAIN_PLANET[1], d.planetCover))),
  }
}

/** The column over a place, from the map's channels there. */
export function weatherColumn(s: WeatherSample, deck: WeatherDeck): WeatherColumn {
  return column(NUMBERS, s.coverage, s.kind, s.moisture, s.lift, deck)
}

const deckA = uniform(new Vector4()).setGroup(renderGroup) as N, deckB = uniform(new Vector4()).setGroup(renderGroup) as N
/** The cloud noise's drift in lattice cells (x, y) and how far it has turned over (z), from the room's clock; w is 1 with weather.shared on. */
export const weatherMotion = uniform(new Vector4()).setGroup(renderGroup) as N
/**
 * How far cloud noise has turned over: the room clock's, times `scale`, with weather.shared on, and with it
 * off `today`, the product of page time the caller has always used, untouched (mixed in by exactly 0). A
 * plain expression, not a branch: a node read in several shader functions must declare nothing in one of
 * them. See the recipe at the top.
 */
export function sharedTurn(today: N, scale = 1): N {
  return mix(today, weatherMotion.z.mul(scale), weatherMotion.w)
}
const DECK_NODES: WeatherDeck<N> = {
  cover: deckA.x, planetCover: deckA.y, amount: deckA.z, usualKind: deckA.w,
  spread: deckB.x, base: deckB.y, thickness: deckB.z,
}

/**
 * The same column in a shader, from a texel of the weather map the caller has read: no texture of its own.
 * A place the map calls clear has cover 0 whatever its base and top say.
 */
export function weatherColumnNode(texel: N): WeatherColumn<N> {
  return column<N>(NODES, texel.r, texel.g, texel.b, texel.a, DECK_NODES)
}

/** How wet ground is that has stood under `rain`, 0 to 1: a little rain wets it, more makes it no wetter. Shader twin below. */
export function wetnessUnder(rain: number): number {
  const dry = 1 - Math.min(1, Math.max(0, rain))
  return 1 - dry * dry * dry
}
export function wetnessNode(rain: N): N {
  const dry = max(float(1).sub(rain), 0).toVar()
  return float(1).sub(dry.mul(dry).mul(dry))
}

// ---------------------------------------------------------------------------------------
// Cloud drift from the clock
// ---------------------------------------------------------------------------------------

export interface DriftLaw {
  /** weather.cloudSpeed and weather.storminess. */
  speed: number; storminess: number
  /** The seed's steady wind heading, radians, 0 toward +x. */
  heading: number
  seed: number
  /** Lattice cells across the world: the noise repeats over them, so the drift is kept within them. */
  cells: number
}

/** The sway across the wind: periods in seconds, and the most it turns the drift, as a slope. */
const SWAY = [{ period: 540, slope: 0.2 }, { period: 1270, slope: 0.15 }] as const
/** The cloud noise turns over at this many units a second per unit of cloud speed, and repeats after this many. */
const TURN_RATE = 300, TURN_REPEAT = 250

const wrapTo = (v: number, size: number) => v - Math.floor(v / size) * size

/** Cloud drift at room second `t`, in lattice cells within the world, downwind of `heading` with a slow sway. Added to the noise's place, as clouds.offset is. */
export function cloudDriftAt(law: DriftLaw, t: number, out = { x: 0, z: 0 }): { x: number; z: number } {
  const cells = law.cells > 0 && Number.isFinite(law.cells) ? law.cells : 1
  const rate = Math.SQRT2 * 1000 * law.speed * (1 + CLOUD_STORM_SPEEDUP * Math.max(0, law.storminess))
  if (!Number.isFinite(rate) || !Number.isFinite(t) || !Number.isFinite(law.heading)) { out.x = 0; out.z = 0; return out }
  let sway = 0
  for (let i = 0; i < SWAY.length; i++) {
    const w = 2 * Math.PI / SWAY[i].period
    sway += rate * SWAY[i].slope / w * Math.sin(wrapTo(t, SWAY[i].period) * w + (law.seed % 997) * (1.7 + i))
  }
  const cos = Math.cos(law.heading), sin = Math.sin(law.heading), along = rate * t
  // The lookup moves against the wind, so the pattern is carried down it.
  out.x = wrapTo(-(cos * along - sin * sway), cells)
  out.z = wrapTo(-(sin * along + cos * sway), cells)
  return out
}

/** How far the cloud noise has turned over at room second `t`: `time * speed * 300`, kept within the turn both baked volumes repeat on. */
export function cloudTurnAt(speed: number, t: number): number {
  const v = speed * TURN_RATE * t
  return Number.isFinite(v) ? wrapTo(v, TURN_REPEAT) : 0
}

// ---------------------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------------------

/** Everything the answer is worked out from. Pure data, so a test or a tool can ask without a world. */
export interface WeatherFrame {
  map: WeatherMapData
  fog: FogMap | null
  deck: WeatherDeck
  /** world.atmosphere: with none there is no weather. */
  air: number
  wind: WindFrame
  /** weather.fogBanks, fogCoast, fogValley and fogAllDay. */
  banks: { strength: number; coast: number; valley: number; allDay: number }
  /** The local hour at a place at room second `t`. */
  hourAt(t: number, x: number, z: number): number
}

export interface WeatherAt extends WeatherColumn {
  /**
   * How wet the ground is, 0 to 1. Not `rain`: ground stays wet after rain has passed. While the systems
   * stand still nothing passes, so for now it is where steady rain leaves it.
   */
  wetness: number
  /** Metres a second. */
  windX: number; windZ: number
  /** How thick the fog lies at its floor, 0 to 1 of a full dawn bank, and the height of its top in the world, metres. */
  fog: number; fogTop: number
}

export const emptyWeather = (): WeatherAt => ({ cover: 0, solid: 0, kind: 0, base: 0, top: 0, rain: 0, wetness: 0, windX: 0, windZ: 0, fog: 0, fogTop: 0 })

const _sample: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
const _fog = { coast: 0, valley: 0, top: 0 }, _hours = { coast: 0, valley: 0 }, _wind = { x: 0, y: 0, z: 0 }

/** The weather at world (x, z) at room second `t`. Wind is felt at height `y`, the sea's unless given. */
export function weatherAt(f: WeatherFrame, x: number, z: number, t: number, out: WeatherAt = emptyWeather(), y = f.wind.sea): WeatherAt {
  if (!(f.air > 0) || !Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(t)) {
    out.cover = out.solid = out.kind = out.rain = out.wetness = out.windX = out.windZ = out.fog = 0
    out.base = out.top = f.deck.base; out.fogTop = f.fog?.sea ?? 0
    return out
  }
  Object.assign(out, weatherColumn(sampleWeatherMap(f.map, x, z, _sample), f.deck))
  out.wetness = wetnessUnder(out.rain)
  windAt(f.wind, x, y, z, t, _wind)
  out.windX = _wind.x; out.windZ = _wind.z
  out.fog = 0; out.fogTop = f.fog?.sea ?? 0
  if (f.fog && f.banks.strength > 0) {
    sampleFogMap(f.fog, x, z, _fog)
    const hour = f.hourAt(t, x, z)
    fogHourWeights(Number.isFinite(hour) ? hour : 12, f.banks.allDay, _hours)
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
  /** Room seconds. */
  now(): number
  /** The cloud map's own counters (weatherMap.ts). */
  readonly weatherMap: Pick<WeatherMap, 'layout' | 'revision' | 'map' | 'step'>
}

export interface WeatherState {
  /** weather.shared is on: drift comes from the room's clock. */
  readonly shared: boolean
  /** The weather jumped. Key a history to this, and to nothing else here (the list at the top of the file). */
  readonly version: number
  /** The maps' bytes changed. Never a reason to drop a history. */
  readonly revision: number
  /** This frame's inputs. One object, filled in again by each update. */
  readonly frame: WeatherFrame
  /** Cloud drift now in lattice cells, and the noise's turning over. */
  readonly drift: { readonly x: number; readonly z: number }
  readonly turn: number
  /** weatherAt for this world, at the last update's time unless given one. */
  at(x: number, z: number, t?: number, out?: WeatherAt, y?: number): WeatherAt
  /**
   * Once a frame, before anything reads it, with the room seconds the sky is drawn for. True when the cloud
   * map was replaced on this call. `hold` keeps a map build in play from doing any work this frame.
   */
  update(now?: number, hold?: boolean): boolean
  dispose(): void
}

/** A slice of a map build a frame may spend, milliseconds, and how much longer than usual a frame runs before it may spend none. */
export const BUILD_BUDGET_MS = 1, BUILD_BUSY = 1.25

/**
 * What a map build may spend on each frame, given how long the frame before it took (ms): nothing after one
 * that ran long, so a build waits out a busy stretch. "Long" is against this device's own recent frames, so
 * a phone that is always slow still gets its map.
 */
export function buildPace(): (tookMs: number) => number {
  let usual = NaN
  return tookMs => {
    if (!Number.isFinite(tookMs) || tookMs < 0) return BUILD_BUDGET_MS
    const took = Math.min(100, tookMs)
    if (!Number.isFinite(usual)) usual = took
    const busy = took > usual * BUILD_BUSY + 1
    usual += (took - usual) * 0.1
    return busy ? 0 : BUILD_BUDGET_MS
  }
}

let active: WeatherState | null = null
/** The weather of the world in play, for whoever has no path to its Environment. Null in the lobby and in a fixture. */
export function activeWeather(): WeatherState | null { return active }

export function createWeatherState(source: WeatherSource): WeatherState {
  let version = 1, frame = source.frame(), turn = 0, clock = source.now()
  const drift = { x: 0, z: 0 }
  const seen = { layout: source.weatherMap.layout, law: { ...source.law() }, on: weatherShared.value > 0 }
  const pace = buildPace()
  let calledAt = NaN
  const update = (now = source.now(), hold = false): boolean => {
    clock = now
    const at = performance.now(), budget = pace(at - calledAt)
    calledAt = at
    const placed = !hold && budget > 0 && source.weatherMap.step(budget)
    frame = source.frame()
    const law = source.law(), map = source.weatherMap, on = weatherShared.value > 0
    let jumped = map.layout !== seen.layout
    seen.layout = map.layout
    const was = seen.law
    if (on !== seen.on || on && (law.seed !== was.seed || law.speed !== was.speed || law.storminess !== was.storminess || law.heading !== was.heading || law.cells !== was.cells)) jumped = true
    was.seed = law.seed; was.speed = law.speed; was.storminess = law.storminess; was.heading = law.heading; was.cells = law.cells
    seen.on = on
    if (jumped) version++
    cloudDriftAt(law, clock, drift)
    turn = cloudTurnAt(law.speed, clock)
    const d = frame.deck
    ;(deckA.value as Vector4).set(d.cover, d.planetCover, d.amount, d.usualKind)
    ;(deckB.value as Vector4).set(d.spread, d.base, d.thickness, 0)
    ;(weatherMotion.value as Vector4).set(drift.x, drift.z, turn, on ? 1 : 0)
    return placed
  }
  update()
  const state: WeatherState = {
    get shared() { return weatherShared.value > 0 },
    get version() { return version },
    get revision() { return source.weatherMap.revision },
    get frame() { return frame },
    drift,
    get turn() { return turn },
    at: (x, z, t = clock, out, y) => weatherAt(frame, x, z, t, out, y),
    update,
    dispose() { if (active === state) { active = null; (weatherMotion.value as Vector4).set(0, 0, 0, 0) } },
  }
  active = state
  return state
}

/** What Environment hands over: the sky's live cloud settings (Environment.ts CloudInputs), the land and the two maps. */
export interface WeatherWorld {
  terrain: Partial<Terrain>
  clouds: { readonly coverage: number; readonly scale: number; readonly elevation: number; readonly speed: number; readonly atmosphere: number; readonly worldSize: number; readonly look?: number }
  weatherMap: WeatherMap
  fog: { readonly map: FogMap | null }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const HOURS_PER_RADIAN = 12 / Math.PI

/** The state of the world in play: the deck as cloudStrata.ts lays it out, the wind, the banks and the hour. */
export function createWorldWeather({ terrain, clouds, weatherMap, fog }: WeatherWorld): WeatherState {
  const wind = {} as WindFrame, place = { longitude: 0, latitude: 0 }
  const deck: WeatherDeck = { cover: 0, planetCover: 0, amount: 1, usualKind: 0.5, spread: 0, base: 0, thickness: 0 }
  const banks = { strength: 0, coast: 0, valley: 0, allDay: 0 }
  const law: DriftLaw = { speed: 0, storminess: 0, heading: 0, seed: 0, cells: 1 }
  const frame: WeatherFrame = {
    map: weatherMap.map, fog: null, deck, air: 0, wind, banks,
    // A place's own hour (#651): the planet's, moved by how far round it the place stands.
    hourAt(t, x, z) {
      solarCoordinates(x, z, clouds.worldSize, sunSpatialScale.value, sunTilt.value, place)
      return currentHour(t) + place.longitude * HOURS_PER_RADIAN
    },
  }
  return createWeatherState({
    weatherMap,
    now: weatherTime,
    frame() {
      const strata = strataFor(clouds.look ?? 2, clouds.atmosphere)
      frame.map = weatherMap.map; frame.fog = fog.map; frame.air = Math.max(0, atmosphereValue())
      deck.cover = Math.min(1, clouds.coverage * strata.cumulus); deck.planetCover = clouds.coverage
      deck.amount = clamp01(postCloudWeather.value); deck.spread = clamp01(postCloudBaseSpread.value)
      deck.usualKind = clamp01(0.1 + 0.42 * Math.min(1, strata.billow) + 0.4 * strata.anvil)
      deck.base = postCloudBase.value * (0.5 + clouds.elevation)
      deck.thickness = deckThickness(postCloudDepth.value, strata, postCloudBillow.value)
      banks.strength = fogBanks.value; banks.coast = fogCoast.value; banks.valley = fogValley.value; banks.allDay = fogAllDay.value
      currentWindFrame(terrain, wind)
      return frame
    },
    law() {
      law.speed = clouds.speed; law.storminess = wind.storminess; law.heading = prevailingWindBaseHeading(); law.seed = worldSeed.value | 0
      law.cells = Math.max(1, Math.round(clouds.worldSize * clouds.scale * (1 / 0.024)))
      return law
    },
  })
}
