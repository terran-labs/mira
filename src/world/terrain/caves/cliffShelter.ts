/**
 * Core sheer-face cliff rock shelter cavern archetype (#762).
 *
 * A shallow overhang cut into the foot of a sheer rock wall: a dark recess under a lip
 * that reads from across a valley or lake. Biome-agnostic placement rules:
 *
 *  - on a sheer face (steeper than SHEER_SLOPE) SHELTER_NEAR to SHELTER_FAR metres from the pad,
 *    its mouth facing the pad within FACING_DEGREES;
 *  - with a dry, drivable foot in front (above the lake by FLOOR_ABOVE_LAKE, reachable at the
 *    caves' approach grade, mouthApproach.ts) and a wall rising WALL_RISE metres behind the mouth;
 *  - clear of the pad, every road, every animal home and open water;
 *  - in plain sight from the opening view's eye and from the pad, with no ground in between.
 *
 * Among the sites that qualify it prefers one in the opening view, then the taller wall, then the
 * nearer to SHELTER_BEST metres. Deterministic: a fixed scan, ties broken by scan order.
 *
 * Pure TypeScript: no three.js, no Rapier.
 */
import type { TerrainData, TerrainPass } from '../generate'
import type { InlandLake } from '../inlandLakes'
import { alpineRevision } from '../settings'
import { HeightSampler } from '../sampler'
import { wrapDelta } from '../../../../shared/wrap'
import { type SierraBasinFrame, seededBasin, sierraBasinFrame } from '../glacialBasinFrame'
import { homeIn, SIERRA_DEER_FAMILY } from '../../creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../creatures/worldFauna/speciesSmall'
import { reachableFloor, reachableMouthFloor } from './mouthApproach'
import { subSeed } from '../noise'
import { carveCavern } from './cavernLayout'
import { type CavernPlacement, deriveOpeningParams, floorAt, toWorld } from './cavernShape'
import { findUnderwaterLakeCaves, type LakeCaveBasin } from './lakeCaves'
import { INSET_CARVE_ROAD_CLEAR } from '../terrainInsets'

export const SHELTER_NEAR = 180
// 420 m found no sheer wall on seeds 1 and 4242 (site check, 19 December 2026); 700 m finds one on all four.
export const SHELTER_FAR = 700
export const SHELTER_BEST = 300
/** A wall steeper than this rise over run (about 50 degrees) at the mouth's back. */
export const SHEER_SLOPE = 1.19
export const FACING_DEGREES = 35
export const FLOOR_ABOVE_LAKE = 1.5
/** The wall must rise this far within WALL_RUN metres behind the mouth. */
export const WALL_RISE = 40
export const WALL_RUN = 40
/** Drivable ground in front of the mouth: rise over run below this. */
const FOOT_SLOPE = 0.44
/**
 * The mouth keeps about the same size in the opening view: MOUTH_WIDE x MOUTH_TALL at
 * MOUTH_AT metres from the eye, growing with distance to at most MOUTH_WIDE_MAX x MOUTH_TALL_MAX.
 * The wall must rise at least RISE_PER_MOUTH times the mouth's height, so the shelter reads as a
 * recess in a cliff, not a cliff with its foot missing (the lead, 19 December 2026).
 */
export const MOUTH_WIDE = 24, MOUTH_TALL = 10, MOUTH_AT = 300, MOUTH_WIDE_MAX = 40, MOUTH_TALL_MAX = 16
export const RISE_PER_MOUTH = 3

/** The mouth's width and height for a shelter `distance` metres from the opening view's eye. */
export function mouthSize(distance: number): { wide: number; tall: number } {
  const k = Math.max(1, distance / MOUTH_AT)
  return { wide: Math.min(MOUTH_WIDE_MAX, MOUTH_WIDE * k), tall: Math.min(MOUTH_TALL_MAX, MOUTH_TALL * k) }
}

/** Half the opening's horizontal field on desktop (1440 x 900 at a vertical 62 degrees). */
const VIEW_HALF_DEGREES = 43
/**
 * Sites this near the opening view's centre come first: in a phone's narrow portrait frame too,
 * and composed rather than at the edge (the lead, 19 December 2026).
 */
export const VIEW_PREFER_DEGREES = 25

export interface ShelterSite {
  /** The mouth's foot: the floor point at the wall's base, world metres. */
  x: number
  z: number
  floor: number
  /** Unit direction into the hill (the mouth faces the other way). */
  dirX: number
  dirZ: number
  distanceToPad: number
  /** Degrees between the mouth's facing and the direction to the pad. */
  facing: number
  /** Metres the wall rises within WALL_RUN behind the mouth. */
  rise: number
  /** The mouth's size for its distance from the opening view's eye (mouthSize). */
  wide: number
  tall: number
  /** Degrees off the opening view's centre, seen from its eye. */
  offView: number
  inView: boolean
}

