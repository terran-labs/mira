/**
 * Pure deterministic benthic seafloor rock spires and coral reef placement.
 * Zero Three.js or DOM imports so tests and terrain helpers run identically everywhere.
 */
import { wrapDelta } from '../../../shared/wrap'
import { waterChimneyContact, waterPlantWake } from '../../../shared/previewParams'
import { drain, type SliceStep } from '../../core/sliced'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep, subSeed } from './noise'
import { REEF_KIND, REEF_KIND_COUNT, REEF_KIND_HEIGHT } from './reefConstants'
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
import { keepRocks, settled } from './madeGround'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'

/** The formations, drawn by reefShapes.ts. Kinds below `tableCoral` are rock. */
export const BENTHIC_KIND = REEF_KIND
export const BENTHIC_KIND_COUNT = REEF_KIND_COUNT
export const BENTHIC_STRIDE = 7 // x, y, z, scale, yaw, kind, girth
export const MAX_BENTHIC_INSTANCES = 2600
export const MIN_BENTHIC_DEPTH = 9
/** Water kept over the top of every formation, metres. */
export const BENTHIC_HEADROOM = 2
/** Least upward part of the bed's normal a formation stands on, and an arch, which wants level ground under both feet. */
const MIN_BENTHIC_UP = 0.72, MIN_ARCH_UP = 0.9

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
  /** On shaped ground, each formation's place in the list the world was made with, which its colour is drawn from. */
  from?: number[]
}

const worldReefs = new WeakMap<TerrainData, { sea: number; chimneyContact: boolean; seaFrozen: boolean; layout: BenthicLayout }>()

/** Both visual passes use the same placements for this terrain generation and water level. */
export function worldReefLayout(data: TerrainData, sea: number, seaFrozen = false): BenthicLayout {
  return drain(worldReefLayoutSteps(data, sea, seaFrozen))
}

