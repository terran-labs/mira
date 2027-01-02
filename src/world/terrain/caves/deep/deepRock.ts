/**
 * The rock of a great cave (#1999): vaults, passages and shafts cut out of the hill, and the ledges, ramps and columns left
 * standing in them. Positive in rock and negative in air, metres near the surface, like the rest of the caves' field.
 *
 * Walls are laid in beds, as lava flows lie: each bed stands out or back from the next by up to a metre and a half, so a wall has
 * brows and ledges instead of one smooth curve. Nothing of this reaches the ways a driver follows.
 */
import { smoothstep } from '../../noise'
import { fbm3, noise3, smoothMax, smoothMin } from '../field'
import { type DeepPlan, VAULT, deepLaneDistance, makePlace, placeAt, vaultAtLeast, vaultPlan } from './deepPlan'

/** How far off a vault's wall still moves the rock's surface, metres. */
const VAULT_NEAR = 12
/** The air a driver needs over every way, as in cavernShape.ts: half width and height of the clear lane, and a margin round it. */
const LANE_HALF = 1.65, LANE_TOP = 3.15, LANE_AIR = 0.5
/** How thick a bed of rock is in the halls and in the passages, metres, and how far it stands out. */
const BED_HALL = 3.7, BED_TUBE = 2.3, OUT_HALL = 1.5, OUT_TUBE = 0.45
const TUBE = 2.5
/** The shelves behind a fall run this far from its middle, metres. */
const SHELF_REACH = 22
/** The slot a fall comes out of: its bed lies this far under the fall's lip, and it is so high over that and reaches so far behind the fall's foot, metres. */
export const THROAT = { bed: 0.5, high: 3, deep: 16 } as const
const MAX_VAULTS = 8, MAX_COLUMNS = 4

const at = makePlace()
const vaultD = new Float64Array(MAX_VAULTS), vaultP = new Float64Array(MAX_VAULTS), vaultBase = new Float64Array(MAX_VAULTS), vaultHigh = new Float64Array(MAX_VAULTS), vaultScale = new Float64Array(MAX_VAULTS)
const columnS = new Float64Array(MAX_COLUMNS), columnT = new Float64Array(MAX_COLUMNS), columnR = new Float64Array(MAX_COLUMNS), columnFoot = new Float64Array(MAX_COLUMNS), columnHead = new Float64Array(MAX_COLUMNS), columnSeed = new Int32Array(MAX_COLUMNS)
/** The wall behind a fall with shelves: how much a place belongs to it, and the heights of the shelves. */
let shelfShare = 0, shelves: readonly number[] = []
/** The slot of the nearest fall: half its width, this column's place across it and behind the fall's foot, and its bed. No slot near: a half width of 0. */
let throatHalf = 0, throatA = 0, throatB = 0, throatBed = 0, throatSill = Infinity
let vaults = 0, columns = 0, lastPlan: DeepPlan | null = null, lastS = NaN, lastT = NaN, lastSeed = 0, lane = NaN, hallness = 0, shaftOff = Infinity, shaftR = 0, shaftFlare = 0, shaftFrom = 0

