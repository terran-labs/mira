/**
 * Helpers for an exploring mind: named places worth driving to, and a coarse map of where
 * a vehicle has already been, so it can pick somewhere new that it can actually reach.
 *
 * Deterministic: places come from the terrain alone, and the only randomness is the
 * `random` function the caller injects.
 */
import type { NavPoint, NavProfile, Navigator, Route } from '../pilot/types'
import type { Terrain } from '../../world/Terrain'
import { wrapDelta } from '../../../shared/wrap'
import { type CavernPlacement, floorAt, toWorld } from '../../world/terrain/caves/cavernShape'
import { isSeaCavern } from '../../world/terrain/caves/seaCaveLayout'
import { EDGE_MARGIN, WET_CLEARANCE, navLiquidLevel } from './grid'

export type PoiKind = 'spawn' | 'summit' | 'road-end' | 'road-mid' | 'vent' | 'peak' | 'shore' | 'cavern'

export interface PointOfInterest {
  x: number
  z: number
  /** Surface height. */
  y: number
  kind: PoiKind
  name?: string
}

/** Places closer than this to an earlier place are dropped; earlier kinds in the list win. */
const POI_SPACING = 24
const POI_SPACING_SQ = POI_SPACING * POI_SPACING
/** Spacing of the grid local peaks are found on. */
const PEAK_GRID = 64
const PEAKS = 6
const SHORE_DIRECTIONS = 8
const INV_QUARTER_PI = 4 / Math.PI
const SHORE_UX = Float64Array.from({ length: SHORE_DIRECTIONS }, (_, q) => Math.sin((q * 2 * Math.PI) / SHORE_DIRECTIONS))
const SHORE_UZ = Float64Array.from({ length: SHORE_DIRECTIONS }, (_, q) => -Math.cos((q * 2 * Math.PI) / SHORE_DIRECTIONS))

const COMPASS = ['north', 'north east', 'east', 'south east', 'south', 'south west', 'west', 'north west']

/** Compass word for a direction. North is -Z, east is +X. */
function compass(dx: number, dz: number): string {
  const i = Math.round(Math.atan2(dx, -dz) * INV_QUARTER_PI)
  return COMPASS[(i + 8) & 7]
}

function liquidAt(terrain: Terrain, x: number, z: number): number {
  const l = terrain.liquidLevelAt ? terrain.liquidLevelAt(x, z) : terrain.liquidHeightAt?.(x, z)
  return l == null || Number.isNaN(l) ? -Infinity : l
}

function dry(terrain: Terrain, x: number, z: number): boolean {
  return terrain.heightAt(x, z) >= liquidAt(terrain, x, z) + WET_CLEARANCE
}

/** Ground to drive on: dry land, or a frozen sea's ice (grid.ts navLiquidLevel). Shore points still use `dry`. */
function standable(terrain: Terrain, x: number, z: number): boolean {
  return terrain.heightAt(x, z) >= navLiquidLevel(terrain, x, z) + WET_CLEARANCE
}

/**
 * Named, deterministic places worth driving to: spawn pads, the summit rim, road ends and
 * midpoints, vents, the highest local peaks and a few shore points, in that order.
 */