/** `worldReefLayout`, a few rows of the sea at a time. */
export function* worldReefLayoutSteps(data: TerrainData, sea: number, seaFrozen = false): Generator<SliceStep, BenthicLayout> {
  const chimneyContact = waterChimneyContact.value > 0
  const known = () => {
    const prior = worldReefs.get(data)
    return prior?.sea === sea && prior.chimneyContact === chimneyContact && prior.seaFrozen === seaFrozen ? prior.layout : undefined
  }
  const prior = known()
  if (prior) return prior
  const layout = data.made ? standingReef(data, sea, yield* worldReefLayoutSteps(data.made, sea, seaFrozen)) : yield* buildBenthicLayoutSteps(data, sea, 1, seaFrozen)
  // Somebody who could not wait may have made it meanwhile: there is one layout a world.
  const meanwhile = known()
  if (meanwhile) return meanwhile
  worldReefs.set(data, { sea, chimneyContact, seaFrozen, layout })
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

/** Each formation of a reef as one rock. */
function formations(instances: Float32Array): { x: number; y: number; z: number; radius: number; at: number }[] {
  return Array.from({ length: instances.length / BENTHIC_STRIDE }, (_, i) => {
    const at = i * BENTHIC_STRIDE
    return { x: instances[at], y: instances[at + 1], z: instances[at + 2], radius: reefCatalog[instances[at + 5]].radius * instances[at + 6], at }
  })
}

/** The reef the world was made with, as a bed somebody has shaped now holds it: gone where it is too shallow or steep (#542). */
function standingReef(data: TerrainData, sea: number, laid: BenthicLayout): BenthicLayout {
  const now = new HeightSampler(data), n = { x: 0, y: 1, z: 0 }, was = laid.instances, rocks = formations(was)
  const out: number[] = [], colliders: BenthicCollider[] = [], from: number[] = []
  for (const rock of settled(now, 'reef', rocks, 0)) {
    const { at, x, y, z } = rock
    const scale = was[at + 3], yaw = was[at + 4], kind = was[at + 5], girth = was[at + 6]
    // The same object comes back where the ground under it did not change.
    if (rock !== rocks[at / BENTHIC_STRIDE]) {
      if (sea - y < MIN_BENTHIC_DEPTH || scale * REEF_KIND_HEIGHT[kind] > sea - y - BENTHIC_HEADROOM) continue
      if (now.normalAt(x, z, n).y < (kind === BENTHIC_KIND.coralArch ? MIN_ARCH_UP : MIN_BENTHIC_UP)) continue
    }
    const index = from.push(at / BENTHIC_STRIDE) - 1
    out.push(x, y, z, scale, yaw, kind, girth)
    if (benthicSolid(kind, scale)) colliders.push({ index, x, y, z, scale, girth, yaw, kind })
  }
  return { ...laid, instances: new Float32Array(out), colliders, from }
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
  seaFrozen = false,
): BenthicLayout {
  if (data.made) return standingReef(data, sea, densityScale === 1 ? worldReefLayout(data.made, sea, seaFrozen) : buildBenthicLayout(data.made, sea, densityScale, seaFrozen))
  return drain(buildBenthicLayoutSteps(data, sea, densityScale, seaFrozen))
}

function* buildBenthicLayoutSteps(data: TerrainData, sea: number, densityScale = 1, seaFrozen = false): Generator<SliceStep, BenthicLayout> {
  const shapeSeed = subSeed(data.seed, 88)
  const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
  const ctx = resolveBiomeContext({ settings: data.settings, layout: data.layout, sea, seaKind: 1, seaFrozen })
  const allowCoral = isFeaturePermitted(ctx, 'geology:benthic-coral')
  const allowRock = isFeaturePermitted(ctx, 'geology:benthic-rock')
  if ((!allowCoral && !allowRock) || data.settings.dry > 0 || hasMarsOceans(data.settings) || !(densityScale > 0) || !Number.isFinite(sea)) {
    return { instances: new Float32Array(0), colliders: [], shapeSeed, look }
  }
  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 85)
  const reefSeed = subSeed(data.seed, 86)
  const half = data.size / 2
  const spacing = Math.max(26, data.size / 84)
  const cells = Math.floor(data.size / spacing)
  const maxCount = Math.max(0, Math.min(MAX_BENTHIC_INSTANCES, Math.round(MAX_BENTHIC_INSTANCES * densityScale)))
  const freshWater = isFreshwaterWorld(data)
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

  yield
  outer: for (let cz = 0; cz < cells; cz++) {
    if (cz > 0 && cz % 8 === 0) yield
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
      if (flat < MIN_BENTHIC_UP) continue

      const rockNoise = fbm(x * 0.011 + 31, z * 0.011 - 17, reefSeed + 5, 2)
      const roll = unit(hash2(cx, cz, seed31))
      const pick = unit(hash2(cx, cz, seed43))
      const boulderPick = pick >= 0.44
      const sizeRoll = unit(hash2(cx, cz, seed57))
      const yaw = unit(hash2(cx, cz, seed71)) * Math.PI * 2
      // An arch also wants water over its crown.
      const archFits = flat >= MIN_ARCH_UP && (depth - BENTHIC_HEADROOM) / archHeight >= 0.85

      let kind = -1
      let scale = 1
      if (allowCoral) {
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

      if (allowRock && kind < 0 && depth >= 11) {
        const rockChance = (0.2 + 0.6 * smoothstep(0.02, 0.42, rockNoise)) * densityScale * smoothstep(11, 20, depth)
        if (roll < rockChance && (!freshWater || boulderPick)) {
          // Out in the deep, chimneys and crystal clusters dot rocky fissures; cold/frozen seas keep strictly to rock (#1296 P1).
          kind = pick < 0.05 && archFits && allowCoral ? BENTHIC_KIND.coralArch
            : allowCoral && pick < 0.14 ? (look === 2 || look === 5 ? BENTHIC_KIND.crystalCluster : BENTHIC_KIND.hydroChimney)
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

  const instances = new Float32Array(out)
  keepRocks(data, 'reef', formations(instances))
  // The solids carry the digits of their formations, as on a shaped bed (standingReef): one reef, whoever lays it.
  const solids = colliders.map(c => {
    const at = c.index * BENTHIC_STRIDE
    return { ...c, x: instances[at], y: instances[at + 1], z: instances[at + 2], scale: instances[at + 3], yaw: instances[at + 4], girth: instances[at + 6] }
  })
  return { instances, colliders: solids, shapeSeed, look }
}
