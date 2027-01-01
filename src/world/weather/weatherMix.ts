/**
 * What travelling weather is made of, and how it is put together (#954).
 *
 * Two things lie over a world. What stands still: the scatter between the systems, the land's lift, its windward
 * and lee sides, a volcano's plume, the fog's moist air. That is laid out once, in bytes. And the systems, a
 * handful of lows, highs, fronts and storm cells, each a few numbers: they are worked out afresh at every place,
 * so many tiles on (`carry`). A map of any moment is the two put together, and nothing is laid out again as the
 * systems go.
 *
 * ONE FORMULA. mixWeather and systemsAt are written once over plain arithmetic, as `column` is (weatherState.ts).
 * weatherPass.ts draws them into the texture the clouds read; mixCell answers for one cell on the CPU, from the same
 * bytes, by mixNumbers, which is mixWeather written out. weatherMap.ts compose and synoptic.ts sampleSystems are the same weather for a map laid out whole, with
 * nothing rounded on the way: a test holds the two within two steps of a byte, wherever the systems have got to. So
 * weather that travels looks like weather that stands.
 *
 * No renderer imports.
 */
import { MOST_SYSTEMS, type SynopticSystems, sampleSystems } from './synoptic'
import { type Arithmetic, plus, times } from './weatherState'

/** Cover and moisture a full fog bank adds to the weather over it, and how far it flattens the cloud's kind toward a sheet. */
export const FEED_COVER = 0.3, FEED_MOISTURE = 0.45, FEED_SHEET = 0.55

/** What stands still over a place, each 0 to 1. */
export interface LandHere<T> {
  /** The scatter between the systems, by the planet's share, and the broad noise that breaks the systems' own cloud. */
  between: T; field: T
  /** The land's lift, its windward side and the dry lee behind it. */
  up: T; windward: T; shadow: T
  /** Kind and moisture before any system has a say. */
  kind: T; moisture: T
  /** The fog's moist air (fogBridge.ts fogFeed). */
  feed: T
  /** A plume off the highest ground: it stays on its peak. */
  plumeCover: T; plumeTower: T
}
/** What the systems give a place, each 0 to 1 (synoptic.ts SynopticSample). */
export interface SystemsHere<T> { cover: T; clear: T; tower: T }
/** The map's four channels. */
export interface Texel<T> { coverage: T; kind: T; moisture: T; lift: T }

const kindUnder = <T>(m: Arithmetic<T>, l: LandHere<T>, cover: T, tower: T): T => {
  const one = m.of(1)
  const heaped = m.max(
    m.max(m.mul(l.kind, m.sub(one, times(m, cover, 0.45))), times(m, tower, 0.95)),
    m.add(times(m, l.kind, 0.5), times(m, tower, 0.5)))
  return m.mul(m.min(one, m.add(heaped, times(m, l.windward, 0.24))), m.sub(one, times(m, l.feed, FEED_SHEET)))
}
const moistureUnder = <T>(m: Arithmetic<T>, l: LandHere<T>, tower: T): T => m.min(m.of(1), m.add(
  m.mul(
    m.add(m.add(times(m, l.moisture, 0.45), times(m, tower, 0.45)), m.add(times(m, l.up, 0.42), times(m, l.windward, 0.40))),
    m.max(m.of(0.12), m.sub(m.of(1), times(m, l.shadow, 0.72)))),
  times(m, l.feed, FEED_MOISTURE)))
/** The land's lift, and `storm` of a whole one more. */
const liftOf = <T>(m: Arithmetic<T>, l: LandHere<T>, storm: T): T => m.min(m.of(1), m.add(m.add(l.up, times(m, l.windward, 0.55)), storm))

/**
 * The weather of a place, into `out`. `plume` is how strong the world's plume is, 0 with none. `storm` is how much lift the
 * middle of a system has of its own, as if it carried high ground along (weather.stormCloud): everything that makes
 * cloud, shadow or rain of the land's lift makes it of that too. A plume has none, for it stays where it is.
 */
