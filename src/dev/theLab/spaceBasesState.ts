/**
 * Pure state, catalog, spawn-pose, and live-world playtest helpers for the Solar Lab
 * Space Bases workbench (#665). Zero Three.js or Rapier imports so forgeRoute.ts and
 * unit tests load this module without pulling 3D or physics bundles.
 */
import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import type { SpaceBaseArchetypeId, SpaceBasePlan } from '../../world/architecture/grammar'
import type { SpaceBaseLod } from '../../world/architecture/meshBuilder'
import type { VehicleKind } from '../../vehicles'
import { DEFAULT_DAYLIGHT } from '../../world/sky/skyMath'
import { playtestURL } from './buildManifest'

export type SpaceBaseDesignId = 'arrival-court' | SpaceBaseArchetypeId
export type SpaceBaseVehicleId = Extract<VehicleKind, 'buggy' | 'omega' | 'cyber' | 'hovercraft' | 'jet' | 'rey'>
export type SpaceBaseMode = 'preview' | 'drive'
export type SpaceBaseLightingId = 'day' | 'dusk' | 'night'

export interface SpaceBaseDesignOption {
  readonly id: SpaceBaseDesignId
  readonly label: string
  readonly group: 'Connected Court' | 'Sci-Fi Station' | 'Desert Sanctuary'
  readonly defaultBiome: RecipeId
  readonly summary: string
}

export const SPACE_BASE_DESIGNS: readonly SpaceBaseDesignOption[] = [
  {
    id: 'arrival-court',
    label: 'Arrival Court',
    group: 'Connected Court',
    defaultBiome: 'alpine',
    summary: 'Open arrival pad flanked by linked conservatory decks, skybridge, and wheel-track approaches.',
  },
  {
    id: 'mire-spire-atrium',
    label: 'Mire Spire Atrium',
    group: 'Sci-Fi Station',
    defaultBiome: 'swamp',
    summary: 'Bioluminescent monolith arches, elevated ring skydeck, sweeping ramps, and twin biosphere wings.',
  },
  {
    id: 'geodesic-overpass',
    label: 'Geodesic Overpass',
    group: 'Sci-Fi Station',
    defaultBiome: 'archipelago',
    summary: 'Central Buckminster biosphere dome ringed by a 360-degree overpass and twin satellite domes.',
  },
  {
    id: 'spiral-skydeck',
    label: 'Spiral Skydeck',
    group: 'Sci-Fi Station',
    defaultBiome: 'alpine',
    summary: 'Cascading helical sky-ramp climbing to an elevated overlook, skybridge annex, and twin domes.',
  },
  {
    id: 'pavilion-hangar',
    label: 'Pavilion Hangar',
    group: 'Sci-Fi Station',
    defaultBiome: 'ares',
    summary: 'Drive-through skylight hangar with a railed roof skybridge and paired geodesic conservatories.',
  },
  {
    id: 'tropic-harbour',
    label: 'Trade Wind Harbour',
    group: 'Sci-Fi Station',
    defaultBiome: 'archipelago',
    summary: 'Three tall sails over a lagoon, a beach court and a crescent causeway to a garden dome.',
  },
  {
    id: 'celestial-onion-citadel',
    label: 'Celestial Onion Citadel',
    group: 'Desert Sanctuary',
    defaultBiome: 'desert',
    summary: 'Ribbed onion dome citadel flanked by four fluted minarets, ogee gateways, and curved terrace ramp.',
  },
  {
    id: 'oasis-colonnade-bridge',
    label: 'Oasis Colonnade Bridge',
    group: 'Desert Sanctuary',
    defaultBiome: 'desert',
    summary: 'Twin onion domes linked by a pointed-arch colonnade skybridge over a reflective oasis court.',
  },
  {
    id: 'star-pavilion-biosphere',
    label: 'Star Pavilion Biosphere',
    group: 'Desert Sanctuary',
    defaultBiome: 'desert',
    summary: 'Gilded star pavilion joined by railed skybridges to twin oasis biosphere greenhouse domes.',
  },
  {
    id: 'ares-railhead',
    label: 'Ares Railhead',
    group: 'Sci-Fi Station',
    defaultBiome: 'ares',
    summary: 'One long causeway climbing through launch hoops to a railed lookout, with a mast and a greenhouse.',
  },
  {
    id: 'shard-crown',
    label: 'Shard Crown',
    group: 'Sci-Fi Station',
    defaultBiome: 'volcanic',
    summary: 'Nine leaning blades of black glass round a ring gallery, a lookout bridge, and a conservatory heart.',
  },
] as const

export interface SpaceBaseVehicleOption {
  readonly id: SpaceBaseVehicleId
  readonly label: string
  readonly spawnHeight: number
}

