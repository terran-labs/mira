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
import { rng, subSeed } from '../noise'
import { distanceToPolyline } from '../raster'
import { HeightSampler } from '../sampler'
import { KIND_ALPINE } from '../settings'
import { WAVE_MAX_AMPLITUDE } from '../../../../shared/water/waves'
import { wrapDelta } from '../../../../shared/wrap'
import {
  CAVERN_REACH, type CavernBranch, type CavernPlacement,
  branchPlanDistance, centreline, chamberPillarLocal, deriveOpeningParams, floorAt, hasChamber, isVolcanoChamber,
  planDistance, toLocal, toWorld, tunnelEndS,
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

function clearOfExistingCaverns(
  existing: readonly CavernPlacement[],
  cx: number,
  cz: number,
  clearRadius: number,
  size: number,
  pad = 36,
): boolean {
  for (let i = 0; i < existing.length; i++) {
    const ex = existing[i]
    const minD = ex.clearRadius + clearRadius + pad
    const dx = wrapDelta(cx, ex.centreX, size)
    const dz = wrapDelta(cz, ex.centreZ, size)
    if (dx * dx + dz * dz < minD * minD) return false
  }
  return true
}

function clearOfWorldHazards(
  data: TerrainData,
  x: number,
  z: number,
  allowVolcanoFlank: boolean,
  minRoadClear: number,
): boolean {
  const size = data.size
  const far = (ox: number, oz: number, r: number) => {
    const dx = wrapDelta(x, ox, size), dz = wrapDelta(z, oz, size)
    return dx * dx + dz * dz >= r * r
  }
  if (gridRoadDist(data, x, z) < minRoadClear) return false
  const v = data.layout.volcano
  const lake = data.lava.lake
  const lakeX = lake ? lake.x : v.x
  const lakeZ = lake ? lake.z : v.z
  const lakeR = Math.max(lake ? lake.radius : 0, v.calderaRadius)
  if (!far(lakeX, lakeZ, lakeR + VOLCANO_CALDERA_WALL_CLEARANCE + 2)) return false
  if (!allowVolcanoFlank && !far(v.x, v.z, rimRadius(v) * 1.9 + 50)) return false
  for (const p of data.lava.pools) if (!far(p.x, p.z, p.radius + 30)) return false
  for (const r of data.lava.rivers) {
    const pad = r.cascade ? 48 : 34
    const b = r.bounds
    if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
      const minR = r.cascade ? r.width * 0.5 + 42 : r.width * 0.5 + 28
      if (distanceToPolyline(r.points, false, x, z) < minR) return false
    }
    if (r.source && !far(r.source.x, r.source.z, r.source.radius + 30)) return false
    if (r.pool && !far(r.pool.x, r.pool.z, r.pool.radius + 30)) return false
  }
  for (const sp of data.layout.spawns) if (!far(sp.x, sp.z, 105)) return false
  if (data.monument && !far(data.monument.x, data.monument.z, data.monument.radius + 54)) return false
  for (const a of data.architectures ?? []) if (!far(a.x, a.z, a.radius * a.scale + 54)) return false
  for (const a of data.arches ?? []) if (!far(a.x, a.z, a.halfSpan + 54)) return false
  for (const sb of data.spaceBases ?? []) if (!far(sb.x, sb.z, Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + 50)) return false
  for (const cave of data.caves ?? []) if (!far(cave.x, cave.z, cave.clearRadius + 30)) return false
  return true
}

/** Recompute tight `(centreX, centreZ, clearRadius)` enclosing parent tunnel, chamber, and all branches. */
function recomputeCavernBounds(c: CavernPlacement): { centreX: number; centreZ: number; clearRadius: number } {
  const endS = tunnelEndS(c)
  let minS = -c.apron - c.tunnelHalf * 1.25
  let maxS = Math.max(endS + c.tunnelHalf * 1.25, hasChamber(c) ? (c.chamberS ?? c.length) + c.chamberLong : endS)
  const reachT = Math.max(hasChamber(c) ? c.chamberWide : 0, c.tunnelHalf * 1.25)
  const tailT = centreline(c, endS)
  let minT = Math.min(0, c.bend, tailT) - reachT
  let maxT = Math.max(0, c.bend, tailT) + reachT
  for (const b of c.branches ?? []) {
    const eS = b.startS + b.dirS * b.length
    const eT = b.startT + b.dirT * b.length
    minS = Math.min(minS, b.startS - b.halfWidth, eS - b.pocketRadius)
    maxS = Math.max(maxS, b.startS + b.halfWidth, eS + b.pocketRadius)
    minT = Math.min(minT, b.startT - b.halfWidth, eT - b.pocketRadius)
    maxT = Math.max(maxT, b.startT + b.halfWidth, eT + b.pocketRadius)
  }
  const midS = (minS + maxS) * 0.5
  const midT = (minT + maxT) * 0.5
  const w = { x: 0, z: 0 }
  toWorld(c, midS, midT, w)
  const clearRadius = Math.ceil(Math.hypot((maxS - minS) * 0.5, (maxT - minT) * 0.5)) + 2
  return { centreX: w.x, centreZ: w.z, clearRadius }
}

