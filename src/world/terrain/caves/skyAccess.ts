/**
 * Sky access inside enclosed spaces (#715). The owner, 14 December 2026: "It should be
 * substantially darker at night, and darker still in caves. We need to come up with a
 * high-performance, good-looking mechanism to make caves darker the further you venture into them."
 *
 * Sky access `A` is a number from 0 to 1: 1 in open air, falling with the distance `d` walked along
 * the passage from the nearest opening to the sky. A through tunnel has two openings and is
 * brightest at both ends; a chamber behind a bend is darker than a straight bore of the same length.
 * The scene's sky light (the hemisphere light and the sky reflection, through the lighting context's
 * ambient occlusion), the night's starlight key and the fog's colour are multiplied by it
 * (src/world/sky/terminatorNodes.ts). Direct sun keeps its own shadowing and nothing emissive is
 * touched, so crystals, magma, glowing life and headlights become the light inside.
 *
 * How `d` is known everywhere: at world build every enclosed space (each cavern placement in
 * `data.caverns`: hillside caverns, through tunnels, spring outlets, sea caves and tide grottos,
 * volcano chambers, lava tubes) gets a small plan grid
 * in its own frame, through one `Enclosure` interface. Cells under open sky are the openings
 * (d = 0); `d` floods from them through the passage's covered cells by shortest path, so it is
 * measured along the passage, never through rock. Rock cells take the value of the nearest open
 * cell, so walls, roofs and the floor agree. Each cell also keeps the hill's height there (the
 * roof's top): a point above it is outside, on the hill, whatever lies under it.
 *
 * Plain numbers, no renderer: skyAccessNodes.ts packs the grids into one texture and reads it in the
 * shaders; tests read the same grids on the CPU through `skyAccessAt`.
 */
import type { TerrainData } from '../generate'
import { wrapDelta } from '../../../../shared/wrap'
import { type CavernPlacement, centreline, chamberCentreS, floorAt, hasChamber, planDistance, toLocal, tunnelEndS } from './cavernShape'
import { cavernRoofAt } from './cavernVolume'
import { solvedRockAt } from './springSolve'
import { ACCESS_CELL, ACCESS_SEALED, MAX_SIDE, ROCK_MARGIN, ROOF_SKIN, THRESHOLD_EDGE, THRESHOLD_OUTSIDE, gridDistanceAt, skyAccess, type AccessGrid } from './skyAccessParams'
export * from './skyAccessParams'

/**
 * Any enclosed space, as the grid builder needs it: a plan frame, an extent, and a query per plan
 * column. Every cave family is one of these (cavern placements today;
 * phase 4 burrows and branches add an adapter, never a special case in the builder).
 *
 * The frame: local `s` runs along (dirX, dirZ), `t` across it, world = origin + s * dir + t * (-dirZ, dirX).
 */
export interface Enclosure {
  x: number
  z: number
  dirX: number
  dirZ: number
  sMin: number
  sMax: number
  tMin: number
  tMax: number
  /** Height the roof values are kept relative to (half floats are finer near 0). */
  baseY: number
  /** The cave is its hill's own rock (#819): its columns give their `ceiling`, and its threshold is walked over every cell. */
  own?: boolean
  /**
   * One plan column at local (s, t), world (wx, wz): whether it is open to the sky (an opening),
   * a passage under cover (air a vehicle or the camera can be in), or rock under cover; and the
   * roof's top there in world metres (a point above `roof - ROOF_SKIN` is outside, on the hill or the hood).
   * `crown` is set only where the terrain itself runs inside, as the floor: terrain under it is inside, and all
   * other terrain is outside. The roof cannot tell the two apart on a steep wall: read between 1 m cells it
   * stands metres over the hill's own creases, and drew them as black slivers (#740, #1202).
   * `ceiling` is the top of the hollow over a passage, given only by a cave of its hill's own rock.
   */
  column(s: number, t: number, wx: number, wz: number, out: ColumnSample): void
  /**
   * Whether air runs from an open column to the passage beside it, both in world metres. Left out where
   * every such pair is a way in. A side pocket may run close behind the wall of its own valley (#819).
   */
  joined?(openX: number, openZ: number, x: number, z: number): boolean
}
export interface ColumnSample { kind: ColumnKind; roof: number; crown?: number; ceiling?: number }
export const enum ColumnKind { Open = 0, Passage = 1, Rock = 2 }

