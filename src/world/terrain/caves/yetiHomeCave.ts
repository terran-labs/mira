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
import { DRIVE_SLOPE, drivableReach, iceOrLand, reachable, publicYetiMeadow, type Reach, evaluateMeadowVista, scoreCampVista, yetiStructureClearance } from '../../creatures/glacialFauna/yetiVista'
import { YETI_MAX_SLOPE } from '../../creatures/glacialFauna/yetiSpecies'
import { LOOK_GLACIAL } from '../glacialFields'
import { smoothstep } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { HeightSampler } from '../sampler'
import {
  type CavernChamber, type CavernPlacement, type CavernSkylight, type YetiCaveSanctuary,
  centreline, floorAt, FLOOR_LIFT, groundBefore, isSpringOutlet, toLocal, toWorld, tunnelEndS,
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
export const YETI_CHIMNEY_RADIUS = 6.5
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

/** The yard outside the mouth: level this far round its fire, this far round the cars at the end of the lane, and this far along it, m. */
const YARD_R = 21, ARRIVAL_R = 27, LANE = 58
const yardWidth = (along: number) => YARD_R + (ARRIVAL_R - YARD_R) * smoothstep(24, 42, along)
/** The most a yard may stand over the floor of its cave, m. */
const YARD_OVER = 2
/** The bank from the level ground to the hillside, m, wider where the yard has to be raised. */
const yardShoulder = (raise: number) => 14.5 + 1.5 * raise

/**
 * The ground at a point once a yard is levelled at height `y`, or undefined where the yard does not reach. The one rule for
 * the levelling itself and for asking beforehand what it would leave.
 */
function levelledYard(data: TerrainData, c: CavernPlacement, x: number, z: number, outX: number, outZ: number, y: number, shoulder: number, wx: number, wz: number, road: number, before: number): number | undefined {
  const vx = wx - x, vz = wz - z
  const along = Math.max(0, Math.min(LANE, vx * outX + vz * outZ))
  const dist = Math.hypot(wx - (x + along * outX), wz - (z + along * outZ))
  const width = yardWidth(along)
  if (dist >= width + shoulder) return
  // Never disturb the hillside rock roof over the cave portal or chimney.
  const portalGuard = smoothstep(c.portal - 6, c.portal - 16, (wx - c.x) * c.dirX + (wz - c.z) * c.dirZ)
  if (portalGuard <= 0) return
  // Leave the level road untouched. Finish the blend before the
  // nearest possible seat or tyre at the edge of the clearing.
  const roadGuard = smoothstep(10, 15, road)
  if (roadGuard <= 0) return
  const w = (1 - smoothstep(width, width + shoulder, dist)) * portalGuard * roadGuard
  // A level approach hides the fire behind the buggy. Let the drive
  // rise toward the family, levelling out before the parking circle.
  const dip = Math.min(2.1, y - SEA_LEVEL - 2) * smoothstep(15, 44, along)
  return before + (y - dip - before) * w
}

/**
 * Whether anybody can still drive off a yard once it is level, which is whether they can drive to it. On a steep side it ends
 * in a bank all round: the hillside was reached, the shelf cut into it was not, and the family camped half a kilometre from
 * its own great hall. One Glacial world in twenty did that until 27 December 2026. Steps as `drivableReach` does, on its nodes.
 */
function yardOpens(data: TerrainData, land: (x: number, z: number) => number, reach: Reach, c: CavernPlacement, x: number, z: number, y: number, raise: number, outX: number, outZ: number): boolean {
  const shoulder = yardShoulder(raise), { step, half } = reach, room = ARRIVAL_R + shoulder + 2 * step
  const node = (v: number) => Math.floor((v + half) / step)
  const i0 = node(Math.min(x, x + LANE * outX) - room), j0 = node(Math.min(z, z + LANE * outZ) - room)
  const across = node(Math.max(x, x + LANE * outX) + room) - i0 + 1, down = node(Math.max(z, z + LANE * outZ) + room) - j0 + 1
  const heights = new Float32Array(across * down), seen = new Uint8Array(across * down), queue = [(node(z) - j0) * across + node(x) - i0]
  heights[queue[0]] = y
  seen[queue[0]] = 1
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head], i = k % across, j = (k - i) / across
    for (let d = 0; d < 4; d++) {
      const ni = i + (d === 0 ? 1 : d === 1 ? -1 : 0), nj = j + (d === 2 ? 1 : d === 3 ? -1 : 0), m = nj * across + ni
      if (ni < 0 || nj < 0 || ni >= across || nj >= down || seen[m]) continue
      const wx = -half + (i0 + ni + .5) * step, wz = -half + (j0 + nj + .5) * step, before = land(wx, wz)
      const level = levelledYard(data, c, x, z, outX, outZ, y, shoulder, wx, wz, gridRoadDist(data, wx, wz), before), h = iceOrLand(level ?? before)
      // A little under what can be driven: the ground is laid on a grid, not on the formula.
      if (Math.abs(h - heights[k]) > .9 * DRIVE_SLOPE * step) continue
      if (level === undefined && reachable(reach, data.size, wx, wz)) return true
      seen[m] = 1
      heights[m] = h
      queue.push(m)
    }
  }
  return false
}

