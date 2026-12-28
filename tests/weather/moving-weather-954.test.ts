/**
 * Weather systems that travel (#954), what must stay true:
 *
 *  - A player who joins late sees the sky, the mist and the wet ground everyone else sees.
 *  - Travelling weather looks like standing weather, and the sky never steps, at the tile's edge or anywhere.
 *  - What the graphics card draws is what the CPU says stands there, on both backends.
 *  - The systems travel and the land's own cloud does not: a cap never leaves its peak.
 *  - No cloud is ever cut off by the bound on its columns.
 *  - A storm may bring cloud of its own, and never fog.
 *  - Ground wets after the rain comes and dries after it has gone, and it is the rain that fell there.
 *  - Turned off, the weather is the weather it was, to the byte, and there is no pass.
 *  - Nothing draws a sky nobody reads, and whoever starts to read it is never shown an old one.
 *  - How often a device draws the sky is nobody's weather: rain, mist and wet ground are the same.
 *  - Sent on their way in play, the systems move at once: the sky waits for neither the mist nor the rain of the past.
 */
import {
  DataTexture, GLSLNodeBuilder, type Material, NodeMaterial, PerspectiveCamera, QuadMesh, Scene, WGSLNodeBuilder, WebGPURenderer,
} from 'three/webgpu'
import { texture, uv } from 'three/tsl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { weatherSynoptic } from '../../shared/previewParams'
import { EXTREME_MARGIN, columnExtremes } from '../../src/fx/post/cloudColumns'
import { liftShare } from '../../src/fx/post/cloudLook'
import { postCloudFogBridge, postClouds } from '../../src/fx/post/params'
import '../../src/world/sky/skyParams' // declares one of the readers' settings
import { createFogCloudBridge } from '../../src/world/weather/fogBridge'
import { type FogMap, buildFogMap } from '../../src/world/weather/fogMap'
import { type ColumnTable, KEY_METRES, type MovingWeather, SOAK_KEYS, type WeatherTrack, movingSteps } from '../../src/world/weather/movingWeather'
import { adoptSystemSpeed, weatherCapCloud, weatherOrographic, weatherDrying, weatherPictureSteps, weatherStormCloud, weatherSystemSpeed } from '../../src/world/weather/params'
import { runSteps } from '../../src/world/weather/steps'
import { SYNOPTIC, placeSystems, sampleSystems } from '../../src/world/weather/synoptic'
import { WEATHER_MAP_COARSE_CELLS, WEATHER_PICTURE_READERS, createWeatherMap, weatherLayerSteps } from '../../src/world/weather/weatherMap'
import { CARRY_STEPS, type Carry, type WeatherFields, carriedTo, columnSteps, mixCell, mixNumbers, mixWeather, slotsOf, systemsAt } from '../../src/world/weather/weatherMix'
import { createWeatherPass } from '../../src/world/weather/weatherPass'
import { sampleWeatherMap } from '../../src/world/weather/weatherSample'
import { type Arithmetic, NUMBERS, mapRain, weatherColumn } from '../../src/world/weather/weatherState'
import { setWeatherClock } from '../../src/world/weather/wind'

const SIZE = 4000, T0 = 1.79e9
const hills = { size: SIZE, heightAt: (x: number, z: number) => 60 + 120 * Math.sin(x * 2 * Math.PI / SIZE * 2) * Math.cos(z * 2 * Math.PI / SIZE * 3), liquidAt: () => null, onRegenerate: () => () => {} }
const same = (a: ArrayBufferView, b: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))
/** Change a setting as the game does. Writing its value tells nobody, and no build starts. Environment.ts adopts the speed. */
const set = (p: { def: { id: string } }, value: number) => { params.set(p.def.id, value); adoptSystemSpeed() }
/** The setting of everything that reads the picture on the GPU. A reader whose setting nobody has declared would count as never there. */
const READERS = WEATHER_PICTURE_READERS.map(id => { const p = params.get(id); if (!p) throw new Error(`no setting ${id}`); return p })
/** Go on until it is done, and say how often it was not. What never starts or never ends fails here instead of hanging the run. */
function until(done: () => boolean): number {
  for (let i = 0; i < 20000; i++) if (done()) return i
  throw new Error('still not done after 20,000 goes')
}

afterEach(() => { vi.restoreAllMocks(); for (const p of [weatherCapCloud, weatherDrying, weatherStormCloud, weatherSystemSpeed, weatherSynoptic, weatherOrographic, weatherPictureSteps, postCloudFogBridge, ...READERS]) p.value = p.def.default; adoptSystemSpeed() })

