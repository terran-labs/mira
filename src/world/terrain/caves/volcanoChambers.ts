/**
 * Deep volcano interior chambers and catenary lava tubes (#705 Phase 3).
 *
 * Carves 1 to 2 dramatic, drivable subterranean chambers and fluted lava tubes directly into the
 * solid lower/mid flanks of each world's central volcano or peak cone while strictly protecting
 * the caldera lava lake wall (`r > lake.radius + 28 m`) and every spiral/rim/plain road
 * (`>= 26 m` cavity clearance and `roadDist > 22` across every carved heightfield cell).
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports; deterministic across hosts/workers.
 */
import type { SliceStep } from '../../../core/sliced'
import { type TerrainData, rimRadius } from '../generate'
import { subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { HeightSampler } from '../sampler'
import { reachableMouthFloor } from './mouthApproach'
import { KIND_ALPINE, KIND_VOLCANIC, LOOK_ALPINE } from '../settings'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { wrapDelta } from '../../../../shared/wrap'
import { shapedGround } from '../../architecture/baseFootprint'
import {
  CAVERN_REACH, type CavernKind, type CavernPlacement,
  besideTurnRoom, centreline, deriveOpeningParams, floorAt, outsidePlanReach, planDistance, planReachBoxes, planReachWindow, toLocal, toWorld,
} from './cavernShape'

/** Minimum clearance from the caldera lava lake rim to any carved cavity or heightfield cell (m). */
export const VOLCANO_CALDERA_WALL_CLEARANCE = 28
/** Minimum clearance from any road centreline to the volcano chamber cavity outline (m). */
export const VOLCANO_ROAD_CLEARANCE = 26
/** Minimum grid `roadDist` preserved on every heightfield cell touched by `carveCavern` (m). */
const MIN_CARVED_ROAD_DIST = 23
/** Maximum drivable approach grade entering a volcano flank mouth (`tan(24 deg) ~= 0.4452`). */
export const MAX_VOLCANO_ENTRY_GRADE = 0.44

const EMPTY_F32 = new Float32Array(0)
const CHAMBER_RING_COS = new Float64Array(9)
const CHAMBER_RING_SIN = new Float64Array(9)
for (let k = 0; k < 8; k++) {
  const a = (k * Math.PI) / 4
  CHAMBER_RING_COS[k] = Math.cos(a) * 0.9
  CHAMBER_RING_SIN[k] = Math.sin(a) * 0.9
}
CHAMBER_RING_COS[8] = 0
CHAMBER_RING_SIN[8] = 0

interface VolcanoChamberSpec {
  kind: Extract<CavernKind, 'volcano-chamber' | 'lava-tube'>
  seedSalt: number
  length: number
  tunnelHalf: number
  tunnelHeight: number
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  apron: number
  bendMag: number
  withMagmaPool: boolean
}

const VOLCANO_CHAMBER_DEEP: VolcanoChamberSpec = {
  kind: 'volcano-chamber',
  seedSalt: 70531,
  length: 76,
  tunnelHalf: 6.4,
  tunnelHeight: 9.2,
  chamberLong: 27,
  chamberWide: 22,
  chamberHeight: 20.5,
  apron: 12,
  bendMag: 13,
  withMagmaPool: true,
}

const VOLCANO_CHAMBER_PRIMARY: VolcanoChamberSpec = {
  kind: 'volcano-chamber',
  seedSalt: 70531,
  length: 54,
  tunnelHalf: 6.2,
  tunnelHeight: 8.4,
  chamberLong: 22,
  chamberWide: 18,
  chamberHeight: 16.0,
  apron: 12,
  bendMag: 10,
  withMagmaPool: true,
}

const VOLCANO_CHAMBER_COMPACT: VolcanoChamberSpec = {
  kind: 'volcano-chamber',
  seedSalt: 70532,
  length: 42,
  tunnelHalf: 5.6,
  tunnelHeight: 7.6,
  chamberLong: 17,
  chamberWide: 14.5,
  chamberHeight: 13.0,
  apron: 12,
  bendMag: 8,
  withMagmaPool: true,
}

const VOLCANO_CHAMBER_ISLAND: VolcanoChamberSpec = {
  kind: 'volcano-chamber',
  seedSalt: 70535,
  length: 34,
  tunnelHalf: 5.2,
  tunnelHeight: 7.2,
  chamberLong: 13,
  chamberWide: 11.5,
  chamberHeight: 9.8,
  apron: 10,
  bendMag: 6,
  withMagmaPool: false,
}

const LAVA_TUBE_DEEP: VolcanoChamberSpec = {
  kind: 'lava-tube',
  seedSalt: 70533,
  length: 88,
  tunnelHalf: 5.8,
  tunnelHeight: 8.4,
  chamberLong: 20,
  chamberWide: 17,
  chamberHeight: 15.0,
  apron: 12,
  bendMag: 16,
  withMagmaPool: false,
}

const LAVA_TUBE_PRIMARY: VolcanoChamberSpec = {
  kind: 'lava-tube',
  seedSalt: 70533,
  length: 62,
  tunnelHalf: 5.5,
  tunnelHeight: 7.6,
  chamberLong: 15,
  chamberWide: 13,
  chamberHeight: 11.5,
  apron: 12,
  bendMag: 13,
  withMagmaPool: false,
}

const LAVA_TUBE_COMPACT: VolcanoChamberSpec = {
  kind: 'lava-tube',
  seedSalt: 70534,
  length: 46,
  tunnelHalf: 5.2,
  tunnelHeight: 7.2,
  chamberLong: 13,
  chamberWide: 11.5,
  chamberHeight: 10.2,
  apron: 10,
  bendMag: 9,
  withMagmaPool: false,
}

function cover(s: HeightSampler, c: CavernPlacement, ls: number, lt: number, w: { x: number; z: number }): number {
  toWorld(c, ls, lt, w)
  return s.heightAt(w.x, w.z) - floorAt(c, ls)
}

function gridRoadDist(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, half = data.size / 2
  const ix = Math.min(n - 1, Math.max(0, Math.round((x + half) / data.cell)))
  const iz = Math.min(n - 1, Math.max(0, Math.round((z + half) / data.cell)))
  return data.roadDist[iz * n + ix]
}

function clearOfExisting(
  existing: readonly CavernPlacement[],
  cx: number,
  cz: number,
  clearRadius: number,
  size: number,
): boolean {
  for (let i = 0; i < existing.length; i++) {
    const ex = existing[i]
    const minD = ex.clearRadius + clearRadius + 44
    const dx = wrapDelta(cx, ex.centreX, size)
    const dz = wrapDelta(cz, ex.centreZ, size)
    if (dx * dx + dz * dz < minD * minD) return false
  }
  return true
}

function clearOfVolcanoHazards(
  data: TerrainData,
  x: number,
  z: number,
  lakeX: number,
  lakeZ: number,
  minLakeDistSq: number,
): boolean {
  const size = data.size
  const far = (ox: number, oz: number, r: number) => {
    const dx = wrapDelta(x, ox, size), dz = wrapDelta(z, oz, size)
    return dx * dx + dz * dz >= r * r
  }
  const ldx = wrapDelta(x, lakeX, size), ldz = wrapDelta(z, lakeZ, size)
  if (ldx * ldx + ldz * ldz <= minLakeDistSq) return false
  if (gridRoadDist(data, x, z) < VOLCANO_ROAD_CLEARANCE) return false
  for (const p of data.lava.pools) if (!far(p.x, p.z, p.radius + 32)) return false
  for (const r of data.lava.rivers) {
    const pad = r.cascade ? 48 : 34
    const b = r.bounds
    if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
      const minR = r.cascade ? r.width * 0.5 + 42 : r.width * 0.5 + 28
      if (distanceToPolylineCapped(r.points, false, x, z, minR) < minR) return false
    }
    if (r.source && !far(r.source.x, r.source.z, r.source.radius + 32)) return false
    if (r.pool && !far(r.pool.x, r.pool.z, r.pool.radius + 32)) return false
  }
  for (const pad of data.layout.spawns) if (!far(pad.x, pad.z, 110)) return false
  if (data.monument && !far(data.monument.x, data.monument.z, data.monument.radius + 54)) return false
  for (const a of data.architectures ?? []) if (!far(a.x, a.z, a.radius * a.scale + 54)) return false
  for (const a of data.arches ?? []) if (!far(a.x, a.z, a.halfSpan + 54)) return false
  for (const sb of data.spaceBases ?? []) if (shapedGround(sb).some(d => !far(d.x, d.z, d.r + 50))) return false
  for (const cave of data.caves ?? []) if (!far(cave.x, cave.z, cave.clearRadius + 28)) return false
  return true
}