/** Test the same meadow and visitor lane before and after the ordinary cave pass. */
export function bestWelcomeMeadow(data: TerrainData, sampler: HeightSampler, c: CavernPlacement, reach: Reach) {
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  let winner: { x: number; y: number; z: number; outX: number; outZ: number; score: number } | undefined
  for (const distance of [56, 50, 60, 44, 40]) {
    const x = c.x - distance * c.dirX, z = c.z - distance * c.dirZ
    const y = land(x, z)
    if (y < SEA_LEVEL + 2 || !clearOfWaterAndBuilt(data, x, z, 16, 17)) continue
    const access = reachable(reach, data.size, x, z) ? 0 : -800
    const meadow = evaluateMeadowVista(data, land, x, z)
    const gap = yetiStructureClearance(data, x, z)
    // Where its floor stands high over the meadow, the yard is raised for a bank people can walk up.
    const level = Math.max(y, SEA_LEVEL + 4, floorAt(c, 0) + FLOOR_LIFT - riseLimit(distance, data.cell))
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
      const framing = Number.isFinite(view) ? view : -400 + Math.min(gap.archEdge, gap.monumentEdge) * .1
      let score = access + (meadow.spaceBase ? 8 : 0) + meadow.score + framing - Math.abs(angle) * 3 - delta * .35 - Math.max(0, meadow.nearRise45 - 10)
      if (winner && score <= winner.score) continue
      // Better a yard with nothing to look at, or a finer search, than one nobody can drive to, or that stands over the cave's
      // floor: the snow is graded up to a mouth, and down to one it ends at the edge of the cut.
      if (level > floorAt(c, 0) + FLOOR_LIFT + YARD_OVER || !yardOpens(data, land, reach, c, x, z, level, level - Math.max(y, SEA_LEVEL + 4), outX, outZ)) score -= 600
      if (!winner || score > winner.score) winner = { x, y: Math.max(y, SEA_LEVEL + 4), z, outX, outZ, score }
    }
  }
  return winner
}