/** Where a grid sits and how big it is, known before it is built (for packing the texture up front). */
export interface GridFrame {
  x: number; z: number; dirX: number; dirZ: number
  s0: number; t0: number; ns: number; nt: number; baseY: number
  centreX: number; centreZ: number; radius: number
}

/** An enclosure's grid frame, without building it: a few multiplies. */
export function enclosureFrame(e: Enclosure): GridFrame {
  const ns = Math.min(MAX_SIDE, Math.ceil((e.sMax - e.sMin) / ACCESS_CELL) + 1)
  const nt = Math.min(MAX_SIDE, Math.ceil((e.tMax - e.tMin) / ACCESS_CELL) + 1)
  const sMid = (e.sMin + e.sMax) / 2, tMid = (e.tMin + e.tMax) / 2
  return {
    x: e.x, z: e.z, dirX: e.dirX, dirZ: e.dirZ, s0: e.sMin, t0: e.tMin, ns, nt, baseY: e.baseY,
    centreX: e.x + sMid * e.dirX - tMid * e.dirZ, centreZ: e.z + sMid * e.dirZ + tMid * e.dirX,
    radius: Math.hypot((e.sMax - e.sMin) / 2, (e.tMax - e.tMin) / 2) + ACCESS_CELL,
  }
}

/** Column queries between yields: a column costs tens of microseconds, so this stays near a millisecond. */
const COLUMN_STEP = 32
/** Heap pops between yields in the flood: about a millisecond on a phone. */
const FLOOD_STEP = 1500

/**
 * Build one enclosure's grid in steps (#715): it yields every `COLUMN_STEP` column queries and every
 * `FLOOD_STEP` cells of the flood, so `runSliced` can spread it over frames. The grid lands in
 * `out.grid` when the iterator finishes.
 */