export function mixWeather<T>(m: Arithmetic<T>, l: LandHere<T>, s: SystemsHere<T>, plume: T, storm: T, out = {} as Texel<T>): Texel<T> {
  const one = m.of(1), cover = m.max(s.cover, l.plumeCover), tower = m.max(s.tower, l.plumeTower)
  const inSystem = m.mul(cover, plus(m, times(m, l.field, 0.6), 0.7)), open = m.sub(one, s.clear)
  // Lee valleys dry out, but not under a plume.
  const dry = m.max(m.of(0.08), m.sub(one, m.mul(times(m, l.shadow, 0.82), m.sub(one, times(m, m.min(one, m.mul(cover, plume)), 0.75)))))
  const laid = m.min(one, m.add(m.add(
    m.mul(m.mul(m.max(inSystem, l.between), dry), m.sub(one, times(m, l.up, 0.35))),
    m.mul(times(m, l.up, 0.6), m.sub(one, times(m, s.clear, 0.6)))),
    m.mul(times(m, l.windward, 0.5), m.sub(one, times(m, s.clear, 0.45)))))
  // A cap on high ground outlasts a high, thinner.
  out.coverage = m.min(one, m.add(m.mul(laid, m.max(open, times(m, l.up, 0.4))), times(m, l.feed, FEED_COVER)))
  out.kind = kindUnder(m, l, cover, tower)
  out.moisture = moistureUnder(m, l, tower)
  out.lift = liftOf(m, l, m.mul(m.mul(storm, s.cover), m.sub(one, times(m, s.clear, 0.6))))
  return out
}

// THE SAME IN PLAIN NUMBERS, for the loops over every cell of a map. A browser compiles a call it has only ever seen go one
// way into the arithmetic itself. Once a shader has been built through the functions above, theirs go two ways and are calls
// for good: a Pixel 11 Pro then took four times as long to lay weather out (26 December 2026). A test holds each equal to
// the one above it, to the bit: change both.
const kindOf = (l: LandHere<number>, cover: number, tower: number): number =>
  Math.min(1, Math.max(Math.max(l.kind * (1 - cover * 0.45), tower * 0.95), l.kind * 0.5 + tower * 0.5) + l.windward * 0.24) * (1 - l.feed * FEED_SHEET)
const moistureOf = (l: LandHere<number>, tower: number): number =>
  Math.min(1, (l.moisture * 0.45 + tower * 0.45 + (l.up * 0.42 + l.windward * 0.40)) * Math.max(0.12, 1 - l.shadow * 0.72) + l.feed * FEED_MOISTURE)
const raisedOf = (l: LandHere<number>, storm: number): number => Math.min(1, l.up + l.windward * 0.55 + storm)
/** mixWeather(NUMBERS, ...). */
export function mixNumbers(l: LandHere<number>, s: SystemsHere<number>, plume: number, storm: number, out: Texel<number>): Texel<number> {
  const cover = Math.max(s.cover, l.plumeCover), tower = Math.max(s.tower, l.plumeTower)
  const dry = Math.max(0.08, 1 - l.shadow * 0.82 * (1 - Math.min(1, cover * plume) * 0.75))
  const laid = Math.min(1, Math.max(cover * (l.field * 0.6 + 0.7), l.between) * dry * (1 - l.up * 0.35)
    + l.up * 0.6 * (1 - s.clear * 0.6) + l.windward * 0.5 * (1 - s.clear * 0.45))
  out.coverage = Math.min(1, laid * Math.max(1 - s.clear, l.up * 0.4) + l.feed * FEED_COVER)
  out.kind = kindOf(l, cover, tower)
  out.moisture = moistureOf(l, tower)
  out.lift = raisedOf(l, storm * s.cover * (1 - s.clear * 0.6))
  return out
}

/** The systems a formula can hold: as many slots as any planet fills, the empty ones with `on` 0. */
export interface SystemSlots<T> {
  lows: { on: T; x: T; z: T; r: T; arms: T; twist: T; turn: T }[]
  highs: { on: T; x: T; z: T; r: T }[]
  fronts: { on: T; x: T; z: T; nx: T; nz: T; width: T; wave: T; phase: T; lobes: T }[]
  cells: { on: T; x: T; z: T; r: T }[]
}
export function slotsOf(s: SynopticSystems): SystemSlots<number> {
  const slots = <K extends object, E extends object>(from: readonly K[], many: number, empty: E): (E & { on: number })[] =>
    Array.from({ length: many }, (_, i) => ({ ...empty, ...from[i], on: i < from.length ? 1 : 0 }))
  const round = { x: 0, z: 0, r: 1 }
  return {
    lows: slots(s.lows, MOST_SYSTEMS.lows, { ...round, arms: 0, twist: 0, turn: 0 }),
    highs: slots(s.highs, MOST_SYSTEMS.highs, round),
    fronts: slots(s.fronts, MOST_SYSTEMS.fronts, { x: 0, z: 0, nx: 0, nz: 1, width: 1, wave: 0, phase: 0, lobes: 0 }),
    cells: slots(s.cells, MOST_SYSTEMS.cells, round),
  }
}

