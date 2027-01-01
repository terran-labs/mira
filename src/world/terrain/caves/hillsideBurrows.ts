/**
 * Branching subterranean chambers (`CavernBranch[]`) and Alpine / multi-biome hillside burrows
 * across all 9 active worlds plus legacy Obsidian (#705 Phase 4).
 *
 *  - `attachCavernBranches`: welds 1 to 2 drivable side galleries and turnaround pockets directly
 *    into eligible hillside caverns (`cavern`) and volcano chambers (`volcano-chamber`) inside the
 *    parent's single Surface Nets volume and Rapier trimesh collider (zero extra draw calls/pipelines).
 *  - `findHillsideBurrows`: carves cozy, drivable hillside burrows and short winding hill-cut
 *    burrow tunnels (`kind: 'burrow'`) across Alpine hills and every other biome including lunar
 *    and Martian regolith lava-tubes, strictly obeying road, caldera, liquid, and landmark clearances.
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports; deterministic across hosts/workers.
 */
import { type TerrainData, rimRadius } from '../generate'
import { DiscGrid } from '../discGrid'
import { rng, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { HeightSampler } from '../sampler'
import { KIND_ALPINE, LOOK_ALPINE } from '../settings'
import { WAVE_MAX_AMPLITUDE } from '../../../../shared/water/waves'
import { wrapDelta } from '../../../../shared/wrap'
import { caveKeepOut, clearOfBase } from '../../architecture/baseFootprint'
import {
  CAVERN_REACH, PILLAR_FOOT, PIT_EDGE, TURN_ROOM_RADIUS,
  type CavernBranch, type CavernChamber, type CavernLoop, type CavernPlacement, type CavernSkylight,
  branchPlanDistance, centreline, chamberCentreS, chamberPillarLocal, deriveOpeningParams, floorAt, hasChamber, isVolcanoChamber,
  loopPlanDistance, outsidePlanReach, planDistance, planReachBoxes, planReachSpan, planReachWindow, toLocal, toWorld, tunnelEndS, clearOfCaves
} from './cavernShape'
import { VOLCANO_CALDERA_WALL_CLEARANCE, VOLCANO_ROAD_CLEARANCE } from './volcanoChambers'
// A burrow is refused, not lowered, where its approach fails the rule (#705, #720).
import { approachDrivable } from './mouthApproach'
import { insetCarveTooNearRoad } from '../terrainInsets'

/** Minimum road polyline clearance for hillside burrows and cavern branches (m). */
export const BURROW_ROAD_CLEARANCE = 24
/** Maximum drivable approach grade entering a hillside burrow mouth (`tan(24 deg) ~= 0.445`). */
export const MAX_BURROW_ENTRY_GRADE = 0.44
/** Minimum radial separation between two burrow entrances on the same world (m). */
const MIN_BURROW_SEPARATION = 170

/**
 * Side gallery half width and turnaround pocket radius (m). The gallery fits the widest vehicle
 * (Cyber Leviathan, 2.5 m) with room to steer past the wall's relief; the pocket lets it turn
 * round in a few moves, held by tests/world/cave-clear-lane-705.test.ts.
 */
export const BRANCH_HALF_WIDTH = 4.8
export const BRANCH_POCKET_RADIUS = 10.5
/** Plan radius (m) kept between a chamber pillar's centre and any branch: its 5.5 m foot and a margin. */
const PILLAR_CLEAR = 7
const endSOf = (b: CavernBranch) => b.startS + b.dirS * b.length
const endTOf = (b: CavernBranch) => b.startT + b.dirT * b.length

const EMPTY_F32 = new Float32Array(0)
const RING8_COS = new Float64Array(9)
const RING8_SIN = new Float64Array(9)
for (let k = 0; k < 8; k++) {
  const a = (k * Math.PI) / 4
  RING8_COS[k] = Math.cos(a) * 0.92
  RING8_SIN[k] = Math.sin(a) * 0.92
}
RING8_COS[8] = 0
RING8_SIN[8] = 0

function coverAt(s: HeightSampler, c: CavernPlacement, ls: number, lt: number, w: { x: number; z: number }): number {
  toWorld(c, ls, lt, w)
  return s.heightAt(w.x, w.z) - floorAt(c, Math.max(-c.apron, Math.min(tunnelEndS(c), ls)))
}

function gridRoadDist(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, half = data.size / 2
  const ix = Math.min(n - 1, Math.max(0, Math.round((x + half) / data.cell)))
  const iz = Math.min(n - 1, Math.max(0, Math.round((z + half) / data.cell)))
  return data.roadDist[iz * n + ix]
}

type HazardDisc = { x: number; z: number; radius: number }
/** Metres between a burrow and anything a space base keeps for itself. */
const BASE_CLEARANCE = 50

// The descent tests thousands of points against the same obstacles. Gather
// their footprints once, using the same clearances as a single point test. The
// space bases are the callers' own: a point has a quicker test for them.
function clearOfDiscs(data: TerrainData, far: (x: number, z: number, radius: number) => boolean): boolean {
  const v = data.layout.volcano
  const lake = data.lava.lake
  const lakeX = lake ? lake.x : v.x
  const lakeZ = lake ? lake.z : v.z
  const lakeR = Math.max(lake ? lake.radius : 0, v.calderaRadius)
  if (!far(lakeX, lakeZ, lakeR + VOLCANO_CALDERA_WALL_CLEARANCE + 2)) return false
  for (const p of data.lava.pools) if (!far(p.x, p.z, p.radius + 30)) return false
  for (const r of data.lava.rivers) {
    if (r.source && !far(r.source.x, r.source.z, r.source.radius + 30)) return false
    if (r.pool && !far(r.pool.x, r.pool.z, r.pool.radius + 30)) return false
  }
  for (const sp of data.layout.spawns) if (!far(sp.x, sp.z, 105)) return false
  if (data.monument && !far(data.monument.x, data.monument.z, data.monument.radius + 54)) return false
  for (const a of data.architectures ?? []) if (!far(a.x, a.z, a.radius * a.scale + 54)) return false
  for (const a of data.arches ?? []) if (!far(a.x, a.z, a.halfSpan + 54)) return false
  for (const cave of data.caves ?? []) if (!far(cave.x, cave.z, cave.clearRadius + 30)) return false
  return true
}

function descentObstacles(data: TerrainData): DiscGrid<HazardDisc> {
  const grid = new DiscGrid<HazardDisc>(data.size)
  clearOfDiscs(data, (x, z, radius) => {
    grid.add(x, z, radius, { x, z, radius })
    return true
  })
  for (const sb of data.spaceBases ?? []) for (const { x, z, r } of caveKeepOut(sb, data.size)) grid.add(x, z, r + BASE_CLEARANCE, { x, z, radius: r + BASE_CLEARANCE })
  return grid
}

function clearOfWorldHazards(
  data: TerrainData,
  x: number,
  z: number,
  allowVolcanoFlank: boolean,
  minRoadClear: number,
  discs?: DiscGrid<HazardDisc>,
): boolean {
  if (gridRoadDist(data, x, z) < minRoadClear) return false
  const size = data.size
  if (discs) {
    for (const d of discs.near(x, z)) {
      const dx = wrapDelta(x, d.x, size), dz = wrapDelta(z, d.z, size)
      if (dx * dx + dz * dz < d.radius * d.radius) return false
    }
  } else if (!clearOfDiscs(data, (ox, oz, r) => {
    const dx = wrapDelta(x, ox, size), dz = wrapDelta(z, oz, size)
    return dx * dx + dz * dz >= r * r
  }) || data.spaceBases?.some(sb => !clearOfBase(sb, x, z, BASE_CLEARANCE, size))) return false
  if (!allowVolcanoFlank) {
    const v = data.layout.volcano
    const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size)
    const radius = rimRadius(v) * 1.9 + 50
    if (dx * dx + dz * dz < radius * radius) return false
  }
  for (const r of data.lava.rivers) {
    const pad = r.cascade ? 48 : 34
    const b = r.bounds
    if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
      const minR = r.cascade ? r.width * 0.5 + 42 : r.width * 0.5 + 28
      if (distanceToPolylineCapped(r.points, false, x, z, minR) < minR) return false
    }
  }
  return true
}

/** Recompute tight `(centreX, centreZ, clearRadius)` enclosing parent tunnel, chamber, branches, loops, and skylights. */
export function recomputeCavernBounds(c: CavernPlacement): { centreX: number; centreZ: number; clearRadius: number } {
  const endS = tunnelEndS(c)
  let minS = -c.apron - c.tunnelHalf * 1.25
  let maxS = Math.max(endS + c.tunnelHalf * 1.25, hasChamber(c) ? (c.chamberS ?? c.length) + c.chamberLong : endS)
  const reachT = Math.max(hasChamber(c) ? c.chamberWide : 0, c.tunnelHalf * 1.25)
  const tailT = centreline(c, endS)
  let minT = Math.min(0, c.bend, tailT) - reachT
  let maxT = Math.max(0, c.bend, tailT) + reachT
  const includeBranch = (b: CavernBranch) => {
    const eS = b.startS + b.dirS * b.length
    const eT = b.startT + b.dirT * b.length
    minS = Math.min(minS, b.startS - b.halfWidth, eS - b.pocketRadius)
    maxS = Math.max(maxS, b.startS + b.halfWidth, eS + b.pocketRadius)
    minT = Math.min(minT, b.startT - b.halfWidth, eT - b.pocketRadius)
    maxT = Math.max(maxT, b.startT + b.halfWidth, eT + b.pocketRadius)
  }
  for (const b of c.branches ?? []) includeBranch(b)
  for (const b of c.subBranches ?? []) includeBranch(b)
  for (const loop of c.loops ?? []) {
    for (const p of loop.points) {
      minS = Math.min(minS, p.s - loop.halfWidth)
      maxS = Math.max(maxS, p.s + loop.halfWidth)
      minT = Math.min(minT, p.t - loop.halfWidth)
      maxT = Math.max(maxT, p.t + loop.halfWidth)
    }
  }
  for (const ch of c.chambers ?? []) {
    minS = Math.min(minS, ch.s - ch.radiusLong)
    maxS = Math.max(maxS, ch.s + ch.radiusLong)
    minT = Math.min(minT, ch.t - ch.radiusWide)
    maxT = Math.max(maxT, ch.t + ch.radiusWide)
  }
  for (const sk of c.skylights ?? []) {
    const r = sk.radius * 1.5
    minS = Math.min(minS, sk.s - r)
    maxS = Math.max(maxS, sk.s + r)
    minT = Math.min(minT, sk.t - r)
    maxT = Math.max(maxT, sk.t + r)
  }
  const midS = (minS + maxS) * 0.5
  const midT = (minT + maxT) * 0.5
  const w = { x: 0, z: 0 }
  toWorld(c, midS, midT, w)
  const clearRadius = Math.ceil(Math.hypot((maxS - minS) * 0.5, (maxT - minT) * 0.5)) + 2
  return { centreX: w.x, centreZ: w.z, clearRadius }
}