/**
 * Exact grid-cell audit matching `carveCavern`'s bounding box: verifies every single heightfield
 * cell within `planDistance < CAVERN_REACH` stays strictly outside `lakeR + 28 m` and strictly
 * clear of all road beds (`roadDist >= MIN_CARVED_ROAD_DIST`), and verifies every cavity outline
 * point maintains `>= VOLCANO_ROAD_CLEARANCE` from every road polyline.
 */
function verifyCarveSafety(
  data: TerrainData,
  c: CavernPlacement,
  lakeX: number,
  lakeZ: number,
  lakeClearR: number,
): boolean {
  const n = data.resolution, cell = data.cell, half = data.size / 2, size = data.size
  const reach = c.clearRadius + CAVERN_REACH + 3 * cell
  const ix0 = Math.max(0, Math.floor((c.centreX - reach + half) / cell))
  const ix1 = Math.min(n - 1, Math.ceil((c.centreX + reach + half) / cell))
  const iz0 = Math.max(0, Math.floor((c.centreZ - reach + half) / cell))
  const iz1 = Math.min(n - 1, Math.ceil((c.centreZ + reach + half) / cell))
  // Keep carved patch strictly inside the canonical tile so it never clips a toroidal border.
  if (ix0 <= 1 || ix1 >= n - 2 || iz0 <= 1 || iz1 >= n - 2) return false

  const minLakeSq = lakeClearR * lakeClearR
  const local = { s: 0, t: 0 }
  // Nearly every cell of this square is far from the cavity; the boxes answer those (#840).
  const near = planReachBoxes(c, CAVERN_REACH)
  const [jx0, jz0, jx1, jz1] = planReachWindow(c, near, cell, half, ix0, iz0, ix1, iz1)
  for (let iz = jz0; iz <= jz1; iz++) {
    const wz = -half + iz * cell
    const row = iz * n
    for (let ix = jx0; ix <= jx1; ix++) {
      const wx = -half + ix * cell
      toLocal(c, wx, wz, local)
      if (outsidePlanReach(near, local.s, local.t)) continue
      if (planDistance(c, local.s, local.t) >= CAVERN_REACH) continue
      if (data.roadDist[row + ix] < MIN_CARVED_ROAD_DIST) return false
      const ldx = wrapDelta(wx, lakeX, size), ldz = wrapDelta(wz, lakeZ, size)
      if (ldx * ldx + ldz * ldz <= minLakeSq) return false
    }
  }

  // Exact polyline clearance against all roads (especially spiral volcano road) across cavity span.
  const w = { x: 0, z: 0 }
  for (let ls = -c.apron; ls <= c.length + c.chamberLong; ls += 8) {
    const sc = Math.max(-c.apron, Math.min(c.length, ls))
    const mid = centreline(c, sc)
    const halfSpan = ls > c.length - c.chamberLong ? Math.max(c.tunnelHalf, c.chamberWide) : c.tunnelHalf
    for (const off of [-halfSpan, 0, halfSpan]) {
      toWorld(c, ls, mid + off, w)
      for (let ri = 0; ri < data.roads.length; ri++) {
        const road = data.roads[ri]
        if (distanceToPolylineCapped(road.points, road.closed, w.x, w.z, VOLCANO_ROAD_CLEARANCE) < VOLCANO_ROAD_CLEARANCE) return false
      }
    }
  }
  return true
}

