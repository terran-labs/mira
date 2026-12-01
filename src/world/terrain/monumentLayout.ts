/**
 * Seed-driven procedural monument placement and gentle resonance field.
 * Pure TypeScript with zero Three.js or DOM imports so generation works identically in
 * workers, headless tests, and the server.
 */
import { defineParam } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { TerrainData, TerrainPass } from './generate'
import { fbm, hash2, rng, smoothstep, subSeed } from './noise'
import { distanceToPolyline, normalize2 } from './raster'
import { HeightSampler } from './sampler'

export const worldMonumentEffect = defineParam({
  id: 'world.monumentEffect',
  label: 'Landmark resonance effect',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export interface MonumentPlacement {
  x: number
  y: number
  z: number
  /** Unit facing vector in XZ (zero trig during deterministic placement). */
  dirX: number
  dirZ: number
  /** Biome archetype index (`terrain.look` 0..8). */
  kind: number
  /** Clearing radius around the structure (metres). */
  radius: number
  /** Visual scale multiplier (0.85..1.18). */
  scale: number
  /** Per-monument sub-seed for structural nuances and animation phase. */
  seed: number
}

const ARCHETYPE_RADIUS = [
  11, // 0 Volcanic: Caldera Gate Arch
  9,  // 1 Desert: Solar Obelisk & Sundial Ring
  15, // 2 Alpine: Megalithic Stone Circle
  11, // 3 Archipelago: Coral Sea Gate
  9,  // 4 Ice moon: Crystalline Prism & Halo
  13, // 5 Obsidian: Stargate Chevron Ring
  12, // 6 Badlands: Canyon Keystone Arch
  10, // 7 Moon: Lunar Monolith & Astrolabe
  13, // 8 Mire: Bioluminescent Dolmen Circle
] as const

const unit = (bits: number): number => (bits >>> 0) / 4294967296

function sampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size / 2
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

function liquidClear(data: TerrainData, x: number, z: number, pad: number): boolean {
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake && Math.hypot(wrapDelta(x, lake.x, data.size), wrapDelta(z, lake.z, data.size)) < lake.radius + 35) return false
  if (Math.hypot(wrapDelta(x, v.x, data.size), wrapDelta(z, v.z, data.size)) < v.radius * 1.04) return false
  for (const p of data.lava.pools) {
    if (Math.hypot(x - p.x, z - p.z) < p.radius + pad) return false
  }
  for (const r of data.lava.rivers) {
    const b = r.bounds
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (distanceToPolyline(r.points, false, x, z) - r.width * 0.5 < pad) return false
  }
  return true
}

export const monumentPass: TerrainPass = {
  name: 'monument',
  run(data) {
    const s = new HeightSampler(data)
    const L = data.layout
    const mSeed = subSeed(data.seed, 80)
    const next = rng(mSeed)
    const kind = Math.max(0, Math.min(8, Math.round(data.settings.look)))
    const scale = 0.88 + next() * 0.26
    const radius = Math.round((ARCHETYPE_RADIUS[kind] ?? 11) * scale)
    const size = data.size
    const half = size / 2
    const minFootR = L.volcano.radius * (1 + L.volcano.gentleStretch) + 52
    const maxR = Math.min(half * 0.9, Math.max(minFootR + 90, L.islandRadius * 0.92))
    const dry = data.settings.dry > 0
    const spawnMinDist = Math.max(88, 115 * Math.min(1, size / 2048))
    const n = { x: 0, y: 0, z: 0 }

    const candidates: [number, number][] = []
    for (const isle of L.isles) {
      for (let k = 0; k < 5; k++) {
        const [dx, dz] = normalize2(next() * 2 - 1, next() * 2 - 1)
        const rr = isle.radius * (0.1 + next() * 0.55)
        candidates.push([wrapCoord(isle.x + dx * rr, size), wrapCoord(isle.z + dz * rr, size)])
      }
    }
    for (let i = 0; i < 160; i++) {
      const [dx, dz] = normalize2(next() * 2 - 1, next() * 2 - 1)
      const rr = minFootR + (maxR - minFootR) * (0.12 + 0.88 * next())
      candidates.push([wrapCoord(dx * rr, size), wrapCoord(dz * rr, size)])
    }

    const tiers = [
      { minY: 4, minNy: 0.90, roadMin: 36, padMin: spawnMinDist, liqPad: 28 },
      { minY: 2.5, minNy: 0.82, roadMin: 30, padMin: spawnMinDist * 0.9, liqPad: 24 },
      { minY: 1, minNy: 0.72, roadMin: 22, padMin: 75, liqPad: 18 },
    ]

    let best: MonumentPlacement | null = null
    for (const tier of tiers) {
      let bestScore = -Infinity
      for (let ci = 0; ci < candidates.length; ci++) {
        const [cx, cz] = candidates[ci]
        const y = s.heightAt(cx, cz)
        if (!dry && y < tier.minY) continue
        if (s.normalAt(cx, cz, n).y < tier.minNy) continue
        if (sampleRoadDist(data, cx, cz) < tier.roadMin) continue
        if (!liquidClear(data, cx, cz, tier.liqPad)) continue

        let padMin = Infinity
        for (const p of L.spawns) {
          const d = Math.hypot(wrapDelta(cx, p.x, size), wrapDelta(cz, p.z, size))
          if (d < padMin) padMin = d
        }
        if (padMin < tier.padMin) continue

        let hitRoad = false
        for (const road of data.roads) {
          if (distanceToPolyline(road.points, road.closed, cx, cz) < tier.roadMin) { hitRoad = true; break }
        }
        if (hitRoad) continue

        const elev = smoothstep(4, 24, y) * (1 - 0.55 * smoothstep(85, 210, y))
        const reach = smoothstep(110, 230, padMin) * (1 - 0.35 * smoothstep(450, 760, padMin))
        const flat = (n.y - tier.minNy) / Math.max(0.05, 1 - tier.minNy)
        const jitter = unit(hash2(ci, data.seed, 809)) * 0.15
        const score = elev * 1.4 + reach * 1.2 + flat * 1.5 + jitter
        if (score > bestScore) {
          bestScore = score
          const fHash = hash2(ci, data.seed, 811)
          const [fx, fz] = normalize2(unit(fHash) * 2 - 1, unit(fHash >>> 16) * 2 - 1)
          best = { x: cx, y, z: cz, dirX: fx, dirZ: fz, kind, radius, scale, seed: fHash >>> 0 }
        }
      }
      if (best) break
    }
    data.monument = best
  },
}

/**
 * Restrained upward resonance float inside the landmark aperture (0 when outside or disabled).
 * Uses pure continuous acceleration; never teleports vehicles.
 */
export function monumentForceAt(
  data: TerrainData,
  clockSec: number,
  x: number,
  y: number,
  z: number,
  out: { x: number; y: number; z: number },
  strength: number = worldMonumentEffect.value,
): boolean {
  const m = data.monument
  if (!m || !(strength > 0) || !Number.isFinite(clockSec)) return false
  const wx = nearestImage(x, m.x, data.size)
  const wz = nearestImage(z, m.z, data.size)
  const dx = wx - m.x
  const dz = wz - m.z
  const dist = Math.hypot(dx, dz)
  const activeR = Math.max(4, m.radius * 0.65)
  if (dist >= activeR || y < m.y - 1.5 || y > m.y + 16 * m.scale) return false

  const falloff = smoothstep(activeR, activeR * 0.25, dist)
  const vFalloff = smoothstep(m.y + 16 * m.scale, m.y + 2, y)
  const phase = (m.seed & 1023) * 0.006 + clockSec * 1.8
  const pulse = 0.65 + 0.35 * Math.sin(phase)
  const lift = Math.min(9.5, (4.2 * pulse) * strength * falloff * vFalloff)
  const swirl = 1.6 * strength * falloff * vFalloff * Math.cos(phase * 0.5)

  out.y += lift
  out.x += (-dz / Math.max(1, dist)) * swirl * 0.4
  out.z += (dx / Math.max(1, dist)) * swirl * 0.4
  return true
}

/** Smooth organic rock/crystal modulation helper exported for procedural monument geometry builders. */
export function monumentReliefNoise(x: number, y: number, seed: number): number {
  return fbm(x, y, seed, 2)
}
