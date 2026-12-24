/**
 * How much of the sky each place on the land sees past the land that stands beyond 48 m (issue 954).
 *
 * The land's baked shade (terrain/cavity.ts) knows only the ground within 48 m of a place: a gully is dark, but
 * the floor of a wide gorge takes the same sky light as the ridge above it. This is the rest of the land's part.
 * It is joined to that bake (mixShade), which the ground already reads on every level and device, so the ground's
 * shader, its textures and its reads are the same with this on and off.
 *
 * How well the atlas keeps what this sets out to draw, beside the same joining done at the place itself from 64
 * directions stepped every 2 m: 99 of 100 places on land are within 0.032 of the sky's whole light on Alpine 894493,
 * 0.036 on Volcanic 6 and 0.028 on Archipelago 7, inside the aim of 0.05 (24 December 2026, issue 954). A plain product
 * cut off at the floor missed it on Alpine, at 0.062. The error is fixed in place: it never moves or flickers. These
 * numbers say how well the picture is kept, not how near it is to one look at the whole sky.
 *
 * Worked out from the heights alone, once per terrain, on 256 x 256 cells. For each of 16 directions the grid is
 * crossed once along that direction, keeping only the skyline behind: the points that could still hide some sky.
 * The highest of them as seen from each cell gives the share of the sky that direction keeps, 1 / (1 + slope^2).
 * The planet's curve is taken off the heights along the way, so a far ridge sinks as it does on screen.
 * The sweep is not the same as stepping out from every cell. It was to stay within 0.008 of that and did not: on those
 * three worlds 99 of 100 cells are within 0.020, 0.017 and 0.016, and single cells miss by up to 0.084. It was kept for
 * the end result, which is about as good either way, in a quarter to a third of the time.
 *
 * Plain numbers, no renderer: the terrain worker loads cavity.ts, so nothing here may import three (curve.ts does).
 */
import { defineParam, params, worldLavaAltitude } from '../../../shared/params'
import type { CavityField } from '../terrain/cavity'
import type { TerrainData } from '../terrain/generate'

/**
 * 0 is the shipped land, exactly. Each player's own: it changes only the picture. In the Weather group with every other
 * weather.* setting. A switch is a job in small steps, run behind the settings veil (terrain/ProceduralTerrain.ts `landLight`).
 */
export const lightMap = defineParam<number>({
  id: 'weather.lightMap', label: 'Gorges and valleys lose sky light (preview)', group: 'Weather', scope: 'client',
  default: 0, min: 0, max: 1, step: 1, deferred: true,
})
/** The least sky light that far land may leave a place. A hollow that is darker by itself keeps its own shade. */
export const lightMapFloor = defineParam<number>({
  id: 'weather.lightMapFloor', label: 'Gorge shade: least sky light left', group: 'Weather', scope: 'client',
  default: 0.35, min: 0.35, max: 0.9, step: 0.01, deferred: true,
})
/** 1 measures every place against the world's ordinary ground, so that keeps its light and only what sees less goes darker. */
export const lightMapOpen = defineParam<number>({
  id: 'weather.lightMapOpen', label: 'Gorge shade: ordinary ground keeps its brightness', group: 'Weather', scope: 'client',
  default: 0, min: 0, max: 1, step: 0.05, deferred: true,
})

/** Cells round a place that cavity.ts owns, its widest radius: 48 m on today's 4 m cells. Only land beyond counts here. */
export const SKY_NEAR_CELLS = 12
/** Metres of land taken in behind the first cell of a line. Past this the planet's curve has sunk nearly all of it. */
export const SKY_RANGE = 1024
export const SKY_CELLS = 256
export const SKY_WAYS = 16

export type SkyLand = Pick<TerrainData, 'resolution' | 'heights' | 'cell'>
interface Place { x: number; y: number; z: number }

/**
 * The settings in force: what the land is shaded with, the sea level and the planet's roundness among them. Everything
 * here reads these and never the sliders, so the ground, the cliffs and whatever else keeps a copy always agree.
 * They move only through `takeSkySettings`: when a world is built, and at the first step of a change's job. That step is
 * covered while the settings veil is up; if the veil was given up it is an ordinary frame. A sea that rises or falls in
 * play leaves the shade as it was until the next of those.
 */