export interface ShelterSurvey {
  site: ShelterSite | null
  /** Candidates looked at, and how many failed each test, for the site check report. */
  scanned: number
  rejected: Record<string, number>
  qualifying: number
}

/** Is a straight sight line clear of the ground, from (ax, ay, az) to (bx, by, bz)? */
function clearSight(s: HeightSampler, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const steps = Math.max(8, Math.ceil(Math.hypot(bx - ax, bz - az) / 4))
  for (let i = 1; i < steps; i++) {
    const t = i / steps
    if (s.heightAt(ax + (bx - ax) * t, az + (bz - az) * t) > ay + (by - ay) * t - 0.5) return false
  }
  return true
}

/**
 * `nearest` (the default): among sites in the opening view, the nearest and lowest, a shelter a
 * player can reach (the lead, 19 December 2026). `sheerest`: the tallest wall, for comparison.
 */
export interface ShelterSurveyOptions { near?: number; far?: number; sheer?: number; rise?: number; rank?: 'nearest' | 'sheerest' }

/** Survey a Sierra world for its shelter site. Returns the best site (or null) and the tallies. */
export function surveyCliffShelter(data: TerrainData, frame: SierraBasinFrame, opts: ShelterSurveyOptions = {}): ShelterSurvey {
  const NEAR = opts.near ?? SHELTER_NEAR, FAR = opts.far ?? SHELTER_FAR
  const SHEER = opts.sheer ?? SHEER_SLOPE, RISE = opts.rise ?? WALL_RISE
  const s = new HeightSampler(data)
  const rejected: Record<string, number> = {}
  const reject = (why: string) => { rejected[why] = (rejected[why] ?? 0) + 1 }
  const pad = frame.pad
  const padY = s.heightAt(pad.x, pad.z) + 2
  const eye = frame.view.eye, eyeY = frame.nearShore.y + 1.6
  const homes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => {
    const h = homeIn(frame, g)
    return { x: h.home.x, z: h.home.z, clear: h.home.radius + h.reach + 20 }
  })
  const cosFacing = Math.cos(FACING_DEGREES * Math.PI / 180)
  const half = data.size / 2, n = data.resolution, cell = data.cell
  const roadAt = (x: number, z: number) => {
    const ix = Math.round((x + half) / cell), iz = Math.round((z + half) / cell)
    if (ix < 0 || iz < 0 || ix >= n || iz >= n) return Infinity
    return data.roadDist[iz * n + ix]
  }
  let best: ShelterSite | null = null, bestScore = -Infinity, qualifying = 0, scanned = 0
  for (let dz = -FAR; dz <= FAR; dz += 4) {
    for (let dx = -FAR; dx <= FAR; dx += 4) {
      const d = Math.hypot(dx, dz)
      if (d < NEAR || d > FAR) continue
      scanned++
      const x = pad.x + dx, z = pad.z + dz
      const gx = (s.heightAt(x + 2, z) - s.heightAt(x - 2, z)) / 4
      const gz = (s.heightAt(x, z + 2) - s.heightAt(x, z - 2)) / 4
      const g = Math.hypot(gx, gz)
      if (g < SHEER) { reject('not sheer'); continue }
      const ix = gx / g, iz = gz / g
      // The mouth faces down the slope: it should face the pad.
      const tx = pad.x - x, tz = pad.z - z, tl = Math.hypot(tx, tz)
      const facingCos = (-ix * tx - iz * tz) / tl
      if (facingCos < cosFacing) { reject('faces away'); continue }
      // Walk out of the wall to its drivable foot.
      let fx = x, fz = z, found = false
      for (let step = 1; step <= 15; step++) {
        const px = x - ix * 2 * step, pz = z - iz * 2 * step
        const sx = (s.heightAt(px + 2, pz) - s.heightAt(px - 2, pz)) / 4
        const sz = (s.heightAt(px, pz + 2) - s.heightAt(px, pz - 2)) / 4
        if (Math.hypot(sx, sz) < FOOT_SLOPE) { fx = px; fz = pz; found = true; break }
      }
      if (!found) { reject('no drivable foot'); continue }
      const floor = s.heightAt(fx, fz)
      if (floor < FLOOR_ABOVE_LAKE) { reject('wet or low foot'); continue }
      const rise = s.heightAt(fx + ix * WALL_RUN, fz + iz * WALL_RUN) - floor
      if (rise < RISE) { reject('wall too low'); continue }
      const mouth = mouthSize(Math.hypot(fx - eye.x, fz - eye.z))
      if (rise < RISE_PER_MOUTH * mouth.tall) { reject('wall too low for its mouth'); continue }
      if (Math.hypot(fx - pad.x, fz - pad.z) < pad.keepOut + 30) { reject('near pad'); continue }
      if (roadAt(fx, fz) < INSET_CARVE_ROAD_CLEAR) { reject('near road'); continue }
      if (homes.some(h => Math.hypot(fx - h.x, fz - h.z) < h.clear)) { reject('near animals'); continue }
      if (reachableMouthFloor(s, fx, fz, ix, iz, floor) === null) { reject('approach too steep'); continue }
      const ty = floor + 5
      if (!clearSight(s, eye.x, eyeY, eye.z, fx - ix * 2, ty, fz - iz * 2) && !clearSight(s, pad.x, padY, pad.z, fx - ix * 2, ty, fz - iz * 2)) {
        reject('hidden from eye and pad'); continue
      }
      qualifying++
      const vx = fx - eye.x, vz = fz - eye.z, vl = Math.hypot(vx, vz)
      const offView = Math.acos(Math.max(-1, Math.min(1, (vx * frame.view.dirX + vz * frame.view.dirZ) / vl))) * 180 / Math.PI
      const inView = offView <= VIEW_HALF_DEGREES
      const distanceToPad = Math.hypot(fx - pad.x, fz - pad.z)
      const score = (offView <= VIEW_PREFER_DEGREES ? 2e4 : inView ? 1e4 : 0) + (opts.rank === 'sheerest'
        ? Math.min(rise, 120) - Math.abs(distanceToPad - SHELTER_BEST) * 0.3 - offView
        : -distanceToPad - 2 * floor)
      if (score > bestScore) {
        bestScore = score
        best = { x: fx, z: fz, floor, dirX: ix, dirZ: iz, distanceToPad, facing: Math.acos(facingCos) * 180 / Math.PI, rise, wide: mouth.wide, tall: mouth.tall, offView, inView }
      }
    }
  }
  return { site: best, scanned, rejected, qualifying }
}