/** A meadow is useful only if the same mountainside can cover a vault. */
export function planVillageHall(data: TerrainData, cleanSampler: Pick<HeightSampler, 'heightAt'>, c: CavernPlacement) {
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
      // Chimney needs solid rock above the vaulted ceiling (16.5 to 68 m) so looking up frames real sky/aurora.
      if (hearthCov < 16.5 || hearthCov > 68) continue
      if (!clearOfWaterAndBuilt(data, hearthX, hearthZ, 26)) continue

      // Try spacious grand hall sizes (42 by 48 m down to 34 by 39 m) where mountain cover holds safely.
      for (const [hallLong, hallWide] of [[21, 24], [19, 22], [17, 19.5]] as const) {
        let valid = true
        for (let k = 0; k < 8 && valid; k++) {
          const ls = hallS + RING8_COS[k] * (hallLong + 2.5)
          const lt = hallT + RING8_SIN[k] * (hallWide + 2.5)
          toWorld(c, ls, lt, w)
          if (Math.abs(w.x) > half - 36 || Math.abs(w.z) > half - 36) { valid = false; break }
          const gh = cleanSampler.heightAt(w.x, w.z)
          const cov = gh - floorAt(c, Math.max(-c.apron, Math.min(tunnelEndS(c), ls)))
          if (cov < 13.5 || cov > 160) { valid = false; break }
          if (gridRoadDist(data, w.x, w.z) < 22) { valid = false; break }
        }
        if (!valid) continue

        // Verify chimney rim ring on exterior hillside is dry, above sea level, and clear of roads.
        const chimneyRadius = YETI_CHIMNEY_RADIUS
        const ringR = chimneyRadius * 1.5 + 3.0
        for (let k = 0; k < 8 && valid; k++) {
          toWorld(c, hearthS + RING8_COS[k] * ringR, hearthT + RING8_SIN[k] * ringR, w)
          const gh = cleanSampler.heightAt(w.x, w.z)
          if (gh < SEA_LEVEL + 8 || gh - fl < 11 || gh - fl > 76) { valid = false; break }
          if (gridRoadDist(data, w.x, w.z) < 24) { valid = false; break }
        }
        if (!valid) continue

        // The roof is an ellipsoid, so its low perimeter need not limit
        // the crown. Check the rock over the corresponding arc at each ring.
        let crown = Math.min(19, hearthCov - 4)
        for (const fraction of [0, .55, .82, .94]) {
          for (let k = 0; k < (fraction ? 8 : 1); k++) {
            const ls = hallS + fraction * hallLong * RING8_COS[k]
            toWorld(c, ls, hallT + fraction * hallWide * RING8_SIN[k], w)
            const cover = cleanSampler.heightAt(w.x, w.z) - floorAt(c, ls) - 3.5
            crown = Math.min(crown, cover / Math.sqrt(1 - fraction * fraction))
          }
        }
        const hallHeight = Math.max(YETI_HALL_MIN_HEIGHT, Math.floor(crown * 2) / 2)
        // Prefer close-to-mouth halls (s ~ 32 m), generous hall size, and ~26 m chimney depth.
        const score = Math.abs(s - 32) * 1.4 + Math.abs(hearthCov - 27) * 0.7 - hallWide * 1.6
        if (!bestHall || score < bestHall.score) {
          bestHall = {
            hallS, hallT, hallLong, hallWide, hallHeight,
            hearthS, hearthT, hearthX, hearthY: fl, hearthZ,
            chimneyRadius, chimneyRimY: rimY, side, score,
          }
        }
        break // Largest fitting hall tier at this (s, side)
      }
    }
  }

  return bestHall
}

/** Form a continuous snow ridge around the vent. A vertical bore through
 * an inclined face otherwise exposes the shaft to drivers below. Keep the
 * lip above the opening on all sides and run it back into the hillside. */
function roundSnowRim(data: TerrainData, x: number, z: number, y: number, radius: number) {
  const { cell, resolution: n } = data, half = data.size / 2
  const reach = radius + 20
  for (let j = Math.ceil((half + z - reach) / cell); j <= (half + z + reach) / cell; j++) {
    for (let i = Math.ceil((half + x - reach) / cell); i <= (half + x + reach) / cell; i++) {
      const dx = i * cell - half - x, dz = j * cell - half - z
      const r = Math.hypot(dx, dz), index = j * n + i
      if (r >= reach || data.roadDist[index] < 16) continue
      const h = data.heights[index]
      // Roll the last drift over the flue, with a higher windward edge.
      const drift = 1 - smoothstep(0, 5, Math.abs(r - radius - 3))
      const ridge = y + 4 * smoothstep(2, radius + 5, r) + .45 * Math.sin(dx * .32 + dz * .14)
        + drift * (1.25 + .4 * Math.sin(dz * .38))
      const weight = 1 - smoothstep(radius + 7, reach, r)
      data.heights[index] = h + (ridge - h) * weight
    }
  }
}

