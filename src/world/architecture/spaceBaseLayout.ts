/**
 * Deterministic world placement and seamless terrain-plinth grading for procedural sci-fi
 * Space Bases (#542 Phase 2).
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports so generation matches identically
 * across Web Workers, headless tests, hosts, and guests.
 *
 * Active only when `data.settings.spaceBases >= 1` (`world.spaceBases`, default 0 in production,
 * `betaDefault: 1` in beta). When 0, does nothing and leaves terrain untouched.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { SPAWN_BLEND_RADIUS, type TerrainData, type TerrainPass } from '../terrain/generate'
import { hash2, rng, smoothstep, subSeed } from '../terrain/noise'
import { normalize2, withinPolyline } from '../terrain/raster'
import { HeightSampler } from '../terrain/sampler'
import { generateWorldSpaceBase, selectSpaceBaseArchetype } from './archetypes'
import type { SpaceBaseArchetypeId } from './grammar'

export interface SpaceBasePlacement {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly archetype: SpaceBaseArchetypeId
  readonly look: number
  readonly seed: number
  readonly footprintRadius: number
  readonly plinthRadius: number
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

const RING_COS = new Float64Array(12)
const RING_SIN = new Float64Array(12)
for (let k = 0; k < 12; k++) {
  const a = (k / 12) * Math.PI * 2
  RING_COS[k] = Math.cos(a)
  RING_SIN[k] = Math.sin(a)
}

function sampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size * 0.5
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

function liquidClear(data: TerrainData, x: number, z: number, pad: number): boolean {
  const size = data.size
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake) {
    const dx = wrapDelta(x, lake.x, size)
    const dz = wrapDelta(z, lake.z, size)
    const r = lake.radius + pad + 24
    if (dx * dx + dz * dz < r * r) return false
  }
  {
    const dx = wrapDelta(x, v.x, size)
    const dz = wrapDelta(z, v.z, size)
    const r = v.radius * 0.96 + pad * 0.5
    if (dx * dx + dz * dz < r * r) return false
  }
  const pools = data.lava.pools
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]
    const dx = wrapDelta(x, p.x, size)
    const dz = wrapDelta(z, p.z, size)
    const r = p.radius + pad + 10
    if (dx * dx + dz * dz < r * r) return false
  }
  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (withinPolyline(r.points, false, x, z, pad + r.width * 0.5 + 6)) return false
  }
  return true
}

function footprintMetrics(
  s: HeightSampler,
  x: number,
  z: number,
  radius: number,
  outerRadius: number,
  wet: boolean,
): { minH: number; maxH: number; meanH: number; relief: number; outerRise: number; dryOk: boolean } {
  const centerH = s.heightAt(x, z)
  let minH = centerH
  let maxH = centerH
  let sumH = centerH
  let count = 1
  for (const frac of [0.55, 0.95]) {
    const rr = radius * frac
    for (let k = 0; k < 12; k++) {
      const h = s.heightAt(x + RING_COS[k] * rr, z + RING_SIN[k] * rr)
      if (h < minH) minH = h
      if (h > maxH) maxH = h
      sumH += h
      count++
    }
  }
  const meanH = sumH / count
  let outerMaxH = maxH
  if (outerRadius > radius) {
    const rr = outerRadius * 0.88
    for (let k = 0; k < 12; k++) {
      const h = s.heightAt(x + RING_COS[k] * rr, z + RING_SIN[k] * rr)
      if (h > outerMaxH) outerMaxH = h
    }
  }
  return {
    minH,
    maxH,
    meanH,
    relief: maxH - minH,
    outerRise: outerMaxH - meanH,
    dryOk: !wet || minH >= 0.8,
  }
}

/**
 * Smoothly grade a gentle, flat architectural plinth pad into the terrain heightfield with a
 * cosine-tapered skirt so the station seats naturally with zero floating edges or cliff walls.
 */