export function pointsOfInterest(terrain: Terrain & { data?: { caverns?: readonly CavernPlacement[] } }): PointOfInterest[] {
  const out: PointOfInterest[] = []
  const half = terrain.size / 2 - EDGE_MARGIN
  const add = (x: number, z: number, kind: PoiKind, name?: string, y?: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > half || Math.abs(z) > half) return
    for (let i = 0; i < out.length; i++) {
      const p = out[i]
      const dx = p.x - x, dz = p.z - z
      if (dx * dx + dz * dz < POI_SPACING_SQ) return
    }
    out.push({ x, z, y: y ?? terrain.heightAt(x, z), kind, name })
  }

  const arrival = terrain.spawnPoint(0).position
  add(arrival.x, arrival.z, 'spawn', 'Arrival pad')

  const summit = terrain.summit?.() ?? null
  const centreX = summit?.x ?? 0
  const centreZ = summit?.z ?? 0
  const roads = terrain.roadPaths?.() ?? []
  if (summit) {
    const rim = roads.find((r) => r.kind === 'rim')
    for (let q = 0; q < 4; q++) {
      if (rim && rim.points.length >= 4) {
        const p = rim.points[Math.floor((q * rim.points.length) / 4)]
        add(p.x, p.z, 'summit', `Summit rim ${compass(p.x - centreX, p.z - centreZ)}`, p.y)
      } else if (summit.landing) {
        const p = summit.landing
        add(p.x, p.z, 'summit', 'Summit overlook', p.y)
        break
      } else {
        const a = (q * Math.PI) / 2
        const x = summit.x + Math.sin(a) * summit.rimRadius
        const z = summit.z - Math.cos(a) * summit.rimRadius
        add(x, z, 'summit', `Summit rim ${compass(x - centreX, z - centreZ)}`)
      }
    }
  }

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i]
    const pts = r.points
    if (pts.length === 0) continue
    const label = `${r.kind} road ${i + 1}`
    if (!r.closed) {
      add(pts[0].x, pts[0].z, 'road-end', `Start of ${label}`, pts[0].y)
      const e = pts[pts.length - 1]
      add(e.x, e.z, 'road-end', `End of ${label}`, e.y)
    }
    const m = pts[pts.length >> 1]
    add(m.x, m.z, 'road-mid', `Middle of ${label}`, m.y)
  }

  const vents = terrain.vents?.()
  if (vents) for (let i = 0; i < vents.length; i++) { const v = vents[i]; add(v.x, v.z, 'vent', `${v.kind} vent`, v.y) }

  // Hillside caverns (#516): register each cavern's domed chamber as a named destination so
  // exploring bots discover and drive inside them.
  const caverns = terrain.data?.caverns
  if (caverns) {
    const spot = { x: 0, z: 0 }
    for (let i = 0; i < caverns.length; i++) {
      const c = caverns[i]
      if (isSeaCavern(c)) continue
      toWorld(c, c.length, c.bend, spot)
      add(spot.x, spot.z, 'cavern', caverns.length > 1 ? `Hidden cavern ${i + 1}` : 'Hidden cavern', floorAt(c, c.length))
    }
  }

  // Local peaks on a coarse grid, away from the summit, highest first.
  const n = Math.floor(terrain.size / PEAK_GRID)
  const origin = -terrain.size * 0.5 + 0.5 * PEAK_GRID
  const coords = new Float64Array(n)
  for (let i = 0; i < n; i++) coords[i] = origin + i * PEAK_GRID
  const heights = new Float64Array(n * n)
  for (let j = 0; j < n; j++) {
    const z = coords[j], row = j * n
    for (let i = 0; i < n; i++) heights[row + i] = terrain.heightAt(coords[i], z)
  }
  const peaks: number[] = []
  const exclusion = summit ? summit.rimRadius * 1.6 : 0
  const exclusionSq = exclusion * exclusion
  for (let j = 1; j < n - 1; j++) {
    const row = j * n, z = coords[j]
    for (let i = 1; i < n - 1; i++) {
      const idx = row + i
      const h = heights[idx]
      let top = true
      for (let dj = -1; dj <= 1 && top; dj++) {
        const nRow = (j + dj) * n + i
        for (let di = -1; di <= 1; di++) {
          if ((di || dj) && heights[nRow + di] >= h) { top = false; break }
        }
      }
      if (!top) continue
      const x = coords[i]
      const dx = x - centreX, dz = z - centreZ
      if (dx * dx + dz * dz < exclusionSq || !dry(terrain, x, z)) continue
      peaks.push(idx)
    }
  }
  peaks.sort((a, b) => heights[b] - heights[a] || a - b)
  const peakLimit = Math.min(PEAKS, peaks.length)
  for (let p = 0; p < peakLimit; p++) {
    const c = peaks[p]
    const x = coords[c % n], z = coords[(c / n) | 0]
    add(x, z, 'peak', `${compass(x - centreX, z - centreZ)} peak`)
  }

  // Shore points: march in from the world edge until the ground is dry.
  if (terrain.liquidHeightAt) {
    for (let q = 0; q < SHORE_DIRECTIONS; q++) {
      const ux = SHORE_UX[q], uz = SHORE_UZ[q]
      const far = half / Math.max(Math.abs(ux), Math.abs(uz))
      for (let r = far; r > 0; r -= 4) {
        const x = centreX + ux * r, z = centreZ + uz * r
        if (Math.abs(x) > half || Math.abs(z) > half) continue
        if (dry(terrain, x, z)) { add(x, z, 'shore', `${COMPASS[q]} shore`); break }
      }
    }
  }
  return out
}