interface SkySettings { map: number; floor: number; open: number; sea: number; curve: number }
const chosen = (): SkySettings => ({
  map: lightMap.value, floor: lightMapFloor.value, open: lightMapOpen.value,
  sea: Number(worldLavaAltitude.value) || 0, curve: Number(params.get('world.curve')?.value ?? 0),
})
// One value for the page: it relies on one terrain a page (main.ts builds it once, worlds are swapped inside it). A second would need its own.
let taken: SkySettings | null = null
const inForce = (): SkySettings => taken ??= chosen()
export function takeSkySettings(): void { taken = chosen() }

/** Half the inverse of the planet's drawn radius (curve.ts curveRadius), 0 on a flat world. */
export function skyBend(size: number, curve: number): number {
  return size > 0 && Number.isFinite(size) && curve > 0 && Number.isFinite(curve) ? curve * Math.sqrt(Math.PI) / size : 0
}

/** Heights at the middles of `cells` x `cells` over the wrapping world. Anything not finite reads as 0. */
export function skyGround(data: SkyLand, cells = SKY_CELLS): Float32Array {
  const row = data.resolution, n = row - 1, out = new Float32Array(cells * cells), per = n / cells
  const height = (x: number, z: number) => { const h = data.heights[(z % n) * row + x % n]; return Number.isFinite(h) ? h : 0 }
  for (let j = 0, o = 0; j < cells; j++) {
    const v = (j + 0.5) * per, z = Math.floor(v), fz = v - z
    for (let i = 0; i < cells; i++, o++) {
      const u = (i + 0.5) * per, x = Math.floor(u), fx = u - x
      const a = height(x, z), b = height(x, z + 1)
      const near = a + (height(x + 1, z) - a) * fx
      out[o] = near + (b + (height(x + 1, z + 1) - b) * fx - near) * fz
    }
  }
  return out
}

/** How the lines of one direction of `ways` cross the grid: along the axis it leans most along, one cell at a time and at most one aside. */
function skyWay(way: number, ways: number) {
  const angle = (way + 0.5) / ways * Math.PI * 2, c = Math.cos(angle), s = Math.sin(angle)
  const alongX = Math.abs(c) >= Math.abs(s), lead = alongX ? c : s
  return { alongX, side: (alongX ? s : c) / Math.abs(lead), toward: lead > 0 ? 1 : -1 }
}
/** Lines `from` to `to` of one direction: what each point of a line sees of the sky that way, into `seen`. Land nearer than `near` metres is left out. `n` is a power of two. */
export function sweepSkyWay(ground: Float32Array, n: number, size: number, near: number, way: number, ways: number, bend: number, sea: number, seen: Float32Array, from: number, to: number): void {
  const m = n - 1, { alongX, side, toward } = skyWay(way, ways)
  const len = size / n * Math.hypot(1, side), gap = Math.max(1, Math.ceil(near / len - 1e-6)), before = Math.min(n, Math.ceil(SKY_RANGE / len)), total = before + n
  const high = new Float64Array(total), skyline = new Int32Array(total)
  for (let line = from; line < to; line++) {
    // The line walks away from what may stand in the way, so everything that can hide the sky is behind it.
    let held = 0
    for (let i = 0; i < total; i++) {
      const k = i - before, a = -toward * k & m, across = line - side * k, b = Math.floor(across), f = across - b
      const o0 = alongX ? (b & m) * n + a : a * n + (b & m), o1 = alongX ? (b + 1 & m) * n + a : a * n + (b + 1 & m)
      const h = ground[o0] + (ground[o1] - ground[o0]) * f, along = i * len, curve = bend * along * along
      // Less the planet's curve along the line, so that a straight line of sight stays straight.
      high[i] = h - curve
      // The point now `near` behind joins the skyline, and drops the points it hides from everywhere ahead.
      const q = i - gap
      if (q >= 0) {
        while (held > 1) {
          const p1 = skyline[held - 1], p0 = skyline[held - 2]
          if ((high[p1] - high[p0]) * (q - p1) > (high[q] - high[p1]) * (p1 - p0)) break
          held--
        }
        skyline[held++] = q
      }
      if (k < 0) continue
      // Along a skyline the slope seen from here rises to one highest point and falls again: halve the way to it.
      const eye = Math.max(h, sea) - curve
      let lo = 0, hi = held - 1
      while (lo < hi) {
        const mid = lo + hi + 1 >> 1, p1 = skyline[mid], p0 = skyline[mid - 1]
        if ((high[p1] - eye) * (i - p0) >= (high[p0] - eye) * (i - p1)) lo = mid; else hi = mid - 1
      }
      const slope = held ? (high[skyline[lo]] - eye) / ((i - skyline[lo]) * len) - 2 * bend * along : 0
      seen[k * n + line] = slope > 0 ? 1 / (1 + slope * slope) : 1
    }
  }
}
/** Adds one direction's part of each cell's share of the sky to `out`. Its lines slant across the grid: each cell takes its share of the two that pass it. */
export function addSkyWay(seen: Float32Array, n: number, way: number, ways: number, out: Float32Array): void {
  const m = n - 1, { alongX, side, toward } = skyWay(way, ways)
  for (let k = 0; k < n; k++) {
    const a = -toward * k & m, row = k * n
    for (let j = 0; j < n; j++) {
      const l = j + side * k, l0 = Math.floor(l), v0 = seen[row + (l0 & m)]
      out[alongX ? j * n + a : a * n + j] += (v0 + (seen[row + (l0 + 1 & m)] - v0) * (l - l0)) / ways
    }
  }
}

