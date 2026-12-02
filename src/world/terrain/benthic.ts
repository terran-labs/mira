/**
 * Pure deterministic benthic seafloor rock spires and coral reef placement.
 * Zero Three.js or DOM imports so tests and terrain helpers run identically everywhere.
 */
import { wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep, subSeed } from './noise'
import { REEF_KIND, REEF_KIND_COUNT, REEF_KIND_HEIGHT } from './reefShapes'
import { HeightSampler } from './sampler'
import { buildSunkenLayout } from './sunkenStructures'

/** The formations, drawn by reefShapes.ts. Kinds below `tableCoral` are rock. */
export const BENTHIC_KIND = REEF_KIND
export const BENTHIC_KIND_COUNT = REEF_KIND_COUNT
export const BENTHIC_STRIDE = 7 // x, y, z, scale, yaw, kind, girth
export const MAX_BENTHIC_INSTANCES = 2600
export const MIN_BENTHIC_DEPTH = 9
/** Water kept over the top of every formation, metres. */
export const BENTHIC_HEADROOM = 2

/** A formation a vehicle cannot pass through: `index` is its place in `instances`. */
export interface BenthicCollider {
  index: number
  x: number
  y: number
  z: number
  /** Vertical scale, and the horizontal one (`girth`) the mesh is drawn with. */
  scale: number
  girth: number
  yaw: number
  kind: number
}

export interface BenthicLayout {
  /** Flat tuples: [x, y, z, scale, yaw, kind, girth]. */
  instances: Float32Array
  /** The solid formations, in instance order. Every one is drawn at every graphics level. */
  colliders: BenthicCollider[]
  /** Seed of this world's formation shapes (`buildReefShape`). */
  shapeSeed: number
}

/**
 * Whether a formation is solid to vehicles. Spires, arches and the larger boulders, tables,
 * tube stands and domes are; antlers, fans and small growth are brushed through like plants.
 * It depends only on the layout, never on the graphics level, so every player in a room
 * meets the same obstacles.
 */
