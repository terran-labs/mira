/**
 * Pure deterministic benthic seafloor rock spires and coral reef placement.
 * Zero Three.js or DOM imports so tests and terrain helpers run identically everywhere.
 */
import { wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep, subSeed } from './noise'
import { HeightSampler } from './sampler'

export const BENTHIC_KIND = {
  rockSpire: 0,
  boulderCluster: 1,
  tableCoral: 2,
  staghornCoral: 3,
  tubeCoral: 4,
} as const
export const BENTHIC_KIND_COUNT = 5
export const BENTHIC_STRIDE = 6 // x, y, z, scale, yaw, kind
export const MAX_BENTHIC_INSTANCES = 2200
export const MAX_BENTHIC_COLLIDERS = 48
export const MIN_BENTHIC_DEPTH = 9

export interface BenthicSpireCollider {
  x: number
  y: number
  z: number
  radius: number
  height: number
}

export interface BenthicLayout {
  /** Flat tuples: [x, y, z, scale, yaw, kind]. */
  instances: Float32Array
  colliders: BenthicSpireCollider[]
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

/**
 * Deterministic deep-ocean rock spire and coral formation layout for a world & sea level.
 * Strictly leaves shallow shores (`depth < 9 m`), dry worlds, and ice-world coral zones clear.
 */
export function buildBenthicLayout(
  data: TerrainData,
  sea: number,
  densityScale = 1,
): BenthicLayout {
  if (data.settings.dry > 0 || !(densityScale > 0) || !Number.isFinite(sea)) {
    return { instances: new Float32Array(0), colliders: [] }
  }
  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 85)
  const reefSeed = subSeed(data.seed, 86)
  const half = data.size / 2
  const spacing = Math.max(26, data.size / 84)
  const cells = Math.floor(data.size / spacing)
  const maxCount = Math.max(0, Math.min(MAX_BENTHIC_INSTANCES, Math.round(MAX_BENTHIC_INSTANCES * densityScale)))
  const iceBiome = Math.round(data.settings.look) === 4
  const n = { x: 0, y: 0, z: 0 }

  const out: number[] = []
  const colliderCandidates: BenthicSpireCollider[] = []

  for (let cz = 0; cz < cells; cz++) {
    for (let cx = 0; cx < cells; cx++) {
      const h = hash2(cx, cz, seed)
      const h2 = hash2(cx, cz, seed + 19)
      const x = -half + (cx + 0.15 + 0.7 * unit(h)) * spacing
      const z = -half + (cz + 0.15 + 0.7 * unit(h >>> 10)) * spacing

      const y = s.heightAt(x, z)
      const depth = sea - y
      if (depth < MIN_BENTHIC_DEPTH) continue
      if (s.normalAt(x, z, n).y < 0.72) continue

      const reefNoise = fbm(x * 0.0085, z * 0.0085, reefSeed, 2)
      const rockNoise = fbm(x * 0.011 + 31, z * 0.011 - 17, reefSeed + 5, 2)
      const roll = unit(h >>> 20)
      const pick = unit(h2)
      const sizeRoll = unit(h2 >>> 10)
      const yaw = unit(h2 >>> 20) * Math.PI * 2

      let kind = -1
      let scale = 1
      if (!iceBiome && depth >= MIN_BENTHIC_DEPTH && depth <= 42) {
        const groveChance = smoothstep(-0.08, 0.28, reefNoise) * 0.42 * densityScale * (1 - 0.45 * smoothstep(28, 42, depth))
        if (roll < groveChance) {
          kind = pick < 0.36 ? BENTHIC_KIND.tableCoral : pick < 0.72 ? BENTHIC_KIND.staghornCoral : BENTHIC_KIND.tubeCoral
          scale = 0.9 + sizeRoll * 1.35
        }
      }

      if (kind < 0 && depth >= 11) {
        const rockChance = (0.04 + 0.16 * smoothstep(0.02, 0.42, rockNoise)) * densityScale * smoothstep(11, 20, depth)
        if (roll < rockChance) {
          kind = pick < 0.4 ? BENTHIC_KIND.rockSpire : BENTHIC_KIND.boulderCluster
          const baseScale = kind === BENTHIC_KIND.rockSpire ? 0.85 + sizeRoll * 1.55 : 0.9 + sizeRoll * 1.3
          const maxSafeScale = kind === BENTHIC_KIND.rockSpire ? Math.max(0.7, (depth - 3.0) / 10) : 2.2
          scale = Math.min(baseScale, maxSafeScale)
        }
      }

      if (kind < 0) continue

      if (data.monument) {
        const dx = wrapDelta(x, data.monument.x, data.size)
        const dz = wrapDelta(z, data.monument.z, data.size)
        const mr = data.monument.radius + 6
        if (dx * dx + dz * dz < mr * mr) continue
      }

      if (out.length < maxCount * BENTHIC_STRIDE) {
        out.push(x, y, z, scale, yaw, kind)
        if (kind === BENTHIC_KIND.rockSpire && scale >= 0.78) {
          colliderCandidates.push({
            x, y, z, radius: 2.8 * scale, height: 10 * scale,
          })
        }
      }
    }
  }

  colliderCandidates.sort((a, b) => b.height - a.height || a.x - b.x || a.z - b.z)
  const colliders: BenthicSpireCollider[] = []
  for (const cand of colliderCandidates) {
    if (colliders.length >= MAX_BENTHIC_COLLIDERS) break
    const tooClose = colliders.some(
      c => Math.hypot(wrapDelta(cand.x, c.x, data.size), wrapDelta(cand.z, c.z, data.size)) < cand.radius + c.radius + 4,
    )
    if (!tooClose) colliders.push(cand)
  }

  return { instances: new Float32Array(out), colliders }
}
