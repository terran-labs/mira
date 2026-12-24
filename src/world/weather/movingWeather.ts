/**
 * Weather systems that travel (#954, `weather.systemSpeed`): lows, highs, fronts and storm cells carried
 * downwind over a land that stays where it is. A cap cloud, a windward bank, a rain shadow and a plume belong
 * to the land and do not move; the systems pass over them.
 *
 * Where the systems are is a closed form of the room's clock: so many metres along the wind since the epoch,
 * wrapped on the tile. Nothing is simulated, so a player who joins late works out what everyone else sees.
 *
 * The map is laid out whole at every KEY_METRES of the way (a key), and what is shown is a mix of the key
 * behind and the key ahead, worked out again every SHOW_SECONDS. The next key is made a few rows at a time
 * over most of the way to it. So the sky never steps, and a frame's share of the work is small and even: a
 * frame that shows, or renews the mist and the soak, does nothing else.
 *
 * Ground remembers rain. `soak` is the map's rain as the ground holds it: it follows rain up over
 * `weather.wetting` seconds and down over `weather.drying`. It is worked out from the rain over a fixed stretch
 * of past keys, each a closed form too, so it is the same for a late joiner. weatherState.ts makes wetness of it.
 *
 * No renderer imports: weatherMap.ts owns the textures.
 */
import { SLICE_ROWS, type Tally, workFor } from './steps'
import type { WeatherFeeder, WeatherLayers } from './weatherMap'
import type { WeatherMapData, WeatherSample } from './weatherSample'
import { mapRain } from './weatherState'

/** Metres the systems travel between two layouts of the map: about one cell, so the eye of a low stays an eye. */
export const KEY_METRES = 12
/** Seconds between two showings. */
export const SHOW_SECONDS = 0.5
/** Cells a side of the ground's memory of rain, and the keys from one layout of it to the next. */
export const SOAK_CELLS = 64, SOAK_KEYS = 8
/** The mist and the soak change slowly and are shown once in this many showings. */
const SLOW_SHOWS = 4
/** Drying times of rain looked back over, and the most layouts that may take. */
const LOOK_BACK = 3, SOAK_MOST = 96
/** Slices a key is made in, at least as many as it takes, and the share of the way by which it is due. */
const KEY_SLICES = 460, KEY_DUE = 0.8
/** Cells of the soak worked between two chances to stop. */
const SOAK_SLICE = 128
/** A clock this far ahead of what is shown, or behind it, is another moment and not a slow frame (s). */
const LOST = 5, BACK = 1

/** How the systems travel over one world. */
export interface WeatherTrack {
  /** Metres a second, over 0, and the way they go: radians, 0 toward +x. */
  speed: number; heading: number
  /** Seconds in which the ground wets and dries. */
  wetting: number; drying: number
}

/** How far the systems have been carried at a key, in shares of the tile each way, 0 to 1. */
export function carriedAt(track: Pick<WeatherTrack, 'heading'>, size: number, key: number, out = { x: 0, z: 0 }): { x: number; z: number } {
  const tiles = key * KEY_METRES / size, x = Math.cos(track.heading) * tiles, z = Math.sin(track.heading) * tiles
  out.x = x - Math.floor(x); out.z = z - Math.floor(z)
  return out
}

/** Four bytes of one key and of the next, mixed `s` of 256 of the way. Equal bytes stay as they are. */
const mixBytes = (p: number, q: number, s: number): number => p === q ? p : (
  ((Math.imul(p & 0xff00ff, 256 - s) + Math.imul(q & 0xff00ff, s) + 0x800080) >>> 8 & 0xff00ff)
  | ((Math.imul(p >>> 8 & 0xff00ff, 256 - s) + Math.imul(q >>> 8 & 0xff00ff, s) + 0x800080) & 0xff00ff00)
) >>> 0

const words = (bytes: Uint8Array) => new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2)

/**
 * Which columns of cloud one layout holds, for whoever has to bound them (cloudStrata.ts): the least and most
 * lift byte over the cells of each pair of kind and moisture bytes, at (kind << 8) | moisture. A pair no cell
 * holds has least 255 over most 0. Of the map alone: no player's setting is in it.
 */
export interface ColumnTable { readonly least: Uint8Array; readonly most: Uint8Array }
/** Cells read into a table between two chances to stop. */
const TABLE_SLICE = 1024

