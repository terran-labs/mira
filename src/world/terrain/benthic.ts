/**
 * Pure deterministic benthic seafloor rock spires and coral reef placement.
 * Zero Three.js or DOM imports so tests and terrain helpers run identically everywhere.
 */
import { wrapDelta } from '../../../shared/wrap'
import { waterChimneyContact, waterPlantWake } from '../../../shared/previewParams'
import { floraLivingArrival } from '../../../shared/livingArrivalParams'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep, subSeed } from './noise'
import { REEF_KIND, REEF_KIND_COUNT, REEF_KIND_HEIGHT } from './reefShapes'
import { HeightSampler } from './sampler'
import { lavaSurfaceAt } from './lava'
import { springCavePoolSurfaceAt } from './springCaveLayout'
import { inlandBodyClaims, waterBodiesForData } from '../water/waterProperties'
import { buildSunkenLayout } from './sunkenStructures'
import { structuralOccupancy } from './sceneryOccupancy'
import { reefCatalog } from './sceneryCatalog'
import { nearCavern } from './caves/cavernLayout'
import { hasMarsOceans } from './settings'
import { isFreshwaterWorld } from './worldTraits'

/** The formations, drawn by reefShapes.ts. Kinds below `tableCoral` are rock. */
export const BENTHIC_KIND = REEF_KIND
export const BENTHIC_KIND_COUNT = REEF_KIND_COUNT
export const BENTHIC_STRIDE = 7 // x, y, z, scale, yaw, kind, girth
export const MAX_BENTHIC_INSTANCES = 2600
export const MIN_BENTHIC_DEPTH = 9
/** Water kept over the top of every formation, metres. */
export const BENTHIC_HEADROOM = 2
/** The living arrival's fringe (#864): the shallowest water it stands in, metres, and the most pieces a world holds. */
export const FRINGE_SHALLOW = 3
export const FRINGE_MOST = 1400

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
  /**
   * The living arrival's shallow fringe (#864): small soft growth between the beach and the reef
   * proper, same tuples as `instances`. Empty unless `flora.livingArrival` is on. Kept apart from
   * `instances` on purpose: the sea animals read `instances` as obstacles and gathering places
   * (water/whaleSharks/world.ts), and nothing here may move where an animal goes. Every piece is
   * soft (`benthicSoft`), so the fringe adds no collider either.
   */
  fringe: Float32Array
  /** Seed of this world's formation shapes (`buildReefShape`). */
  shapeSeed: number
  /** Biome palette index (`terrain.look` 0..8) used to build reef shapes and colors. */
  look: number
}

const worldReefs = new WeakMap<TerrainData, { sea: number; chimneyContact: boolean; living: boolean; layout: BenthicLayout }>()

/** Both visual passes use the same placements for this terrain generation and water level. */
export function worldReefLayout(data: TerrainData, sea: number): BenthicLayout {
  const prior = worldReefs.get(data)
  const chimneyContact = waterChimneyContact.value > 0
  const living = floraLivingArrival.value > 0
  if (prior?.sea === sea && prior.chimneyContact === chimneyContact && prior.living === living) return prior.layout
  const layout = buildBenthicLayout(data, sea, 1, living)
  worldReefs.set(data, { sea, chimneyContact, living, layout })
  return layout
}

/**
 * Whether a formation is solid to vehicles. Spires, arches, every table, tube stand and brain
 * dome, and the larger boulders, crystals, and chimneys are; antlers, fans, anemones
 * and small growth are brushed through like plants.
 * It depends only on the layout, never on the graphics level, so every player in a room
 * meets the same obstacles.
 */
const MIN_SOLID_SCALE = new Float64Array(REEF_KIND_COUNT)
MIN_SOLID_SCALE.fill(Infinity)
for (let kind = 0; kind < REEF_KIND_COUNT; kind++) {
  const entry = reefCatalog[kind]
  if (!entry) continue
  let minScale = Infinity
  for (const part of Object.values(entry.parts)) {
    if (part.tier === 'solid' && part.minimumScale < minScale) minScale = part.minimumScale
  }
  MIN_SOLID_SCALE[kind] = minScale
}

/**
 * Stony corals (tables, brain domes, tube stands) are limestone: they never bend, at any size.
 * Below the catalog's `minimumScale` they used to be brushed through on a tilting spring, so a
 * 3 m stone table rocked like a reed. Now every one is a firm obstacle wrapped where it is
 * drawn (issue 465). The soft reef (antlers, fans, anemones) flexes in its shader instead.
 */