/** Metres in front of the sheer climb the mouth's foot stands: the cut starts in the face's base. */
const FACE_STANDOFF = 2
/**
 * Deepest a buttress shelter's floor may sink below the talus at the face to meet the approach
 * rule (mouthApproach.ts): its talus falls at 0.6 to 0.7, where a mouth needs 4 to 6 m. Other
 * mouths keep MAX_MOUTH_LOWER; the carve ramps the pit back up to the talus over its edge.
 */
const BUTTRESS_MAX_LOWER = 6
/** Spacing of the mouth positions tried along a buttress's face (m). */
const BUTTRESS_SIDE_STEP = 8
/** Farthest in from the frame's buttress foot to look for the sheer face (m). */
const BUTTRESS_FACE_SEARCH = 90

/**
 * The shelter's site on the basin's buttress (frame.buttress, revision 1): the mouth at the foot of
 * its face, opening toward the pad, in the opening view by construction (the lead, 19 December
 * 2026). The same tests as the survey's sites (drivable foot above the lake, clear of road, pad and
 * animals, an approach, in sight), or null when the buttress is missing or fails one.
 */
export function buttressShelterSite(data: TerrainData, frame: SierraBasinFrame, why: (reason: string) => void = () => {}): ShelterSite | null {
  const b = frame.buttress
  if (!b) { why('no buttress'); return null }
  const s = new HeightSampler(data)
  const ix = -b.facing.x, iz = -b.facing.z
  // Along the face (right-handed with the inward direction).
  const ax = -iz, az = ix
  const pad = frame.pad
  const eye = frame.view.eye, eyeY = frame.nearShore.y + 1.6
  const slopeAt = (px: number, pz: number) => Math.hypot(s.heightAt(px + 2, pz) - s.heightAt(px - 2, pz), s.heightAt(px, pz + 2) - s.heightAt(px, pz - 2)) / 4
  const half = data.size / 2, n = data.resolution, cell = data.cell
  const homes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => ({ id: g.id, h: homeIn(frame, g) }))
  // Mouth positions along the face, nearest the buttress's axis first: the first that passes every
  // test is the site, so a hump hiding the axis (Sierra 1) moves the mouth along the face.
  const reach = Math.max(0, b.width / 2 - 30)
  const offsets = [0]
  for (let o = BUTTRESS_SIDE_STEP; o <= reach; o += BUTTRESS_SIDE_STEP) offsets.push(o, -o)
  let last = 'no offsets'
  for (const o of offsets) {
    const bx = b.foot.x + ax * o, bz = b.foot.z + az * o
    // The face itself stands some way behind the frame's foot (its talus, bow and rib and the grid's
    // smoothing put the sheer climb 30 to 60 m in on Sierra 373048, 1, 7 and 42): the mouth opens at
    // its base, so the overhang hangs from the sheer granite, not from talus.
    let face = NaN
    for (let m = -20; m <= BUTTRESS_FACE_SEARCH; m += 2) {
      if (slopeAt(bx + ix * m, bz + iz * m) >= SHEER_SLOPE) { face = m; break }
    }
    if (!Number.isFinite(face)) { last = 'no sheer face'; continue }
    const fx = bx + ix * (face - FACE_STANDOFF), fz = bz + iz * (face - FACE_STANDOFF)
    // The floor at the face's base, lowered as far as the approach rule asks (mouthApproach.ts).
    const ground = s.heightAt(fx, fz)
    const top = ground - 0.5
    const floor = reachableFloor(s, fx, fz, ix, iz, top, top - BUTTRESS_MAX_LOWER)
    if (top - floor > BUTTRESS_MAX_LOWER) { last = 'approach too steep'; continue }
    if (floor < FLOOR_ABOVE_LAKE) { last = 'wet or low foot'; continue }
    const gi = Math.round((fx + half) / cell), gj = Math.round((fz + half) / cell)
    if (gi < 0 || gj < 0 || gi >= n || gj >= n || data.roadDist[gj * n + gi] < INSET_CARVE_ROAD_CLEAR) { last = 'near road'; continue }
    if (Math.hypot(fx - pad.x, fz - pad.z) < pad.keepOut + 30) { last = 'near pad'; continue }
    const home = homes.find(({ h }) => Math.hypot(fx - h.home.x, fz - h.home.z) < h.home.radius + h.reach + 20)
    if (home) { last = `near animals (${home.id})`; continue }
    const rise = s.heightAt(fx + ix * WALL_RUN, fz + iz * WALL_RUN) - floor
    // Sized to the whole wall over it (the buttress's height above its foot), not the first 40 m of it.
    const mouth = faceMouth(b.height, Math.hypot(fx - eye.x, fz - eye.z))
    if (rise < RISE_PER_MOUTH * mouth.tall) { last = `wall too low (${rise.toFixed(0)} m)`; continue }
    // In sight: the opening's middle, seen from the opening view's eye.
    if (!clearSight(s, eye.x, eyeY, eye.z, fx + ix * 2, floor + mouth.tall * 0.5, fz + iz * 2)) { last = 'hidden from the view'; continue }
    const vx = fx - eye.x, vz = fz - eye.z, vl = Math.hypot(vx, vz)
    const offView = Math.acos(Math.max(-1, Math.min(1, (vx * frame.view.dirX + vz * frame.view.dirZ) / vl))) * 180 / Math.PI
    const tx = pad.x - fx, tz = pad.z - fz, tl = Math.hypot(tx, tz)
    const facing = Math.acos(Math.max(-1, Math.min(1, (-ix * tx - iz * tz) / tl))) * 180 / Math.PI
    return { x: fx, z: fz, floor, dirX: ix, dirZ: iz, distanceToPad: tl, facing, rise, wide: mouth.wide, tall: mouth.tall, offView, inView: offView <= VIEW_HALF_DEGREES }
  }
  why(last)
  return null
}