/** A cut must stay inside the tile, including the uncut border around it. */
function carveWindow(data: TerrainData, c: CavernPlacement) {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const reach = c.clearRadius + CAVERN_REACH + 3 * cell
  const ix0 = Math.max(0, Math.floor((c.centreX - reach + half) / cell))
  const ix1 = Math.min(n - 1, Math.ceil((c.centreX + reach + half) / cell))
  const iz0 = Math.max(0, Math.floor((c.centreZ - reach + half) / cell))
  const iz1 = Math.min(n - 1, Math.ceil((c.centreZ + reach + half) / cell))
  if (ix0 <= 1 || ix1 >= n - 2 || iz0 <= 1 || iz1 >= n - 2) return null
  return { ix0, ix1, iz0, iz1 }
}

/** Exact grid-cell audit matching `carveCavern`'s footprint for roads, caldera lake wall, and tile interior. */
function verifyCarveCellsSafe(
  data: TerrainData,
  c: CavernPlacement,
  minRoadPolyline: number,
  checkPoints: readonly { x: number; z: number }[],
  original?: CavernPlacement,
  survey = false,
): boolean {
  const n = data.resolution, cell = data.cell, half = data.size / 2, size = data.size
  const bounds = carveWindow(data, c)
  if (!bounds) return false
  const { ix0, ix1, iz0, iz1 } = bounds

  const v = data.layout.volcano
  const lake = data.lava.lake
  const lakeX = lake ? lake.x : v.x
  const lakeZ = lake ? lake.z : v.z
  const lakeClear = Math.max(lake ? lake.radius : 0, v.calderaRadius) + VOLCANO_CALDERA_WALL_CLEARANCE + 0.5
  const minLakeSq = lakeClear * lakeClear
  const local = { s: 0, t: 0 }
  // Nearly every cell of this square is far from the cavity; the boxes answer those (#840).
  const near = planReachBoxes(c, CAVERN_REACH)
  const [jx0, jz0, jx1, jz1] = planReachWindow(c, near, cell, half, ix0, iz0, ix1, iz1)

  for (let iz = jz0; iz <= jz1; iz++) {
    const wz = -half + iz * cell
    const ldz = wrapDelta(wz, lakeZ, size)
    const lakeRow = ldz * ldz <= minLakeSq
    const row = iz * n
    for (let ix = jx0; ix <= jx1; ix++) {
      // Only roads and the caldera can veto an ordinary cut here. A descent
      // also checks every changed cell against the other world hazards.
      const road = insetCarveTooNearRoad(data, row + ix)
      if (!original && !road && !lakeRow) continue
      const wx = -half + ix * cell
      const ldx = wrapDelta(wx, lakeX, size)
      const lakeCell = ldx * ldx + ldz * ldz <= minLakeSq
      if (!original && !road && !lakeCell) continue
      toLocal(c, wx, wz, local)
      if (outsidePlanReach(near, local.s, local.t)) continue
      const distance = planDistance(c, local.s, local.t)
      if (distance >= CAVERN_REACH) continue
      if (lakeCell) return false
      if (original) {
        const changed = distance < planDistance(original, local.s, local.t)
          || floorAt(c, local.s) < floorAt(original, local.s)
        if (changed && !clearOfWorldHazards(data, wx, wz, false, minRoadPolyline)) return false
      }
      if (road) {
        // Outside a portal the hill can already be below grade. Those
        // cells stay untouched, including the protected road shoulder.
        if (survey || c.kind !== 'through-tunnel') return false
        // Only the feathered outer ring may cross a shoulder. It is
        // clipped at the road boundary when the network is cut.
        if (distance < PIT_EDGE && data.heights[row + ix] > floorAt(c, local.s)) return false
      }
    }
  }

  for (let i = 0; i < checkPoints.length; i++) {
    const pt = checkPoints[i]
    for (let ri = 0; ri < data.roads.length; ri++) {
      const road = data.roads[ri]
      if (distanceToPolylineCapped(road.points, road.closed, pt.x, pt.z, minRoadPolyline) < minRoadPolyline) return false
    }
  }
  return true
}

// ---------------------------------------------------------------------------------------
// Part 1: Welded Branching Subterranean Chambers (`CavernBranch[]`)
// ---------------------------------------------------------------------------------------

/**
 * True only for saved pre-Sierra Alpine Ascent worlds (`alpineAscent === 1 && alpineRelief < 4`),
 * whose exact heightfields must regenerate bit-for-bit identically (`tests/world/alpine-saved-versions.test.ts`).
 */
export function isPreSierraSavedAlpine(s: TerrainData['settings']): boolean {
  return s.kind === KIND_ALPINE && s.look === LOOK_ALPINE && (s.alpineAscent ?? 0) === 1 && (s.alpineRelief ?? 0) < 4
}

/**
 * Attempt to attach drivable primary branching subterranean galleries and vaulted turnaround
 * chambers (`CavernBranch[]`) onto hillside caverns, through-tunnels, volcano chambers, and lava
 * tubes BEFORE `carveCavern()` runs (#705 Phase 4, #805). Every branch is validated against rock
 * overburden, road, caldera, liquid, pillar, magma-pool, and existing-cavern clearances.
 */
