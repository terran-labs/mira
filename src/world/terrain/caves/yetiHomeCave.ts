/**
 * Grand Glacial Yeti home cave & natural rock convection chimney (#1272).
 *
 * Ranks the meadows at dry cave openings on Glacial (`look === LOOK_GLACIAL`), enlarges
 * its entrance and front vaulted village hall into a spacious ice-and-stone cavern sanctuary,
 * carves a natural jagged rock convection chimney straight up through the cavern ceiling and
 * exterior ridge directly above the interior central hearth, and gently grades a natural snowy
 * welcome terrace right outside the grand cave mouth for the outdoor camp.
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports; deterministic across hosts/workers.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { SEA_LEVEL, type TerrainData } from '../generate'
import { evaluateMeadowVista, scoreCampVista, yetiStructureClearance } from '../../creatures/glacialFauna/yetiVista'
import { LOOK_GLACIAL } from '../glacialFields'
import { smoothstep } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { HeightSampler } from '../sampler'
import {
  type CavernChamber, type CavernPlacement, type CavernSkylight, type YetiCaveSanctuary,
  centreline, floorAt, isSpringOutlet, toWorld, tunnelEndS,
} from './cavernShape'
import { recomputeCavernBounds } from './hillsideBurrows'
import { isSeaCavern } from './seaCaveLayout'

/** Minimum mouth half-width (m) and height (m) for the upgraded Glacial Yeti home cavern. */
export const YETI_HOME_MIN_TUNNEL_HALF = 8.6
export const YETI_HOME_MIN_TUNNEL_HEIGHT = 11.4
/** Minimum vaulted village hall radii and height (m). */
export const YETI_HALL_MIN_RADIUS = 16.5
export const YETI_HALL_MIN_HEIGHT = 12.0
/** Natural rock convection chimney throat radius (m) above the interior hearth. */
export const YETI_CHIMNEY_RADIUS = 5.1
/** Distance kept between the Yeti home cavern mouth and the arrival pad (m). */
const MIN_PAD_DIST = 155

const RING8_COS = new Float64Array(8)
const RING8_SIN = new Float64Array(8)
for (let k = 0; k < 8; k++) {
  const a = (k * Math.PI) / 4
  RING8_COS[k] = Math.cos(a)
  RING8_SIN[k] = Math.sin(a)
}

/** Opening cross-section area (m^2) used to rank the largest cave opening on the planet. */
export function cavernOpeningArea(c: CavernPlacement): number {
  return Math.max(0, 2 * c.tunnelHalf * c.tunnelHeight)
}

/** True when a cavern is a dry land cave eligible to host the Glacial Yeti civilization. */
export function isDryGlacialHomeCandidate(c: CavernPlacement): boolean {
  return !isSpringOutlet(c) && !isSeaCavern(c) && !c.magmaPool && !c.shelter && c.y > SEA_LEVEL + 3
}

/** Find the cavern upgraded as the Glacial Yeti home sanctuary, if any. */
export function findYetiHomeCavern(data: Pick<TerrainData, 'caverns'>): CavernPlacement | undefined {
  return data.caverns?.find(c => Boolean(c.yetiSanctuary))
}

/** Coarse drivable reachability flood from spawn[0] across land and frozen sea (matching habitat.ts). */
function computeReachableGrid(data: TerrainData, sampler: HeightSampler) {
  const step = 8, half = data.size / 2
  const n = Math.max(8, Math.floor(data.size / step))
  const cellStep = data.size / n
  const height = new Float32Array(n * n)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const h = sampler.heightAt(-half + (i + 0.5) * cellStep, -half + (j + 0.5) * cellStep)
      height[j * n + i] = h > SEA_LEVEL ? h : SEA_LEVEL
    }
  }
  const open = new Uint8Array(n * n)
  const start = data.layout.spawns[0] ?? { x: 0, z: 0 }
  const at = (x: number, z: number) => {
    const i = Math.min(n - 1, Math.max(0, Math.floor((wrapCoord(x, data.size) + half) / cellStep)))
    const j = Math.min(n - 1, Math.max(0, Math.floor((wrapCoord(z, data.size) + half) / cellStep)))
    return j * n + i
  }
  const queue = new Int32Array(n * n)
  let head = 0, tail = 0
  queue[tail++] = at(start.x, start.z)
  open[queue[0]] = 1
  const most = 0.5 * cellStep
  while (head < tail) {
    const k = queue[head++], i = k % n, j = (k - i) / n
    for (let d = 0; d < 4; d++) {
      const ni = (i + (d === 0 ? 1 : d === 1 ? n - 1 : 0)) % n
      const nj = (j + (d === 2 ? 1 : d === 3 ? n - 1 : 0)) % n
      const m = nj * n + ni
      if (open[m] || Math.abs(height[m] - height[k]) > most) continue
      open[m] = 1
      queue[tail++] = m
    }
  }
  return (x: number, z: number) => open[at(x, z)] === 1
}