function* findSingleVolcanoChamber(
  data: TerrainData,
  s: HeightSampler,
  spec: VolcanoChamberSpec,
  existing: readonly CavernPlacement[],
  avoidAngles: readonly number[],
): Generator<SliceStep, CavernPlacement | null> {
  const v = data.layout.volcano
  const lake = data.lava.lake
  const lakeX = lake ? lake.x : v.x
  const lakeZ = lake ? lake.z : v.z
  const lakeR = Math.max(lake ? lake.radius : 0, v.calderaRadius)
  const minLakeClearR = lakeR + VOLCANO_CALDERA_WALL_CLEARANCE + 0.5
  const minLakeDistSq = minLakeClearR * minLakeClearR
  // Keep entrance mouth outside the caldera wall/summit rim and inside the solid volcano/massif flank.
  const minMouthR = Math.max(
    data.layout.massif ? lakeR + VOLCANO_CALDERA_WALL_CLEARANCE + 36 : rimRadius(v) + 52,
    lakeR + VOLCANO_CALDERA_WALL_CLEARANCE + 42,
  )
  const half = data.size / 2
  const tilePad = spec.length + spec.chamberLong + CAVERN_REACH + 24
  const seed = subSeed(data.seed, spec.seedSalt)
  const dry = data.settings.dry > 0
  const minDryH = dry ? -12 : 4.0
  const minMouthH = dry ? 2.0 : 6.0
  const maxMouthH = Math.max(data.layout.summitHeight * 0.72, v.height * 0.42 + 14)
  const pad = data.layout.spawns[0]
  const w = { x: 0, z: 0 }

  const bendSigns = ((seed >>> 2) & 1) ? [1, -1] : [-1, 1]
  // Probe pure radial inward, +/-24 deg and +/-49 deg oblique flank chords, plus local uphill gradient
  // (oblique chords let compact 220 m island volcanoes bore under thick shoulders well outside the caldera wall).
  const chordAngles = [0, 0.42, -0.42, 0.85, -0.85]
  const tunnelOff = spec.tunnelHalf + 3
  const chamberLongPad = spec.chamberLong + 3.5
  const chamberWidePad = spec.chamberWide + 3.5
  const midOff = (spec.length + spec.chamberLong - spec.apron) / 2
  const clearRadius = (spec.length + spec.chamberLong + spec.apron) / 2 + spec.bendMag + Math.max(spec.chamberWide, spec.tunnelHalf * 1.25)

  const opening = deriveOpeningParams(seed, spec.kind, data.settings.look)
  const isHotVolcano = !dry && isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:volcano-chambers-hot')
  // A cold world's chamber has no heat to show and no glow (#724, #1296 P1: Moon/Mars shape 0 are cold).
  const volcanicGlow = isHotVolcano ? (spec.kind === 'volcano-chamber' ? 1.0 : 0.85) : 0

  const cand: CavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0,
    length: spec.length, bend: spec.bendMag,
    tunnelHalf: spec.tunnelHalf, tunnelHeight: spec.tunnelHeight,
    chamberLong: spec.chamberLong, chamberWide: spec.chamberWide, chamberHeight: spec.chamberHeight,
    apron: spec.apron, portal: 0, centreX: 0, centreZ: 0, clearRadius, seed,
    archetype: 'cavern', kind: spec.kind,
    ...opening,
    hasCrystals: true,
    crystalTheme: (seed >>> 5) & 3,
    volcanicGlow,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  let best: CavernPlacement | null = null
  let bestScore = Infinity
  const ANGLE_STEPS = 36
  const baseAngle = ((seed >>> 8) & 1023) / 1024 * (Math.PI * 2 / ANGLE_STEPS)

  for (let ai = 0; ai < ANGLE_STEPS; ai++) {
    const theta = baseAngle + (ai / ANGLE_STEPS) * Math.PI * 2
    let tooCloseAngle = false
    for (let k = 0; k < avoidAngles.length; k++) {
      const da = Math.abs(Math.atan2(Math.sin(theta - avoidAngles[k]), Math.cos(theta - avoidAngles[k])))
      if (da < 1.25) { tooCloseAngle = true; break }
    }
    if (tooCloseAngle) continue

    const ux = Math.cos(theta), uz = Math.sin(theta)
    let gentle = ux * v.gentleX + uz * v.gentleZ
    gentle = gentle > 0 ? gentle * gentle : 0
    const coneR = v.radius * (1 + v.gentleStretch * gentle)
    const rStart = Math.max(minMouthR, coneR * 0.36)
    const rEnd = data.layout.massif ? coneR * 1.02 : coneR * 0.92
    if (rStart >= rEnd) continue

    yield
    for (let r = rStart; r <= rEnd; r += 14) {
      const ex = v.x + ux * r
      const ez = v.z + uz * r
      if (Math.abs(ex) > half - tilePad || Math.abs(ez) > half - tilePad) continue

      const g = s.heightAt(ex, ez)
      if (g < minMouthH || g > maxMouthH) continue
      if (gridRoadDist(data, ex, ez) < VOLCANO_ROAD_CLEARANCE) continue

      // Local hillside slope check: steep enough to cut a clean flank face, never a vertical wall.
      const gx = (s.heightAt(ex + 6, ez) - s.heightAt(ex - 6, ez)) / 12
      const gz = (s.heightAt(ex, ez + 6) - s.heightAt(ex, ez - 6)) / 12
      const slopeSq = gx * gx + gz * gz
      if (slopeSq < 0.08 || slopeSq > 4.4) continue
      const slope = Math.sqrt(slopeSq)

      const dirs: [number, number, number][] = []
      for (let ci = 0; ci < chordAngles.length; ci++) {
        const skew = chordAngles[ci]
        const cs = Math.cos(skew), sn = Math.sin(skew)
        dirs.push([-ux * cs + uz * sn, -ux * sn - uz * cs, Math.abs(skew)])
      }
      // Also test the exact local uphill flank normal (critical for breached caldera, twin-peak, and rift-mesa massifs).
      const uGx = gx / slope, uGz = gz / slope
      if (uGx * (-ux) + uGz * (-uz) > -0.15) dirs.push([uGx, uGz, 0.15])

      for (let ci = 0; ci < dirs.length; ci++) {
        const [dirX, dirZ, dirPenalty] = dirs[ci]
        // Confirm inward direction actually climbs into the volcano flank.
        if (dirX * gx + dirZ * gz < 0.14) continue

        // A mouth every vehicle can drive up to from the open ground in front (#720).
        const floor = reachableMouthFloor(s, ex, ez, dirX, dirZ, g - 0.35)
        if (floor === null) continue
        cand.x = ex; cand.z = ez; cand.y = floor; cand.dirX = dirX; cand.dirZ = dirZ

        // Drivable entrance approach apron: open, dry, and <= 24 deg grade for every vehicle.
        const ap8 = s.heightAt(ex - dirX * 8, ez - dirZ * 8)
        const ap16 = s.heightAt(ex - dirX * 16, ez - dirZ * 16)
        const ap24 = s.heightAt(ex - dirX * 24, ez - dirZ * 24)
        if (ap8 < minDryH || ap16 < minDryH || ap24 < minDryH) continue
        if (ap8 > g + 1.2 || ap16 > g + 2.0) continue
        if (Math.abs(cand.y - ap8) / 8 > MAX_VOLCANO_ENTRY_GRADE) continue
        if (Math.abs(cand.y - ap16) / 16 > MAX_VOLCANO_ENTRY_GRADE) continue
        const sideL = s.heightAt(ex - dirZ * 10, ez + dirX * 10)
        const sideR = s.heightAt(ex + dirZ * 10, ez - dirX * 10)
        if (Math.abs(sideL - g) > 8.0 || Math.abs(sideR - g) > 8.0) continue

        for (let bi = 0; bi < bendSigns.length; bi++) {
          const bend = bendSigns[bi] * spec.bendMag
          cand.bend = bend
          toWorld(cand, midOff, bend * 0.5, w)
          const candCX = w.x, candCZ = w.z
          if (Math.abs(candCX) > half - clearRadius - CAVERN_REACH - 8) continue
          if (Math.abs(candCZ) > half - clearRadius - CAVERN_REACH - 8) continue
          if (!clearOfExisting(existing, candCX, candCZ, clearRadius, data.size)) continue

          // Verify solid rock overburden along the full lava-tube bore and vaulted back chamber.
          let ok = true
          let peakCover = 0
          for (let ls = 10; ls <= cand.length && ok; ls += 8) {
            const mid = centreline(cand, ls)
            const need = ls < 20 ? 3.5 : cand.tunnelHeight + 4.0
            const h0 = cover(s, cand, ls, mid - tunnelOff, w)
            if (h0 < need || h0 > 260) { ok = false; break }
            const h1 = cover(s, cand, ls, mid, w)
            if (h1 < need || h1 > 260) { ok = false; break }
            const h2 = cover(s, cand, ls, mid + tunnelOff, w)
            if (h2 < need || h2 > 260) { ok = false; break }
            if (h1 > peakCover) peakCover = h1
          }
          if (!ok) continue
          for (let k = 0; k < 9 && ok; k++) {
            const csS = cand.length + CHAMBER_RING_COS[k] * chamberLongPad
            const csT = cand.bend + CHAMBER_RING_SIN[k] * chamberWidePad
            const h = cover(s, cand, csS, csT, w)
            if (h < cand.chamberHeight + 5.0 || h > 280) ok = false
          }
          if (!ok) continue

          // Fast clearance sweep along cavity span before running the exact grid-cell safety audit.
          for (let ls = -cand.apron; ls <= cand.length + cand.chamberLong + 6 && ok; ls += 10) {
            const sc = Math.max(-cand.apron, Math.min(cand.length, ls))
            const mid = centreline(cand, sc)
            const halfSpan = ls > cand.length - cand.chamberLong ? cand.chamberWide : cand.tunnelHalf
            for (const off of [-halfSpan, 0, halfSpan]) {
              toWorld(cand, ls, mid + off, w)
              if (s.heightAt(w.x, w.z) < minDryH || !clearOfVolcanoHazards(data, w.x, w.z, lakeX, lakeZ, minLakeDistSq)) {
                ok = false
                break
              }
            }
          }
          if (!ok) continue

          // Locate exact portal where flank rock clears the entrance crown.
          let portal = -1
          for (let ls = 1; ls <= 24; ls += 0.5) {
            if (cover(s, cand, ls, centreline(cand, ls), w) >= cand.tunnelHeight + 1.5) { portal = ls; break }
          }
          if (portal < 0 || portal > 22) continue

          cand.portal = portal
          cand.centreX = candCX
          cand.centreZ = candCZ
          // Favor dramatic lower/mid flanks with gentle approaches, deep overburden, and good visibility from spawn.
          const entryGrade = Math.max(Math.abs(cand.y - ap8) / 8, Math.abs(cand.y - ap16) / 16)
          let score = 140 * entryGrade + 35 * Math.abs(slope - 0.65) - Math.min(48, peakCover) * 0.9 + dirPenalty * 35
          if (pad) {
            const dx = wrapDelta(pad.x, ex, data.size), dz = wrapDelta(pad.z, ez, data.size)
            const dist = Math.hypot(dx, dz)
            score += dist * 0.25
          }
          // The costly grid audit only for a site that would win: the same site is chosen either way.
          if (score >= bestScore) continue
          yield
          if (!verifyCarveSafety(data, cand, lakeX, lakeZ, minLakeClearR)) continue
          if (score < bestScore) {
            bestScore = score
            const copy: CavernPlacement = {
              ...cand,
              ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
            }
            // Attach a recessed shallow magma pool inside the spacious back chamber on active volcanic
            // worlds, offset opposite the standing basalt pillar so a wide solid drivable apron remains.
            if (spec.withMagmaPool && isHotVolcano && copy.chamberWide >= 14) {
              // The pool stands outside the chamber's turnaround room, on the flank or toward the back,
              // its sloped dish inside the wall; as large as the chamber allows, or none (#705).
              const sideSign = Math.sign(copy.bend || 1)
              for (let mpRadius = Math.min(4.8, copy.chamberWide * 0.25); mpRadius >= 2.5; mpRadius -= 0.25) {
                const at = besideTurnRoom(copy, mpRadius, 2.6, sideSign, 0.6)
                if (!at) continue
                const mpWorld = { x: 0, z: 0 }
                toWorld(copy, at.s, at.t, mpWorld)
                copy.magmaPool = { x: mpWorld.x, z: mpWorld.z, radius: mpRadius, surface: floorAt(copy, at.s) - 0.16 }
                break
              }
            }
            best = copy
          }
          break
        }
      }
    }
  }

  return best
}