export function attachCavernBranches(
  data: TerrainData,
  s: HeightSampler,
  c: CavernPlacement,
  existing: readonly CavernPlacement[],
  survey = false,
): void {
  const preSierra = isPreSierraSavedAlpine(data.settings)
  const kind = c.kind
  if (preSierra && kind !== 'cavern' && kind !== 'volcano-chamber') return
  if (kind !== 'cavern' && kind !== 'volcano-chamber' && kind !== 'lava-tube' && kind !== 'through-tunnel') return
  const isVolcano = isVolcanoChamber(c)
  const isThrough = Boolean(c.through)
  const dry = data.settings.dry > 0
  const minDryH = dry ? -40 : 4.0
  const minRoadPolyline = isVolcano ? VOLCANO_ROAD_CLEARANCE : BURROW_ROAD_CLEARANCE
  const half = data.size / 2
  const pillarSide = -Math.sign(c.bend || 1)
  const minStartS = Math.max(c.portal + 15, -c.apron + 18)
  const maxStartS = isThrough
    ? Math.min((c.exitPortal ?? c.length) - 24, c.length - 26)
    : Math.max(minStartS, c.length * (isVolcano ? 0.80 : 0.88))

  interface ForkSpec {
    startS: number
    side: number
    dirS: number
    lengths: readonly number[]
    halfWidth: number
    height: number
    pocketTiers: readonly { radius: number; height: number }[]
  }

  const forkSpecs: ForkSpec[] = []
  const spanS = Math.max(0, maxStartS - minStartS)
  if (preSierra) {
    // Exact pre-Sierra two-fork schedule so saved Ascent rooms regenerate bit-for-bit identically.
    forkSpecs.push(
      {
        startS: c.length * 0.52,
        side: pillarSide,
        dirS: 0.36,
        lengths: [21, 15],
        halfWidth: BRANCH_HALF_WIDTH + (isVolcano ? 0.3 : 0),
        height: isVolcano ? 6.8 : 6.2,
        pocketTiers: [{ radius: BRANCH_POCKET_RADIUS + (isVolcano ? 0.5 : 0), height: isVolcano ? 11.2 : 9.6 }],
      },
      {
        startS: c.length * 0.78,
        side: -pillarSide,
        dirS: 0.30,
        lengths: [20, 14],
        halfWidth: BRANCH_HALF_WIDTH + (isVolcano ? 0.2 : 0),
        height: isVolcano ? 6.4 : 6.0,
        pocketTiers: [{ radius: BRANCH_POCKET_RADIUS + (isVolcano ? 0.3 : 0), height: isVolcano ? 10.4 : 9.2 }],
      },
    )
  } else if (isThrough) {
    // Stagger up to 5 forks across valley-to-valley through-tunnels (staying clear of both portals).
    const stations = spanS >= 85
      ? [
        { frac: 0.08, side: pillarSide, dirS: 0.34 },
        { frac: 0.28, side: -pillarSide, dirS: 0.32 },
        { frac: 0.50, side: pillarSide, dirS: 0.30 },
        { frac: 0.72, side: -pillarSide, dirS: 0.28 },
        { frac: 0.92, side: pillarSide, dirS: 0.26 },
      ]
      : spanS >= 30
        ? [
          { frac: 0.15, side: pillarSide, dirS: 0.32 },
          { frac: 0.50, side: -pillarSide, dirS: 0.30 },
          { frac: 0.85, side: pillarSide, dirS: 0.28 },
        ]
        : [
          { frac: 0.50, side: pillarSide, dirS: 0.30 },
          { frac: 0.50, side: -pillarSide, dirS: 0.30 },
        ]
    const tallPocket = Math.max(10.8, Math.min(15.5, (c.chamberHeight || c.tunnelHeight * 1.4) * 0.88))
    for (const st of stations) {
      const startS = minStartS + spanS * st.frac
      if (startS < minStartS || startS > maxStartS) continue
      forkSpecs.push({
        startS,
        side: st.side,
        dirS: st.dirS,
        lengths: [44, 34, 24, 18],
        halfWidth: Math.max(BRANCH_HALF_WIDTH + 0.3, Math.min(5.4, c.tunnelHalf)),
        height: Math.max(6.2, Math.min(8.0, c.tunnelHeight * 0.88)),
        pocketTiers: [
          { radius: 13.0, height: tallPocket },
          { radius: 10.6, height: 9.4 },
        ],
      })
    }
  } else {
    // Up to 5 primary flank galleries on hillside caverns, volcano chambers, and lava tubes.
    // Keep dirS gentle (<= 0.34 on caverns, <= 0.28 on narrower curved lava tubes) and generous
    // gallery half-width so Leviathan turns cleanly both into and out of every branch toward the mouth.
    const isTube = c.kind === 'lava-tube'
    const stations = spanS >= 24
      ? [
        { frac: 0.05, side: pillarSide, dirS: isTube ? 0.26 : 0.34, lengths: [42, 32, 22, 16] },
        { frac: 0.28, side: -pillarSide, dirS: isTube ? 0.24 : 0.32, lengths: [44, 34, 24, 16] },
        { frac: 0.52, side: pillarSide, dirS: isTube ? 0.22 : 0.30, lengths: [40, 30, 22, 16] },
        { frac: 0.76, side: -pillarSide, dirS: isTube ? 0.20 : 0.28, lengths: [38, 28, 20, 15] },
        { frac: 0.96, side: pillarSide, dirS: isTube ? 0.18 : 0.26, lengths: [34, 26, 18, 14] },
      ]
      : [
        { frac: 0.15, side: pillarSide, dirS: isTube ? 0.24 : 0.32, lengths: [40, 30, 22, 16] },
        { frac: 0.25, side: -pillarSide, dirS: isTube ? 0.24 : 0.32, lengths: [40, 30, 22, 16] },
        { frac: 0.85, side: pillarSide, dirS: isTube ? 0.20 : 0.28, lengths: [34, 24, 18, 14] },
        { frac: 0.95, side: -pillarSide, dirS: isTube ? 0.20 : 0.28, lengths: [34, 24, 18, 14] },
      ]
    const tallR = BRANCH_POCKET_RADIUS + (isVolcano ? 2.5 : 2.0)
    const tallH = isVolcano ? 12.8 : 11.4
    for (const st of stations) {
      const startS = minStartS + spanS * st.frac
      if (startS < minStartS || startS > maxStartS) continue
      forkSpecs.push({
        startS,
        side: st.side,
        dirS: st.dirS,
        lengths: st.lengths,
        halfWidth: BRANCH_HALF_WIDTH + (isVolcano ? 0.65 : 0.30),
        height: isVolcano ? 7.0 : 6.4,
        pocketTiers: [
          { radius: tallR, height: tallH },
          { radius: 10.6, height: 9.4 },
        ],
      })
    }
  }

  const accepted: CavernBranch[] = c.branches ? c.branches.slice() : []
  const w = { x: 0, z: 0 }

  for (let fi = 0; fi < forkSpecs.length; fi++) {
    const spec = forkSpecs[fi]
    const sc = Math.max(0, Math.min(c.length, spec.startS))
    const startT = centreline(c, sc)
    const dirT = spec.side * Math.sqrt(1 - spec.dirS * spec.dirS)
    // Keep same-side forks separated along the bore so Leviathan turns cleanly at every junction.
    if (accepted.some(a => Math.sign(a.dirT) === spec.side && Math.abs(a.startS - spec.startS) < 18)) continue

    let placedFork = false
    for (let ti = 0; ti < spec.pocketTiers.length && !placedFork; ti++) {
      const tier = spec.pocketTiers[ti]
      for (let li = 0; li < spec.lengths.length; li++) {
        const len = spec.lengths[li]
        const branch: CavernBranch = {
          startS: spec.startS,
          startT,
          dirS: spec.dirS,
          dirT,
          length: len,
          halfWidth: spec.halfWidth,
          height: spec.height,
          pocketRadius: tier.radius,
          pocketHeight: tier.height,
        }

        // Avoid grazing or intersecting previously accepted branches before intentional loops are wired.
        const bEndS = endSOf(branch), bEndT = endTOf(branch)
        if (!preSierra) {
          let overlapsSibling = false
          for (let ai = 0; ai < accepted.length && !overlapsSibling; ai++) {
            const prev = accepted[ai]
            for (let u = 8; u <= branch.length; u += 4) {
              const ps = branch.startS + u * branch.dirS, pt = branch.startT + u * branch.dirT
              if (branchPlanDistance(prev, ps, pt) < branch.halfWidth + 5) { overlapsSibling = true; break }
            }
            if (!overlapsSibling && branchPlanDistance(prev, bEndS, bEndT) < branch.pocketRadius + 5) overlapsSibling = true
          }
          if (overlapsSibling) continue
        }

        // 1. Verify solid rock overburden along gallery and full back turnaround pocket (no unintended breakthrough).
        let ok = true
        let minPocketCover = Infinity
        const checkPts: { x: number; z: number }[] = []
        const galleryPad = branch.halfWidth + 2.5
        const minGalleryCover = branch.height + (preSierra ? 4.2 : 4.4)
        for (let u = 4; u <= branch.length && ok; u += 5) {
          for (const vOff of [-galleryPad, 0, galleryPad]) {
            const ls = branch.startS + u * branch.dirS - vOff * branch.dirT
            const lt = branch.startT + u * branch.dirT + vOff * branch.dirS
            const h = coverAt(s, c, ls, lt, w)
            if (h < minGalleryCover || h > 260) { ok = false; break }
            if (Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32) { ok = false; break }
            if (s.heightAt(w.x, w.z) < minDryH) { ok = false; break }
            if (vOff === 0) checkPts.push({ x: w.x, z: w.z })
          }
        }
        if (!ok) continue

        const pPad = branch.pocketRadius + 3.0
        for (let k = 0; k < 9 && ok; k++) {
          const ls = bEndS + RING8_COS[k] * pPad
          const lt = bEndT + RING8_SIN[k] * pPad
          const h = coverAt(s, c, ls, lt, w)
          if (h < minPocketCover) minPocketCover = h
          if (h < branch.pocketHeight + 4.8 || h > 270) { ok = false; break }
          if (Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32) { ok = false; break }
          if (s.heightAt(w.x, w.z) < minDryH) { ok = false; break }
          if (!clearOfWorldHazards(data, w.x, w.z, isVolcano, minRoadPolyline)) { ok = false; break }
          checkPts.push({ x: w.x, z: w.z })
        }
        if (!ok) continue

        // Keep the whole gallery and its pocket, with the pool's sloped dish, clear of a magma pool.
        if (c.magmaPool) {
          const mp = c.magmaPool
          const dish = mp.radius + 2.6
          for (let u = 0; u <= branch.length && ok; u += 2) {
            toWorld(c, branch.startS + u * branch.dirS, branch.startT + u * branch.dirT, w)
            if (Math.hypot(w.x - mp.x, w.z - mp.z) < dish + branch.halfWidth + 1) ok = false
          }
          toWorld(c, bEndS, bEndT, w)
          if (Math.hypot(w.x - mp.x, w.z - mp.z) < dish + branch.pocketRadius + 1) ok = false
          if (!ok) continue
        }
        // And clear of any chamber pillar, foot and all.
        const pillar = chamberPillarLocal(c)
        if (pillar) {
          for (let u = 0; u <= branch.length && ok; u += 2) {
            const ds = branch.startS + u * branch.dirS - pillar.s, dt = branch.startT + u * branch.dirT - pillar.t
            if (Math.hypot(ds, dt) < PILLAR_CLEAR + branch.halfWidth) ok = false
          }
          if (Math.hypot(bEndS - pillar.s, bEndT - pillar.t) < PILLAR_CLEAR + branch.pocketRadius) ok = false
          if (!ok) continue
        }
        // On through-tunnels, stay strictly clear of both open mouth aprons and the second flank pillar.
        if (isThrough && hasChamber(c) && c.chamberWide >= 14) {
          const cs = chamberCentreS(c), ct = centreline(c, cs), sideSign = Math.sign(c.bend || 1)
          const p2s = cs - c.chamberLong * 0.20
          const p2t = ct + sideSign * Math.max(c.tunnelHalf + 4.8, c.chamberWide * 0.58)
          for (let u = 0; u <= branch.length && ok; u += 2) {
            if (Math.hypot(branch.startS + u * branch.dirS - p2s, branch.startT + u * branch.dirT - p2t) < PILLAR_CLEAR + branch.halfWidth) ok = false
          }
          if (Math.hypot(bEndS - p2s, bEndT - p2t) < PILLAR_CLEAR + branch.pocketRadius) ok = false
          if (!ok) continue
        }

        // Upgrade deep-cover terminal chambers into soaring cathedral vaults (#805).
        if (!preSierra && minPocketCover >= 25 && branch.length >= 24) {
          branch.pocketHeight = Math.min(20.5, Math.floor((minPocketCover - 5.5) * 2) / 2)
          branch.cathedral = true
        }

        // 2. Test-attach branch, recompute parent bounding circle, and verify exact carve-cell + landmark safety.
        const prevBranches = c.branches
        const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
        c.branches = [...accepted, branch]
        const bounds = recomputeCavernBounds(c)
        c.centreX = bounds.centreX
        c.centreZ = bounds.centreZ
        c.clearRadius = bounds.clearRadius

        let safe = (preSierra || c.clearRadius <= 180) && clearOfCaves(data, existing, c.centreX, c.centreZ, c.clearRadius, 36)
        if (safe && data.monument) {
          const dm = Math.hypot(wrapDelta(data.monument.x, c.centreX, data.size), wrapDelta(data.monument.z, c.centreZ, data.size))
          if (dm <= c.clearRadius + data.monument.radius + 8) safe = false
        }
        if (safe) {
          for (const a of data.architectures ?? []) {
            const da = Math.hypot(wrapDelta(a.x, c.centreX, data.size), wrapDelta(a.z, c.centreZ, data.size))
            if (da <= c.clearRadius + a.radius * a.scale + 8) { safe = false; break }
          }
        }
        if (safe) safe = verifyCarveCellsSafe(data, c, minRoadPolyline, checkPts, undefined, survey)

        if (safe) {
          accepted.push(branch)
          placedFork = true
          break
        }
        c.branches = prevBranches
        c.centreX = prevCX
        c.centreZ = prevCZ
        c.clearRadius = prevR
      }
    }
  }

  if (accepted.length > 0) c.branches = accepted
}

/**
 * Add a winding rear descent and a deep turnaround pocket (or tall cathedral grotto when
 * deep mountain cover permits) to an already valid hillside cavern (#748, #805). Keeps its
 * original chamber and accepted primary galleries intact.
 */
