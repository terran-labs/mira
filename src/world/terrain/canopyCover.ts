/**
 * Canopy cover for a forest floor (#762): how much tree crown stands over each terrain cell, 0
 * open ground to 1 under a closed stand, blurred over a few metres. Every world with trees.
 *
 * It rides the clipmap atlas's road channel as a fraction (clipmapField.ts, the layout table), so
 * the ground shader can lay duff and needle litter under groves and darken soil in tree shade at
 * no new texture and no new sample. A treeless world gets null and the channel's fraction stays 0.
 * Worker-safe: plain arrays, no three.js.
 */
import { drain, type SliceStep } from '../../core/sliced'
import type { TerrainData } from './generate'
import { SPECIES, TREE_STRIDE, groveShade } from './forest'

/** Crown radius in metres at unit scale, by species, for the shade a tree casts on the floor. */
const CROWN_RADIUS: Partial<Record<number, number>> = {
  [SPECIES.alpineFir]: 3.4,
  [SPECIES.alpineHemlock]: 3.6,
  [SPECIES.conifer]: 3.4,
  [SPECIES.broadleaf]: 3.8,
  [SPECIES.alpineKrum]: 2.2,
  [SPECIES.bush]: 1.2,
  // Kinds of forest (#1044). A redwood's crown is measured: 8.7 to 9.5 m at unit height, a young one 6.5 m.
  [SPECIES.redwood]: 9,
  [SPECIES.redwoodYoung]: 6.5,
  [SPECIES.alpinePine]: 3.6,
  [SPECIES.aspen]: 2.6,
  [SPECIES.cottonwood]: 4,
  [SPECIES.willow]: 3.5,
}

/**
 * The canopy a redwood grove's floor carries between its trunks (#1044), by the grove's shade
 * (forest.ts, groveShade). The ground shaders lay their full duff from 0.72 and stop breaking it
 * with dappled green from 0.92 to 0.94 (graniteRock.ts sierraForestFloor, pbrTerrainPacks.ts,
 * material.ts): at this value the floor between the giants is needle litter with mossy green in
 * patches, and under each crown, where the crown's own shade carries it to 1, unbroken needles.
 */
export const GROVE_FLOOR_CANOPY = 0.72

type CanopyWorld = Pick<TerrainData, 'settings' | 'trees' | 'resolution' | 'cell' | 'size'>

/**
 * Bakes are cached per world's tree array: a world's trees are fixed, so the first atlas pack (at
 * world build, behind the loading cover) bakes and every later repack (the cavity light turned on
 * or off in play) reuses it. About 17 to 36 ms, which must never land on a frame in play.
 */
const baked = new WeakMap<Float32Array, { key: string; field: Float32Array | null }>()

/** Per-cell canopy, n × n for the atlas's n = resolution − 1 cells, or null on a treeless world. */
export function bakeCanopyCover(data: CanopyWorld): Float32Array | null {
  return drain(canopyCoverSteps(data))
}

/** `bakeCanopyCover`, a piece at a time (#866). */
export function* canopyCoverSteps(data: CanopyWorld): Generator<SliceStep, Float32Array | null> {
  if (!data.settings || !data.trees?.length) return null
  const key = `${data.resolution}:${data.cell}:${data.size}`
  const hit = baked.get(data.trees)
  if (hit && hit.key === key) return hit.field
  const field = yield* canopyFieldSteps(data)
  baked.set(data.trees, { key, field })
  return field
}