/**
 * A buttress shelter's mouth, from the height of the face over it: on a face over 150 m it is sized to the wall, 40 to 60 m wide and 16
 * to 22 m tall (the lead, 19 December 2026), so it reads at the scale of the granite it is cut
 * into; on a lower face, the distance-sized mouth (mouthSize).
 */
export function faceMouth(rise: number, distance: number): { wide: number; tall: number } {
  if (rise <= 150) return mouthSize(distance)
  const k = Math.min(1, (rise - 150) / 60)
  return { wide: 40 + 20 * k, tall: 16 + 6 * k }
}

/**
 * How far the roof reaches in past the portal (where the wall first stands over the crown), as a
 * share of the mouth's height, at least ROOF_DEPTH_MIN metres: the overhang itself. On a sloping
 * foot the portal can sit several metres in, so the depth is counted from it, not from the mouth.
 */
const DEPTH_PER_MOUTH = 1.2
const ROOF_DEPTH_MIN = 7
/** Longest the cut may run in to find its portal (m): a buttress's talus can put it 30 m or more in. */
const PORTAL_SEARCH = 45
/** How far the carve runs out in front of the mouth (m) on basin-revision shelters. */
const SHELTER_APRON = 8
/**
 * Multi-lake (rev >= 2) real-hole shelters omit the extra exterior apron so the floor cut
 * terminates tightly at the granite cliff toe instead of projecting a sharp grey patio across
 * the meadow.
 */
