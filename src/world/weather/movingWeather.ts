/**
 * Weather systems that travel (#954, `weather.systemSpeed`): lows, highs, fronts and storm cells carried
 * downwind over a land that stays where it is. A cap cloud, a windward bank, a rain shadow and a plume belong
 * to the land and do not move; the systems pass over them.
 *
 * Where the systems are is a closed form of the room's clock: so many metres along the wind since the epoch,
 * wrapped on the tile. Nothing is simulated, so a player who joins late works out what everyone else sees.
 *
 * THE SKY is the systems that far on over the land (weatherMix.ts): drawn by a pass on the graphics card
 * (weatherPass.ts), and worked out by `sampleAt` for one place on the CPU. It follows the clock itself, every frame.
 *
 * THE MIST that cloud raises off the fog, and the ground's memory of rain, are still worked out here, for they
 * change slowly and the fog map is made on the CPU. Each is laid out at every KEY_METRES of the way (a key) and
 * shown as a mix of the key behind and the key ahead every SHOW_METRES. The next key is made a few rows at a time
 * over most of the way to it, so a frame's share is small and even. A device too slow for that shows mist a little
 * behind its cloud, and nothing else.
 *
 * THE SKY COMES FIRST. Switched on in play, the weather is handed over once its sky can be drawn, and the mist is
 * worked at after that, a slice a frame, with the mist that was there left standing until then (`mist` undefined).
 *
 * Ground remembers rain, for whoever asks (weatherMap.ts soak). `soak` is the map's rain as the ground holds it: it follows rain up over
 * `weather.wetting` seconds and down over `weather.drying`. It is worked out from the rain over a fixed stretch
 * of past keys, each a closed form too, so it is the same for a late joiner. weatherState.ts makes wetness of it.
 *
 * No renderer imports: weatherMap.ts owns the textures.
 */
import { SLICE_ROWS, type Tally, workFor } from './steps'
import type { WeatherFeeder, WeatherLayers } from './weatherMap'
import { type Carry, type ColumnTable, type WeatherFields, carriedTo, columnSteps, landLift, mixCell } from './weatherMix'
import type { WeatherMapData, WeatherSample } from './weatherSample'
import { type RainRule, mapRain } from './weatherState'

export type { ColumnTable } from './weatherMix'

/** Metres the systems travel between two layouts of the mist: about two cells of the fog map. */
export const KEY_METRES = 48
/**
 * Metres the systems travel between two showings of the mist and the soak. By the way and not by the clock, so a step
 * is as small at 8 m/s as at 1. Eight metres could be seen as steps in the thick dawn fog of an ice world.
 */
export const SHOW_METRES = 2
/** Cells a side of the ground's memory of rain, and the keys from one layout of it to the next. */
export const SOAK_CELLS = 64, SOAK_KEYS = 2
/** Drying times of rain looked back over, and the most layouts that may take. */
const LOOK_BACK = 3, SOAK_MOST = 96
/** Slices a key is made in, at least as many as it takes, and the share of the way by which it is due. */
const KEY_SLICES = 460, KEY_DUE = 0.8
/** Cells of the soak worked between two chances to stop. */
const SOAK_SLICE = 128
/** A clock this far ahead of the last frame's, or behind it, is another moment and not a slow frame (s). */
const LOST = 5, BACK = 1

/** How the systems travel over one world. */
export interface WeatherTrack {
  /** Metres a second, over 0, and the way they go: radians, 0 toward +x. */
  speed: number; heading: number
  /** Seconds in which the ground wets and dries. */
  wetting: number; drying: number
  /** What the rain answers to where that is the cover over the place (weather.capCloud). Null, and the planet's say is put in by whoever reads the soak. */
  rule: RainRule | null
  /** How much of a cap the systems carry with them (weather.stormCloud), 0 to 1. */
  storm: number
}