export function* buildEnclosureGridSteps(e: Enclosure, out: { grid?: AccessGrid }): Generator<undefined, void, unknown> {
  const f = enclosureFrame(e)
  const { ns, nt, s0, t0 } = f
  const n = ns * nt
  const d = new Float32Array(n), roof = new Float32Array(n)
  // Which ground is inside: the carved floor's own cover, or for a cave of its hill's own rock its `roof` below.
  const terrain = e.own ? undefined : { crown: new Float32Array(n), passage: new Uint8Array(n) }
  const ceiling = e.own ? new Float32Array(n).fill(-Infinity) : undefined
  const kind = new Uint8Array(n)
  const col: ColumnSample = { kind: ColumnKind.Open, roof: 0 }
  for (let j = 0; j < nt; j++) {
    const t = t0 + j * ACCESS_CELL
    for (let i = 0; i < ns; i++) {
      const s = s0 + i * ACCESS_CELL
      const wx = e.x + s * e.dirX - t * e.dirZ, wz = e.z + s * e.dirZ + t * e.dirX
      col.crown = col.ceiling = undefined
      e.column(s, t, wx, wz, col)
      const k = j * ns + i
      kind[k] = col.kind
      roof[k] = col.roof - e.baseY
      if (terrain && col.crown !== undefined) {
        terrain.crown[k] = col.crown - e.baseY
        terrain.passage[k] = 1
      }
      if (ceiling && col.kind === ColumnKind.Passage && col.ceiling !== undefined) ceiling[k] = col.ceiling - e.baseY
      // A long burrow's row is hundreds of column queries: yield inside it, not only between rows.
      if ((i & (COLUMN_STEP - 1)) === COLUMN_STEP - 1) yield
    }
    yield
  }
  const placeX = (k: number) => e.x + (s0 + k % ns * ACCESS_CELL) * e.dirX - (t0 + Math.floor(k / ns) * ACCESS_CELL) * e.dirZ
  const placeZ = (k: number) => e.z + (s0 + k % ns * ACCESS_CELL) * e.dirZ + (t0 + Math.floor(k / ns) * ACCESS_CELL) * e.dirX
  /** Whether light and wheels can go from an open cell into the passage cell beside it. */
  const leads = (open: number, inside: number) => !e.joined || e.joined(placeX(open), placeZ(open), placeX(inside), placeZ(inside))
  // Shortest path from the openings through the passage (8-neighbour, Dijkstra on a binary heap).
  d.fill(Infinity)
  const heap = new MinHeap()
  for (let k = 0; k < n; k++) if (kind[k] === ColumnKind.Open) { d[k] = 0; heap.push(k, 0) }
  const DIAG = Math.SQRT2 * ACCESS_CELL
  let pops = 0
  while (heap.size > 0) {
    const k = heap.pop()
    const dk = d[k]
    const i = k % ns, j = (k - i) / ns
    for (let dj = -1; dj <= 1; dj++) {
      const jj = j + dj
      if (jj < 0 || jj >= nt) continue
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) continue
        const ii = i + di
        if (ii < 0 || ii >= ns) continue
        const q = jj * ns + ii
        if (kind[q] !== ColumnKind.Passage) continue
        const nd = dk + (di !== 0 && dj !== 0 ? DIAG : ACCESS_CELL)
        if (nd < d[q] && (kind[k] !== ColumnKind.Open || leads(k, q))) { d[q] = nd; heap.push(q, nd) }
      }
    }
    if (++pops % FLOOD_STEP === 0) yield
  }
  for (let k = 0; k < n; k++) if (kind[k] === ColumnKind.Passage && !Number.isFinite(d[k])) d[k] = ACCESS_SEALED
  // Outside the threshold (#817): an open cell beside the passage stays 0, as it always was, and the
  // open cells beyond count down a metre a cell to -THRESHOLD_OUTSIDE, walked over open ground only.
  // The mouth's materials read the sign; every sky access reader clamps at 0 and sees no change.
  // Round a cave of its hill's own rock they are walked over every cell: its walls stand between two
  // bits of open ground a step apart, and a count that goes round them draws a line up the cliff.
  const away = new Float32Array(n).fill(Infinity)
  for (let k = 0; k < n; k++) {
    if (kind[k] !== ColumnKind.Open) continue
    const i = k % ns, j = (k - i) / ns
    let beside = false
    for (let dj = -1; dj <= 1 && !beside; dj++) {
      const jj = j + dj
      if (jj < 0 || jj >= nt) continue
      for (let di = -1; di <= 1; di++) {
        const ii = i + di
        if (ii >= 0 && ii < ns && kind[jj * ns + ii] === ColumnKind.Passage && leads(k, jj * ns + ii)) { beside = true; break }
      }
    }
    if (beside) { away[k] = 0; heap.push(k, 0) }
  }
  while (heap.size > 0) {
    const k = heap.pop()
    const ak = away[k]
    if (ak >= THRESHOLD_OUTSIDE) continue
    const i = k % ns, j = (k - i) / ns
    for (let dj = -1; dj <= 1; dj++) {
      const jj = j + dj
      if (jj < 0 || jj >= nt) continue
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) continue
        const ii = i + di
        if (ii < 0 || ii >= ns) continue
        const q = jj * ns + ii
        if (kind[q] !== ColumnKind.Open && !e.own) continue
        const na = ak + (di !== 0 && dj !== 0 ? DIAG : ACCESS_CELL)
        if (na < away[q]) { away[q] = na; heap.push(q, na) }
      }
    }
    if (++pops % FLOOD_STEP === 0) yield
  }
  for (let k = 0; k < n; k++) {
    if (kind[k] !== ColumnKind.Open) continue
    const a = away[k]
    d[k] = a > 0 ? -Math.min(a, THRESHOLD_OUTSIDE) : 0
  }
  // Rock takes the value of the nearest open or passage cell (breadth-first, copying, never adding),
  // so a wall reads the passage beside it and no light travels through rock.
  let frontier: number[] = []
  const done = new Uint8Array(n)
  for (let k = 0; k < n; k++) if (kind[k] === ColumnKind.Passage || (kind[k] === ColumnKind.Open && !e.own)) { frontier.push(k); done[k] = 1 }
  if (ceiling) roofBetween(ns, nt, kind, ceiling, roof)
  while (frontier.length > 0) {
    const next: number[] = []
    for (const k of frontier) {
      const i = k % ns, j = (k - i) / ns
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj
        if (jj < 0 || jj >= nt) continue
        for (let di = -1; di <= 1; di++) {
          const ii = i + di
          if (ii < 0 || ii >= ns) continue
          const q = jj * ns + ii
          if (done[q] || kind[q] !== ColumnKind.Rock) continue
          done[q] = 1
          d[q] = d[k]
          next.push(q)
        }
      }
    }
    frontier = next
    yield
  }
  // A grid with no open or passage cell at all: leave it fully lit rather than black.
  for (let k = 0; k < n; k++) if (!Number.isFinite(d[k])) d[k] = 0
  let outside: Float32Array | undefined
  if (e.own) {
    outside = away
    for (let k = 0; k < n; k++) if (!(away[k] < THRESHOLD_OUTSIDE)) away[k] = THRESHOLD_OUTSIDE
  }
  out.grid = { ...f, d, roof, terrain, outside, own: e.own }
}

