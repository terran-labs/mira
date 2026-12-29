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
// Four angular samples from the centre to either edge of the driving lane.
const increment = lane / 4
const rays = Array.from({ length: 360 / increment }, (_, i) => [-Math.sin(i * increment * rad), -Math.cos(i * increment * rad)])
const centre = Array.from({ length: 21 }, (_, i) => bearing(i / 2 - lane))
// Half-degree bins on each side of the lane, within a common 30 degree view.
const edges = Array.from({ length: 20 }, (_, i) => bearing(14.75 - i / 2))
type View = SpawnSpot & { ahead: number; flank: number; distance: number }

export type RiftStart = SpawnSpot & { beside: { x: number; z: number }[] }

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
  function width(p: SpawnSpot, dx: number, dz: number, sign: number) {
    const y = p.y - SPAWN_CLEARANCE
    let count = 0
    for (const [c, a] of edges) {
      const u = dx * c - dz * sign * a, v = dz * c + dx * sign * a
      for (let d = 30; d <= 250; d += 2) {
        if (h(p.x + d * u, p.z + d * v) < ceiling[d].m * y + ceiling[d].b) continue
        count++
        break
      }
    }
    return count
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
  const bends: { x: number; z: number; heading: number }[] = []
  function consider(x: number, z: number, y: number, distance: number, dx: number, dz: number, survey = true) {
    if (!paired(x + 40 * dx, z + 40 * dz, dx, dz)) return
    // An outcrop just beside a 45 degree ray still fills the shoulder of the view.
    const shoulder = (sign: number) => {
      let best = 0
      for (const [c, a] of shoulders) best = Math.max(best, flank(x, y, z, c * dx + sign * a * dz, c * dz - sign * a * dx))
      return best
    }
    const left = shoulder(1)
    if (left < 16) return
    const right = shoulder(-1)
    if (right < 16 || !laneDrives(h, { x, z }, -dx, -dz, arrivalWaterNear.value)) return
    const ahead = length(x, z, dx, dz, 200)
    if (ahead < 40 || ahead + length(x, z, -dx, -dz, 80 - ahead) < 80) return
    const heading = Math.atan2(-dx, -dz), flankAngle = Math.min(left, right)
    // A coarse bearing can skim the crest. Refine around these near misses
    // too, but always require both walls to reach 20 degrees at the final site.
    if (survey) bends.push({ x, z, heading })
    if (flankAngle >= 20) choices.push({ x, y: y + SPAWN_CLEARANCE, z, heading, ahead, flank: flankAngle, distance })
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

  function sample(tile: typeof cuts[number], i: number, j: number) {
    const distance = Math.hypot(tile.x + i - pad.x, tile.z + j - pad.z)
    if (distance > reach) return
    const x = wrapCoord(tile.x + i, size), z = wrapCoord(tile.z + j, size), y = h(x, z)
    if (y <= sea + 0.5 || !standsLevel(h, { x, z }, y) || !dry(x, z) || busy.overlaps(x, z, 6.8) || nearCavern(data, x, z, 8)) return
    for (let axes = tile.axes; axes; axes &= axes - 1) {
      const [dx, dz] = directions[31 - Math.clz32(axes & -axes)]
      if (!across(x, z, dx, dz)) continue
      consider(x, z, y, distance, dx, dz)
      consider(x, z, y, distance, -dx, -dz)
    }
  }

  // A bend can lie between two coarse headings, or a few metres off the
  // centre of a level patch. Refine only around stretches with paired walls.
  function refine(step: number) {
    choices.length = 0
    const patches = new Map<number, { x: number; z: number; axes: number }>()
    for (const p of bends) {
      const axis = Math.round(p.heading / (7.5 * rad))
      const mask = 1 << ((axis + 24) % 24)
      for (let i = -step / 2; i <= step / 2; i += 2) for (let j = -step / 2; j <= step / 2; j += 2) {
        const x = wrapCoord(p.x + i, size), z = wrapCoord(p.z + j, size), key = x * size + z
        const patch = patches.get(key)
        if (patch) patch.axes |= mask
        else patches.set(key, { x, z, axes: mask })
      }
    }
    // Adjacent headings share skyline rays. Check the lane edges and the
    // middle of each side cheaply before testing every metre of the sightline.
    const hits = new Int8Array(rays.length)
    for (const { x, z, axes } of patches.values()) {
      const distance = Math.hypot(wrapDelta(pad.x, x, size), wrapDelta(pad.z, z, size)), y = h(x, z)
      if (distance > reach || y <= sea + 0.5 || !standsLevel(h, { x, z }, y) || !dry(x, z)
        || busy.overlaps(x, z, 6.8) || nearCavern(data, x, z, 8)) continue
      hits.fill(0)
      const high = (i: number) => {
        i = (i + rays.length) % rays.length
        if (!hits[i]) {
          const [dx, dz] = rays[i]
          hits[i] = -1
          for (let d = 32; d <= 250; d += 4) {
            if (h(x + d * dx, z + d * dz) < ceiling[d].m * y + ceiling[d].b) continue
            hits[i] = 1
            break
          }
        }
        return hits[i] > 0
      }
      for (let bits = axes; bits; bits &= bits - 1) {
        const axis = 31 - Math.clz32(bits & -bits)
        for (const sign of [0, rays.length / 2]) for (let k = -3; k <= 3; k++) {
          const i = axis * 6 + sign + k
          if ((!high(i - 8) && !high(i + 8)) || high(i - 4) || high(i + 4)) continue
          const [dx, dz] = rays[(i + rays.length) % rays.length]
          if (paired(x + 40 * dx, z + 40 * dz, dx, dz) && across(x, z, dx, dz)) consider(x, z, y, distance, dx, dz, false)
        }
      }
    }
    bends.length = 0
  }

  let best: RiftStart | undefined, bestWidth = -1
  function choose() {
    choices.sort((a, b) => b.ahead - a.ahead || b.flank - a.flank || a.distance - b.distance)
    for (const p of choices) {
      const dx = -Math.sin(p.heading), dz = -Math.cos(p.heading)
      if (facesSun(p, size)) continue
      const visible = Math.max(width(p, dx, dz, 1), width(p, dx, dz, -1))
      if (visible <= bestWidth || !open(p.x, p.y - SPAWN_CLEARANCE, p.z, dx, dz)) continue
      if (!exit(p.x, p.z, dx, dz) && !exit(p.x, p.z, -dx, -dz)) continue
      const beside = places(p)
      if (beside && readArrivalView(s, p.x, p.z, p.heading, parts, sea, lane).kept) {
        best = { x: p.x, y: p.y, z: p.z, heading: p.heading, beside }
        bestWidth = visible
        if (visible >= 16) return
      }
    }
  }

  for (const step of [8, 4, 2]) {
    for (const tile of cuts) {
      for (let i = -8; i < 8; i += step) for (let j = -8; j < 8; j += step) {
        if (step < 8 && !(i % (2 * step)) && !(j % (2 * step))) continue
        sample(tile, i, j)
      }
    }
    choose()
    if (bestWidth < 16) {
      refine(step)
      choose()
    }
    if (best) return best
    choices.length = 0
  }
}