/** What of the work to do before the weather is handed over, and what not at all. */
export interface LayoutOrder {
  /** Only what the sky is drawn from. advance() works at the rest. */
  skyFirst: boolean
  /** The ground's memory of rain as well: most of the work, so only for a reader. Without it `shows` is never true. */
  remember: boolean
}

interface Key { data: Uint8Array; mist: Float32Array | null }
/** What has to be there before the mist goes on from one key to the next. */
interface Leg { ahead: Key; soak: Uint8Array | null }
/** The keys behind and ahead of the clock, and the soak on either side of it, null where nobody asked. */
interface Laid { leg: number; behind: Key; ahead: Key; soakFrom: number; soakA: Uint8Array | null; soakB: Uint8Array | null }

export interface MovingWeather {
  readonly layers: WeatherLayers
  /** What the sky is made of, the fog's share in it, and how far on the systems are: all the pass needs. */
  readonly fields: WeatherFields
  readonly carry: Carry
  /** The soak that is shown is the answer for room second `t`. Not while it is late, or this device's ground would be another's. */
  shows(t: number): boolean
  /** The mist over the fog's cells, null with none, undefined while it is still being laid out, and how often it has changed. */
  readonly mist: Float32Array | null | undefined
  readonly mistRevision: number
  /**
   * The columns of cloud this weather can hold, wherever its systems have got to: one table, twice, for a reader
   * that takes a pair and reads it again when `leg` changes. It never does: the bound is good until another
   * object stands here, but for the little a mix of two columns can pass them both (cloudColumns.ts EXTREME_MARGIN).
   */
  readonly columns: readonly [ColumnTable, ColumnTable]
  readonly leg: number
  /** The ground's memory of rain, 0 to 255 in the first of four bytes. Shares the mist's revision. */
  readonly soak: WeatherMapData
  /** The rule its rain was worked out under, which is not today's for the while a new one takes to lay out (weatherState.ts soakLet). */
  readonly rule: RainRule | null
  /** The mist and the soak here are of another time altogether, and have to be laid out again. */
  readonly lost: boolean
  /**
   * Go on to room second `now`. The carry follows at once. Of the rest a call does one thing: it writes the sky of
   * the key just reached into `out`, or renews the mist and the soak, or works at the key ahead for at most
   * `budgetMs` (0 not at all). `jumped` when the clock is somewhere else altogether.
   */
  advance(now: number, budgetMs: number, out: Uint8Array): 'still' | 'copied' | 'jumped'
  /** The work done at keys so far. */
  readonly tally: Readonly<Tally>
  /** Write the whole sky of the key behind into `out`: some KEY_METRES old at most, for a reader that has only the bytes. */
  copy(out: Uint8Array): void
  /** The map at a place at any room second. */
  sampleAt(x: number, z: number, t: number, out: WeatherSample): WeatherSample
  /** The ground's memory of rain at a place at any room second, 0 to 1. Dear where it is not laid out: some hundred cells' weather. */
  soakAt(x: number, z: number, t: number): number
}

/** The fields with the fog's share in them, in bytes of their own. */
function* fedSteps(own: WeatherFields, size: number, feeder: WeatherFeeder): Generator<void, WeatherFields> {
  const n = own.cells, cell = size / n, half = size * 0.5, landB = own.landB.slice()
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) landB[(z * n + x) * 4 + 3] = Math.round(255 * feeder.feed(-half + (x + 0.5) * cell, -half + (z + 0.5) * cell))
    if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
  }
  return { ...own, landB }
}

/**
 * Lay moving weather out for the moment `clock` gives, a slice at a time: what the sky is made of, two keys of mist, and the
 * rain the ground remembers. `track` may change its two times of wetting and drying: whoever keeps the rain lays it out again.
 */
