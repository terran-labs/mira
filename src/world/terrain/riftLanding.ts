/** Floor views for a first arrival (#1097). Keep the existing base and pad intact. */
import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { drain } from '../../core/sliced'
import { laneDrives, standsLevel } from '../architecture/siteFootprint'
import { curveParam } from '../curveParam'
import { SKY_PRESETS } from '../sky/presets'
import { DEFAULT_LATITUDE, solarCoordinates, SUMMER_DECLINATION, sunDirection } from '../sky/skyMath'
import { slotsWithin } from './arrivalSlots'
import { arrivalEyeHeight, arrivalWaterNear, readArrivalView } from './arrivalView'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { layMarsSites } from './marsSites'
import { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { hasMarsOceans } from './settings'
import { baseParts, designedArrival, HUMAN_CLEAR_RADIUS, SPAWN_CLEARANCE, type SpawnSpot } from './spawn'

const rad = Math.PI / 180
const directions = Array.from({ length: 24 }, (_, i) => [Math.sin(i * 7.5 * rad), Math.cos(i * 7.5 * rad)])
const shoulders = [45, 40, 50].map(a => [Math.cos(a * rad), Math.sin(a * rad)])
const bearing = (degrees: number) => [Math.cos(degrees * rad), Math.sin(degrees * rad)]
const lane = 5
const centre = Array.from({ length: 21 }, (_, i) => bearing(i / 2 - lane))
// Half-degree bins on each side of the lane, within a common 30 degree view.
const maxTurn = 12
const outer = 21 + maxTurn
const edges = Array.from({ length: outer * 4 }, (_, i) => bearing(i / 2 + 0.25 - outer))
type View = SpawnSpot & { score: number; distance: number }

export type RiftStart = SpawnSpot & { axis: number; beside: { x: number; z: number }[] }

// The triangular grid has a 7/3 m pitch. Its squared distances are whole
// multiples of 1/9 m². Recover that integer after rotation and wrapping so
// different trig rounding cannot move a driver to a different row.
export function riftSlotsOverlap(dx: number, dz: number): boolean {
  return Math.round(9 * (dx * dx + dz * dz)) < 9 * HUMAN_CLEAR_RADIUS ** 2
}

// Evaluate the recipe's opening sky. A clock change in an occupied room must never move the start.
function facesSun(p: SpawnSpot, size: number): boolean {
  const sky = { longitude: 0, latitude: 0 }
  solarCoordinates(p.x, p.z, size, 1, DEFAULT_LATITUDE, sky)
  const hour = SKY_PRESETS['Mars blue']['sun.timeOfDay'] + sky.longitude * 12 / Math.PI
  const [x, y, z] = sunDirection(hour, sky.latitude / rad, 0, undefined, SUMMER_DECLINATION)
  return y > 0 && y < 0.45 && -x * Math.sin(p.heading) - z * Math.cos(p.heading) > 0.94 * Math.hypot(x, z)
}

/** Terrain worker only. Return the same ordered places to every arrival in this world. */
export function riftLanding(data: TerrainData, sea: number): RiftStart | undefined {
  return surveyRift(data, sea)?.start
}

export function surveyRift(data: TerrainData, sea: number) {
  if (!hasMarsOceans(data.settings) || data.shaped || data.built?.length) return
  const s = new HeightSampler(data), pad = designedArrival(s), parts = data.spaceBases?.length ? baseParts(s) : []
  const { size, cell, heights, resolution } = data, period = resolution - 1, mask = period - 1
  const inv = 1 / cell, half = size / 2
  // HeightSampler's two collider triangles on a sealed grid. These finite
  // probes share one immutable heightfield. Wrap indices for power of two
  // periods and let the sampler handle other world sizes.
  function h(x: number, z: number) {
    if (period & mask) return s.heightAt(x, z)
    const u = (x + half) * inv, v = (z + half) * inv
    const i = Math.floor(u), j = Math.floor(v), fx = u - i, fz = v - j
    const k = (j & mask) * resolution + (i & mask)
    const right = heights[k + 1], up = heights[k + resolution]
    if (fx + fz <= 1) {
      const low = heights[k]
      return low + (right - low) * fx + (up - low) * fz
    }
    const high = heights[k + resolution + 1]
    return high + (up - high) * (1 - fx) + (right - high) * (1 - fz)
  }
  const busy = structuralOccupancy(data)
  const stones = (data.settings.marsButtes ?? 1) > 0 ? drain(layMarsSites(data, s)) : []
  for (const r of [...stones, ...data.marsRocks ?? []]) {
    busy.register({ category: 'stone', x: r.x, z: r.z, radius: r.radius, clearance: 0 })
  }
  const dry = (x: number, z: number) => h(x, z) > lavaSurfaceAt(data.lava, wrapCoord(x, size), wrapCoord(z, size), sea) + 0.5
  const radius = size / (2 * Math.sqrt(Math.PI) * curveParam.value)
  const eye = arrivalEyeHeight.value
  // Height required for a given elevation on the curved world. Precompute the two ray profiles.
  const rise = (angle: number, d: number, y: number) => {
    const t = d / radius, k = Math.cos(t) - Math.tan(angle * rad) * Math.sin(t)
    return Number.isFinite(radius) ? (radius + y + eye) / k - radius : y + eye + d * Math.tan(angle * rad)
  }
  const ceiling = Array.from({ length: 251 }, (_, d) => {
    const b = rise(12, d, 0)
    return { b, m: rise(12, d, 1) - b }
  })
  // Count shared half-degree columns once for every possible turn here.
  function columns(p: SpawnSpot, dx: number, dz: number) {
    const y = p.y - SPAWN_CLEARANCE
    const prefix = new Uint8Array(edges.length + 1)
    function high(i: number) {
      const [c, a] = edges[i], u = dx * c + dz * a, v = dz * c - dx * a
      for (let d = 30; d <= 250; d += 2) {
        if (h(p.x + d * u, p.z + d * v) >= ceiling[d].m * y + ceiling[d].b) return 1
      }
      return 0
    }
    // Sample the skyline in two degree strides and refine its edges.
    let prev = high(0)
    prefix[1] = prev
    for (let i = 1; i < edges.length; i += 4) {
      const last = Math.min(i + 3, edges.length - 1), end = high(last)
      for (let j = i; j <= last; j++) prefix[j + 1] = prefix[j] + (prev === end || j === last ? end : high(j))
      prev = end
    }
    return (turn: number) => {
      // The rays and the heading both increase towards the left.
      const centre = 2 * (outer + turn)
      const width = (n: number) => Math.max(prefix[centre - 10] - prefix[centre - n], prefix[centre + n] - prefix[centre + 10])
      // If both walls miss the central 30°, favour one at the outer edge
      // of the portrait camera. Even a single central bin ranks higher.
      return width(30) || width(42) / 32
    }
  }
  function open(x: number, y: number, z: number, dx: number, dz: number) {
    for (const r of stones) {
      const u = wrapDelta(x, r.x, size), v = wrapDelta(z, r.z, size), along = dx * u + dz * v
      if (along > 0 && along < 250 + r.radius && Math.abs(dz * u - dx * v) < r.radius + along * Math.tan(20 * rad)
        && r.topY > rise(12, Math.max(0, along - r.radius), y)) return false
    }
    for (const [c, a] of centre) {
      const u = dx * c - dz * a, v = dz * c + dx * a
      for (let i = 1; i < ceiling.length; i++) {
        const floor = h(x + i * u, z + i * v)
        if (floor <= sea || floor >= ceiling[i].m * y + ceiling[i].b) return false
      }
    }
    return true
  }

  // The two shoulders of the picture must actually rise above the horizon, even with the planet's bend.
  const cos = Array.from({ length: 141 }, (_, d) => Math.cos(d / radius))
  const sin = Array.from({ length: 141 }, (_, d) => Math.sin(d / radius))
  function slopeAt(height: number, y: number, d: number) {
    return Number.isFinite(radius)
      ? ((radius + height) * cos[d] - radius - y - eye) / ((radius + height) * sin[d])
      : (height - y - eye) / d
  }
  function flank(x: number, y: number, z: number, dx: number, dz: number) {
    // Find the dominant crest on a coarse ray, then measure it at 2 m.
    let best = 0, peak = 0
    for (let d = 32; d <= 140; d += 6) {
      const height = h(x + d * dx, z + d * dz)
      if (height < y + 0.29 * d) continue
      const slope = slopeAt(height, y, d)
      if (slope > best) { best = slope; peak = d }
    }
    if (!peak) return 0
    for (let d = Math.max(32, peak - 4); d <= Math.min(140, peak + 4); d += 2) {
      const t = h(x + d * dx, z + d * dz)
      best = Math.max(best, slopeAt(t, y, d))
    }
    return Math.atan(best) / rad
  }
  function wall(x: number, y: number, z: number, u: number, v: number) {
    for (let d = 90; d >= 30; d -= 8) if (h(x + d * u, z + d * v) >= y + 30) return true
    for (let d = 86; d >= 30; d -= 8) if (h(x + d * u, z + d * v) >= y + 30) return true
    return false
  }
  function paired(x: number, z: number, dx: number, dz: number) {
    const y = h(x, z)
    return wall(x, y, z, -dz, dx) && wall(x, y, z, dz, -dx)
  }
  function length(x: number, z: number, dx: number, dz: number, limit: number) {
    let along = 0
    while (along < limit && paired(x + dx * (along + 4), z + dz * (along + 4), dx, dz)) along += 4
    return along
  }
  function exit(x: number, z: number, dx: number, dz: number) {
    let clear = 0
    for (let d = 32; d <= 200; d += 4) {
      clear = paired(x + dx * d, z + dz * d, dx, dz) ? 0 : clear + 4
      if (clear < 16) continue
      if (!laneDrives(h, { x, z }, -dx, -dz, d)) return false
      for (let t = 2; t <= d; t += 2) {
        const u = wrapCoord(x + dx * t, size), v = wrapCoord(z + dz * t, size)
        if (!dry(u, v) || busy.overlaps(u, v, 1.5, 0, false) || nearCavern(data, u, v, 2)) return false
      }
      return true
    }
    return false
  }

  const choices: View[] = []
  function shoulder(x: number, y: number, z: number, dx: number, dz: number, sign: number) {
    let best = 0
    for (const [c, a] of shoulders) best = Math.max(best, flank(x, y, z, c * dx + sign * a * dz, c * dz - sign * a * dx))
    return best
  }
  function rank(left: number, right: number, y: number) {
    // The lower wall matters twice as much. The air thins over a height
    // of 120 m. Above the low plains charge one degree per four metres.
    return (left + right + Math.min(left, right)) / 3 - Math.max(0, y - 40) / 4
  }
  // A cheap subset of open(). It can reject an obstructed view but never approve one.
  function blocked(x: number, y: number, z: number, dx: number, dz: number) {
    for (let j = 0; j <= 20; j += 10) {
      const c = centre[j][0], a = centre[j][1]
      const u = dx * c - dz * a, v = dz * c + dx * a
      for (let i = 24; i <= 250; i += 12) {
        const floor = h(x + i * u, z + i * v)
        if (floor <= sea || floor >= ceiling[i].m * y + ceiling[i].b) return true
      }
    }
    return false
  }
  function consider(x: number, z: number, y: number, distance: number, dx: number, dz: number) {
    if (blocked(x, y, z, dx, dz)) return
    const left = shoulder(x, y, z, dx, dz, 1)
    if (left < 20) return
    const right = shoulder(x, y, z, dx, dz, -1)
    if (right < 20) return
    const score = rank(left, right, y)
    choices.push({ x, y: y + SPAWN_CLEARANCE, z, heading: Math.atan2(-dx, -dz), score, distance })
  }

  // On ungraded sand the regular spacing of a base can miss level ground by a metre.
  // Sample thirds of a row and keep the normal clearance between accepted neighbours.
  const slots = slotsWithin(3 * 48).map(p => ({ x: p.x / 3, z: p.z / 3 }))
    .filter(p => !riftSlotsOverlap(p.x, p.z))
  function places(p: SpawnSpot) {
    const c = Math.cos(p.heading), a = Math.sin(p.heading), beside: RiftStart['beside'] = []
    for (const offset of slots) {
      const u = offset.x * c + offset.z * a, v = offset.z * c - offset.x * a, d = Math.hypot(u, v)
      const x = wrapCoord(p.x + u, size), z = wrapCoord(p.z + v, size), y = h(x, z)
      if (!beside.length && d < 8.08) continue
      if (Math.abs(y - (p.y - SPAWN_CLEARANCE)) > Math.max(1.5, d / 8)
        || !standsLevel(h, { x, z }, y) || !dry(x, z)
        || beside.some(q => riftSlotsOverlap(wrapDelta(q.x, x, size), wrapDelta(q.z, z, size)))
        || busy.overlaps(x, z, 6.8) || nearCavern(data, x, z, 8) || !laneDrives(h, p, -u / d, -v / d, d)) continue
      beside.push({ x, z })
      if (beside.length === MAX_WORLD_VEHICLES - 1) return beside
    }
  }

  // Look for opposing high ground once per 16 m square. Give the rough survey a margin
  // for the offset from the centre. Only these squares need wheel and skyline tests.
  // Use the nearest terrain vertices for this rough mask only. The checks
  // at the wheels and along every sight line still sample the triangles.
  const index = (period & mask) === 0 ? (i: number) => i & mask : (i: number) => i % period
  const offsets = directions.map(([dx, dz]) => {
    const row = new Int32Array(6)
    for (let i = 0; i < 3; i++) {
      row[2 * i] = Math.round(-dz * (100 - i * 32) / cell)
      row[2 * i + 1] = Math.round(dx * (100 - i * 32) / cell)
    }
    return row
  })
  function bank(x: number, z: number, y: number, row: Int32Array, sign: number) {
    for (let i = 0; i < 6; i += 2) {
      const u = index(x + sign * row[i]), v = index(z + sign * row[i + 1])
      if (heights[v * resolution + u] >= y + 20) return true
    }
    return false
  }
  const cuts: { x: number; z: number; axes: number; refine: boolean }[] = []
  const reach = Math.min(928, size / 2)
  for (let i = -reach; i <= reach; i += 16) for (let j = -reach; j <= reach; j += 16) {
    if (i * i + j * j > (reach + 12) ** 2) continue
    const x = Math.round(pad.x / 4) * 4 + i, z = Math.round(pad.z / 4) * 4 + j, y = h(x, z)
    if (y < sea - 6) continue
    // Add two whole tiles so offsets stay positive even across a seam.
    const u = Math.round((x + half) / cell) + period * 2, v = Math.round((z + half) / cell) + period * 2
    let axes = 0
    for (let k = 0; k < directions.length; k++) {
      if (bank(u, v, y, offsets[k], 1) && bank(u, v, y, offsets[k], -1)) axes |= 1 << k
    }
    if (axes) cuts.push({ x, z, axes, refine: false })
  }

  function across(x: number, z: number, dx: number, dz: number) {
    if (!laneDrives(h, { x, z }, -dz, dx, 30) || !laneDrives(h, { x, z }, dz, -dx, 30)) return false
    for (let k = -30; k <= 30; k += 2) if (!dry(x - dz * k, z + dx * k)) return false
    return true
  }

  function sample(tile: typeof cuts[number], i: number, j: number, low: boolean) {
    const x = wrapCoord(tile.x + i, size), z = wrapCoord(tile.z + j, size), y = h(x, z)
    if ((y <= 60) !== low || y <= sea + 0.5 || !standsLevel(h, { x, z }, y) || !dry(x, z) || busy.overlaps(x, z, 6.8) || nearCavern(data, x, z, 8)) return
    const distance = Math.hypot(tile.x + i - pad.x, tile.z + j - pad.z)
    if (distance > reach) return
    for (let axes = tile.axes; axes; axes &= axes - 1) {
      const [dx, dz] = directions[31 - Math.clz32(axes & -axes)]
      if (!paired(x, z, dx, dz)) continue
      const forward = paired(x + 40 * dx, z + 40 * dz, dx, dz)
      const reverse = paired(x - 40 * dx, z - 40 * dz, dx, dz)
      if (!(forward || reverse)) continue
      tile.refine = true
      if (forward) consider(x, z, y, distance, dx, dz)
      if (reverse) consider(x, z, y, distance, -dx, -dz)
    }
  }

  function clearDrive(p: SpawnSpot, dx: number, dz: number) {
    if (!laneDrives(h, p, -dx, -dz, 80)) return false
    for (let d = 2; d <= 80; d += 2) {
      const x = wrapCoord(p.x + d * dx, size), z = wrapCoord(p.z + d * dz, size)
      if (!dry(x, z) || busy.overlaps(x, z, 1.5, 0, false) || nearCavern(data, x, z, 2)) return false
    }
    return true
  }

  function welcome(p: SpawnSpot, heading: number) {
    return !facesSun({ ...p, heading }, size)
      && open(p.x, p.y - SPAWN_CLEARANCE, p.z, -Math.sin(heading), -Math.cos(heading))
      && readArrivalView(s, p.x, p.z, heading, parts, sea, lane).kept
  }

  // The centreline establishes the width, paired walls, parking and exit.
  // Turning the buggy must still leave a clear, drivable 80 m in front.
  function choose() {
    // Only tied wall scores need the full 200 m length as a tiebreaker.
    const run = (p: View) => length(p.x, p.z, -Math.sin(p.heading), -Math.cos(p.heading), 200)
    choices.sort((a, b) => b.score - a.score || run(b) - run(a) || a.distance - b.distance)
    let best: RiftStart | undefined, top = -Infinity, bestWidth = -1
    for (const p of choices) {
      if (p.score < top - 3) break
      const dx = -Math.sin(p.heading), dz = -Math.cos(p.heading)
      if (facesSun(p, size)) continue
      const ahead = length(p.x, p.z, dx, dz, 80)
      if (ahead < 40 || ahead + length(p.x, p.z, -dx, -dz, 80 - ahead) < 80) continue
      if (!laneDrives(h, p, -dx, -dz, arrivalWaterNear.value) || !across(p.x, p.z, dx, dz)) continue
      if (!exit(p.x, p.z, dx, dz) && !exit(p.x, p.z, -dx, -dz)) continue
      // Ranking is cheap. Reserve the twelve places and read the whole arrival
      // ring only for a turn that can improve the current view.
      let beside: RiftStart['beside'] | undefined
      const width = columns(p, dx, dz)
      const turns = [0, 2, -2, 4, -4, 6, -6, 8, -8, 10, -10, maxTurn, -maxTurn]
      turns.sort((a, b) => Math.min(16, width(b)) - Math.min(16, width(a)))
      for (const turn of turns) {
        const heading = p.heading + turn * rad, u = -Math.sin(heading), v = -Math.cos(heading)
        const visible = width(turn)
        if (visible <= bestWidth) break
        if (turn) {
          const y = p.y - SPAWN_CLEARANCE
          if (blocked(p.x, y, p.z, u, v) || !clearDrive(p, u, v)) continue
          const left = shoulder(p.x, y, p.z, u, v, 1), right = shoulder(p.x, y, p.z, u, v, -1)
          if (Math.min(left, right) < 20 || rank(left, right, y) < Math.max(top, p.score) - 3) continue
        }
        if (!beside) {
          beside = places(p)
          if (!beside || !welcome(p, p.heading)) break
          top = Math.max(top, p.score)
        }
        if (turn && !welcome(p, heading)) continue
        best = { x: p.x, y: p.y, z: p.z, heading, axis: p.heading, beside }
        bestWidth = visible
        if (visible >= 16) return best
        break
      }
    }
    return best
  }

  // The road and the skyline are known only after grading. Keep this
  // survey local to the worker so a turn can use the same safety checks
  // against the final heights without repeating the site search.
  function survey(start: RiftStart) {
    function allows(heading: number) {
      const dx = -Math.sin(heading), dz = -Math.cos(heading), y = start.y - SPAWN_CLEARANCE
      return clearDrive(start, dx, dz)
        && shoulder(start.x, y, start.z, dx, dz, 1) >= 20
        && shoulder(start.x, y, start.z, dx, dz, -1) >= 20
        && welcome(start, heading)
    }
    return { start, allows }
  }

  // On low ground the centre of the parking area can miss a small
  // patch of level sand. Refine at 2 m around paired walls, including
  // neighbouring squares on low ground. On plateaus rank both grids together.
  for (const low of [true, false]) {
    const near = new Set<number>()
    for (const tile of cuts) {
      tile.refine = false
      for (let i = -8; i < 8; i += 4) for (let j = -8; j < 8; j += 4) sample(tile, i, j, low)
      if (tile.refine && low) {
        for (let i = -16; i <= 16; i += 16) for (let j = -16; j <= 16; j += 16) near.add((tile.x + i) * size + tile.z + j)
      }
    }
    if (low) {
      const best = choose()
      if (best) return survey(best)
      choices.length = 0
    }
    for (const tile of cuts) {
      if (!tile.refine && !near.has(tile.x * size + tile.z)) continue
      for (let i = -8; i < 8; i += 2) for (let j = -8; j < 8; j += 2) {
        if (i % 4 || j % 4) sample(tile, i, j, low)
      }
    }
    const best = choose()
    if (best) return survey(best)
    choices.length = 0
  }
}