const CELLS = 128, LOOKS = SYNOPTIC.map((_, look) => look)
const layersOf = (look: number) => runSteps(weatherLayerSteps(hills, 7, look, 0, CELLS, true, 1, 0.7))
/** Moving weather by itself, joined at `t`. Look 6 is storm cells, 3 a great spiral, 0 fronts and a volcano's plume. */
function join(t: number, look = 6, speed = 4, ground: Omit<WeatherTrack, 'speed' | 'heading'> = { wetting: 45, drying: 240, rule: null, storm: 0 }): { m: MovingWeather; copy: Uint8Array } {
  const layers = layersOf(look), copy = new Uint8Array(CELLS * CELLS * 4)
  const m = runSteps(movingSteps(layers, runSteps(layers.fields!()), { speed, heading: 0.7, ...ground }, null, () => t))
  m.copy(copy)
  return { m, copy }
}
/** The sky as the pass draws it, or every `every`th cell of it. */
function sky(f: WeatherFields, carry: Carry, every = 1): Uint8Array {
  const n = f.cells, out = new Uint8Array(Math.ceil(n * n / every) * 4)
  for (let c = 0, o = 0; c < n * n; c += every, o += 4) mixCell(f, c % n, Math.floor(c / n), carry, out, o)
  return out
}
/** The furthest two skies are apart in any byte. */
const apart = (a: Uint8Array, b: Uint8Array) => { let most = 0; for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i])); return most }

