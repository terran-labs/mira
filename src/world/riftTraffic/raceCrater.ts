import { approach, nearSpur, parkingRadius, type Spur } from './raceApproach'
import { wrapCoord } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import { length2D, phash2 } from '../terrain/noise'

type Point = { x: number; z: number }
type Keep = Point & { radius: number; large?: number }
export interface RaceCrater extends Point {
  radius: number
  floor: number
  dx: number
  dz: number
  hand: number
  natural: boolean
  spur?: Spur
}

export const MAX_RACE_CUT = 40
// The lower line follows the inside wall. The upper part of the turn
// opens into a constant grade above the toe and a long tangent runout.
const RADIUS = 120
const DEPTH = raceWall(29)
const LIMIT = 800
const GRADE = 0.282
const CUT = MAX_RACE_CUT - 0.01 // Reserve float rounding before sealing the grid.
const AXIS_OFFSET = 82
const APRON = 36
const RUN_END = 544
const RUN_EDGE = 64
const FLARE = 5
const CROSS = 0.8660254037844386
const STEP = 6
const HALF = Math.floor(LIMIT / STEP)
const WIDTH = HALF * 2 + 1
function sq(v: number) {
  return v * v
}
const ease = (lo: number, hi: number, v: number) => {
  const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

// Fixed rotations keep ground choices independent of engine trig.
const orient: Point[] = [{ x: 1, z: 0 }]
for (let i = 1; i < 32; i++) {
  const { x, z } = orient[i - 1]
  orient.push({
    x: x * 0.9807852804032304 - z * 0.19509032201612825,
    z: z * 0.9807852804032304 + x * 0.19509032201612825,
  })
}

// Same occupied cells and offsets as craterFieldWithTable. Keep the apron
// around the largest rims and the whole bowl and rim on the middle scale.
function impacts(data: TerrainData) {
  const fields: Keep[] = []
  const { size, layout, settings } = data
  for (let level = 0; level < 2; level++) {
    const count = Math.max(1, Math.floor(size / (level ? 210 : 520) + 0.5)),
      cell = size / count
    const fill = (40 + 190 * settings.craters) * (level ? 1 : 0.6)
    for (let j = 0; j < count; j++)
      for (let i = 0; i < count; i++) {
        const k = phash2(i, j, layout.seeds.spire + 77 + level, count)
        if ((k & 255) > fill) continue
        const x = (i + 0.2 + 0.6 * (((k >>> 8) & 1023) / 1023)) * cell - 91 * level
        const z = (j + 0.2 + 0.6 * (((k >>> 18) & 1023) / 1023)) * cell + 57 * level
        const r = (0.16 + 0.26 * (((k >>> 28) & 15) / 15)) * cell
        fields.push({
          x: wrapCoord(x, size),
          z: wrapCoord(z, size),
          radius: level ? r : r * 1.1,
          large: level ? undefined : r,
        })
      }
  }
  return fields
}

// Mark runs in the survey grid rather than walking every road at every site.
function exclude(mask: Uint8Array, x: number, z: number, radius: number, size: number) {
  for (let dx = x + radius > LIMIT ? x - size : x; dx <= LIMIT + radius; dx += size) {
    if (dx + radius < -LIMIT) continue
    for (let dz = z + radius > LIMIT ? z - size : z; dz <= LIMIT + radius; dz += size) {
      const u = HALF + dx / STEP,
        v = HALF + dz / STEP,
        r = radius / STEP
      for (let row = Math.max(0, Math.floor(v - r)); row <= Math.min(WIDTH - 1, v + r); row++) {
        const a = r * r - sq(row - v)
        if (a <= 0) continue
        const span = Math.sqrt(a),
          base = row * WIDTH
        if (u + span < 0 || u - span >= WIDTH) continue
        mask.fill(1, base + Math.max(0, Math.floor(u - span) + 1), base + Math.min(WIDTH, Math.floor(u + span) + 1))
      }
    }
  }
}

function raceWall(t: number, profile = false) {
  if (t < -14) return 0
  if (t < 0) return 0.0075 * sq(t + 14)
  // Survey against the original, steeper envelope to keep the selected sites stable.
  if (!profile) {
    const a = Math.min(t, 24),
      b = Math.min(5, t - a)
    return 1.47 + a * (0.21 + (1.07 * a) / 48) + 1.28 * b * (1 - b / 10)
  }
  // Ease the wall into a horizontal crest over four standard cells.
  const a = Math.min(20, t),
    b = Math.min(16, t - a)
  return 1.47 + a * (0.21 + (1.07 * a) / 48) + 1.1016666666666666 * b * (1 - b / 32)
}

type Site = Point & { edge: number; score: number; natural?: Keep }
function candidates(data: TerrainData, sea: number, keep: Keep[]) {
  const { size, riftStart: pad, riftTraffic: plan } = data
  if (!pad || !plan) return []
  const mask = new Uint8Array(WIDTH * WIDTH)
  const w = (x: number) => wrapCoord(x, size)
  const block = (q: Point, d: number) => exclude(mask, w(q.x - pad.x), w(q.z - pad.z), d, size)
  for (let i = 0; i < plan.points.length; i += 4) block(plan.points[i], RADIUS + 146)
  for (const road of data.roads) for (let i = 0; i < road.points.length; i += 2) block(road.points[i], RADIUS + 15)
  block(plan.town, RADIUS + 255)
  block(plan.port, RADIUS + 130)
  if (plan.launch) {
    block(plan.launch.origin, RADIUS + 64)
    block(plan.launch.end, RADIUS + 64)
  }
  block(plan.solar, RADIUS + 50)
  block(plan.townPad, RADIUS + 50)
  for (const q of plan.rocks) block(q, RADIUS + 8 + q.radius)
  for (const q of data.caves ?? []) block(q, RADIUS + q.depthBack + q.chamberRadius + 12)
  for (const q of data.caverns ?? []) block({ x: q.centreX, z: q.centreZ }, RADIUS + 8 + q.clearRadius)
  const h = terrain(data)
  const tx = w(plan.town.x - pad.x),
    tz = w(plan.town.z - pad.z),
    distance = length2D(tx, tz)
  const out: Site[] = []
  // Test natural bowls against the same reservations before adding the
  // impacts themselves. Only their inner bank is eligible for reshaping.
  for (const q of keep) {
    if (!q.large || q.large < RADIUS) continue
    const u = w(q.x - pad.x),
      v = w(q.z - pad.z),
      r = length2D(u, v)
    if (r < 300 || r > LIMIT) continue
    const i = HALF + Math.floor(u / STEP + 0.5),
      j = HALF + Math.floor(v / STEP + 0.5)
    if (mask[j * WIDTH + i] || keep.some((p) => p !== q && length2D(w(q.x - p.x), w(q.z - p.z)) < RADIUS + p.radius))
      continue
    out.push({ x: q.x, z: q.z, edge: h(q.x, q.z) + 16, score: 1000 - q.large, natural: q })
  }
  for (const q of keep) block(q, RADIUS + q.radius + 2)
  for (let j = 0; j < WIDTH; j++)
    for (let i = 0; i < WIDTH; i++) {
      if (mask[j * WIDTH + i]) continue
      const u = (i - HALF) * STEP,
        v = (j - HALF) * STEP,
        r = length2D(u, v)
      if (r < 300 || r > LIMIT) continue
      const x = w(pad.x + u),
        z = w(pad.z + v)
      let low = Infinity,
        high = -Infinity,
        sum = 0
      for (let a = 0; a < orient.length; a += 2) {
        const dir = orient[a],
          y = h(x + dir.x * RADIUS, z + dir.z * RADIUS)
        low = Math.min(low, y)
        high = Math.max(high, y)
        sum += y
      }
      if (low < sea + 1 || high - low > 2 * MAX_RACE_CUT) continue
      const centre = h(x, z),
        edge = sum / 16
      if (centre < sea + 1 || edge < sea + 5) continue
      const facing = (tx * u + tz * v) / (distance * r)
      const score =
        high -
        low +
        0.4 * Math.abs(centre - edge) +
        Math.max(0, sea + DEPTH - edge) +
        Math.max(0, -facing) * 8 +
        r * 0.004
      out.push({ x, z, edge, score })
    }
  return out.sort((a, b) => a.score - b.score)
}

function terrain(data: TerrainData) {
  const { size, cell, resolution: n, heights } = data
  const index = (v: number) => Math.floor((wrapCoord(v, size) + size / 2) / cell + 0.5) % (n - 1)
  return (x: number, z: number) => heights[index(z) * n + index(x)]
}

// The entire flight, from the last stretch of rim to the rollout, points
// along the tangent. Check both verges before committing any heights.
const offsets = orient.map((d) => ({
  x: d.x * 0.9951847266721969 - d.z * 0.0980171403295606,
  z: d.z * 0.9951847266721969 + d.x * 0.0980171403295606,
}))
function chooseDirection(
  site: Site,
  data: TerrainData,
  keep: Keep[],
  floor: number,
  h: (x: number, z: number) => number,
  sea: number,
) {
  let best = Infinity,
    pick: (Point & { hand: number }) | undefined

  const { size, resolution: n, cell, roadDist } = data
  const pad = data.riftStart!
  const px = wrapCoord(pad.x - site.x, size),
    pz = wrapCoord(pad.z - site.z, size),
    parking = parkingRadius(data)
  if (length2D(px, pz) < RADIUS + APRON + parking) return
  const index = (v: number) => Math.floor((wrapCoord(v, size) + size / 2) / cell + 0.5) % (n - 1)
  const near = keep
    .map((q) => ({ x: wrapCoord(q.x - site.x, size), z: wrapCoord(q.z - site.z, size), radius: q.radius }))
    .filter((q) => length2D(q.x, q.z) < q.radius + 505)
  // Test 32 bearings, then their half steps. If neither set fits, let
  // entering drivers share the exit and check a narrower clear corridor.
  for (let round = 0; round < 4; round++) {
    const angles = round % 2 === 0 ? orient : offsets,
      width = round < 2 ? 28 : 22
    for (const d of angles) {
      const entry = h(site.x - 149 * d.x, site.z - 149 * d.z)
      if (round < 2 && (entry <= sea + 1 || Math.abs(entry - floor - 19) > 29)) continue
      direction: for (const hand of [-1, 1]) {
        const fx = 0.5 * d.x - CROSS * d.z * hand,
          fz = 0.5 * d.z + CROSS * d.x * hand
        // Reject the whole cut, including the flared shoulder, before
        // grading. Try another bearing instead of denting the run-out.
        const along = px * fx + pz * fz,
          across = hand * (px * fz - pz * fx) - AXIS_OFFSET
        if (
          along > 35 - parking && along < RUN_END + parking &&
          across > -RUN_EDGE - parking && across < RUN_EDGE + FLARE + parking
        ) continue
        for (const q of near) {
          const s = q.x * fx + q.z * fz,
            a = hand * (q.x * fz - q.z * fx) - (AXIS_OFFSET + 4)
          if (sq(s - Math.max(112, Math.min(460, s))) + a * a < sq(q.radius + width + 11)) continue direction
        }

        let cost = Math.min(29, Math.abs(entry - floor - 19))
        for (let s = 108; s <= 475; s += 14) {
          for (let j = -1; j <= 1; j++) {
            // The outer verge fans out for vehicles that release early.
            const a = AXIS_OFFSET + j * width + (j > 0 && s >= 225 ? 9 : 0),
              x = site.x + fx * s + fz * a * hand,
              z = site.z + fz * s - fx * a * hand
            const at = index(z) * n + index(x),
              y = data.heights[at]
            if (y < sea + 1 || roadDist[at] < 22) continue direction
            cost = Math.max(cost, Math.abs(y - floor - (s > 232 ? 26 : 19)))
            if (cost >= best || cost > 38) continue direction
          }
        }

        // Check the uphill face beyond the expected touchdown too.
        for (let ahead = 455; ahead <= 495; ahead += 10) {
          const end = h(site.x + ahead * fx + fz * AXIS_OFFSET * hand, site.z + ahead * fz - fx * AXIS_OFFSET * hand)
          if (end > floor + 59) continue direction
        }
        if (cost < best) {
          best = cost
          pick = { ...d, hand }
        }
      }
    }
    if (best <= 38) return pick
  }
}

// Every candidate shares the same grid spacing. Prepare these offsets only
// once per survey, including when none of the candidate walls will fit.
function surveyWall(cell: number) {
  const points: { x: number; z: number; rise: number }[] = []
  const n = Math.floor(RADIUS / cell)
  for (let j = -n; j <= n; j += 2)
    for (let i = -n; i <= n; i += 2) {
      const r = length2D(i, j) * cell
      if (r <= RADIUS && r >= 46) points.push({ x: i * cell, z: j * cell, rise: raceWall(r - RADIUS + 29) })
    }
  return points
}

// Bound the cut on the actual lattice before writing to it. The floor
// may rise to clear water but the crest must still meet the plain.
function fit(
  wall: ReturnType<typeof surveyWall>,
  data: TerrainData,
  site: Site,
  keep: Keep[],
  sea: number,
  h: (x: number, z: number) => number,
) {
  let low = sea + 2,
    high = Infinity
  for (const point of wall) {
    const y = h(site.x + point.x, site.z + point.z)
    if (y <= sea) return
    const zero = y - point.rise
    low = Math.max(low, zero - MAX_RACE_CUT)
    high = Math.min(high, zero + MAX_RACE_CUT)
    if (low > high) return
  }
  const floor = Math.max(low, Math.min(high, site.edge + 5 - DEPTH))
  const axis = chooseDirection(site, data, keep, floor, h, sea)
  if (!axis) return
  return {
    x: site.x,
    z: site.z,
    radius: RADIUS,
    dx: axis.x,
    dz: axis.z,
    hand: axis.hand,
    floor,
    natural: !!site.natural,
  }
}

/** Clear the rolling line and both ends of the flight even on the far
 * side of the tile. Keep ordinary loose stone on the exterior apron. */
export function onRaceCourse(c: RaceCrater, size: number, x: number, z: number, pad = 0) {
  const a = wrapCoord(x - c.x, size),
    b = wrapCoord(z - c.z, size)
  if (c.spur && nearSpur(c.spur, x, z, size, 21 + pad)) return true
  if (a * a + b * b < sq(c.radius + 5 + pad)) return true
  const u = a * c.dx + b * c.dz,
    v = c.hand * (b * c.dx - a * c.dz)
  const s = 0.5 * u + CROSS * v,
    b0 = CROSS * u - 0.5 * v
  return (
    (Math.abs(u + c.radius) < 32 + pad && Math.abs(v) < 88 + pad) ||
    (s > 38 - pad && s < 545 + pad && Math.abs(b0 - AXIS_OFFSET) < 70 + pad)
  )
}

function grade(data: TerrainData, c: RaceCrater, keep: Keep[], sea: number) {
  const { heights, cell, resolution: n, size } = data
  const { x, z, dx, dz, radius: R, floor } = c
  const edge = R + APRON,
    period = n - 1
  const fx = 0.5 * dx - CROSS * dz * c.hand,
    fz = 0.5 * dz + CROSS * dx * c.hand
  const nearby = keep
    .map((q) => ({ x: wrapCoord(q.x - x, size), z: wrapCoord(q.z - z, size), radius: q.radius }))
    .filter((q) => sq(q.x) + sq(q.z) < sq(570 + q.radius))
  const cx = (x + size / 2) / cell,
    cz = (z + size / 2) / cell,
    m = edge / cell
  const minX = (Math.min(0, fx) * 550 + fz * AXIS_OFFSET * c.hand - 71) / cell,
    maxX = (Math.max(0, fx) * 550 + fz * AXIS_OFFSET * c.hand + 71) / cell
  const minZ = (Math.min(0, fz) * 550 - fx * AXIS_OFFSET * c.hand - 71) / cell,
    maxZ = (Math.max(0, fz) * 550 - fx * AXIS_OFFSET * c.hand + 71) / cell
  const changes: number[] = []
  let lo = sea + 1.1 - floor,
    hi = Infinity
  for (let j = Math.floor(cz + Math.min(-m, minZ)); j <= cz + Math.max(m, maxZ); j++) {
    const row = ((j + period) % period) * n,
      b = (j - cz) * cell
    for (let i = Math.floor(cx + Math.min(-m, minX)); i <= cx + Math.max(m, maxX); i++) {
      const a = (i - cx) * cell
      const s = a * fx + b * fz
      if (
        a * a + b * b > edge * edge &&
        (s <= 35 || s >= RUN_END || Math.abs((a * fz - b * fx) * c.hand - AXIS_OFFSET) > RUN_EDGE + FLARE)
      )
        continue
      const flare = FLARE * ease(180, 250, s),
        across = Math.abs((a * fz - b * fx) * c.hand - AXIS_OFFSET - flare)
      const inStrip = s > 35 && s < RUN_END && across < RUN_EDGE
      if (a * a + b * b > edge * edge && !inStrip) continue
      const k = row + ((i + period) % period),
        old = heights[k],
        r = length2D(a, b)
      if (r <= R && old <= sea) return false
      if (c.natural && r < R - 54) continue
      const u = a * dx + b * dz,
        v = c.hand * (b * dx - a * dz)
      const t = r - R + 29
      const hill = (6 + Math.max(-2, Math.min(3, (old - floor - 18) * 0.11))) * (1 - ease(6, 46, r))
      const launch = u > 0 ? 1 - ease(73, 106, (Math.abs(v) * R) / Math.max(1, r)) : 0
      const bank = raceWall(t)
      const lane = (1 - ease(33 + flare, RUN_EDGE, across)) * ease(38, 70, s) * (1 - ease(479, RUN_END, s))
      const ext = raceWall(2) + GRADE * (Math.min(r, 157) - 93)
      // Retain the high wall before the turn opens, so a car following
      // the bank can pass the exit without rolling onto the ramp.
      const split = launch * (1 - ease(103, 111, r) * ease(29, 54, -v))
      const join = Math.max(split, lane * ease(110, 120, r))
      const crest = bank + join * (ext - bank) * ease(0, 4, t)
      // Keep the cut survey and floor on the original envelope. Roll over
      // only the free crest, never the launch or either entrance.
      let rounding = t > 20 && t < 42 ? (raceWall(t, true) - bank) * (1 - join) * (1 - ease(36, 42, t)) : 0
      const ripple = Math.max(-1, Math.min(1, (old - floor - 18) * 0.07)) * ease(R - 10, R, r) * (1 - launch)
      let y = floor + hill + crest + ripple - 4 * ease(R, edge, r)
      let weight = 1 - ease(R + 5, edge, r)
      if (inStrip) {
        const lip = raceWall(2) + GRADE * 64
        // Round the break in grade. The gentle backslope gives slow cars
        // the same route along the ground that fast ones take through the air.
        const bevel = Math.max(0, Math.min(9, r - 157))
        const straight = lip + GRADE * (Math.min(0, r - 157) + bevel * (1 - bevel / 18))
        const land = lip + 7.05 - 0.017 * (r - 275)
        const path = straight + ease(165, 261, r) * (land - straight)
        rounding *= 1 - lane * ease(107, 113, r)
        y += lane * ease(107, 113, r) * (floor + path - y)
        weight = Math.max(weight, lane)
      }
      if (r > R) {
        if (u < 0 && r < edge) {
          const ramp = (1 - ease(10, 21, Math.abs(u + R + 10 - 0.0031 * v * v))) * (1 - ease(68, 86, Math.abs(v)))
          rounding *= 1 - ramp
          y += ramp * (floor + DEPTH - 4 * ease(0, 64, Math.abs(v)) - y)
          weight += ramp * (1 - weight) * (1 - ease(edge - 5, edge, r))
        }
        // Keep the shoreline blend below the lowest accepted dry lane.
        weight *= ease(sea, sea + 1, old)
        weight *= ease(12, 21, data.roadDist[k])
        for (const q of nearby) {
          if (Math.abs(q.x - a) > q.radius + 9 || Math.abs(q.z - b) > q.radius + 9) continue
          const dist = length2D(a - q.x, b - q.z)
          weight *= ease(q.radius, q.radius + 9, dist)
        }
      }
      if (c.natural) weight *= ease(R - 54, R - 40, r)
      if (!weight) continue
      if (r > R || r < 46) weight = Math.min(weight, CUT / Math.max(0.01, Math.abs(y - old)))
      const next = old + (y + rounding - old) * weight
      lo = Math.max(lo, old - y - CUT / weight)
      hi = Math.min(hi, old - y + CUT / weight)
      if (lo > hi) return false
      changes.push(k, next, weight)
    }
  }
  const offset = Math.min(hi, Math.max(0, lo))
  c.floor += offset
  for (let i = 0; i < changes.length; i += 3) {
    const k = changes[i],
      original = heights[k]
    heights[k] = Math.max(original - CUT, Math.min(original + CUT, changes[i + 1] + changes[i + 2] * offset))
  }
  for (let i = 0; i < n; i++) heights[i * n + period] = heights[i * n]
  heights.set(heights.subarray(0, n), n * period)
  return true
}

export function shapeRaceCrater(data: TerrainData, sea: number) {
  if (!data.riftTraffic || !data.riftStart) return
  let original: Float32Array | undefined
  const wall = surveyWall(data.cell),
    keep = impacts(data),
    h = terrain(data)
  for (const site of candidates(data, sea, keep)) {
    const c: RaceCrater | undefined = fit(wall, data, site, keep, sea, h)
    if (!c) continue
    original ??= data.heights.slice()
    if (!grade(data, c, site.natural ? keep.filter((q) => q !== site.natural) : keep, sea)) continue
    c.spur = approach(data, c, keep, original, sea, CUT)
    if (data.marsRocks)
      data.marsRocks = data.marsRocks.filter(
        (s) =>
          !onRaceCourse(c, data.size, s.x, s.z, s.radius) &&
          length2D(wrapCoord(s.x - c.x, data.size), wrapCoord(s.z - c.z, data.size)) >
            c.radius + 36 + s.radius + data.cell,
      )
    return c
  }
}