/**
 * Where "under the roof" begins, for a cave of its hill's own rock: half way up through its roof,
 * not just under the hill. A cliff climbs metres between one cell and the next, so read a hand's
 * breadth under the hill, patches of its open face counted as inside and were lit as a cave.
 */
function roofBetween(ns: number, nt: number, kind: Uint8Array, ceiling: Float32Array, roof: Float32Array): void {
  const high = ceiling.slice(), top = roof.slice()
  for (let j = 0; j < nt; j++) for (let i = 0; i < ns; i++) {
    const k = j * ns + i
    if (kind[k] === ColumnKind.Open) continue
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      if (i + di < 0 || j + dj < 0 || i + di >= ns || j + dj >= nt) continue
      const c = ceiling[k + dj * ns + di]
      if (c > high[k]) high[k] = c
    }
    if (high[k] === -Infinity) {
      // No hollow by here: under the hill's lowest corner, or the foot of a sheer wall reads as under cover
      // where its height leaps between two cells, and wears black and brown teeth.
      for (let dj = Math.max(-1, -j); dj <= 1 && j + dj < nt; dj++) for (let di = Math.max(-1, -i); di <= 1 && i + di < ns; di++) roof[k] = Math.min(roof[k], top[k + dj * ns + di])
      continue
    }
    const thick = roof[k] - high[k]
    if (Number.isFinite(thick) && thick > 2 * ROOF_SKIN) roof[k] -= thick / 2 - ROOF_SKIN
  }
}

/** Build one enclosure's grid now, in one go (tests and tools). */
export function buildEnclosureGrid(e: Enclosure): AccessGrid {
  const out: { grid?: AccessGrid } = {}
  const job = buildEnclosureGridSteps(e, out)
  while (!job.next().done) { /* each step does its own work */ }
  return out.grid!
}

/** The part of a phase 4 branch (#705, CavernBranch) the grid's extent needs. */
interface BranchExtent { startS: number; startT: number; dirS: number; dirT: number; length: number; halfWidth: number; pocketRadius?: number }

/** Overhead skylight opening in a cavern ceiling (#805), given in cavern-local (s, t) or world (x, z). */
export interface CavernSkylight {
  s?: number
  t?: number
  x?: number
  z?: number
  radius: number
}

/** Optional extra chambers or loop hubs on extended multi-branch caverns (#805). */
interface ChamberExtent { s: number; t: number; long?: number; wide?: number; radiusLong?: number; radiusWide?: number }

/** Optional interconnecting loop corridors on extended multi-branch caverns (#805). */
interface LoopExtent { points: readonly { s: number; t: number }[]; halfWidth: number }

/** Read any valid overhead skylight openings attached to a cavern placement. */
export function cavernSkylights(c: CavernPlacement): readonly CavernSkylight[] {
  const list = (c as { skylights?: readonly CavernSkylight[] }).skylights
  if (!list || list.length === 0) return []
  return list
}