/** synoptic.ts sampleSystems without a plume, for a place (x, z) tile shares from where the systems' own tile begins. */
export function systemsAt<T>(m: Arithmetic<T>, s: SystemSlots<T>, x: T, z: T): SystemsHere<T> {
  const one = m.of(1), less = (v: T) => m.sub(one, v)
  let cover = m.of(0), tower = m.of(0), clear = m.of(0)
  const way = (at: { x: T; z: T; r: T }) => {
    const dx = m.wrap(m.sub(x, at.x)), dz = m.wrap(m.sub(z, at.z))
    return { dx, dz, d: m.div(m.sqrt(m.add(m.mul(dx, dx), m.mul(dz, dz))), at.r) }
  }
  for (const l of s.lows) {
    // Arms wind in toward a solid core with a clear eye.
    const { dx, dz, d } = way(l), angle = m.add(m.bearing(dx, dz), l.turn)
    const arm = plus(m, times(m, m.cos(m.mul(l.arms, m.add(angle, m.mul(l.twist, m.sqrt(d))))), 0.5), 0.5)
    const reach = less(m.smooth(0.75, 1.6, d)), core = less(m.smooth(0.1, 0.3, d)), eye = m.mul(m.smooth(0.02, 0.07, d), l.on)
    cover = m.max(cover, m.mul(m.max(core, m.mul(reach, m.smooth(0.35, 0.8, arm))), eye))
    tower = m.max(tower, m.mul(m.max(core, times(m, m.mul(reach, arm), 0.6)), eye))
  }
  for (const f of s.fronts) {
    // A line that waves a little along its own length and closes on the tile.
    const ex = m.sub(x, f.x), ez = m.sub(z, f.z), along = m.sub(m.mul(ez, f.nx), m.mul(ex, f.nz))
    const off = m.add(
      times(m, m.wrap(times(m, m.add(m.mul(ex, f.nx), m.mul(ez, f.nz)), Math.SQRT2)), Math.SQRT1_2),
      m.mul(f.wave, m.sin(m.add(m.mul(times(m, along, Math.PI * 2 * Math.SQRT2), f.lobes), f.phase))))
    const across = m.div(off, f.width), band = m.mul(m.exp(times(m, m.mul(across, across), -1)), f.on)
    cover = m.max(cover, band); tower = m.max(tower, times(m, band, 0.7))
  }
  for (const c of s.cells) {
    const { d } = way(c)
    cover = m.max(cover, m.mul(less(m.smooth(0.55, 1.5, d)), c.on))
    tower = m.max(tower, m.mul(less(m.smooth(0.2, 1.1, d)), c.on))
  }
  for (const h of s.highs) clear = m.max(clear, m.mul(less(m.smooth(0.5, 1, way(h).d)), h.on))
  return { cover, clear, tower }
}

/** What stands still as bytes, `cells` a side and four a cell, and what travels over it. */
export interface WeatherFields {
  cells: number
  /** between, field, up, windward. */
  landA: Uint8Array
  /** shadow, kind, moisture, feed. */
  landB: Uint8Array
  /** plumeCover, plumeTower. */
  plume: Uint8Array
  /** How strong the plume is, 0 with none. */
  strength: number
  /** How much lift the systems have of their own, 0 with none (mixWeather). */
  storm: number
  /** The systems where the seed put them, without the plume. */
  systems: SynopticSystems
}

/** How far the systems have been carried, in shares of the tile. */
export interface Carry { x: number; z: number }

/** Steps the systems take from one cell to the next: a byte or two of the map each at the sharpest edge there is, and few enough that most frames of a slow sky draw none. */
export const CARRY_STEPS = 64

/** The systems `metres` along `heading`, to the last whole step of it, on a map `cells` a side over `size` metres. */
export function carriedTo(metres: number, heading: number, size: number, cells: number, out: Carry): Carry {
  const steps = Math.floor(metres / size * cells * CARRY_STEPS), tiles = steps / (cells * CARRY_STEPS)
  const x = Math.cos(heading) * tiles, z = Math.sin(heading) * tiles
  out.x = x - Math.floor(x); out.z = z - Math.floor(z)
  return out
}

const _land: LandHere<number> = { between: 0, field: 0, up: 0, windward: 0, shadow: 0, kind: 0, moisture: 0, feed: 0, plumeCover: 0, plumeTower: 0 }
const _systems = { cover: 0, clear: 0, tower: 0, background: 0 }, _texel: Texel<number> = { coverage: 0, kind: 0, moisture: 0, lift: 0 }