/** Exact grid-cell audit matching `carveCavern`'s footprint for roads, caldera lake wall, and tile interior. */
function verifyCarveCellsSafe(
  data: TerrainData,
  c: CavernPlacement,
  minRoadPolyline: number,
  checkPoints: readonly { x: number; z: number }[],
  original?: CavernPlacement,
): boolean {
  const n = data.resolution, cell = data.cell, half = data.size / 2, size = data.size
  const reach = c.clearRadius + CAVERN_REACH + 3 * cell
  const ix0 = Math.max(0, Math.floor((c.centreX - reach + half) / cell))
  const ix1 = Math.min(n - 1, Math.ceil((c.centreX + reach + half) / cell))
  const iz0 = Math.max(0, Math.floor((c.centreZ - reach + half) / cell))
  const iz1 = Math.min(n - 1, Math.ceil((c.centreZ + reach + half) / cell))
  if (ix0 <= 1 || ix1 >= n - 2 || iz0 <= 1 || iz1 >= n - 2) return false

  const v = data.layout.volcano
  const lake = data.lava.lake
  const lakeX = lake ? lake.x : v.x
  const lakeZ = lake ? lake.z : v.z
  const lakeClear = Math.max(lake ? lake.radius : 0, v.calderaRadius) + VOLCANO_CALDERA_WALL_CLEARANCE + 0.5
  const minLakeSq = lakeClear * lakeClear
  const local = { s: 0, t: 0 }

  for (let iz = iz0; iz <= iz1; iz++) {
    const wz = -half + iz * cell
    const row = iz * n
    for (let ix = ix0; ix <= ix1; ix++) {
      const wx = -half + ix * cell
      toLocal(c, wx, wz, local)
      const distance = planDistance(c, local.s, local.t)
      if (distance >= CAVERN_REACH) continue
      if (original) {
        const changed = distance < planDistance(original, local.s, local.t)
          || floorAt(c, local.s) < floorAt(original, local.s)
        if (changed && !clearOfWorldHazards(data, wx, wz, false, minRoadPolyline)) return false
      }
      if (insetCarveTooNearRoad(data, row + ix)) return false
      const ldx = wrapDelta(wx, lakeX, size), ldz = wrapDelta(wz, lakeZ, size)
      if (ldx * ldx + ldz * ldz <= minLakeSq) return false
    }
  }

  for (let i = 0; i < checkPoints.length; i++) {
    const pt = checkPoints[i]
    for (let ri = 0; ri < data.roads.length; ri++) {
      const road = data.roads[ri]
      if (distanceToPolyline(road.points, road.closed, pt.x, pt.z) < minRoadPolyline) return false
    }
  }
  return true
}

// ---------------------------------------------------------------------------------------
// Part 1: Welded Branching Subterranean Chambers (`CavernBranch[]`)
// ---------------------------------------------------------------------------------------

/**
 * Attempt to attach 1 to 2 drivable branching side galleries and turnaround pockets (`CavernBranch`)
 * onto a hillside cavern (`cavern`) or volcano chamber (`volcano-chamber`) BEFORE `carveCavern()`
 * runs. Mutates `c.branches`, `c.centreX`, `c.centreZ`, and `c.clearRadius` only for branches that
 * pass every rock-overburden, road, caldera, liquid, and landmark safety check (#705 Phase 4).
 */