/** Everything that holds for a whole column of the field. Kept until another column is asked. */
function openColumn(plan: DeepPlan, seed: number, s: number, t: number): void {
  if (plan === lastPlan && s === lastS && t === lastT && seed === lastSeed) return
  lastPlan = plan; lastS = s; lastT = t; lastSeed = seed
  const p = placeAt(plan, s, t)
  at.plan = p.plan; at.hall = p.hall; at.base = p.base; at.rock = p.rock; at.rockEdge = p.rockEdge; at.tubes = p.tubes
  for (let i = 0; i < 4 * p.tubes; i++) at.tube[i] = p.tube[i]
  lane = NaN; vaults = 0; columns = 0; shaftOff = Infinity; shelfShare = 0; throatHalf = 0
  for (const k of plan.falls) {
    const ds = s - k.s, dt = t - k.t, a = Math.abs(ds * k.dirS + dt * k.dirT), b = ds * k.dirT - dt * k.dirS, half = k.width / 2 + 0.6
    if (a < half + 6 && b > -2 && b < THROAT.deep + 7) { throatHalf = half; throatA = a; throatB = b; throatBed = k.lip - THROAT.bed; throatSill = k.sill ?? Infinity }
  }
  for (const k of plan.falls) if (k.shelves) {
    const ds = s - k.s, dt = t - k.t, share = smoothstep(SHELF_REACH, SHELF_REACH - 6, Math.hypot(ds, dt)) * smoothstep(k.width / 2 + 10, k.width / 2, Math.abs(ds * k.dirS + dt * k.dirT) + 4 * noise3(s * 0.13, 1.5, t * 0.13, seed + 641))
    if (share > shelfShare) { shelfShare = share; shelves = k.shelves }
  }
  hallness = smoothstep(5, -4, at.hall)
  for (let h = 0; h < plan.halls.length; h++) {
    const hall = plan.halls[h]
    for (const v of hall.vaults) {
      if (vaultAtLeast(v, s, t) > VAULT_NEAR) continue
      const d = vaultPlan(v, s, t)
      if (d > VAULT_NEAR || vaults >= MAX_VAULTS) continue
      const size = Math.min(v.long, v.wide), p = Math.max(0, 1 + d / size)
      vaultD[vaults] = d; vaultP[vaults] = p * p * p; vaultBase[vaults] = v.base; vaultHigh[vaults] = 1 / (v.top - v.base); vaultScale[vaults++] = Math.min(size, v.top - v.base)
    }
    for (let i = 0; i < hall.columns.length; i++) {
      const k = hall.columns[i], off = Math.hypot(s - k.s, t - k.t)
      if (off > k.radius * 3 + 5 || columns >= MAX_COLUMNS) continue
      columnS[columns] = s - k.s; columnT[columns] = t - k.t; columnR[columns] = k.radius; columnFoot[columns] = hall.floor; columnHead[columns] = Math.max(...hall.vaults.filter(v => vaultPlan(v, k.s, k.t) < 0).map(v => v.top)); columnSeed[columns++] = seed + 91 * i + 17 * h
    }
  }
  for (const k of plan.shafts) {
    const off = Math.hypot(s - k.s, t - k.t)
    if (off < k.radius + k.flare + 10 && off < shaftOff) { shaftOff = off; shaftR = k.radius; shaftFlare = k.flare; shaftFrom = k.from }
  }
}

const hash = (i: number, seed: number): number => { let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(seed, 0xc2b2ae35); h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); return ((h ^ (h >>> 13)) >>> 0) / 4294967295 }
/** How far the bed at this height stands out, -1 to 1: flat over most of the bed and turning fast to the next. The beds dip gently, and a bed comes and goes along the wall. */
function beds(s: number, t: number, y: number, thick: number, seed: number): number {
  const v = (y + 0.045 * s - 0.03 * t + 0.9 * noise3(s * 0.045, y * 0.05, t * 0.045, seed + 401)) / thick, i = Math.floor(v), f = v - i
  const a = hash(i, seed) * 2 - 1, b = hash(i + 1, seed) * 2 - 1, turn = smoothstep(0.66, 1, f)
  return (a + (b - a) * turn) * (0.55 + 0.45 * noise3(s * 0.07, i * 3.1, t * 0.07, seed + 77))
}

/**
 * Shelves in the wall behind a fall: back above each, and out again towards the next, -1 to 1. None beyond the last. They run
 * askew, each in its own way, and every few metres one is broken away: three even ones looked like rails.
 */
function shelf(s: number, t: number, y: number, seed: number): number {
  const askew = 1.5 * noise3(s * 0.09, y * 0.16, t * 0.09, seed + 613) + 0.5 * noise3(s * 0.31, y * 0.16, t * 0.31, seed + 617)
  const h = y + askew
  for (let i = shelves.length - 1; i >= 0; i--) if (h >= shelves[i]) {
    const next = i + 1 < shelves.length ? shelves[i + 1] : shelves[i] + 3, u = (h - shelves[i]) / (next - shelves[i])
    if (i + 1 === shelves.length && u > 1) return 0
    const whole = smoothstep(-0.55, 0.1, noise3(s * 0.17, 5.3 * i, t * 0.17, seed + 631))
    return (-smoothstep(0, 0.12, u) + 2 * smoothstep(0.3, 1, Math.min(1, u))) * (0.25 + 0.75 * whole)
  }
  return smoothstep(shelves[0] - 3, shelves[0], h)
}

/** The relief of a wall: broad swells, beds and a hand's breadth of roughness. */
function relief(s: number, t: number, y: number, seed: number): number {
  const broad = fbm3(s * 0.05, y * 0.06, t * 0.05, seed, 3) * (1.1 + 2.4 * hallness)
  const thick = BED_TUBE + (BED_HALL - BED_TUBE) * (hallness > 0.5 ? 1 : 0), out = OUT_TUBE + (OUT_HALL - OUT_TUBE) * hallness
  const own = shelfShare < 1 ? beds(s, t, y, thick, seed) : 0, bed = shelfShare > 0 ? own + (shelf(s, t, y, seed) - own) * shelfShare : own
  return broad * (1 - 0.6 * shelfShare) + out * bed + 0.34 * noise3(s * 0.33, y * 0.33, t * 0.33, seed + 977)
}