function landOf(f: WeatherFields, o: number, fed: boolean): LandHere<number> {
  const { landA: a, landB: b, plume: p } = f, l = _land
  l.between = a[o] / 255; l.field = a[o + 1] / 255; l.up = a[o + 2] / 255; l.windward = a[o + 3] / 255
  l.shadow = b[o] / 255; l.kind = b[o + 1] / 255; l.moisture = b[o + 2] / 255; l.feed = fed ? b[o + 3] / 255 : 0
  l.plumeCover = p[o] / 255; l.plumeTower = p[o + 1] / 255
  return l
}

/** The four bytes of the map's cell (ix, iz) with the systems at `carry`, into `out` from `o`. `fed` false leaves the fog's share out. */
export function mixCell(f: WeatherFields, ix: number, iz: number, carry: Carry, out: Uint8Array, o: number, fed = true): void {
  const n = f.cells
  sampleSystems(f.systems, (ix + 0.5) / n, (iz + 0.5) / n, _systems, carry.x, carry.z)
  const t = mixNumbers(landOf(f, (iz * n + ix) * 4, fed), _systems, f.strength, f.storm, _texel)
  out[o] = Math.round(255 * t.coverage); out[o + 1] = Math.round(255 * t.kind); out[o + 2] = Math.round(255 * t.moisture); out[o + 3] = Math.round(255 * t.lift)
}

/** The lift of the cell at `o` that is the land's alone, a byte. */
export const landLift = (f: WeatherFields, o: number): number => Math.round(255 * raisedOf(landOf(f, o, false), 0))

/**
 * Which columns of cloud a sky can hold, for whoever has to bound them (cloudStrata.ts): the least and most
 * lift byte over the cells of each pair of kind and moisture bytes, at (kind << 8) | moisture. A pair no cell
 * holds has least 255 over most 0. Of the map alone: no player's setting is in it.
 */
export interface ColumnTable { readonly least: Uint8Array; readonly most: Uint8Array }

/** Cells worked between two chances to stop, and the parts the towers' range is taken in. */
const TABLE_SLICE = 256, TOWER_PARTS = 8

/**
 * The table of every sky these fields can make, wherever the systems have got to, so it holds for as long as
 * they do. A place's kind and moisture both rise with how heaped the systems are over it, and its kind falls
 * under their cover. So for each part of the way from no towers to the tallest anywhere, the least and most kind
 * go in with the most moisture, where a base is lowest, and the most kind with the least as well: a top is
 * highest somewhere between those two. What a top can gain between the marks is far inside EXTREME_MARGIN
 * (cloudColumns.ts). The lift goes in from the land's alone to that with the middle of a storm over it.
 */
export function* columnSteps(f: WeatherFields): Generator<void, ColumnTable> {
  const least = new Uint8Array(65536).fill(255), most = new Uint8Array(65536)
  // The thickest and the tallest a system gets (systemsAt): a low's core and a storm cell are both in full, a front is not.
  const { lows, cells, fronts } = f.systems, heaps = lows.length + cells.length > 0
  const cover = heaps || fronts.length > 0 ? 1 : 0, tower = heaps ? 1 : fronts.length > 0 ? 0.7 : 0
  const mark = (kind: number, moisture: number, low: number, high: number) => {
    const pair = kind << 8 | moisture
    if (low < least[pair]) least[pair] = low
    if (high > most[pair]) most[pair] = high
  }
  const floor = (v: number) => Math.floor(255 * v), ceil = (v: number) => Math.min(255, Math.ceil(255 * v))
  for (let o = 0; o < f.landA.length; o += 4) {
    const l = landOf(f, o, true), low = Math.round(255 * raisedOf(l, 0)), high = Math.round(255 * raisedOf(l, f.storm * cover))
    const deepest = Math.max(l.plumeCover, cover), tallest = Math.max(l.plumeTower, tower)
    let sheet = floor(kindOf(l, deepest, l.plumeTower)), dry = floor(moistureOf(l, l.plumeTower))
    for (let i = 1; i <= TOWER_PARTS; i++) {
      const t = l.plumeTower + (tallest - l.plumeTower) * i / TOWER_PARTS
      const heaped = ceil(kindOf(l, l.plumeCover, t)), moisture = moistureOf(l, t), wet = ceil(moisture)
      mark(sheet, wet, low, high); mark(heaped, wet, low, high); mark(heaped, dry, low, high)
      sheet = floor(kindOf(l, deepest, t)); dry = floor(moisture)
    }
    if ((o >> 2) % TABLE_SLICE === TABLE_SLICE - 1) yield
  }
  return { least, most }
}