function* tableSteps(data: Uint8Array, { least, most }: ColumnTable): Generator<void, void> {
  least.fill(255); most.fill(0)
  for (let o = 0; o < data.length; o += 4) {
    const pair = data[o + 1] << 8 | data[o + 2], lift = data[o + 3]
    if (lift < least[pair]) least[pair] = lift
    if (lift > most[pair]) most[pair] = lift
    if ((o >> 2) % TABLE_SLICE === TABLE_SLICE - 1) yield
  }
}

interface Key { data: Uint8Array; columns: ColumnTable; mist: Float32Array | null }
/** What has to be there before the systems go on from one key to the next. */
interface Leg { ahead: Key; soak: Uint8Array | null }

export interface MovingWeather {
  readonly layers: WeatherLayers
  /** What is shown is the answer for room second `t`. */
  shows(t: number): boolean
  /** The mist over the fog's cells, null with none, and how often it has changed. */
  readonly mist: Float32Array | null
  readonly mistRevision: number
  /**
   * The columns of the layout behind and the one ahead. Every cell shown lies between the two, so together they
   * bound all that is shown until `leg` changes, but for the little a mix of two columns can pass them both
   * (cloudColumns.ts EXTREME_MARGIN holds it). The arrays are used again: read them, and keep `leg` and the
   * object they came from.
   */
  readonly columns: readonly [ColumnTable, ColumnTable]
  /** Which pair of layouts is in use. It changes on the call that first shows another pair. */
  readonly leg: number
  /** The ground's memory of rain, 0 to 255 in the first of four bytes. Shares the mist's revision. */
  readonly soak: WeatherMapData
  /**
   * Go on to room second `now`. A call does one thing: it writes what is shown into `out`, or renews the mist
   * and the soak, or works at the key ahead for at most `budgetMs` (0 not at all). `lost` when the clock is
   * somewhere else altogether: the caller lays the weather out again there.
   */
  advance(now: number, budgetMs: number, out: Uint8Array): 'still' | 'shown' | 'lost'
  /** The work done at keys so far. */
  readonly tally: Readonly<Tally>
  /** Write what is shown now into `out`. */
  show(out: Uint8Array): void
  /** The map at a place at any room second, worked out for that place alone. */
  sampleAt(x: number, z: number, t: number, out: WeatherSample): WeatherSample
  /** The ground's memory of rain at a place at any room second, 0 to 1. Dear: some hundred cells' weather. */
  soakAt(x: number, z: number, t: number): number
}