/** To the slot a fall comes out of, 1000 where none is near: an arch on a level bed, lower and narrower towards its back. */
function throat(s: number, t: number, y: number, seed: number): number {
  if (throatHalf === 0 || y > throatBed + THROAT.high + 7 || y < throatBed - 7) return 1e3
  const far = Math.max(0, throatB / THROAT.deep), half = throatHalf * (1 - 0.3 * far), high = THROAT.high * (1 - 0.35 * far), up = (y - throatBed) / high
  const arch = up <= 0 ? throatA - half : (Math.pow(Math.pow(throatA / half, TUBE) + Math.pow(up, TUBE), 1 / TUBE) - 1) * high
  return Math.max(up > 0.3 ? arch + 0.3 * noise3(s * 0.5, y * 0.6, t * 0.5, seed + 701) : arch, throatBed - y, throatB - THROAT.deep, 4 - throatB)
}

/**
 * The lip of rock a fall runs out over, positive in rock: the slot's bed goes on into the hall and hangs there like a broken shelf,
 * thicker towards the wall. Out of a bare slot the water began in mid air.
 */
function sill(s: number, t: number, y: number, seed: number): number {
  if (throatHalf === 0 || throatSill === Infinity || y > throatBed + 2 || y < throatBed - 9) return -1e3
  const under = throatBed - y, rough = noise3(s * 0.21, y * 0.2, t * 0.21, seed + 733), chips = noise3(s * 0.7, y * 0.6, t * 0.7, seed + 739), out = throatB - throatSill
  // In beds like the wall it comes out of, each lower one further back, and wider with every metre towards the wall: a block with even sides looked let in.
  const bed = beds(s, t, y, 1.5, seed + 9), front = out - 0.75 * Math.max(0, under - 0.5) + 1.1 * rough + 0.7 * bed + 0.3 * chips
  const side = throatHalf + 1.2 - throatA + 0.9 * Math.max(0, out) - 0.9 * Math.max(0, under - 0.5) + 1.3 * rough + 0.6 * bed + 0.3 * chips
  return Math.min(front, side, under)
}