function* canopyFieldSteps(data: CanopyWorld): Generator<SliceStep, Float32Array> {
  const n = data.resolution - 1, cell = data.cell, half = data.size * 0.5
  // Which cell a position a few cells past either edge is: a remainder for each read was most of the bake.
  const pad = 16, round = new Int32Array(n + 2 * pad)
  for (let i = 0; i < round.length; i++) round[i] = (((i - pad) % n) + n) % n
  const wrap = (i: number) => i >= -pad && i < n + pad ? round[i + pad] : ((i % n) + n) % n
  const raw = new Float32Array(n * n)
  const t = data.trees
  for (let i = 0; i < t.length; i += TREE_STRIDE) {
    if (i % (1024 * TREE_STRIDE) === 0) yield
    const base = CROWN_RADIUS[t[i + 4]]
    if (!base) continue
    const r = base * Math.max(0.3, t[i + 3])
    const cx = (t[i] + half) / cell, cz = (t[i + 2] + half) / cell
    const reach = Math.ceil(r / cell) + 1
    const ix0 = Math.floor(cx) - reach, iz0 = Math.floor(cz) - reach
    const past = (r / cell) ** 2 * 1.001
    for (let iz = iz0; iz <= iz0 + 2 * reach + 1; iz++) {
      for (let ix = ix0; ix <= ix0 + 2 * reach + 1; ix++) {
        if ((ix - cx) ** 2 + (iz - cz) ** 2 > past) continue
        const d = Math.hypot(ix - cx, iz - cz) * cell
        if (d >= r) continue
        // A crown shades most at its trunk and fades to its drip line.
        const shade = 1 - (d / r) ** 2
        const k = wrap(iz) * n + wrap(ix)
        raw[k] = Math.min(1, raw[k] + shade * 0.75)
      }
    }
  }
  // One 3 × 3 box blur (one cell each way): soft edges, so per-vertex interpolation reads smoothly.
  const out = new Float32Array(n * n)
  for (let z = 0; z < n; z++) {
    if ((z & 127) === 0) yield
    const a = wrap(z - 1) * n, b = z * n, c = wrap(z + 1) * n
    for (let x = 0; x < n; x++) {
      const l = x > 0 ? x - 1 : n - 1, r = x < n - 1 ? x + 1 : 0
      const sum = raw[a + l] + raw[a + x] + raw[a + r] + raw[b + l] + raw[b + x] + raw[b + r] + raw[c + l] + raw[c + x] + raw[c + r]
      out[b + x] = Math.min(1, sum / 9 * 1.6)
    }
  }
  // A grove's floor is litter from trunk to trunk, not a disc under each crown. Only the squares of
  // the grove's shade that hold any are visited.
  yield
  const grove = groveShade(data)
  if (grove) {
    const g = grove.cells, f = grove.field
    const any = (gx: number, gz: number) => f[(((gz % g) + g) % g) * g + (((gx % g) + g) % g)] > 0
    for (let gz = 0; gz < g; gz++) {
      if ((gz & 31) === 0) yield
      for (let gx = 0; gx < g; gx++) {
        if (!(any(gx, gz) || any(gx - 1, gz) || any(gx + 1, gz) || any(gx, gz - 1) || any(gx, gz + 1)
          || any(gx - 1, gz - 1) || any(gx + 1, gz - 1) || any(gx - 1, gz + 1) || any(gx + 1, gz + 1))) continue
        const x1 = Math.min(n, Math.ceil((gx + 1) * grove.cell / cell)), z1 = Math.min(n, Math.ceil((gz + 1) * grove.cell / cell))
        for (let iz = Math.ceil(gz * grove.cell / cell); iz < z1; iz++) {
          for (let ix = Math.ceil(gx * grove.cell / cell); ix < x1; ix++) {
            const floor = GROVE_FLOOR_CANOPY * grove.at(ix * cell - half, iz * cell - half)
            if (floor > out[iz * n + ix]) out[iz * n + ix] = floor
          }
        }
      }
    }
  }
  return out
}

/** Road distance whole 1/16 m steps plus canopy fraction: the atlas's B value for one cell. */
export function packRoadCanopy(roadDist: number, canopy: number): number {
  const rd = Number.isFinite(roadDist) ? Math.min(Math.max(roadDist, 0), ROAD_CAP) : ROAD_CAP
  const c = Number.isFinite(canopy) ? Math.min(Math.max(canopy, 0), 1) : 0
  return Math.round(rd * ROAD_STEPS) + c * CANOPY_SCALE
}

/** What the shader reads back from a packed B: road distance in metres and canopy 0..1. */
export function unpackRoadCanopy(packed: number): { road: number; canopy: number } {
  const whole = Math.floor(packed)
  return { road: whole / ROAD_STEPS, canopy: (packed - whole) / CANOPY_SCALE }
}

/** Road distance is capped at ROAD_DIST_CAP (64 m) in generation. */
const ROAD_CAP = 64
export const ROAD_STEPS = 16
export const CANOPY_SCALE = 0.999