export function extendCavernDescent(
  data: TerrainData,
  sampler: HeightSampler,
  original: CavernPlacement,
  existing: readonly CavernPlacement[],
): CavernPlacement {
  // Preserve bit-identical terrain heightfields on saved pre-Sierra Alpine Ascent worlds (relief < 4).
  if (isPreSierraSavedAlpine(data.settings)) return original
  if (original.kind !== 'cavern' || original.through || original.descent
    || (original.branches?.length ?? 0) > 6) return original

  const random = rng(subSeed(original.seed, 748))
  const firstSide = random() < 0.5 ? -1 : 1
  const originalEnd = original.length
  const branches = original.branches ?? []
  // Only push startS behind branches whose pocket actually intrudes near the rear continuation axis.
  const axisPocketEnds = branches
    .filter(b => Math.abs(endTOf(b) - original.bend) < b.pocketRadius + original.tunnelHalf + 8)
    .map(b => endSOf(b) + b.pocketRadius)
  const startS = Math.max(originalEnd + original.chamberLong, ...axisPocketEnds) + 3
  const longRun = 64 + 16 * random()
  const baseBend = 7 + 4 * random()
  // Stay safely above sea level (y = 0) plus storm wave crest clearance so the deep chamber stays dry.
  const minimumFloor = WAVE_MAX_AMPLITUDE + 2.5
  const world = { x: 0, z: 0 }
  const obstacles = descentObstacles(data)

  const runs = [longRun, longRun - 16, longRun - 32, 34, 24]
  const grades = [0.20, 0.14, 0.08, 0.04]
  const bendScales = [1, 1.85]
  for (const run of runs) {
    if (run < 20) continue
    // For a fixed run, signed bend and pocket, changing grade only changes
    // the floor. Remember which footprints cannot work at a smaller drop.
    const pocketTiers = [
      { radius: 18.5, height: 13.5, blocked: new Set<number>() },
      { radius: 15.5, height: 11.2, blocked: new Set<number>() },
    ]
    for (const grade of grades) {
      for (const bendScale of bendScales) {
        for (const side of [firstSide, -firstSide]) {
          // smoothstep peaks at 1.5 times its average grade (0.20 * 1.5 = 0.30 <= tan(18 deg)).
          // Reserve a level run through the final fork and its turnaround pocket.
          const levelS = startS + run
          const bend = baseBend * bendScale
          const baseC: CavernPlacement = {
            ...original,
            chamberS: originalEnd,
            length: levelS + 8,
            descent: { startS, levelS, drop: run * grade, bend: side * bend },
          }
          if (floorAt(baseC, baseC.length) < minimumFloor) continue

          for (const pt of pocketTiers) {
            if (pt.blocked.has(side * bend)) continue
            const c: CavernPlacement = { ...baseC }
            const pocket: CavernBranch = {
              startS: levelS,
              startT: centreline(c, levelS),
              dirS: Math.sqrt(1 - 0.28 ** 2),
              dirT: side * 0.28,
              length: 22,
              halfWidth: Math.min(original.tunnelHalf, 5.6),
              height: 6.8,
              pocketRadius: pt.radius,
              pocketHeight: pt.height,
            }
            c.branches = [...branches, pocket]
            Object.assign(c, recomputeCavernBounds(c))
            // The tile veto is independent of grade. On a coastal hill it
            // can reject every descent before the dense roof survey.
            if (c.clearRadius > 180 || !carveWindow(data, c)) {
              pt.blocked.add(side * bend)
              continue
            }
            if (!clearOfCaves(data, existing, c.centreX, c.centreZ, c.clearRadius, 36)) continue

            // Audit the new void densely in its own frame. Use the full pocket crown
            // within its outline and extra cover for smoothing, relief and mesher skin sinks.
            const reachT = Math.abs(bend) + original.tunnelHalf + pocket.length + pocket.pocketRadius + 4
            let covered = true
            let minPocketCover = Infinity
            // Points past these boxes are more than 3 m from the new void and are skipped below anyway (#840).
            const near = planReachBoxes(c, 3)
            const span: [number, number] = [0, 0]
            for (let ls = originalEnd; ls <= endSOf(pocket) + pocket.pocketRadius + 4 && covered; ls += 2) {
              planReachSpan(near, ls, span, c, 3)
              if (span[0] > span[1]) continue
              const floor = floorAt(c, ls)
              for (let lt = original.bend - reachT; lt <= original.bend + reachT; lt += 2) {
                if (lt < span[0] || lt > span[1]) continue
                const distance = planDistance(c, ls, lt)
                if (distance > 3 || distance >= planDistance(original, ls, lt)) continue
                toWorld(c, ls, lt, world)
                const inPocket = branchPlanDistance(pocket, ls, lt) <= 3
                const headroom = inPocket ? pocket.pocketHeight : c.tunnelHeight
                const cover = sampler.heightAt(world.x, world.z) - floor
                if (inPocket && cover < minPocketCover) minPocketCover = cover
                // Too much cover can improve when the floor rises. Too
                // little cannot, and the same plan still hits the same hazards.
                if (cover > 260) { covered = false; break }
                if (cover < headroom + 6 || !clearOfWorldHazards(data, world.x, world.z, false, BURROW_ROAD_CLEARANCE, obstacles)) {
                  pt.blocked.add(side * bend)
                  covered = false
                  break
                }
              }
            }
            if (covered && verifyCarveCellsSafe(data, c, BURROW_ROAD_CLEARANCE, [], original)) {
              // Vaulted cathedral grotto (#748, #805): when deep mountain rock holds >= 25 m of cover
              // over the pocket footprint, lift the deep chamber into a soaring 19..22 m crystal vault.
              const cathedralRoll = rng(subSeed(original.seed, 7489))()
              if (minPocketCover >= 25 && cathedralRoll < 0.72) {
                const cathedralHeight = Math.min(22, Math.floor((minPocketCover - 6) * 2) / 2)
                pocket.pocketHeight = Math.max(19, cathedralHeight)
                pocket.cathedral = true
                c.descent!.cathedral = true
              }
              return c
            }
          }
        }
      }
    }
  }
  return original
}

/**
 * Expand a cavern into a true multi-branch subterranean network (#805):
 *  1. Enlarge primary/cathedral chambers (up to 1.6x..2.0x) where overburden allows.
 *  2. Attach mid-descent primary branches (kept before the terminal descent pocket so `branches.at(-1)` stays the deep pocket).
 *  3. Fork secondary sub-branches (`c.subBranches`) off longer primary galleries.
 *  4. Carve interconnecting loop / shortcut rings (`c.loops`) so players can drive circuits without dead ends.
 *  5. Punch 1 to 2 natural skylight chimneys (`c.skylights`) through thin-to-moderate chamber roofs.
 *
 * Every mutation is strictly transactional and rolled back if any rock-cover, grade, road, caldera,
 * pillar, magma-pool, or landmark clearance check fails.
 */