const MULTI_LAKE_SHELTER_APRON = 0

/**
 * The shelter as a cavern placement: one short, chamberless cut under a stratified lintel (the
 * karst-ledge profile), as wide and tall as its distance from the opening view asks. The cavern
 * foundation does the rest (carve, volume, colliders, insets). Null when the wall does not cover
 * the crown within a few metres of the mouth, which a sheer wall always should.
 */
export function shelterPlacement(data: TerrainData, site: ShelterSite): CavernPlacement | null {
  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 0x5e17)
  const multiLake = alpineRevision(data.settings) >= 2
  const apron = multiLake ? MULTI_LAKE_SHELTER_APRON : SHELTER_APRON
  const roofDepth = Math.max(ROOF_DEPTH_MIN, site.tall * DEPTH_PER_MOUTH)
  let length = PORTAL_SEARCH + roofDepth
  const half = site.wide / 2
  const opening = deriveOpeningParams(seed, 'cavern', data.settings.look)
  const c: CavernPlacement = {
    x: site.x, z: site.z, y: site.floor, dirX: site.dirX, dirZ: site.dirZ,
    length, bend: 0,
    tunnelHalf: half, tunnelHeight: site.tall,
    chamberLong: 0, chamberWide: 0, chamberHeight: 0,
    apron, portal: 0,
    centreX: 0, centreZ: 0,
    clearRadius: Math.ceil((length + apron) / 2 + half + 4),
    seed,
    archetype: 'cavern', kind: 'cavern', shelter: true,
    ...opening,
    // A flat stratified lintel reads as a granite overhang; the other profiles read as a cave.
    profile: 'karst-ledge',
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: new Float32Array(0), volcanic: new Float32Array(0) },
  }
  const w = { x: 0, z: 0 }
  // The portal sets the carved length. Preserve saved basin terrain exactly.
  // On multi-lake worlds both shoulders and the crown must be buried together.
  const lanes = multiLake ? [-half, 0, half] : [0]
  const required = c.tunnelHeight + (multiLake ? 4 : 1.2)
  let portal = -1
  for (let ls = 0.5; ls <= PORTAL_SEARCH; ls += 0.5) {
    const floor = floorAt(c, ls)
    if (lanes.every(lane => {
      toWorld(c, ls, lane, w)
      return s.heightAt(w.x, w.z) - floor >= required
    })) { portal = ls; break }
  }
  if (portal < 0) return null
  length = portal + roofDepth
  c.length = length
  c.portal = portal
  c.clearRadius = Math.ceil((length + apron) / 2 + half + 4)
  toWorld(c, (length - apron) / 2, 0, w)
  c.centreX = w.x
  c.centreZ = w.z
  return c
}

/**
 * Find an above-water lakeside granite cliff rock shelter overlooking one of the lakes on a
 * multi-lake world (Alpine rev >= 2). Prefers the primary pad-side lake, then larger secondary
 * lakes, scanning steep rock faces (`slope >= 1.05`, fallback `0.82`) facing toward the lake with
 * a dry drivable foot above the lake surface and solid cliff rise overhead.
 */