function gridRoadDist(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, half = data.size / 2
  const ix = Math.min(n - 1, Math.max(0, Math.round((wrapCoord(x, data.size) + half) / data.cell)))
  const iz = Math.min(n - 1, Math.max(0, Math.round((wrapCoord(z, data.size) + half) / data.cell)))
  return data.roadDist[iz * n + ix]
}

function clearOfWaterAndBuilt(data: TerrainData, x: number, z: number, radius: number, minRoad = 22): boolean {
  const size = data.size
  const far = (ox: number, oz: number, r: number) => {
    const dx = wrapDelta(x, ox, size), dz = wrapDelta(z, oz, size)
    return dx * dx + dz * dz >= r * r
  }
  if (gridRoadDist(data, x, z) < minRoad + radius * 0.5) return false
  for (const sp of data.layout.spawns) if (!far(sp.x, sp.z, 65 + radius)) return false
  if (data.lava.lake && !far(data.lava.lake.x, data.lava.lake.z, data.lava.lake.radius + radius + 10)) return false
  for (const p of data.lava.pools) if (!far(p.x, p.z, p.radius + radius + 8)) return false
  for (const r of data.lava.rivers) {
    if (r.source && !far(r.source.x, r.source.z, r.source.radius + radius + 8)) return false
    if (r.pool && !far(r.pool.x, r.pool.z, r.pool.radius + radius + 8)) return false
    const pad = radius + r.width * 0.5 + 8
    const b = r.bounds
    if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
      if (distanceToPolylineCapped(r.points, false, x, z, pad) < pad) return false
    }
  }
  for (const a of data.architectures ?? []) if (!far(a.x, a.z, a.radius * a.scale + radius + 12)) return false
  if (data.monument && !far(data.monument.x, data.monument.z, data.monument.radius + radius + 12)) return false
  for (const a of data.arches ?? []) if (!far(a.x, a.z, a.halfSpan + radius + 12)) return false
  for (const sb of data.spaceBases ?? []) if (!far(sb.x, sb.z, Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + radius + 14)) return false
  for (const l of data.inlandLakes ?? []) if (!far(l.x, l.z, l.radius + radius + 10)) return false
  return true
}

/** Test the same meadow and visitor lane before and after the ordinary cave pass. */
export function bestWelcomeMeadow(data: TerrainData, sampler: HeightSampler, c: CavernPlacement) {
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  let winner: { x: number; y: number; z: number; outX: number; outZ: number; score: number } | undefined
  for (const distance of [56, 50, 60, 44, 40]) {
    const x = c.x - distance * c.dirX, z = c.z - distance * c.dirZ
    const y = land(x, z)
    if (y < SEA_LEVEL + 2 || !clearOfWaterAndBuilt(data, x, z, 16, 17)) continue
    const meadow = evaluateMeadowVista(data, land, x, z)
    const gap = yetiStructureClearance(data, x, z)
    for (const angle of [0, .25, -.25, .5, -.5, .75, -.75, 1, -1, 1.3, -1.3, 1.55, -1.55, 1.8, -1.8, 2, -2]) {
      const co = Math.cos(angle), si = Math.sin(angle)
      const outX = -c.dirX * co + c.dirZ * si, outZ = -c.dirZ * co - c.dirX * si
      let delta = 0
      for (let d = 8; d <= 60; d += 4) {
        const px = x + d * outX, pz = z + d * outZ, h = land(px, pz)
        if (Math.max(Math.abs(px), Math.abs(pz)) > data.size / 2 - 32 ||
            h < SEA_LEVEL - 1 || !clearOfWaterAndBuilt(data, px, pz, 9, 13)) { delta = Infinity; break }
        delta = Math.max(delta, Math.abs(h - y))
      }
      if (!Number.isFinite(delta) || delta > 18) continue
      const view = scoreCampVista(data, land, { x, y, z }, { x: outX, z: outZ })
      // A cave without a perfect vista still gets the safest available yard.
      if (Math.abs(angle) > 1 && (!meadow.spaceBase || view < 4)) continue
      const framing = Number.isFinite(view) ? view : -100 + Math.min(gap.archEdge, gap.monumentEdge) * .1
      const score = (meadow.spaceBase ? 8 : 0) + meadow.score + framing - Math.abs(angle) * 3 - delta * .35 - Math.max(0, meadow.nearRise45 - 10)
      if (!winner || score > winner.score) winner = { x, y: Math.max(y, SEA_LEVEL + 4), z, outX, outZ, score }
    }
  }
  return winner
}