/** A destination chosen by `pickFrontier`, with the route that reaches it. */
export interface Frontier {
  x: number
  z: number
  y: number
  kind: PoiKind | 'frontier'
  name?: string
  route: Route
}

export interface ExplorationOptions {
  /** Cell size in metres. Default 64. */
  cellSize?: number
  /** Places to prefer. Default `pointsOfInterest(terrain)`. */
  points?: PointOfInterest[]
}

/**
 * Preferred leg length, in cells: nearer than this is a dull hop, further costs time. The
 * score rises gently either side, so near places still win over far ones of equal novelty.
 */
const PREFERRED_CELLS = 3
/** How many of the best candidates `pickFrontier` chooses between at random. */
const SHORTLIST = 8
/** How many candidates it routes to before giving up for this call. */
const ROUTE_TRIES = 3

/** A coarse grid of where one vehicle has been. */
export class ExplorationMap {
  readonly cell: number
  private readonly invCell: number
  readonly n: number
  readonly points: readonly PointOfInterest[]
  private readonly half: number
  private readonly visits: Uint16Array
  private readonly failures: Uint8Array
  /** 1 where the cell centre is dry land: the cells `visitedFraction` counts. */
  private readonly land: Uint8Array
  private landCells = 0
  /** The terrain's lead revision `land` was read at: open leads in a frozen sea come and go (#1019). */
  private leadRevision = NaN
  /** Index of a point of interest inside each cell, or -1. */
  private readonly poiAt: Int32Array
  private last = -1

  constructor(private readonly terrain: Terrain, options: ExplorationOptions = {}) {
    this.cell = options.cellSize ?? 64
    this.invCell = 1 / this.cell
    this.n = Math.max(1, Math.floor(terrain.size * this.invCell))
    this.half = terrain.size / 2
    const cells = this.n * this.n
    this.visits = new Uint16Array(cells)
    this.failures = new Uint8Array(cells)
    this.land = new Uint8Array(cells)
    this.poiAt = new Int32Array(cells).fill(-1)
    this.surveyLand()
    this.points = options.points ?? pointsOfInterest(terrain)
    this.points.forEach((p, i) => {
      const c = this.cellAt(p.x, p.z)
      if (c >= 0 && this.poiAt[c] < 0) this.poiAt[c] = i
    })
  }

  /** Read which cells can be stood on, again only when the leads in a frozen sea have been planned anew. */
  private surveyLand(): void {
    const revision = this.terrain.seaLeadRevision?.() ?? 0
    if (revision === this.leadRevision) return
    this.leadRevision = revision
    let land = 0
    for (let c = 0; c < this.land.length; c++) land += this.land[c] = standable(this.terrain, this.centreX(c), this.centreZ(c)) ? 1 : 0
    this.landCells = land
  }

  private centreX(c: number) { return -this.half + ((c % this.n) + 0.5) * this.cell }
  private centreZ(c: number) { return -this.half + (Math.floor(c / this.n) + 0.5) * this.cell }

  /** Cell index of a position, or -1 outside the grid. */
  cellAt(x: number, z: number): number {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return -1
    const i = Math.floor((x + this.half) * this.invCell)
    const j = Math.floor((z + this.half) * this.invCell)
    return i < 0 || j < 0 || i >= this.n || j >= this.n ? -1 : j * this.n + i
  }

  /**
   * Record the vehicle at (x, z). Counts an entry each time it moves into a different cell,
   * so the count does not depend on how often this is called. True on a first visit.
   */
  visit(x: number, z: number): boolean {
    const c = this.cellAt(x, z)
    if (c < 0 || c === this.last) return false
    this.last = c
    const first = this.visits[c] === 0
    if (this.visits[c] < 0xffff) this.visits[c]++
    return first
  }

  /** How many times the vehicle has entered the cell at (x, z). */
  visitsAt(x: number, z: number): number {
    const c = this.cellAt(x, z)
    return c < 0 ? 0 : this.visits[c]
  }