interface WideSky { size: number; near: number; bend: number; sea: number; ground: Float32Array; share: Float32Array; done: number; ordinary: number }
/** One per height array, like cavity.ts's own cache, made again for another sea level or roundness. */
const WIDE = new WeakMap<object, WideSky>()

/** Whether the ground takes the wider sky at all. */
export const wideSkyOn = (): boolean => inForce().map > 0.5

/** This land's wider sky as far as it is worked out, or undefined with none for the settings in force. */
function begunAlready(data: SkyLand): WideSky | undefined {
  const wide = WIDE.get(data.heights)
  return wide && wide.sea === inForce().sea && wide.bend === skyBend(wide.size, inForce().curve) ? wide : undefined
}
function begun(data: SkyLand): WideSky {
  let wide = begunAlready(data)
  if (!wide) {
    const size = (data.resolution - 1) * data.cell, { sea, curve } = inForce()
    wide = { size, near: SKY_NEAR_CELLS * data.cell, bend: skyBend(size, curve), sea, ground: skyGround(data), share: new Float32Array(SKY_CELLS * SKY_CELLS), done: 0, ordinary: 1 }
    WIDE.set(data.heights, wide)
  }
  return wide
}
/** The next direction, a quarter of its lines a step. */
function* sweepNext(wide: WideSky): Generator<void> {
  const way = wide.done, { ground } = wide, seen = new Float32Array(SKY_CELLS * SKY_CELLS), quarter = SKY_CELLS / 4
  for (let from = 0; from < SKY_CELLS; from += quarter) {
    if (from) yield
    // Somebody who could not wait may have done this direction between two steps: it counts once.
    if (wide.done !== way) return
    sweepSkyWay(ground, SKY_CELLS, wide.size, wide.near, way, SKY_WAYS, wide.bend, wide.sea, seen, from, from + quarter)
  }
  addSkyWay(seen, SKY_CELLS, way, SKY_WAYS, wide.share)
  if (++wide.done < SKY_WAYS) return
  wide.ordinary = ordinaryShare(wide.share, wide.ground, wide.sea)
}
/** The share of the sky that half of a world's dry land has at least: 1 with no land. */
export function ordinaryShare(share: Float32Array, ground: Float32Array, sea: number): number {
  const steps = 512, count = new Uint32Array(steps + 1)
  let land = 0
  for (let i = 0; i < share.length; i++) if (ground[i] > sea) { count[Math.round(Math.min(1, Math.max(0, share[i])) * steps)]++; land++ }
  if (!land) return 1
  let above = 0, at = steps
  for (; at > 0; at--) { above += count[at]; if (above * 2 >= land) break }
  return Math.max(0.05, at / steps)
}

/** Work this land's wider sky out, a quarter of a direction a step. Nothing to do with the setting off, or when it is known already. */
export function* skySteps(data: SkyLand): Generator<void> {
  if (!wideSkyOn()) return
  const wide = begun(data)
  while (wide.done < SKY_WAYS) { yield* sweepNext(wide); yield }
}
/** All of it at once. */
export function finishWideSky(data: SkyLand): void {
  for (const _ of skySteps(data)) { /* each step does its own work */ }
}
/** The share of the sky each of SKY_CELLS x SKY_CELLS cells keeps, or null until it is worked out. */
export function wideSky(data: SkyLand): Float32Array | null {
  const wide = begunAlready(data)
  return wide && wide.done === SKY_WAYS ? wide.share : null
}