describe('travelling systems', () => {
  it('look as they do standing still, wherever they have got to', () => {
    for (const look of LOOKS) {
      const layers = layersOf(look), fields = runSteps(layers.fields!()), today = new Uint8Array(CELLS * CELLS * 4)
      for (const carry of [{ x: 0, z: 0 }, { x: 0.37, z: 0.81 }]) {
        for (let z = 0; z < CELLS; z++) layers.compose(z, 0, CELLS, carry.x, carry.z, today, z * CELLS * 4)
        expect(apart(sky(fields, carry), today), `look ${look} carried ${carry.x}`).toBeLessThanOrEqual(2)
      }
    }
  })

  // A graphics card works in single precision: the formula, rounded that far at every step, is what it draws.
  it('are drawn by the graphics card as the CPU works them out', () => {
    const f = Math.fround, CARD: Arithmetic<number> = {
      ...NUMBERS, of: f, add: (a, b) => f(a + b), sub: (a, b) => f(a - b), mul: (a, b) => f(a * b), div: (a, b) => f(a / b),
      smooth: (lo, hi, v) => { const t = f(Math.min(1, Math.max(0, f(f(v - f(lo)) / f(f(hi) - f(lo)))))); return f(f(t * t) * f(3 - f(2 * t))) },
      sqrt: v => f(Math.sqrt(v)), sin: v => f(Math.sin(v)), cos: v => f(Math.cos(v)), exp: v => f(Math.exp(v)),
      bearing: (x, z) => f(Math.atan2(z, x)), wrap: v => f(v - Math.round(v)),
    }
    for (const look of [0, 2, 3, 6]) for (const storm of [0, 0.7]) {
      const fields = { ...runSteps(layersOf(look).fields!()), storm }, slots = slotsOf(fields.systems), carry = { x: 0.618, z: 0.273 }, cpu = new Uint8Array(4)
      const { landA: a, landB: b, plume: p } = fields, share = (v: number) => f(v / 255)
      for (let c = 0; c < CELLS * CELLS; c += 7) {
        const ix = c % CELLS, iz = Math.floor(c / CELLS), o = c * 4
        const t = mixWeather(CARD, {
          between: share(a[o]), field: share(a[o + 1]), up: share(a[o + 2]), windward: share(a[o + 3]),
          shadow: share(b[o]), kind: share(b[o + 1]), moisture: share(b[o + 2]), feed: share(b[o + 3]), plumeCover: share(p[o]), plumeTower: share(p[o + 1]),
        }, systemsAt(CARD, slots, f(f((ix + 0.5) / CELLS) - f(carry.x)), f(f((iz + 0.5) / CELLS) - f(carry.z))), f(fields.strength), f(storm))
        mixCell(fields, ix, iz, carry, cpu, 0)
        const card = [t.coverage, t.kind, t.moisture, t.lift].map(v => Math.round(v * 255)), wrong = card.findIndex((v, k) => !(Math.abs(v - cpu[k]) <= 1))
        if (wrong >= 0) throw new Error(`look ${look}, storm ${storm}, cell ${ix} ${iz}: the card draws ${card}, the CPU ${cpu}`)
      }
    }
  })

  it('are worked out in plain numbers as the formula has them, to the bit', () => {
    let r = 7
    const next = () => (r = Math.imul(r, 48271) >>> 0 & 0x7fffffff) / 0x7fffffff, some = () => next() < 0.15 ? 0 : next() > 0.9 ? 1 : next()
    const out = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
    for (let i = 0; i < 4000; i++) {
      const land = { between: some(), field: some(), up: some(), windward: some(), shadow: some(), kind: some(), moisture: some(), feed: some(), plumeCover: some(), plumeTower: some() }
      const systems = { cover: some(), clear: some(), tower: some() }, plume = some(), storm = some()
      expect(mixNumbers(land, systems, plume, storm, out)).toEqual(mixWeather(NUMBERS, land, systems, plume, storm))
    }
    // Every input at one end of its range or the other, in every combination: where the formula's own limits meet.
    const ends = (bits: number, i: number) => bits >> i & 1
    for (let b = 0; b < 1 << 15; b++) {
      const land = { between: ends(b, 0), field: ends(b, 1), up: ends(b, 2), windward: ends(b, 3), shadow: ends(b, 4), kind: ends(b, 5), moisture: ends(b, 6), feed: ends(b, 7), plumeCover: ends(b, 8), plumeTower: ends(b, 9) }
      const systems = { cover: ends(b, 10), clear: ends(b, 11), tower: ends(b, 12) }, plume = ends(b, 13), storm = ends(b, 14)
      const is = mixNumbers(land, systems, plume, storm, out), was = mixWeather(NUMBERS, land, systems, plume, storm)
      for (const k of ['coverage', 'kind', 'moisture', 'lift'] as const) if (!Object.is(is[k], was[k])) throw new Error(`${k} at ends ${b.toString(2)}: ${is[k]} for ${was[k]}`)
    }
  })

  it('are the same systems written for a shader as for a map', () => {
    for (const look of LOOKS) for (const seed of [7, 4242, 894493]) {
      const systems = { ...placeSystems(seed, look), plume: null }, slots = slotsOf(systems)
      for (let i = 0; i < 300; i++) {
        const x = (i * 0.137) % 1, z = (i * 0.311) % 1, a = sampleSystems(systems, x, z, undefined, 0.41, 0.77), b = systemsAt(NUMBERS, slots, x - 0.41, z - 0.77)
        for (const k of ['cover', 'clear', 'tower'] as const) if (!(Math.abs(b[k] - a[k]) < 5e-7)) throw new Error(`${k}, look ${look}, seed ${seed}: ${b[k]} for ${a[k]}`)
      }
    }
  })

  it('show a late joiner what everyone else sees', () => {
    // As fast as they go, for the longest way behind them and the most layouts, under the cells that rain hardest.
    const early = join(T0, 6, 8), { leg } = early.m, [table] = early.m.columns, span = KEY_METRES * SOAK_KEYS / 8, edge = Math.ceil((T0 + 80) / span) * span
    let t = T0
    // Where one layout gives way to the next it is one of the two that shows, and between them a mix.
    for (const [end, where] of [[edge, 'on the edge of a layout'], [edge + span * 0.4, 'between two']] as const) {
      for (; t < end; t += 0.125) { early.m.advance(t, Infinity, early.copy); if (early.m.lost) throw new Error(`lost ${t - T0} s on`) }
      for (let i = 0; i < 5; i++) early.m.advance(end, Infinity, early.copy)
      const late = join(end, 6, 8)
      expect({ ...early.m.carry }).toEqual({ ...late.m.carry })
      expect(same(early.copy, late.copy), `the sky, ${where}`).toBe(true)
      expect(same(early.m.soak.data, late.m.soak.data), `the soak, ${where}`).toBe(true)
    }
    // And the table that bounds their columns is still the one they came with: nobody has to read it again.
    expect(early.m.columns[0]).toBe(table); expect(early.m.columns[1]).toBe(table); expect(early.m.leg).toBe(leg)
  })

  it('never step the sky, and leave the land its lift', () => {
    const heading = 0.7, round = SIZE / Math.cos(heading), over = SIZE / Math.sin(heading)
    for (const look of [0, 3, 6]) {
      const fields = runSteps(layersOf(look).fields!()), at = (metres: number) => sky(fields, carriedTo(metres, heading, SIZE, CELLS, { x: 0, z: 0 }), 3)
      // Two metres at a time: half a second at 4 m/s. Through both of the tile's edges as well.
      for (const from of [T0 * 4, round * 1e6 - 20, over * 1e6 - 20]) {
        const first = at(from)
        let before = first, most = 0
        for (let metres = from + 2; metres <= from + 40; metres += 2) {
          const now = at(metres)
          most = Math.max(most, apart(now, before)); before = now
        }
        // A tenth of the whole range at once would be seen.
        expect(most, `look ${look}`).toBeLessThan(26)
        expect(before.every((v, i) => i % 4 !== 3 || v === first[i]), `the lift, look ${look}`).toBe(true)
        expect(same(before, first)).toBe(false)
      }
    }
  })

  it('do one thing a frame beside the sky: copy it, or renew the mist and the soak, or work at the layout ahead', () => {
    const { m, copy } = join(T0)
    let worked = 0, renewals = 0, copies = 0
    for (let t = T0; t < T0 + 40; t += 1 / 64) {
      const slices = m.tally.slices, revision = m.mistRevision, went = m.advance(t, 1, copy), did = m.tally.slices - slices
      const renewed = m.mistRevision !== revision
      expect(Number(went === 'copied') + Number(renewed) + Number(did > 0)).toBeLessThanOrEqual(1)
      worked += did; renewals += Number(renewed); copies += Number(went === 'copied')
    }
    expect(worked).toBeGreaterThan(0); expect(renewals).toBeGreaterThan(0); expect(copies).toBeGreaterThan(0)
  })

  it('hand over one table that bounds every column they can ever show, so no cloud is cut off at its base or top', () => {
    /** The slab of the pairs in a table, each pair as two cells: its least lift and its most. */
    const slab = ({ least, most }: ColumnTable, spread: number, weather: number) => {
      const cells: number[] = []
      for (let p = 0; p < 65536; p++) if (least[p] <= most[p]) cells.push(0, p >> 8, p & 255, least[p], 0, p >> 8, p & 255, most[p])
      return columnExtremes(cells, spread, 0.5, weather)
    }
    // Tall cloud over ground from bone dry to sodden, where a top rises and falls again with the moisture.
    const wet = 32, row = (of: (x: number, z: number) => [number, number, number, number]) => Uint8Array.from({ length: wet * wet * 4 }, (_, i) => of((i >> 2) % wet, Math.floor((i >> 2) / wet))[i & 3])
    const made: WeatherFields = {
      cells: wet, landA: row((_, z) => [128, 128, z * 4, 0]), landB: row(x => [0, 230, x * 8, 0]), plume: new Uint8Array(wet * wet * 4), strength: 0, storm: 0,
      systems: { ...placeSystems(7, 6), plume: null },
    }
    const all: [string, WeatherFields][] = LOOKS.map(look => [`look ${look}`, runSteps(layersOf(look).fields!())])
    all.push(['tall and wet', made])
    for (const [name, fields] of [...all, ...all.filter((_, i) => i % 3 === 0).map(([name, f]): [string, WeatherFields] => [`${name}, stormy`, { ...f, storm: 1 }])]) {
      // With both sliders full the columns differ most: what is cut off at any other setting is cut off by more here.
      const [base, top] = slab(runSteps(columnSteps(fields)), 1, 1)
      for (let i = 0; i < 5; i++) {
        const [low, high] = columnExtremes(sky(fields, { x: (i * 0.381) % 1, z: (i * 0.727) % 1 }), 1, 0.5, 1)
        expect(low + EXTREME_MARGIN, `base, ${name}`).toBeGreaterThanOrEqual(base)
        expect(high - EXTREME_MARGIN, `top, ${name}`).toBeLessThanOrEqual(top)
      }
    }
  })

  it('are carried whole, and leave a plume on its peak', () => {
    const still = placeSystems(7, 6), a = { cover: 0, clear: 0, tower: 0, background: 0 }, b = { ...a }
    const smoking = { ...still, lows: [], highs: [], fronts: [], cells: [], plume: { x: 0.3, z: 0.6, strength: 1, cos: 1, sin: 0 } }
    for (let i = 0; i < 200; i++) {
      const x = (i * 0.137) % 1, z = (i * 0.311) % 1
      sampleSystems(still, x, z, a); sampleSystems(still, x + 0.41, z + 0.77, b, 0.41, 0.77)
      for (const k of ['cover', 'clear', 'tower'] as const) expect(b[k]).toBeCloseTo(a[k], 9)
      expect({ ...sampleSystems(smoking, x, z, b, 0.41, 0.77) }).toEqual({ ...sampleSystems(smoking, x, z, a) })
    }
  })

  it('answer for one place at any time what the whole sky shows there then', () => {
    const now = join(T0), then = join(T0 + 47.5).m, later = sky(then.fields, then.carry), out = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
    for (let i = 0; i < 200; i++) {
      const cx = (i * 37) % CELLS, cz = (i * 53) % CELLS, x = ((cx + 0.5) / CELLS - 0.5) * SIZE, z = ((cz + 0.5) / CELLS - 0.5) * SIZE
      now.m.sampleAt(x, z, T0 + 47.5, out)
      const o = (cz * CELLS + cx) * 4
      ;[out.coverage, out.kind, out.moisture, out.lift].forEach((v, k) => expect(v * 255).toBeCloseTo(later[o + k], 3))
    }
  })

  it('never answer with ground that is out of date, on a device too slow to keep up', () => {
    const other = join(T0 + 40).m, held = [0, 0]
    // The soak lies between two layouts two legs apart: begin in the first of its legs, and in the second.
    for (const from of [T0, T0 + 12]) {
      const { m, copy } = join(from)
      for (let t = from; t < from + 48; t += 1.5) {
        // No time for the next layout, ever.
        m.advance(t, 0, copy)
        held[Number(m.shows(t))]++
        for (let i = 0; i < 40; i++) {
          const x = ((i * 23 % m.soak.cells + 0.5) / m.soak.cells - 0.5) * SIZE, z = ((i * 41 % m.soak.cells + 0.5) / m.soak.cells - 0.5) * SIZE
          const here = m.shows(t) ? sampleWeatherMap(m.soak, x, z).coverage : m.soakAt(x, z, t)
          expect(Math.abs(here - other.soakAt(x, z, t)), `at ${x.toFixed()}, ${z.toFixed()}, ${t - from} s on`).toBeLessThan(0.001)
        }
      }
    }
    expect(held[1], 'the shown ground was never the answer').toBeGreaterThan(0)
    expect(held[0], 'the device never fell behind').toBeGreaterThan(0)
  })

  it('wet the ground behind the rain and leave it wet after', () => {
    const w = join(T0)
    let wetter = 0, drier = 0
    for (const { m } of [w, join(T0, 3)]) {
      const data = sky(m.fields, m.carry)
      for (let i = 0; i < m.soak.data.length; i += 4) {
        const c = i / 4, ix = c % m.soak.cells, iz = (c - ix) / m.soak.cells, at = (iz * 2 + 1) * CELLS + ix * 2 + 1, o = at * 4
        const rain = mapRain(data[o] / 255, data[o + 1] / 255, data[o + 2] / 255), held = m.soak.data[i] / 255
        wetter = Math.max(wetter, held - rain); drier = Math.max(drier, rain - held)
      }
    }
    // Somewhere the rain has gone and the ground is wet; somewhere it has come and the ground is not yet.
    expect(wetter).toBeGreaterThan(0.1); expect(drier).toBeGreaterThan(0.1)
    // And no place gets wet or dries in a moment.
    let last = w.m.soakAt(300, -200, T0)
    for (let t = T0 + 2; t < T0 + 240; t += 2) { const held = w.m.soakAt(300, -200, t); expect(Math.abs(held - last)).toBeLessThan(0.1); expect(held).toBeGreaterThanOrEqual(0); expect(held).toBeLessThanOrEqual(1); last = held }
  })

  it('wet the ground with the rain the cloud over it let fall, under cap cloud', () => {
    weatherCapCloud.value = 0.3
    const cover = 0.3, rule = { cover, liftShare: liftShare(0.3, cover), local: 1 }
    const deck = { ...rule, planetCover: 0.3, amount: 1, usualKind: 0.5, spread: 1, base: 300, thickness: 160 }
    // Ground that wets and dries at once holds the rain of the moment, where a layout of the soak falls on it.
    const span = KEY_METRES * SOAK_KEYS / 4, t = Math.ceil(T0 / span) * span
    let fell = 0
    for (const look of [2, 6]) {
      const { m } = join(t, look, 4, { wetting: 0.01, drying: 0.01, rule, storm: 1 }), n = m.soak.cells
      for (let i = 0; i < n * n; i += 7) {
        const ix = i % n, iz = (i - ix) / n, place = (c: number) => ((c * 2 + 1.5) / CELLS - 0.5) * SIZE
        const rain = weatherColumn(m.sampleAt(place(ix), place(iz), t, { coverage: 0, kind: 0, moisture: 0, lift: 0 }), deck).rain
        expect(Math.abs(m.soakAt(((ix + 0.5) / n - 0.5) * SIZE, ((iz + 0.5) / n - 0.5) * SIZE, t) - rain)).toBeLessThan(0.51 / 255)
        fell = Math.max(fell, rain)
      }
    }
    expect(fell).toBeGreaterThan(0.1)
  })
})