  /** Share of dry land cells visited at least once, 0..1. */
  visitedFraction(): number {
    this.surveyLand()
    if (this.landCells === 0) return 1
    let seen = 0
    for (let c = 0; c < this.land.length; c++) if (this.land[c] && this.visits[c] > 0) seen++
    return seen / this.landCells
  }

  /** Remember that a route to (x, z) failed, so it is picked less often. */
  markUnreachable(x: number, z: number): void {
    const c = this.cellAt(x, z)
    if (c >= 0 && this.failures[c] < 0xff) this.failures[c]++
  }

  /** Forget visits and failures. */
  reset(): void {
    this.visits.fill(0)
    this.failures.fill(0)
    this.last = -1
  }

  /**
   * A passable, little visited destination the navigator can reach from `from`, preferring
   * places about PREFERRED_CELLS cells away and points of interest. Shortlists the best scoring cells, picks between
   * them with `random`, and routes to up to ROUTE_TRIES of them. Null when none was reached.
   */
  pickFrontier(from: NavPoint, profile: NavProfile, navigator: Navigator, random: () => number): Frontier | null {
    if (!Number.isFinite(from.x) || !Number.isFinite(from.z)) return null
    this.surveyLand()
    const here = this.cellAt(from.x, from.z)
    const scored: { c: number; x: number; z: number; score: number }[] = []
    const q = this.cell * 0.25
    const preferredDist = PREFERRED_CELLS * this.cell
    const invSixCell = 1 / (6 * this.cell)
    const fx = from.x, fz = from.z
    const wrap = this.terrain.wrapSize ?? 0
    for (let c = 0; c < this.land.length; c++) {
      if (!this.land[c] || c === here) continue
      const poiIdx = this.poiAt[c]
      const poi = poiIdx >= 0 ? this.points[poiIdx] : null
      let x = poi ? poi.x : this.centreX(c)
      let z = poi ? poi.z : this.centreZ(c)
      if (!navigator.passable(x, z, profile)) {
        // Try a few fixed spots in the cell before giving up on it.
        const cx = this.centreX(c), cz = this.centreZ(c)
        if (navigator.passable(cx - q, cz - q, profile)) { x = cx - q; z = cz - q }
        else if (navigator.passable(cx + q, cz - q, profile)) { x = cx + q; z = cz - q }
        else if (navigator.passable(cx - q, cz + q, profile)) { x = cx - q; z = cz + q }
        else if (navigator.passable(cx + q, cz + q, profile)) { x = cx + q; z = cz + q }
        else continue
      }
      const dx = wrap > 0 ? wrapDelta(fx, x, wrap) : x - fx
      const dz = wrap > 0 ? wrapDelta(fz, z, wrap) : z - fz
      const d = Math.sqrt(dx * dx + dz * dz)
      const away = Math.abs(d - preferredDist) * invSixCell
      const score = (1 + this.visits[c]) * (1 + 3 * this.failures[c]) * (0.4 + away) * (poi ? 0.5 : 1)
      scored.push({ c, x, z, score })
    }
    scored.sort((a, b) => a.score - b.score || a.c - b.c)
    const shortlist = scored.slice(0, SHORTLIST)
    for (let attempt = 0; attempt < ROUTE_TRIES && shortlist.length > 0; attempt++) {
      // Weighted pick: a lower score is a better place.
      let total = 0
      for (const s of shortlist) total += 1 / s.score
      let r = random() * total
      let k = 0
      for (; k < shortlist.length - 1; k++) { r -= 1 / shortlist[k].score; if (r <= 0) break }
      const pick = shortlist.splice(k, 1)[0]
      const route = navigator.route(from, { x: pick.x, z: pick.z }, profile)
      if (route && route.reached) {
        const poi = this.poiAt[pick.c] >= 0 ? this.points[this.poiAt[pick.c]] : null
        const usedPoi = poi && poi.x === pick.x && poi.z === pick.z ? poi : null
        const y = route.points[route.points.length - 1].y ?? this.terrain.heightAt(pick.x, pick.z)
        return { x: pick.x, z: pick.z, y, kind: usedPoi ? usedPoi.kind : 'frontier', name: usedPoi?.name, route }
      }
      this.failures[pick.c] = Math.min(0xff, this.failures[pick.c] + 1)
    }
    return null
  }
}