export function attachCavernNetworkEnhancements(
  data: TerrainData,
  s: HeightSampler,
  c: CavernPlacement,
  existing: readonly CavernPlacement[],
  survey = false,
): void {
  if (isPreSierraSavedAlpine(data.settings)) return
  if (c.realHole || c.shelter || c.kind === 'burrow') return
  const isVolcano = isVolcanoChamber(c)
  const isThrough = Boolean(c.through)
  const dry = data.settings.dry > 0
  const minDryH = dry ? -40 : 4.0
  const minRoadPolyline = isVolcano ? VOLCANO_ROAD_CLEARANCE : BURROW_ROAD_CLEARANCE
  const half = data.size / 2
  const w = { x: 0, z: 0 }

  const checkPlacementValid = (checkPts: readonly { x: number; z: number }[]): boolean => {
    const bounds = recomputeCavernBounds(c)
    c.centreX = bounds.centreX
    c.centreZ = bounds.centreZ
    c.clearRadius = bounds.clearRadius
    if (c.clearRadius > 180) return false
    if (!clearOfCaves(data, existing, c.centreX, c.centreZ, c.clearRadius, 36)) return false
    if (data.monument) {
      const dm = Math.hypot(wrapDelta(data.monument.x, c.centreX, data.size), wrapDelta(data.monument.z, c.centreZ, data.size))
      if (dm <= c.clearRadius + data.monument.radius + 8) return false
    }
    for (const a of data.architectures ?? []) {
      const da = Math.hypot(wrapDelta(a.x, c.centreX, data.size), wrapDelta(a.z, c.centreZ, data.size))
      if (da <= c.clearRadius + a.radius * a.scale + 8) return false
    }
    return verifyCarveCellsSafe(data, c, minRoadPolyline, checkPts, undefined, survey)
  }

  // 1. Enlarge main chamber into a soaring vaulted cathedral dome where thick mountain cover allows.
  if (hasChamber(c) && (c.kind === 'cavern' || c.kind === 'volcano-chamber' || c.archetype === 'grand-cathedral')) {
    const origLong = c.chamberLong, origWide = c.chamberWide, origH = c.chamberHeight
    const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
    const cs = chamberCentreS(c), ct = centreline(c, cs)
    for (const scale of [1.55, 1.38, 1.22]) {
      const nLong = Math.min(32, Math.round(origLong * scale * 2) / 2)
      const nWide = Math.min(26, Math.round(origWide * scale * 2) / 2)
      const nH = Math.min(25, Math.round(origH * (1 + (scale - 1) * 1.15) * 2) / 2)
      // Do not expand a single-mouth main chamber into the start of a rear descent.
      if (c.descent && cs + nLong > c.descent.startS - 2) continue
      let ok = true
      const checkPts: { x: number; z: number }[] = []
      for (let k = 0; k < 9 && ok; k++) {
        const ls = cs + RING8_COS[k] * (nLong + 3.5)
        const lt = ct + RING8_SIN[k] * (nWide + 3.5)
        const cov = coverAt(s, c, ls, lt, w)
        if (cov < nH + 5.2 || cov > 270) { ok = false; break }
        if (Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32) { ok = false; break }
        if (s.heightAt(w.x, w.z) < minDryH || !clearOfWorldHazards(data, w.x, w.z, isVolcano, minRoadPolyline)) { ok = false; break }
        checkPts.push({ x: w.x, z: w.z })
      }
      if (!ok) continue
      c.chamberLong = nLong; c.chamberWide = nWide; c.chamberHeight = nH
      // Ensure any newly awakened chamber pillar (and through-tunnel second flank pillar) stays
      // cleanly clear of all branches and magma pools.
      const pil = chamberPillarLocal(c)
      let pilSafe = true
      if (pil) {
        for (const br of c.branches ?? []) {
          if (branchPlanDistance(br, pil.s, pil.t) < PILLAR_CLEAR) { pilSafe = false; break }
        }
        if (pilSafe && c.magmaPool) {
          toWorld(c, pil.s, pil.t, w)
          if (Math.hypot(w.x - c.magmaPool.x, w.z - c.magmaPool.z) < c.magmaPool.radius + PILLAR_CLEAR + 2) pilSafe = false
        }
      }
      if (pilSafe && isThrough && c.chamberWide >= 14) {
        const sideSign = Math.sign(c.bend || 1)
        const p2s = cs - c.chamberLong * 0.20
        const p2t = ct + sideSign * Math.max(c.tunnelHalf + 4.8, c.chamberWide * 0.58)
        for (const br of c.branches ?? []) {
          if (branchPlanDistance(br, p2s, p2t) < PILLAR_CLEAR) { pilSafe = false; break }
        }
      }
      if (pilSafe && checkPlacementValid(checkPts)) break
      c.chamberLong = origLong; c.chamberWide = origWide; c.chamberHeight = origH
      c.centreX = prevCX; c.centreZ = prevCZ; c.clearRadius = prevR
    }
  }

  // 2. Attach up to 3 deep-level side branches along a rear descent (inserted before the terminal pocket).
  if (c.descent && c.branches && c.branches.length > 0 && c.branches.length < 7) {
    const descentSpan = c.descent.levelS - c.descent.startS
    if (descentSpan >= 30) {
      const deepSide = -Math.sign(c.descent.bend || 1)
      const stations = [
        { sPos: c.descent.startS + descentSpan * 0.30, side: deepSide },
        { sPos: c.descent.startS + descentSpan * 0.56, side: -deepSide },
        { sPos: c.descent.startS + descentSpan * 0.80, side: deepSide },
      ]
      const deepTiers = [
        { r: 12.5, h: 11.6 },
        { r: 10.6, h: 9.4 },
      ]
      for (const st of stations) {
        const curBranches = c.branches
        if (!curBranches || curBranches.length >= 7) break
        const startT = centreline(c, st.sPos)
        const dirS = 0.36
        const dirT = st.side * Math.sqrt(1 - dirS * dirS)
        let placedDeep = false
        for (const tier of deepTiers) {
          if (placedDeep) break
          for (const len of [36, 26, 18]) {
            const br: CavernBranch = {
              startS: st.sPos,
              startT,
              dirS,
              dirT,
              length: len,
              halfWidth: BRANCH_HALF_WIDTH + 0.25,
              height: 6.5,
              pocketRadius: tier.r,
              pocketHeight: tier.h,
            }
            const bEndS = endSOf(br), bEndT = endTOf(br)
            let ok = true
            for (const prev of curBranches) {
              if (branchPlanDistance(prev, bEndS, bEndT) < br.pocketRadius + 5) { ok = false; break }
            }
            const checkPts: { x: number; z: number }[] = []
            for (let u = 4; u <= br.length && ok; u += 5) {
              for (const vOff of [-(br.halfWidth + 2.5), 0, br.halfWidth + 2.5]) {
                const ls = br.startS + u * br.dirS - vOff * br.dirT
                const lt = br.startT + u * br.dirT + vOff * br.dirS
                const cov = coverAt(s, c, ls, lt, w)
                if (cov < br.height + 4.6 || cov > 260 || Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32 || s.heightAt(w.x, w.z) < minDryH) { ok = false; break }
                if (vOff === 0) checkPts.push({ x: w.x, z: w.z })
              }
            }
            for (let k = 0; k < 9 && ok; k++) {
              const ls = bEndS + RING8_COS[k] * (br.pocketRadius + 3)
              const lt = bEndT + RING8_SIN[k] * (br.pocketRadius + 3)
              const cov = coverAt(s, c, ls, lt, w)
              if (cov < br.pocketHeight + 4.8 || cov > 270 || Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32
                || s.heightAt(w.x, w.z) < minDryH || !clearOfWorldHazards(data, w.x, w.z, isVolcano, minRoadPolyline)) { ok = false; break }
              checkPts.push({ x: w.x, z: w.z })
            }
            if (!ok) continue
            const prevBranches: CavernBranch[] = curBranches
            const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
            // Insert immediately before the terminal descent pocket so branches.at(-1) stays the deep pocket.
            c.branches = [...prevBranches.slice(0, -1), br, prevBranches[prevBranches.length - 1]]
            if (checkPlacementValid(checkPts)) { placedDeep = true; break }
            c.branches = prevBranches
            c.centreX = prevCX; c.centreZ = prevCZ; c.clearRadius = prevR
          }
        }
      }
    }
  }

  // 3. Secondary sub-branches (`c.subBranches`) forking off primary branch corridors or chambers.
  const primaryBranches = c.branches ?? []
  const subBranches: CavernBranch[] = []
  const subTiers = [
    { r: 11.8, h: 11.0 },
    { r: 10.2, h: 9.2 },
  ]
  for (let bi = 0; bi < primaryBranches.length && subBranches.length < 3; bi++) {
    const parent = primaryBranches[bi]
    if (parent.length < 16) continue
    const forkU = parent.length * 0.72
    const originS = parent.startS + parent.dirS * forkU
    const originT = parent.startT + parent.dirT * forkU
    const baseAngle = Math.atan2(parent.dirT, parent.dirS)
    const sideSign = Math.sign(parent.dirT || 1)
    // Angle gently outward/forward from the parent branch so it explores deeper into the mountain.
    for (const deltaAngle of [sideSign * 0.78, -sideSign * 0.78]) {
      const ang = baseAngle + deltaAngle
      const dirS = Math.cos(ang), dirT = Math.sin(ang)
      if (dirS < -0.25) continue
      let placedSub = false
      for (const tier of subTiers) {
        if (placedSub) break
        for (const len of [34, 24, 18]) {
          const sub: CavernBranch = {
            startS: originS,
            startT: originT,
            dirS,
            dirT,
            length: len,
            halfWidth: BRANCH_HALF_WIDTH,
            height: Math.max(6.2, parent.height - 0.3),
            pocketRadius: tier.r,
            pocketHeight: tier.h,
            parentBranchIndex: bi,
          }
          const sEndS = endSOf(sub), sEndT = endTOf(sub)
          let ok = true
          let minCov = Infinity
          const checkPts: { x: number; z: number }[] = []
          // Stay clear of main bore centreline and other branches.
          for (let u = 8; u <= sub.length && ok; u += 4) {
            const ls = sub.startS + u * sub.dirS, lt = sub.startT + u * sub.dirT
            if (Math.abs(lt - centreline(c, Math.max(0, Math.min(c.length, ls)))) < c.tunnelHalf + sub.halfWidth + 5) { ok = false; break }
            for (let oi = 0; oi < primaryBranches.length; oi++) {
              if (oi === bi) continue
              if (branchPlanDistance(primaryBranches[oi], ls, lt) < sub.halfWidth + 4) { ok = false; break }
            }
            for (const existingSub of subBranches) {
              if (branchPlanDistance(existingSub, ls, lt) < sub.halfWidth + 5) { ok = false; break }
            }
          }
          for (let u = 4; u <= sub.length && ok; u += 5) {
            for (const vOff of [-(sub.halfWidth + 2.5), 0, sub.halfWidth + 2.5]) {
              const ls = sub.startS + u * sub.dirS - vOff * sub.dirT
              const lt = sub.startT + u * sub.dirT + vOff * sub.dirS
              const cov = coverAt(s, c, ls, lt, w)
              if (cov < sub.height + 4.6 || cov > 260 || Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32 || s.heightAt(w.x, w.z) < minDryH) { ok = false; break }
              if (vOff === 0) checkPts.push({ x: w.x, z: w.z })
            }
          }
          for (let k = 0; k < 9 && ok; k++) {
            const ls = sEndS + RING8_COS[k] * (sub.pocketRadius + 3)
            const lt = sEndT + RING8_SIN[k] * (sub.pocketRadius + 3)
            const cov = coverAt(s, c, ls, lt, w)
            if (cov < minCov) minCov = cov
            if (cov < sub.pocketHeight + 4.8 || cov > 270 || Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32
              || s.heightAt(w.x, w.z) < minDryH || !clearOfWorldHazards(data, w.x, w.z, isVolcano, minRoadPolyline)) { ok = false; break }
            checkPts.push({ x: w.x, z: w.z })
          }
          if (ok && c.magmaPool) {
            toWorld(c, sEndS, sEndT, w)
            if (Math.hypot(w.x - c.magmaPool.x, w.z - c.magmaPool.z) < c.magmaPool.radius + sub.pocketRadius + 4) ok = false
          }
          if (!ok) continue
          if (minCov >= 24) {
            sub.pocketHeight = Math.min(18.5, Math.floor((minCov - 5.5) * 2) / 2)
            sub.cathedral = true
          }
          const prevSubs = c.subBranches
          const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
          c.subBranches = [...subBranches, sub]
          if (checkPlacementValid(checkPts)) {
            subBranches.push(sub)
            placedSub = true
            break
          }
          c.subBranches = prevSubs
          c.centreX = prevCX; c.centreZ = prevCZ; c.clearRadius = prevR
        }
      }
      if (placedSub) break
    }
  }
  if (subBranches.length > 0) c.subBranches = subBranches

  // 4. Interconnecting loop / shortcut rings (`c.loops`) so drivers can traverse underground circuits.
  const loops: CavernLoop[] = []
  const tryAddLoop = (points: readonly { s: number; t: number }[], halfWidth: number, height: number): boolean => {
    const loop: CavernLoop = { points, halfWidth, height }
    const checkPts: { x: number; z: number }[] = []
    let ok = true
    const pillar = chamberPillarLocal(c)
    for (let i = 0; i + 1 < points.length && ok; i++) {
      const a = points[i], b = points[i + 1]
      const segLen = Math.hypot(b.s - a.s, b.t - a.t)
      if (segLen < 4) continue
      const steps = Math.max(2, Math.ceil(segLen / 4))
      const perpS = -(b.t - a.t) / segLen
      const perpT = (b.s - a.s) / segLen
      let prevFloor = floorAt(c, Math.max(-c.apron, Math.min(tunnelEndS(c), a.s)))
      for (let st = 0; st <= steps && ok; st++) {
        const frac = st / steps
        const ls = a.s + (b.s - a.s) * frac
        const lt = a.t + (b.t - a.t) * frac
        const fl = floorAt(c, Math.max(-c.apron, Math.min(tunnelEndS(c), ls)))
        if (st > 0 && Math.abs(fl - prevFloor) / (segLen / steps) > 0.30) { ok = false; break }
        prevFloor = fl
        if (pillar && Math.hypot(ls - pillar.s, lt - pillar.t) < PILLAR_CLEAR + halfWidth) { ok = false; break }
        for (const off of [-(halfWidth + 2.5), 0, halfWidth + 2.5]) {
          const ps = ls + perpS * off, pt = lt + perpT * off
          const cov = coverAt(s, c, ps, pt, w)
          if (cov < height + 4.6 || cov > 270 || Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32
            || s.heightAt(w.x, w.z) < minDryH || !clearOfWorldHazards(data, w.x, w.z, isVolcano, minRoadPolyline)) { ok = false; break }
          if (c.magmaPool && Math.hypot(w.x - c.magmaPool.x, w.z - c.magmaPool.z) < c.magmaPool.radius + halfWidth + 3.5) { ok = false; break }
          if (off === 0) checkPts.push({ x: w.x, z: w.z })
        }
      }
    }
    if (!ok) return false
    const prevLoops = c.loops
    const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
    c.loops = [...loops, loop]
    if (checkPlacementValid(checkPts)) {
      loops.push(loop)
      return true
    }
    c.loops = prevLoops
    c.centreX = prevCX; c.centreZ = prevCZ; c.clearRadius = prevR
    return false
  }

  // 4a. Same-side branch-to-branch outer circuit ring.
  for (let i = 0; i < primaryBranches.length && loops.length < 2; i++) {
    const a = primaryBranches[i]
    for (let j = i + 1; j < primaryBranches.length && loops.length < 2; j++) {
      const b = primaryBranches[j]
      if (Math.sign(a.dirT) !== Math.sign(b.dirT)) continue
      const aEndS = endSOf(a), aEndT = endTOf(a)
      const bEndS = endSOf(b), bEndT = endTOf(b)
      const dist = Math.hypot(bEndS - aEndS, bEndT - aEndT)
      if (dist < 18 || dist > 115) continue
      const side = Math.sign(a.dirT || 1)
      const midS = (aEndS + bEndS) * 0.5
      const midT = (aEndT + bEndT) * 0.5 + side * 6
      tryAddLoop(
        [
          { s: aEndS, t: aEndT },
          { s: aEndS + (midS - aEndS) * 0.5, t: aEndT + (midT - aEndT) * 0.5 + side * 2 },
          { s: midS, t: midT },
          { s: midS + (bEndS - midS) * 0.5, t: midT + (bEndT - midT) * 0.5 + side * 2 },
          { s: bEndS, t: bEndT },
        ],
        5.0,
        Math.max(6.4, Math.min(a.height, b.height)),
      )
    }
  }
  // 4b. Opposite-side branch horseshoe ring curving behind the main chamber (cathedral bypass circuit).
  if (loops.length === 0 && primaryBranches.length >= 2 && !isThrough && hasChamber(c) && !c.descent) {
    const a = primaryBranches[0]
    const b = primaryBranches.find(br => Math.sign(br.dirT) !== Math.sign(a.dirT))
    if (b) {
      const aEndS = endSOf(a), aEndT = endTOf(a)
      const bEndS = endSOf(b), bEndT = endTOf(b)
      const cs = chamberCentreS(c), ct = centreline(c, cs)
      const apexS = cs + c.chamberLong + 16
      tryAddLoop(
        [
          { s: aEndS, t: aEndT },
          { s: Math.max(aEndS + 10, cs + c.chamberLong * 0.65), t: aEndT * 0.72 + ct * 0.28 },
          { s: apexS, t: ct },
          { s: Math.max(bEndS + 10, cs + c.chamberLong * 0.65), t: bEndT * 0.72 + ct * 0.28 },
          { s: bEndS, t: bEndT },
        ],
        5.0,
        Math.max(6.4, Math.min(a.height, b.height)),
      )
    }
  }
  // 4c. Branch-to-bore or branch-to-chamber return loop so even single-branch caverns form a drivable circuit.
  for (let bi = 0; bi < primaryBranches.length && loops.length < 1; bi++) {
    const br = primaryBranches[bi]
    const fEndS = endSOf(br), fEndT = endTOf(br)
    const maxTargetS = isThrough ? (c.exitPortal ?? c.length) - 18 : c.length
    const targetCandidates = [
      Math.min(maxTargetS, Math.max(fEndS + 12, br.startS + 26)),
      hasChamber(c) && !isThrough ? chamberCentreS(c) : -1,
    ]
    for (const targetS of targetCandidates) {
      if (targetS < br.startS + 18 || targetS > maxTargetS) continue
      const targetT = centreline(c, targetS)
      if (Math.hypot(targetS - fEndS, targetT - fEndT) < 16) continue
      const side = Math.sign(br.dirT || 1)
      const bowS = (fEndS + targetS) * 0.5 + 4
      const bowT = (fEndT + targetT) * 0.5 + side * 7
      if (tryAddLoop(
        [
          { s: fEndS, t: fEndT },
          { s: bowS, t: bowT },
          { s: targetS, t: targetT },
        ],
        5.0,
        Math.max(6.4, br.height),
      )) break
    }
  }
  // A gallery near the far portal often has no room to continue forward.
  // Return uphill toward the first junction instead. Check the entire arc
  // against the same pillars, cover and road margins as the outward gallery.
  if (!survey && isThrough && loops.length === 0) {
    for (const br of primaryBranches) {
      const target = br.startS - 29
      if (target < c.portal + 14) continue
      const endS = endSOf(br), endT = endTOf(br)
      const t = centreline(c, target)
      if (tryAddLoop([
        { s: endS, t: endT },
        { s: target + (endS - target) * 0.4, t: endT },
        { s: target - 3, t: t + (endT - t) * 0.58 },
        { s: target, t },
      ], 5.1, 7.2)) break
    }
  }
  if (loops.length > 0) c.loops = loops

  // 4d. Vaulted cathedral junction chamber (`c.chambers`) on a long outer loop midpoint with an off-lane rock pillar.
  const extraChambers: CavernChamber[] = []
  for (let li = 0; li < loops.length && extraChambers.length < 1; li++) {
    const lp = loops[li]
    if (lp.points.length < 3) continue
    const midPt = lp.points[Math.floor(lp.points.length / 2)]
    let loopLen = 0
    for (let pi = 0; pi + 1 < lp.points.length; pi++) {
      loopLen += Math.hypot(lp.points[pi + 1].s - lp.points[pi].s, lp.points[pi + 1].t - lp.points[pi].t)
    }
    if (loopLen < 38) continue
    const ch: CavernChamber = {
      s: midPt.s,
      t: midPt.t,
      radiusLong: 13.5,
      radiusWide: 12.5,
      long: 13.5,
      wide: 12.5,
      height: 15.5,
    }
    let ok = true
    let minCov = Infinity
    const checkPts: { x: number; z: number }[] = []
    for (let k = 0; k < 9 && ok; k++) {
      const ls = ch.s + RING8_COS[k] * (ch.radiusLong + 3)
      const lt = ch.t + RING8_SIN[k] * (ch.radiusWide + 3)
      const cov = coverAt(s, c, ls, lt, w)
      if (cov < minCov) minCov = cov
      if (cov < ch.height + 5.2 || cov > 270 || Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32
        || s.heightAt(w.x, w.z) < minDryH || !clearOfWorldHazards(data, w.x, w.z, isVolcano, minRoadPolyline)) { ok = false; break }
      checkPts.push({ x: w.x, z: w.z })
    }
    if (!ok) continue
    if (minCov >= 24) ch.height = Math.min(20.5, Math.floor((minCov - 5.5) * 2) / 2)
    // The outer wall of a loop can cross another gallery's turnaround (#1485).
    // Keep the chamber but leave out the pillar if its flared foot reaches into the room.
    const side = Math.sign(ch.t - centreline(c, Math.max(0, Math.min(c.length, ch.s))) || 1)
    const pillar = { s: ch.s, t: ch.t + side * (ch.radiusWide * 0.62), radius: 2.2 }
    const blocksTurn = primaryBranches.some(b =>
      Math.hypot(endSOf(b) - pillar.s, endTOf(b) - pillar.t) < TURN_ROOM_RADIUS + PILLAR_FOOT)
    if (!blocksTurn) ch.pillar = pillar
    const prevCh = c.chambers
    const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
    c.chambers = [ch]
    if (checkPlacementValid(checkPts)) {
      extraChambers.push(ch)
    } else {
      c.chambers = prevCh
      c.centreX = prevCX; c.centreZ = prevCZ; c.clearRadius = prevR
    }
  }

  // 5. Natural skylight chimneys (`c.skylights`) over chambers with 11..38 m of dry rock cover.
  // Always keep main chamber centre `(c.length, c.bend)`, primary branch pocket centres, and
  // through-tunnel centrelines under solid vaulted rock roof.
  const skylightCandidates: { s: number; t: number; maxR: number }[] = []
  for (const ch of extraChambers) {
    skylightCandidates.push({ s: ch.s, t: ch.t, maxR: 5.8 })
  }
  for (const sb of subBranches) {
    skylightCandidates.push({ s: endSOf(sb), t: endTOf(sb), maxR: Math.min(5.8, sb.pocketRadius * 0.45) })
  }
  for (const lp of loops) {
    const midPt = lp.points[Math.floor(lp.points.length / 2)]
    skylightCandidates.push({ s: midPt.s, t: midPt.t, maxR: 4.8 })
  }
  if (hasChamber(c)) {
    const cs = chamberCentreS(c), ct = centreline(c, cs)
    const side = Math.sign(c.bend || 1)
    // Offset cleanly off both `(c.length, c.bend)` and the through-tunnel centreline so overhead centre checks stay solid.
    const offS = c.chamberLong * 0.44
    const offT = Math.min(c.chamberWide * 0.48, Math.max(8.5, c.tunnelHalf + 4.5))
    if (offT >= 8.0) {
      skylightCandidates.push({ s: cs + offS, t: ct + side * offT, maxR: 5.0 })
      skylightCandidates.push({ s: cs - offS, t: ct - side * offT, maxR: 4.8 })
    }
  }
  for (const br of primaryBranches) {
    const midU = br.length * 0.48
    skylightCandidates.push({ s: br.startS + br.dirS * midU, t: br.startT + br.dirT * midU, maxR: 4.5 })
  }

  const skylights: CavernSkylight[] = []
  const skyRng = rng(subSeed(c.seed, 8059))
  const mainCs = chamberCentreS(c), mainCt = centreline(c, mainCs)
  for (let ci = 0; ci < skylightCandidates.length && skylights.length < 2; ci++) {
    const cand = skylightCandidates[ci]
    if (cand.maxR < 4.2) continue
    // Keep away from open portals and already-placed skylights.
    if (Math.abs(cand.s - c.portal) < 16) continue
    if (isThrough && c.exitPortal !== undefined && Math.abs(cand.s - c.exitPortal) < 16) continue
    if (skylights.some(sk => Math.hypot(sk.s - cand.s, sk.t - cand.t) < 26)) continue
    // Keep off-axis from through-tunnel centreline so overhead ridge checks stay solid.
    if (isThrough && Math.abs(cand.t - centreline(c, Math.max(0, Math.min(c.length, cand.s)))) < 8.5) continue

    const radius = Math.min(cand.maxR, 4.4 + skyRng() * 1.8)
    // Always preserve solid rock roof directly over `(c.length, c.bend)`, `(mainCs, mainCt)`,
    // and every primary branch turnaround pocket centre.
    const centreKeepOut = radius * 1.45 + 6.0
    if (Math.hypot(cand.s - c.length, cand.t - c.bend) < centreKeepOut) continue
    if (hasChamber(c) && Math.hypot(cand.s - mainCs, cand.t - mainCt) < centreKeepOut) continue
    let hitsPrimaryPocket = false
    for (const br of primaryBranches) {
      if (Math.hypot(cand.s - endSOf(br), cand.t - endTOf(br)) < radius * 1.45 + 4.5) {
        hitsPrimaryPocket = true
        break
      }
    }
    if (hitsPrimaryPocket) continue

    const sc = Math.max(-c.apron, Math.min(tunnelEndS(c), cand.s))
    const floorY = floorAt(c, sc)
    toWorld(c, cand.s, cand.t, w)
    const worldX = w.x, worldZ = w.z
    const rimY = s.heightAt(worldX, worldZ)
    const cov = rimY - floorY
    if (cov < 11 || cov > 48) continue
    if (!dry && rimY < WAVE_MAX_AMPLITUDE + 5) continue

    let ok = true
    const ringR = radius * 1.45 + 3.5
    for (let k = 0; k < 9 && ok; k++) {
      const ls = cand.s + RING8_COS[k] * ringR
      const lt = cand.t + RING8_SIN[k] * ringR
      toWorld(c, ls, lt, w)
      const gh = s.heightAt(w.x, w.z)
      if ((!dry && gh < WAVE_MAX_AMPLITUDE + 4) || gh - floorY < 8 || gh - floorY > 54) { ok = false; break }
      if (Math.abs(w.x) > half - 36 || Math.abs(w.z) > half - 36) { ok = false; break }
      if (gridRoadDist(data, w.x, w.z) < 32 || !clearOfWorldHazards(data, w.x, w.z, isVolcano, 32)) { ok = false; break }
    }
    if (!ok) continue
    skylights.push({ s: cand.s, t: cand.t, worldX, worldZ, x: worldX, z: worldZ, radius, floorY, rimY })
  }
  if (skylights.length > 0) {
    c.skylights = skylights
    Object.assign(c, recomputeCavernBounds(c))
  }
}