export function benthicSolid(kind: number, scale: number): boolean {
  switch (kind) {
    case REEF_KIND.rockSpire:
    case REEF_KIND.coralArch: return true
    case REEF_KIND.boulderCluster: return scale >= 1.5
    case REEF_KIND.tableCoral: return scale >= 1.3
    case REEF_KIND.tubeCoral: return scale >= 1.15
    case REEF_KIND.brainCoral: return scale >= 1.4
    default: return false
  }
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

/**
 * Deterministic deep-ocean rock spire and coral formation layout for a world & sea level.
 * Strictly leaves shallow shores (`depth < 9 m`), dry worlds, and ice-world coral zones clear,
 * and keeps every formation's top `BENTHIC_HEADROOM` under the surface.
 */
export function buildBenthicLayout(
  data: TerrainData,
  sea: number,
  densityScale = 1,
): BenthicLayout {
  const shapeSeed = subSeed(data.seed, 88)
  if (data.settings.dry > 0 || !(densityScale > 0) || !Number.isFinite(sea)) {
    return { instances: new Float32Array(0), colliders: [], shapeSeed }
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
  const wrecks = buildSunkenLayout(data, sea)

  const out: number[] = []
  const colliders: BenthicCollider[] = []
  /** The largest scale that keeps `kind` under the sea at this depth. */
  const fits = (kind: number, depth: number): number => (depth - BENTHIC_HEADROOM) / REEF_KIND_HEIGHT[kind]

  for (let cz = 0; cz < cells; cz++) {
    for (let cx = 0; cx < cells; cx++) {
      // One whole hash per roll. (Shifted bits of one hash, read as a 32-bit fraction, are all
      // near zero: every cell was filled, at its smallest size, facing the same way.)
      const roll01 = (stream: number): number => unit(hash2(cx, cz, seed + stream))
      const x = -half + (cx + 0.15 + 0.7 * roll01(0)) * spacing
      const z = -half + (cz + 0.15 + 0.7 * roll01(19)) * spacing

      const y = s.heightAt(x, z)
      const depth = sea - y
      if (depth < MIN_BENTHIC_DEPTH) continue
      const flat = s.normalAt(x, z, n).y
      if (flat < 0.72) continue

      const reefNoise = fbm(x * 0.0085, z * 0.0085, reefSeed, 2)
      const rockNoise = fbm(x * 0.011 + 31, z * 0.011 - 17, reefSeed + 5, 2)
      const roll = roll01(31)
      const pick = roll01(43)
      const sizeRoll = roll01(57)
      const yaw = roll01(71) * Math.PI * 2
      // An arch wants level ground under both feet and water over its crown.
      const archFits = flat >= 0.9 && fits(BENTHIC_KIND.coralArch, depth) >= 0.85

      let kind = -1
      let scale = 1
      if (!iceBiome) {
        // Groves are thickest in the lit shallows and thin out, but do not stop, in the deep.
        const groveChance = smoothstep(-0.08, 0.28, reefNoise) * 0.9 * densityScale * (1 - 0.5 * smoothstep(28, 58, depth))
        if (roll < groveChance) {
          kind = pick < 0.07 && archFits ? BENTHIC_KIND.coralArch
            : pick < 0.27 ? BENTHIC_KIND.tableCoral
            : pick < 0.47 ? BENTHIC_KIND.staghornCoral
            : pick < 0.67 ? BENTHIC_KIND.tubeCoral
            : pick < 0.85 ? BENTHIC_KIND.fanCoral
            : BENTHIC_KIND.brainCoral
          scale = kind === BENTHIC_KIND.coralArch ? 0.9 + sizeRoll * 0.6 : 0.9 + sizeRoll * 1.35
        }
      }

      if (kind < 0 && depth >= 11) {
        const rockChance = (0.2 + 0.6 * smoothstep(0.02, 0.42, rockNoise)) * densityScale * smoothstep(11, 20, depth)
        if (roll < rockChance) {
          // Out in the deep, the odd arch stands among the rocks. Ice seas keep to rock.
          kind = pick < 0.05 && archFits && !iceBiome ? BENTHIC_KIND.coralArch
            : pick < 0.4 ? BENTHIC_KIND.rockSpire
            : BENTHIC_KIND.boulderCluster
          scale = kind === BENTHIC_KIND.coralArch ? 0.9 + sizeRoll * 0.6
            : kind === BENTHIC_KIND.rockSpire ? 0.85 + sizeRoll * 1.55
            : 0.9 + sizeRoll * 1.3
        }
      }

      if (kind < 0) continue
      scale = Math.min(scale, fits(kind, depth))
      if (scale < 0.5) continue

      if (data.monument) {
        const dx = wrapDelta(x, data.monument.x, data.size)
        const dz = wrapDelta(z, data.monument.z, data.size)
        const mr = data.monument.radius + 6
        if (dx * dx + dz * dz < mr * mr) continue
      }
      // Nothing grows through a wreck; arches stand a little further off.
      const reach = kind === BENTHIC_KIND.coralArch ? 12 : 3
      if (wrecks.some(w => Math.hypot(wrapDelta(x, w.x, data.size), wrapDelta(z, w.z, data.size)) < w.radius + reach)) continue

      if (out.length < maxCount * BENTHIC_STRIDE) {
        const index = out.length / BENTHIC_STRIDE
        // An arch keeps its proportions so its gap stays drivable; the rest vary in girth.
        const girth = kind === BENTHIC_KIND.coralArch ? scale : scale * (0.85 + 0.3 * unit(hash2(index, kind, seed + 7)))
        out.push(x, y, z, scale, yaw, kind, girth)
        if (benthicSolid(kind, scale)) colliders.push({ index, x, y, z, scale, girth, yaw, kind })
      }
    }
  }

  return { instances: new Float32Array(out), colliders, shapeSeed }
}
