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
import { structuralOccupancy } from './sceneryOccupancy'
import { reefCatalog } from './sceneryCatalog'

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
  /** Biome palette index (`terrain.look` 0..8) used to build reef shapes and colors. */
  look: number
}

const worldReefs = new WeakMap<TerrainData, { sea: number; layout: BenthicLayout }>()

/** Both visual passes use the same placements for this terrain generation and water level. */
export function worldReefLayout(data: TerrainData, sea: number): BenthicLayout {
  const prior = worldReefs.get(data)
  if (prior?.sea === sea) return prior.layout
  const layout = buildBenthicLayout(data, sea)
  worldReefs.set(data, { sea, layout })
  return layout
}

/**
 * Whether a formation is solid to vehicles. Spires, arches and the larger boulders, tables,
 * tube stands, domes, crystals, and chimneys are; antlers, fans, anemones
 * and small growth are brushed through like plants.
 * It depends only on the layout, never on the graphics level, so every player in a room
 * meets the same obstacles.
 */
export function benthicSolid(kind: number, scale: number): boolean {
  const entry = reefCatalog[kind]
  return !!entry && Object.values(entry.parts).some(part => part.tier === 'solid' && scale >= part.minimumScale)
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

/**
 * What grows in each sea, as shares that sum to 1. No mushrooms: they belong to the land
 * grottos (#37, #186) and never spawn under water. `REEF_KIND.seaMushroom` and its shape stay
 * in reefShapes.ts for that work.
 */
const ARCHIPELAGO_WEIGHTS: readonly (readonly [number, number])[] = [
  [REEF_KIND.tableCoral, 0.16], [REEF_KIND.staghornCoral, 0.16], [REEF_KIND.tubeCoral, 0.15],
  [REEF_KIND.fanCoral, 0.15], [REEF_KIND.brainCoral, 0.13], [REEF_KIND.anemoneCrown, 0.12],
  [REEF_KIND.hydroChimney, 0.07], [REEF_KIND.crystalCluster, 0.06],
]
const MIRE_WEIGHTS: readonly (readonly [number, number])[] = [
  [REEF_KIND.anemoneCrown, 0.28], [REEF_KIND.hydroChimney, 0.20], [REEF_KIND.tubeCoral, 0.17],
  [REEF_KIND.fanCoral, 0.14], [REEF_KIND.brainCoral, 0.11], [REEF_KIND.crystalCluster, 0.10],
]
const ALPINE_WEIGHTS: readonly (readonly [number, number])[] = [
  [REEF_KIND.crystalCluster, 0.34], [REEF_KIND.hydroChimney, 0.23], [REEF_KIND.tubeCoral, 0.15],
  [REEF_KIND.staghornCoral, 0.12], [REEF_KIND.fanCoral, 0.09], [REEF_KIND.anemoneCrown, 0.07],
]
const BADLANDS_WEIGHTS: readonly (readonly [number, number])[] = [
  [REEF_KIND.hydroChimney, 0.31], [REEF_KIND.crystalCluster, 0.26], [REEF_KIND.tableCoral, 0.16],
  [REEF_KIND.anemoneCrown, 0.16], [REEF_KIND.brainCoral, 0.06], [REEF_KIND.fanCoral, 0.05],
]
const DESERT_WEIGHTS: readonly (readonly [number, number])[] = [
  [REEF_KIND.tableCoral, 0.26], [REEF_KIND.anemoneCrown, 0.19], [REEF_KIND.crystalCluster, 0.17],
  [REEF_KIND.fanCoral, 0.16], [REEF_KIND.brainCoral, 0.13], [REEF_KIND.hydroChimney, 0.09],
]
const VOLCANIC_WEIGHTS: readonly (readonly [number, number])[] = [
  [REEF_KIND.crystalCluster, 0.34], [REEF_KIND.hydroChimney, 0.30], [REEF_KIND.anemoneCrown, 0.19],
  [REEF_KIND.tubeCoral, 0.17],
]

function biomeWeightsForLook(look: number): readonly (readonly [number, number])[] {
  if (look === 3) return ARCHIPELAGO_WEIGHTS
  if (look === 8) return MIRE_WEIGHTS
  if (look === 2) return ALPINE_WEIGHTS
  if (look === 6) return BADLANDS_WEIGHTS
  if (look === 1) return DESERT_WEIGHTS
  return VOLCANIC_WEIGHTS
}

function pickBiomeCoralKind(look: number, roll: number, archFits: boolean): number {
  if (roll < 0.07 && archFits) return REEF_KIND.coralArch
  const u = Math.max(0, Math.min(0.999999, (roll - 0.07) / 0.93))
  const weights = biomeWeightsForLook(look)
  let acc = 0
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i][1]
    if (u < acc) return weights[i][0]
  }
  return weights[weights.length - 1][0]
}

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
  const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
  if (data.settings.dry > 0 || !(densityScale > 0) || !Number.isFinite(sea)) {
    return { instances: new Float32Array(0), colliders: [], shapeSeed, look }
  }
  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 85)
  const reefSeed = subSeed(data.seed, 86)
  const half = data.size / 2
  const spacing = Math.max(26, data.size / 84)
  const cells = Math.floor(data.size / spacing)
  const maxCount = Math.max(0, Math.min(MAX_BENTHIC_INSTANCES, Math.round(MAX_BENTHIC_INSTANCES * densityScale)))
  const iceBiome = look === 4
  const n = { x: 0, y: 0, z: 0 }
  const wrecks = buildSunkenLayout(data, sea)
  const occupancy = structuralOccupancy(data, wrecks)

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
          kind = pickBiomeCoralKind(look, pick, archFits)
          scale = kind === BENTHIC_KIND.coralArch
            ? 0.9 + sizeRoll * 0.6
            : kind === BENTHIC_KIND.anemoneCrown
              ? 0.92 + sizeRoll * 1.25
              : 0.9 + sizeRoll * 1.35
        }
      }

      if (kind < 0 && depth >= 11) {
        const rockChance = (0.2 + 0.6 * smoothstep(0.02, 0.42, rockNoise)) * densityScale * smoothstep(11, 20, depth)
        if (roll < rockChance) {
          // Out in the deep, chimneys and crystal clusters dot rocky fissures; Ice seas keep strictly to rock.
          kind = pick < 0.05 && archFits && !iceBiome ? BENTHIC_KIND.coralArch
            : !iceBiome && pick < 0.14 ? (look === 2 || look === 5 ? BENTHIC_KIND.crystalCluster : BENTHIC_KIND.hydroChimney)
            : pick < 0.44 ? BENTHIC_KIND.rockSpire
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
        const entry = reefCatalog[kind]
        const radius = entry.radius * girth
        if (occupancy.overlaps(x, z, radius, entry.clearance)) continue
        occupancy.register({ x, z, radius, clearance: entry.clearance, category: 'reef' })
        out.push(x, y, z, scale, yaw, kind, girth)
        if (benthicSolid(kind, scale)) colliders.push({ index, x, y, z, scale, girth, yaw, kind })
      }
    }
  }

  return { instances: new Float32Array(out), colliders, shapeSeed, look }
}