// ---------------------------------------------------------------------------------------
/** Where a ridge ends close to the original portal, turn two crosscuts
 * into the thicker flank and join their vaults behind a central rib.
 * Check the roof over the whole extension, not just the two end points. */
export function flankCircuit(data: TerrainData, sampler: HeightSampler, site: CavernPlacement,
  existing: readonly CavernPlacement[]): CavernPlacement | null {
  const first = site.portal + 8, last = site.length
  if (site.through || last - first < 16) return null
  for (const side of [1, -1]) {
    for (const reach of [26, 22, 18]) {
      const forks = [first, last].map(startS => ({
        startS, startT: centreline(site, startS), dirS: 0, dirT: side,
        length: reach, halfWidth: 4.9, height: 6.4, pocketRadius: 8, pocketHeight: 10,
      }))
      const [a, b] = forks.map(v => ({ s: v.startS, t: v.startT + side * reach }))
      const mid = { s: (first + last) / 2, t: (a.t + b.t) / 2 + side * 3 }
      const c: CavernPlacement = { ...site, kind: 'cavern', branches: forks,
        loops: [{ points: [a, mid, b], halfWidth: 5.2, height: 7.2 }] }
      Object.assign(c, recomputeCavernBounds(c))
      if (!clearOfCaves(data, existing, c.centreX, c.centreZ, c.clearRadius, 36)) continue
      const points = [a, mid, b].map(p => toWorld(c, p.s, p.t, { x: 0, z: 0 }))
      if (!verifyCarveCellsSafe(data, c, BURROW_ROAD_CLEARANCE, points)) continue
      const w = { x: 0, z: 0 }
      let safe = true
      for (let s = first - 9; safe && s <= last + 9; s += 2) {
        for (let t = -9; t <= reach + 12; t += 2) {
          const across = centreline(c, s) + side * t
          const distance = planDistance(c, s, across)
          if (distance > 1 || distance >= planDistance(site, s, across)) continue
          const crown = Math.min(Math.hypot(s-a.s, across-a.t), Math.hypot(s-b.s, across-b.t)) < 9 ? 10 : 7.2
          if (coverAt(sampler, c, s, across, w) < crown + 3 ||
              !clearOfWorldHazards(data, w.x, w.z, false, BURROW_ROAD_CLEARANCE)) { safe = false; break }
        }
      }
      if (safe) return c
    }
  }
  return null
}