/** True when plan column `(s, t)` / world `(wx, wz)` lies under a cavern's overhead skylight shaft (#805). */
export function hasSkylightAt(c: CavernPlacement, s: number, t: number, wx: number, wz: number, worldSize = 0): boolean {
  const list = cavernSkylights(c)
  for (let i = 0; i < list.length; i++) {
    const sk = list[i]
    if (!Number.isFinite(sk.radius) || !(sk.radius > 0)) continue
    const r2 = sk.radius * sk.radius
    if (Number.isFinite(sk.s) && Number.isFinite(sk.t)) {
      const ds = s - sk.s!, dt = t - sk.t!
      if (ds * ds + dt * dt <= r2) return true
    } else if (Number.isFinite(sk.x) && Number.isFinite(sk.z)) {
      const dx = worldSize > 0 ? wrapDelta(sk.x!, wx, worldSize) : wx - sk.x!
      const dz = worldSize > 0 ? wrapDelta(sk.z!, wz, worldSize) : wz - sk.z!
      if (dx * dx + dz * dz <= r2) return true
    }
  }
  return false
}

/** How far past a cavern's plan outline its walls' relief can leave the carved floor showing (m). */
const FLOOR_PAST_PLAN = 2

/** A cavern placement (data.caverns: hillside caverns, through tunnels, spring outlets, sea caves and tide grottos, volcano chambers, lava tubes). */
export function cavernEnclosure(data: TerrainData, c: CavernPlacement): Enclosure {
  const endS = Math.max(tunnelEndS(c), hasChamber(c) ? chamberCentreS(c) + c.chamberLong : 0)
  // A chamberless wide shelter's rounded back cap extends tunnelHalf past c.length (matching cavernVolume.ts).
  const capReach = c.through || hasChamber(c) ? 0 : Math.max(0, c.tunnelHalf)
  let tHalf = c.tunnelHalf * 1.25 + Math.max(Math.abs(c.bend), Math.abs(centreline(c, endS)))
  if (hasChamber(c)) tHalf = Math.max(tHalf, Math.abs(centreline(c, chamberCentreS(c))) + c.chamberWide)
  let sMin = -c.apron - 2, sMax = endS + capReach + ROCK_MARGIN, tMin = -tHalf, tMax = tHalf
  if (c.descent) {
    const dEnd = c.descent.levelS + Math.max(c.chamberLong, c.tunnelHalf * 2)
    const dSide = Math.abs(c.bend) + Math.abs(c.descent.bend) + Math.max(c.chamberWide, c.tunnelHalf * 1.5)
    sMax = Math.max(sMax, dEnd + ROCK_MARGIN)
    tMin = Math.min(tMin, -dSide); tMax = Math.max(tMax, dSide)
  }
  // Side galleries and their dead-end pockets (#705 phase 4, #805, c.branches): straight bores from
  // (startS, startT) along (dirS, dirT). planDistance already counts them as passage, so the flood
  // reaches a pocket only by walking the branch from the bore, and it ends up darker than the bore.
  // The grid only has to be wide enough to hold them.
  for (const b of (c as { branches?: readonly BranchExtent[] }).branches ?? []) {
    const reach = b.length + (b.pocketRadius ?? 0)
    const r = Math.max(b.halfWidth, b.pocketRadius ?? 0)
    for (const along of [0, reach]) {
      const bs = b.startS + b.dirS * along, bt = b.startT + b.dirT * along
      sMin = Math.min(sMin, bs - r); sMax = Math.max(sMax, bs + r)
      tMin = Math.min(tMin, bt - r); tMax = Math.max(tMax, bt + r)
    }
  }
  for (const b of (c as { subBranches?: readonly BranchExtent[] }).subBranches ?? []) {
    const reach = b.length + (b.pocketRadius ?? 0)
    const r = Math.max(b.halfWidth, b.pocketRadius ?? 0)
    for (const along of [0, reach]) {
      const bs = b.startS + b.dirS * along, bt = b.startT + b.dirT * along
      sMin = Math.min(sMin, bs - r); sMax = Math.max(sMax, bs + r)
      tMin = Math.min(tMin, bt - r); tMax = Math.max(tMax, bt + r)
    }
  }
  for (const loop of (c as { loops?: readonly LoopExtent[] }).loops ?? []) {
    const r = Math.max(4, loop.halfWidth ?? 5)
    for (const pt of loop.points) {
      sMin = Math.min(sMin, pt.s - r); sMax = Math.max(sMax, pt.s + r)
      tMin = Math.min(tMin, pt.t - r); tMax = Math.max(tMax, pt.t + r)
    }
  }
  for (const ch of (c as { chambers?: readonly ChamberExtent[] }).chambers ?? []) {
    const long = ch.long ?? ch.radiusLong ?? 12
    const wide = ch.wide ?? ch.radiusWide ?? 12
    sMin = Math.min(sMin, ch.s - long); sMax = Math.max(sMax, ch.s + long)
    tMin = Math.min(tMin, ch.t - wide); tMax = Math.max(tMax, ch.t + wide)
  }
  for (const sk of cavernSkylights(c)) {
    if (Number.isFinite(sk.s) && Number.isFinite(sk.t) && Number.isFinite(sk.radius) && sk.radius > 0) {
      sMin = Math.min(sMin, sk.s! - sk.radius); sMax = Math.max(sMax, sk.s! + sk.radius)
      tMin = Math.min(tMin, sk.t! - sk.radius); tMax = Math.max(tMax, sk.t! + sk.radius)
    }
  }
  if (c.solved) {
    const { x, z, nx, nz } = c.solved
    sMin = tMin = Infinity; sMax = tMax = -Infinity
    for (let k = 0; k < 4; k++) {
      const p = toLocal(c, k & 1 ? x + nx - 1 : x, k & 2 ? z + nz - 1 : z, { s: 0, t: 0 })
      sMin = Math.min(sMin, p.s); sMax = Math.max(sMax, p.s); tMin = Math.min(tMin, p.t); tMax = Math.max(tMax, p.t)
    }
  }
  tMin -= ROCK_MARGIN; tMax += ROCK_MARGIN
  // Room outside each mouth for the threshold's ramp and its fade at the grid's edge (#817).
  const outside = THRESHOLD_OUTSIDE + THRESHOLD_EDGE
  sMin = Math.min(sMin, (Number.isFinite(c.portal) ? c.portal : 0) - outside)
  if (c.through) sMax = Math.max(sMax, (c.exitPortal ?? endS) + outside)
  const { solved } = c
  return {
    x: c.x, z: c.z, dirX: c.dirX, dirZ: c.dirZ, sMin, sMax, tMin, tMax, baseY: c.y, own: solved !== undefined,
    column(s, t, wx, wz, out) {
      // The hill as it was before the carve: the cavity lies under it.
      const top = cavernRoofAt(data, c, wx, wz)
      if (c.solved) {
        // Under cover wherever rock is left between the hollow and the hill's surface.
        const inPlan = planDistance(c, s, t) < 0.5, sky = top < c.y + 1.5 || (inPlan && solvedRockAt(c.solved, wx, top - 0.3, wz) < 0)
        out.kind = sky ? ColumnKind.Open : inPlan ? ColumnKind.Passage : ColumnKind.Rock
        out.roof = top
        if (out.kind === ColumnKind.Passage) {
          let y = Math.min(top - 0.3, c.solved.top)
          while (y > c.solved.y && solvedRockAt(c.solved, wx, y, wz) >= 0) y -= 0.5
          // At the hollow's edge on the map there may be no air at all: no ceiling to go by.
          if (y > c.solved.y) out.ceiling = y
        }
        return
      }
      const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
      // The hill covers a column when it stands a crown's height over the floor there: the same rule
      // that places the portal ("where the hill first covers the tunnel's crown").
      const floor = floorAt(c, sc)
      const covered = top - floor > c.tunnelHeight * 0.85
      const plan = planDistance(c, s, t)
      const inPlan = plan < 0.5
      // An explicit overhead skylight shaft (#805) opens a passage column straight to the sky so
      // daylight, dusk amber, and moonlight flood smoothly out from the skylight pool into surrounding halls.
      const skylight = covered && plan < 1.5 && hasSkylightAt(c, s, t, wx, wz, data.size)
      out.kind = !covered || skylight ? ColumnKind.Open : inPlan ? ColumnKind.Passage : ColumnKind.Rock
      out.roof = top
      // The carved floor runs a little way under the walls, and a spring outlet's tight cut climbs them.
      // Halfway up to the hill is well clear of both: the ground inside stays under it, the hill over it.
      if (out.kind !== ColumnKind.Open && plan < FLOOR_PAST_PLAN) out.crown = (floor + top) / 2
    },
    joined: solved && ((openX, openZ, x, z) => {
      const roof = cavernRoofAt(data, c, x, z), midX = (openX + x) / 2, midZ = (openZ + z) / 2
      const openTop = cavernRoofAt(data, c, openX, openZ), midTop = cavernRoofAt(data, c, midX, midZ)
      for (let y = c.y + 0.5; y < roof && y < solved.top; y += 0.5) {
        if (solvedRockAt(solved, x, y, z) < 0 && (y > midTop || solvedRockAt(solved, midX, y, midZ) < 0) && (y > openTop || solvedRockAt(solved, openX, y, openZ) < 0)) return true
      }
      return false
    }),
  }
}