export function* movingSteps(
  layers: WeatherLayers, own: WeatherFields, track: WeatherTrack, feeder: WeatherFeeder | null, clock: () => number,
  order: LayoutOrder = { skyFirst: false, remember: true },
): Generator<void, MovingWeather> {
  const n = layers.cells, size = layers.size
  const span = KEY_METRES / track.speed, soakSpan = span * SOAK_KEYS
  /** How far back the ground remembers, in layouts, and how much of the way it goes from one to the next. */
  const memory = () => ({
    back: Math.min(SOAK_MOST, Math.max(2, Math.ceil(LOOK_BACK * track.drying / soakSpan))),
    wets: 1 - Math.exp(-soakSpan / track.wetting), dries: 1 - Math.exp(-soakSpan / track.drying),
  })
  const kept = order.remember ? memory() : null
  const fields: WeatherFields = { ...(feeder ? yield* fedSteps(own, size, feeder) : own), storm: track.storm }, columns = yield* columnSteps(fields)
  const carry = { x: 0, z: 0 }, there = { x: 0, z: 0 }, one = new Uint8Array(4)
  const carryTo = (metres: number, out: Carry) => carriedTo(metres, track.heading, size, n, out)

  /** The lift of the key being made, while the mist is made with the land's alone. */
  const lifts = feeder && track.storm > 0 ? new Uint8Array(n * n) : null
  /** The mist of one key, and the sky it was made of, into the arrays of a `spare` one nobody reads any more. */
  function* keySteps(key: number, spare?: Key): Generator<void, Key> {
    const data = spare?.data ?? new Uint8Array(n * n * 4), at = carryTo(key * KEY_METRES, { x: 0, z: 0 })
    for (let z = 0, o = 0; z < n; z++) {
      for (let x = 0; x < n; x++, o += 4) {
        mixCell(fields, x, z, at, data, o, false)
        // Cloud against a flank drags mist up it. A storm over flat land has no flank, and would lie in fog wherever it went.
        if (lifts) { lifts[o >> 2] = data[o + 3]; data[o + 3] = landLift(fields, o) }
      }
      if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
    }
    // The mist reads the weather before the fog has its share in it, and puts that in after.
    const mist = feeder ? yield* feeder.map({ data, cells: n, size }) : null
    if (lifts) for (let c = 0; c < lifts.length; c++) data[c * 4 + 3] = lifts[c]
    return { data, mist }
  }

  // The ground's memory of rain.
  const stride = n / SOAK_CELLS, rains = new Map<number, Uint8Array>()
  const rainAt = (i: number, at: number): number => {
    const ix = i % SOAK_CELLS, iz = (i - ix) / SOAK_CELLS
    mixCell(fields, Math.floor((ix + 0.5) * stride), Math.floor((iz + 0.5) * stride), carryTo(at * SOAK_KEYS * KEY_METRES, there), one, 0)
    return Math.round(255 * mapRain(one[0] / 255, one[1] / 255, one[2] / 255, one[3] / 255, track.rule))
  }
  /** From the steady state of the oldest rain looked back on, through every one since. */
  const remember = (rain: (at: number) => number, at: number, { back, wets, dries }: ReturnType<typeof memory>): number => {
    let held = rain(at - back)
    for (let k = at - back + 1; k <= at; k++) { const r = rain(k); held += (r - held) * (r > held ? wets : dries) }
    return Math.round(held)
  }
  function* soakSteps(at: number, law: ReturnType<typeof memory>): Generator<void, Uint8Array> {
    const { back } = law
    for (let k = at - back; k <= at; k++) {
      if (rains.has(k)) continue
      const rain = new Uint8Array(SOAK_CELLS * SOAK_CELLS)
      for (let i = 0; i < rain.length; i++) { rain[i] = rainAt(i, k); if (i % SOAK_SLICE === SOAK_SLICE - 1) yield }
      rains.set(k, rain)
    }
    for (const k of rains.keys()) if (k < at - back) rains.delete(k)
    const soak = new Uint8Array(SOAK_CELLS * SOAK_CELLS), past: Uint8Array[] = []
    for (let k = at - back; k <= at; k++) past.push(rains.get(k)!)
    for (let i = 0; i < soak.length; i++) { soak[i] = remember(k => past[k - at + back][i], at, law); if (i % SOAK_SLICE === SOAK_SLICE - 1) yield }
    return soak
  }
  function* legSteps(leg: number, spare?: Key): Generator<void, Leg> {
    const ahead = yield* keySteps(leg + 1, spare)
    return { ahead, soak: kept && leg % SOAK_KEYS === 0 ? yield* soakSteps(leg / SOAK_KEYS + 1, kept) : null }
  }

  const showSpan = SHOW_METRES / track.speed
  const timeOf = (t: number) => Math.floor(t / showSpan) * showSpan
  const legAt = (t: number) => Math.floor(t / span)
  /**
   * Everything but the sky. The rain looked back on is the long part and hardly minds a second or two: it goes first,
   * and the keys are laid out for the moment it is done.
   */
  function* restSteps(): Generator<void, Laid> {
    let soakFrom = NaN, soakA: Uint8Array | null = null, soakB: Uint8Array | null = null
    if (kept) for (let from = Math.floor(legAt(clock()) / SOAK_KEYS); from !== soakFrom; from = Math.floor(legAt(clock()) / SOAK_KEYS)) {
      soakFrom = from
      soakA = yield* soakSteps(from, kept); soakB = yield* soakSteps(from + 1, kept)
    }
    const leg = legAt(clock())
    return { leg, behind: yield* keySteps(leg), ahead: yield* keySteps(leg + 1), soakFrom, soakA, soakB }
  }
  /** The sky a few metres from now in bytes, for copy() until there is a key. */
  function* skySteps(): Generator<void, Uint8Array> {
    const data = new Uint8Array(n * n * 4), at = carryTo(clock() * track.speed, { x: 0, z: 0 })
    for (let z = 0, o = 0; z < n; z++) {
      for (let x = 0; x < n; x++, o += 4) mixCell(fields, x, z, at, data, o)
      if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
    }
    return data
  }
  let sky = order.skyFirst ? yield* skySteps() : null, laid = order.skyFirst ? null : yield* restSteps()
  let laying = laid ? null : restSteps()
  let making: Generator<void, Leg> | null = laid && legSteps(laid.leg + 1), made: Leg | null = null
  /** The work done, and how much of it when the key being made was begun. */
  const tally: Tally = { slices: 0, longest: 0 }
  let begun = 0

  const share = (time: number, from: number, length: number) => Math.min(1, Math.max(0, time / length - from))
  let shown = NaN, right = false, lost = false, mistRevision = 0
  let mist: Float32Array | null | undefined
  const soak: WeatherMapData = { data: new Uint8Array(SOAK_CELLS * SOAK_CELLS * 4), cells: SOAK_CELLS, size }

  const show = (time: number, { leg, behind, ahead, soakFrom, soakA, soakB }: Laid) => {
    shown = time
    const s = share(time, leg, span), a = behind.mist, b = ahead.mist, m = a ?? b
    if (m) {
      if (mist?.length !== m.length) mist = new Float32Array(m.length)
      for (let i = 0; i < m.length; i++) { const from = a ? a[i] : 0; mist[i] = from + ((b ? b[i] : 0) - from) * s }
    } else mist = null
    if (soakA && soakB) {
      // Past the later of its two layouts the soak waits there for the next, and is not the answer for this time.
      // A showing falls right on a layout, so rounding may put it a hair to the wrong side.
      right = time >= (soakFrom - 1e-6) * soakSpan && time <= (soakFrom + 1 + 1e-6) * soakSpan
      const w = share(time, soakFrom, soakSpan)
      for (let i = 0; i < soakA.length; i++) soak.data[i * 4] = Math.round(soakA[i] + (soakB[i] - soakA[i]) * w)
    }
    mistRevision++
  }
  let last = clock()
  carryTo(last * track.speed, carry)
  if (laid) show(timeOf(last), laid)

  const corner = new Uint8Array(4), both: readonly [ColumnTable, ColumnTable] = [columns, columns]
  return {
    layers, fields, carry, tally, soak, rule: track.rule, columns: both, leg: 0,
    shows: t => right && timeOf(t) === shown,
    get mist() { return mist },
    get mistRevision() { return mistRevision },
    get lost() { return lost },
    copy(out) { out.set(laid ? laid.behind.data : sky!) },
    advance(now, budgetMs, out) {
      const passed = now - last
      last = now
      carryTo(now * track.speed, carry)
      lost = laid !== null && (now < laid.leg * span - BACK || legAt(now) > laid.leg + 1)
      if (passed > LOST || passed < -BACK) return 'jumped'
      if (lost) return 'still'
      if (!laid) {
        const done = laying && budgetMs > 0 ? workFor(laying, budgetMs, tally) : null
        if (!done) return 'still'
        laid = done.value; laying = sky = null
        begun = tally.slices; making = legSteps(laid.leg + 1)
        out.set(laid.behind.data)
        return 'copied'
      }
      // Late, the mist waits at the key ahead until the one after it is made.
      if (legAt(now) > laid.leg && made) {
        const spare = laid.behind
        laid.behind = laid.ahead; laid.ahead = made.ahead; laid.leg++
        if (made.soak) { laid.soakA = laid.soakB; laid.soakB = made.soak; laid.soakFrom++ }
        made = null; begun = tally.slices; making = legSteps(laid.leg + 1, spare)
        out.set(laid.behind.data)
        return 'copied'
      }
      const time = timeOf(now)
      if (time !== shown) { show(time, laid); return 'still' }
      if (making && budgetMs > 0) {
        const way = share(now, laid.leg, span) / KEY_DUE
        const done = workFor(making, budgetMs, tally, way < 1 ? Math.ceil(KEY_SLICES * way) - (tally.slices - begun) : Infinity)
        if (done) { made = done.value; making = null }
      }
      return 'still'
    },
    sampleAt(x, z, t, out) {
      carryTo(t * track.speed, there)
      const fx = (x / size + 0.5) * n - 0.5, fz = (z / size + 0.5) * n - 0.5, ix = Math.floor(fx), iz = Math.floor(fz)
      out.coverage = 0; out.kind = 0; out.moisture = 0; out.lift = 0
      for (let c = 0; c < 4; c++) {
        const cx = ix + (c & 1), cz = iz + (c >> 1), w = (c & 1 ? fx - ix : 1 - fx + ix) * (c >> 1 ? fz - iz : 1 - fz + iz) / 255
        mixCell(fields, ((cx % n) + n) % n, ((cz % n) + n) % n, there, corner, 0)
        out.coverage += corner[0] * w; out.kind += corner[1] * w; out.moisture += corner[2] * w; out.lift += corner[3] * w
      }
      return out
    },
    soakAt(x, z, t) {
      const time = timeOf(t), from = Math.floor(time / soakSpan), s = share(time, from, soakSpan), m = SOAK_CELLS, law = kept ?? memory()
      const fx = (x / size + 0.5) * m - 0.5, fz = (z / size + 0.5) * m - 0.5, ix = Math.floor(fx), iz = Math.floor(fz)
      // Rain worked out for the soak in play is not worked out again: a device running late asks here for every place.
      const rain = (i: number, k: number) => rains.get(k)?.[i] ?? rainAt(i, k)
      let held = 0
      for (let c = 0; c < 4; c++) {
        const cx = ix + (c & 1), cz = iz + (c >> 1), w = (c & 1 ? fx - ix : 1 - fx + ix) * (c >> 1 ? fz - iz : 1 - fz + iz)
        const i = (((cz % m) + m) % m) * m + ((cx % m) + m) % m
        const a = remember(k => rain(i, k), from, law), b = remember(k => rain(i, k), from + 1, law)
        held += Math.round(a + (b - a) * s) * w / 255
      }
      return held
    },
  }
}
