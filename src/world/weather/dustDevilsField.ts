/**
 * Where Mars's dust devils are (issue 486, Phase 2): a pure function of the world's seed, its
 * terrain, the wind's heading and the shared room clock, so every player in a room who stands in
 * the same place sees the same devils at the same moment.
 *
 * The plains are cut into square cells (`DEVIL.cell` metres; on a wrapping world a whole number of
 * them span the wrap). Each cell keeps one devil at a time. Its life runs `DEVIL.life` seconds,
 * staggered from cell to cell, and the next is born somewhere else in the cell as the last dies
 * away. A devil is born on fairly level ground above any sea, takes the wind's heading at its
 * birth and drifts along it at a walking pace, meandering a little, and leans downwind. It thins
 * away early if it wanders onto a steep slope or a crater wall.
 *
 * Nothing here moves anything: devils have no collider and no force. The one thing that depends
 * on the viewer is `clear`: a devil thins out as it comes close to the local player, so one never
 * stands on top of them. That fade is applied on each client to its own player and does not
 * change where the devil is for anyone else.
 */

import { wrapDelta } from '../../../shared/wrap'

/** Fixed rules of the field. The look and the count are on the registry (dustDevils.ts). */
export const DEVIL = {
  /** Side of a cell, metres. One devil lives in each at a time. Mars wraps every 2048 m, so it
   * has 16 cells; the nearest `max` of them are drawn. */
  cell: 520,
  /** A devil is born within this share of its cell's middle, so neighbours keep apart. */
  inner: 0.7,
  /** Seconds a devil lives, from first wisp to last. */
  life: 240,
  /** Seconds it takes to grow from nothing, and to die away. */
  fadeIn: 40,
  fadeOut: 50,
  /** Drift along the wind, metres per second. */
  driftMin: 0.8,
  driftMax: 2.4,
  /** Side to side wander: amplitude in metres and period in seconds. */
  meander: 30,
  meanderPeriod: 70,
  /** Column height, metres (log uniform between them). */
  heightMin: 60,
  heightMax: 320,
  /** Column radius at the foot, metres: thin against its height. */
  radiusMin: 2.5,
  radiusMax: 8,
  /** Lean: horizontal offset of the top per metre of height, downwind. */
  leanMin: 0.08,
  leanMax: 0.32,
  /** Ground slope (rise over run) a devil may be born on, and over which it dies away. Mars's
   * shield volcano leaves about a third of its ground under the first; its flanks and crater
   * walls are well over the last. */
  bornSlope: 0.16,
  slopeFadeLo: 0.22,
  slopeFadeHi: 0.34,
  /** Metres over which the slope is measured at the foot. */
  slopeSpan: 8,
  /** It must stand this far above the sea to be born, and dies away below it. */
  seaClear: 2,
  /** Tries for a level birth place in a cell before the cell stays empty this life. */
  attempts: 6,
  /** Horizontal metres from the local player inside which a devil is gone, and beyond which it is whole. */
  clearIn: 30,
  clearOut: 70,
  /** Reach of the field from the camera: devils fade out from `fadeShare` of it to all of it. */
  fadeShare: 0.75,
  /** The last devil drawn fades out as the next nearest comes within this many metres of its
   * distance, so when two swap places at the edge of the count neither appears or vanishes. */
  rankFade: 150,
} as const

/** One devil as drawn this moment. */
export interface Devil {
  /** Stable for the devil's life: its cell and generation. */
  id: number
  /** Foot, in the world image nearest the camera. y is the ground there. */
  x: number
  y: number
  z: number
  height: number
  radius: number
  lean: number
  /** Downwind unit direction on the ground. */
  dirX: number
  dirZ: number
  /** Ground slope at the foot (dy/dx, dy/dz), so the collar can lie along it. */
  slopeX: number
  slopeZ: number
  /** 0 to 1: its life's envelope, the ground under it, its distance and the player's clearance. */
  alpha: number
  /** 0 to 1, stable for its life: picks its spin, streaks and wobble. */
  seed: number
  /** Seconds since its birth. */
  age: number
}