/** Every enclosed space of a world: its cavern placements. A spring's cave is one of them (#819). */
export function worldEnclosures(data: TerrainData): Enclosure[] {
  const out: Enclosure[] = []
  for (const c of data.caverns ?? []) out.push(cavernEnclosure(data, c))
  return out
}

/** Build one cavern's grid (kept for callers that have a placement in hand). */
export function buildAccessGrid(data: TerrainData, c: CavernPlacement): AccessGrid {
  return buildEnclosureGrid(cavernEnclosure(data, c))
}

/** Every enclosed space's grid for a world; none without caves. */
export function buildAccessGrids(data: TerrainData): AccessGrid[] {
  return worldEnclosures(data).map(buildEnclosureGrid)
}

/** Sky access at a point from every grid: the darkest wins (grids do not overlap in practice). */
export function skyAccessAt(grids: readonly AccessGrid[], x: number, y: number, z: number, falloff: number, floor: number, worldSize = 0): number {
  if (!Number.isFinite(x + y + z)) return 1
  let a = 1
  for (const g of grids) {
    const dx = worldSize > 0 ? wrapDelta(x, g.centreX, worldSize) : g.centreX - x
    const dz = worldSize > 0 ? wrapDelta(z, g.centreZ, worldSize) : g.centreZ - z
    if (dx * dx + dz * dz > g.radius * g.radius) continue
    const qx = worldSize > 0 ? g.centreX - dx : x
    const qz = worldSize > 0 ? g.centreZ - dz : z
    const v = skyAccess(gridDistanceAt(g, qx, y, qz), falloff, floor)
    if (v < a) a = v
  }
  return a
}

/** A minimal binary min-heap of cell indices keyed by distance (lazy deletion). */
class MinHeap {
  private readonly keys: number[] = []
  private readonly vals: number[] = []
  get size(): number { return this.keys.length }
  push(k: number, v: number): void {
    const keys = this.keys, vals = this.vals
    let i = keys.length
    keys.push(k); vals.push(v)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (vals[p] <= v) break
      keys[i] = keys[p]; vals[i] = vals[p]; i = p
    }
    keys[i] = k; vals[i] = v
  }
  pop(): number {
    const keys = this.keys, vals = this.vals
    const top = keys[0]
    const lastK = keys.pop()!, lastV = vals.pop()!
    if (keys.length > 0) {
      let i = 0
      const n = keys.length
      for (;;) {
        const l = 2 * i + 1, r = l + 1
        let m = i, mv = lastV
        if (l < n && vals[l] < mv) { m = l; mv = vals[l] }
        if (r < n && vals[r] < mv) { m = r; mv = vals[r] }
        if (m === i) break
        keys[i] = keys[m]; vals[i] = vals[m]; i = m
      }
      keys[i] = lastK; vals[i] = lastV
    }
    return top
  }
}