/** A renderer that only notes what it is asked to draw, and into what. */
function notebook() {
  const drawn: { target: { texture: unknown } | null; material: Material }[] = []
  let target: { texture: unknown } | null = null
  const nothing = () => null
  return {
    drawn,
    renderer: {
      autoClear: true, getRenderTarget: () => target, setRenderTarget(t: typeof target) { target = t }, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      getRenderObjectFunction: nothing, setRenderObjectFunction: nothing, getPixelRatio: () => 1, setPixelRatio: nothing, getMRT: nothing, setMRT: nothing,
      getClearColor: (c: unknown) => c, getClearAlpha: () => 1, setClearColor: nothing, getScissorTest: () => false, setScissorTest: nothing,
      render(quad: QuadMesh) { drawn.push({ target, material: quad.material as Material }) },
    } as unknown as WebGPURenderer,
  }
}
/** A material's fragment shader as a backend would be handed it. */
function shaderOf(material: NodeMaterial, Builder: typeof WGSLNodeBuilder | typeof GLSLNodeBuilder): string {
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined }); Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  const builder = new Builder(new QuadMesh(material), renderer) as unknown as { camera: PerspectiveCamera; scene: Scene; build(): void; fragmentShader: string }
  builder.camera = new PerspectiveCamera(); builder.scene = new Scene()
  builder.build()
  return builder.fragmentShader
}

