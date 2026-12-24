/**
 * How much of the sky each place on the land sees past the land that stands beyond 48 m (issue 954).
 *
 * The land's baked shade (terrain/cavity.ts) knows only the ground within 48 m of a place: a gully is dark, but
 * the floor of a wide gorge takes the same sky light as the ridge above it. This is the rest of the land's part.
 * It is multiplied into that bake, which the ground already reads on every level and device, so the ground's
 * shader, its textures and its reads are the same with this on and off.
 *
 * How good it is, beside 64 directions stepped every 2 m: 99 of 100 places on land end up within 0.062 of the sky's
 * whole light on Alpine 894493, 0.050 on Volcanic 6 and 0.032 on Archipelago 7. The aim was 0.05, so Alpine misses it
 * (24 December 2026, issue 954). The error is fixed in place: it never moves or flickers.
 *
 * Worked out from the heights alone, once per terrain, on 256 x 256 cells. For each of 16 directions the grid is
 * crossed once along that direction, keeping only the skyline behind: the points that could still hide some sky.
 * The highest of them as seen from each cell gives the share of the sky that direction keeps, 1 / (1 + slope^2).
 * The planet's curve is taken off the heights along the way, so a far ridge sinks as it does on screen.
 *
 * Plain numbers, no renderer: the terrain worker loads cavity.ts, so nothing here may import three (curve.ts does).
 */
import { defineParam, params, worldLavaAltitude } from '../../../shared/params'
import type { CavityField } from '../terrain/cavity'
import type { TerrainData } from '../terrain/generate'

/** 0 is the shipped land, exactly. Each player's own: it changes only the picture. Applied behind the settings veil. */
export const lightMap = defineParam<number>({
  id: 'weather.lightMap', label: 'Gorges and valleys lose sky light (preview)', group: 'Light', scope: 'client',
  default: 0, min: 0, max: 1, step: 1, deferred: true,
})
/** The least sky light the two shades leave together. The atlas cannot hold less than cavity.ts's AO_LEAST, so this only raises it. */
export const lightMapFloor = defineParam<number>({
  id: 'weather.lightMapFloor', label: 'Gorge shade: least sky light left', group: 'Light', scope: 'client',
  default: 0.35, min: 0.35, max: 0.9, step: 0.01,
})
/** 1 measures every place against the world's ordinary ground, so that keeps its light and only what sees less goes darker. */
export const lightMapOpen = defineParam<number>({
  id: 'weather.lightMapOpen', label: 'Gorge shade: ordinary ground keeps its brightness', group: 'Light', scope: 'client',
  default: 0, min: 0, max: 1, step: 0.05,
})

/** Metres round a place that cavity.ts owns: its widest radius, 12 cells of 4 m. Only land beyond counts here. */
export const SKY_NEAR = 48
/** Metres of land taken in behind the first cell of a line. Past this the planet's curve has sunk nearly all of it. */
export const SKY_RANGE = 1024
export const SKY_CELLS = 256
export const SKY_WAYS = 16

export type SkyLand = Pick<TerrainData, 'resolution' | 'heights' | 'cell'>