/** A place's share between the cell middles, wrapping. `u` and `v` run from 0 to SKY_CELLS across the world. */
export function readSky(share: Float32Array, u: number, v: number): number {
  const m = SKY_CELLS - 1, x = Math.floor(u - 0.5), z = Math.floor(v - 0.5), fx = u - 0.5 - x, fz = v - 0.5 - z
  const r0 = (z & m) * SKY_CELLS, r1 = (z + 1 & m) * SKY_CELLS, x0 = x & m, x1 = x + 1 & m
  const near = share[r0 + x0] + (share[r0 + x1] - share[r0 + x0]) * fx
  return near + (share[r1 + x0] + (share[r1 + x1] - share[r1 + x0]) * fx - near) * fz
}
/**
 * The near and the wider shade as one: the one place their look together is decided. Each is taken as a share of the
 * light above `floor`, and those are multiplied, so the floor is reached only where one of them reaches it alone. (A
 * plain product cut off at the floor leaves flat dark patches.) A place that is darker than `floor` by itself is its own
 * floor. So nothing is ever brighter than `near`, and with the whole wide sky open it is exactly `near`.
 */
export function mixShade(near: number, wide: number, floor: number): number {
  if (wide >= 1) return near
  const least = Math.min(near, floor)
  return least + (near - least) * (Math.max(wide, least) - least) / (1 - least)
}
/** A wider share as the settings want it: against the whole sky, or against the world's ordinary ground. */
const against = (share: number, ordinary: number, open: number): number => Math.min(1, share / (1 + (ordinary - 1) * open))

/** Half of one stored step either way, in a fixed pattern that is even over any few cells (the R2 sequence). */
const pattern = (i: number, j: number): number => { const v = i * 0.7548776662466927 + j * 0.5698402909980532; return v - Math.floor(v) - 0.5 }

const MIXED = new WeakMap<CavityField, { field: CavityField; share: Float32Array; floor: number; open: number }>()
/** The kept copy of a bake with `share` in it, if it was made with the settings in force. */
function mixedAlready(bake: CavityField, share: Float32Array): CavityField | undefined {
  const known = MIXED.get(bake)
  return known && known.share === share && known.floor === inForce().floor && known.open === inForce().open ? known.field : undefined
}
/**
 * The land's baked shade with the wider sky in it, for every cell of the bake. The bake's own field, untouched, with the
 * setting off or until the wider sky is worked out; otherwise one kept copy, made again when a setting has moved.
 */
export function withWideSky(bake: CavityField, data: SkyLand, least: number, levels: number): CavityField {
  for (const _ of mixSteps(bake, data, least, levels)) { /* each step does its own work */ }
  const share = wideSkyOn() ? wideSky(data) : null
  return (share && mixedAlready(bake, share)) ?? bake
}
/**
 * Make that copy, 16 rows a step. Nothing to do when it is kept already or there is no wider sky to put in.
 *
 * The atlas holds the shade in `levels` steps from `least` to 1, about 2 percent of the sky's light each. Over a long
 * smooth slope those would draw faint terraces up to 40 m wide, so the pattern is added first and breaks them up. It is
 * never stronger than what the far land has taken: it fades in from nothing, with no edge, and ground that keeps its
 * whole wide sky is stored exactly as it ships.
 */
export function* mixSteps(bake: CavityField, data: SkyLand, least: number, levels: number): Generator<void> {
  const share = wideSkyOn() ? wideSky(data) : null
  if (!share || mixedAlready(bake, share)) return
  const { floor, open } = inForce(), { n } = bake, ao = new Float32Array(n * n), ordinary = WIDE.get(data.heights)!.ordinary, per = SKY_CELLS / n
  const step = (1 - least) / (levels - 1) * 0.98
  for (let j = 0, o = 0; j < n; j++) {
    if (j && j % 16 === 0) yield
    for (let i = 0; i < n; i++, o++) {
      const near = bake.ao[o], mixed = mixShade(near, against(readSky(share, i * per, j * per), ordinary, open), floor)
      ao[o] = Math.max(least, mixed + pattern(i, j) * Math.min(step, near - mixed))
    }
  }
  MIXED.set(bake, { field: { ...bake, ao }, share, floor, open })
}
/** The same for one place that carries its own copy of the bake (cavity.ts shadeWithSky). Never works the wider sky out. */
export function withWideSkyAt(near: number, data: SkyLand, x: number, z: number): number {
  const share = wideSkyOn() ? wideSky(data) : null
  if (!share || !Number.isFinite(x + z)) return near
  const size = (data.resolution - 1) * data.cell, wide = readSky(share, (x / size + 0.5) * SKY_CELLS, (z / size + 0.5) * SKY_CELLS)
  return mixShade(near, against(wide, WIDE.get(data.heights)!.ordinary, inForce().open), inForce().floor)
}