/** Restore a cavern's saved pre-carve ground patch back into `data.heights` / `data.volcanic`. */
export function restoreGroundPatch(data: TerrainData, c: CavernPlacement): void {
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

/** A neighbouring tunnel can save a rectangle well beyond its mouth.
 * Keep every overlapping pre-carve patch in sync with the graded snow. */
function saveGrade(placed: readonly CavernPlacement[], x0: number, x1: number, z0: number, z1: number) {
  const patches = placed.map(c => c.ground).filter(g => g.nx && g.ix0 <= x1 &&
    g.ix0 + g.nx > x0 && g.iz0 <= z1 && g.iz0 + g.nz > z0)
  return (i: number, j: number, height: number) => {
    for (const g of patches) {
      const x = i - g.ix0, z = j - g.iz0
      if (x >= 0 && x < g.nx && z >= 0 && z < g.nz) g.heights[z * g.nx + x] = height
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
  raise: number,
  c: CavernPlacement,
  placed: readonly CavernPlacement[],
): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  // Leave a second row at 52 m, 24 degrees either side of centre,
  // including the footprint of the car. Otherwise the twelfth driver
  // can end up behind a cliff on the far side of the camp.
  const shoulder = yardShoulder(raise)
  const blendR = ARRIVAL_R + shoulder
  // Extend the gentle snowy bench along the visitor approach lane (0..58 m along +out) so the
  // outdoor hearth, seats, parking stop, and camera lookback all sit smoothly under tan(7 deg).
  const laneLen = LANE
  const minX = Math.min(tx, tx + laneLen * outX) - blendR
  const maxX = Math.max(tx, tx + laneLen * outX) + blendR
  const minZ = Math.min(tz, tz + laneLen * outZ) - blendR
  const maxZ = Math.max(tz, tz + laneLen * outZ) + blendR
  const ix0 = Math.max(1, Math.floor((minX + half) / cell))
  const ix1 = Math.min(n - 2, Math.ceil((maxX + half) / cell))
  const iz0 = Math.max(1, Math.floor((minZ + half) / cell))
  const iz1 = Math.min(n - 2, Math.ceil((maxZ + half) / cell))
  const save = saveGrade(placed, ix0, ix1, iz0, iz1)

  for (let iz = iz0; iz <= iz1; iz++) {
    const wz = -half + iz * cell
    for (let ix = ix0; ix <= ix1; ix++) {
      const wx = -half + ix * cell
      const idx = iz * n + ix, before = data.heights[idx]
      const after = levelledYard(data, c, tx, tz, outX, outZ, targetY, shoulder, wx, wz, data.roadDist[idx], before)
      if (after === undefined) continue
      data.heights[idx] = after
      save(ix, iz, data.heights[idx])
    }
  }
}

// Stop short of the flat camp circle. Reserve a grid cell and a rounded
// crest at the sill, with room for interpolation across diagonal triangles.
const CREST = 6
const WALK_GRADE = YETI_MAX_SLOPE * .84
const bankLength = (distance: number) => Math.floor(distance - 14 + 1e-6)
function riseLimit(distance: number, cell: number) {
  return WALK_GRADE * (bankLength(distance) - Math.SQRT2 * cell - CREST / 2)
}

/** Pack the incline into the grid before the cavern saves its ground patch.
 * Snow, tyre contact and save restoration then share the entire bank. */
function gradeSnowApproach(data: TerrainData, c: CavernPlacement, home: YetiCaveSanctuary, preserve: boolean, placed: readonly CavernPlacement[]) {
  const p = toLocal(c, home.terraceX, home.terraceZ, { s: 0, t: 0 })
  const length = preserve ? 33 : bankLength(-p.s)
  const run = Math.ceil((floorAt(c, 0) + FLOOR_LIFT - home.terraceY) / WALK_GRADE + Math.SQRT2 * data.cell + CREST / 2)
  const startS = -Math.min(length, Math.max(33, run)), startT = p.t <= 0 ? 4.5 : -4.5, halfWidth = 3.6
  const foot = toWorld(c, startS, startT, { x: 0, z: 0 })
  const bottom = preserve ? new HeightSampler(data).heightAt(foot.x, foot.z) : home.terraceY
  const rise = floorAt(c, 0) + FLOOR_LIFT - bottom
  // Walkers and lanterns also follow an approach that needs no fill.
  home.snowApproach = { startS, startT, halfWidth }

  const { resolution: n, cell, heights, roadDist } = data
  const half = data.size / 2
  const lo = (a: number, b: number) => Math.max(1, Math.floor((Math.min(a, b) + half - 22) / cell))
  const hi = (a: number, b: number) => Math.min(n - 2, Math.ceil((Math.max(a, b) + half + 22) / cell))
  const save = saveGrade(placed, lo(foot.x, c.x), hi(foot.x, c.x), lo(foot.z, c.z), hi(foot.z, c.z))
  for (let j = lo(foot.z, c.z); j <= hi(foot.z, c.z); j++) {
    for (let i = lo(foot.x, c.x); i <= hi(foot.x, c.x); i++) {
      const k = j * n + i
      toLocal(c, i * cell - half, j * cell - half, p)
      if (p.s < startS - cell * 2 || p.s > 0 || roadDist[k] <= 10) continue
      const crest = CREST
      const edge = preserve ? cell : Math.SQRT2 * cell
      const run = Math.max(0, -p.s - edge)
      const drop = run < crest ? run * run / (2 * crest) : run - crest / 2
      const level = 1 - drop / (-startS - edge - crest / 2)
      const top = preserve ? 0 : floorAt(c, p.s) - floorAt(c, 0)
      const fill = bottom + (rise + top) * (preserve ? level : Math.max(0, level)) - heights[k]
      // Cut bumps as well as filling dips along the track. Blend into
      // the foot and leave the hillside intact over the carved opening.
      const footBlend = smoothstep(startS - 2 * cell, preserve ? startS : startS - cell, p.s)
      const cut = fill < 0 ? smoothstep(0, cell, -p.s) : 1
      const offset = Math.abs(p.t - startT * p.s / startS)
      const bank = Math.min(18, 6 + 3 * Math.abs(fill))
      const blend = cut * footBlend * (1 - smoothstep(preserve ? halfWidth : halfWidth + cell, halfWidth + bank, offset)) * smoothstep(10, 15, roadDist[k])
      if (!blend) continue
      heights[k] += fill * blend
      save(i, j, heights[k])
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
  onChoose?: (c: CavernPlacement) => void,
): CavernPlacement | null {
  if (data.settings.look !== LOOK_GLACIAL || !data.settings.caves || placed.length === 0) return null

  const sampler = new HeightSampler(data)
  const reach = drivableReach(data, sampler)
  const pad = data.layout.spawns[0] ?? { x: 0, z: 0 }
  const w = { x: 0, z: 0 }

  // Only commit to a site after its roof and hearth also pass the hall checks below.
  const landmark = publicYetiMeadow(data.seed)
  const dry = placed.filter(isDryGlacialHomeCandidate).flatMap(c => {
    if (landmark) {
      const { x, z } = landmark
      const distance = Math.hypot(c.x - x, c.z - z)
      if (distance < 40 || distance > 60 || !clearOfWaterAndBuilt(data, x, z, 16, 17) ||
          !reachable(reach, data.size, x, z)) return []
      const terrace = { ...landmark, y: sampler.heightAt(x, z), score: -distance }
      if (!Number.isFinite(scoreCampVista(data, sampler.heightAt.bind(sampler), terrace, landmark))) return []
      return [{ c, terrace, score: -distance, preserve: true }]
    }
    const terrace = bestWelcomeMeadow(data, sampler, c, reach)
    if (!terrace || Math.hypot(wrapDelta(terrace.x, pad.x, data.size), wrapDelta(terrace.z, pad.z, data.size)) < MIN_PAD_DIST) return []
    return [{ c, terrace, score: terrace.score, preserve: false }]
  }).sort((a, b) => b.score - a.score)

  if (dry.length === 0) return null

  // Compute the maximum opening area among all other dry caverns so the Yeti home mouth is
  // guaranteed strictly the largest cave opening on the planet.
  for (const candidate of dry) {
    const c = candidate.c
    // Read the saved roof directly. Rejected candidates must never change the heightfield.
    const cleanSampler = c.ground.heights.length
      ? { heightAt: (x: number, z: number) => groundBefore(c, data.cell, data.size / 2, x, z) }
      : sampler

    const maxOtherArea = placed.reduce(
      (best, o) => (o === c || !isDryGlacialHomeCandidate(o) ? best : Math.max(best, cavernOpeningArea(o))),
      0,
    )

    // 1. Scan for the grand interior Yeti Village Hall & Natural Rock Convection Chimney location
    //    close inside the mouth so the warm firelight, huts, and chimney read from outside and
    //    players drive straight in from the welcome camp.
    const bestHall = planVillageHall(data, cleanSampler, c)
    if (!bestHall) continue
    restoreGroundPatch(data, c)
    onChoose?.(c)
    roundSnowRim(data, bestHall.hearthX, bestHall.hearthZ, bestHall.chimneyRimY, bestHall.chimneyRadius)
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

    const exitHalf = c.tunnelHalf, exitHeight = c.tunnelHeight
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
    // A pillar from the old chamber can narrow the vent after its air has
    // been carved. Remove only supports inside the new inhabited vault.
    const chambers = (c.chambers ?? []).map(ch => {
      const p = ch.pillar
      if (!p || Math.hypot((p.s - hallChamber.s) / hallChamber.radiusLong, (p.t - hallChamber.t) / hallChamber.radiusWide) > 1.2) return ch
      return { ...ch, pillar: undefined }
    })
    c.chambers = [hallChamber, ...chambers]

    const chimney: CavernSkylight = {
      funnel: 6.5,
      s: bestHall.hearthS,
      t: bestHall.hearthT,
      worldX: bestHall.hearthX,
      worldZ: bestHall.hearthZ,
      x: bestHall.hearthX,
      z: bestHall.hearthZ,
      radius: bestHall.chimneyRadius,
      floorY: bestHall.hearthY,
      rimY: Math.ceil(bestHall.chimneyRimY + 6),
    }
    // Preserve the public landmark's existing opening and snow rim.
    if (!candidate.preserve) chimney.boreSide = bestHall.side
    // Retain vents behind the new hall. A side gallery's old skylight
    // can otherwise leave a second glowing hole on the arrival face.
    const others = (c.skylights ?? []).filter(sk =>
      sk.s - sk.radius > bestHall.hallS + bestHall.hallLong,
    )
    c.skylights = [chimney, ...others]

    // 5. Grade the snowy welcome terrace outside the grand cave mouth BEFORE re-carving `c`,
    //    so `c.ground` records the graded terrace and real-hole restoration preserves it cleanly.
    if (!candidate.preserve) {
      const distance = Math.hypot(c.x - terrace.x, c.z - terrace.z)
      const y = Math.max(terrace.y, floorAt(c, 0) + FLOOR_LIFT - riseLimit(distance, data.cell))
      gradeWelcomeTerrace(data, terrace.x, terrace.z, terrace.outX, terrace.outZ, y, y - terrace.y, c, placed)
    }
    const gradedSampler = new HeightSampler(data)
    const finalTerraceY = gradedSampler.heightAt(terrace.x, terrace.z)

    const sanctuary: YetiCaveSanctuary = {
      exitHalf, exitHeight,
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
    gradeSnowApproach(data, c, sanctuary, candidate.preserve, placed)
    c.yetiSanctuary = sanctuary

    Object.assign(c, recomputeCavernBounds(c))
    carve(data, c)
    return c
  }

  return null
}
