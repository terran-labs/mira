/**
 * No fins on the Alpine range (#1009, found from #830's sheets on 24 December 2026).
 *
 * A heightfield at 4 m cells draws a crest that stands steeply over the ground on both sides as a flat
 * blade. #830's frames of seed 894493 showed one at (-448, -856): three cells wide, 35 m over the ground
 * two cells out on both sides, flanks of 74 degrees, made by the eroded ranges of #807, which the
 * glaciated range has since replaced. The cavern, glaciated-trough and road-bank passes leave others,
 * some a single cell 40 to 160 m tall.
 *
 * The rule: outside reserved ground, no cell stands more than FIN_CAP.slope times the distance over BOTH
 * cells d away on either side of it, for d of one and two cells, along x, z and the two diagonals. A
 * one-cell test alone misses a blade three cells wide; two cells sees it. Slope 2.5 (68 degrees): the
 * glaciated range as alpineGlaciated designs it keeps only 22 to 68 cells a world over it on the twelve
 * #1009 census seeds, while #830's blade measures 2.6 over 4 m and 3.1 over 8 m. A wall seen edge on
 * rises on one side only and is never touched; a cell over the rule drops to the higher of the two cells
 * plus that slope times the distance, and the sweeps repeat until nothing moves (at most FIN_CAP.sweeps).
 *
 * It only lowers, so nothing is buried. Left alone: reserved ground (alpineReservedSites: pads, lakes
 * and pools, rivers and their banks, structures, caves and caverns, the Ascent), the inland lakes, a
 * road's graded flat with the cell beyond it where its bank starts, and the horn. alpineReservedSites
 * carries no roads, so the cap reads data.roadDist for them.
 *
 * The horn keeps its crags. Its disc is the layout's volcano at 1.15 times its radius, the same disc the
 * geomorph and glaciated passes leave as it stands. On today's ground the rule would take 30 to 55 m off
 * single crags high on the horn and lower the world's highest point by up to 22 m (#1009 census, 24
 * December 2026). That is the skyline a player sees from the pad on every Alpine world, it is real crag
 * rather than a fault, and nobody asked for it to change. Capping it would be its own change, judged
 * from matched frames.
 *
 * It runs in defaultPasses, so on every Alpine world from revision 2 (the core planetary generator),
 * with no revision test and no link value (#1054: a change that is better in every way goes to every
 * world). Revisions 0 and 1 run the glacial basin pipeline (passesForWorld) and do not get it. A vehicle
 * saved standing on a fin is left in the air over the lowered ground and settles by physics, which the
 * rule that nothing but physics moves a player allows.
 */
import type { TerrainData, TerrainPass } from '../generate'
import { KIND_ALPINE } from '../settings'
import { alpineReservedSites } from '../alpineLandform'
import { visitNearPolyline } from '../raster'
import { ROAD_FLAT_HALF } from '../roadConstants'

export const FIN_CAP = {
  /** Rise over run a cell may stand over both cells d away on either side. */
  slope: 2.5,
  /** The largest d, in cells. */
  reach: 2,
  /** Sweeps over the grid at most; each lowers what the one before left over the rule. */
  sweeps: 8,
}

/** A wrapped heightfield: resolution n with row and column n - 1 copies of row and column 0. */
export interface FinCapGrid { resolution: number; cell: number; heights: Float32Array }

const DI = [1, 0, 1, 1], DJ = [0, 1, 1, -1], DLEN = [1, 1, Math.SQRT2, Math.SQRT2]

/** The height the cell (i, j) may stand at under the rule: its own height when it keeps it. */
function limit(h: Float32Array, n: number, cell: number, i: number, j: number, slope: number, reach: number): number {
  const span = n - 1
  const wrap = (v: number) => ((v % span) + span) % span
  let to = h[wrap(j) * n + wrap(i)]
  for (let d = 1; d <= reach; d++) for (let e = 0; e < 4; e++) {
    const a = h[wrap(j - d * DJ[e]) * n + wrap(i - d * DI[e])], b = h[wrap(j + d * DJ[e]) * n + wrap(i + d * DI[e])]
    const cap = (a > b ? a : b) + slope * d * cell * DLEN[e]
    if (cap < to) to = cap
  }
  return to
}