export function attachCavernBranches(
  data: TerrainData,
  s: HeightSampler,
  c: CavernPlacement,
  existing: readonly CavernPlacement[],
): void {
  if (c.kind !== 'cavern' && c.kind !== 'volcano-chamber') return
  const isVolcano = isVolcanoChamber(c)
  const dry = data.settings.dry > 0
  const minDryH = dry ? -40 : 4.0
  const minRoadPolyline = isVolcano ? VOLCANO_ROAD_CLEARANCE : BURROW_ROAD_CLEARANCE
  const half = data.size / 2
  const pillarSide = -Math.sign(c.bend || 1)

  // Two candidate fork origins on opposite flanks of the main gallery, staying cleanly forward of
  // both the chamber rock pillar and any rear-chamber magmaPool so neither fork is ever obstructed.
  const forkSpecs = [
    {
      startS: c.length * 0.52,
      side: pillarSide,
      dirS: 0.36,
      lengths: [21, 15],
      halfWidth: BRANCH_HALF_WIDTH + (isVolcano ? 0.3 : 0),
      height: isVolcano ? 6.8 : 6.2,
      pocketRadius: BRANCH_POCKET_RADIUS + (isVolcano ? 0.5 : 0),
      pocketHeight: isVolcano ? 11.2 : 9.6,
    },
    {
      startS: c.length * 0.78,
      side: -pillarSide,
      dirS: 0.30,
      lengths: [20, 14],
      halfWidth: BRANCH_HALF_WIDTH + (isVolcano ? 0.2 : 0),
      height: isVolcano ? 6.4 : 6.0,
      pocketRadius: BRANCH_POCKET_RADIUS + (isVolcano ? 0.3 : 0),
      pocketHeight: isVolcano ? 10.4 : 9.2,
    },
  ]

  const accepted: CavernBranch[] = []
  const w = { x: 0, z: 0 }

  for (let fi = 0; fi < forkSpecs.length; fi++) {
    const spec = forkSpecs[fi]
    const sc = Math.max(0, Math.min(c.length, spec.startS))
    const startT = centreline(c, sc)
    const dirT = spec.side * Math.sqrt(1 - spec.dirS * spec.dirS)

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
        pocketRadius: spec.pocketRadius,
        pocketHeight: spec.pocketHeight,
      }

      // 1. Verify solid rock overburden along gallery and full back turnaround pocket (no unintended breakthrough).
      let ok = true
      const checkPts: { x: number; z: number }[] = []
      const galleryPad = branch.halfWidth + 2.5
      for (let u = 4; u <= branch.length && ok; u += 5) {
        for (const vOff of [-galleryPad, 0, galleryPad]) {
          const ls = branch.startS + u * branch.dirS - vOff * branch.dirT
          const lt = branch.startT + u * branch.dirT + vOff * branch.dirS
          const h = coverAt(s, c, ls, lt, w)
          if (h < branch.height + 4.2 || h > 260) { ok = false; break }
          if (Math.abs(w.x) > half - 32 || Math.abs(w.z) > half - 32) { ok = false; break }
          if (s.heightAt(w.x, w.z) < minDryH) { ok = false; break }
          if (vOff === 0) checkPts.push({ x: w.x, z: w.z })
        }
      }
      if (!ok) continue

      const endS = branch.startS + branch.length * branch.dirS
      const endT = branch.startT + branch.length * branch.dirT
      const pPad = branch.pocketRadius + 3.0
      for (let k = 0; k < 9 && ok; k++) {
        const ls = endS + RING8_COS[k] * pPad
        const lt = endT + RING8_SIN[k] * pPad
        const h = coverAt(s, c, ls, lt, w)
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
        toWorld(c, endSOf(branch), endTOf(branch), w)
        if (Math.hypot(w.x - mp.x, w.z - mp.z) < dish + branch.pocketRadius + 1) ok = false
        if (!ok) continue
      }
      // And clear of the chamber's pillar, foot and all.
      const pillar = chamberPillarLocal(c)
      if (pillar) {
        for (let u = 0; u <= branch.length && ok; u += 2) {
          const ds = branch.startS + u * branch.dirS - pillar.s, dt = branch.startT + u * branch.dirT - pillar.t
          if (Math.hypot(ds, dt) < PILLAR_CLEAR + branch.halfWidth) ok = false
        }
        if (Math.hypot(endSOf(branch) - pillar.s, endTOf(branch) - pillar.t) < PILLAR_CLEAR + branch.pocketRadius) ok = false
        if (!ok) continue
      }

      // 2. Test-attach branch, recompute parent bounding circle, and verify exact carve-cell + landmark safety.
      const prevBranches = c.branches
      const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
      c.branches = [...accepted, branch]
      const bounds = recomputeCavernBounds(c)
      c.centreX = bounds.centreX
      c.centreZ = bounds.centreZ
      c.clearRadius = bounds.clearRadius

      let safe = clearOfExistingCaverns(existing, c.centreX, c.centreZ, c.clearRadius, data.size, 36)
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
      if (safe) safe = verifyCarveCellsSafe(data, c, minRoadPolyline, checkPts)

      if (safe) {
        accepted.push(branch)
        break
      }
      c.branches = prevBranches
      c.centreX = prevCX
      c.centreZ = prevCZ
      c.clearRadius = prevR
    }
  }

  if (accepted.length > 0) c.branches = accepted
}

/**
 * Add a winding rear descent and a deep turnaround pocket (or rare tall cathedral grotto when
 * deep mountain cover permits) to an already valid hillside cavern (#748). Keeps its original
 * chamber and accepted side gallery. A cave already using both branch slots keeps that layout.
 */
