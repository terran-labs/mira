/** Floor views for a first arrival (#1097). No grading, changes to the base plan or new spawn slots. */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { drain } from '../../core/sliced'
import { laneDrives, standsLevel } from '../architecture/siteFootprint'
import { curveParam } from '../curveParam'
import { arrivalEyeHeight, arrivalWaterNear, readArrivalView } from './arrivalView'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { layMarsSites } from './marsSites'
import { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { hasMarsOceans } from './settings'
import { baseParts, designedArrival, SPAWN_CLEARANCE, type SpawnSpot } from './spawn'

const rad = Math.PI / 180
const directions = Array.from({ length: 24 }, (_, i) => [Math.sin(i * 7.5 * rad), Math.cos(i * 7.5 * rad)])
const centre = Array.from({ length: 17 }, (_, i) => [Math.cos((i - 8) * 2.5 * rad), Math.sin((i - 8) * 2.5 * rad)])
type View = SpawnSpot & { ahead: number; flank: number; distance: number }

/** Terrain worker only. Keep alternatives because the room clock is known only on entry. */
export function riftLandings(data: TerrainData, sea: number): SpawnSpot[] {
  if (!hasMarsOceans(data.settings) || data.shaped || data.built?.length) return []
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
  const ceiling = Array.from({ length: 126 }, (_, i) => {
    const b = rise(12, 2 * i, 0)
    return { b, m: rise(12, 2 * i, 1) - b }
  })
  function open(x: number, y: number, z: number, dx: number, dz: number) {
    for (const r of stones) {
      const u = wrapDelta(x, r.x, size), v = wrapDelta(z, r.z, size), along = dx * u + dz * v
      if (along > 0 && along < 250 + r.radius && Math.abs(dz * u - dx * v) < r.radius + along * Math.tan(20 * rad)
        && r.topY > rise(12, Math.max(0, along - r.radius), y)) return false
    }
    for (const [c, a] of centre) {
      const u = dx * c - dz * a, v = dz * c + dx * a
      for (let i = 1; i < ceiling.length; i++) {
        const floor = h(x + 2 * i * u, z + 2 * i * v)
        if (floor <= sea || floor >= ceiling[i].m * y + ceiling[i].b) return false
      }
    }
    return true
  }

  // The two shoulders of the picture must actually rise above the horizon, even with the planet's bend.
  function flank(x: number, y: number, z: number, dx: number, dz: number) {
    let best = 0
    for (let d = 32; d <= 140; d += 4) {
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
      if (!dry(u, v) || busy.overlaps(u, v, 1.5) || nearCavern(data, u, v, 2)
        || !laneDrives(h, { x: u, z: v }, dx, dz, 2)) break
      if (d >= 30 && d % 4 === 0) {
        clear = paired(u, v, dx, dz) ? 0 : clear + 4
        if (clear >= 16) return true
      }
    }
    return false
  }

  const choices: View[] = []
  function consider(x: number, z: number, y: number, distance: number, dx: number, dz: number) {
    if (!paired(x + 40 * dx, z + 40 * dz, dx, dz)) return
    const u = (dx + dz) * Math.SQRT1_2, v = (dz - dx) * Math.SQRT1_2
    const left = flank(x, y, z, u, v)
    if (left < 20) return
    const right = flank(x, y, z, -v, u)
    if (right < 20 || !laneDrives(h, { x, z }, -dx, -dz, arrivalWaterNear.value)) return
    const ahead = length(x, z, dx, dz, 200)
    if (ahead < 40 || ahead + length(x, z, -dx, -dz, 80 - ahead) < 80) return
    if (!open(x, y, z, dx, dz)) return
    if (!exit(x, z, dx, dz) && !exit(x, z, -dx, -dz)) return
    choices.push({ x, y: y + SPAWN_CLEARANCE, z, heading: Math.atan2(-dx, -dz), ahead, flank: Math.min(left, right), distance })
  }

  // Sample the whole neighbourhood before ranking. Refine only when the coarse grid missed a cut.
  const ranked: SpawnSpot[] = []
  for (const step of [16, 8, 4]) {
    for (let i = -896; i <= 896; i += step) for (let j = -896; j <= 896; j += step) {
      if (step < 16 && i % (step * 2) === 0 && j % (step * 2) === 0) continue
      const distance = Math.hypot(i, j)
      if (distance > Math.min(900, size / 2)) continue
      const x = wrapCoord(Math.round(pad.x / 4) * 4 + i, size), z = wrapCoord(Math.round(pad.z / 4) * 4 + j, size)
      const y = h(x, z)
      if (y <= sea + 0.5 || !standsLevel(h, { x, z }, y) || !dry(x, z) || busy.overlaps(x, z, 6.8) || nearCavern(data, x, z, 8)) continue
      for (const [dx, dz] of directions) {
        if (!paired(x, z, dx, dz) || !laneDrives(h, { x, z }, -dz, dx, 30) || !laneDrives(h, { x, z }, dz, -dx, 30)) continue
        let wide = true
        for (let k = -30; k <= 30; k += 2) if (!dry(x - dz * k, z + dx * k)) { wide = false; break }
        if (!wide) continue
        consider(x, z, y, distance, dx, dz)
        consider(x, z, y, distance, -dx, -dz)
      }
    }
    choices.sort((a, b) => b.ahead - a.ahead || b.flank - a.flank || a.distance - b.distance)
    for (const p of choices) {
      if (ranked.some(q => Math.cos(p.heading - q.heading) > Math.cos(30 * rad))) continue
      if (!readArrivalView(s, p.x, p.z, p.heading, parts, sea).kept) continue
      ranked.push({ x: p.x, y: p.y, z: p.z, heading: p.heading })
      if (ranked.length === 3) break
    }
    if (ranked.length) break
    choices.length = 0
  }
  return ranked
}