/** Places along each side of the box and up it where `wideSkyRound` looks at the sky. */
const ROUND = 4, ROUND_UP = 5
/**
 * The wider share for things that stand up out of the ground, such as a piece of cliff: any point of `box`, at its own
 * height. The sweep above knows only the ground, and a face 60 m up sees over some of what hides the sky from its foot,
 * but not over all of it. So the same land is looked at the same 16 ways from a few places in the box and read between
 * them, which on the Alpine cliffs is within 0.03 of a look from the point itself for 19 points in 20. 1 everywhere with
 * the setting off or until the wider sky is worked out.
 */
export function wideSkyRound(data: SkyLand, { min, max }: { min: Place; max: Place }): (x: number, y: number, z: number) => number {
  if (!wideSkyOn() || !wideSky(data)) return () => 1
  const { size, near, bend, ground, ordinary } = WIDE.get(data.heights)!, { floor, open } = inForce()
  const m = SKY_CELLS - 1, per = size / SKY_CELLS, kept = new Float32Array(ROUND * ROUND * ROUND_UP), steepest = new Float64Array(ROUND_UP)
  const wide = max.x - min.x, tall = max.y - min.y, deep = max.z - min.z
  for (let o = 0; o < ROUND * ROUND; o++) {
    const x = min.x + wide * (o % ROUND) / (ROUND - 1), z = min.z + deep * Math.floor(o / ROUND) / (ROUND - 1)
    for (let way = 0; way < SKY_WAYS; way++) {
      const angle = (way + 0.5) / SKY_WAYS * Math.PI * 2, c = Math.cos(angle), s = Math.sin(angle)
      steepest.fill(0)
      // Far land is looked at in longer strides: what hides the sky from there is wider too.
      for (let far = near; far <= SKY_RANGE; far += Math.max(per, far / 8)) {
        const u = ((x + c * far) / size + 0.5) * SKY_CELLS - 0.5, v = ((z + s * far) / size + 0.5) * SKY_CELLS - 0.5
        const i = Math.floor(u), j = Math.floor(v), r0 = (j & m) * SKY_CELLS, r1 = (j + 1 & m) * SKY_CELLS, i0 = i & m, i1 = i + 1 & m
        const a = ground[r0 + i0] + (ground[r0 + i1] - ground[r0 + i0]) * (u - i), b = ground[r1 + i0] + (ground[r1 + i1] - ground[r1 + i0]) * (u - i)
        const h = a + (b - a) * (v - j) - bend * far * far - min.y
        for (let k = 0; k < ROUND_UP; k++) steepest[k] = Math.max(steepest[k], (h - tall * k / (ROUND_UP - 1)) / far)
      }
      for (let k = 0; k < ROUND_UP; k++) kept[k * ROUND * ROUND + o] += 1 / (1 + steepest[k] * steepest[k]) / SKY_WAYS
    }
  }
  /** Which two places a point lies between, and how far along. */
  const between = (v: number, from: number, length: number, places: number): [number, number] => {
    const t = length > 0 ? Math.min(1, Math.max(0, (v - from) / length)) * (places - 1) : 0, i = Math.min(places - 2, Math.floor(t))
    return [i, t - i]
  }
  return (x, y, z) => {
    const [i, fx] = between(x, min.x, wide, ROUND), [j, fz] = between(z, min.z, deep, ROUND), [k, fy] = between(y, min.y, tall, ROUND_UP)
    const row = (o: number) => kept[o] + (kept[o + 1] - kept[o]) * fx, layer = (o: number) => row(o) + (row(o + ROUND) - row(o)) * fz
    const o = (k * ROUND + j) * ROUND + i, low = layer(o)
    return mixShade(1, against(low + (layer(o + ROUND * ROUND) - low) * fy, ordinary, open), floor)
  }
}
