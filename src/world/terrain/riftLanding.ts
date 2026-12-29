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
type View = SpawnSpot & { ahead: number; score: number; distance: number }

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
  if (!hasMarsOceans(data.settings) || data.shaped || data.built?.length) return
  const s = new HeightSampler(data), pad = designedArrival(s), parts = data.spaceBases?.length ? baseParts(s) : []
  const { size } = data, h = (x: number, z: number) => s.heightAt(x, z)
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
    for (let i = 0; i < edges.length; i++) {
      const [c, a] = edges[i], u = dx * c + dz * a, v = dz * c - dx * a
      prefix[i + 1] = prefix[i]
      for (let d = 30; d <= 250; d += 2) {
        if (h(p.x + d * u, p.z + d * v) < ceiling[d].m * y + ceiling[d].b) continue
        prefix[i + 1]++
        break
      }
    }
    return (turn: number) => {
      // Positive heading turns left. The rays above run from left to right.
      const centre = 2 * (outer - turn)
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
  function flank(x: number, y: number, z: number, dx: number, dz: number) {
    let best = 0
    for (let d = 32; d <= 140; d += 2) {
      const height = h(x + d * dx, z + d * dz)
      if (height < y + 0.36 * d) continue
      const k = d / radius
      const slope = Number.isFinite(radius)
        ? ((radius + height) * Math.cos(k) - radius - y - eye) / ((radius + height) * Math.sin(k))
        : (height - y - eye) / d
      best = Math.max(best, slope)
    }
    return Math.atan(best) / rad
  }
  function wall(x: number, y: number, z: number, u: number, v: number) {
    for (let d = 90; d >= 30; d -= 4) if (h(x + d * u, z + d * v) >= y + 30) return true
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
    for (let d = 2; d <= 200; d += 2) {
      const u = wrapCoord(x + dx * d, size), v = wrapCoord(z + dz * d, size)
      // Park off the road, but a route out of the cut can cross one.
      if (!dry(u, v) || busy.overlaps(u, v, 1.5, 0, false) || nearCavern(data, u, v, 2)
        || !laneDrives(h, { x: u, z: v }, dx, dz, 2)) break
      if (d >= 30 && d % 4 === 0) {
        clear = paired(u, v, dx, dz) ? 0 : clear + 4
        if (clear >= 16) return true
      }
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
  function consider(x: number, z: number, y: number, distance: number, dx: number, dz: number) {
    if (!paired(x + 40 * dx, z + 40 * dz, dx, dz)) return
    const left = shoulder(x, y, z, dx, dz, 1)
    if (left < 20) return
    const right = shoulder(x, y, z, dx, dz, -1)
    if (right < 20 || !laneDrives(h, { x, z }, -dx, -dz, arrivalWaterNear.value)) return
    const ahead = length(x, z, dx, dz, 200)
    if (ahead < 40 || ahead + length(x, z, -dx, -dz, 80 - ahead) < 80) return
    const score = rank(left, right, y)
    choices.push({ x, y: y + SPAWN_CLEARANCE, z, heading: Math.atan2(-dx, -dz), ahead, score, distance })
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
      if (Math.abs(y - (p.y - SPAWN_CLEARANCE)) > Math.max(1.5, d / 8) || !standsLevel(h, { x, z }, y)
        || beside.some(q => riftSlotsOverlap(wrapDelta(q.x, x, size), wrapDelta(q.z, z, size)))
        || !dry(x, z)
        || busy.overlaps(x, z, 6.8) || nearCavern(data, x, z, 8) || !laneDrives(h, p, -u / d, -v / d, d)) continue
      beside.push({ x, z })
      if (beside.length === MAX_WORLD_VEHICLES - 1) return beside
    }
  }

  // Look for opposing high ground once per 16 m square. Give the rough survey a margin
  // for the offset from the centre. Only these squares need wheel and skyline tests.
  function bank(x: number, z: number, y: number, dx: number, dz: number) {
    for (let d = 100; d >= 20; d -= 16) if (h(x + d * dx, z + d * dz) >= y + 20) return true
    return false
  }
  const cuts: { x: number; z: number; axes: number }[] = []
  const reach = Math.min(928, size / 2)
  for (let i = -reach; i <= reach; i += 16) for (let j = -reach; j <= reach; j += 16) {
    if (i * i + j * j > (reach + 12) ** 2) continue
    const x = Math.round(pad.x / 4) * 4 + i, z = Math.round(pad.z / 4) * 4 + j, y = h(x, z)
    if (y < sea - 6) continue
    let axes = 0
    for (let k = 0; k < directions.length; k++) {
      const [dx, dz] = directions[k]
      if (bank(x, z, y, -dz, dx) && bank(x, z, y, dz, -dx)) axes |= 1 << k
    }
    if (axes) cuts.push({ x, z, axes })
  }

  function across(x: number, z: number, dx: number, dz: number) {
    if (!paired(x, z, dx, dz) || !laneDrives(h, { x, z }, -dz, dx, 30) || !laneDrives(h, { x, z }, dz, -dx, 30)) return false
    for (let k = -30; k <= 30; k += 2) if (!dry(x - dz * k, z + dx * k)) return false
    return true
  }

  function sample(tile: typeof cuts[number], i: number, j: number, low: boolean) {
    const distance = Math.hypot(tile.x + i - pad.x, tile.z + j - pad.z)
    if (distance > reach) return
    const x = wrapCoord(tile.x + i, size), z = wrapCoord(tile.z + j, size), y = h(x, z)
    if ((y <= 60) !== low || y <= sea + 0.5 || !standsLevel(h, { x, z }, y) || !dry(x, z) || busy.overlaps(x, z, 6.8) || nearCavern(data, x, z, 8)) return
    for (let axes = tile.axes; axes; axes &= axes - 1) {
      const [dx, dz] = directions[31 - Math.clz32(axes & -axes)]
      if (!across(x, z, dx, dz)) continue
      consider(x, z, y, distance, dx, dz)
      consider(x, z, y, distance, -dx, -dz)
    }
  }

  function clearDrive(p: View, dx: number, dz: number) {
    if (!laneDrives(h, p, -dx, -dz, 80)) return false
    for (let d = 2; d <= 80; d += 2) {
      const x = wrapCoord(p.x + d * dx, size), z = wrapCoord(p.z + d * dz, size)
      if (!dry(x, z) || busy.overlaps(x, z, 1.5, 0, false) || nearCavern(data, x, z, 2)) return false
    }
    return true
  }

  function welcome(p: View, heading: number) {
    return !facesSun({ ...p, heading }, size)
      && open(p.x, p.y - SPAWN_CLEARANCE, p.z, -Math.sin(heading), -Math.cos(heading))
      && readArrivalView(s, p.x, p.z, heading, parts, sea, lane).kept
  }

  // The centreline establishes the width, paired walls, parking and exit.
  // Turning the buggy must still leave a clear, drivable 80 m in front.
  function choose() {
    choices.sort((a, b) => b.score - a.score || b.ahead - a.ahead || a.distance - b.distance)
    let best: RiftStart | undefined, top = -Infinity, bestWidth = -1
    for (const p of choices) {
      if (p.score < top - 3) break
      const dx = -Math.sin(p.heading), dz = -Math.cos(p.heading)
      if (!welcome(p, p.heading) || (!exit(p.x, p.z, dx, dz) && !exit(p.x, p.z, -dx, -dz))) continue
      const beside = places(p)
      if (!beside) continue
      top = Math.max(top, p.score)
      const width = columns(p, dx, dz)
      for (const turn of [0, 2, -2, 4, -4, 6, -6, 8, -8, 10, -10, maxTurn, -maxTurn]) {
        const heading = p.heading + turn * rad, u = -Math.sin(heading), v = -Math.cos(heading)
        const visible = width(turn)
        if (visible <= bestWidth) continue
        if (turn) {
          const y = p.y - SPAWN_CLEARANCE
          const left = shoulder(p.x, y, p.z, u, v, 1), right = shoulder(p.x, y, p.z, u, v, -1)
          if (Math.min(left, right) < 20 || rank(left, right, y) < top - 3
            || !clearDrive(p, u, v) || !welcome(p, heading)) continue
        }
        best = { x: p.x, y: p.y, z: p.z, heading, axis: p.heading, beside }
        bestWidth = visible
        if (visible >= 16) return best
      }
    }
    return best
  }

  // A high plateau can look excellent in portrait while hiding the low
  // canyon. Exhaust the low floor search before considering the plateau.
  for (const low of [true, false]) {
    for (const step of low ? [4, 2] : [2]) {
      for (const tile of cuts) {
        for (let i = -8; i < 8; i += step) for (let j = -8; j < 8; j += step) {
          if (low && step === 2 && !(i % 4) && !(j % 4)) continue
          sample(tile, i, j, low)
        }
      }
      const best = choose()
      if (best) return best
      choices.length = 0
    }
  }
}