/** Half the inverse of the planet's drawn radius (curve.ts curveRadius), 0 on a flat world. */
export function skyBend(size: number, curve = Number(params.get('world.curve')?.value ?? 0)): number {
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

/** One direction of `ways`: adds its part of each cell's share of the sky to `out`. `n` is a power of two. */
export function sweepSkyWay(ground: Float32Array, n: number, size: number, way: number, ways: number, bend: number, sea: number, out: Float32Array): void {
  const m = n - 1, angle = (way + 0.5) / ways * Math.PI * 2, c = Math.cos(angle), s = Math.sin(angle)
  // Walk along the axis the direction leans most along, one cell at a time and at most one aside.
  const alongX = Math.abs(c) >= Math.abs(s), lead = alongX ? c : s, side = (alongX ? s : c) / Math.abs(lead), toward = lead > 0 ? 1 : -1
  const len = size / n * Math.hypot(1, side), gap = Math.max(1, Math.ceil(SKY_NEAR / len - 1e-6)), before = Math.min(n, Math.ceil(SKY_RANGE / len)), total = before + n
  const seen = new Float32Array(n * n), high = new Float64Array(total), skyline = new Int32Array(total)
  for (let line = 0; line < n; line++) {
    // The line walks away from what may stand in the way, so everything that can hide the sky is behind it.
    let held = 0
    for (let i = 0; i < total; i++) {
      const k = i - before, a = -toward * k & m, across = line - side * k, b = Math.floor(across), f = across - b
      const o0 = alongX ? (b & m) * n + a : a * n + (b & m), o1 = alongX ? (b + 1 & m) * n + a : a * n + (b + 1 & m)
      const h = ground[o0] + (ground[o1] - ground[o0]) * f, along = i * len, curve = bend * along * along
      // Less the planet's curve along the line, so that a straight line of sight stays straight.
      high[i] = h - curve
      // The point now 48 m behind joins the skyline, and drops the points it hides from everywhere ahead.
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
  // The lines slant across the grid: each cell takes its share of the two that pass it.
  for (let k = 0; k < n; k++) {
    const a = -toward * k & m, row = k * n
    for (let j = 0; j < n; j++) {
      const l = j + side * k, l0 = Math.floor(l), v0 = seen[row + (l0 & m)]
      out[alongX ? j * n + a : a * n + j] += (v0 + (seen[row + (l0 + 1 & m)] - v0) * (l - l0)) / ways
    }
  }
}

interface WideSky { size: number; bend: number; sea: number; ground: Float32Array | null; share: Float32Array; done: number; ordinary: number }
/** One per height array, like cavity.ts's own cache. The sea and the planet's roundness are those of its first use. */
const WIDE = new WeakMap<object, WideSky>()

/** Whether the ground takes the wider sky at all. */
export const wideSkyOn = (): boolean => lightMap.value > 0.5

function begun(data: SkyLand): WideSky {
  let wide = WIDE.get(data.heights)
  if (!wide) {
    const size = (data.resolution - 1) * data.cell
    wide = { size, bend: skyBend(size), sea: Number(worldLavaAltitude.value), ground: skyGround(data), share: new Float32Array(SKY_CELLS * SKY_CELLS), done: 0, ordinary: 1 }
    WIDE.set(data.heights, wide)
  }
  return wide
}
function sweepNext(wide: WideSky): void {
  sweepSkyWay(wide.ground!, SKY_CELLS, wide.size, wide.done, SKY_WAYS, wide.bend, wide.sea, wide.share)
  if (++wide.done < SKY_WAYS) return
  wide.ordinary = ordinaryShare(wide.share, wide.ground!, wide.sea)
  wide.ground = null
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

/** Work the wider sky out now, all of it, unless it is known already. */
export function finishWideSky(data: SkyLand): void {
  const wide = begun(data)
  while (wide.done < SKY_WAYS) sweepNext(wide)
}
/** The same under the entry cover, giving a frame back whenever `budgetMs` has gone, for as long as it is `wanted`. */
export async function warmWideSky(data: SkyLand, yieldFrame: (label: string) => Promise<void>, wanted: () => boolean = () => true, budgetMs = 8): Promise<void> {
  const wide = begun(data)
  let from = performance.now()
  while (wide.done < SKY_WAYS && wanted()) {
    sweepNext(wide)
    if (wide.done === SKY_WAYS || performance.now() - from < budgetMs) continue
    await yieldFrame('Baking the wider sky')
    from = performance.now()
  }
}
/** The share of the sky each of SKY_CELLS x SKY_CELLS cells keeps, or null until it is worked out. */
export function wideSky(data: SkyLand): Float32Array | null {
  const wide = WIDE.get(data.heights)
  return wide && wide.done === SKY_WAYS ? wide.share : null
}

/** A place's share between the cell middles, wrapping. `u` and `v` run from 0 to SKY_CELLS across the world. */
export function readSky(share: Float32Array, u: number, v: number): number {
  const m = SKY_CELLS - 1, x = Math.floor(u - 0.5), z = Math.floor(v - 0.5), fx = u - 0.5 - x, fz = v - 0.5 - z
  const r0 = (z & m) * SKY_CELLS, r1 = (z + 1 & m) * SKY_CELLS, x0 = x & m, x1 = x + 1 & m
  const near = share[r0 + x0] + (share[r0 + x1] - share[r0 + x0]) * fx
  return near + (share[r1 + x0] + (share[r1 + x1] - share[r1 + x0]) * fx - near) * fz
}
/** The near and the wider shade as one. The one place their look together is decided. */
export function mixShade(near: number, wide: number, floor: number): number {
  return Math.max(floor, near * wide)
}
/** A wider share as the settings want it: against the whole sky, or against the world's ordinary ground. */
const against = (share: number, ordinary: number): number => Math.min(1, share / (1 + (ordinary - 1) * lightMapOpen.value))

/** Half of one stored step either way, in a fixed pattern that is even over any few cells (the R2 sequence). */
const pattern = (i: number, j: number): number => { const v = i * 0.7548776662466927 + j * 0.5698402909980532; return v - Math.floor(v) - 0.5 }

const MIXED = new WeakMap<CavityField, { field: CavityField; floor: number; open: number }>()
/**
 * The land's baked shade with the wider sky in it, for every cell of the bake. The bake's own field, untouched, with the
 * setting off or until the wider sky is worked out; otherwise one kept copy, made again when a setting has moved.
 *
 * The atlas holds the shade in `levels` steps from `least` to 1, about 2 percent of the sky's light each. Over a long
 * smooth slope those would draw faint terraces up to 40 m wide, so the pattern is added first and breaks them up.
 */
export function withWideSky(bake: CavityField, data: SkyLand, least: number, levels: number): CavityField {
  const share = wideSkyOn() ? wideSky(data) : null
  if (!share) return bake
  const floor = Math.max(least, lightMapFloor.value), open = lightMapOpen.value, known = MIXED.get(bake)
  if (known && known.floor === floor && known.open === open) return known.field
  const { n } = bake, ao = new Float32Array(n * n), ordinary = WIDE.get(data.heights)!.ordinary, per = SKY_CELLS / n
  const step = (1 - least) / (levels - 1) * 0.98
  for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o++) {
    ao[o] = Math.min(1, Math.max(least, mixShade(bake.ao[o], against(readSky(share, i * per, j * per), ordinary), floor) + pattern(i, j) * step))
  }
  const field = { ...bake, ao }
  MIXED.set(bake, { field, floor, open })
  return field
}
/** The same for one place that carries its own copy of the bake (cavity.ts shadeWithSky). Works the wider sky out if it must. */
export function withWideSkyAt(near: number, data: SkyLand, x: number, z: number, least: number): number {
  const size = (data.resolution - 1) * data.cell
  if (!wideSkyOn() || !Number.isFinite(x + z) || !(size > 0)) return near
  finishWideSky(data)
  const share = readSky(wideSky(data)!, (x / size + 0.5) * SKY_CELLS, (z / size + 0.5) * SKY_CELLS)
  return mixShade(near, against(share, WIDE.get(data.heights)!.ordinary), Math.max(least, lightMapFloor.value))
}