/** How far the cell (i, j) stands over the rule (m; at most 0 when it keeps it). The cap and the test read this. */
export function finExcess(grid: FinCapGrid, i: number, j: number, tuning: Partial<typeof FIN_CAP> = {}): number {
  const T = { ...FIN_CAP, ...tuning }, span = grid.resolution - 1
  const y = grid.heights[(((j % span) + span) % span) * grid.resolution + (((i % span) + span) % span)]
  return y - limit(grid.heights, grid.resolution, grid.cell, i, j, T.slope, T.reach)
}

/**
 * Lower every cell of `grid` that stands over the rule, outside `keep` (1: leave alone), in place.
 * Returns the cells lowered, the largest drop (m) and the sweeps it took. After the first sweep only cells
 * within reach of one that moved are read again: lowering a cell can only change the rule for those.
 */
export function capFins(grid: FinCapGrid, keep: Uint8Array | null, tuning: Partial<typeof FIN_CAP> = {}): { lowered: number; largest: number; sweeps: number } {
  const T = { ...FIN_CAP, ...tuning }
  const n = grid.resolution, span = n - 1, h = grid.heights, cell = grid.cell, R = T.reach
  const before = new Map<number, number>()
  let check = new Uint8Array(n * n).fill(1), next = new Uint8Array(n * n)
  let sweeps = 0
  for (; sweeps < T.sweeps; sweeps++) {
    let moved = false
    for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
      const k = j * n + i
      if (!check[k] || keep?.[k]) continue
      const to = limit(h, n, cell, i, j, T.slope, T.reach)
      if (!(h[k] - to > 1e-4)) continue
      if (!before.has(k)) before.set(k, h[k])
      h[k] = to
      moved = true
      for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) next[(((j + dj) % span + span) % span) * n + ((i + di) % span + span) % span] = 1
      // The wrap row and column copy the first, so later reads in this sweep see one world.
      if (i === 0) h[j * n + span] = h[k]
      if (j === 0) h[span * n + i] = h[k]
      if (i === 0 && j === 0) h[span * n + span] = h[k]
    }
    if (!moved) break
    const t = check; check = next; next = t; next.fill(0)
  }
  let largest = 0
  for (const [k, y] of before) largest = Math.max(largest, y - h[k])
  return { lowered: before.size, largest, sweeps }
}

/** The ground the cap leaves alone on an Alpine world, as a grid mask (1: keep). */
export function finKeep(data: TerrainData): Uint8Array {
  const n = data.resolution, span = n - 1, cell = data.cell, half = data.size / 2
  const keep = new Uint8Array(n * n)
  const disc = (x: number, z: number, r: number) => {
    if (!(r > 0) || !Number.isFinite(x) || !Number.isFinite(z)) return
    const i0 = Math.floor((x - r + half) / cell), i1 = Math.ceil((x + r + half) / cell)
    const j0 = Math.floor((z - r + half) / cell), j1 = Math.ceil((z + r + half) / cell)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = i * cell - half - x, dz = j * cell - half - z
      if (dx * dx + dz * dz > r * r) continue
      keep[(((j % span) + span) % span) * n + (((i % span) + span) % span)] = 1
    }
  }
  const sites = alpineReservedSites(data)
  for (const d of sites.discs) disc(d.x, d.z, d.radius)
  for (const r of sites.rivers) visitNearPolyline(data, r.points, false, r.radius, k => { keep[k] = 1 })
  for (const lake of data.inlandLakes ?? []) disc(lake.x, lake.z, lake.radius + 12)
  const { volcano } = data.layout
  disc(volcano.x, volcano.z, volcano.radius * 1.15)
  const road = ROAD_FLAT_HALF + cell
  for (let k = 0; k < n * n; k++) if (data.roadDist[k] <= road) keep[k] = 1
  // The wrap copies keep what the cells they copy keep.
  for (let j = 0; j < n; j++) if (keep[j * n]) keep[j * n + span] = 1
  for (let i = 0; i < n; i++) if (keep[i]) keep[span * n + i] = 1
  return keep
}

export const alpineFinCapPass: TerrainPass = {
  name: 'alpineFinCap',
  run(data) {
    if (data.settings.kind !== KIND_ALPINE) return
    capFins(data, finKeep(data))
  },
}