/** A meadow is useful only if the same mountainside can cover a vault. */
export function planVillageHall(data: TerrainData, cleanSampler: HeightSampler, c: CavernPlacement) {
  const half = data.size / 2
  const w = { x: 0, z: 0 }
  const minS = Math.max(24, Math.ceil(c.portal) + 14)
  const maxS = Math.min(Math.floor(c.length - 9), 64)
  const preferredSide: 1 | -1 = (c.bend || 1) >= 0 ? -1 : 1

  let bestHall: {
    hallS: number
    hallT: number
    hallLong: number
    hallWide: number
    hallHeight: number
    hearthS: number
    hearthT: number
    hearthX: number
    hearthY: number
    hearthZ: number
    chimneyRadius: number
    chimneyRimY: number
    chimneyRimMaxY: number
    side: 1 | -1
    score: number
  } | null = null

  for (let s = minS; s <= maxS; s += 2) {
    const baseT = centreline(c, s)
    const fl = floorAt(c, s)
    for (const side of [preferredSide, -preferredSide as 1 | -1]) {
      // Offset hearth gently to one side of the straight through-drive lane so the widest vehicle
      // drives cleanly straight through the grand hall while the campfire sits at the heart of the village.
      const hearthOffset = c.through ? 7.6 : 6.0
      const hearthS = s
      const hearthT = baseT + side * hearthOffset
      const hallS = s
      const hallT = baseT + side * (hearthOffset * 0.52)

      toWorld(c, hearthS, hearthT, w)
      const hearthX = w.x, hearthZ = w.z
      if (Math.abs(hearthX) > half - 48 || Math.abs(hearthZ) > half - 48) continue
      const rimY = cleanSampler.heightAt(hearthX, hearthZ)
      const hearthCov = rimY - fl
      // Chimney needs solid rock above the vaulted ceiling (~16..56 m) so looking up frames real sky/aurora.
      if (hearthCov < 16.5 || hearthCov > 68) continue
      if (!clearOfWaterAndBuilt(data, hearthX, hearthZ, 26)) continue

      // Try spacious grand hall sizes (44x48 m down to 34x36 m) where mountain cover holds safely.
      for (const [hallLong, hallWide] of [[21, 24], [19, 22], [17, 19.5]] as const) {
        let minRimCov = Infinity
        let valid = true
        for (let k = 0; k < 8 && valid; k++) {
          const ls = hallS + RING8_COS[k] * (hallLong + 2.5)
          const lt = hallT + RING8_SIN[k] * (hallWide + 2.5)
          toWorld(c, ls, lt, w)
          if (Math.abs(w.x) > half - 36 || Math.abs(w.z) > half - 36) { valid = false; break }
          const gh = cleanSampler.heightAt(w.x, w.z)
          const cov = gh - floorAt(c, Math.max(-c.apron, Math.min(tunnelEndS(c), ls)))
          if (cov < 13.5 || cov > 160) { valid = false; break }
          if (cov < minRimCov) minRimCov = cov
          if (gridRoadDist(data, w.x, w.z) < 22) { valid = false; break }
        }
        if (!valid) continue

        // Verify chimney rim ring on exterior hillside is dry, above sea level, and clear of roads.
        const chimneyRadius = YETI_CHIMNEY_RADIUS
        const ringR = chimneyRadius * 1.5 + 3.0
        let chimneyRimMaxY = rimY
        for (let k = 0; k < 8 && valid; k++) {
          toWorld(c, hearthS + RING8_COS[k] * ringR, hearthT + RING8_SIN[k] * ringR, w)
          const gh = cleanSampler.heightAt(w.x, w.z)
          if (gh < SEA_LEVEL + 8 || gh - fl < 11 || gh - fl > 76) { valid = false; break }
          if (gh > chimneyRimMaxY) chimneyRimMaxY = gh
          if (gridRoadDist(data, w.x, w.z) < 24) { valid = false; break }
        }
        if (!valid) continue

        const hallHeight = Math.min(18.0, Math.max(YETI_HALL_MIN_HEIGHT, Math.floor((minRimCov - 4.0) * 2) / 2))
        // Prefer close-to-mouth halls (s ~ 32 m), generous hall size, and ~26 m chimney depth.
        const score = Math.abs(s - 32) * 1.4 + Math.abs(hearthCov - 27) * 0.7 - hallWide * 1.6
        if (!bestHall || score < bestHall.score) {
          bestHall = {
            hallS, hallT, hallLong, hallWide, hallHeight,
            hearthS, hearthT, hearthX, hearthY: fl, hearthZ,
            chimneyRadius, chimneyRimY: rimY, chimneyRimMaxY, side, score,
          }
        }
        break // Largest fitting hall tier at this (s, side)
      }
    }
  }

  return bestHall
}