function gradeSpaceBasePlinth(data: TerrainData, cx: number, cz: number, targetY: number, plinthR: number, skirtR: number): void {
  const n = data.resolution
  const size = data.size
  const half = size * 0.5
  const cell = data.cell
  const heights = data.heights
  const outerR = plinthR + skirtR
  const outerR2 = outerR * outerR
  const steps = Math.ceil(outerR / cell) + 1
  const ix0 = Math.round((wrapCoord(cx, size) + half) / cell)
  const iz0 = Math.round((wrapCoord(cz, size) + half) / cell)
  const period = n - 1

  for (let dz = -steps; dz <= steps; dz++) {
    const iz = ((iz0 + dz) % period + period) % period
    const wz = -half + iz * cell
    const ddz = wrapDelta(wz, cz, size)
    if (ddz * ddz > outerR2) continue
    const row = iz * n
    for (let dx = -steps; dx <= steps; dx++) {
      const ix = ((ix0 + dx) % period + period) % period
      const wx = -half + ix * cell
      const ddx = wrapDelta(wx, cx, size)
      const d2 = ddx * ddx + ddz * ddz
      if (d2 >= outerR2) continue
      const d = Math.sqrt(d2)
      const w = d <= plinthR ? 1 : 1 - smoothstep(plinthR, outerR, d)
      const cur = heights[row + ix]
      heights[row + ix] = cur + (targetY - cur) * w
    }
  }
  // Keep periodic seam row/column in lockstep.
  for (let i = 0; i < n; i++) {
    heights[i * n + period] = heights[i * n]
    heights[period * n + i] = heights[i]
  }
}