// Part 2: Alpine & Multi-Biome Hillside Burrows (`kind: 'burrow'`)
// ---------------------------------------------------------------------------------------

interface BurrowSpec {
  seedSalt: number
  length: number
  tunnelHalf: number
  tunnelHeight: number
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  apron: number
  bendMag: number
  minOverburden: number
}

// Burrow chambers are turnaround rooms: at the Leviathan's roof height their floor must hold a clear
// circle of 6.5 m radius (its three-point turn) inside the wall's relief, held by the lane test.
const HILLSIDE_BURROW_PRIMARY: BurrowSpec = {
  seedSalt: 70541,
  length: 36,
  tunnelHalf: 4.8,
  tunnelHeight: 5.6,
  chamberLong: 12.5,
  chamberWide: 12,
  chamberHeight: 9.0,
  apron: 10,
  bendMag: 8.5,
  minOverburden: 3.6,
}

const HILLSIDE_BURROW_COMPACT: BurrowSpec = {
  seedSalt: 70542,
  length: 26,
  tunnelHalf: 4.5,
  tunnelHeight: 5.2,
  chamberLong: 11.5,
  chamberWide: 11,
  chamberHeight: 8.4,
  apron: 9,
  bendMag: 6.0,
  minOverburden: 3.0,
}

const HILLSIDE_BURROW_MICRO: BurrowSpec = {
  seedSalt: 70545,
  length: 20,
  tunnelHalf: 4.5,
  tunnelHeight: 5.0,
  chamberLong: 11,
  chamberWide: 10.5,
  chamberHeight: 8.0,
  apron: 8,
  bendMag: 4.5,
  minOverburden: 2.4,
}

interface ThroughBurrowSpec {
  seedSalt: number
  minLen: number
  maxLen: number
  tunnelHalf: number
  tunnelHeight: number
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  apron: number
  bendMag: number
  minOverburden: number
  maxGrade: number
}

const THROUGH_BURROW_SPEC: ThroughBurrowSpec = {
  seedSalt: 70543,
  minLen: 38,
  maxLen: 72,
  tunnelHalf: 4.6,
  tunnelHeight: 5.4,
  chamberLong: 8.5,
  chamberWide: 8.5,
  chamberHeight: 7.4,
  apron: 9,
  bendMag: 6.5,
  minOverburden: 3.8,
  maxGrade: 0.13,
}

function clearOfOtherBurrows(
  burrows: readonly CavernPlacement[],
  x: number,
  z: number,
  size: number,
): boolean {
  for (let i = 0; i < burrows.length; i++) {
    const dx = wrapDelta(x, burrows[i].x, size)
    const dz = wrapDelta(z, burrows[i].z, size)
    if (dx * dx + dz * dz < MIN_BURROW_SEPARATION * MIN_BURROW_SEPARATION) return false
  }
  return true
}

function findSingleHillsideBurrow(
  data: TerrainData,
  s: HeightSampler,
  spec: BurrowSpec,
  saltOffset: number,
  existing: readonly CavernPlacement[],
  placedBurrows: readonly CavernPlacement[],
): CavernPlacement | null {
  const half = data.size / 2
  const seed = subSeed(data.seed, spec.seedSalt + saltOffset * 17)
  const pad = data.layout.spawns[0]
  const dry = data.settings.dry > 0
  const look = data.settings.look
  const minDryH = dry ? -45 : 3.5
  const minMouthH = dry ? -32 : 4.5
  const maxMouthH = Math.max(data.layout.summitHeight * 0.72, 120)
  const edge = spec.length + spec.chamberLong + CAVERN_REACH + 26
  if (edge >= half - 20) return null

  const STEP = look === 7 || look === 3 || look === 8 ? 20 : 24
  const bendSigns = ((seed >>> 2) & 1) ? [1, -1] : [-1, 1]
  const tunnelOff = spec.tunnelHalf + 2.5
  const chamberLongPad = spec.chamberLong + 2.8
  const chamberWidePad = spec.chamberWide + 2.8
  const midOff = (spec.length + spec.chamberLong - spec.apron) / 2
  const clearRadius = Math.ceil((spec.length + spec.chamberLong + spec.apron) / 2 + spec.bendMag + spec.chamberWide)
  const opening = deriveOpeningParams(seed, 'burrow', look)
  const volcanicGlow = look === 0 || look === 5 ? 0.22 : 0
  const w = { x: 0, z: 0 }

  const cand: CavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0,
    length: spec.length, bend: spec.bendMag,
    tunnelHalf: spec.tunnelHalf, tunnelHeight: spec.tunnelHeight,
    chamberLong: spec.chamberLong, chamberWide: spec.chamberWide, chamberHeight: spec.chamberHeight,
    apron: spec.apron, portal: 0, centreX: 0, centreZ: 0, clearRadius, seed,
    archetype: 'cavern', kind: 'burrow',
    ...opening,
    hasCrystals: true,
    crystalTheme: (seed >>> 5) & 3,
    ...(volcanicGlow > 0 ? { volcanicGlow } : {}),
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  let best: CavernPlacement | null = null
  let bestScore = Infinity
  // Seed-shifted scan origin breaks row bias across worlds and keeps secondary burrows distributed.
  const shiftX = ((seed >>> 6) % STEP)
  const shiftZ = ((seed >>> 12) % STEP)

  for (let z = -half + edge + shiftZ; z <= half - edge; z += STEP) {
    for (let x = -half + edge + shiftX; x <= half - edge; x += STEP) {
      const g = s.heightAt(x, z)
      if (g < minMouthH || g > maxMouthH) continue
      if (gridRoadDist(data, x, z) < BURROW_ROAD_CLEARANCE) continue
      if (!clearOfOtherBurrows(placedBurrows, x, z, data.size)) continue

      const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
      const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
      const slopeSq = gx * gx + gz * gz
      // Cozy rolling hills and lunar crater rims qualify down to ~14 deg slope while avoiding vertical cliffs.
      if (slopeSq < 0.06 || slopeSq > 3.6) continue
      const slope = Math.sqrt(slopeSq)
      const dirX = gx / slope, dirZ = gz / slope

      cand.x = x; cand.z = z; cand.y = g - 0.3; cand.dirX = dirX; cand.dirZ = dirZ

      // Drivable gentle entrance approach apron (<= 24 deg grade, dry, no mound in front).
      const ap8 = s.heightAt(x - dirX * 8, z - dirZ * 8)
      const ap16 = s.heightAt(x - dirX * 16, z - dirZ * 16)
      if (ap8 < minDryH || ap16 < minDryH) continue
      if (ap8 > g + 1.0 || ap16 > g + 2.0) continue
      if (Math.abs(cand.y - ap8) / 8 > MAX_BURROW_ENTRY_GRADE) continue
      if (Math.abs(cand.y - ap16) / 16 > MAX_BURROW_ENTRY_GRADE) continue
      const sideL = s.heightAt(x - dirZ * 8, z + dirX * 8)
      const sideR = s.heightAt(x + dirZ * 8, z - dirX * 8)
      if (Math.abs(sideL - g) > 6.5 || Math.abs(sideR - g) > 6.5) continue

      for (let bi = 0; bi < bendSigns.length; bi++) {
        const bend = bendSigns[bi] * spec.bendMag
        cand.bend = bend
        toWorld(cand, midOff, bend * 0.5, w)
        const candCX = w.x, candCZ = w.z
        if (!clearOfCaves(data, existing, candCX, candCZ, clearRadius, 36)) continue

        // Solid hill overburden across tunnel bore and back turnaround pocket.
        let ok = true
        let peakCover = 0
        for (let ls = 8; ls <= cand.length && ok; ls += 6) {
          const mid = centreline(cand, ls)
          const need = ls < 16 ? 2.6 : cand.tunnelHeight + spec.minOverburden
          const h0 = coverAt(s, cand, ls, mid - tunnelOff, w)
          if (h0 < need || h0 > 140) { ok = false; break }
          const h1 = coverAt(s, cand, ls, mid, w)
          if (h1 < need || h1 > 140) { ok = false; break }
          const h2 = coverAt(s, cand, ls, mid + tunnelOff, w)
          if (h2 < need || h2 > 140) { ok = false; break }
          if (h1 > peakCover) peakCover = h1
        }
        if (!ok) continue
        for (let k = 0; k < 9 && ok; k++) {
          const csS = cand.length + RING8_COS[k] * chamberLongPad
          const csT = cand.bend + RING8_SIN[k] * chamberWidePad
          const h = coverAt(s, cand, csS, csT, w)
          if (h < cand.chamberHeight + spec.minOverburden || h > 150) ok = false
        }
        if (!ok) continue

        // Both bends share the approach. Walk it only if the hill can hold the room.
        if (!approachDrivable(s, x, z, dirX, dirZ, cand.y)) break
        const checkPts: { x: number; z: number }[] = []
        for (let ls = -cand.apron; ls <= cand.length + cand.chamberLong + 4 && ok; ls += 10) {
          const sc = Math.max(-cand.apron, Math.min(cand.length, ls))
          const mid = centreline(cand, sc)
          const halfSpan = ls > cand.length - cand.chamberLong ? cand.chamberWide : cand.tunnelHalf
          for (const off of [-halfSpan, 0, halfSpan]) {
            toWorld(cand, ls, mid + off, w)
            if (s.heightAt(w.x, w.z) < minDryH || !clearOfWorldHazards(data, w.x, w.z, look === 7, BURROW_ROAD_CLEARANCE)) {
              ok = false
              break
            }
            checkPts.push({ x: w.x, z: w.z })
          }
        }
        if (!ok) continue

        let portal = -1
        for (let ls = 1; ls <= 18; ls += 0.5) {
          if (coverAt(s, cand, ls, centreline(cand, ls), w) >= cand.tunnelHeight + 1.2) { portal = ls; break }
        }
        if (portal < 0 || portal > 16) continue

        cand.portal = portal
        cand.centreX = candCX
        cand.centreZ = candCZ
        if (!verifyCarveCellsSafe(data, cand, BURROW_ROAD_CLEARANCE, checkPts)) continue

        const entryGrade = Math.max(Math.abs(cand.y - ap8) / 8, Math.abs(cand.y - ap16) / 16)
        // Prefer inviting rolling-hill slopes near exploration corridors with clean cover.
        let score = 120 * entryGrade + 45 * Math.abs(slope - 0.55) - Math.min(26, peakCover) * 0.7
        if (pad) {
          const dx = wrapDelta(pad.x, x, data.size), dz = wrapDelta(pad.z, z, data.size)
          // Slightly favor distinct distances on secondary burrows so players find burrows across the island.
          const targetDist = 260 + saltOffset * 180
          score += Math.abs(Math.hypot(dx, dz) - targetDist) * 0.35
        }
        if (score < bestScore) {
          bestScore = score
          best = {
            ...cand,
            ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
          }
        }
        break
      }
    }
  }

  return best
}