export const SPACE_BASE_VEHICLES: readonly SpaceBaseVehicleOption[] = [
  { id: 'buggy', label: 'Buggy', spawnHeight: 0.95 },
  { id: 'omega', label: 'Omega', spawnHeight: 1.55 },
  { id: 'cyber', label: 'Cyber', spawnHeight: 1.45 },
  { id: 'hovercraft', label: 'Hovercraft', spawnHeight: 1.15 },
  { id: 'jet', label: 'Jet', spawnHeight: 1.2 },
  { id: 'rey', label: 'Rey', spawnHeight: 1.05 },
] as const

export interface SpaceBaseLightingPreset {
  readonly id: SpaceBaseLightingId
  readonly label: string
  readonly hour: number
  readonly daylight: number
  readonly keyColor: number
  readonly keyIntensity: number
  readonly hemiSky: number
  readonly hemiGround: number
  readonly hemiIntensity: number
  readonly exposure: number
  readonly fogColor: number
  readonly fogDensity: number
}

export const SPACE_BASE_LIGHTING: Readonly<Record<SpaceBaseLightingId, SpaceBaseLightingPreset>> = {
  day: {
    id: 'day',
    label: 'Day',
    hour: 13.5,
    daylight: 1,
    keyColor: 0xfff4e0,
    keyIntensity: 2.35,
    hemiSky: 0x8bc9ff,
    hemiGround: 0x4b4238,
    hemiIntensity: 0.95,
    exposure: 0.52,
    fogColor: 0x9bc8e4,
    fogDensity: 0.00028,
  },
  dusk: {
    id: 'dusk',
    label: 'Dusk',
    hour: DEFAULT_DAYLIGHT.sunset + .1,
    daylight: 0.35,
    keyColor: 0xffa663,
    keyIntensity: 1.55,
    hemiSky: 0x6f7fb0,
    hemiGround: 0x3b2c25,
    hemiIntensity: 0.72,
    exposure: 0.62,
    fogColor: 0xc28a6b,
    fogDensity: 0.00042,
  },
  night: {
    id: 'night',
    label: 'Night',
    hour: 22.5,
    daylight: 0,
    keyColor: 0x8fb5ff,
    keyIntensity: 0.72,
    hemiSky: 0x2a3b61,
    hemiGround: 0x161a24,
    hemiIntensity: 0.65,
    exposure: 0.78,
    fogColor: 0x101829,
    fogDensity: 0.00048,
  },
} as const

export const SPACE_BASE_DESIGN_IDS: readonly SpaceBaseDesignId[] = SPACE_BASE_DESIGNS.map(d => d.id)
export const SPACE_BASE_VEHICLE_IDS: readonly SpaceBaseVehicleId[] = SPACE_BASE_VEHICLES.map(v => v.id)
export const SPACE_BASE_LIGHTING_IDS: readonly SpaceBaseLightingId[] = ['day', 'dusk', 'night'] as const
export const SPACE_BASE_MODES: readonly SpaceBaseMode[] = ['preview', 'drive'] as const
export const SPACE_BASE_LODS: readonly SpaceBaseLod[] = [0, 1, 2, 3] as const

export interface SpaceBaseWorkbenchState {
  archetype: SpaceBaseDesignId
  biome: RecipeId
  seed: number
  vehicle: SpaceBaseVehicleId
  /** Vehicle configuration: 3 is the six-wheel Leviathan, offered by Omega and Cyber; else 0. */
  config: number
  mode: SpaceBaseMode
  lod: SpaceBaseLod
  lighting: SpaceBaseLightingId
}

export function designById(id: SpaceBaseDesignId): SpaceBaseDesignOption {
  return SPACE_BASE_DESIGNS.find(d => d.id === id) ?? SPACE_BASE_DESIGNS[0]
}

/** Vehicles the lab offers in their Leviathan configuration (config 3), which every base must carry. */
export function hasLeviathan(id: SpaceBaseVehicleId): boolean {
  return id === 'omega' || id === 'cyber'
}

export function vehicleOptionById(id: SpaceBaseVehicleId): SpaceBaseVehicleOption {
  return SPACE_BASE_VEHICLES.find(v => v.id === id) ?? SPACE_BASE_VEHICLES[0]
}