/** Restore a cavern's saved pre-carve ground patch back into `data.heights` / `data.volcanic`. */
function restoreGroundPatch(data: TerrainData, c: CavernPlacement): void {
  const g = c.ground
  if (!g.heights.length) return
  const n = data.resolution
  for (let iz = 0; iz < g.nz; iz++) {
    const gz = g.iz0 + iz
    if (gz <= 0 || gz >= n - 1) continue
    for (let ix = 0; ix < g.nx; ix++) {
      const gx = g.ix0 + ix
      if (gx <= 0 || gx >= n - 1) continue
      const at = gz * n + gx
      data.heights[at] = g.heights[iz * g.nx + ix]
      data.volcanic[at] = g.volcanic[iz * g.nx + ix]
    }
  }
}

/**
 * Gently grade a natural snowy welcome terrace right outside the grand cave mouth so the outdoor
 * Yeti campfire, huts, and seated family sit level (`slope < 5 deg`) with a clear approach road
 * and direct sightline into the glowing cavern mouth and ridge convection chimney.
 */
function gradeWelcomeTerrace(
  data: TerrainData,
  tx: number,
  tz: number,
  outX: number,
  outZ: number,
  targetY: number,
  c: CavernPlacement,
): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const flatR = 19
  const blendR = flatR + 14.5
  // Extend the gentle snowy bench along the visitor approach lane (0..58 m along +out) so the
  // outdoor hearth, seats, parking stop, and camera lookback all sit smoothly under tan(7 deg).
  const laneLen = 58
  const minX = Math.min(tx, tx + laneLen * outX) - blendR
  const maxX = Math.max(tx, tx + laneLen * outX) + blendR
  const minZ = Math.min(tz, tz + laneLen * outZ) - blendR
  const maxZ = Math.max(tz, tz + laneLen * outZ) + blendR
  const ix0 = Math.max(1, Math.floor((minX + half) / cell))
  const ix1 = Math.min(n - 2, Math.ceil((maxX + half) / cell))
  const iz0 = Math.max(1, Math.floor((minZ + half) / cell))
  const iz1 = Math.min(n - 2, Math.ceil((maxZ + half) / cell))
  const local = { s: 0, t: 0 }

  for (let iz = iz0; iz <= iz1; iz++) {
    const wz = -half + iz * cell
    for (let ix = ix0; ix <= ix1; ix++) {
      const wx = -half + ix * cell
      const vx = wx - tx, vz = wz - tz
      const along = Math.max(0, Math.min(laneLen, vx * outX + vz * outZ))
      const px = tx + along * outX, pz = tz + along * outZ
      const dist = Math.hypot(wx - px, wz - pz)
      const localFlat = along > 2 ? 14 + (flatR - 14) * (1 - smoothstep(2, 10, along)) : flatR
      const localBlend = localFlat + 14.5
      if (dist >= localBlend) continue
      // Never disturb the hillside rock roof over the cave portal or chimney.
      const dx = wx - c.x, dz = wz - c.z
      local.s = dx * c.dirX + dz * c.dirZ
      local.t = -dx * c.dirZ + dz * c.dirX
      const portalGuard = smoothstep(c.portal - 6, c.portal - 16, local.s)
      if (portalGuard <= 0) continue
      // Respect nearby roads cleanly.
      const roadGuard = smoothstep(10, 22, data.roadDist[iz * n + ix])
      if (roadGuard <= 0) continue
      const w = (1 - smoothstep(localFlat, localBlend, dist)) * portalGuard * roadGuard
      const idx = iz * n + ix
      const before = data.heights[idx]
      const blended = before + (targetY - before) * w
      data.heights[idx] = blended
    }
  }
}