export function findMultiLakeCliffShelter(
  data: TerrainData,
  lakes: readonly InlandLake[],
  existing: readonly CavernPlacement[] = data.caverns ?? [],
): CavernPlacement | null {
  if (!data.settings.caves || !lakes.length) return null
  const s = new HeightSampler(data)
  const half = data.size * 0.5
  const edge = 92
  const n = data.resolution
  const cell = data.cell
  const pads = data.layout.spawns
  const roadAt = (x: number, z: number) => {
    const ix = Math.round((x + half) / cell), iz = Math.round((z + half) / cell)
    if (ix < 4 || iz < 4 || ix >= n - 4 || iz >= n - 4) return 0
    return data.roadDist[iz * n + ix]
  }
  const clearOfExisting = (x: number, z: number) => {
    for (let i = 0; i < existing.length; i++) {
      const ex = existing[i]
      const minD = ex.clearRadius + 52
      const dx = wrapDelta(x, ex.centreX, data.size), dz = wrapDelta(z, ex.centreZ, data.size)
      if (dx * dx + dz * dz < minD * minD) return false
    }
    return true
  }
  const aboveAllLakes = (x: number, z: number, floor: number) => {
    for (let i = 0; i < lakes.length; i++) {
      const lk = lakes[i]
      const dx = wrapDelta(x, lk.x, data.size), dz = wrapDelta(z, lk.z, data.size)
      if (dx * dx + dz * dz < (lk.radius + 14) ** 2 && floor < lk.surface + FLOOR_ABOVE_LAKE) return false
    }
    return true
  }

  const ordered = [...lakes].sort((a, b) => (a.primary === b.primary ? b.radius - a.radius : a.primary ? -1 : 1))
  const pad0 = pads[0]

  const scan = (
    minSlope: number,
    minRise: number,
    maxApproachClimb: number,
    maxApproachBerm: number,
    maxApproachStep: number,
    requireFoot: boolean,
  ): CavernPlacement | null => {
    let bestPlacement: CavernPlacement | null = null
    let bestScore = -Infinity
    const minSlopeSq = minSlope * minSlope
    const invCell = 1 / cell
    const heights = data.heights
    for (let li = 0; li < ordered.length; li++) {
      const lk = ordered[li]
      const minR = lk.radius + 14
      const maxR = lk.radius + 240
      const minRSq = minR * minR
      const maxRSq = maxR * maxR
      const minX = Math.max(-half + edge, lk.x - maxR)
      const maxX = Math.min(half - edge, lk.x + maxR)
      const minZ = Math.max(-half + edge, lk.z - maxR)
      const maxZ = Math.min(half - edge, lk.z + maxR)
      // When minX/minZ fall on half-cell or cell coordinates, central differences at ±2 m can use
      // exact direct grid reads where aligned (4 m grid: x±2 hits exact nodes when (x+half)%4 === 2).
      const xHalfAligned = Math.abs((((minX + half) * invCell) % 1) - 0.5) < 1e-6
      const zHalfAligned = Math.abs((((minZ + half) * invCell) % 1) - 0.5) < 1e-6
      const xNodeAligned = Math.abs(((minX + half) * invCell) - Math.round((minX + half) * invCell)) < 1e-6
      const zNodeAligned = Math.abs(((minZ + half) * invCell) - Math.round((minZ + half) * invCell)) < 1e-6
      const directGrad = (xHalfAligned && zNodeAligned) || (xNodeAligned && zHalfAligned)
      for (let z = minZ; z <= maxZ; z += 8) {
        const dzLk = z - lk.z
        const dzLkSq = dzLk * dzLk
        const izExact = Math.round((z + half) * invCell)
        for (let x = minX; x <= maxX; x += 8) {
          const dxLk = x - lk.x
          const dLakeSq = dxLk * dxLk + dzLkSq
          if (dLakeSq < minRSq || dLakeSq > maxRSq) continue
          // Conservative pad & road rejection before slope sampling or 14-step foot walk (max walk 28 m).
          let tooClosePad = false
          for (let pi = 0; pi < pads.length; pi++) {
            const p = pads[pi]
            const pdx = wrapDelta(x, p.x, data.size), pdz = wrapDelta(z, p.z, data.size)
            if (pdx * pdx + pdz * pdz < 52 * 52) { tooClosePad = true; break }
          }
          if (tooClosePad) continue
          let gx: number, gz: number
          if (directGrad && xHalfAligned && zNodeAligned) {
            const ix0 = Math.floor((x + half) * invCell)
            gx = (heights[izExact * n + ix0 + 1] - heights[izExact * n + ix0]) * 0.25
            gz = (s.heightAt(x, z + 2) - s.heightAt(x, z - 2)) * 0.25
          } else {
            gx = (s.heightAt(x + 2, z) - s.heightAt(x - 2, z)) * 0.25
            gz = (s.heightAt(x, z + 2) - s.heightAt(x, z - 2)) * 0.25
          }
          const gSq = gx * gx + gz * gz
          if (gSq < minSlopeSq) continue
          const g = Math.sqrt(gSq)
          let ix = gx / g, iz = gz / g
          const dLake = Math.sqrt(dLakeSq)
          let facingCos = (ix * dxLk + iz * dzLk) / dLake
          if (facingCos < 0.50) continue

          // Walk out of the sheer wall to its drivable foot (never climb uphill onto a steep bank).
          let fx = x - ix * FACE_STANDOFF, fz = z - iz * FACE_STANDOFF
          let foundFoot = false
          for (let step = 1; step <= 14; step++) {
            const px = x - ix * 2 * step, pz = z - iz * 2 * step
            const sx = (s.heightAt(px + 2, pz) - s.heightAt(px - 2, pz)) * 0.25
            const sz = (s.heightAt(px, pz + 2) - s.heightAt(px, pz - 2)) * 0.25
            if (sx * sx + sz * sz < 0.48 * 0.48) { fx = px; fz = pz; foundFoot = true; break }
          }
          if (requireFoot && !foundFoot) continue
          if (fx < -half + edge || fx > half - edge || fz < -half + edge || fz > half - edge) continue
          // Align the mouth normal to the broad granite wall face (+-12 m behind the toe) so
          // oblique local facets never slice an asymmetric grey floor wedge across the meadow.
          const wallCx = fx + ix * 10, wallCz = fz + iz * 10
          let sumGx = 0, sumGz = 0
          for (let oz = -12; oz <= 12; oz += 6) {
            for (let ox = -12; ox <= 12; ox += 6) {
              sumGx += (s.heightAt(wallCx + ox + 4, wallCz + oz) - s.heightAt(wallCx + ox - 4, wallCz + oz)) * 0.125
              sumGz += (s.heightAt(wallCx + ox, wallCz + oz + 4) - s.heightAt(wallCx + ox, wallCz + oz - 4)) * 0.125
            }
          }
          const broadLen = Math.hypot(sumGx, sumGz)
          if (broadLen > 1e-3) {
            const bix = sumGx / broadLen, biz = sumGz / broadLen
            const broadFacing = (bix * dxLk + biz * dzLk) / dLake
            if (bix * ix + biz * iz > 0.7 && broadFacing >= 0.42) {
              ix = bix; iz = biz; facingCos = broadFacing
            }
          }
          // Hoist O(1) road, pad, and existing-cavern checks ahead of approach sampling.
          if (roadAt(fx, fz) < INSET_CARVE_ROAD_CLEAR + 4) continue
          let nearPad = false
          for (let pi = 0; pi < pads.length; pi++) {
            const p = pads[pi]
            const pdx = wrapDelta(fx, p.x, data.size), pdz = wrapDelta(fz, p.z, data.size)
            if (pdx * pdx + pdz * pdz < 80 * 80) { nearPad = true; break }
          }
          if (nearPad) continue
          if (!clearOfExisting(fx, fz)) continue
          const ground = s.heightAt(fx, fz)
          const top = foundFoot ? ground : ground - 0.5
          if (top < lk.surface + FLOOR_ABOVE_LAKE) continue
          const floor = foundFoot
            ? reachableMouthFloor(s, fx, fz, ix, iz, top)
            : reachableFloor(s, fx, fz, ix, iz, top, top - BUTTRESS_MAX_LOWER)
          if (floor === null || (!foundFoot && top - floor > BUTTRESS_MAX_LOWER)) continue
          // Keep real-hole multi-lake shelter mouths flush with the meadow floor (no deep recessed
          // bowl cut out in front of s = 0, and no uphill perch above a steep bank).
          if (foundFoot && ground - floor > 0.65) continue
          if (floor < lk.surface + FLOOR_ABOVE_LAKE) continue
          if (!aboveAllLakes(fx, fz, floor)) continue

          // Verify a genuinely drivable meadow approach across 0..18 m in front of the mouth
          // (3-lane width: centre and +-2 m wheel tracks), rejecting cliff-bank perches and steep
          // sill steps that stop a vehicle driving straight in from the meadow, and rejecting
          // sunken swales where terrain rises above the floor in front of s = 0 (which would cut
          // a wide grey rock patio across green meadow grass).
          let approachOk = true
          let maxClimb = 0
          let maxStepSlope = 0
          let frontCutPoints = 0
          let frontExcess = 0
          let prevL = s.heightAt(fx + iz * 2, fz - ix * 2)
          let prevC = ground
          let prevR = s.heightAt(fx - iz * 2, fz + ix * 2)
          for (let a = 2; a <= 18; a += 2) {
            const hL = s.heightAt(fx - ix * a + iz * 2, fz - iz * a - ix * 2)
            const hC = s.heightAt(fx - ix * a, fz - iz * a)
            const hR = s.heightAt(fx - ix * a - iz * 2, fz - iz * a + ix * 2)
            const climb = Math.max(floor - hL, floor - hC, floor - hR)
            const berm = Math.max(hL - floor, hC - floor, hR - floor)
            const stepSlope = Math.max(
              Math.abs(hL - prevL),
              Math.abs(hC - prevC),
              Math.abs(hR - prevR),
            ) * 0.5
            if (climb > maxApproachClimb || berm > maxApproachBerm || stepSlope > maxApproachStep) {
              approachOk = false
              break
            }
            if (climb > maxClimb) maxClimb = climb
            if (stepSlope > maxStepSlope) maxStepSlope = stepSlope
            // Count any meadow surface inside the mouth's front semicircle (a = 2..14 m) that
            // rises above floor + 0.01 m, since realHoles cuts those patches to grey rock floor.
            if (a <= 14) {
              if (hL > floor + 0.01) { frontCutPoints++; frontExcess += hL - floor }
              if (hC > floor + 0.01) { frontCutPoints++; frontExcess += hC - floor }
              if (hR > floor + 0.01) { frontCutPoints++; frontExcess += hR - floor }
              for (const lat of [-10, -6, 6, 10]) {
                if (a * a + lat * lat > 15 * 15) continue
                const hf = s.heightAt(fx - ix * a - iz * lat, fz - iz * a + ix * lat)
                if (hf > floor + 0.01) { frontCutPoints++; frontExcess += (hf - floor) * 0.8 }
              }
            }
            prevL = hL; prevC = hC; prevR = hR
          }
          if (!approachOk) continue
          if (maxApproachBerm <= 0.02 && frontCutPoints > 2) continue

          const rise = s.heightAt(fx + ix * WALL_RUN, fz + iz * WALL_RUN) - floor
          if (rise < minRise) continue
          const tall = Math.min(12.5, Math.max(9.5, rise / 3.6))
          const wide = Math.min(26, tall * 2.1)
          const distPad = pad0 ? Math.hypot(wrapDelta(fx, pad0.x, data.size), wrapDelta(fz, pad0.z, data.size)) : dLake
          const site: ShelterSite = {
            x: fx, z: fz, floor, dirX: ix, dirZ: iz,
            distanceToPad: distPad,
            facing: Math.acos(Math.max(-1, Math.min(1, facingCos))) * 180 / Math.PI,
            rise, wide, tall, offView: 0, inView: true,
          }
          const baseScore = (lk.primary ? 4000 : 0)
            + Math.min(100, rise) * 2.5
            - dLake * 0.6
            - (floor - lk.surface) * 1.4
            - maxClimb * 25
            - maxStepSlope * 80
            - frontCutPoints * 20
            - frontExcess * 35
          if (baseScore <= bestScore) continue
          const cand = shelterPlacement(data, site)
          if (!cand) continue
          // Ensure back wall / pit stays clear of roads and existing caverns.
          if (roadAt(cand.centreX, cand.centreZ) < INSET_CARVE_ROAD_CLEAR + 2) continue
          if (!clearOfExisting(cand.centreX, cand.centreZ)) continue
          const score = baseScore - cand.portal * 6
          if (score <= bestScore) continue
          bestScore = score
          bestPlacement = cand
        }
      }
      if (bestPlacement && lk.primary) break
    }
    return bestPlacement
  }

  return scan(1.05, 34, 2.2, 0.0, 0.36, true)
    ?? scan(1.05, 34, 2.2, 0.25, 0.36, true)
    ?? scan(0.82, 26, 2.6, 0.60, 0.44, true)
    ?? scan(0.82, 26, 3.2, 1.50, 0.55, false)
}