export const spaceBasesPass: TerrainPass = {
  name: 'spaceBases',
  run(data) {
    if (!(data.settings.spaceBases && data.settings.spaceBases >= 1)) {
      data.spaceBases = []
      return
    }

    const s = new HeightSampler(data)
    const L = data.layout
    const size = data.size
    const half = size * 0.5
    const dry = data.settings.dry > 0
    const look = Math.max(0, Math.min(9, Math.round(data.settings.look)))
    const baseSeed = subSeed(data.seed, 310)
    const next = rng(baseSeed)

    // 1 grand space base on compact 1 km worlds, 2 distinct-archetype stations on 2 km+ worlds.
    const targetCount = size <= 1024 ? 1 : 2
    const candidates: [number, number][] = []
    for (const isle of L.isles) {
      for (let k = 0; k < 14; k++) {
        const [dx, dz] = normalize2(next() * 2 - 1, next() * 2 - 1)
        const rr = isle.radius * (0.12 + next() * 0.58)
        candidates.push([wrapCoord(isle.x + dx * rr, size), wrapCoord(isle.z + dz * rr, size)])
      }
    }
    const grid = 34
    for (let gx = 0; gx < grid; gx++) {
      for (let gz = 0; gz < grid; gz++) {
        const cx = -half + ((gx + next()) / grid) * size
        const cz = -half + ((gz + next()) / grid) * size
        candidates.push([wrapCoord(cx, size), wrapCoord(cz, size)])
      }
    }

    const pad0 = L.spawns[0]
    const nrm = { x: 0, y: 1, z: 0 }
    const placed: SpaceBasePlacement[] = []

    const tiers = [
      { minY: 3.5, minNy: 0.90, maxRelief: 14, maxOuterRise: 9, roadPad: 22, liqPad: 22, archPad: 22 },
      { minY: 2.2, minNy: 0.82, maxRelief: 22, maxOuterRise: 16, roadPad: 16, liqPad: 14, archPad: 14 },
      { minY: 1.5, minNy: 0.72, maxRelief: 32, maxOuterRise: 30, roadPad: 10, liqPad: 10, archPad: 10 },
    ] as const

    for (let slot = 0; slot < targetCount; slot++) {
      const stationSeed = (subSeed(data.seed, 317 + slot * 43) ^ ((look + 1) * 0x27d4eb2d)) >>> 0
      const archetype = selectSpaceBaseArchetype(look, slot, baseSeed, data.seed)
      const plan = generateWorldSpaceBase(archetype, look, stationSeed)
      const footprintRadius = plan.footprintRadius
      const plinthRadius = Math.min(36, Math.max(24, footprintRadius * 0.52))
      const spawnClear = SPAWN_BLEND_RADIUS + footprintRadius + 24

      let bestSite: { x: number; y: number; z: number; score: number; ci: number } | null = null

      for (const tier of tiers) {
        for (let ci = 0; ci < candidates.length; ci++) {
          const [cx, cz] = candidates[ci]
          const y = s.heightAt(cx, cz)
          if (!dry && y < tier.minY) continue
          if (s.normalAt(cx, cz, nrm).y < tier.minNy) continue

          // Clear of every spawn pad
          let spawnOk = true
          for (let pi = 0; pi < L.spawns.length; pi++) {
            const sp = L.spawns[pi]
            const d = Math.hypot(wrapDelta(cx, sp.x, size), wrapDelta(cz, sp.z, size))
            if (d < spawnClear) { spawnOk = false; break }
          }
          if (!spawnOk) continue

          // Clear of roads, lakes, volcano, pools, and rivers
          if (sampleRoadDist(data, cx, cz) < plinthRadius + tier.roadPad * 0.5) continue
          let roadHit = false
          for (const road of data.roads) {
            if (withinPolyline(road.points, road.closed, cx, cz, plinthRadius + tier.roadPad)) {
              roadHit = true; break
            }
          }
          if (roadHit) continue
          if (!liquidClear(data, cx, cz, plinthRadius + tier.liqPad)) continue

          // Clear of monument, natural arches, spring caves, secondary architectures, and sibling space bases
          const mon = data.monument
          if (mon) {
            const md = Math.hypot(wrapDelta(cx, mon.x, size), wrapDelta(cz, mon.z, size))
            if (md < mon.radius + footprintRadius + 24) continue
          }
          let structHit = false
          for (const a of data.architectures ?? []) {
            if (Math.hypot(wrapDelta(cx, a.x, size), wrapDelta(cz, a.z, size)) < a.radius + footprintRadius + tier.archPad) {
              structHit = true; break
            }
          }
          if (structHit) continue
          for (const arch of data.arches ?? []) {
            if (Math.hypot(wrapDelta(cx, arch.x, size), wrapDelta(cz, arch.z, size)) < arch.halfSpan + footprintRadius + 16) {
              structHit = true; break
            }
          }
          if (structHit) continue
          for (const cave of data.caves ?? []) {
            if (Math.hypot(wrapDelta(cx, cave.x, size), wrapDelta(cz, cave.z, size)) < cave.halfWidth + footprintRadius + 18) {
              structHit = true; break
            }
          }
          if (structHit) continue
          for (const prev of placed) {
            if (Math.hypot(wrapDelta(cx, prev.x, size), wrapDelta(cz, prev.z, size)) < prev.footprintRadius + footprintRadius + 110) {
              structHit = true; break
            }
          }
          if (structHit) continue

          const fm = footprintMetrics(s, cx, cz, plinthRadius, footprintRadius, !dry)
          if (!fm.dryOk || fm.relief > tier.maxRelief || fm.outerRise > tier.maxOuterRise) continue

          // Reward discoverable scenic sites: slot 0 within comfortable drive from spawn, slot 1 further out.
          const d0 = pad0 ? Math.hypot(wrapDelta(cx, pad0.x, size), wrapDelta(cz, pad0.z, size)) : 400
          const distPref = slot === 0
            ? smoothstep(140, 320, d0) * smoothstep(820, 440, d0) * 2.2
            : smoothstep(320, 620, d0) * 1.4
          const flatScore = (1 - fm.relief / Math.max(1, tier.maxRelief)) * 2.4 + nrm.y * 1.2
          const elevScore = smoothstep(4, 28, fm.meanH) * (1 - 0.35 * smoothstep(110, 210, fm.meanH))
          const tie = unit(hash2(ci, stationSeed, 941)) * 0.45
          const score = flatScore + distPref + elevScore + tie

          if (!bestSite || score > bestSite.score) {
            const targetY = dry ? fm.meanH + 0.35 : Math.max(2.4, fm.meanH + 0.35)
            bestSite = { x: cx, y: targetY, z: cz, score, ci }
          }
        }
        if (bestSite) break
      }

      if (!bestSite) continue

      gradeSpaceBasePlinth(data, bestSite.x, bestSite.z, bestSite.y, plinthRadius, 22)
      const yaw = unit(hash2(bestSite.ci, stationSeed, 947)) * Math.PI * 2
      placed.push({
        x: bestSite.x,
        y: bestSite.y,
        z: bestSite.z,
        yaw,
        archetype,
        look,
        seed: stationSeed,
        footprintRadius,
        plinthRadius,
      })
    }

    data.spaceBases = placed
  },
}