/**
 * Upgrade the best dry Glacial cave and meadow pair into the grand Yeti home cavern with a
 * vaulted interior village hall, a natural rock convection chimney directly above the interior
 * campfire hearth, and a snow-covered welcome terrace right outside the grand cave mouth.
 *
 * Runs at the end of `cavernPass` (before `applyRealHoleOpenings` and `planResidents`) and
 * re-carves only the chosen cavern via `carve`.
 */
export function upgradeGlacialYetiHomeCave(
  data: TerrainData,
  placed: readonly CavernPlacement[],
  carve: (data: TerrainData, c: CavernPlacement) => void,
): CavernPlacement | null {
  if (!data.settings.yetiCavern || data.settings.look !== LOOK_GLACIAL || !data.settings.caves || placed.length === 0) return null

  const sampler = new HeightSampler(data)
  const isReachable = computeReachableGrid(data, sampler)
  const pad = data.layout.spawns[0] ?? { x: 0, z: 0 }
  const w = { x: 0, z: 0 }

  // Only commit to a site after its roof and hearth also pass the hall checks below.
  const dry = placed.filter(isDryGlacialHomeCandidate).flatMap(c => {
    const terrace = bestWelcomeMeadow(data, sampler, c)
    if (!terrace || Math.hypot(wrapDelta(terrace.x, pad.x, data.size), wrapDelta(terrace.z, pad.z, data.size)) < MIN_PAD_DIST) return []
    return [{ c, terrace, score: terrace.score + (isReachable(terrace.x, terrace.z) ? 0 : -200) }]
  }).sort((a, b) => b.score - a.score)

  if (dry.length === 0) return null

  // Compute the maximum opening area among all other dry caverns so the Yeti home mouth is
  // guaranteed strictly the largest cave opening on the planet.
  for (const candidate of dry) {
    const c = candidate.c
    // Restore pre-carve ground before measuring overburden and upgrading so heights are clean.
    const savedGround = c.ground
    const hadGround = savedGround.heights.length > 0
    if (hadGround) restoreGroundPatch(data, c)
    const cleanSampler = new HeightSampler(data)

    const maxOtherArea = placed.reduce(
      (best, o) => (o === c || !isDryGlacialHomeCandidate(o) ? best : Math.max(best, cavernOpeningArea(o))),
      0,
    )

    // 1. Scan for the grand interior Yeti Village Hall & Natural Rock Convection Chimney location
    //    close inside the mouth so the warm firelight, huts, and chimney read from outside and
    //    players drive straight in from the welcome camp.
    const bestHall = planVillageHall(data, cleanSampler, c)
    if (!bestHall) {
      if (hadGround) carve(data, c)
      continue
    }

    const terrace = candidate.terrace

    // 3. Enlarge the cave mouth & throat into the single largest cave opening on Glacial.
    let targetHalf = Math.max(c.tunnelHalf, YETI_HOME_MIN_TUNNEL_HALF)
    let targetHeight = Math.max(c.tunnelHeight, YETI_HOME_MIN_TUNNEL_HEIGHT)
    if (2 * targetHalf * targetHeight <= maxOtherArea + 12) {
      targetHalf = Math.max(targetHalf, Math.ceil(((maxOtherArea + 16) / (2 * targetHeight)) * 2) / 2)
    }
    // Check overburden over the enlarged entry throat (from s = portal+4 to hallS) and clamp height safely.
    let minThroatCov = Infinity
    for (let ls = Math.max(16, Math.ceil(c.portal) + 4); ls <= bestHall.hallS; ls += 4) {
      const mt = centreline(c, ls)
      for (const dt of [-targetHalf, 0, targetHalf]) {
        toWorld(c, ls, mt + dt, w)
        const cov = cleanSampler.heightAt(w.x, w.z) - floorAt(c, ls)
        if (cov < minThroatCov) minThroatCov = cov
      }
    }
    if (Number.isFinite(minThroatCov)) {
      targetHeight = Math.min(targetHeight, Math.max(c.tunnelHeight, Math.floor((minThroatCov - 3.0) * 2) / 2))
    }
    // If height was clamped, widen slightly so opening area still beats every other dry cave.
    if (2 * targetHalf * targetHeight <= maxOtherArea + 8) {
      targetHalf = Math.min(11.5, Math.ceil(((maxOtherArea + 14) / (2 * targetHeight)) * 2) / 2)
    }

    c.tunnelHalf = targetHalf
    c.tunnelHeight = targetHeight
    // Re-locate entry portal where hillside cover first clears the taller vaulted crown.
    let newPortal = c.portal
    for (let ls = 1; ls <= Math.min(34, bestHall.hallS - 8); ls += 0.5) {
      toWorld(c, ls, centreline(c, ls), w)
      if (cleanSampler.heightAt(w.x, w.z) - floorAt(c, ls) >= c.tunnelHeight + 1.4) {
        newPortal = ls
        break
      }
    }
    c.portal = newPortal

    // 4. Attach the vaulted Yeti Village Hall (`CavernChamber`) and Natural Rock Convection Chimney (`CavernSkylight`).
    const hallChamber: CavernChamber = {
      s: bestHall.hallS,
      t: bestHall.hallT,
      radiusLong: bestHall.hallLong,
      radiusWide: bestHall.hallWide,
      long: bestHall.hallLong,
      wide: bestHall.hallWide,
      height: bestHall.hallHeight,
      cathedral: bestHall.hallHeight >= 16,
    }
    c.chambers = [hallChamber, ...(c.chambers ?? [])]

    const chimney: CavernSkylight = {
      funnel: 5.5,
      s: bestHall.hearthS,
      t: bestHall.hearthT,
      worldX: bestHall.hearthX,
      worldZ: bestHall.hearthZ,
      x: bestHall.hearthX,
      z: bestHall.hearthZ,
      radius: bestHall.chimneyRadius,
      floorY: bestHall.hearthY,
      rimY: Math.ceil(bestHall.chimneyRimMaxY + 2),
    }
    // Keep any existing non-overlapping distant skylights, putting the hearth chimney first.
    const others = (c.skylights ?? []).filter(
      sk => Math.hypot(sk.s - chimney.s, sk.t - chimney.t) > 22,
    )
    c.skylights = [chimney, ...others]

    // 5. Grade the snowy welcome terrace outside the grand cave mouth BEFORE re-carving `c`,
    //    so `c.ground` records the graded terrace and real-hole restoration preserves it cleanly.
    gradeWelcomeTerrace(data, terrace.x, terrace.z, terrace.outX, terrace.outZ, terrace.y, c)
    const gradedSampler = new HeightSampler(data)
    const finalTerraceY = gradedSampler.heightAt(terrace.x, terrace.z)

    const sanctuary: YetiCaveSanctuary = {
      hallS: bestHall.hallS,
      hallT: bestHall.hallT,
      hallLong: bestHall.hallLong,
      hallWide: bestHall.hallWide,
      hallHeight: bestHall.hallHeight,
      hearthS: bestHall.hearthS,
      hearthT: bestHall.hearthT,
      hearthX: bestHall.hearthX,
      hearthY: bestHall.hearthY,
      hearthZ: bestHall.hearthZ,
      chimneyRadius: bestHall.chimneyRadius,
      chimneyRimY: bestHall.chimneyRimY,
      terraceX: terrace.x,
      terraceY: finalTerraceY,
      terraceZ: terrace.z,
      outX: terrace.outX,
      outZ: terrace.outZ,
      side: bestHall.side,
    }
    c.yetiSanctuary = sanctuary

    Object.assign(c, recomputeCavernBounds(c))
    carve(data, c)
    return c
  }

  return null
}