describe('the pass', () => {
  it('is one shader on each backend, whatever world it draws, and reads three maps of the land', () => {
    const pass = createWeatherPass(CELLS), { renderer, drawn } = notebook()
    pass.discover(renderer)
    const material = drawn[0].material as NodeMaterial, worlds = [0, 6].map(look => join(T0, look).m)
    for (const [Builder, reads] of [[WGSLNodeBuilder, /textureSampleLevel\s*\(/g], [GLSLNodeBuilder, /\btextureLod\s*\(/g]] as const) {
      const before = shaderOf(material, Builder)
      expect(before.match(reads)).toHaveLength(3)
      for (const m of worlds) { pass.load(m); expect(shaderOf(material, Builder)).toBe(before) }
    }
    pass.dispose()
  })

  // A step too long is a sky that stands still and jumps, and one too short is a pass nobody saved.
  it('is drawn in steps as long as was asked for, on a slow device as on a fast one, and over the tile\'s edge', () => {
    const pass = createWeatherPass(CELLS), { renderer, drawn } = notebook(), weather = { fields: runSteps(layersOf(6).fields!()), carry: { x: 0, z: 0 } }
    const heading = 0.7, cell = SIZE / CELLS, fine = cell / CARRY_STEPS, round = SIZE / Math.cos(heading), edge = Math.round(T0 * 4 / round) * round
    for (const often of [64, 16, 8, 4]) for (const move of [0.05, 0.4]) {
      let shortest = Infinity, longest = 0, last = edge - 2 * cell
      const go = (metres: number) => { const was = drawn.length; carriedTo(metres, heading, SIZE, CELLS, weather.carry); pass.draw(renderer, often); return drawn.length > was }
      pass.load(weather)
      expect(go(last)).toBe(true)
      for (let metres = last + move; metres < edge + 2 * cell; metres += move) {
        if (go(metres)) { shortest = Math.min(shortest, metres - last); last = metres }
        longest = Math.max(longest, metres - last)
      }
      // The systems themselves go in whole fine steps, so either may be out by one.
      expect(longest, `${often} a cell, ${move} m a frame`).toBeLessThan(cell / often + fine)
      expect(shortest, `${often} a cell, ${move} m a frame`).toBeGreaterThan(cell / often - fine)
    }
    pass.dispose()
  })

  // On WebGL 2 a target lies upside down in memory. Three.js turns the read by what is bound, so one shader serves both.
  it('is read the right way up on WebGL 2, and so are the bytes it takes the place of', () => {
    const pass = createWeatherPass(CELLS), node = texture(new DataTexture(new Uint8Array(4), 1, 1)) as unknown as { value: unknown; _flipYUniform: { value: boolean; update(frame: object): void } | null; sample(at: unknown): unknown }
    const material = new NodeMaterial()
    material.fragmentNode = node.sample(uv()) as never
    shaderOf(material, GLSLNodeBuilder)
    // Three.js asks first whether it is a browser's bitmap, which Node has never heard of.
    vi.stubGlobal('ImageBitmap', class {})
    const turned = (value: unknown) => { node.value = value; node._flipYUniform!.update({}); return node._flipYUniform!.value }
    expect(turned(pass.texture)).toBe(true)
    expect(turned(new DataTexture(new Uint8Array(4), 1, 1))).toBe(false)
    vi.unstubAllGlobals()
    pass.dispose(); material.dispose()
  })
})

describe('the map in play while they travel', () => {
  const room = { now: T0 }
  setWeatherClock(() => room.now)
  // With the timer still, a frame's work is counted in slices: the same run on a busy machine as on a quiet one.
  beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(5) })
  /** The coarse map holds all of this as the fine one does, in a quarter of the cells. */
  function enter(ground = false) {
    const wm = createWeatherMap(hills, () => WEATHER_MAP_COARSE_CELLS), fog: { map: FogMap; refreshMap(): void } = { map: buildFogMap(hills, 0, 7, 64), refreshMap() {} }, bridge = createFogCloudBridge(fog, wm)
    bridge.update()
    const frame = (dt: number) => { room.now += dt; wm.move(room.now); wm.step(); bridge.update() }
    /** Play on until the build that was just asked for is in place, with the clock stopped if `dt` is 0. */
    const settle = (dt = 1 / 64) => { frame(dt); expect(wm.building).toBe(true); until(() => { frame(dt); return !wm.building }) }
    // Somebody draws wet ground here, and has the rain of the past laid out.
    if (ground) { wm.soak(); settle(0) }
    return { wm, fog, frame, settle, play(seconds: number) { for (let i = 0; i < seconds * 64; i++) frame(1 / 64) } }
  }
  type Entered = ReturnType<typeof enter>
  const expectSame = (a: Entered, b: Entered, ground = true) => {
    expect({ ...a.wm.moving!.carry }).toEqual({ ...b.wm.moving!.carry })
    expect(same(sky(a.wm.moving!.fields, a.wm.moving!.carry, 5), sky(b.wm.moving!.fields, b.wm.moving!.carry, 5)), 'cloud').toBe(true)
    expect(same(a.wm.map.data, b.wm.map.data), 'the copy').toBe(true)
    expect(same(a.fog.map.data, b.fog.map.data), 'fog and mist').toBe(true)
    if (!ground) return
    expect(a.wm.moving!.shows(room.now), 'the soak is laid out').toBe(true)
    expect(same(a.wm.soak().image.data as Uint8Array, b.wm.soak().image.data as Uint8Array), 'soak').toBe(true)
  }

  it('moves the sky and nothing else, through a slow frame too, and a newcomer sees the same sky, mist and wet ground', () => {
    room.now = T0; set(weatherSynoptic, 1); set(postCloudFogBridge, 1); set(weatherSystemSpeed, 4)
    // One who draws it seldom stands in the same weather as one who draws every step.
    set(weatherPictureSteps, 16)
    const a = enter(true), { version, layout, texture: drawn } = a.wm, before = sky(a.wm.moving!.fields, a.wm.moving!.carry, 5)
    a.play(10); a.frame(1); a.play(13)
    expect([a.wm.version, a.wm.layout]).toEqual([version, layout])
    expect(a.wm.texture).toBe(drawn)
    expect(same(sky(a.wm.moving!.fields, a.wm.moving!.carry, 5), before)).toBe(false)
    for (let i = 0; i < 4; i++) a.frame(0)
    set(weatherPictureSteps, 64)
    const b = enter(true)
    expectSame(a, b)
    a.wm.dispose(); b.wm.dispose()
  })

  it('counts another moment as other weather, once, and comes out where the clock is', () => {
    room.now = T0; set(weatherSynoptic, 1); set(weatherSystemSpeed, 4)
    const a = enter(true), layout = a.wm.layout
    a.play(1); a.frame(601)
    expect(a.wm.layout).toBe(layout + 1)
    a.settle()
    a.play(2)
    for (let i = 0; i < 4; i++) a.frame(0)
    expect(a.wm.layout).toBe(layout + 1)
    const b = enter(true)
    expectSame(a, b)
    a.wm.dispose(); b.wm.dispose()
  })

  // Half a minute of a sky that stands still after somebody has sent it on its way, or fog that goes out and comes back.
  it('puts the sky up first when they are sent on their way, and leaves the mist as it is until theirs is made', () => {
    room.now = T0; set(weatherSynoptic, 1); set(postCloudFogBridge, 1)
    const a = enter(), before = a.fog.map.data.slice()
    set(weatherSystemSpeed, 4); a.settle()
    const { carry } = a.wm.moving!, from = { ...carry }
    a.frame(1)
    expect(a.wm.moving!.mist, 'the sky waited for its mist').toBe(undefined)
    expect({ ...carry }).not.toEqual(from)
    expect(same(a.fog.map.data, before), 'the mist that was there').toBe(true)
    a.play(5)
    for (let i = 0; i < 4; i++) a.frame(0)
    expect(same(a.fog.map.data, before)).toBe(false)
    const b = enter()
    expectSame(a, b, false)
    a.wm.dispose(); b.wm.dispose()
  })

  // Rain nobody reads kept the sky waiting and stopped the mist at every touch of a slider. Left out, wet ground must not
  // turn dry for whoever asks after it, or differ from the ground of a player who has it laid out.
  it('lay out the rain of the past only for who reads it, and tell anybody else the same', () => {
    room.now = T0; set(weatherSynoptic, 1); set(weatherSystemSpeed, 4)
    const a = enter()
    a.play(1)
    const { version } = a.wm
    set(weatherDrying, 1200); a.frame(0)
    expect([a.wm.building, a.wm.version], 'nothing is laid out again').toEqual([false, version])
    expect(a.wm.moving!.shows(room.now)).toBe(false)
    const n = a.wm.moving!.soak.cells, places = Array.from({ length: 60 }, (_, i) => [((i * 23 % n + 0.5) / n - 0.5) * SIZE, ((i * 41 % n + 0.5) / n - 0.5) * SIZE])
    const told = places.map(([x, z]) => a.wm.moving!.soakAt(x, z, room.now))
    expect(Math.max(...told)).toBeGreaterThan(0.1)
    a.wm.soak(); a.settle(0)
    const m = a.wm.moving!
    expect(m.shows(room.now)).toBe(true)
    places.forEach(([x, z], i) => expect(Math.abs(sampleWeatherMap(m.soak, x, z).coverage - told[i]), `at ${x}, ${z}`).toBeLessThan(0.001))
    // Now that it is read, another time to dry is other ground.
    set(weatherDrying, 240); a.settle(0)
    a.wm.dispose()
  })

  // Laid out at once it is two maps and some thirty of past rain in one frame: a freeze for every tick of a slider.
  it('is never laid out whole in a frame of play, whichever weather setting is moved', () => {
    room.now = T0; set(weatherSynoptic, 1); set(weatherSystemSpeed, 4)
    const a = enter()
    for (const change of [() => set(weatherOrographic, 0.5), () => set(weatherSystemSpeed, 5), () => set(weatherCapCloud, 0.3), () => set(weatherSynoptic, 0)]) {
      const { version } = a.wm
      change()
      a.frame(1 / 64)
      expect([a.wm.building, a.wm.version]).toEqual([true, version])
      a.settle()
      expect(a.wm.version).toBe(version + 1)
    }
    expect(a.wm.moving).toBe(null)
    a.wm.dispose()
  })

  it('brings a storm\'s own cloud with it when that is on, and no fog', () => {
    room.now = T0; set(weatherSynoptic, 1); set(postCloudFogBridge, 1); set(weatherSystemSpeed, 4); set(weatherCapCloud, 0.3)
    const a = enter(true), lifts = (w: Entered) => w.wm.map.data.filter((_, i) => i % 4 === 3), land = lifts(a), mist = a.fog.map.data.slice(), { layout } = a.wm
    // Turned on in play it is laid out a slice at a time and is other weather once. The clock stands, so nothing but the storm is new.
    set(weatherStormCloud, 1); a.settle(0)
    for (let i = 0; i < 4; i++) a.frame(0)
    const stormy = lifts(a)
    expect(a.wm.layout).toBe(layout + 1)
    expect(same(a.fog.map.data, mist), 'the mist').toBe(true)
    expect(stormy.every((v, i) => v >= land[i])).toBe(true)
    expect(Math.max(...stormy.map((v, i) => v - land[i]))).toBeGreaterThan(100)
    // And it is what a newcomer sees.
    const b = enter(true)
    expectSame(a, b)
    a.wm.dispose(); b.wm.dispose()
  })

  it('takes up and gives back the fog\'s share as it goes, and is the still weather again when turned off', () => {
    room.now = T0; set(weatherSynoptic, 1); set(postCloudFogBridge, 1)
    const a = enter(), still = a.wm.map.data.slice(), mist = a.fog.map.data.slice(), bytes = a.wm.texture
    set(weatherSystemSpeed, 4)
    a.settle(); a.play(3)
    set(postCloudFogBridge, 0)
    a.settle(); a.play(3)
    expect(a.fog.map.data.every((v, i) => i % 4 !== 3 || v === 0)).toBe(true)
    set(postCloudFogBridge, 1); set(weatherSystemSpeed, 0)
    a.settle(); a.frame(1 / 64)
    expect(a.wm.moving).toBe(null)
    expect(a.wm.texture).toBe(bytes)
    expect(same(a.wm.map.data, still)).toBe(true)
    expect(same(a.fog.map.data, mist)).toBe(true)
    a.wm.dispose()
  })

  it('has no pass while they stand still, builds one before there is weather for it, and draws only as they go on', () => {
    room.now = T0; set(weatherSynoptic, 1)
    const a = enter(), { drawn, renderer } = notebook(), bytes = a.wm.texture
    a.frame(1 / 64); a.wm.discover(renderer); a.wm.draw(renderer)
    expect(drawn).toHaveLength(0)
    // The settings veil adopts the speed and draws the world twice, long before the weather is laid out: the shader is built then.
    set(weatherSystemSpeed, 4)
    a.frame(1 / 64); a.wm.draw(renderer); a.wm.draw(renderer)
    expect(drawn).toHaveLength(1)
    expect(a.wm.building).toBe(true); expect(a.wm.texture).toBe(bytes)
    a.settle()
    expect(a.wm.texture).not.toBe(bytes)
    // Whoever holds the old texture is told, once.
    expect([a.wm.ensureResolution(), a.wm.ensureResolution()]).toEqual([true, false])
    a.wm.draw(renderer); a.wm.draw(renderer)
    expect(drawn).toHaveLength(2)
    expect(drawn[1].target!.texture).toBe(a.wm.texture)
    expect(renderer.getRenderTarget()).toBe(null)
    a.frame(1); a.wm.draw(renderer)
    expect(drawn).toHaveLength(3)
    expect(new Set(drawn.map(d => d.material)).size).toBe(1)
    set(weatherSystemSpeed, 0)
    a.settle(); a.wm.draw(renderer)
    expect(drawn).toHaveLength(3)
    expect(a.wm.texture).toBe(bytes)
    a.wm.dispose()
  })

  it('draws no sky while nothing reads it, and the first frame anything does it is whole and of that moment', () => {
    const { drawn, renderer } = notebook()
    room.now = T0; set(weatherSynoptic, 1); set(weatherSystemSpeed, 4)
    for (const p of READERS) set(p, 0)
    const a = enter()
    /** A frame as the game draws it. Says how often the pass drew. */
    const shown = (dt: number) => { const was = drawn.length; a.frame(dt); a.wm.draw(renderer); return drawn.length - was }
    // The shader is built all the same, once and behind whatever cover the world came up under: no reader waits for it in play.
    a.wm.discover(renderer)
    expect(drawn).toHaveLength(1)
    for (const p of READERS) {
      for (let i = 0; i < 10; i++) expect(shown(1), `nothing reads, before ${p.def.id}`).toBe(0)
      set(p, 1)
      // Read for the first time with no time gone by: only a sky left behind can want drawing.
      expect(shown(0), p.def.id).toBe(1)
      expect(drawn[drawn.length - 1].target!.texture).toBe(a.wm.texture)
      // Asked again it has nothing to do, for the sky it holds is this moment's.
      expect(shown(0), p.def.id).toBe(0)
      expect(shown(1), p.def.id).toBe(1)
      set(p, 0)
    }
    // Laid out anew while nobody looked: the reader still gets the new sky, in the texture it was handed.
    set(weatherOrographic, 0); a.settle(); a.wm.draw(renderer)
    const unread = drawn.length
    a.wm.ensureResolution()
    const held = a.wm.texture
    set(postClouds, 1)
    expect(shown(0)).toBe(1)
    expect(drawn).toHaveLength(unread + 1)
    expect(drawn[unread].target!.texture).toBe(held)
    a.wm.dispose()
  })
})
