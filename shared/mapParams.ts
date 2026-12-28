/**
 * World-scoped minimap visibility, layer controls, and 3-tier landmark taxonomy (#557).
 *
 * Pure TypeScript with zero Three.js or DOM dependencies so server/room.ts, headless tests,
 * terrain generators, networking, and UI share the exact same parameter definitions, defaults,
 * and landmark tier rules.
 */
import { defineParam } from './params'

/**
 * Three-tier minimap landmark taxonomy:
 *   Tier 1 (Major Bases & Sanctuaries, planet-wide rim beacon): 'base' | 'sanctuary'
 *   Tier 2 (Major Exploration Landmarks, planet-wide distinct rim arrows): 'shipwreck' | 'skyfloor' | 'monument' | 'grove' | 'cavern' | 'worldArch'
 *   Tier 3 (Minor Local Features, local-range rim ticks only): 'spring' | 'ramp' | 'minor'
 */
export type LandmarkKind =
  | 'base'
  | 'sanctuary'
  | 'shipwreck'
  | 'skyfloor'
  | 'monument'
  | 'grove'
  | 'cavern'
  /** The world arch (#993): the monolith arch that leads to another world. */
  | 'worldArch'
  | 'spring'
  | 'ramp'
  | 'minor'

export type LandmarkTier = 1 | 2 | 3

export const LANDMARK_DEFAULT_COLORS: Readonly<Record<LandmarkKind, string>> = {
  base: '#5ef2ff',
  sanctuary: '#ffd966',
  shipwreck: '#4ef2e8',
  skyfloor: '#eef3ec',
  monument: '#f4d35e',
  grove: '#6ef09c',
  cavern: '#c48bff',
  // A pale rose white: it keeps its light on pale ice and bright lava alike, and no other mark uses it.
  worldArch: '#ffd9f2',
  spring: '#7ce8ff',
  ramp: '#ffb870',
  minor: '#e6c58a',
}
/** A base players built wears the base star in this colour (#542). */
export const BUILT_BASE_COLOR = '#ff9ed8'

/** Classify any landmark subtype (or legacy untyped landmark) into its display tier (1, 2, or 3). */
export function landmarkTier(kind: LandmarkKind | undefined): LandmarkTier {
  switch (kind) {
    case 'base':
    case 'sanctuary':
      return 1
    case 'spring':
    case 'ramp':
    case 'minor':
      return 3
    case 'shipwreck':
    case 'skyfloor':
    case 'monument':
    case 'grove':
    case 'cavern':
    case 'worldArch':
    default:
      return 2
  }
}

const MAP_WORLD = { group: 'Map', scope: 'world' as const }

/** Show or hide the minimap for everyone in this world (host controlled). */
export const mapShow = defineParam({
  ...MAP_WORLD,
  id: 'map.show',
  label: 'Show minimap (host only)',
  default: true,
})

/** Show Tier 1 Space Bases and Desert Sanctuaries on the minimap (host controlled). */
export const mapBases = defineParam({
  ...MAP_WORLD,
  id: 'map.bases',
  label: 'Show bases and sanctuaries (host only)',
  default: true,
})

/** Show Tier 2 major landmarks (wrecks, the sky floor, monuments, groves, caverns) on the minimap (host controlled). */
export const mapLandmarks = defineParam({
  ...MAP_WORLD,
  id: 'map.landmarks',
  label: 'Show major landmarks (host only)',
  default: true,
})

/** Show Tier 3 local features (hot springs, launch ramps, minor sites) on the minimap (host controlled). */
export const mapMinorFeatures = defineParam({
  ...MAP_WORLD,
  id: 'map.minorFeatures',
  label: 'Show minor features (host only)',
  default: true,
})

/** Show other players and bots on the minimap (host controlled). */
export const mapPlayers = defineParam({
  ...MAP_WORLD,
  id: 'map.players',
  label: 'Show players and bots (host only)',
  default: true,
})

export const MAP_HOST_ONLY_PARAM_IDS: readonly string[] = [
  mapShow.def.id,
  mapBases.def.id,
  mapLandmarks.def.id,
  mapMinorFeatures.def.id,
  mapPlayers.def.id,
]

export interface MapLayerVisibility {
  show: boolean
  bases: boolean
  landmarks: boolean
  minorFeatures: boolean
  players: boolean
}

const ALL_VISIBLE: Readonly<MapLayerVisibility> = Object.freeze({
  show: true,
  bases: true,
  landmarks: true,
  minorFeatures: true,
  players: true,
})

/** Whether the minimap itself is visible for the local player. Zero allocations. */
export function effectiveMapShow(fullVisibilityOverride: boolean): boolean {
  return fullVisibilityOverride || Boolean(mapShow.value)
}

/** Whether a landmark subtype should appear on the minimap under the resolved layer flags. */
export function shouldShowLandmark(kind: LandmarkKind | undefined, layers: Readonly<MapLayerVisibility>): boolean {
  if (!layers.show) return false
  const tier = landmarkTier(kind)
  if (tier === 1) return layers.bases
  if (tier === 2) return layers.landmarks
  return layers.minorFeatures
}

/**
 * Resolve effective minimap visibility and per-layer flags.
 * When `fullVisibilityOverride` is true, every layer stays on regardless of host restrictions;
 * otherwise the world's `map.*` settings are obeyed strictly.
 */
export function effectiveMapLayers(fullVisibilityOverride: boolean, out?: MapLayerVisibility): Readonly<MapLayerVisibility> {
  if (fullVisibilityOverride) {
    if (!out) return ALL_VISIBLE
    out.show = true
    out.bases = true
    out.landmarks = true
    out.minorFeatures = true
    out.players = true
    return out
  }
  const target = out ?? { show: false, bases: false, landmarks: false, minorFeatures: false, players: false }
  target.show = Boolean(mapShow.value)
  target.bases = Boolean(mapBases.value)
  target.landmarks = Boolean(mapLandmarks.value)
  target.minorFeatures = Boolean(mapMinorFeatures.value)
  target.players = Boolean(mapPlayers.value)
  return target
}