export const STONY_REEF_KINDS: readonly number[] = [REEF_KIND.tableCoral, REEF_KIND.brainCoral, REEF_KIND.tubeCoral]
export const benthicStony = (kind: number): boolean => kind === REEF_KIND.tableCoral || kind === REEF_KIND.brainCoral || kind === REEF_KIND.tubeCoral

/**
 * Soft reef growth that sways with the current and bends away from what passes: never solid,
 * never on a tilting spring, drawn flexing by the reef's shader (BenthicReef.ts).
 */
export const benthicSoft = (kind: number): boolean =>
  kind === REEF_KIND.staghornCoral || kind === REEF_KIND.fanCoral || kind === REEF_KIND.anemoneCrown

export function benthicSolid(kind: number, scale: number): boolean {
  // Even the smallest placed chimney has a substantial stack and side mouths.
  if (kind === REEF_KIND.hydroChimney && waterChimneyContact.value > 0) return true
  // Every stony coral is solid with the preview on (water.plantWake, world-scoped so a room agrees); off, the sizes as shipped.
  if (waterPlantWake.value > 0 && benthicStony(kind)) return true
  return kind >= 0 && kind < MIN_SOLID_SCALE.length && scale >= MIN_SOLID_SCALE[kind]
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

/**
 * Every kind any sea grows (issue 533's audit): each biome's coral, the arch, and the rock,
 * chimneys and crystal clusters of the deep (`buildBenthicLayout`'s rock roll).
 */
export function reefKindsGrown(): number[] {
  const kinds = new Set<number>([REEF_KIND.coralArch, REEF_KIND.rockSpire, REEF_KIND.boulderCluster, REEF_KIND.hydroChimney, REEF_KIND.crystalCluster])
  for (const table of [ARCHIPELAGO_WEIGHTS, MIRE_WEIGHTS, ALPINE_WEIGHTS, BADLANDS_WEIGHTS, DESERT_WEIGHTS, VOLCANIC_WEIGHTS]) for (const [kind] of table) kinds.add(kind)
  return [...kinds].sort((a, b) => a - b)
}

function biomeWeightsForLook(look: number): readonly (readonly [number, number])[] {
  if (look === 3) return ARCHIPELAGO_WEIGHTS
  if (look === 8) return MIRE_WEIGHTS
  if (look === 2) return ALPINE_WEIGHTS
  if (look === 6) return BADLANDS_WEIGHTS
  if (look === 1) return DESERT_WEIGHTS
  return VOLCANIC_WEIGHTS
}

function pickBiomeCoralKind(weights: readonly (readonly [number, number])[], roll: number, archFits: boolean): number {
  if (roll < 0.07 && archFits) return REEF_KIND.coralArch
  const u = Math.max(0, Math.min(0.999999, (roll - 0.07) / 0.93))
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
  living = false,
): BenthicLayout {
  const shapeSeed = subSeed(data.seed, 88)
  const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
  if (data.settings.dry > 0 || hasMarsOceans(data.settings) || !(densityScale > 0) || !Number.isFinite(sea)) {
    return { instances: new Float32Array(0), colliders: [], fringe: new Float32Array(0), shapeSeed, look }
  }
  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 85)
  const reefSeed = subSeed(data.seed, 86)
  const half = data.size / 2
  const spacing = Math.max(26, data.size / 84)
  const cells = Math.floor(data.size / spacing)
  const maxCount = Math.max(0, Math.min(MAX_BENTHIC_INSTANCES, Math.round(MAX_BENTHIC_INSTANCES * densityScale)))
  const freshWater = isFreshwaterWorld(data)
  const iceBiome = look === 4
  const n = { x: 0, y: 0, z: 0 }
  const wrecks = buildSunkenLayout(data, sea)
  const occupancy = structuralOccupancy(data, wrecks)

  const out: number[] = []
  const colliders: BenthicCollider[] = []
  const maxLen = maxCount * BENTHIC_STRIDE
  const biomeWeights = biomeWeightsForLook(look)
  const archHeight = REEF_KIND_HEIGHT[BENTHIC_KIND.coralArch]
  const size = data.size
  const monument = data.monument
  const monumentR2 = monument ? (monument.radius + 6) * (monument.radius + 6) : 0
  const seed19 = seed + 19, seed31 = seed + 31, seed43 = seed + 43, seed57 = seed + 57, seed71 = seed + 71, seed7 = seed + 7

  outer: for (let cz = 0; cz < cells; cz++) {
    for (let cx = 0; cx < cells; cx++) {
      if (out.length >= maxLen) break outer
      // One whole hash per roll. (Shifted bits of one hash, read as a 32-bit fraction, are all
      // near zero: every cell was filled, at its smallest size, facing the same way.)
      const x = -half + (cx + 0.15 + 0.7 * unit(hash2(cx, cz, seed))) * spacing
      const z = -half + (cz + 0.15 + 0.7 * unit(hash2(cx, cz, seed19))) * spacing

      const y = s.heightAt(x, z)
      const depth = sea - y
      if (depth < MIN_BENTHIC_DEPTH) continue
      if ((data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) || (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea)) continue
      // #563: any recorded inland body above the sea also keeps reefs out (added exclusion only).
      if (inlandBodyClaims(waterBodiesForData(data, sea), x, z, sea)) continue
      if (nearCavern(data, x, z, 12)) continue
      const flat = s.normalAt(x, z, n).y
      if (flat < 0.72) continue

      const rockNoise = fbm(x * 0.011 + 31, z * 0.011 - 17, reefSeed + 5, 2)
      const roll = unit(hash2(cx, cz, seed31))
      const pick = unit(hash2(cx, cz, seed43))
      const boulderPick = pick >= 0.44
      const sizeRoll = unit(hash2(cx, cz, seed57))
      const yaw = unit(hash2(cx, cz, seed71)) * Math.PI * 2
      // An arch wants level ground under both feet and water over its crown.
      const archFits = flat >= 0.9 && (depth - BENTHIC_HEADROOM) / archHeight >= 0.85

      let kind = -1
      let scale = 1
      if (!iceBiome && !freshWater) {
        // Groves are thickest in the lit shallows and thin out, but do not stop, in the deep.
        const reefNoise = fbm(x * 0.0085, z * 0.0085, reefSeed, 2)
        const groveChance = smoothstep(-0.08, 0.28, reefNoise) * 0.9 * densityScale * (1 - 0.5 * smoothstep(28, 58, depth))
        if (roll < groveChance) {
          kind = pickBiomeCoralKind(biomeWeights, pick, archFits)
          scale = kind === BENTHIC_KIND.coralArch
            ? 0.9 + sizeRoll * 0.6
            : kind === BENTHIC_KIND.anemoneCrown
              ? 0.92 + sizeRoll * 1.25
              : 0.9 + sizeRoll * 1.35
        }
      }

      if (kind < 0 && depth >= 11) {
        const rockChance = (0.2 + 0.6 * smoothstep(0.02, 0.42, rockNoise)) * densityScale * smoothstep(11, 20, depth)
        if (roll < rockChance && (!freshWater || boulderPick)) {
          // Out in the deep, chimneys and crystal clusters dot rocky fissures; Ice seas keep strictly to rock.
          kind = pick < 0.05 && archFits && !iceBiome ? BENTHIC_KIND.coralArch
            : !iceBiome && pick < 0.14 ? (look === 2 || look === 5 ? BENTHIC_KIND.crystalCluster : BENTHIC_KIND.hydroChimney)
            : !boulderPick ? BENTHIC_KIND.rockSpire
            : BENTHIC_KIND.boulderCluster
          scale = kind === BENTHIC_KIND.coralArch ? 0.9 + sizeRoll * 0.6
            : kind === BENTHIC_KIND.rockSpire ? 0.85 + sizeRoll * 1.55
            : 0.9 + sizeRoll * 1.3
        }
      }

      if (kind < 0) continue
      scale = Math.min(scale, (depth - BENTHIC_HEADROOM) / REEF_KIND_HEIGHT[kind])
      if (scale < 0.5) continue

      if (monument) {
        const dx = wrapDelta(x, monument.x, size)
        const dz = wrapDelta(z, monument.z, size)
        if (dx * dx + dz * dz < monumentR2) continue
      }
      // Nothing grows through a wreck; arches stand a little further off.
      const reach = kind === BENTHIC_KIND.coralArch ? 12 : 3
      let nearWreck = false
      for (let wi = 0; wi < wrecks.length; wi++) {
        const w = wrecks[wi]
        const dx = wrapDelta(x, w.x, size), dz = wrapDelta(z, w.z, size)
        const r = w.radius + reach
        if (dx * dx + dz * dz < r * r) { nearWreck = true; break }
      }
      if (nearWreck) continue

      const index = out.length / BENTHIC_STRIDE
      // An arch keeps its proportions so its gap stays drivable; the rest vary in girth.
      const girth = kind === BENTHIC_KIND.coralArch ? scale : scale * (0.85 + 0.3 * unit(hash2(index, kind, seed7)))
      const entry = reefCatalog[kind]
      const radius = entry.radius * girth
      if (occupancy.overlaps(x, z, radius, entry.clearance)) continue
      occupancy.register({ x, z, radius, clearance: entry.clearance, category: 'reef' })
      out.push(x, y, z, scale, yaw, kind, girth)
      if (benthicSolid(kind, scale)) colliders.push({ index, x, y, z, scale, girth, yaw, kind })
    }
  }

  // The living arrival's shallow fringe (#864). The reef above starts at nine metres, so the first
  // stretch off every beach had no coral at all. With the setting on, small soft growth (anemones,
  // sea fans, staghorn antlers) stands in three to nine metres on a lattice of its own, thickest on
  // the sea world. It rolls its own hashes after the reef is placed, so the reef is the same either way.
  const fringe: number[] = []
  if (living && !iceBiome && !freshWater) {
    const fSeed = subSeed(data.seed, 864)
    const step = spacing / 2
    const fCells = Math.floor(size / step)
    const weight = (look === 3 ? 1 : 0.5) * densityScale
    for (let cz = 0; cz < fCells && fringe.length < FRINGE_MOST * BENTHIC_STRIDE; cz++) {
      for (let cx = 0; cx < fCells && fringe.length < FRINGE_MOST * BENTHIC_STRIDE; cx++) {
        // A whole-world share first, so the cap can never starve one side of the map.
        const roll = unit(hash2(cx, cz, fSeed))
        if (roll >= 0.5 * weight) continue
        const x = -half + (cx + 0.15 + 0.7 * unit(hash2(cx, cz, fSeed + 19))) * step
        const z = -half + (cz + 0.15 + 0.7 * unit(hash2(cx, cz, fSeed + 31))) * step
        const y = s.heightAt(x, z)
        const depth = sea - y
        if (depth < FRINGE_SHALLOW || depth >= MIN_BENTHIC_DEPTH) continue
        if ((data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) || (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea)) continue
        if (inlandBodyClaims(waterBodiesForData(data, sea), x, z, sea)) continue
        if (nearCavern(data, x, z, 12)) continue
        if (s.normalAt(x, z, n).y < 0.8) continue
        const grove = fbm(x * 0.02 + 7, z * 0.02 - 3, fSeed + 5, 2)
        if (roll >= 0.5 * weight * smoothstep(-0.2, 0.2, grove)) continue
        const pick = unit(hash2(cx, cz, fSeed + 43))
        const kind = pick < 0.4 ? BENTHIC_KIND.anemoneCrown : pick < 0.72 ? BENTHIC_KIND.fanCoral : BENTHIC_KIND.staghornCoral
        // Small, and always under water with room to spare: a third to two thirds of the water's depth.
        const scale = Math.min(0.5 + 0.45 * unit(hash2(cx, cz, fSeed + 57)), (depth - 1.2) / REEF_KIND_HEIGHT[kind])
        if (scale < 0.3) continue
        if (monument) {
          const dx = wrapDelta(x, monument.x, size), dz = wrapDelta(z, monument.z, size)
          if (dx * dx + dz * dz < monumentR2) continue
        }
        let nearWreck = false
        for (let wi = 0; wi < wrecks.length; wi++) {
          const w = wrecks[wi]
          const dx = wrapDelta(x, w.x, size), dz = wrapDelta(z, w.z, size)
          const r = w.radius + 3
          if (dx * dx + dz * dz < r * r) { nearWreck = true; break }
        }
        if (nearWreck) continue
        const girth = scale * (0.85 + 0.3 * unit(hash2(cx, cz, fSeed + 7)))
        const entry = reefCatalog[kind]
        const radius = entry.radius * girth
        if (occupancy.overlaps(x, z, radius, entry.clearance)) continue
        occupancy.register({ x, z, radius, clearance: entry.clearance, category: 'reef' })
        fringe.push(x, y, z, scale, unit(hash2(cx, cz, fSeed + 71)) * Math.PI * 2, kind, girth)
      }
    }
  }

  return { instances: new Float32Array(out), colliders, fringe: new Float32Array(fringe), shapeSeed, look }
}