/**
 * Place 1 to 2 deep volcano interior chambers and catenary lava tubes on the solid flanks of the
 * central volcano/peak cone, cleanly clear of the caldera lava lake wall, spiral road, and all
 * existing caverns and landmarks (#705 Phase 3).
 */
export function* findVolcanoChambers(
  data: TerrainData,
  existing: readonly CavernPlacement[],
): Generator<SliceStep, CavernPlacement[]> {
  const v = data.layout.volcano
  // Skip flat/small central cones that cannot house a deep vaulted flank chamber safely.
  if (v.height < 140 || v.radius < 180) return []

  const s = new HeightSampler(data)
  const placed: CavernPlacement[] = []
  const all: CavernPlacement[] = [...existing]
  const usedAngles: number[] = []

  const preSierra = data.settings.kind === KIND_ALPINE
    && data.settings.look === LOOK_ALPINE
    && (data.settings.alpineAscent ?? 0) === 1
    && (data.settings.alpineRelief ?? 0) < 4
  const primary = (!preSierra ? (yield* findSingleVolcanoChamber(data, s, VOLCANO_CHAMBER_DEEP, all, usedAngles)) : null)
    ?? (yield* findSingleVolcanoChamber(data, s, VOLCANO_CHAMBER_PRIMARY, all, usedAngles))
    ?? (yield* findSingleVolcanoChamber(data, s, VOLCANO_CHAMBER_COMPACT, all, usedAngles))
    ?? (yield* findSingleVolcanoChamber(data, s, VOLCANO_CHAMBER_ISLAND, all, usedAngles))
  if (primary) {
    placed.push(primary)
    all.push(primary)
    usedAngles.push(Math.atan2(primary.z - v.z, primary.x - v.x))
  }

  const secondary = (!preSierra ? (yield* findSingleVolcanoChamber(data, s, LAVA_TUBE_DEEP, all, usedAngles)) : null)
    ?? (yield* findSingleVolcanoChamber(data, s, LAVA_TUBE_PRIMARY, all, usedAngles))
    ?? (yield* findSingleVolcanoChamber(data, s, LAVA_TUBE_COMPACT, all, usedAngles))
  if (secondary) {
    placed.push(secondary)
    all.push(secondary)
  }

  return placed
}