/**
 * Core cliff-shelter & underwater lake-cave pass: on mountainous worlds with a seeded basin
 * (revision 1 and later) and caves on, carve the sheer-face overhang shelter plus 1 to 2 secret
 * submerged granite lake caves before the forest is planted so no tree stands over any carved pit.
 * Revision 0 worlds are never touched: every saved world keeps its ground bit-for-bit.
 */
export const cliffShelterPass: TerrainPass = {
  name: 'cliffShelter',
  run(data: TerrainData): void {
    if (!seededBasin(data) || !data.settings.caves) return
    const frame = sierraBasinFrame(data)
    const caverns: CavernPlacement[] = [...(data.caverns ?? [])]

    // 1. Above-water sheer-face rock shelter on the basin buttress (or best surveyed wall).
    const site = buttressShelterSite(data, frame) ?? surveyCliffShelter(data, frame).site
    if (site) {
      const shelter = shelterPlacement(data, site)
      if (shelter) {
        carveCavern(data, shelter)
        caverns.push(shelter)
      }
    }

    // 2. Secret submerged underwater lake caves along steep underwater drop-off walls (#762).
    const avoid = [
      // Keep clear of the inlet & beaver lodge cove so submerged caves sit along deeper lake walls.
      { x: frame.inlet.x, z: frame.inlet.z, radius: 42 },
      ...[SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => {
        const h = homeIn(frame, g)
        return { x: h.home.x, z: h.home.z, radius: h.home.radius + h.reach + 16 }
      }),
    ]
    const basin: LakeCaveBasin = {
      centre: frame.lake.centre,
      radius: frame.lake.radius,
      waterY: 0,
      padKeepOut: { x: frame.pad.x, z: frame.pad.z, radius: frame.pad.keepOut + 36 },
      avoid,
    }
    const lakeCaves = findUnderwaterLakeCaves(data, basin, caverns, 2)
    for (let i = 0; i < lakeCaves.length; i++) {
      carveCavern(data, lakeCaves[i])
      caverns.push(lakeCaves[i])
    }

    if (caverns.length > (data.caverns?.length ?? 0)) data.caverns = caverns
  },
}