function findThroughHillBurrow(
  data: TerrainData,
  s: HeightSampler,
  spec: ThroughBurrowSpec,
  existing: readonly CavernPlacement[],
  placedBurrows: readonly CavernPlacement[],
): CavernPlacement | null {
  const half = data.size / 2
  const seed = subSeed(data.seed, spec.seedSalt)
  const pad = data.layout.spawns[0]
  const dry = data.settings.dry > 0
  const look = data.settings.look
  const minDryH = dry ? -45 : 3.5
  const minMouthH = dry ? -32 : 4.5
  const maxMouthH = Math.max(data.layout.summitHeight * 0.68, 120)
  const edge = spec.maxLen + spec.apron + CAVERN_REACH + 28
  if (edge >= half - 20) return null

  const STEP = 24
  const bendSigns = ((seed >>> 2) & 1) ? [1, -1] : [-1, 1]
  const tunnelOff = spec.tunnelHalf + 2.5
  const opening = deriveOpeningParams(seed, 'burrow', look)
  const volcanicGlow = look === 0 || look === 5 ? 0.20 : 0
  const w = { x: 0, z: 0 }

  const cand: CavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0,
    length: spec.minLen, bend: spec.bendMag,
    tunnelHalf: spec.tunnelHalf, tunnelHeight: spec.tunnelHeight,
    chamberLong: spec.chamberLong, chamberWide: spec.chamberWide, chamberHeight: spec.chamberHeight,
    apron: spec.apron, exitApron: spec.apron, portal: 0, exitPortal: 0,
    centreX: 0, centreZ: 0, clearRadius: 0, seed,
    archetype: 'cavern', kind: 'burrow', through: true, exitY: 0, chamberS: 0,
    ...opening,
    hasCrystals: true,
    crystalTheme: (seed >>> 5) & 3,
    ...(volcanicGlow > 0 ? { volcanicGlow } : {}),
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  let best: CavernPlacement | null = null
  let bestScore = Infinity

  for (let z = -half + edge; z <= half - edge; z += STEP) {
    for (let x = -half + edge; x <= half - edge; x += STEP) {
      const gA = s.heightAt(x, z)
      if (gA < minMouthH || gA > maxMouthH) continue
      if (gridRoadDist(data, x, z) < BURROW_ROAD_CLEARANCE) continue
      if (!clearOfOtherBurrows(placedBurrows, x, z, data.size)) continue

      const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
      const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
      const slopeSq = gx * gx + gz * gz
      if (slopeSq < 0.06 || slopeSq > 4.0) continue
      const slope = Math.sqrt(slopeSq)
      const dirX = gx / slope, dirZ = gz / slope

      const ap8 = s.heightAt(x - dirX * 8, z - dirZ * 8)
      const ap16 = s.heightAt(x - dirX * 16, z - dirZ * 16)
      if (ap8 < minDryH || ap16 < minDryH || ap8 > gA + 1.0 || ap16 > gA + 2.0) continue
      if (Math.abs(gA - 0.3 - ap8) / 8 > MAX_BURROW_ENTRY_GRADE) continue
      if (Math.abs(gA - 0.3 - ap16) / 16 > MAX_BURROW_ENTRY_GRADE) continue
      const sideL = s.heightAt(x - dirZ * 8, z + dirX * 8)
      const sideR = s.heightAt(x + dirZ * 8, z - dirX * 8)
      if (Math.abs(sideL - gA) > 7.5 || Math.abs(sideR - gA) > 7.5) continue

      let entryChecked = false
      cand.x = x; cand.z = z; cand.y = gA - 0.3; cand.dirX = dirX; cand.dirZ = dirZ

      for (let L = spec.minLen; L <= spec.maxLen; L += 10) {
        const exX = x + dirX * L, exZ = z + dirZ * L
        if (Math.abs(exX) > half - 32 || Math.abs(exZ) > half - 32) break
        const gB = s.heightAt(exX, exZ)
        if (gB < minMouthH || gB > maxMouthH) continue
        const dH = Math.abs(gB - gA)
        if (dH > 10 || dH / L > spec.maxGrade) continue
        const beforeExit = s.heightAt(x + dirX * (L - 10), z + dirZ * (L - 10))
        if (beforeExit < gB + 2.0) continue
        const out8 = s.heightAt(x + dirX * (L + 8), z + dirZ * (L + 8))
        const out16 = s.heightAt(x + dirX * (L + 16), z + dirZ * (L + 16))
        if (out8 < minDryH || out16 < minDryH || out8 > gB + 1.0 || out16 > gB + 2.0) continue
        // Nor may the ground fall away outside the exit: the carve only lowers, so the floor would end
        // in a sill above it (#705 phase 4, a Badlands 3 burrow's exit stood 0.9 m proud).
        if (out8 < gB - 1.0 || out16 < gB - 2.0) continue
        if (Math.abs(gB - 0.3 - out8) / 8 > MAX_BURROW_ENTRY_GRADE) continue
        if (Math.abs(gB - 0.3 - out16) / 16 > MAX_BURROW_ENTRY_GRADE) continue

        if (!entryChecked) {
          if (!approachDrivable(s, x, z, dirX, dirZ, cand.y)) break
          entryChecked = true
        }
        cand.length = L
        // The exit mouth faces back along -dir: its approach lies beyond it.
        if (!approachDrivable(s, exX, exZ, -dirX, -dirZ, gB - 0.3)) continue
        cand.exitY = gB - 0.3
        cand.chamberS = L * 0.5

        for (let bi = 0; bi < bendSigns.length; bi++) {
          const bend = bendSigns[bi] * spec.bendMag
          cand.bend = bend
          const clearRadius = Math.ceil((L + spec.apron * 2) * 0.5 + Math.abs(bend) + spec.chamberWide)
          toWorld(cand, L * 0.5, bend * 0.5, w)
          const candCX = w.x, candCZ = w.z
          if (!clearOfCaves(data, existing, candCX, candCZ, clearRadius, 36)) continue

          let ok = true
          let peakCover = 0
          for (let ls = 10; ls <= L - 10 && ok; ls += 8) {
            const mid = centreline(cand, ls)
            const inMid = Math.abs(ls - L * 0.5) <= spec.chamberLong + 3
            const need = inMid ? spec.chamberHeight + spec.minOverburden : spec.tunnelHeight + 2.4
            const lat = inMid ? spec.chamberWide + 2.5 : tunnelOff
            for (const off of [-lat, 0, lat]) {
              const h = coverAt(s, cand, ls, mid + off, w)
              if (h < need || h > 130) { ok = false; break }
              if (off === 0 && h > peakCover) peakCover = h
            }
          }
          if (!ok) continue

          const checkPts: { x: number; z: number }[] = []
          for (let ls = -spec.apron; ls <= L + spec.apron && ok; ls += 10) {
            const sc = Math.max(-spec.apron, Math.min(L, ls))
            const mid = centreline(cand, sc)
            const inMid = Math.abs(ls - L * 0.5) <= spec.chamberLong + 2
            const halfSpan = inMid ? spec.chamberWide : spec.tunnelHalf
            for (const off of [-halfSpan, 0, halfSpan]) {
              toWorld(cand, ls, mid + off, w)
              if (s.heightAt(w.x, w.z) < minDryH || !clearOfWorldHazards(data, w.x, w.z, look === 7, BURROW_ROAD_CLEARANCE)) {
                ok = false
                break
              }
              checkPts.push({ x: w.x, z: w.z })
            }
          }
          if (!ok) continue

          let entryPortal = -1
          for (let ls = 1; ls <= L * 0.35; ls += 0.5) {
            if (coverAt(s, cand, ls, centreline(cand, ls), w) >= spec.tunnelHeight + 1.2) { entryPortal = ls; break }
          }
          let exitPortal = -1
          for (let ls = L - 1; ls >= L * 0.65; ls -= 0.5) {
            if (coverAt(s, cand, ls, centreline(cand, ls), w) >= spec.tunnelHeight + 1.2) { exitPortal = ls; break }
          }
          if (entryPortal < 0 || exitPortal < 0 || exitPortal - entryPortal < 18) continue

          cand.portal = entryPortal
          cand.exitPortal = exitPortal
          cand.centreX = candCX
          cand.centreZ = candCZ
          cand.clearRadius = clearRadius
          if (!verifyCarveCellsSafe(data, cand, BURROW_ROAD_CLEARANCE, checkPts)) continue

          let score = 45 * Math.abs(slope - 0.6) + 140 * (dH / L) - Math.min(24, peakCover) * 0.8
          if (pad) {
            const dx = wrapDelta(pad.x, candCX, data.size), dz = wrapDelta(pad.z, candCZ, data.size)
            score += Math.hypot(dx, dz) * 0.45
          }
          if (score < bestScore) {
            bestScore = score
            best = {
              ...cand,
              ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
            }
          }
          break
        }
      }
    }
  }

  return best
}

/**
 * Place cozy, drivable hillside burrows and short winding hill-cut burrow tunnels (`kind: 'burrow'`)
 * across Alpine hills (2 to 3 per world) and all other 8 active worlds + legacy Obsidian (1 to 2 per world),
 * cleanly clear of roads, caldera walls, spawns, rivers, spring caves, structures, and existing caverns (#705 Phase 4).
 */
export function findHillsideBurrows(
  data: TerrainData,
  existing: readonly CavernPlacement[],
): CavernPlacement[] {
  const s = new HeightSampler(data)
  const placed: CavernPlacement[] = []
  const all: CavernPlacement[] = [...existing]
  const targetCount = data.settings.look === 2 ? 3 : 2

  // 1. Try one short winding through-hill burrow tunnel first (especially fun across Alpine hills & ridge spurs).
  const throughBurrow = findThroughHillBurrow(data, s, THROUGH_BURROW_SPEC, all, placed)
  if (throughBurrow) {
    placed.push(throughBurrow)
    all.push(throughBurrow)
  }

  // 2. Fill remaining slots with cozy single-mouth hillside burrows (falling back to compact/micro specs on gentle/lunar hills).
  for (let slot = placed.length; slot < targetCount; slot++) {
    const b = findSingleHillsideBurrow(data, s, HILLSIDE_BURROW_PRIMARY, slot, all, placed)
      ?? findSingleHillsideBurrow(data, s, HILLSIDE_BURROW_COMPACT, slot, all, placed)
      ?? (placed.length === 0 ? findSingleHillsideBurrow(data, s, HILLSIDE_BURROW_MICRO, slot, all, placed) : null)
    if (!b) break
    placed.push(b)
    all.push(b)
  }

  return placed
}