export function extendCavernDescent(
  data: TerrainData,
  sampler: HeightSampler,
  original: CavernPlacement,
  existing: readonly CavernPlacement[],
): CavernPlacement {
  // Preserve bit-identical terrain heightfields on saved pre-Sierra Alpine worlds (relief < 4).
  if (data.settings.kind === KIND_ALPINE && (data.settings.alpineRelief ?? 0) < 4) return original
  if (original.kind !== 'cavern' || original.through || original.descent
    || (original.branches?.length ?? 0) > 2) return original

  const random = rng(subSeed(original.seed, 748))
  const firstSide = random() < 0.5 ? -1 : 1
  const originalEnd = original.length
  const branches = original.branches ?? []
  const oldPocketEnds = branches.map(b => endSOf(b) + b.pocketRadius)
  const startS = Math.max(originalEnd + original.chamberLong, ...oldPocketEnds) + 3
  const longRun = 47 + 12 * random()
  const bend = 6 + 3 * random()
  // Stay safely above sea level (y = 0) plus storm wave crest clearance so the deep chamber stays dry.
  const minimumFloor = WAVE_MAX_AMPLITUDE + 2.5
  const world = { x: 0, z: 0 }

  for (const run of [longRun, longRun - 12, longRun - 24]) {
    for (const side of [firstSide, -firstSide]) {
      // smoothstep peaks at 1.5 times its average grade (0.22 * 1.5 = 0.33 < MAX_BURROW_ENTRY_GRADE).
      // Reserve a level run through the final fork and its turnaround pocket.
      const levelS = startS + run
      const c: CavernPlacement = {
        ...original,
        chamberS: originalEnd,
        length: levelS + 8,
        descent: { startS, levelS, drop: run * 0.22, bend: side * bend },
      }
      if (floorAt(c, c.length) < minimumFloor) continue

      const pocket: CavernBranch = {
        startS: levelS,
        startT: centreline(c, levelS),
        dirS: Math.sqrt(1 - 0.28 ** 2),
        dirT: side * 0.28,
        length: 18,
        halfWidth: Math.min(original.tunnelHalf, 5.6),
        height: 6.5,
        pocketRadius: 17.5,
        pocketHeight: 12,
      }
      c.branches = [...branches, pocket]
      Object.assign(c, recomputeCavernBounds(c))
      if (!clearOfExistingCaverns(existing, c.centreX, c.centreZ, c.clearRadius, data.size)) continue

      // Audit the new void densely in its own frame. Use the full pocket crown
      // within its outline and extra cover for smoothing, relief and mesher skin sinks.
      const reachT = Math.abs(bend) + original.tunnelHalf + pocket.length + pocket.pocketRadius + 4
      let covered = true
      let minPocketCover = Infinity
      for (let ls = originalEnd; ls <= endSOf(pocket) + pocket.pocketRadius + 4 && covered; ls += 2) {
        for (let lt = original.bend - reachT; lt <= original.bend + reachT; lt += 2) {
          const distance = planDistance(c, ls, lt)
          if (distance > 3 || distance >= planDistance(original, ls, lt)) continue
          toWorld(c, ls, lt, world)
          const inPocket = branchPlanDistance(pocket, ls, lt) <= 3
          const headroom = inPocket ? pocket.pocketHeight : c.tunnelHeight
          const cover = sampler.heightAt(world.x, world.z) - floorAt(c, ls)
          if (inPocket && cover < minPocketCover) minPocketCover = cover
          if (cover < headroom + 6 || cover > 260
            || !clearOfWorldHazards(data, world.x, world.z, false, BURROW_ROAD_CLEARANCE)) {
            covered = false
            break
          }
        }
      }
      if (covered && verifyCarveCellsSafe(data, c, BURROW_ROAD_CLEARANCE, [], original)) {
        // Rare cathedral grotto (#748): when deep mountain rock holds >= 28 m of cover over the
        // entire pocket footprint and the cave's seed rolls cathedral (~40%), lift the deep
        // chamber into a soaring 19..22 m crystal vault.
        const cathedralRoll = rng(subSeed(original.seed, 7489))()
        if (minPocketCover >= 28 && cathedralRoll < 0.45) {
          const cathedralHeight = Math.min(22, Math.floor((minPocketCover - 6) * 2) / 2)
          pocket.pocketHeight = cathedralHeight
          c.descent!.cathedral = true
        }
        return c
      }
    }
  }
  return original
}

// ---------------------------------------------------------------------------------------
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

      if (!approachDrivable(s, x, z, dirX, dirZ, g - 0.3)) continue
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
        if (!clearOfExistingCaverns(existing, candCX, candCZ, clearRadius, data.size, 36)) continue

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

      if (!approachDrivable(s, x, z, dirX, dirZ, gA - 0.3)) continue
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
          if (!clearOfExistingCaverns(existing, candCX, candCZ, clearRadius, data.size, 36)) continue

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