export interface DevilTerrain {
  heightAt(x: number, z: number): number
  readonly wrapSize?: number
}

export interface DevilQuery {
  seed: number
  /** Shared room clock, seconds. */
  time: number
  /** Camera, flat world position. */
  camX: number
  camZ: number
  /** How far devils are drawn, metres. */
  range: number
  /** At most this many, nearest first. */
  max: number
  /** Sea or lava level. */
  sea: number
  /** The wind's heading, radians, at a moment of the shared clock (wind.ts windHeading). */
  heading: (t: number) => number
  /** The local player's flat position, for `clear`. */
  playerX?: number
  playerZ?: number
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/** A 32 bit integer hash of up to five integers, as a float in [0, 1). */
export function hash01(a: number, b: number, c: number, d: number, e: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35) ^ Math.imul(d | 0, 0x27d4eb2d) ^ Math.imul(e | 0, 0x165667b1)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

/** Ground slope (rise over run) at a point, and its gradient. */
export function slopeAt(terrain: DevilTerrain, x: number, z: number, out: { gx: number; gz: number; slope: number; y: number }) {
  const s = DEVIL.slopeSpan * 0.5
  const hx0 = terrain.heightAt(x - s, z), hx1 = terrain.heightAt(x + s, z)
  const hz0 = terrain.heightAt(x, z - s), hz1 = terrain.heightAt(x, z + s)
  out.gx = (hx1 - hx0) / (2 * s)
  out.gz = (hz1 - hz0) / (2 * s)
  out.slope = Math.hypot(out.gx, out.gz)
  out.y = terrain.heightAt(x, z)
  if (!Number.isFinite(out.gx) || !Number.isFinite(out.gz) || !Number.isFinite(out.y)) { out.gx = 0; out.gz = 0; out.slope = Infinity; out.y = NaN }
  return out
}

/** Cells along one side of the wrap (0 on a world that does not wrap), and their side. */
function cellsOf(terrain: DevilTerrain): { n: number; side: number } {
  const wrap = terrain.wrapSize ?? 0
  if (!(wrap > 0) || !Number.isFinite(wrap)) return { n: 0, side: DEVIL.cell }
  const n = Math.max(1, Math.round(wrap / DEVIL.cell))
  return { n, side: wrap / n }
}

const mod = (a: number, n: number) => ((a % n) + n) % n
const probe = { gx: 0, gz: 0, slope: 0, y: 0 }

/**
 * The devils within `q.range` of the camera at `q.time`, nearest first, at most `q.max`, written
 * into `out` (reused). Returns how many.
 */
export function devilsNear(terrain: DevilTerrain, q: DevilQuery, out: Devil[]): number {
  out.length = 0
  if (!(q.max > 0) || !(q.range > 0) || !Number.isFinite(q.time) || !Number.isFinite(q.camX) || !Number.isFinite(q.camZ)) return 0
  const { n, side } = cellsOf(terrain)
  const i0 = Math.floor((q.camX - q.range) / side), i1 = Math.floor((q.camX + q.range) / side)
  const j0 = Math.floor((q.camZ - q.range) / side), j1 = Math.floor((q.camZ + q.range) / side)
  const seed = q.seed | 0
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    // On a wrapping world a cell's devil is the same in every image of the cell.
    const ci = n ? mod(i, n) : i, cj = n ? mod(j, n) : j
    const phase = hash01(ci, cj, seed, 1, 0)
    const g = Math.floor(q.time / DEVIL.life + phase)
    const birth = (g - phase) * DEVIL.life
    const age = q.time - birth
    // A level birth place above the sea, or none this life.
    let bx = NaN, bz = NaN
    for (let k = 0; k < DEVIL.attempts; k++) {
      const u = hash01(ci, cj, seed, g, 10 + k * 2), v = hash01(ci, cj, seed, g, 11 + k * 2)
      const x = (i + 0.5 + (u - 0.5) * DEVIL.inner) * side, z = (j + 0.5 + (v - 0.5) * DEVIL.inner) * side
      slopeAt(terrain, x, z, probe)
      if (probe.slope <= DEVIL.bornSlope && probe.y > q.sea + DEVIL.seaClear) { bx = x; bz = z; break }
    }
    if (!Number.isFinite(bx)) continue
    const s0 = hash01(ci, cj, seed, g, 1), s1 = hash01(ci, cj, seed, g, 2), s2 = hash01(ci, cj, seed, g, 3)
    const s3 = hash01(ci, cj, seed, g, 4), s4 = hash01(ci, cj, seed, g, 5), s5 = hash01(ci, cj, seed, g, 6)
    let a = q.heading(birth)
    if (!Number.isFinite(a)) a = 0
    const dirX = Math.cos(a), dirZ = Math.sin(a)
    const drift = DEVIL.driftMin + (DEVIL.driftMax - DEVIL.driftMin) * s0
    const wander = DEVIL.meander * (0.5 + s1) * Math.sin((2 * Math.PI * age) / (DEVIL.meanderPeriod * (0.7 + 0.6 * s2)) + s3 * 6.283)
    const x = bx + dirX * drift * age - dirZ * wander
    const z = bz + dirZ * drift * age + dirX * wander
    const dx = x - q.camX, dz = z - q.camZ
    const dist = Math.hypot(dx, dz)
    if (dist > q.range) continue
    slopeAt(terrain, x, z, probe)
    if (!Number.isFinite(probe.y)) continue
    const life = smooth(0, DEVIL.fadeIn, age) * (1 - smooth(DEVIL.life - DEVIL.fadeOut, DEVIL.life, age))
    const ground = (1 - smooth(DEVIL.slopeFadeLo, DEVIL.slopeFadeHi, probe.slope)) * smooth(q.sea, q.sea + DEVIL.seaClear, probe.y)
    const reach = 1 - smooth(q.range * DEVIL.fadeShare, q.range, dist)
    const wrap = terrain.wrapSize ?? 0
    const wrapActive = n > 0 && wrap > 0
    const hasPlayer = q.playerX !== undefined && q.playerZ !== undefined && Number.isFinite(q.playerX) && Number.isFinite(q.playerZ)
    const pdx = hasPlayer ? (wrapActive ? wrapDelta(x, q.playerX!, wrap) : q.playerX! - x) : 0
    const pdz = hasPlayer ? (wrapActive ? wrapDelta(z, q.playerZ!, wrap) : q.playerZ! - z) : 0
    const clear = !hasPlayer ? 1 : smooth(DEVIL.clearIn, DEVIL.clearOut, Math.hypot(pdx, pdz))
    const alpha = life * ground * reach * clear
    if (!(alpha > 0.001)) continue
    const height = DEVIL.heightMin * Math.pow(DEVIL.heightMax / DEVIL.heightMin, s4)
    const radius = Math.min(DEVIL.radiusMax, Math.max(DEVIL.radiusMin, DEVIL.radiusMin + (DEVIL.radiusMax - DEVIL.radiusMin) * (0.35 * s5 + 0.65 * (height - DEVIL.heightMin) / (DEVIL.heightMax - DEVIL.heightMin))))
    const lean = DEVIL.leanMin + (DEVIL.leanMax - DEVIL.leanMin) * s2
    out.push({
      id: (Math.imul(ci, 73856093) ^ Math.imul(cj, 19349663) ^ Math.imul(g, 83492791)) >>> 0,
      x, y: probe.y, z, height, radius, lean, dirX, dirZ, slopeX: probe.gx, slopeZ: probe.gz,
      alpha, seed: s3, age,
    })
  }
  const dist = (d: Devil) => Math.hypot(d.x - q.camX, d.z - q.camZ)
  out.sort((p, r) => dist(p) - dist(r))
  if (out.length > q.max) {
    // The cap, without a pop: the last drawn thins out as the first left out closes on it, by as
    // much as that one is itself standing (a newcomer just born or just in reach dims nothing).
    const last = out[q.max - 1], next = out[q.max], gap = dist(next) - dist(last)
    last.alpha *= 1 - (1 - smooth(0, DEVIL.rankFade, gap)) * smooth(0, 0.1, next.alpha)
    out.length = q.max
  }
  return out.length
}