/** The cavity of a great cave at a height over the column (s, t). The hill is cut with it by the caller. */
export function deepCavity(plan: DeepPlan, seed: number, s: number, t: number, y: number): number {
  openColumn(plan, seed, s, t)
  let air = 1e3
  for (let i = 0; i < vaults; i++) {
    const up = (y - vaultBase[i]) * vaultHigh[i]
    const d = up <= 0 ? vaultD[i] : (Math.pow(vaultP[i] + up * up * up, 1 / VAULT) - 1) * vaultScale[i]
    air = air > 900 ? d : smoothMin(air, d, 4)
  }
  for (let i = 0; i < at.tubes; i++) {
    const off = at.tube[4 * i], half = at.tube[4 * i + 1], up = (y - at.tube[4 * i + 3]) / at.tube[4 * i + 2]
    const d = up <= 0 ? off - half : (Math.pow(Math.pow(off / half, TUBE) + Math.pow(up, TUBE), 1 / TUBE) - 1) * Math.min(half, at.tube[4 * i + 2])
    air = air > 900 ? d : smoothMin(air, d, 2.4)
  }
  if (shaftOff < Infinity) {
    // It opens like a bell into the vault, and its wall is worn into a few wide flutes.
    const wide = shaftR + shaftFlare * (1 - smoothstep(shaftFrom - 2, shaftFrom + 11, y))
    air = smoothMin(air, smoothMax(shaftOff - wide, shaftFrom - y, 2), 3)
  }
  const onRock = at.rockEdge < 0 && y >= at.rock - 0.01, floor = onRock && at.rock > at.base ? at.rock : at.base
  const under = at.base - y, slot = throat(s, t, y, seed)
  if (air > 7 && under < -7 && at.rockEdge > 4) return air < slot ? air : slot
  let cavity = air
  if (air < 7 && air > -7 && y > floor + 0.2) {
    // Smooth under the wheels, and near a ledge's top its edge stays the line it was given.
    let lift = smoothstep(0.2, 2.6, y - floor)
    if (at.rockEdge > -3 && at.rockEdge < 3) lift *= smoothstep(0.1, 1.5, Math.abs(y - at.rock))
    if (lift > 0) {
      const rough = air + lift * relief(s, t, y, seed)
      if (rough > air) {
        // Rock may only swell in beside the ways, never over them.
        if (lane !== lane) lane = deepLaneDistance(plan, s, t, LANE_HALF)
        const side = lane - LANE_HALF - LANE_AIR, over = y - floor - LANE_TOP - LANE_AIR, room = side > over ? side : over
        cavity = rough > room ? (air > room ? air : room) : rough
      } else cavity = rough
    }
  }
  if (slot < 5) cavity = smoothMin(cavity, slot, 0.6)
  const shelfRock = sill(s, t, y, seed)
  if (shelfRock > -4) cavity = smoothMax(cavity, shelfRock, 0.5)
  for (let i = 0; i < columns; i++) {
    const u = Math.max(0, Math.min(1, (y - columnFoot[i]) / (columnHead[i] - columnFoot[i]))), e = Math.abs(2 * u - 1), flare = e * e * e * e
    // Three stems grown into one, each askew in its own way and as thick as it likes at each height. One round stem with the beds round it looked turned on a lathe.
    const R = columnR[i], own = columnSeed[i], turn = 6.283 * hash(1, own), rough = R * (0.5 * fbm3(s * 0.17, y * 0.13, t * 0.17, own, 3) + 0.16 * noise3(s * 0.62, y * 0.5, t * 0.62, own + 7))
    let stem = -1e3
    for (let k = 0; k < 3; k++) {
      const a = turn + 2.1 * k + 0.7 * hash(k + 2, own), out = R * (0.45 + 0.35 * flare), sway = 0.5 * R
      const ds = columnS[i] - out * Math.cos(a) - sway * noise3(1.7 + 9 * k, y * 0.06, 4.1, own), dt = columnT[i] - out * Math.sin(a) - sway * noise3(8.3 + 9 * k, y * 0.06, 2.9, own)
      const r = R * ((k === 0 ? 0.72 : 0.56) + 0.75 * flare + 0.22 * noise3(5.3 * k, y * 0.11, 0.7, own + 31))
      const d = r - Math.hypot(ds, dt)
      stem = stem < -900 ? d : smoothMax(stem, d, 1.1)
    }
    // The hall's own beds go on through it. Each stands out on one side and is broken off on the other: whole rings looked turned.
    const broken = smoothstep(-0.35, 0.25, noise3(s * 0.34, y * 0.27, t * 0.34, own + 53)), bed = R * 0.26 * beds(s, t, y, BED_HALL * 0.62, seed) * (0.25 + broken)
    cavity = smoothMax(cavity, stem + rough + (stem > -6 ? bed : 0), 1.1)
  }
  if (at.rockEdge < 4 && y < at.rock + 2) {
    const top = at.rock - y
    // The face of a ledge is a wall like the others, but its brow stays clean and whole.
    const face = smoothstep(0.3, 2.2, top) * smoothstep(0.1, 2.5, y - at.base)
    const side = -at.rockEdge + (face > 0 && at.rockEdge > -4 ? face * (0.9 * fbm3(s * 0.09, y * 0.1, t * 0.09, seed + 59, 3) + 0.7 * beds(s, t, y, BED_TUBE, seed + 5) - 0.35) : 0)
    cavity = smoothMax(cavity, side < top ? side : top, 0.5)
  }
  return under > cavity ? under : cavity
}

/** Rock this far over a room or under a floor is out of reach of all that shapes its walls, metres. */
const CLEAR_OF = 12
/**
 * The height above which a column holds nothing but the hill: no room, no fall's slot and no roughness of a wall comes near. Most of a
 * column lies there. Infinity by a shaft, which goes up into the open.
 */
export function deepTop(plan: DeepPlan, seed: number, s: number, t: number): number {
  openColumn(plan, seed, s, t)
  if (shaftOff < Infinity) return Infinity
  let top = throatHalf > 0 ? throatBed + THROAT.high + CLEAR_OF : -Infinity
  for (let i = 0; i < vaults; i++) { const high = 1 / vaultHigh[i]; top = Math.max(top, vaultBase[i] + high + CLEAR_OF * high / vaultScale[i]) }
  for (let i = 0; i < at.tubes; i++) { const half = at.tube[4 * i + 1], high = at.tube[4 * i + 2]; top = Math.max(top, at.tube[4 * i + 3] + high + CLEAR_OF * high / Math.min(half, high)) }
  return top
}
/** The height under which a column is rock to the bottom, further from any floor than `CLEAR_OF`. */
export function deepBed(plan: DeepPlan, seed: number, s: number, t: number): number { openColumn(plan, seed, s, t); return at.base - CLEAR_OF }
