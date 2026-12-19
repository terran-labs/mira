/**
 * Where a Sierra world's lakeside rock shelter goes (#762, the first Alpine overhang).
 *
 * The shelter is a shallow overhang cut into the foot of a granite wall: a dark recess under a lip
 * that reads from across the lake. It sits where a player looks and can drive to:
 *
 *  - on a sheer face (steeper than SHEER_SLOPE) SHELTER_NEAR to SHELTER_FAR metres from the pad,
 *    its mouth facing the pad within FACING_DEGREES;
 *  - with a dry, drivable foot in front (above the lake by FLOOR_ABOVE_LAKE, reachable at the
 *    caves' approach grade, mouthApproach.ts) and a wall rising WALL_RISE metres behind the mouth;
 *  - clear of the pad, every road, every animal home and the lake;
 *  - in plain sight from the opening view's eye and from the pad, with no ground in between.
 *
 * Among the sites that qualify it prefers one in the opening view, then the taller wall, then the
 * nearer to SHELTER_BEST metres. Deterministic: a fixed scan, ties broken by scan order.
 *
 * Pure TypeScript: no three.js, no Rapier.
 */
import type { TerrainData } from '../generate'
import { HeightSampler } from '../sampler'
import type { SierraBasinFrame } from '../sierraBasinFrame'
import { homeIn } from '../sierraFauna/species'
import { SIERRA_DEER_FAMILY } from '../sierraFauna/species'
import { SIERRA_SMALL_GROUPS } from '../sierraFauna/speciesSmall'
import { reachableMouthFloor } from './mouthApproach'

/**
 * No lowered cell nearer a road's centreline than this (m). Same as terrainInsets.ts
 * INSET_CARVE_ROAD_CLEAR on the insets branch (S2); import it from there once that merges.
 */
const INSET_CARVE_ROAD_CLEAR = 23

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
/** Half the opening's horizontal field on desktop (1440 x 900 at a vertical 62 degrees). */
const VIEW_HALF_DEGREES = 43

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

/** Survey a Sierra world for its shelter site. Returns the best site (or null) and the tallies. */
export interface ShelterSurveyOptions { near?: number; far?: number; sheer?: number; rise?: number }

export function surveySierraShelter(data: TerrainData, frame: SierraBasinFrame, opts: ShelterSurveyOptions = {}): ShelterSurvey {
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
      const score = (inView ? 1000 : 0) + Math.min(rise, 120) - Math.abs(distanceToPad - SHELTER_BEST) * 0.3 - offView
      if (score > bestScore) {
        bestScore = score
        best = { x: fx, z: fz, floor, dirX: ix, dirZ: iz, distanceToPad, facing: Math.acos(facingCos) * 180 / Math.PI, rise, offView, inView }
      }
    }
  }
  return { site: best, scanned, rejected, qualifying }
}