/** Lay moving weather out for the moment `clock` gives, a slice at a time: two keys, and the rain the ground remembers. */
export function* movingSteps(layers: WeatherLayers, track: WeatherTrack, feeder: WeatherFeeder | null, clock: () => number): Generator<void, MovingWeather> {
  const n = layers.cells, size = layers.size, cell = size / n, half = size * 0.5
  const span = KEY_METRES / track.speed, soakSpan = span * SOAK_KEYS
  const back = Math.min(SOAK_MOST, Math.max(2, Math.ceil(LOOK_BACK * track.drying / soakSpan)))
  const wets = 1 - Math.exp(-soakSpan / track.wetting), dries = 1 - Math.exp(-soakSpan / track.drying)
  const carried = { x: 0, z: 0 }, one = new Uint8Array(4)

  /** One cell's bytes at a key, the fog's share in them, as the whole map has them. */
  const cellAt = (ix: number, iz: number, key: number, out: Uint8Array, o: number) => {
    carriedAt(track, size, key, carried)
    layers.compose(iz, ix, ix + 1, carried.x, carried.z, out, o)
    feeder?.cell(out, o, -half + (ix + 0.5) * cell, -half + (iz + 0.5) * cell)
  }
  /** One key, into the arrays of a `spare` one nobody reads any more. */
  function* keySteps(key: number, spare?: Key): Generator<void, Key> {
    const data = spare?.data ?? new Uint8Array(n * n * 4), columns = spare?.columns ?? { least: new Uint8Array(65536), most: new Uint8Array(65536) }
    const { x: ox, z: oz } = carriedAt(track, size, key)
    for (let z = 0; z < n; z++) {
      layers.compose(z, 0, n, ox, oz, data, z * n * 4)
      if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
    }
    const mist = feeder ? yield* feeder.map({ data, cells: n, size }) : null
    // Last, when the fog's share is in the bytes.
    yield* tableSteps(data, columns)
    return { data, columns, mist }
  }

  // The ground's memory of rain.
  const stride = n / SOAK_CELLS, rains = new Map<number, Uint8Array>()
  const rainAt = (i: number, at: number): number => {
    const ix = i % SOAK_CELLS, iz = (i - ix) / SOAK_CELLS
    cellAt(Math.floor((ix + 0.5) * stride), Math.floor((iz + 0.5) * stride), at * SOAK_KEYS, one, 0)
    return Math.round(255 * mapRain(one[0] / 255, one[1] / 255, one[2] / 255))
  }
  /** From the steady state of the oldest rain looked back on, through every one since. */
  const remember = (rain: (at: number) => number, at: number): number => {
    let held = rain(at - back)
    for (let k = at - back + 1; k <= at; k++) { const r = rain(k); held += (r - held) * (r > held ? wets : dries) }
    return Math.round(held)
  }
  function* soakSteps(at: number): Generator<void, Uint8Array> {
    for (let k = at - back; k <= at; k++) {
      if (rains.has(k)) continue
      const rain = new Uint8Array(SOAK_CELLS * SOAK_CELLS)
      for (let i = 0; i < rain.length; i++) { rain[i] = rainAt(i, k); if (i % SOAK_SLICE === SOAK_SLICE - 1) yield }
      rains.set(k, rain)
    }
    for (const k of rains.keys()) if (k < at - back) rains.delete(k)
    const soak = new Uint8Array(SOAK_CELLS * SOAK_CELLS), past: Uint8Array[] = []
    for (let k = at - back; k <= at; k++) past.push(rains.get(k)!)
    for (let i = 0; i < soak.length; i++) { soak[i] = remember(k => past[k - at + back][i], at); if (i % SOAK_SLICE === SOAK_SLICE - 1) yield }
    return soak
  }
  function* legSteps(leg: number, spare?: Key): Generator<void, Leg> {
    const ahead = yield* keySteps(leg + 1, spare)
    return { ahead, soak: leg % SOAK_KEYS === 0 ? yield* soakSteps(leg / SOAK_KEYS + 1) : null }
  }

  // The rain looked back on is the long part and hardly minds a second or two: it goes first, and the keys are
  // laid out for the moment it is done.
  const timeOf = (t: number) => Math.floor(t / SHOW_SECONDS) * SHOW_SECONDS
  const legAt = (t: number) => Math.floor(timeOf(t) / span)
  let soakFrom = Math.floor(legAt(clock()) / SOAK_KEYS), soakA = yield* soakSteps(soakFrom), soakB = yield* soakSteps(soakFrom + 1)
  let at = clock(), last = at, leg = legAt(at)
  if (Math.floor(leg / SOAK_KEYS) !== soakFrom) {
    soakFrom = Math.floor(leg / SOAK_KEYS)
    soakA = yield* soakSteps(soakFrom); soakB = yield* soakSteps(soakFrom + 1)
  }
  let behind = yield* keySteps(leg), ahead = yield* keySteps(leg + 1)
  let making: Generator<void, Leg> | null = legSteps(leg + 1), made: Leg | null = null
  /** The work done, and how much of it when the key being made was begun. */
  const tally: Tally = { slices: 0, longest: 0 }
  let begun = 0

  const share = (time: number, from: number, length: number) => Math.min(1, Math.max(0, time / length - from))
  let shown = NaN, slowDue = false, mistRevision = 0
  let mist: Float32Array | null = null
  const soak: WeatherMapData = { data: new Uint8Array(SOAK_CELLS * SOAK_CELLS * 4), cells: SOAK_CELLS, size }

  const showSlow = () => {
    const s = share(shown, leg, span), a = behind.mist, b = ahead.mist, m = a ?? b
    if (m) {
      if (mist?.length !== m.length) mist = new Float32Array(m.length)
      for (let i = 0; i < m.length; i++) { const from = a ? a[i] : 0; mist[i] = from + ((b ? b[i] : 0) - from) * s }
    } else mist = null
    const w = share(shown, soakFrom, soakSpan)
    for (let i = 0; i < soakA.length; i++) soak.data[i * 4] = Math.round(soakA[i] + (soakB[i] - soakA[i]) * w)
    slowDue = false; mistRevision++
  }
  const show = (out: Uint8Array) => {
    const a = words(behind.data), b = words(ahead.data), o = words(out), s = Math.round(256 * share(shown, leg, span))
    for (let i = 0; i < o.length; i++) o[i] = mixBytes(a[i], b[i], s)
  }
  shown = timeOf(at); showSlow()

  const corner = new Uint8Array(4), next = new Uint8Array(4), cornerWord = words(corner), nextWord = words(next)
  return {
    layers, tally,
    shows: t => Math.abs(t - last) < SHOW_SECONDS,
    get mist() { return mist },
    get mistRevision() { return mistRevision },
    get columns(): [ColumnTable, ColumnTable] { return [behind.columns, ahead.columns] },
    get leg() { return leg },
    soak,
    show,
    advance(now, budgetMs, out) {
      if (!(now - at <= LOST && at - now <= BACK)) return 'lost'
      const passed = Math.max(0, now - last)
      last = now
      // After a wait the map catches up at twice the pace, and is the clock's again to the last bit.
      if (now > at) at = now - at <= 2 * passed ? now : at + 2 * passed
      while (timeOf(at) >= (leg + 1) * span) {
        if (!made) { at = (leg + 1) * span; break }
        const spare = behind
        behind = ahead; ahead = made.ahead; leg++
        if (made.soak) { soakA = soakB; soakB = made.soak; soakFrom++ }
        made = null; begun = tally.slices; making = legSteps(leg + 1, spare)
      }
      const time = at < (leg + 1) * span ? timeOf(at) : at
      if (time > shown) {
        shown = time
        if (Math.round(time / SHOW_SECONDS) % SLOW_SHOWS === 0) slowDue = true
        show(out)
        return 'shown'
      }
      if (slowDue) { showSlow(); return 'still' }
      if (making && budgetMs > 0) {
        const way = share(at, leg, span) / KEY_DUE
        const done = workFor(making, budgetMs, tally, way < 1 ? Math.ceil(KEY_SLICES * way) - (tally.slices - begun) : Infinity)
        if (done) { made = done.value; making = null }
      }
      return 'still'
    },
    sampleAt(x, z, t, out) {
      const time = timeOf(t), key = Math.floor(time / span), s = Math.round(256 * share(time, key, span))
      const fx = (x / size + 0.5) * n - 0.5, fz = (z / size + 0.5) * n - 0.5, ix = Math.floor(fx), iz = Math.floor(fz)
      out.coverage = 0; out.kind = 0; out.moisture = 0; out.lift = 0
      for (let c = 0; c < 4; c++) {
        const cx = ix + (c & 1), cz = iz + (c >> 1), w = (c & 1 ? fx - ix : 1 - fx + ix) * (c >> 1 ? fz - iz : 1 - fz + iz) / 255
        const wx = ((cx % n) + n) % n, wz = ((cz % n) + n) % n
        cellAt(wx, wz, key, corner, 0); cellAt(wx, wz, key + 1, next, 0)
        cornerWord[0] = mixBytes(cornerWord[0], nextWord[0], s)
        out.coverage += corner[0] * w; out.kind += corner[1] * w; out.moisture += corner[2] * w; out.lift += corner[3] * w
      }
      return out
    },
    soakAt(x, z, t) {
      const time = timeOf(t), from = Math.floor(time / soakSpan), s = share(time, from, soakSpan), m = SOAK_CELLS
      const fx = (x / size + 0.5) * m - 0.5, fz = (z / size + 0.5) * m - 0.5, ix = Math.floor(fx), iz = Math.floor(fz)
      let held = 0
      for (let c = 0; c < 4; c++) {
        const cx = ix + (c & 1), cz = iz + (c >> 1), w = (c & 1 ? fx - ix : 1 - fx + ix) * (c >> 1 ? fz - iz : 1 - fz + iz)
        const i = (((cz % m) + m) % m) * m + ((cx % m) + m) % m
        const a = remember(k => rainAt(i, k), from), b = remember(k => rainAt(i, k), from + 1)
        held += Math.round(a + (b - a) * s) * w / 255
      }
      return held
    },
  }
}