export function parseSpaceBasesState(query: URLSearchParams): SpaceBaseWorkbenchState {
  const rawArch = query.get('archetype')
  const archetype: SpaceBaseDesignId =
    rawArch && (SPACE_BASE_DESIGN_IDS as readonly string[]).includes(rawArch)
      ? (rawArch as SpaceBaseDesignId)
      : 'arrival-court'
  const design = designById(archetype)

  const rawBiome = query.get('biome') === 'mire' ? 'swamp' : query.get('biome')
  const biome: RecipeId =
    rawBiome && (RECIPE_IDS as readonly string[]).includes(rawBiome)
      ? (rawBiome as RecipeId)
      : design.defaultBiome

  const rawSeed = Number(query.get('seed'))
  const seed = Number.isInteger(rawSeed) && rawSeed >= 1 && rawSeed <= 999998 ? rawSeed : 42

  const rawVehicle = query.get('vehicle')
  const vehicle: SpaceBaseVehicleId =
    rawVehicle && (SPACE_BASE_VEHICLE_IDS as readonly string[]).includes(rawVehicle)
      ? (rawVehicle as SpaceBaseVehicleId)
      : 'buggy'

  const config = query.get('config') === '3' && hasLeviathan(vehicle) ? 3 : 0

  const mode: SpaceBaseMode = query.get('mode') === 'drive' ? 'drive' : 'preview'

  const rawLod = Number(query.get('lod'))
  const lod: SpaceBaseLod = Number.isInteger(rawLod) && rawLod >= 0 && rawLod <= 3 ? (rawLod as SpaceBaseLod) : 0

  const rawLighting = query.get('lighting')
  const lighting: SpaceBaseLightingId =
    rawLighting && (SPACE_BASE_LIGHTING_IDS as readonly string[]).includes(rawLighting)
      ? (rawLighting as SpaceBaseLightingId)
      : 'day'

  return { archetype, biome, seed, vehicle, config, mode, lod, lighting }
}

export interface SpaceBaseSpawnPose {
  readonly x: number
  readonly y: number
  readonly z: number
  /** Radians about +Y where 0 faces -Z (Mira vehicle convention). */
  readonly heading: number
}

/**
 * Pick a clear flat-apron vehicle spawn pose lined up with the base's entry ramp
 * (or the open arrival pad at origin for Arrival Court).
 */
export function spaceBaseSpawnPose(plan: SpaceBasePlan, designId: SpaceBaseDesignId): SpaceBaseSpawnPose {
  if (designId === 'arrival-court') {
    return { x: 0, y: 0, z: 0, heading: 0 }
  }

  let bestRamp: { x: number; z: number; ux: number; uz: number; width: number } | null = null
  for (const prim of plan.primitives) {
    if (prim.kind !== 'ramp' || prim.points.length < 2) continue
    const p0 = prim.points[0]
    const p1 = prim.points[1]
    if (p0[1] > 1.6) continue
    const dx = p1[0] - p0[0]
    const dz = p1[2] - p0[2]
    const len = Math.hypot(dx, dz)
    if (len < 1e-3) continue
    const ux = dx / len
    const uz = dz / len
    if (!bestRamp || prim.halfWidth > bestRamp.width) {
      bestRamp = { x: p0[0], z: p0[2], ux, uz, width: prim.halfWidth }
    }
  }

  if (bestRamp) {
    const isClearOfObstacles = (px: number, pz: number): boolean => {
      for (const prim of plan.primitives) {
        if (prim.kind === 'shard') {
          if (Math.hypot(px - prim.x, pz - prim.z) < prim.width * 0.5 + 4.5) return false
        } else if (prim.kind === 'spire' || prim.kind === 'minaret') {
          if (Math.hypot(px - prim.x, pz - prim.z) < prim.baseRadius * 1.8 + 4.5) return false
        } else if (prim.kind === 'dome' || prim.kind === 'onion-dome') {
          if (prim.y <= 1.5 && Math.hypot(px - prim.x, pz - prim.z) < prim.radius + 4.5) return false
        }
      }
      return true
    }
    for (const approachDist of [12, 16, 20, 8]) {
      const sx = bestRamp.x - bestRamp.ux * approachDist
      const sz = bestRamp.z - bestRamp.uz * approachDist
      if (isClearOfObstacles(sx, sz)) {
        return {
          x: sx,
          y: 0,
          z: sz,
          heading: Math.atan2(-bestRamp.ux, -bestRamp.uz),
        }
      }
    }
    const approachDist = 14
    return {
      x: bestRamp.x - bestRamp.ux * approachDist,
      y: 0,
      z: bestRamp.z - bestRamp.uz * approachDist,
      heading: Math.atan2(-bestRamp.ux, -bestRamp.uz),
    }
  }

  return { x: 0, y: 0, z: Math.max(24, plan.footprintRadius + 11), heading: 0 }
}

/**
 * Build a private-room Mira world URL with Space Bases and Arrival Court explicitly opted in,
 * so the owner can drive around terrain-seated Space Bases without enabling them globally.
 */
export function spaceBaseWorldPlaytestURL(state: SpaceBaseWorkbenchState, entryURL: URL): URL {
  const lighting = SPACE_BASE_LIGHTING[state.lighting]
  return playtestURL(
    {
      kind: 'playtest',
      planet: state.biome,
      seed: state.seed,
      vehicle: state.vehicle,
      settings: {
        'world.spaceBases': 1,
        'world.arrivalCourt': 1,
        'sun.timeOfDay': lighting.hour,
        ...(state.lighting === 'dusk' ? { 'sun.spatialScale': 0 } : {}),
        'sun.dayLength': 0,
      },
    },
    entryURL,
  )
}
